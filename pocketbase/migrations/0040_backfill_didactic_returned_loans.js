// 0040: Biblioteca Didática — backfill do crédito de acervo para devoluções
// que o hook antigo não creditou (v0.0.256: o bug do livro devolvido que não
// voltava a ficar disponível).
//
// Causa-raiz: no hook didactic_library.pb.js, a devolução de didactic_loans
// creditava available_copies via book.set + txApp.save(book) — o que o hook
// onRecordUpdate de didactic_books desfaz (restaura os contadores pelo
// original em qualquer save via app). Além disso o e.next() externo regravava
// o PATCH original, apagando return_date. Resultado: empréstimos gravados
// como 'devolvido' com return_date vazio e acervo nunca creditado.
//
// Critério conservador (evita dupla contagem): só credita empréstimos
// status='devolvido' com return_date vazio — o hook corrigido SEMPRE grava
// return_date ao devolver, então todo devolvido com return_date vazio é uma
// devolução feita antes da correção, cujo crédito foi desfeito. Empréstimos
// devolvidos após a correção (com return_date preenchido) são ignorados.
//
// Idempotente: ao processar cada empréstimo, grava return_date — um segundo
// passo não encontra mais nada. Livro inexistente ou quantity inválida:
// empréstimo é pulado (e segue elegível em re-execuções — inofensivo, nada é
// alterado). Tudo por SQL direto: saves via app em didactic_books são
// desfeitos pelo hook, e save() em didactic_requests dispararia o hook de
// decisão (que exige status 'pendente').
migrate(
  (app) => {
    let loans = []
    try {
      loans = app.findRecordsByFilter(
        'didactic_loans',
        "status = 'devolvido' && return_date = ''",
        '',
        1000,
        0,
      )
    } catch (_) {
      return
    }
    if (!loans || loans.length === 0) return

    for (const loan of loans) {
      const quantity = loan.getInt('quantity')
      if (quantity < 1) continue

      let book
      try {
        book = app.findRecordById('didactic_books', loan.getString('book_id'))
      } catch (_) {
        continue // livro não existe mais: nada a creditar
      }

      const available = book.getInt('available_copies')
      const total = book.getInt('total_copies')
      const restored = Math.min(available + quantity, total)

      app
        .db()
        .newQuery('UPDATE didactic_books SET available_copies = {:a} WHERE id = {:id}')
        .bind({ a: restored, id: book.id })
        .execute()

      app
        .db()
        .newQuery('UPDATE didactic_loans SET return_date = {:d} WHERE id = {:id}')
        .bind({ d: new Date().toISOString(), id: loan.id })
        .execute()

      const requestId = loan.getString('request_id')
      if (requestId) {
        try {
          const reqRec = app.findRecordById('didactic_requests', requestId)
          if (reqRec.getString('status') === 'aprovada') {
            app
              .db()
              .newQuery('UPDATE didactic_requests SET status = {:s} WHERE id = {:id}')
              .bind({ s: 'devolvida', id: reqRec.id })
              .execute()
          }
        } catch (_) {}
      }
    }
  },
  (app) => {
    // Sem reversão: o crédito de acervo é o estado correto esperado.
  },
)
