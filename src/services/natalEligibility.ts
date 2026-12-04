import pb from '@/lib/pocketbase/client'
import { calculateAgeOnCutoffDate } from '@/lib/academic'

/**
 * Percentual de presença por criança no ano letivo ATIVO — Festa de Natal.
 *
 * Calculado NO SERVIDOR pela rota custom GET /ceps/natal-attendance-pct
 * (pocketbase/hooks/natal_attendance_pct.pb.js), que agrega as presenças sem
 * carregá-las no cliente. Denominador = aulas com chamada lançada PARA a
 * criança no ano ativo (qualquer sala — sobrevive a mudança de sala no ano);
 * numerador = presenças "present" ou "justified" nessas aulas.
 */

export const FESTA_NATAL_MIN_PRESENCE_PCT_KEY = 'festa_natal_min_presence_pct'
/** Default quando não configurado (requisito: 70%). */
export const FESTA_NATAL_MIN_PRESENCE_PCT_DEFAULT = 70

export interface ChildAttendancePct {
  /** Aulas com chamada lançada para a criança no ano ativo (qualquer sala). */
  total_lessons: number
  /** Presenças (present + justified) da criança nessas aulas. */
  present: number
  /** Percentual 0–100 (1 casa). */
  pct: number
}

export interface NatalAttendancePctResponse {
  /** Ano letivo ativo usado no cálculo; 0 quando não há ano configurado. */
  year: number
  /** child_id -> percentuais. */
  children: Record<string, ChildAttendancePct>
}

/** Busca os percentuais de presença do ano ativo (uma única chamada ao backend). */
export async function fetchNatalAttendancePct(): Promise<NatalAttendancePctResponse> {
  return pb.send('/ceps/natal-attendance-pct', {
    method: 'GET',
    query: { t: String(Date.now()) }, // cache-busting: dados de presença mudam
  })
}

/** Converte o valor salvo em system_settings para número válido (0–100); sem config => default. */
export function normalizeMinPresencePct(value: unknown): number {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value.trim().replace(',', '.'))
        : NaN
  if (!Number.isFinite(n) || n < 0 || n > 100) return FESTA_NATAL_MIN_PRESENCE_PCT_DEFAULT
  return n
}

/** true quando a criança atinge o mínimo configurado. */
export function isChildEligible(pct: number | undefined, minPct: number): boolean {
  if (pct === undefined) return true // sem dado de presença: não bloqueia
  return pct >= minPct
}

/**
 * Idade mínima para a sacolinha, em ANOS, com referência 01/03 do ano corrente
 * (mesma convenção de classificação de salas do sistema). 0 = sem limite de
 * idade (parâmetro novo, default); qualquer valor > 0 ativa a restrição.
 */
export const FESTA_NATAL_MIN_AGE_KEY = 'festa_natal_min_age'
export const FESTA_NATAL_MIN_AGE_DEFAULT = 0

/** Converte o valor salvo em system_settings para inteiro válido (>= 0); sem config => 0 (sem limite). */
export function normalizeMinAge(value: unknown): number {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value.trim().replace(',', '.'))
        : NaN
  if (!Number.isFinite(n) || n < 0) return FESTA_NATAL_MIN_AGE_DEFAULT
  return Math.floor(n)
}

/**
 * true quando a criança está ABAIXO da idade mínima (referência 01/03 do ano
 * corrente). Sem restrição (minAge <= 0) ou sem data de nascimento, nunca bloqueia.
 */
export function isBelowMinAge(birthDate: string | undefined, minAge: number): boolean {
  if (!minAge || minAge <= 0) return false // 0 = sem limite de idade
  if (!birthDate) return false // sem data: não bloqueia (comportamento conservador)
  const age = calculateAgeOnCutoffDate(birthDate)
  return age < minAge
}
