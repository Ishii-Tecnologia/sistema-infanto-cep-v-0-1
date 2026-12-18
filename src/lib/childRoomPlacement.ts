import { ClassroomId, ClassroomInfo, Child } from '@/types'

/**
 * Classificação de criança por faixa etária — MESMA regra do cadastro
 * (AcademicContext.classifyChild → classifyClassroomByAge, com corte na data
 * base do ANO LETIVO ATIVO, por padrão 01/03 dele), com um detalhe: aqui a
 * criança fora de qualquer faixa (abaixo da idade mínima, "Pré") NÃO é
 * forçada para a primeira sala — ela fica fora (null) para não entrar numa
 * chamada de sala errada.
 *
 * Usado pela tela de Presença para não depender só do campo `classroom`
 * gravado, que pode estar desatualizado (criança cadastrada sob faixas
 * antigas ou com aniversário corrigido depois da classificação).
 */

/** Sala prevista pela regra de classificação, ou null quando fora de faixa ("Pré"). */
export function expectedClassroomForChild(
  child: Pick<Child, 'birth_date'>,
  classrooms: ClassroomInfo[],
  cutoffYear: number,
  cutoffDateIso?: string,
): ClassroomId | null {
  const age = calculateCutoffAge(child.birth_date, cutoffYear, cutoffDateIso)
  if (age === null) return null

  const rooms = classrooms && classrooms.length > 0 ? classrooms : []
  for (const room of rooms) {
    if (age >= room.minAge && age <= room.maxAge) return room.id
  }
  // Abaixo da menor faixa → "Pré" (fora das salas). Acima da maior faixa →
  // última sala, igual ao frontend de classificação.
  const sorted = [...rooms].sort((a, b) => a.minAge - b.minAge)
  if (sorted.length === 0) return null
  if (age < sorted[0].minAge) return null
  return sorted[sorted.length - 1].id
}

/**
 * Idade da criança na data base do ano letivo (idade "completa até" a data de
 * corte); null sem data. A referência é a data base do ANO LETIVO ATIVO —
 * `cutoffDateIso` (YYYY-MM-DD, ex.: age_base_date do ano ativo) quando
 * informada; sem ela, cai no padrão 01/03 do `cutoffYear`.
 */
export function calculateCutoffAge(
  birthDateStr: string | undefined,
  cutoffYear: number,
  cutoffDateIso?: string,
): number | null {
  if (!birthDateStr) return null
  const clean = birthDateStr.trim().split('T')[0].split(' ')[0]
  const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return null
  const birthYear = parseInt(match[1], 10)
  const birthMonth = parseInt(match[2], 10)
  const birthDay = parseInt(match[3], 10)

  // Data base do ano letivo ativo (age_base_date) tem prioridade; o padrão
  // institucional é 1º de março do ano letivo.
  const base = cutoffDateIso?.trim().split('T')[0].split(' ')[0] ?? ''
  const baseMatch = base.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  const baseYear = baseMatch ? parseInt(baseMatch[1], 10) : cutoffYear
  const baseMonth = baseMatch ? parseInt(baseMatch[2], 10) : 3
  const baseDay = baseMatch ? parseInt(baseMatch[3], 10) : 1

  let age = baseYear - birthYear
  // Aniversário ainda não ocorreu até a data base inclusive → não completou.
  if (birthMonth > baseMonth || (birthMonth === baseMonth && birthDay > baseDay)) age -= 1
  return Math.max(0, age)
}

/**
 * Lista de alunos da chamada: somente crianças dentro da faixa etária da sala
 * (idade na data base do ano letivo ativo).
 */
export function filterChildrenForClassroomRoster(
  children: Child[],
  classroom: ClassroomId,
  classrooms: ClassroomInfo[],
  cutoffYear: number,
  cutoffDateIso?: string,
): Child[] {
  return children.filter((child) => {
    const expected = expectedClassroomForChild(child, classrooms, cutoffYear, cutoffDateIso)
    // Mantém a criança cujo campo gravado é a própria sala e que a regra não
    // reclassifica para outra sala (fora de faixa ou data ausente não entram).
    return expected === classroom
  })
}
