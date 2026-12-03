import pb from '@/lib/pocketbase/client'
import {
  Lesson,
  LessonPlan,
  Attendance,
  AttendancePersonKind,
  ClassroomId,
  AttendanceStatus,
} from '@/types'

export const lessonService = {
  async getAll(year?: number): Promise<Lesson[]> {
    const filter = year ? `year = ${year}` : ''
    const lessons = await pb.collection('lessons').getFullList<Lesson>({
      filter,
      sort: 'date',
    })

    const plans = await pb.collection('lesson_plans').getFullList<LessonPlan>()
    const planMap = new Map<string, LessonPlan[]>()
    for (const p of plans) {
      const list = planMap.get(p.lesson_id) || []
      list.push(p)
      planMap.set(p.lesson_id, list)
    }

    return lessons.map((l) => ({
      ...l,
      plans: planMap.get(l.id) || [],
    }))
  },

  async getById(id: string): Promise<Lesson> {
    const lesson = await pb.collection('lessons').getOne<Lesson>(id)
    const plans = await pb.collection('lesson_plans').getFullList<LessonPlan>({
      filter: `lesson_id = "${id}"`,
    })
    return {
      ...lesson,
      plans,
    }
  },

  async create(data: Partial<Lesson>, plansData?: Partial<LessonPlan>[]): Promise<Lesson> {
    const lesson = await pb.collection('lessons').create<Lesson>(data)

    const plans: LessonPlan[] = []
    if (plansData && plansData.length > 0) {
      for (const p of plansData) {
        const plan = await pb.collection('lesson_plans').create<LessonPlan>({
          lesson_id: lesson.id,
          classroom: p.classroom || 'A',
          title: p.title || `Plano Sala ${p.classroom}`,
          objective: p.objective || '',
          approach: p.approach || '',
          materials: p.materials || '',
          notes: p.notes || '',
        })
        plans.push(plan)
      }
    } else {
      // Cria planos padrão para A, B, C, D
      for (const c of ['A', 'B', 'C', 'D'] as ClassroomId[]) {
        const plan = await pb.collection('lesson_plans').create<LessonPlan>({
          lesson_id: lesson.id,
          classroom: c,
          title: `Plano Sala ${c}: ${data.central_theme || 'Tema do Sábado'}`,
          objective: '',
          approach: '',
          materials: '',
        })
        plans.push(plan)
      }
    }

    return { ...lesson, plans }
  },

  async update(id: string, data: Partial<Lesson>): Promise<Lesson> {
    return pb.collection('lessons').update<Lesson>(id, data)
  },

  async cancelLesson(id: string, reason: string): Promise<Lesson> {
    return pb.collection('lessons').update<Lesson>(id, {
      status: 'canceled',
      cancel_reason: reason,
    })
  },

  async reactivateLesson(id: string): Promise<Lesson> {
    return pb.collection('lessons').update<Lesson>(id, {
      status: 'scheduled',
      cancel_reason: '',
    })
  },

  async updatePlan(planId: string, data: Partial<LessonPlan>): Promise<LessonPlan> {
    return pb.collection('lesson_plans').update<LessonPlan>(planId, data)
  },
}

export const attendanceService = {
  async getByLessonAndClassroom(lessonId: string, classroom: ClassroomId): Promise<Attendance[]> {
    return pb.collection('attendances').getFullList<Attendance>({
      filter: `lesson_id = "${lessonId}" && classroom = "${classroom}"`,
      expand: 'child_id,guardian_id',
    })
  },

  async getByLesson(lessonId: string): Promise<Attendance[]> {
    return pb.collection('attendances').getFullList<Attendance>({
      filter: `lesson_id = "${lessonId}"`,
      expand: 'child_id',
    })
  },

  /**
   * Grava a chamada de uma pessoa da sala. Crianças: personKind 'child' e
   * childId preenchido (person_kind fica implícito). Responsáveis da Sala D:
   * personKind 'guardian', childId null e guardianId preenchido — presenças
   * antigas de crianças continuam intactas (person_kind ausente = 'child').
   */
  async saveAttendance(
    lessonId: string,
    childId: string,
    classroom: ClassroomId,
    status: AttendanceStatus,
    justification?: string,
    notes?: string,
    personKind: AttendancePersonKind = 'child',
    guardianId?: string,
  ): Promise<Attendance> {
    // Chave de unicidade: child_id para crianças, guardian_id para responsáveis.
    const personFilter =
      personKind === 'guardian' ? `guardian_id = "${guardianId}"` : `child_id = "${childId}"`
    const record: Record<string, any> = {
      lesson_id: lessonId,
      classroom,
      status,
      justification: justification || '',
      notes: notes || '',
    }
    if (personKind === 'guardian') {
      record.person_kind = 'guardian'
      record.guardian_id = guardianId
      record.child_id = null
    } else {
      record.child_id = childId
      record.person_kind = 'child'
    }

    // Verificar se já existe
    try {
      const existing = await pb
        .collection('attendances')
        .getFirstListItem<Attendance>(`lesson_id = "${lessonId}" && ${personFilter}`)
      return pb.collection('attendances').update<Attendance>(existing.id, record)
    } catch (_) {
      return pb.collection('attendances').create<Attendance>(record)
    }
  },

  /**
   * Grava a chamada de toda a sala de uma vez: 1 leitura das presenças existentes
   * por aula (em vez de 1 busca por aluno), depois create/update em paralelo com
   * concorrência limitada. Cada requisição usa requestKey nulo para o SDK não
   * cancelar automaticamente chamadas paralelas. Erros não são engolidos.
   */
  async bulkSaveAttendances(
    records: Array<{
      lessonId: string
      childId: string
      classroom: ClassroomId
      status: AttendanceStatus
      justification?: string
      notes?: string
      personKind?: AttendancePersonKind
      guardianId?: string
    }>,
  ): Promise<void> {
    if (records.length === 0) return

    // Uma leitura por aula: mapa "chave da pessoa" -> id da presença existente.
    const lessonIds = [...new Set(records.map((r) => r.lessonId))]
    const existingIdByKey = new Map<string, string>()
    for (const lessonId of lessonIds) {
      const existing = await pb.collection('attendances').getFullList<Attendance>({
        filter: `lesson_id = "${lessonId}"`,
        requestKey: null,
      })
      for (const att of existing) {
        const key =
          att.person_kind === 'guardian' && att.guardian_id
            ? `guardian:${att.guardian_id}`
            : att.child_id
              ? `child:${att.child_id}`
              : ''
        if (key) existingIdByKey.set(`${att.lesson_id}|${key}`, att.id)
      }
    }

    const errors = await runWithConcurrency(records, BULK_SAVE_CONCURRENCY, async (item) => {
      const isGuardian = item.personKind === 'guardian'
      const record: Record<string, any> = {
        lesson_id: item.lessonId,
        classroom: item.classroom,
        status: item.status,
        justification: item.justification || '',
        notes: item.notes || '',
      }
      if (isGuardian) {
        record.person_kind = 'guardian'
        record.guardian_id = item.guardianId
        record.child_id = null
      } else {
        record.person_kind = 'child'
        record.child_id = item.childId
      }
      const key = isGuardian ? `guardian:${item.guardianId}` : `child:${item.childId}`
      const existingId = existingIdByKey.get(`${item.lessonId}|${key}`)
      if (existingId) {
        await pb
          .collection('attendances')
          .update<Attendance>(existingId, record, { requestKey: null })
      } else {
        const created = await pb
          .collection('attendances')
          .create<Attendance>(record, { requestKey: null })
        existingIdByKey.set(`${item.lessonId}|${key}`, created.id)
      }
    })

    if (errors.length > 0) throw errors[0]
  },
}

const BULK_SAVE_CONCURRENCY = 5

/** Executa `worker` sobre `items` com no máximo `limit` em paralelo; devolve os erros. */
async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<unknown[]> {
  const errors: unknown[] = []
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]
      try {
        await worker(item)
      } catch (err) {
        errors.push(err)
      }
    }
  })
  await Promise.all(runners)
  return errors
}
