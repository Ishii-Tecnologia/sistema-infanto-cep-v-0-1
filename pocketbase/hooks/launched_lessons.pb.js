//
// IDs das aulas com presença já lançada, por sala (tela /presenca).
//
// GET /ceps/launched-lessons?classroom=A  ->  { classroom: "A", lesson_ids: [...] }
// GET /ceps/launched-lessons              ->  { A: [...], B: [...], C: [...], D: [...] }
//
// Lê APENAS a coleção launched_lessons_cache (uma linha por lesson_id +
// classroom que já tem presença), mantida em sincronia pelos hooks de
// attendance-bulk e de attendances (migração 0046 fez o backfill). Assim a
// rota responde rápido mesmo com dezenas de milhares de presenças — nenhum
// varredura da coleção attendances acontece aqui.
//
// IMPORTANTE (limitação da JSVM do PocketBase): callbacks rodam em um pool de
// VMs separado — NADA de escopo top-level pode ser referenciado dentro deles.
routerAdd(
  'GET',
  '/ceps/launched-lessons',
  (e) => {
    const app = e.app

    let classroomParam = ''
    try {
      const query = e.requestInfo().query
      if (query && typeof query === 'object') {
        classroomParam = String(query.classroom || '')
      }
    } catch (_) {
      classroomParam = ''
    }

    const validRooms = ['A', 'B', 'C', 'D']
    const rooms = validRooms.indexOf(classroomParam) !== -1 ? [classroomParam] : validRooms

    // Ordenação por created preserva a ordem de lançamento das aulas (a lista
    // antiga, derivada da varredura de attendances, também seguia a ordem de
    // inserção das presenças).
    const pageSize = 500
    const result = {}
    for (const room of rooms) {
      const ids = []
      let offset = 0
      for (;;) {
        const recs = app.findRecordsByFilter(
          'launched_lessons_cache',
          'classroom = "' + room + '"',
          'created',
          pageSize,
          offset,
        )
        for (const rec of recs) {
          const lessonId = rec.getString('lesson_id')
          if (lessonId) ids.push(lessonId)
        }
        if (recs.length < pageSize) break
        offset += pageSize
      }
      result[room] = ids
    }

    if (validRooms.indexOf(classroomParam) !== -1) {
      return e.json(200, { classroom: classroomParam, lesson_ids: result[classroomParam] })
    }
    return e.json(200, result)
  },
  $apis.requireAuth('users'),
)
