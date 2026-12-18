migrate(
  (app) => {
    // Regra definida pelo usuário: o sábado de emenda só existe quando o feriado
    // cai na sexta ou na segunda adjacentes ao sábado — feriado em outros dias
    // da semana (ex.: Tiradentes 21/04/2027, quarta-feira) NÃO bloqueia sábados.
    const EMENDA_PROIBIDAS = ['2027-04-17']

    // 1. Remove a entrada de emenda de Tiradentes da lista holidays_2027
    try {
      const holRec = app.findFirstRecordByData('system_settings', 'key', 'holidays_2027')
      let list
      try {
        list = JSON.parse(holRec.getString('value')) ?? []
      } catch (_) {
        list = []
      }
      if (Array.isArray(list)) {
        const filtered = list.filter(
          (h) =>
            !EMENDA_PROIBIDAS.includes(
              String(h && h.date)
                .split('T')[0]
                .split(' ')[0],
            ),
        )
        if (filtered.length !== list.length) {
          holRec.set('value', JSON.stringify(filtered))
          app.save(holRec)
        }
      }
    } catch (_) {
      // chave holidays_2027 não existe nesta cópia — nada a fazer
    }

    // 2. Idem para janelas (janela_feriado) do ano 2027 com data_inicio em 17/04/2027
    const anoRecords = app.findRecordsByFilter('ano_letivo', 'ano = 2027', '', 50, 0)
    for (const ano of anoRecords) {
      const janelas = app.findRecordsByFilter(
        'janela_feriado',
        'ano_letivo_id = "' + ano.id + '"',
        '',
        200,
        0,
      )
      for (const jan of janelas) {
        const ini = String(jan.getString('data_inicio') || '')
          .split('T')[0]
          .split(' ')[0]
        if (EMENDA_PROIBIDAS.includes(ini)) {
          app.delete(jan)
        }
      }
    }

    // 3. Reabilita sabado_letivo órfão de 17/04/2027 (tipo feriado, sem aula):
    // vira letivo e recebe a lesson vinculada àquela data, se houver.
    const sabados = app.findRecordsByFilter(
      'sabado_letivo',
      'data >= "2027-04-17 00:00:00.000Z" && data <= "2027-04-17 23:59:59.000Z"',
      '',
      50,
      0,
    )
    for (const sab of sabados) {
      const tipo = sab.getString('tipo')
      const lessonId = sab.getString('lesson_id')
      if (tipo !== 'letivo' || !lessonId) {
        const aula = app.findRecordsByFilter(
          'lessons',
          'date >= "2027-04-17 00:00:00.000Z" && date <= "2027-04-17 23:59:59.000Z"',
          '',
          1,
          0,
        )
        if (aula.length === 0) {
          continue
        }
        sab.set('tipo', 'letivo')
        sab.set('lesson_id', aula[0].id)
        if (!sab.getString('descricao')) {
          sab.set('descricao', aula[0].getString('central_theme') || 'Aula')
        }
        app.save(sab)
      }
    }
  },
  (app) => {
    // Reversão no-op: o estado anterior já foi corrigido pela regra nova.
  },
)
