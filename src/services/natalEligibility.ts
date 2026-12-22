import pb from '@/lib/pocketbase/client'
import { calculateAgeOnCutoffDate } from '@/lib/academic'
import { Child } from '@/types'

/**
 * Percentual de presença por criança no ano letivo ATIVO — Festa de Natal.
 *
 * A fonte da UI é o cálculo NO PRÓPRIO FRONTEND (services/natalPctLocal.ts,
 * via NatalPctContext) — MESMA REGRA dos relatórios de presença do sistema
 * (services/attendanceReports.ts): denominador = AULAS NÃO CANCELADAS dentro
 * da vigência (Início→Encerramento) do ano letivo ativo; numerador = registros
 * de presença REAIS da criança (status "present") nessas aulas. Falta e falta
 * justificada NÃO somam presença. A rota GET /ceps/natal-attendance-pct
 * (pocketbase/hooks/natal_attendance_pct.pb.js) continua existindo, mas deixou
 * de ser a fonte da UI.
 */

export const FESTA_NATAL_MIN_PRESENCE_PCT_KEY = 'festa_natal_min_presence_pct'
/** Default quando não configurado (requisito: 70%). */
export const FESTA_NATAL_MIN_PRESENCE_PCT_DEFAULT = 70

export interface ChildAttendancePct {
  /** Aulas NÃO canceladas dentro da vigência do ano ativo (denominador). */
  total_lessons: number
  /** Presenças (status "present") registradas para a criança nessas aulas. */
  present: number
  /** Faltas (status "absent") registradas. */
  absent: number
  /** Faltas justificadas (status "justified") — não somam presença. */
  justified: number
  /** Percentual 0–100 (1 casa) = present / total_lessons. */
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

/** Situação de elegibilidade da criança no ano letivo ATIVO (sem a liberação). */
export type NatalSituacaoKind = 'isenta' | 'atende' | 'nao_elegivel'

export interface NatalChildSituacao {
  /** Idade no corte do ano ativo (calculateAgeOnCutoffDate); null sem nascimento. */
  idade: number | null
  /** % de presença no ano letivo ativo (null = sem registro). */
  pct: number | null
  situacao: NatalSituacaoKind
  /** Rótulo do motivo da situação (frequência X% ≥/≥ mínimo de Y% etc.). */
  motivo: string
}

/**
 * REGRA ÚNICA da situação de elegibilidade de UMA criança no ano letivo ATIVO
 * (a mesma do modal "Crianças cadastradas — elegibilidade à sacolinha"):
 *  - "isenta": idade no corte do ano ativo (ageRef, default 01/03) MENOR que a
 *    "Idade Mín." da Sala A — elegível sem filtro de frequência;
 *  - "atende": % de presença no ano ativo >= mínimo configurado (ainda exige
 *    liberação para receber);
 *  - "nao_elegivel": sem registro de presença ou % abaixo do mínimo.
 * Fonte única usada pelo modal de Elegibilidade (NatalChildListDialog) e pela
 * Lista de Entrega por criança (NatalDeliveryList) — não duplicar a regra.
 */
export function computeNatalChildSituacao(
  child: Pick<Child, 'id' | 'birth_date'>,
  ageRef: { dd: number; mm: number },
  year: number,
  salaAMinAge: number,
  minPct: number,
  pctByChild: Record<string, { pct: number } | undefined>,
): NatalChildSituacao {
  let idade: number | null = null
  let isenta = false

  if (child.birth_date) {
    idade = calculateAgeOnCutoffDate(child.birth_date, year || undefined, ageRef.mm - 1, ageRef.dd)
    // Idade inferior à "Idade Mín." da Sala A (faixas configuradas em
    // Configurações) => "Isenta por idade": elegível sem filtro de frequência.
    isenta = salaAMinAge > 0 && idade < salaAMinAge
  }

  const pctEntry = pctByChild[child.id]
  const pct = pctEntry ? pctEntry.pct : null
  // TODAS as demais crianças passam pelo filtro do % de presença configurado:
  // sem registro de presença NÃO é elegível e % abaixo do mínimo também não;
  // % >= mínimo mostra que atende, mas ainda exige liberação (justificativa).
  const situacao: NatalSituacaoKind = isenta
    ? 'isenta'
    : pct === null
      ? 'nao_elegivel'
      : pct >= minPct
        ? 'atende'
        : 'nao_elegivel'
  const motivo = isenta
    ? `Isenta por idade (idade mín. da Sala A: ${salaAMinAge} anos) — elegível`
    : pct === null
      ? 'Sem registro de presença no ano letivo ativo'
      : pct >= minPct
        ? `Frequência ${pct}% ≥ mínimo de ${minPct}% — requer liberação para receber`
        : `Frequência ${pct}% < mínimo de ${minPct}%`

  return { idade, pct, situacao, motivo }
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
