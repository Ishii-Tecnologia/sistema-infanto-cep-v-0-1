import { JanelaFeriado } from '@/types'

/**
 * Agrupamento de janelas de feriado (janela_feriado) para o painel
 * "Ano Letivo e Janelas de Feriados" (YearHolidaysPanel).
 *
 * O modelo de dados continua sendo UMA janela por sábado do recesso
 * (ex.: Férias de Julho = 5 janelas de um sábado cada). Este módulo só
 * agrupa para EXIBIÇÃO e para as ações de Alterar/Remover do painel,
 * de modo que a geração/sincronização do calendário (calendarGenerator,
 * sabado_letivo) continuam funcionando igual.
 */

export interface JanelaGroup {
  /** Data inicial do grupo (YYYY-MM-DD) */
  startDate: string
  /** Data final do grupo (YYYY-MM-DD) */
  endDate: string
  nome: string
  /** Janelas (janela_feriado) que compõem o grupo, ordenadas por data */
  janelas: JanelaFeriado[]
  /** true quando o grupo cobre mais de um dia */
  isMultiDay: boolean
}

/** Extrai YYYY-MM-DD de data_inicio/data_fim (aceita 'T' ou espaço como separador) */
export function toIsoDay(value: string | undefined | null): string {
  if (!value) return ''
  return value.replace(' ', 'T').split('T')[0]
}

/** d1 + 1 dia, em YYYY-MM-DD */
export function nextDay(d1: string): string {
  const [y, m, d] = d1.split('-').map(Number)
  if (!y || !m || !d) return d1
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0))
  dt.setUTCDate(dt.getUTCDate() + 1)
  return dt.toISOString().split('T')[0]
}

/** Lista todos os dias YYYY-MM-DD entre start e end (inclusive) */
export function eachDayInclusive(start: string, end: string): string[] {
  const days: string[] = []
  if (!start || !end || end < start) return days
  let cur = start
  // Limite de segurança: 62 dias (dois meses) por grupo
  for (let i = 0; i < 62 && cur <= end; i++) {
    days.push(cur)
    const nxt = nextDay(cur)
    if (nxt <= cur) break
    cur = nxt
  }
  return days
}

/**
 * Agrupa janelas em "faixas":
 * - Janelas de mesmo nome cujos períodos se encostam ou se sobrepõem viram UM grupo;
 * - Janelas isoladas (feriados de um dia) ficam cada uma em seu próprio grupo.
 */
export function groupJanelas(janelas: JanelaFeriado[]): JanelaGroup[] {
  const sorted = [...(janelas || [])]
    .map((j) => ({ j, start: toIsoDay(j.data_inicio), end: toIsoDay(j.data_fim) }))
    .filter((x) => x.start)
    .map((x) => ({ ...x, end: x.end && x.end >= x.start ? x.end : x.start }))
    .sort((a, b) => a.start.localeCompare(b.start))

  const groups: JanelaGroup[] = []
  for (const { j, start, end } of sorted) {
    const nome = (j.nome || '').trim()
    const prev = groups[groups.length - 1]
    const prevLastEnd = prev ? prev.endDate : ''
    const contiguous = !!prev && nome !== '' && prev.nome === nome && start <= nextDay(prevLastEnd)
    if (prev && contiguous) {
      prev.janelas.push(j)
      if (end > prev.endDate) prev.endDate = end
    } else {
      groups.push({
        startDate: start,
        endDate: end,
        nome,
        janelas: [j],
        isMultiDay: end > start,
      })
    }
  }

  for (const g of groups) {
    g.isMultiDay = g.endDate > g.startDate || g.janelas.length > 1
  }
  return groups
}
