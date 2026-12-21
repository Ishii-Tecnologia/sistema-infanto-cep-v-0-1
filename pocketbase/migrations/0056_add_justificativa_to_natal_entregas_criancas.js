// Adiciona o campo de texto `justificativa` a natal_entregas_criancas:
// justificativa obrigatória na marcação de recebimento da sacolinha na LISTA
// DE ELEGIBILIDADE do modal "Festa de Natal — Buscar Família" (o modal grava
// o registro junto com a justificativa em uma única requisição).
// Idempotente: no-op em banco vazio ou quando o campo já existe.
migrate(
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('natal_entregas_criancas')
      if (col.fields.getByName('justificativa')) {
        console.log('[0056] natal_entregas_criancas.justificativa já existe — no-op')
        return
      }
      col.fields.add(
        new TextField({
          name: 'justificativa',
          required: false,
          max: 500,
        }),
      )
      app.save(col)
      console.log('[0056] campo justificativa adicionado a natal_entregas_criancas')
    } catch (e) {
      console.log(`[0056] coleção natal_entregas_criancas não encontrada: ${e}`)
    }
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('natal_entregas_criancas')
      if (!col.fields.getByName('justificativa')) return
      col.fields.removeByName('justificativa')
      app.save(col)
      console.log('[0056 down] campo justificativa removido de natal_entregas_criancas')
    } catch (e) {
      console.log(`[0056 down] natal_entregas_criancas: ${e}`)
    }
  },
)
