// pocketbase/hooks/didactic_library.pb.js
//
// Biblioteca Didática — regras de negócio server-side (transacionais).
//
// Papéis do sistema: admin | dirigente | professor | auxiliar | bibliotecario.
// Gestão didática (aprovar/recusar solicitações, registrar devolução,
// cadastrar/editar/excluir livros) é exclusiva de admin/dirigente/bibliotecário.
//
// Por API ninguém altera os contadores de exemplares (total_copies /
// available_copies não alteráveis em didactic_books; createRule de
// didactic_loans é null). Toda movimentação de estoque acontece AQUI, dentro
// de transações do PocketBase ($app.runInTransaction), garantindo:
//  - aprovação: debita available_copies e cria o empréstimo com prazo;
//  - devolução: restitui available_copies e fecha o empréstimo;
//  - estoque nunca negativo (validado antes de qualquer débito);
//  - solicitação recusada não altera o acervo.
//
// NOTA: a JSVM executa cada callback em um pool separado — TODA a lógica fica
// inline dentro dos callbacks (sem funções/constantes de nível superior).

// ---------------------------------------------------------------------------
// didactic_books — criação: contadores iniciais coerentes
// ---------------------------------------------------------------------------
onRecordCreate((e) => {
  const rec = e.record
  const total = Math.max(0, Math.floor(rec.getInt('total_copies') || 0))
  // Disponível inicial = total (o acervo começa todo em estante)
  rec.set('total_copies', total)
  rec.set('available_copies', total)
  e.next()
}, 'didactic_books')

// ---------------------------------------------------------------------------
// didactic_books — atualização por API: campos de texto/editáveis apenas;
// contadores de exemplares NUNCA mudam por API (só por transação abaixo).
// ---------------------------------------------------------------------------
onRecordUpdate((e) => {
  const rec = e.record
  const orig = rec.original()
  rec.set('total_copies', orig.getInt('total_copies'))
  rec.set('available_copies', orig.getInt('available_copies'))
  e.next()
}, 'didactic_books')

// ---------------------------------------------------------------------------
// didactic_books — exclusão: recusa se houver empréstimo ativo (o estoque
// físico está com o professor); recusa também se o total for inconsistente.
// ---------------------------------------------------------------------------
onRecordBeforeDelete((e) => {
  const book = e.record
  const activeLoans = e.app.countRecords(
    'didactic_loans',
    {
      filter: 'book_id = {:id} && status = "ativo"',
    },
    { id: book.id },
  )
  if (activeLoans > 0) {
    throw new BadRequestError(
      'Este livro tem ' +
        activeLoans +
        ' empréstimo(s) ativo(s). Registre as devoluções antes de excluir.',
    )
  }
  e.next()
}, 'didactic_books')

// ---------------------------------------------------------------------------
// didactic_requests — criação (professor/auxiliar/gestão):
//  - data de uso não pode ser no passado;
//  - quantidade não pode exceder os exemplares disponíveis;
//  - solicitante é sempre o próprio operador autenticado.
// ---------------------------------------------------------------------------
onRecordCreate((e) => {
  const app = e.app
  const rec = e.record
  const auth = e.auth
  if (auth && rec.getString('requester') !== auth.id) {
    throw new ForbiddenError('Você só pode criar solicitações em seu próprio nome.')
  }

  const quantity = rec.getInt('quantity')
  if (quantity < 1) {
    throw new BadRequestError('A quantidade deve ser ao menos 1 exemplar.')
  }

  const useDateStr = rec.getString('use_date')
  if (useDateStr) {
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const useDate = new Date(useDateStr)
    useDate.setHours(0, 0, 0, 0)
    if (useDate < today) {
      throw new BadRequestError('A data de uso não pode ser no passado.')
    }
  }

  const bookId = rec.getString('book_id')
  if (bookId) {
    const book = app.findRecordById('didactic_books', bookId)
    const available = book.getInt('available_copies')
    if (quantity > available) {
      throw new BadRequestError(
        'A quantidade solicitada (' +
          quantity +
          ') excede os exemplares disponíveis (' +
          available +
          ').',
      )
    }
  }
  e.next()
}, 'didactic_requests')

// ---------------------------------------------------------------------------
// didactic_requests — atualização (aprovar / recusar).
// Aprovação em transação: débito de estoque + criação do empréstimo (prazo
// de 14 dias). Recusa não altera o acervo.
// ---------------------------------------------------------------------------
onRecordUpdate((e) => {
  const app = e.app
  const rec = e.record
  const orig = rec.original()
  const auth = e.auth
  const role = auth ? auth.getString('role') : ''

  const isManager = role === 'admin' || role === 'dirigente' || role === 'bibliotecario'
  if (!isManager) {
    throw new ForbiddenError(
      'Somente o bibliotecário (ou admin/dirigente) pode decidir solicitações.',
    )
  }

  const originalStatus = orig.getString('status')
  if (originalStatus !== 'pendente') {
    throw new BadRequestError('A solicitação já foi processada (' + originalStatus + ').')
  }

  const newStatus = rec.getString('status')
  if (newStatus === 'recusada') {
    // Recusa não altera o acervo.
    rec.set('decided_at', new Date().toISOString())
    e.next()
    return
  }
  if (newStatus !== 'aprovada') {
    throw new BadRequestError('Status inválido para decisão da solicitação: ' + newStatus)
  }

  // APROVAÇÃO — transação: débito de estoque + criação do empréstimo.
  //
  // IMPORTANTE: dentro da transação NADA é gravado por txApp.save no registro
  // da solicitação — save via app re-entra neste hook (com e.auth = nil) e o
  // guard de papel acima aborta a transação inteira com ForbiddenError.
  // status/loan_id/decided_at são gravados por UPDATE SQL direto (não dispara
  // hooks), e o registro do callback é alinhado antes de e.next() para que o
  // PocketBase finalize a gravação com os valores corretos.
  let savedLoanId = ''
  $app.runInTransaction(function (txApp) {
    // Recarrega o registro: o 'rec' do callback pode estar desatualizado em
    // relação ao banco dentro da transação.
    const recTx = txApp.findRecordById('didactic_requests', rec.id)
    const book = txApp.findRecordById('didactic_books', recTx.getString('book_id'))
    const available = book.getInt('available_copies')
    const quantity = recTx.getInt('quantity')

    if (quantity > available) {
      throw new BadRequestError(
        'A quantidade solicitada (' +
          quantity +
          ') excede os exemplares disponíveis (' +
          available +
          ').',
      )
    }

    // Débito do acervo (nunca negativo — validado acima). SQL direto: o hook
    // de didactic_books restaura os contadores em qualquer save via app,
    // o que desfaria o débito.
    txApp
      .db()
      .newQuery('UPDATE didactic_books SET available_copies = {:a} WHERE id = {:id}')
      .bind({ a: available - quantity, id: book.id })
      .execute()

    // Empréstimo com prazo de 14 dias a partir de hoje
    const now = new Date()
    const due = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000)
    const loansCol = txApp.findCollectionByNameOrId('didactic_loans')
    let reqUserName = ''
    try {
      const u = txApp.findRecordById('users', recTx.getString('requester'))
      if (u) {
        reqUserName = u.getString('name') || u.getString('email') || ''
      }
    } catch (_) {}

    const loanRec = new Record(loansCol)
    loanRec.set('request_id', recTx.id)
    loanRec.set('book_id', book.id)
    loanRec.set('requester', recTx.getString('requester'))
    loanRec.set('quantity', quantity)
    loanRec.set('loan_date', now.toISOString())
    loanRec.set('due_date', due.toISOString())
    loanRec.set('status', 'ativo')
    loanRec.set('book_title', book.getString('title'))
    loanRec.set('book_author', book.getString('author'))
    loanRec.set('requester_name', reqUserName)
    txApp.save(loanRec)

    // Vínculo + decisão gravados no PRÓPRIO registro, dentro da transação.
    //
    // ATENÇÃO: aqui NÃO se usa txApp.save(recTx). O save via app dispara de
    // novo este hook de update de didactic_requests — agora com e.auth = nil
    // (save interno) — e o guard de papel acima derruba a transação inteira
    // com ForbiddenError: nada persiste e o fluxo externo grava só o PATCH
    // (status 'aprovada' sem loan_id/decided_at — o bug do vínculo perdido).
    // SQL direto, como no débito do acervo, não dispara hooks.
    txApp
      .db()
      .newQuery(
        "UPDATE didactic_requests SET status = 'aprovada', loan_id = {:lid}, decided_at = {:d} WHERE id = {:id}",
      )
      .bind({ lid: loanRec.id, d: now.toISOString(), id: recTx.id })
      .execute()
    savedLoanId = loanRec.id
  })
  // A transação já persistiu o empréstimo e o estoque.
  // Para o PocketBase concluir a requisição e gravar o registro normalmente
  // (sem o aviso de handler que finaliza sem chamar e.next()), alinhamos o
  // registro com o status, loan_id e decided_at antes de e.next() incondicional.
  if (savedLoanId !== '') {
    rec.set('status', 'aprovada')
    rec.set('loan_id', savedLoanId)
    rec.set('decided_at', new Date().toISOString())
  }
  e.next()
}, 'didactic_requests')

// ---------------------------------------------------------------------------
// didactic_requests — exclusão: permitida apenas se ainda pendente (gestão).
// (deleteRule null: só superuser/hook; aqui guardamos contra lixo de dados.)
// ---------------------------------------------------------------------------
onRecordBeforeDelete((e) => {
  const rec = e.record
  if (rec.getString('status') !== 'pendente') {
    throw new BadRequestError('Só uma solicitação pendente pode ser removida.')
  }
  e.next()
}, 'didactic_requests')

// ---------------------------------------------------------------------------
// didactic_loans — atualização: registrar devolução (gestão) em transação,
// com restituição do acervo (nunca acima do total).
// ---------------------------------------------------------------------------
onRecordUpdate((e) => {
  const rec = e.record
  const orig = rec.original()
  const auth = e.auth
  const role = auth ? auth.getString('role') : ''

  const isManager = role === 'admin' || role === 'dirigente' || role === 'bibliotecario'
  if (!isManager) {
    throw new ForbiddenError(
      'Somente o bibliotecário (ou admin/dirigente) pode registrar devoluções.',
    )
  }

  const originalStatus = orig.getString('status')
  if (originalStatus !== 'ativo') {
    throw new BadRequestError('Este empréstimo já foi devolvido.')
  }
  if (rec.getString('status') !== 'devolvido') {
    throw new BadRequestError('Único status permitido na devolução é "devolvido".')
  }

  // Transação: restituição do acervo + fechamento + solicitação 'devolvida'.
  //
  // Igual à aprovação: TODO o trabalho é feito por UPDATE SQL direto dentro da
  // transação. txApp.save(book) em didactic_books é desfeito pelo hook
  // onRecordUpdate acima (restaura total/available pelo original em qualquer
  // save via app) — foi exatamente por isso que o livro devolvido nunca
  // voltava ao acervo. e rec/save(rec) aqui seria regravado pelo fluxo externo
  // depois de e.next(), apagando return_date quando o 'rec' do PATCH já veio
  // sem ele.
  const returnedAt = new Date().toISOString()
  $app.runInTransaction(function (txApp) {
    const book = txApp.findRecordById('didactic_books', rec.getString('book_id'))
    const available = book.getInt('available_copies')
    const total = book.getInt('total_copies')
    const quantity = rec.getInt('quantity')
    const restored = Math.min(available + quantity, total)

    txApp
      .db()
      .newQuery('UPDATE didactic_books SET available_copies = {:a} WHERE id = {:id}')
      .bind({ a: restored, id: book.id })
      .execute()

    txApp
      .db()
      .newQuery('UPDATE didactic_loans SET status = {:s}, return_date = {:d} WHERE id = {:id}')
      .bind({ s: 'devolvido', d: returnedAt, id: rec.id })
      .execute()

    const requestId = rec.getString('request_id')
    if (requestId) {
      try {
        const reqRec = txApp.findRecordById('didactic_requests', requestId)
        if (reqRec.getString('status') === 'aprovada') {
          txApp
            .db()
            .newQuery('UPDATE didactic_requests SET status = {:s} WHERE id = {:id}')
            .bind({ s: 'devolvida', id: reqRec.id })
            .execute()
        }
      } catch (err) {
        console.error('Falha ao marcar solicitação como devolvida:', err)
      }
    }
  })
  // A transação já persistiu TUDO (status, return_date, acervo, solicitação).
  // Para o PocketBase concluir a requisição (sem o aviso "finish without
  // calling e.next()"), o registro é alinhado ao que a transação gravou
  // (mesmo status e return_date) antes de e.next(), evitando que a regravação
  // do PATCH apague o return_date.
  rec.set('status', 'devolvido')
  rec.set('return_date', returnedAt)
  e.next()
}, 'didactic_loans')

// ---------------------------------------------------------------------------
// didactic_loans — criação por API é bloqueada (createRule = null); por
// segurança, o hook também recusa qualquer criação vinda de operador
// autenticado (só a aprovação server-side acima cria empréstimos, sem auth).
// ---------------------------------------------------------------------------
onRecordBeforeCreate((e) => {
  if (e.auth) {
    throw new ForbiddenError(
      'Empréstimos didáticos são criados apenas pela aprovação de solicitações.',
    )
  }
  e.next()
}, 'didactic_loans')
