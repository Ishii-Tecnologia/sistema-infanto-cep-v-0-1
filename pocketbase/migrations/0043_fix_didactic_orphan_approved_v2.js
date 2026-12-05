// 0043: Biblioteca Didática — regulariza solicitações 'aprovada' sem empréstimo.
//
// Causa raiz desta ocorrência (distinta das anteriores): dentro da transação
// de aprovação o hook usava txApp.save(recTx) para gravar loan_id/decided_at.
// Esse save interno disparava de novo o hook de update de didactic_requests
// com e.auth = nil e o guard de papel abortava a transação inteira
// (ForbiddenError): nada persistia e o fluxo externo gravava só o PATCH
// (status 'aprovada', loan_id vazio, acervo intacto). O hook já foi corrigido
// (gravação por UPDATE SQL dentro da transação); esta migração regulariza os
// registros que passaram pelo fluxo quebrado.
//
// Idempotente — para cada 'aprovada' sem loan_id:
//  - se já existe empréstimo ATIVO da solicitação (mesmo livro + quantidade),
//    apenas vincula o loan_id e preenche decided_at;
//  - se existe empréstimo DEVOLVIDO da solicitação, o ciclo já encerrou:
//    marca a solicitação como 'devolvida';
//  - se não existe empréstimo e há exemplar disponível, debita o acervo e
//    cria o empréstimo (prazo de 14 dias, como na aprovação normal);
//  - sem exemplar suficiente, a solicitação fica como está.
//
// Débito e vínculo sempre por SQL direto: save via app dispararia os hooks
// (restauração de contadores em didactic_books; guard de papel aqui).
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

    for (const req of pending) {
      const reqId = req.id
      const bookId = req.getString('book_id')
      const quantity = req.getInt('quantity')

      // Empréstimos já existentes para a solicitação (qualquer status).
      let existing = []
      try {
        existing = app.findRecordsByFilter(
          'didactic_loans',
          'request_id = {:rid}',
          '-created',
          10,
          0,
          { rid: reqId },
        )
      } catch (_) {
        existing = []
      }

      const active = (existing || []).filter(
        (l) =>
          l.getString('status') === 'ativo' &&
          l.getString('book_id') === bookId &&
          l.getInt('quantity') === quantity,
      )
      if (active.length > 0) {
        app
          .db()
          .newQuery(
            'UPDATE didactic_requests SET loan_id = {:lid}, decided_at = COALESCE(decided_at, {:d}) WHERE id = {:id}',
          )
          .bind({ lid: active[0].id, d: new Date().toISOString(), id: reqId })
          .execute()
        continue
      }

      // Ciclo já encerrou (empréstimo devolvido): solicitação vira 'devolvida'.
      if ((existing || []).length > 0) {
        app
          .db()
          .newQuery("UPDATE didactic_requests SET status = 'devolvida' WHERE id = {:id}")
          .bind({ id: reqId })
          .execute()
        continue
      }

      // Sem empréstimo: cria, se houver exemplar disponível.
      let book
      try {
        book = app.findRecordById('didactic_books', bookId)
      } catch (_) {
        continue
      }
      const available = book.getInt('available_copies')
      if (quantity < 1 || quantity > available) continue

      const now = new Date()
      const due = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000)

      let reqUserName = ''
      try {
        const u = app.findRecordById('users', req.getString('requester'))
        reqUserName = u.getString('name') || u.getString('email') || ''
      } catch (_) {}

      const loansCol = app.findCollectionByNameOrId('didactic_loans')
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
