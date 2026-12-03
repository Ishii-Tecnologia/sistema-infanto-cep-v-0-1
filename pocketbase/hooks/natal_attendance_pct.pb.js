//
// Percentual de presença das CRIANÇAS no ano letivo ATIVO (Festa de Natal).
//
// GET /ceps/natal-attendance-pct
//   -> { year: <ano ativo>, children: { "<child_id>": { total_lessons, present, pct } } }
//
// Denominador = aulas da SALA da criança (campo `classroom` das presenças
// registradas) que têm PELO MENOS UMA presença lançada (chamada lançada) no ano
// letivo ativo — aulas sem chamada não penalizam. Numerador = presenças da
// criança com status "present" OU "justified" (falta justificada conta como
// presença, decisão do requisito).
//
// A agregação é feita NO SERVIDOR (JSVM percorre attendances em páginas de 500)
// para não carregar todas as presenças do ano no cliente. A rota devolve por
// child_id: total de aulas com chamada lançadas da sua sala, presenças e
// percentual (0–100, arredondado para cima em 1 casa).
//
// IMPORTANTE (limitação da JSVM do PocketBase): callbacks rodam em um pool de
// VMs separado — NADA de escopo top-level pode ser referenciado dentro deles.
routerAdd(
  'GET',
  '/ceps/natal-attendance-pct',
  (e) => {
    const app = e.app

    // 1. Ano letivo ativo (status = "ativo"); fallback: maior `ano` cadastrado.
    let year = 0
    try {
      const active = app.findFirstRecordByFilter('ano_letivo', 'status = "ativo"', '-ano')
      if (active) year = active.getInt('ano')
    } catch (_) {
      year = 0
    }
    if (!year) {
      try {
        const latest = app.findFirstRecordByFilter('ano_letivo', '', '-ano')
        if (latest) year = latest.getInt('ano')
      } catch (_) {
        year = 0
      }
    }
    if (!year) {
      return e.json(200, { year: 0, children: {} })
    }

    // 2. Aulas do ano ativo: id -> sala via presenças (a sala da aula na
    //    prática é a da chamada). Conta por sala quantas aulas distintas têm
    //    chamada lançada (>= 1 presença registrada).
    const lessonsByYear = app.findRecordsByFilter('lessons', 'year = "' + year + '"', '', 0, 0)
    const lessonExists = {}
    for (const l of lessonsByYear) {
      lessonExists[l.getString('id')] = true
    }

    const pageSize = 500

    // 3. Presença: percorre attendances do ano ativo (por lesson_id do ano) uma
    //    única vez, agregando:
    //      - lessonRooms[lessonId] = Set de salas com presença lançada
    //      - perChild[childId][roomId] = { present, total_lessons_ids... }
    //    Como um child_id pertence a UMA sala, guardamos por criança o conjunto
    //    de lesson_ids onde ela tem registro e a sala da presença.
    const childLessonRooms = {} // childId -> { lessonId -> classroom }
    const childPresent = {} // childId -> Set de lessonIds presentes/justificadas

    let offset = 0
    for (;;) {
      const recs = app.findRecordsByFilter('attendances', '', '', pageSize, offset)
      if (recs.length === 0) break
      for (const rec of recs) {
        const lessonId = rec.getString('lesson_id')
        if (!lessonId || !lessonExists[lessonId]) continue // aula de outro ano
        const kind = rec.getString('person_kind')
        const isGuardian = kind === 'guardian'
        if (isGuardian) continue // sacolinha considera apenas CRIANÇAS
        const childId = rec.getString('child_id')
        if (!childId) continue

        const classroom = rec.getString('classroom')
        const status = rec.getString('status')

        if (!childLessonRooms[childId]) childLessonRooms[childId] = {}
        childLessonRooms[childId][lessonId] = classroom

        if (status === 'present' || status === 'justified') {
          if (!childPresent[childId]) childPresent[childId] = {}
          childPresent[childId][lessonId] = true
        }
      }
      if (recs.length < pageSize) break
      offset += pageSize
    }

    // 4. Aulas com chamada lançada POR SALA (>= 1 presença no ano ativo) —
    //    derivado do passo 3: conta lesson_id distintos por classroom vistos.
    const roomLaunchedLessons = {} // classroom -> Set de lessonIds
    for (const childId of Object.keys(childLessonRooms)) {
      for (const lessonId of Object.keys(childLessonRooms[childId])) {
        const room = childLessonRooms[childId][lessonId]
        if (!roomLaunchedLessons[room]) roomLaunchedLessons[room] = {}
        roomLaunchedLessons[room][lessonId] = true
      }
    }

    // 5. Monta o resultado por criança: denominador = aulas da sala da criança
    //    com chamada lançada no ano ativo (não todas as aulas do calendário);
    //    numerador = presença/justificada nos lessonIds do childPresent.
    const children = {}
    for (const childId of Object.keys(childLessonRooms)) {
      const roomsSeen = {}
      for (const lessonId of Object.keys(childLessonRooms[childId])) {
        roomsSeen[childLessonRooms[childId][lessonId]] = true
      }
      const roomIds = Object.keys(roomsSeen)
      // A criança pertence a uma sala; se houver registros em salas distintas
      // (movimentação), usa a que tiver mais aulas lançadas como referência.
      let bestRoom = ''
      let bestCount = -1
      for (const roomId of roomIds) {
        const count = Object.keys(roomLaunchedLessons[roomId] || {}).length
        if (count > bestCount) {
          bestCount = count
          bestRoom = roomId
        }
      }

      const totalLessons = Object.keys(roomLaunchedLessons[bestRoom] || {}).length
      const presentCount = Object.keys(childPresent[childId] || {}).length
      const pct =
        totalLessons > 0 ? Math.min(100, Math.round((presentCount / totalLessons) * 1000) / 10) : 0

      children[childId] = {
        classroom: bestRoom,
        total_lessons: totalLessons,
        present: presentCount,
        pct: pct,
      }
    }

    return e.json(200, { year: year, children: children })
  },
  $apis.requireAuth('users'),
)
