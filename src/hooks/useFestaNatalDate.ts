import { useEffect, useState } from 'react'
import { settingsService } from '@/services/settings'
import { schoolYearService } from '@/services/schoolYear'

/**
 * Chave de system_settings que guarda a data da Festa de Natal do ano letivo
 * ativo. Valor gravado como "YYYY-MM-DD" (data pura, sem hora) — o mesmo
 * padrão de data usado nos painéis de Configurações e do Calendário.
 */
export const FESTA_NATAL_DATE_KEY = 'festa_natal_date'

/**
 * Primeiro domingo de dezembro do ano informado (default da configuração —
 * calculado dinamicamente, nunca gravado como data fixa).
 */
export function getFirstSundayOfDecember(year: number): string {
  const y = Number.isFinite(year) && year > 0 ? year : new Date().getFullYear()
  // 01/12 às 12:00 UTC evita deslocamento de fuso; avança até domingo (0).
  const d = new Date(Date.UTC(y, 11, 1, 12, 0, 0))
  while (d.getUTCDay() !== 0) {
    d.setUTCDate(d.getUTCDate() + 1)
  }
  const yy = d.getUTCFullYear()
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(d.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

export function normalizeFestaNatalDate(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed
    // aceita ISO com hora (ex.: valor vindo de um registro antigo)
    const iso = trimmed.split('T')[0].split(' ')[0]
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso
    // aceita dd/mm/aaaa
    const m = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
    if (m) {
      const [, d, mo, y] = m
      return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`
    }
  }
  return ''
}

/**
 * Busca a data configurada da Festa de Natal; sem configuração gravada,
 * devolve o primeiro domingo de dezembro do ano letivo ativo (default
 * dinâmico, nunca persistido como data fixa).
 */
export async function fetchFestaNatalDate(): Promise<{ date: string; isDefault: boolean }> {
  const active = await schoolYearService.getActive().catch(() => null)
  const activeYear = active?.ano ?? 0
  const fallback = getFirstSundayOfDecember(activeYear || new Date().getFullYear())
  try {
    const raw = await settingsService.getSetting(FESTA_NATAL_DATE_KEY)
    const normalized = normalizeFestaNatalDate(raw)
    if (normalized) return { date: normalized, isDefault: false }
  } catch {
    // sem configuração: usa o default dinâmico
  }
  return { date: fallback, isDefault: true }
}

/**
 * Assinantes notificados quando a data da Festa de Natal é salva/removida em
 * Configurações — permite que o cartão do Calendário se revalide sem
 * recarregar a página.
 */
type FestaNatalDateListener = () => void
const festaNatalDateListeners = new Set<FestaNatalDateListener>()

/** Notifica os consumidores do hook para revalidarem a data gravada. */
export function notifyFestaNatalDateChanged() {
  for (const listener of festaNatalDateListeners) {
    try {
      listener()
    } catch (_) {
      /* um assinante com falha não impede os demais */
    }
  }
}

/**
 * Hook de leitura da data da Festa de Natal (usado no Calendário). Segue o
 * padrão do hook useFestaNatalAccess para system_settings. Revalida
 * automaticamente quando notifyFestaNatalDateChanged é disparado (ex.: data
 * salva em Configurações).
 */
export function useFestaNatalDate() {
  const [date, setDate] = useState('')
  const [isDefault, setIsDefault] = useState(true)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    const load = () => {
      fetchFestaNatalDate()
        .then((res) => {
          if (active) {
            setDate(res.date)
            setIsDefault(res.isDefault)
          }
        })
        .catch(() => {
          /* mantém valores anteriores */
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    }
    load()
    festaNatalDateListeners.add(load)
    return () => {
      active = false
      festaNatalDateListeners.delete(load)
    }
  }, [])

  return { date, isDefault, loading }
}
