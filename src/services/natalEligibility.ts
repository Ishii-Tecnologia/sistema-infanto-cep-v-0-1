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
 * Data de referência (dd/mm) para o cálculo das idades das salas — configurada
 * no card "Configuração de Salas e Faixas Etárias" (/configuracoes) e salva em
 * system_settings (chave age_reference_date). Default: 01/03.
 */
export const AGE_REFERENCE_DATE_KEY = 'age_reference_date'
export const AGE_REFERENCE_DATE_DEFAULT = '01/03'

/** Normaliza "d/m" ou "dd/mm" para "dd/mm"; inválido/ausente => default. */
export function normalizeAgeReferenceDate(value: unknown): string {
  if (typeof value !== 'string') return AGE_REFERENCE_DATE_DEFAULT
  const m = value.trim().match(/^(\d{1,2})\s*\/\s*(\d{1,2})$/)
  if (!m) return AGE_REFERENCE_DATE_DEFAULT
  const dd = Number(m[1])
  const mm = Number(m[2])
  if (dd < 1 || dd > 31 || mm < 1 || mm > 12) return AGE_REFERENCE_DATE_DEFAULT
  return `${String(dd).padStart(2, '0')}/${String(mm).padStart(2, '0')}`
}

/** true quando o texto digitado é um dd/mm válido (dia 1–31, mês 1–12). */
export function isValidAgeReferenceDate(value: string): boolean {
  const m = value.trim().match(/^(\d{1,2})\/(\d{1,2})$/)
  if (!m) return false
  const dd = Number(m[1])
  const mm = Number(m[2])
  return dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12
}

/** Converte o valor salvo em system_settings em { dd, mm }; inválido => { dd: 1, mm: 3 }. */
export function parseAgeReferenceDate(value: unknown): { dd: number; mm: number } {
  const normalized = normalizeAgeReferenceDate(value)
  const [dd, mm] = normalized.split('/').map(Number)
  return { dd, mm }
}

/**
 * ISENÇÃO POR IDADE (Festa de Natal): criança MATRICULADA cuja idade — calculada
 * na data de referência configurada (dd/mm, default 01/03) — é MENOR que a
 * "Idade Mín." da Sala A é novo demais para frequentar qualquer sala e fica
 * ISENTA do critério de percentual de presença (elegível direto). Sem data de
 * nascimento ou sem idade mínima configurada, NUNCA isenta (cai na regra do
 * percentual, comportamento conservador).
 */
export function isChildAgeExempt(
  birthDate: string | undefined,
  salaAMinAge: number,
  refDD: number,
  refMM: number,
): boolean {
  if (!salaAMinAge || salaAMinAge <= 0) return false
  if (!birthDate) return false
  const age = calculateAgeOnCutoffDate(birthDate, undefined, refMM - 1, refDD)
  return age < salaAMinAge
}
