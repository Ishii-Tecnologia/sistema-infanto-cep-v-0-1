// 0054 — Reconcilia sabado_letivo do ano letivo 2027 com as regras do usuário:
//
//   1. Sábados DENTRO do intervalo Data de Início → Data de Encerramento e SEM
//      janela ativa ⇒ tipo "letivo" (invariante da v0.0.340). Quando a linha
//      não existe, é CRIADA com a aula do próprio dia vinculada (descrição =
//      tema central da aula). 27 sábados estavam ausentes: 06/03, 13/03,
//      20/03, 03/04, 10/04, 17/04, 24/04, 08/05, 15/05, 22/05, 05/06, 12/06,
//      19/06, 26/06, 07/08, 14/08, 21/08, 28/08, 11/09, 18/09, 25/09, 02/10,
//      23/10, 30/10*, 06/11, 13/11*, 27/11 (*: linha existia, só reclassificada).
//   2. Sábados cobertos por janela ATIVA (janela_feriado) ⇒ NUNCA letivos:
//      tipo derivado do nome da janela ("Férias de Julho" → recesso; demais →
//      feriado), descrição = nome da janela e lesson_id desvinculado (a aula
//      NÃO é excluída — presenças e planos preservados). 13 linhas estavam
//      letivas indevidamente (julho, 27/03, 01/05, 29/05, 04/09, 09/10, 30/10,
//      13/11, 20/11).
//   3. Sábados FORA do intervalo e sem janela ⇒ removidos da coleção (aula
//      desvinculada antes, nunca excluída) — dezembro/2027 não deve constar.
//
// - Só afeta ano_letivo com ano=2027.
// - Festa de Natal (system_settings.festa_natal_date) e cartão informativo:
//   intocados (não são sabado_letivo).
// - Idempotente: cada passo relê o estado que ele mesmo corrigiu; em banco
//   vazio é no-op. JSVM sem countRecords — findRecordsByFilter em lotes de 100.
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

    // ---- Janelas ativas indexadas por ano_letivo -----------------------------
    const janelasPorAno = new Map()
    let offset = 0
    while (true) {
      const batch = app.findRecordsByFilter('janela_feriado', '', 'data_inicio', pageSize, offset)
      if (!batch || batch.length === 0) break
      for (const j of batch) {
        const anoId = j.getString('ano_letivo_id')
        if (!anoId) continue
        if (!janelasPorAno.has(anoId)) janelasPorAno.set(anoId, [])
        const ini = dayOf(j.getString('data_inicio'))
        const fim = dayOf(j.getString('data_fim')) || ini
        janelasPorAno.get(anoId).push({
          ini,
          fim,
          nome: j.getString('nome') || 'Feriado / Recesso',
        })
      }
      if (batch.length < pageSize) break
      offset += pageSize
    }

    const janelaDe = (lista, d) =>
      (lista || []).find((j) => j.ini && d >= j.ini && d <= j.fim) || null

    // Tipo coerente com o gerador e com tipoFromJanelaNome do painel.
    const tipoFromNome = (nome) => (/julho|f[ée]rias|recesso/i.test(nome) ? 'recesso' : 'feriado')

    const saturdaysBetween = (startIso, endIso) => {
      const out = []
      const dt = new Date(startIso + 'T12:00:00Z')
      while (dt.getUTCDay() !== 6) dt.setUTCDate(dt.getUTCDate() + 1)
      while (dt.toISOString().split('T')[0] <= endIso) {
        out.push(dt.toISOString().split('T')[0])
        dt.setUTCDate(dt.getUTCDate() + 7)
      }
      return out
    }

    // ---- Aulas de 2027 indexadas por data ------------------------------------
    const lessonsByDate = new Map()
    offset = 0
    while (true) {
      const batch = app.findRecordsByFilter('lessons', 'year=2027', 'date', pageSize, offset)
      if (!batch || batch.length === 0) break
      for (const l of batch) {
        const d = dayOf(l.getString('date'))
        if (d) lessonsByDate.set(d, l)
      }
      if (batch.length < pageSize) break
      offset += pageSize
    }

    // ---- Passo A: converte/cria/corrige sábados no intervalo -----------------
    offset = 0
    while (true) {
      const anos = app.findRecordsByFilter('ano_letivo', 'ano=2027', 'ano', pageSize, offset)
      if (!anos || anos.length === 0) break
      for (const anoRec of anos) {
        const anoId = anoRec.id
        const start = dayOf(anoRec.getString('data_inicio'))
        let end = dayOf(anoRec.getString('data_fim'))
        if (!end) {
          const dt = new Date(Date.UTC(2027, 10, 30, 12, 0, 0))
          dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 1) % 7))
          end = dt.toISOString().split('T')[0]
        }
        if (!start || !end) continue

        const janelas = janelasPorAno.get(anoId) || []

        // Índice de sábados existentes do ano (lotes de 100 + offset).
        const sabsByDate = new Map()
        offset = 0
        while (true) {
          const batch = app.findRecordsByFilter(
            'sabado_letivo',
            'ano_letivo_id="' + anoId + '"',
            'data',
            pageSize,
            offset,
          )
          if (!batch || batch.length === 0) break
          for (const s of batch) {
            const d = dayOf(s.getString('data'))
            if (d) sabsByDate.set(d, s)
          }
          if (batch.length < pageSize) break
          offset += pageSize
        }

        // A.1 — todo sábado do intervalo tem linha; converte cobertos por
        // janela e corrige letivos sem aula vinculada.
        for (const d of saturdaysBetween(start, end)) {
          const janela = janelaDe(janelas, d)
          const existing = sabsByDate.get(d)
          const lesson = lessonsByDate.get(d)

          if (janela) {
            // Regra 2: com janela ativa NUNCA é letivo — e a lista de sábados
            // (Calendar.tsx) mostra a data com o selo da janela.
            const tipo = tipoFromNome(janela.nome)
            if (!existing) {
              const col = app.findCollectionByNameOrId('sabado_letivo')
              const rec = new Record(col)
              rec.set('ano_letivo_id', anoId)
              rec.set('data', d + ' 00:00:00.000Z')
              rec.set('tipo', tipo)
              rec.set('descricao', janela.nome)
              rec.set('revisado', true)
              app.save(rec)
            } else if (
              existing.getString('tipo') !== tipo ||
              existing.getString('descricao') !== janela.nome ||
              existing.getString('lesson_id')
            ) {
              existing.set('tipo', tipo)
              existing.set('descricao', janela.nome)
              existing.set('lesson_id', '')
              app.save(existing)
            }
          } else if (!existing) {
            // Regra 3: dentro do intervalo e sem janela ⇒ letivo. Cria a linha
            // com a aula do próprio dia vinculada.
            const col = app.findCollectionByNameOrId('sabado_letivo')
            const rec = new Record(col)
            rec.set('ano_letivo_id', anoId)
            rec.set('data', d + ' 00:00:00.000Z')
            rec.set('tipo', 'letivo')
            rec.set('descricao', lesson ? lesson.getString('central_theme') : 'Letivo')
            rec.set('revisado', true)
            if (lesson) rec.set('lesson_id', lesson.id)
            app.save(rec)
          } else if (
            existing.getString('tipo') === 'letivo' &&
            !existing.getString('lesson_id') &&
            lesson
          ) {
            // Letivo existente sem vínculo (16/10): vincula a aula do dia.
            existing.set('lesson_id', lesson.id)
            app.save(existing)
          }
        }

        // A.2 — fora do intervalo e sem janela: remove a linha (regra 1;
        // dezembro/2027). A aula vinculada é desvinculada antes.
        const allSabs = []
        offset = 0
        while (true) {
          const batch = app.findRecordsByFilter(
            'sabado_letivo',
            'ano_letivo_id="' + anoId + '"',
            'data',
            pageSize,
            offset,
          )
          if (!batch || batch.length === 0) break
          for (const s of batch) allSabs.push(s)
          if (batch.length < pageSize) break
          offset += pageSize
        }
        for (const sab of allSabs) {
          const d = dayOf(sab.getString('data'))
          if (!d || (d >= start && d <= end) || janelaDe(janelas, d)) continue
          if (sab.getString('lesson_id')) {
            sab.set('lesson_id', '')
            app.save(sab)
          }
          app.delete(sab)
        }
      }
      if (anos.length < pageSize) break
      offset += pageSize
    }

    console.log('[0054] sabado_letivo 2027 reconciliado com as regras de sábados letivos')
  },
  (app) => {
    // down: nada a reverter — correção de dados idempotente; o estado anterior
    // (linhas letivas cobertas por janela e sábados ausentes) é exatamente o erro.
  },
)
