import { ClassroomId, ClassroomInfo, Child } from '@/types'

/**
 * Classificação de criança por faixa etária — MESMA regra do cadastro
 * (AcademicContext.classifyChild → classifyClassroomByAge, com corte de
 * 01/03 do ano letivo), com um detalhe: aqui a criança fora de qualquer
 * faixa (abaixo da idade mínima, "Pré") NÃO é forçada para a primeira sala —
 * ela fica fora (null) para não entrar numa chamada de sala errada.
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
): ClassroomId | null {
  const age = calculateCutoffAge(child.birth_date, cutoffYear)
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

/** Idade da criança em 01/03 do ano de corte (idade "completa até 01/03"); null sem data. */
export function calculateCutoffAge(
  birthDateStr: string | undefined,
  cutoffYear: number,
): number | null {
  if (!birthDateStr) return null
  const clean = birthDateStr.trim().split('T')[0].split(' ')[0]
  const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return null
  const birthYear = parseInt(match[1], 10)
  const birthMonth = parseInt(match[2], 10)
  const birthDay = parseInt(match[3], 10)
  let age = cutoffYear - birthYear
  // Aniversário ainda não ocorreu até 01/03 inclusive → não completou.
  if (birthMonth > 3 || (birthMonth === 3 && birthDay > 1)) age -= 1
  return Math.max(0, age)
}

/** Lista de alunos da chamada: somente crianças na faixa etária da sala (regra 01/03). */
export function filterChildrenForClassroomRoster(
  children: Child[],
  classroom: ClassroomId,
  classrooms: ClassroomInfo[],
  cutoffYear: number,
): Child[] {
  return children.filter((child) => {
    const expected = expectedClassroomForChild(child, classrooms, cutoffYear)
    // Mantém a criança cujo campo gravado é a própria sala e que a regra não
    // reclassifica para outra sala (fora de faixa ou data ausente não entram).
    return expected === classroom
  })
}
