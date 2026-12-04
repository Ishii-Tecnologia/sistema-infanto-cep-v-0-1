// pocketbase/hooks/purge_book_loans.pb.js
//
// Rotina de EXPURGO de movimentações de livros (Biblioteca Infantil e Didática).
// Exclusiva de ADMINISTRADOR — validada no SERVIDOR (não apenas no frontend).
//
// POST /backend/v1/infanto-cep/expurgo-movimentacoes
//   body: { monthsOld: number }  (padrão 24 = 2 anos)
//   - Conta e remove PERMANENTEMENTE:
//       book_loans     com status 'returned' e return_date mais antiga que o corte
//       didactic_loans com status 'devolvido' e return_date mais antiga que o corte
//   - Grava um registro de auditoria em logs_exclusao com a contagem removida.
//
// GET /backend/v1/infanto-cep/expurgo-movimentacoes
//   body: { monthsOld: number }  (mesma validação; retorna contagem SEM apagar)
//
// Empréstimos ativos/atrasados NUNCA são tocados, qualquer que seja a idade.
//
// NOTA: a JSVM executa cada callback em um pool separado — TODA a lógica fica
// inline dentro dos callbacks (sem funções/constantes de nível superior).

routerAdd('POST', '/backend/v1/infanto-cep/expurgo-movimentacoes', (e) => {
  const authRecord = e.auth
  if (!authRecord || authRecord.getString('role') !== 'admin') {
    throw new ForbiddenError(
      'Apenas Administradores possuem permissão para executar o expurgo de movimentações no Sistema Infanto-CEP.',
    )
  }

  const body = e.requestInfo().body
  const monthsOld = Math.floor(Number(body.monthsOld) || 24)
  if (monthsOld < 1 || monthsOld > 120) {
    throw new BadRequestError('O período de expurgo deve estar entre 1 e 120 meses.')
  }

  const cutoff = new Date()
  cutoff.setMonth(cutoff.getMonth() - monthsOld)
  const cutoffIso = cutoff.toISOString()

  // --- Biblioteca Infantil: devolvidos antes da data de corte ---
  let bookLoansToDelete = []
  try {
    bookLoansToDelete = e.app.findRecordsByFilter(
      'book_loans',
      'status = "returned" && return_date != "" && return_date < {:cutoff}',
      '-return_date',
      10000,
      0,
      { cutoff: cutoffIso },
    )
  } catch (err) {
    console.error('Falha ao listar book_loans para expurgo:', err)
  }

  // --- Biblioteca Didática: devolvidos antes da data de corte ---
  let didacticLoansToDelete = []
  try {
    didacticLoansToDelete = e.app.findRecordsByFilter(
      'didactic_loans',
      'status = "devolvido" && return_date != "" && return_date < {:cutoff}',
      '-return_date',
      10000,
      0,
      { cutoff: cutoffIso },
    )
  } catch (err) {
    console.error('Falha ao listar didactic_loans para expurgo:', err)
  }

  let purgedBookLoans = 0
  for (const rec of bookLoansToDelete) {
    try {
      e.app.delete(rec)
      purgedBookLoans++
    } catch (err) {
      console.error('Falha ao expurgar book_loan ' + rec.id + ':', err)
    }
  }

  let purgedDidacticLoans = 0
  for (const rec of didacticLoansToDelete) {
    try {
      e.app.delete(rec)
      purgedDidacticLoans++
    } catch (err) {
      console.error('Falha ao expurgar didactic_loan ' + rec.id + ':', err)
    }
  }

  // Log de auditoria do expurgo
  try {
    const logsCol = e.app.findCollectionByNameOrId('logs_exclusao')
    const logRec = new Record(logsCol)
    logRec.set('user_id', authRecord.id)
    logRec.set(
      'operator_name',
      authRecord.getString('name') || authRecord.getString('email') || 'Administrador',
    )
    logRec.set('operator_role', authRecord.getString('role') || 'admin')
    logRec.set('record_type', 'Expurgo de Movimentações')
    logRec.set('record_identifier', 'Movimentações devolvidas há mais de ' + monthsOld + ' mês(es)')
    logRec.set(
      'details',
      'Expurgo permanente: ' +
        purgedBookLoans +
        ' empréstimo(s) da Biblioteca Infantil e ' +
        purgedDidacticLoans +
        ' da Biblioteca Didática removidos (corte: ' +
        cutoffIso.slice(0, 10) +
        ').',
    )
    e.app.save(logRec)
  } catch (err) {
    console.error('Erro ao gravar log do expurgo de movimentações:', err)
  }

  const total = purgedBookLoans + purgedDidacticLoans
  return e.json(200, {
    success: true,
    purgedBookLoans,
    purgedDidacticLoans,
    total,
    monthsOld,
    cutoffDate: cutoffIso.slice(0, 10),
    message:
      total === 1
        ? '1 movimentação devolvida há mais de ' +
          monthsOld +
          ' mês(es) foi expurgada permanentemente.'
        : total +
          ' movimentações devolvidas há mais de ' +
          monthsOld +
          ' mês(es) foram expurgadas permanentemente.',
  })
})

routerAdd('GET', '/backend/v1/infanto-cep/expurgo-movimentacoes', (e) => {
  const authRecord = e.auth
  if (!authRecord || authRecord.getString('role') !== 'admin') {
    throw new ForbiddenError(
      'Apenas Administradores possuem permissão para consultar a contagem de expurgo.',
    )
  }

  const q = e.requestInfo().query
  const monthsOld = Math.floor(Number(q.monthsOld) || 24)
  if (monthsOld < 1 || monthsOld > 120) {
    throw new BadRequestError('O período de expurgo deve estar entre 1 e 120 meses.')
  }

  const cutoff = new Date()
  cutoff.setMonth(cutoff.getMonth() - monthsOld)
  const cutoffIso = cutoff.toISOString()

  let bookCount = 0
  try {
    bookCount = e.app.countRecords(
      'book_loans',
      {
        filter: 'status = "returned" && return_date != "" && return_date < {:cutoff}',
      },
      { cutoff: cutoffIso },
    )
  } catch (err) {
    console.error('Falha ao contar book_loans para expurgo:', err)
  }

  let didacticCount = 0
  try {
    didacticCount = e.app.countRecords(
      'didactic_loans',
      {
        filter: 'status = "devolvido" && return_date != "" && return_date < {:cutoff}',
      },
      { cutoff: cutoffIso },
    )
  } catch (err) {
    console.error('Falha ao contar didactic_loans para expurgo:', err)
  }

  return e.json(200, {
    success: true,
    bookCount,
    didacticCount,
    total: bookCount + didacticCount,
    monthsOld,
    cutoffDate: cutoffIso.slice(0, 10),
  })
})
