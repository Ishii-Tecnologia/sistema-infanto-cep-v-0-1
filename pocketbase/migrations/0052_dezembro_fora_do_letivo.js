// 0052 — Dezembro fica FORA das datas letivas.
//
// Converte para Recesso os sábados gravados como "letivo" cuja data cai em
// dezembro (mesmo padrão da migração 0051: desvincula a aula e cancela a aula
// agendada daquele mês). A partir desta versão a geração/sincronização do
// Calendário (calendarGenerator) não cria mais sábados letivos em dezembro.
//
// Regras:
// - Só afeta sabado_letivo tipo="letivo" com mês 12 — 17/04/2027 e os sábados
//   de julho/2027 convertidos para "recesso" (migração 0051) NÃO são tocados.
// - A aula vinculada é desvinculada (lesson_id = ""); aulas agendadas cuja
//   PRÓPRIA data cai em dezembro do mesmo ano são canceladas com motivo
//   "Recesso de Fim de Ano (Dezembro)" (nunca excluídas, para não quebrar
//   vínculos de planos/presenças).
// - Idempotente: rodadas seguintes não encontram sábados "letivo" em dezembro.
//   Em banco vazio é no-op.
migrate(
  (app) => {
    if (!app.hasTable('sabado_letivo') || !app.hasTable('lessons') || !app.hasTable('ano_letivo')) {
      return
    }

    const pageSize = 100
    let convertedSabs = 0
    let canceledLessons = 0

    // 1) Coleta (sem mutação durante a paginação) todos os sábados tipo="letivo"
    //    com data em dezembro — JSVM não aceita countRecords; pagina em lotes.
    let offset = 0
    const decemberSabs = []
    while (true) {
      const page = app.findRecordsByFilter(
        'sabado_letivo',
        'tipo="letivo"',
        'data',
        pageSize,
        offset,
      )
      if (!page || page.length === 0) break
      for (const sab of page) {
        // data gravada como "YYYY-MM-DD HH:mm:ss.SSSZ" → mês = chars 5..6
        const dataStr = String(sab.getString('data') || '')
        if (dataStr.length >= 7 && dataStr.slice(5, 7) === '12') {
          decemberSabs.push(sab)
        }
      }
      if (page.length < pageSize) break
      offset += pageSize
    }

    // 2) Converte cada sábado de dezembro para recesso e cancela as aulas
    //    agendadas daquele mês (mesmo padrão dos dias de recesso da 0051).
    for (const sab of decemberSabs) {
      const anoId = sab.getString('ano_letivo_id')
      const dataStr = String(sab.getString('data') || '')
      const anoNum = dataStr.slice(0, 4) // "YYYY" do mês de dezembro

      sab.set('tipo', 'recesso')
      sab.set('descricao', 'Recesso de Fim de Ano (Dezembro)')
      sab.set('lesson_id', '')
      app.save(sab)
      convertedSabs++

      if (!anoId || !/^\d{4}$/.test(anoNum)) continue

      // Aulas agendadas em dezembro do mesmo ano -> canceladas
      let guard = 0
      while (guard < 20) {
        guard++
        const lessons = app.findRecordsByFilter(
          'lessons',
          'year=' +
            parseInt(anoNum, 10) +
            ' && date>="' +
            anoNum +
            '-12-01 00:00:00.000Z" && date<="' +
            anoNum +
            '-12-31 23:59:59.000Z" && status="scheduled"',
          'date',
          pageSize,
          0,
        )
        if (!lessons || lessons.length === 0) break
        for (const lesson of lessons) {
          lesson.set('status', 'canceled')
          lesson.set('cancel_reason', 'Recesso de Fim de Ano (Dezembro)')
          app.save(lesson)
          canceledLessons++
        }
        if (lessons.length < pageSize) break
        // registros convertidos saem do filtro (status deixa de ser "scheduled"):
        // repete do offset 0 até não restar nenhum
      }
    }

    console.log(
      '[0052] sábados letivos de dezembro convertidos para recesso: ' +
        convertedSabs +
        ' | aulas agendadas de dezembro canceladas: ' +
        canceledLessons,
    )
  },
  (app) => {
    // down: nada a reverter — a correção é de dados idempotente e o estado
    // anterior (sábados letivos em dezembro) é exatamente o erro.
  },
)
