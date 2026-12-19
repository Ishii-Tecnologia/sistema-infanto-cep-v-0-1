// 0053 — Reativa como "letivo" os sábados do ano letivo 2027 que estão dentro
// do intervalo Data de Início → Data de Encerramento e NÃO são cobertos por
// nenhuma janela ativa (janela_feriado), mas estão gravados como
// recesso/feriado/evento. Caso concreto: 16/10/2027 ('recesso', 'aula normal',
// lesson_id vazio) resíduo da janela já excluída "Reunião da equipe".
//
// Regras:
// - Só afeta ano_letivo com ano=2027.
// - 20/11/2027 (janela "Sábado Dia Nacional de Zumbi e da Consciência Negra")
//   e os sábados de julho/2027 (janelas "Férias de Julho / Recesso Escolar")
//   continuam não-letivos: têm janela ativa cobrindo a data.
// - descricao e lesson_id são PRESERVADOS; quando o vínculo estava vazio, a
//   aula do próprio dia é vinculada e, se estava cancelada por janela antiga,
//   volta a 'scheduled' (presenças e planos nunca excluídos).
// - 17/04/2027 não tem linha em sabado_letivo — nada a converter; a aula
//   "O Sermão da Montanha" não é tocada.
// - Idempotente: linhas convertidas saem do filtro (tipo passa a "letivo"), e
//   rodadas seguintes não encontram nenhuma linha não-letiva sem janela.
//   Em banco vazio é no-op.
// - JSVM PocketBase v0.23+/v0.36: sem countRecords — paginação com
//   findRecordsByFilter em lotes de 100 e offset.
migrate(
  (app) => {
    if (
      !app.hasTable('sabado_letivo') ||
      !app.hasTable('janela_feriado') ||
      !app.hasTable('ano_letivo') ||
      !app.hasTable('lessons')
    ) {
      return
    }

    const pageSize = 100
    const dayOf = (v) => (v ? String(v).split(' ')[0].split('T')[0] : '')

    // 1. Indexa as janelas ativas por ano_letivo (qualquer linha existente em
    //    janela_feriado é ativa — a exclusão remove o registro).
    const janelasPorAno = new Map()
    let offset = 0
    while (true) {
      const batch = app.findRecordsByFilter('janela_feriado', '', 'data_inicio', pageSize, offset)
      if (!batch || batch.length === 0) break
      for (const j of batch) {
        const anoId = j.getString('ano_letivo_id')
        if (!anoId) continue
        if (!janelasPorAno.has(anoId)) janelasPorAno.set(anoId, [])
        janelasPorAno.get(anoId).push({
          ini: dayOf(j.getString('data_inicio')),
          fim: dayOf(j.getString('data_fim')),
        })
      }
      if (batch.length < pageSize) break
      offset += pageSize
    }

    const cobertoPorJanela = (lista, d) =>
      (lista || []).some((j) => j.ini && d >= j.ini && d <= j.fim)

    // 2. Para cada ano letivo 2027, converte as linhas não-letivas sem janela
    offset = 0
    while (true) {
      const anos = app.findRecordsByFilter('ano_letivo', 'ano=2027', 'ano', pageSize, offset)
      if (!anos || anos.length === 0) break
      for (const anoRec of anos) {
        const anoId = anoRec.id
        const start = dayOf(anoRec.getString('data_inicio'))
        let end = dayOf(anoRec.getString('data_fim'))
        if (!end) {
          // Fallback do gerador: último sábado de novembro
          const dt = new Date(Date.UTC(2027, 10, 30, 12, 0, 0))
          dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 1) % 7))
          end = dt.toISOString().split('T')[0]
        }
        if (!start || !end) continue

        const janelas = janelasPorAno.get(anoId) || []
        let converted = 0
        let guard = 0
        while (guard++ < 50) {
          const sabs = app.findRecordsByFilter(
            'sabado_letivo',
            'ano_letivo_id="' +
              anoId +
              '" && data>="' +
              start +
              ' 00:00:00.000Z" && data<="' +
              end +
              ' 23:59:59.000Z" && tipo!="letivo"',
            'data',
            pageSize,
            0,
          )
          if (!sabs || sabs.length === 0) break
          converted = 0
          for (const sab of sabs) {
            const d = dayOf(sab.getString('data'))
            if (!d || cobertoPorJanela(janelas, d)) continue
            sab.set('tipo', 'letivo')
            if (!sab.getString('lesson_id')) {
              const lessons = app.findRecordsByFilter(
                'lessons',
                'year=2027 && date>="' + d + ' 00:00:00.000Z" && date<="' + d + ' 23:59:59.000Z"',
                'date',
                1,
                0,
              )
              if (lessons && lessons.length > 0) {
                const lesson = lessons[0]
                if (lesson.getString('status') === 'canceled') {
                  lesson.set('status', 'scheduled')
                  lesson.set('cancel_reason', '')
                  app.save(lesson)
                }
                sab.set('lesson_id', lesson.id)
              }
            }
            app.save(sab)
            converted++
          }
          if (converted === 0) break
          // Linhas convertidas saíram do filtro; repete até não restar nenhuma
        }
      }
      if (anos.length < pageSize) break
      offset += pageSize
    }

    console.log('[0053] sábados 2027 dentro do intervalo e sem janela reativados como letivo')
  },
  (app) => {
    // down: nada a reverter — correção de dados idempotente; o estado anterior
    // (recesso sem janela) é exatamente o erro.
  },
)
