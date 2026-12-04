// 0038: Biblioteca Didática — backfill de empréstimos de solicitações já aprovadas.
//
// Problema: solicitações marcadas como 'aprovada' antes da correção do hook
// didactic_library.pb.js ficaram sem empréstimo (loan_id vazio), sem débito no
// acervo e sem aparecer na lista de empréstimos.
//
// Esta migração é idempotente: só atua em solicitações 'aprovada' sem loan_id.
//  - se já existe empréstimo para a solicitação, apenas vincula o loan_id;
//  - se não existe e há exemplar disponível, debita o acervo e cria o empréstimo
//    (prazo de 14 dias a partir de hoje, como na aprovação normal);
//  - se não há exemplar suficiente, a solicitação é deixada como está.
//
// O débito e o vínculo usam SQL direto para não disparar os hooks de
// atualização (que restauram contadores e bloqueiam saves sem autenticação).
migrate(
  (app) => {
    let pending = []
    try {
      pending = app.findRecordsByFilter(
        'didactic_requests',
        "status = 'aprovada' && loan_id = ''",
        '',
        1000,
        0,
      )
    } catch (_) {
      return
    }
    if (!pending || pending.length === 0) return

    const loansCol = app.findCollectionByNameOrId('didactic_loans')

    for (const req of pending) {
      const reqId = req.id

      const existing = app.findRecordsByFilter('didactic_loans', 'request_id = {:rid}', '', 1, 0, {
        rid: reqId,
      })
      if (existing && existing.length > 0) {
        app
          .db()
          .newQuery('UPDATE didactic_requests SET loan_id = {:lid} WHERE id = {:id}')
          .bind({ lid: existing[0].id, id: reqId })
          .execute()
        continue
      }

      let book
      try {
        book = app.findRecordById('didactic_books', req.getString('book_id'))
      } catch (_) {
        continue
      }

      const quantity = req.getInt('quantity')
      const available = book.getInt('available_copies')
      if (quantity < 1 || quantity > available) continue

      const now = new Date()
      const due = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000)

      let reqUserName = ''
      try {
        const u = app.findRecordById('users', req.getString('requester'))
        reqUserName = u.getString('name') || u.getString('email') || ''
      } catch (_) {}

      const loanRec = new Record(loansCol)
      loanRec.set('request_id', reqId)
      loanRec.set('book_id', book.id)
      loanRec.set('requester', req.getString('requester'))
      loanRec.set('quantity', quantity)
      loanRec.set('loan_date', now.toISOString())
      loanRec.set('due_date', due.toISOString())
      loanRec.set('status', 'ativo')
      loanRec.set('book_title', book.getString('title'))
      loanRec.set('book_author', book.getString('author'))
      loanRec.set('requester_name', reqUserName)
      app.save(loanRec)

      app
        .db()
        .newQuery('UPDATE didactic_books SET available_copies = {:a} WHERE id = {:id}')
        .bind({ a: available - quantity, id: book.id })
        .execute()

      app
        .db()
        .newQuery(
          'UPDATE didactic_requests SET loan_id = {:lid}, decided_at = {:d} WHERE id = {:id}',
        )
        .bind({ lid: loanRec.id, d: now.toISOString(), id: reqId })
        .execute()
    }
  },
  (app) => {
    // Sem reversão: os empréstimos gerados são registros reais do acervo.
  },
)
