import { ClassroomId, Lesson, LessonPlan } from '@/types'
import { lessonService } from '@/services/lessons'

export interface CopyClassroomPlansResult {
  copied: number
  /** Sábados (datas ISO) cujos planos foram copiados. */
  dates: string[]
}

/**
 * Copia os planos de aula (título, objetivo, abordagem, material) de uma sala
 * para outra, em todos os sábados do calendário pedagógico.
 *
 * Para cada sábado com plano na sala origem:
 *  1. Garante que exista plano da sala destino (cria um em branco se não houver).
 *  2. Sobrescreve o plano destino com o conteúdo da sala origem.
 *
 * Só grava em lesson_plans — não mexe em lessons nem em suas datas, então não
 * há risco de colisão no índice único idx_lessons_date.
 */
export async function copyClassroomPlans(
  lessons: Lesson[],
  sourceClassroom: ClassroomId,
  targetClassroom: ClassroomId,
  onProgress?: (copied: number, total: number) => void,
): Promise<CopyClassroomPlansResult> {
  const copiedDates: string[] = []
  const withPlans = lessons.filter((l) =>
    (l.plans || []).some((p) => p.classroom === sourceClassroom),
  )

  for (const lesson of withPlans) {
    const sourcePlan = (lesson.plans || []).find((p) => p.classroom === sourceClassroom)
    if (!sourcePlan) continue

    let targetPlan: LessonPlan | undefined = (lesson.plans || []).find(
      (p) => p.classroom === targetClassroom,
    )

    if (!targetPlan) {
      // Plano destino ausente: cria em branco primeiro (mesma regra do
      // lessonService.create para as 4 salas).
      targetPlan = await lessonService.createPlan(lesson.id, {
        classroom: targetClassroom,
        title: '',
        objective: '',
        approach: '',
        materials: '',
      })
    }

    await lessonService.updatePlan(targetPlan.id, {
      title: sourcePlan.title,
      objective: sourcePlan.objective,
      approach: sourcePlan.approach,
      materials: sourcePlan.materials,
      notes: sourcePlan.notes,
    })

    copiedDates.push(lesson.date ? lesson.date.slice(0, 10) : lesson.id)
    onProgress?.(copiedDates.length, withPlans.length)
  }

  return { copied: copiedDates.length, dates: copiedDates }
}
