// 0051 — Converte para Feriado/Recesso os sábados gravados como "letivo" que
// estão cobertos por uma janela de feriado ATIVA (coleção janela_feriado),
// espelhando a conversão feita pela sincronização do Calendário
// (performCalendarSync / YearHolidaysPanel).
//
// Regras:
// - Só afeta sabado_letivo tipo="letivo" cuja data esteja dentro de uma janela
//   ativa do MESMO ano letivo (janela_feriado só mantém janelas ativas — a
//   exclusão remove o registro, então qualquer linha existente é ativa).
// - A aula vinculada é desvinculada (lesson_id = ""); aulas agendadas cuja
//   PRÓPRIA data cai dentro da janela são canceladas com o motivo da janela
//   (mesmo padrão dos demais dias de recesso — nunca excluídas, para não
//   quebrar vínculos de planos/presenças).
// - 17/04/2027 (emenda de Tiradentes reabilitada nas migrações 0049/0050) NÃO é
//   tocado: nenhuma janela ativa cobre essa data — a regra vigente é que só
//   janelas cadastradas bloqueiam sábados.
// - Idempotente: rodadas seguintes não encontram sábados "letivo" nem aulas
//   agendadas dentro de janelas. Em banco vazio é no-op.
migrate(
  (app) => {
    if (
      !app.hasTable('janela_feriado') ||
      !app.hasTable('sabado_letivo') ||
      !app.hasTable('lessons') ||
      !app.hasTable('ano_letivo')
    ) {
      return
    }

    // Mesma derivação de tipo por nome usada em YearHolidaysPanel e calendarGenerator
    const tipoFromNome = (nome) => {
      const n = (nome || '').toLowerCase()
      if (
        n.includes('bingo') ||
        n.includes('festa') ||
        n.includes('evento') ||
        n.includes('confraterniza') ||
        n.includes('feira') ||
        n.includes('mostra') ||
        n.includes('noite')
      ) {
        return 'evento'
      }
      if (
        n.includes('feriado') ||
        n.includes('páscoa') ||
        n.includes('pascoa') ||
        n.includes('tiradentes') ||
        n.includes('independência') ||
        n.includes('independencia') ||
        n.includes('aparecida') ||
        n.includes('finados') ||
        n.includes('república') ||
        n.includes('republica') ||
        n.includes('trabalho') ||
        n.includes('carnaval') ||
        n.includes('corpus')
      ) {
        return 'feriado'
      }
      return 'recesso'
    }

    // JSVM não aceita countRecords(collection, filtro): pagina em lotes de 100
    const pageSize = 100
    let convertedSabs = 0
    let canceledLessons = 0

    let offset = 0
    while (true) {
      const janelas = app.findRecordsByFilter('janela_feriado', '', 'data_inicio', pageSize, offset)
      if (!janelas || janelas.length === 0) break

      for (const j of janelas) {
        const anoId = j.getString('ano_letivo_id')
        const inicio = j.getString('data_inicio')
        const fim = j.getString('data_fim')
        const nome = j.getString('nome')
        if (!anoId || !inicio || !fim) continue

        const tipo = tipoFromNome(nome)

        // 1) Sábados letivos cobertos pela janela -> tipo/descrição da janela
        let sabsConverted
        do {
          sabsConverted = 0
          const sabs = app.findRecordsByFilter(
            'sabado_letivo',
            'ano_letivo_id="' +
              anoId +
              '" && data>="' +
              inicio +
              '" && data<="' +
              fim +
              '" && tipo="letivo"',
            'data',
            pageSize,
            0,
          )
          for (const sab of sabs) {
            sab.set('tipo', tipo)
            sab.set('descricao', nome)
            sab.set('lesson_id', '')
            app.save(sab)
            sabsConverted++
            convertedSabs++
          }
          // registros convertidos saem do filtro (tipo deixa de ser "letivo"),
          // então repete do offset 0 até não restar nenhum
        } while (sabsConverted >= pageSize)

        // 2) Aulas agendadas cuja data cai dentro da janela -> canceladas
        //    (conforme o padrão dos dias de recesso; preserva planos/presenças)
        let ano = 0
        try {
          ano = app.findRecordById('ano_letivo', anoId).getInt('ano')
        } catch (_) {
          ano = 0
        }
        if (!ano) continue

        do {
          const lessons = app.findRecordsByFilter(
            'lessons',
            'year=' +
              ano +
              ' && date>="' +
              inicio +
              '" && date<="' +
              fim +
              '" && status="scheduled"',
            'date',
            pageSize,
            0,
          )
          for (const lesson of lessons) {
            lesson.set('status', 'canceled')
            lesson.set('cancel_reason', nome)
            app.save(lesson)
            canceledLessons++
          }
        } while (false)
      }

      if (janelas.length < pageSize) break
      offset += pageSize
    }

    console.log(
      '[0051] sábados letivos convertidos para feriado/recesso: ' +
        convertedSabs +
        ' | aulas agendadas canceladas por janela: ' +
        canceledLessons,
    )
  },
  (app) => {
    // down: nada a reverter — a correção é de dados idempotente e o estado
    // anterior (sábados letivos cobertos por janela) é exatamente o erro.
  },
)
