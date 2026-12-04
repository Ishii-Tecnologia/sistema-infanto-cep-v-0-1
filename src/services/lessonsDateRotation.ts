import pb from '@/lib/pocketbase/client'
import { Lesson } from '@/types'

/** Pequena pausa para evitar estourar o rate limit de requisições por segundo */
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Executa operação com retry automático para erros transitórios (ex: 429 Too Many Requests) */
export async function withRetry<T>(
  fn: () => Promise<T>,
  maxRetries = 5,
  baseDelay = 400,
): Promise<T> {
  let attempt = 0
  while (true) {
    try {
      return await fn()
    } catch (err: any) {
      attempt++
      const status = err?.status || err?.statusCode || err?.data?.code
      const isRateLimit = status === 429 || String(err?.message || '').includes('Too Many Requests')
      if (attempt <= maxRetries && isRateLimit) {
        const delay = baseDelay * Math.pow(2, attempt - 1) + Math.random() * 150
        await sleep(delay)
        continue
      }
      throw err
    }
  }
}

// Helper para normalizar qualquer representação de data (ISO YYYY-MM-DD ou BR DD/MM/AAAA)
export function toIsoDateOnly(dateStr?: string): string {
  if (!dateStr) return ''
  const trimmed = dateStr.trim().split('T')[0].split(' ')[0]
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed
  }
  const matchBR = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (matchBR) {
    const [, d, m, y] = matchBR
    const padD = d.padStart(2, '0')
    const padM = m.padStart(2, '0')
    return `${y}-${padM}-${padD}`
  }
  return trimmed
}

export interface SaturdayRotationItem {
  lesson: Lesson
  targetDate: string
  sessionNum: number
}

const pad2 = (n: number) => String(n).padStart(2, '0')

const isoFromDate = (d: Date) =>
  `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`

/**
 * Aplica a rotação de datas das aulas existentes para as datas de sábado recém
 * calculadas, sem violar o índice único de datas (idx_lessons_date).
 *
 * Estratégia em três fases:
 *  1. Se alguma data de destino estiver ocupada por OUTRA aula, move todas as
 *     aulas envolvidas (rotação + "bloqueadores") para datas temporárias
 *     ÚNICAS no ano 2099. Antes o dia era escolhido com módulo (i % 28 + 1),
 *     o que fazia duas aulas caírem na mesma data temporária e derrubava a
 *     sincronização com 400 "Failed to update record.".
 *  2. Aplica as datas finais da rotação (data + year + session_number).
 *  3. Recoloca os bloqueadores (aulas extras fora da matriz, ex.: sessões
 *     criadas manualmente além dos sábados gerados): devolve a data original
 *     se ela continuou livre; caso ocupada, migra para o próximo sábado livre
 *     após o fim da matriz — preservando tema, planos e presenças.
 */
export async function applySaturdayDateRotation(
  updatesToMake: SaturdayRotationItem[],
  existingLessons: Lesson[],
  saturdays: string[],
  year: number,
  onProgress?: (msg: string) => void,
): Promise<void> {
  if (updatesToMake.length === 0) return

  const updateIds = new Set(updatesToMake.map((u) => u.lesson.id))
  const targetDates = new Set(updatesToMake.map((u) => u.targetDate))

  // Aulas FORA da rotação que ocupam uma das datas de destino
  const blockers = existingLessons.filter(
    (l) => !updateIds.has(l.id) && targetDates.has(toIsoDateOnly(l.date)),
  )

  // Ocupação atual por data (para saber se algum destino colide com outra aula)
  const holdersByDate = new Map<string, string[]>()
  for (const l of existingLessons) {
    const d = toIsoDateOnly(l.date)
    const holders = holdersByDate.get(d) ?? []
    holders.push(l.id)
    holdersByDate.set(d, holders)
  }
  const needsTempShift = updatesToMake.some((u) =>
    (holdersByDate.get(u.targetDate) ?? []).some((id) => id !== u.lesson.id),
  )

  if (needsTempShift) {
    onProgress?.('Ajustando janelas de datas para evitar colisões...')
    // Datas temporárias únicas e sequenciais no ano 2099, começando DEPOIS de
    // qualquer data já estacionada em 2099 por uma sincronização anterior que
    // falhou no meio (ex.: aula presa em 2099-01-01) — evita colisão imediata.
    let tempIndex = 0
    for (const l of existingLessons) {
      if (toIsoDateOnly(l.date).startsWith('2099-')) tempIndex++
    }
    for (const l of [...updatesToMake.map((u) => u.lesson), ...blockers]) {
      const tempDate = `${isoFromDate(new Date(Date.UTC(2099, 0, 1 + tempIndex)))} 00:00:00.000Z`
      tempIndex++
      await withRetry(() =>
        pb.collection('lessons').update(l.id, {
          date: tempDate,
        }),
      )
      await sleep(60)
    }
  }

  // Datas ocupadas após a rotação: aulas que não mudam + destinos finais
  const takenDates = new Set<string>()
  for (const l of existingLessons) {
    if (updateIds.has(l.id) || blockers.some((b) => b.id === l.id)) continue
    takenDates.add(toIsoDateOnly(l.date))
  }
  for (const u of updatesToMake) takenDates.add(u.targetDate)

  // Fase 2: aplica as datas finais normalizadas
  for (const item of updatesToMake) {
    onProgress?.(`Atualizando Aula #${item.sessionNum} para ${item.targetDate}...`)
    await withRetry(() =>
      pb.collection('lessons').update(item.lesson.id, {
        date: `${item.targetDate} 00:00:00.000Z`,
        year: year,
        session_number: item.sessionNum,
      }),
    )
    await sleep(80)
  }

  // Fase 3: devolve os bloqueadores a uma data livre
  const lastMatrixDate = saturdays.length > 0 ? saturdays[saturdays.length - 1] : ''
  for (const b of blockers) {
    const orig = toIsoDateOnly(b.date)
    if (!orig) continue
    let finalDate = orig
    if (takenDates.has(orig)) {
      const base = lastMatrixDate && orig < lastMatrixDate ? lastMatrixDate : orig
      const [by, bm, bd] = base.split('-').map(Number)
      if (!by || !bm || !bd) continue
      const cur = new Date(Date.UTC(by, bm - 1, bd + 7, 12, 0, 0))
      for (let i = 0; i < 104; i++) {
        const candidate = isoFromDate(cur)
        if (!takenDates.has(candidate)) {
          finalDate = candidate
          break
        }
        cur.setUTCDate(cur.getUTCDate() + 7)
      }
    }
    onProgress?.(
      `Recolocando aula extra #${b.session_number ?? '?'} para ${finalDate} (a data anterior está ocupada pela matriz de sábados)...`,
    )
    await withRetry(() =>
      pb.collection('lessons').update(b.id, {
        date: `${finalDate} 00:00:00.000Z`,
        year: year,
      }),
    )
    takenDates.add(finalDate)
    await sleep(60)
  }
}
