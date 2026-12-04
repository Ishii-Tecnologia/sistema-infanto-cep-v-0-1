import { isBelowMinAge } from '@/services/natalEligibility'
import { calculateAgeOnCutoffDate } from '@/lib/academic'

/**
 * Idade em texto completo da criança, com referência 01/03 do ano corrente
 * (mesma convenção de classificação de salas do sistema — calculateAgeOnCutoffDate).
 */
export function ageLabelFromBirthDate(birthDate?: string): string {
  if (!birthDate) return ''
  const age = calculateAgeOnCutoffDate(birthDate) // referência 01/03 do ano corrente
  return `${age} anos`
}

export { isBelowMinAge }
