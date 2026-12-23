import pb from '@/lib/pocketbase/client'
import {
  Lesson,
  LessonPlan,
  Attendance,
  AttendancePersonKind,
  ClassroomId,
  AttendanceStatus,
} from '@/types'

/** Resposta da rota GET /ceps/launched-lessons?classroom=X (pb_hook). */
export interface LaunchedLessonsResponse {
  classroom?: string
  lesson_ids?: string[]
}

export const lessonService = {
  async getAll(year?: number): Promise<Lesson[]> {
    const filter = year ? `year = ${year}` : ''
    // Aulas e planos em paralelo: eram sequenciais e atrasavam o primeiro
    // render das telas que listam os sábados letivos.
    const [lessons, plans] = await Promise.all([
      pb.collection('lessons').getFullList<Lesson>({
        filter,
        sort: 'date',
        requestKey: null,
      }),
      pb.collection('lesson_plans').getFullList<LessonPlan>({ requestKey: null }),
    ])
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
    const lesson = await pb.collection('lessons').getOne<Lesson>(id, { requestKey: null })
    const plans = await pb.collection('lesson_plans').getFullList<LessonPlan>({
      filter: `lesson_id = "${id}"`,
      requestKey: null,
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

  /** Cria um plano de aula avulso para uma sala (usado ao copiar planos). */
  async createPlan(lessonId: string, data: Partial<LessonPlan>): Promise<LessonPlan> {
    return pb.collection('lesson_plans').create<LessonPlan>({
      lesson_id: lessonId,
      classroom: data.classroom || 'A',
      title: data.title || '',
      objective: data.objective || '',
      approach: data.approach || '',
      materials: data.materials || '',
      notes: data.notes || '',
    })
  },
}

export const attendanceService = {
  async getByLessonAndClassroom(lessonId: string, classroom: ClassroomId): Promise<Attendance[]> {
    // Sem expand: os consumidores (chamada da sala) usam apenas os campos
    // escalares (child_id/guardian_id/status/...), e o expand de 80+ relações
    // pesava muito no carregamento da chamada.
    return pb.collection('attendances').getFullList<Attendance>({
      filter: `lesson_id = "${lessonId}" && classroom = "${classroom}"`,
      requestKey: null,
    })
  },

  async getByLesson(lessonId: string): Promise<Attendance[]> {
    return pb.collection('attendances').getFullList<Attendance>({
      filter: `lesson_id = "${lessonId}"`,
      expand: 'child_id',
    })
  },

  /**
   * IDs das aulas que já têm PELO MENOS UM registro de presença gravado na
   * sala informada — base do badge "✓ Lançada" no seletor de Sábado Letivo e
   * da pré-seleção da próxima aula a lançar.
   *
   * Caminho rápido: rota no servidor (GET /ceps/launched-lessons?classroom=X),
   * que deduplica os lesson_id localmente e devolve só a lista de IDs —
   * presenças de uma sala chegam a dezenas de milhares e não podem atravessar
   * a rede a cada troca de sala. Sem a rota (backend antigo), mantém o
   * fallback de leitura paginada.
   */
  async getLaunchedLessonIds(classroom: ClassroomId): Promise<string[]> {
    try {
      const res = await pb.send<LaunchedLessonsResponse>('/ceps/launched-lessons', {
        method: 'GET',
        query: { classroom },
        requestKey: null,
      })
      if (res && Array.isArray(res.lesson_ids)) {
        return res.lesson_ids
      }
      // Resposta inesperada: cai para o caminho clássico abaixo.
    } catch (err: any) {
      const status = err?.status || err?.statusCode
      // Erro de auth/negócio: propaga (não adianta repetir 4 páginas).
      if (status && status !== 404 && status !== 405) {
        throw err
      }
      // Rota inexistente (deploy antigo): usa o fallback paginado.
      console.warn('Rota launched-lessons indisponível; usando leitura paginada:', err)
    }

    const ids = new Set<string>()
    const perPage = 500
    // Primeira página define o total; páginas seguintes (raro: mais de 500
    // presenças na sala) são buscadas em paralelo.
    const first = await pb.collection('attendances').getList<Attendance>(1, perPage, {
      filter: `classroom = "${classroom}"`,
      fields: 'lesson_id',
      requestKey: null,
    })
    for (const att of first.items) {
      if (att.lesson_id) ids.add(att.lesson_id)
    }
    const totalPages = Math.ceil(first.totalItems / perPage)
    if (totalPages > 1) {
      const rest = await Promise.all(
        Array.from({ length: totalPages - 1 }, (_, i) =>
          pb.collection('attendances').getList<Attendance>(i + 2, perPage, {
            filter: `classroom = "${classroom}"`,
            fields: 'lesson_id',
            requestKey: null,
          }),
        ),
      )
      for (const res of rest) {
        for (const att of res.items) {
          if (att.lesson_id) ids.add(att.lesson_id)
        }
      }
    }
    return [...ids]
  },

  /**
   * IDs das aulas com presença já lançada em QUALQUER sala — mesma definição
   * de "lançada" da tela /presenca (≥ 1 registro de presença na aula+sala).
   * Usa a rota GET /ceps/launched-lessons sem parâmetro (lê o cache
   * launched_lessons_cache no servidor); sem a rota, cai para a consulta
   * por sala do método acima.
   */
  async getAllLaunchedLessonIds(): Promise<string[]> {
    try {
      const res = await pb.send<Record<string, unknown>>('/ceps/launched-lessons', {
        method: 'GET',
        requestKey: null,
      })
      const out = new Set<string>()
      if (res && typeof res === 'object' && !Array.isArray(res)) {
        for (const room of ['A', 'B', 'C', 'D'] as ClassroomId[]) {
          const ids = res[room]
          if (Array.isArray(ids)) {
            for (const id of ids) {
              if (id) out.add(String(id))
            }
          }
        }
      }
      if (out.size > 0) return [...out]
      // Resposta inesperada: cai para o caminho por sala abaixo.
    } catch (err: any) {
      const status = err?.status || err?.statusCode
      // Erro de auth/negócio: propaga. Rota inexistente: usa o fallback.
      if (status && status !== 404 && status !== 405) {
        throw err
      }
      console.warn(
        'Rota launched-lessons (todas as salas) indisponível; consultando por sala:',
        err,
      )
    }

    const rooms: ClassroomId[] = ['A', 'B', 'C', 'D']
    const lists = await Promise.all(
      rooms.map((room) => this.getLaunchedLessonIds(room).catch(() => [] as string[])),
    )
    return [...new Set(lists.flat())]
  },

  /**
   * Limpa a chamada de uma aula+sala: apaga TODOS os registros de presença
   * (attendances) daquela aula naquela sala, deixando o lançamento em aberto.
   * O servidor (POST /ceps/attendance-clear) apaga em transação e o hook de
   * cache launched_lessons_cache_sync remove a linha correspondente do cache.
   * Permissão (validada também no servidor): admin, ou professor atribuído à
   * sala informada.
   */
  async clearLessonAttendance(lessonId: string, classroom: ClassroomId): Promise<number> {
    const res = await pb.send<{ deleted?: number }>('/ceps/attendance-clear', {
      method: 'POST',
      body: { lesson_id: lessonId, classroom },
      requestKey: null,
    })
    return typeof res?.deleted === 'number' ? res.deleted : 0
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
   * Grava a chamada de toda a sala em UMA única requisição (POST
   * /ceps/attendance-bulk): o backend grava tudo dentro de uma transação.
   * Se a rota não responder (backend antigo), cai para o modo por-pessoa.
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

    // Caminho rápido: 1 requisição para a chamada inteira.
    try {
      const res = await pb.send<{ saved?: number; created?: number; updated?: number }>(
        '/ceps/attendance-bulk',
        {
          method: 'POST',
          body: {
            lesson_id: records[0].lessonId,
            records: records.map((r) => ({
              classroom: r.classroom,
              status: r.status,
              justification: r.justification || '',
              notes: r.notes || '',
              person_kind: r.personKind || 'child',
              child_id: r.childId || '',
              guardian_id: r.guardianId || '',
            })),
          },
        },
      )
      if (res && typeof res.saved === 'number') {
        return
      }
      // Rota respondeu mas sem o formato esperado: trata como indisponível.
      throw Object.assign(new Error('Resposta inesperada do servidor.'), { status: 404 })
    } catch (bulkErr: any) {
      // Erro de validação/negócio da rota em lote: propaga (não faz sentido
      // repetir pessoa por pessoa). Falha de infraestrutura (rota inexistente /
      // 404): cai para o modo por-pessoa abaixo.
      const status = bulkErr?.status || bulkErr?.statusCode
      if (status && status !== 404 && status !== 405) {
        throw bulkErr
      }
      console.warn('Gravação em lote indisponível; usando gravação por pessoa:', bulkErr)
    }

    // Modo compatibilidade: 1 leitura das presenças existentes por aula, depois
    // create/update em paralelo com concorrência limitada.

    // Uma leitura por aula: mapa "chave da pessoa" -> id da presença existente.
    const lessonIds = [...new Set(records.map((r) => r.lessonId))]
    const existingIdByKey = new Map<string, string>()
    for (const lessonId of lessonIds) {
      // Pagina a leitura completa: salas com muitos alunos (Sala D inclui
      // responsáveis) podem passar de 1 página padrão do SDK (30 registros).
      let page = 1
      const perPage = 500
      while (true) {
        const existing = await pb.collection('attendances').getList<Attendance>(page, perPage, {
          filter: `lesson_id = "${lessonId}"`,
          requestKey: null,
        })
        for (const att of existing.items) {
          const key =
            att.person_kind === 'guardian' && att.guardian_id
              ? `guardian:${att.guardian_id}`
              : att.child_id
                ? `child:${att.child_id}`
                : ''
          if (key) existingIdByKey.set(`${att.lesson_id}|${key}`, att.id)
        }
        if (existing.items.length < perPage) break
        page++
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
      const mapKey = `${item.lessonId}|${key}`
      await saveAttendanceRecord(record, mapKey, existingIdByKey, item)
    })

    if (errors.length > 0) throw errors[0]
  },
}

/**
 * Grava um registro de presença com auto-reparo:
 * - se o create bate no índice único (linha legada com person_kind vazio ou
 *   criada por outro dispositivo entre a leitura inicial e o create), localiza
 *   a linha pela pessoa (lesson + child/guardian) e a atualiza;
 * - se o erro for 429 (rate limit), tenta de novo com espera exponencial.
 * Assim o lote nunca falha por corrida nem por rajada de requisições.
 */
async function saveAttendanceRecord(
  record: Record<string, any>,
  mapKey: string,
  existingIdByKey: Map<string, string>,
  item: {
    lessonId: string
    childId: string
    personKind?: AttendancePersonKind
    guardianId?: string
  },
): Promise<void> {
  const isGuardian = item.personKind === 'guardian'
  const personFilter = isGuardian
    ? `lesson_id = "${item.lessonId}" && guardian_id = "${item.guardianId}"`
    : `lesson_id = "${item.lessonId}" && child_id = "${item.childId}"`

  let repairTried = false
  let attempt = 0
  while (true) {
    attempt++
    try {
      const existingId = existingIdByKey.get(mapKey)
      if (existingId) {
        const updated = await pb
          .collection('attendances')
          .update<Attendance>(existingId, record, { requestKey: null })
        existingIdByKey.set(mapKey, updated.id)
      } else {
        const created = await pb
          .collection('attendances')
          .create<Attendance>(record, { requestKey: null })
        existingIdByKey.set(mapKey, created.id)
      }
      return
    } catch (err: any) {
      const status = err?.status || err?.statusCode
      const isRateLimit = status === 429 || String(err?.message || '').includes('Too Many Requests')
      if (isRateLimit && attempt <= BULK_SAVE_MAX_RETRIES) {
        await sleep(BULK_RETRY_BASE_DELAY * Math.pow(2, attempt - 1) + Math.random() * 150)
        continue
      }
      // Falha no create sem id conhecido: pode ser violação do índice único
      // (a linha existe, mas não estava no mapa inicial). Repara uma única vez
      // localizando pela pessoa e atualizando; se não achar, tenta criar de novo.
      if (!existingIdByKey.get(mapKey) && !repairTried) {
        repairTried = true
        try {
          const existing = await pb
            .collection('attendances')
            .getFirstListItem<Attendance>(personFilter, { requestKey: null })
          existingIdByKey.set(mapKey, existing.id)
          continue
        } catch (_) {
          continue
        }
      }
      throw err
    }
  }
}

const BULK_SAVE_CONCURRENCY = 5
const BULK_SAVE_MAX_RETRIES = 3
const BULK_RETRY_BASE_DELAY = 400

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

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
