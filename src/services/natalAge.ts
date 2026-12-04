import { calculateAgeOnCutoffDate } from '@/lib/academic'
import { AGE_REFERENCE_DATE_KEY } from '@/services/natalEligibility'

/**
 * Idade em texto completo da criança, calculada na data de referência
 * configurada em system_settings (chave age_reference_date, default 01/03 do
 * ano corrente) — mesma convenção de classificação de salas do sistema.
 */
export function ageLabelFromBirthDate(birthDate?: string, refDD = 1, refMM = 3): string {
  if (!birthDate) return ''
  const age = calculateAgeOnCutoffDate(birthDate, undefined, refMM - 1, refDD)
  return `${age} anos`
}

export { AGE_REFERENCE_DATE_KEY }
