// 0055 — Correção de DADOS (idempotente) para o ano letivo 2027: toda linha de
// sabado_letivo cuja data esteja coberta por uma janela ATIVA em janela_feriado
// (data_inicio <= data <= data_fim) deve terminar com:
//
//   - tipo conforme a janela: nome contendo julho/férias/recesso → 'recesso';
//     caso contrário → 'feriado' (mesma regra do painel, tipoFromJanelaNome);
//   - descricao = nome da janela;
//   - lesson_id DESVINCULADO (a aula NUNCA é excluída — presenças e planos
//     pedagógicos permanecem preservados).
//
// Afeta no mínimo (estado confirmado no banco em 20/12/2026): 03/07, 10/07,
// 17/07, 24/07 e 31/07/2027 (janela "Férias de Julho / Recesso Escolar"),
// 20/11/2027 (janela "Sábado Dia Nacional de Zumbi e da Consciência Negra") e
// 27/11/2027 (janela "Ultima reunião antes da festa").
//
// 17/04/2027 e 16/10/2027 NÃO têm janela ativa — permanecem letivos, com suas
// aulas ("O Sermão da Montanha" em 17/04) intocadas.
//
// Festa de Natal (system_settings.festa_natal_date) NÃO é tocada (não é
// sabado_letivo).
//
// Idempotente: só grava na linha quando tipo/descrição/lesson_id divergem do
// alvo; rodar de novo é no-op. Sem janelas (ou coleções ausentes), no-op.
// JSVM PocketBase não aceita countRecords — leitura sempre com
// findRecordsByFilter em lotes de 100 com offset.
migrate(
  (app) => {
    if (!app.hasTable('sabado_letivo') || !app.hasTable('janela_feriado')) {
      return
    }

    const pageSize = 100
    const dayOf = (v) => (v ? String(v).split(' ')[0].split('T')[0] : '')

    // ---- Janelas ativas (todas as coleções — o ano é derivado da data) -------
    const janelas = []
    let offset = 0
    while (true) {
      const batch = app.findRecordsByFilter('janela_feriado', '', 'data_inicio', pageSize, offset)
      if (!batch || batch.length === 0) break
      for (const j of batch) {
        const ini = dayOf(j.getString('data_inicio'))
        if (!ini) continue
        janelas.push({
          ini,
          fim: dayOf(j.getString('data_fim')) || ini,
          nome: j.getString('nome') || 'Feriado / Recesso',
        })
      }
      if (batch.length < pageSize) break
      offset += pageSize
    }

    const janelaDe = (d) => janelas.find((j) => d >= j.ini && d <= j.fim) || null

    // Tipo coerente com o painel (tipoFromJanelaNome) e com a migração 0054.
    const tipoFromNome = (nome) => (/julho|f[ée]rias|recesso/i.test(nome) ? 'recesso' : 'feriado')

    // ---- Linhas de sabado_letivo corrigidas em lotes de 100 ------------------
    const col = app.findCollectionByNameOrId('sabado_letivo')
    let corrected = 0
    offset = 0
    while (true) {
      const batch = app.findRecordsByFilter('sabado_letivo', '', 'data', pageSize, offset)
      if (!batch || batch.length === 0) break
      for (const sab of batch) {
        const d = dayOf(sab.getString('data'))
        if (!d) continue
        const janela = janelaDe(d)
        if (!janela) continue
        const tipo = tipoFromNome(janela.nome)
        if (
          sab.getString('tipo') === tipo &&
          sab.getString('descricao') === janela.nome &&
          !sab.getString('lesson_id')
        ) {
          continue // já correto — idempotência
        }
        sab.set('tipo', tipo)
        sab.set('descricao', janela.nome)
        if (sab.getString('lesson_id')) sab.set('lesson_id', '')
        app.save(sab)
        corrected++
      }
      if (batch.length < pageSize) break
      offset += pageSize
    }

    console.log('[0055] sabado_letivo corrigido para os dias cobertos por janela: ' + corrected)
  },
  (app) => {
    // down: nada a reverter — correção de dados idempotente; o estado anterior
    // (linhas letivas cobertas por janela ativa) é exatamente o erro.
  },
)
