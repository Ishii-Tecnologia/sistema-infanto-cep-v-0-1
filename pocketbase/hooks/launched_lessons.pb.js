//
// IDs das aulas com presença já lançada, por sala (tela /presenca).
//
// O frontend paginava a coleção attendances inteira da sala (500/página, às
// vezes dezenas de milhares de registros) só para extrair os lesson_id
// distintos — pesado no 4G e a cada troca de sala. Esta rota faz a mesma
// extração NO SERVIDOR (SQLite local) e devolve apenas a lista de IDs.
//
// GET /ceps/launched-lessons?classroom=A  ->  { classroom: "A", lesson_ids: [...] }
// GET /ceps/launched-lessons              ->  { A: [...], B: [...], C: [...], D: [...] }
//
// A JSVM não tem "SELECT DISTINCT": percorre as presenças da sala em páginas de
// 500 e deduplica em um mapa. Leitura apenas — nada é gravado.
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

    const pageSize = 500
    const result = {}
    for (const room of rooms) {
      const ids = {}
      let offset = 0
      for (;;) {
        const records = app.findRecordsByFilter(
          'attendances',
          'classroom = "' + room + '"',
          '',
          pageSize,
          offset,
        )
        for (const rec of records) {
          const lessonId = rec.getString('lesson_id')
          if (lessonId) {
            ids[lessonId] = true
          }
        }
        if (records.length < pageSize) break
        offset += pageSize
      }
      result[room] = Object.keys(ids)
    }

    if (validRooms.indexOf(classroomParam) !== -1) {
      return e.json(200, { classroom: classroomParam, lesson_ids: result[classroomParam] })
    }
    return e.json(200, result)
  },
  $apis.requireAuth('users'),
)
