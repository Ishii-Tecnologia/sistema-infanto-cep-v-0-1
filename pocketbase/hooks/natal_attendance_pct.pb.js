//
// Percentual de presença das CRIANÇAS no ano letivo ATIVO (Festa de Natal).
//
// GET /ceps/natal-attendance-pct
//   -> { year: <ano ativo>, children: { "<child_id>": { total_lessons, present, pct } } }
//
// A cada aula com chamada lançada, o sistema grava UMA linha em attendances por
// criança (person_kind = "child"), com a sala onde a chamada foi feita. O
// denominador é o conjunto de aulas em que a PRÓPRIA CRIANÇA tem registro de
// chamada no ano ativo — ou seja, as aulas em que ela foi incluída em alguma
// sala, mesmo que tenha mudado de sala durante o ano (a sala antiga deixa de
// lançar para ela e a nova passa a lançar). O numerador são as presenças
// ("present") e faltas justificadas ("justified") dessas aulas. Assim o
// percentual reflete as presenças realmente lançadas para a criança,
// independente de mudança de sala ou de o campo children.classroom estar
// desatualizado.
//
// A agregação é feita NO SERVIDOR (JSVM percorre attendances em páginas de 500,
// com sort determinístico para a paginação não pular nem repetir registros)
// para não carregar todas as presenças do ano no cliente. A rota devolve por
// child_id: total de aulas com chamada lançada para ela, presenças e percentual
// (0–100, arredondado em 1 casa).
//
// IMPORTANTE (limitação da JSVM do PocketBase): callbacks rodam em um pool de
// VMs separado — NADA de escopo top-level pode ser referenciado dentro deles.
routerAdd(
  'GET',
  '/ceps/natal-attendance-pct',
  (e) => {
    const app = e.app

    // 1. Ano letivo ativo (status = "ativo"); fallbacks: system_settings
    //    (chave school_year, JSON com campo year) e depois maior `ano`
    //    cadastrado em ano_letivo.
    let year = 0
    try {
      const active = app.findFirstRecordByFilter('ano_letivo', 'status = "ativo"', '-ano')
      if (active) year = active.getInt('ano')
    } catch (_) {
      year = 0
    }
    if (!year) {
      try {
        const sy = app.findFirstRecordByFilter('system_settings', 'key = "school_year"', '', 1, 0)
        const parsed = JSON.parse(sy.getString('value') || '{}')
        if (typeof parsed.year === 'number' && parsed.year > 0) year = parsed.year
        else if (parsed.year) year = Number(parsed.year) || 0
      } catch (_) {
        year = 0
      }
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

    // 2. Aulas do ano ativo: id -> true (qualquer sala). Comparação NUMÉRICA
    //    via parâmetro ligado (year é campo number; string pode não casar).
    const lessonsByYear = app.findRecordsByFilter('lessons', 'year = {:year}', '', 0, 0, {
      year: year,
    })
    const lessonExists = {}
    for (const l of lessonsByYear) {
      lessonExists[l.getString('id')] = true
    }

    const pageSize = 500

    // 3. Percorre attendances do ano ativo UMA única vez agregando por criança:
    //      childLessons[childId] = Set de lesson_ids COM chamada lançada p/ ela
    //      childPresent[childId] = Set de lesson_ids presentes/justificadas
    const childLessons = {} // childId -> { lessonId -> true }
    const childPresent = {} // childId -> { lessonId -> true }

    let scanned = 0
    let offset = 0
    for (;;) {
      // Sort determinístico: sem ele a ordem entre páginas é indefinida e a
      // paginação pode pular/repetir registros.
      const recs = app.findRecordsByFilter('attendances', '', 'id', pageSize, offset)
      if (recs.length === 0) break
      scanned += recs.length
      for (const rec of recs) {
        const lessonId = rec.getString('lesson_id')
        if (!lessonId || !lessonExists[lessonId]) continue // aula de outro ano
        if (rec.getString('person_kind') === 'guardian') continue // só crianças
        const childId = rec.getString('child_id')
        if (!childId) continue

        if (!childLessons[childId]) childLessons[childId] = {}
        childLessons[childId][lessonId] = true

        const status = rec.getString('status')
        if (status === 'present' || status === 'justified') {
          if (!childPresent[childId]) childPresent[childId] = {}
          childPresent[childId][lessonId] = true
        }
      }
      if (recs.length < pageSize) break
      offset += pageSize
    }

    // 4. Monta o resultado por criança: denominador = aulas com chamada lançada
    //    PARA a criança no ano ativo; numerador = presença/justificada nelas.
    const children = {}
    for (const childId of Object.keys(childLessons)) {
      const totalLessons = Object.keys(childLessons[childId]).length
      const presentCount = Object.keys(childPresent[childId] || {}).length
      const pct =
        totalLessons > 0 ? Math.min(100, Math.round((presentCount / totalLessons) * 1000) / 10) : 0

      children[childId] = {
        total_lessons: totalLessons,
        present: presentCount,
        pct: pct,
      }
    }

    // Diagnóstico: aparece no stream "hooks" dos logs do backend.
    console.log(
      '[natal-attendance-pct] ano=' +
        year +
        ' aulas=' +
        Object.keys(lessonExists).length +
        ' children=' +
        Object.keys(children).length +
        ' registros=' +
        scanned,
    )

    return e.json(200, {
      year: year,
      children: children,
      // Carimbo de geração: permite confirmar no cliente que a resposta veio da
      // versão ATUAL do hook (deploy antigo responde sem este campo).
      generated_at: new Date().toISOString(),
      registros_varridos: scanned,
    })
  },
  $apis.requireAuth('users'),
)
