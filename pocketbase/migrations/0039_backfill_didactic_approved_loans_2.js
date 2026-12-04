// 0039: Biblioteca Didática — backfill de solicitações aprovadas sem empréstimo.
//
// Segunda leva do mesmo sintoma v0.0.255: solicitações gravadas como
// 'aprovada' sem loan_id (o caso do livro "Valores para a Convivência",
// aprovado em 2026-12-04 com loan_id/decided_at vazios e acervo não debitado).
// O hook de aprovação foi corrigido nesta mesma versão para gravar o vínculo
// dentro da transação; esta migração cobre o que passou antes da correção.
//
// Idempotente: só atua em solicitações status='aprovada' cujo loan_id está
// vazio. Para cada uma:
//  - se já existe empréstimo para a solicitação, apenas vincula o loan_id;
//  - se não existe e o acervo tem exemplar disponível, debita o acervo e cria
//    o empréstimo (prazo de 14 dias, como na aprovação normal);
//  - se o livro não existe mais ou não há exemplar suficiente, não faz nada.
//
// Tudo por SQL direto/update do record dentro de findRecordsByFilter: os
// saves por app.save(rec) de didactic_requests disparariam o hook
// didactic_library (que exige status 'pendente') e desfariam o vínculo.
migrate(
  (app) => {
    let requests = []
    try {
      requests = app.findRecordsByFilter('didactic_requests', "status = 'aprovada'", '', 1000, 0)
    } catch (_) {
      return
    }
    if (!requests || requests.length === 0) return

    const loansCol = app.findCollectionByNameOrId('didactic_loans')

    for (const req of requests) {
      const reqId = req.id
      const existingLoanId = req.getString('loan_id')

      if (existingLoanId) {
        // loan_id preenchido: valida que o empréstimo existe (cria se não).
        const found = app.findRecordsByFilter(
          'didactic_loans',
          'request_id = {:rid} || id = {:rid}',
          '',
          1,
          0,
          { rid: reqId },
        )
        if (found && found.length > 0) continue // vínculo OK, nada a fazer
        // loan_id órfão: limpa para tratar como sem vínculo abaixo.
        app
          .db()
          .newQuery('UPDATE didactic_requests SET loan_id = {:lid} WHERE id = {:id}')
          .bind({ lid: '', id: reqId })
          .execute()
      }

      // Sem empréstimo: tenta criar.
      const existing = app.findRecordsByFilter('didactic_loans', 'request_id = {:rid}', '', 1, 0, {
        rid: reqId,
      })
      if (existing && existing.length > 0) {
        // Já existe empréstimo (ex.: criado antes do loan_id ser zerado):
        // apenas vincula.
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
