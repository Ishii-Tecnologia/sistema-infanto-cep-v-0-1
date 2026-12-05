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
//   query: { monthsOld: number }  (mesma validação; retorna contagem SEM apagar)
//
// Empréstimos ativos/atrasados NUNCA são tocados, qualquer que seja a idade.
//
// NOTA 1: a JSVM executa cada callback em um pool separado — TODA a lógica fica
// inline dentro dos callbacks (sem funções/constantes de nível superior).
//
// NOTA 2: a JSVM do PocketBase v0.36 NÃO aceita objeto de opções/params em
// findRecordsByFilter/countRecords — o parâmetro bindado vem como [object
// Object] e falha com "could not convert ... to dbx.Expression". Também NÃO
// aceita countRecords(collection, filterString) nesta versão (o mesmo erro
// ocorre mesmo com filtro interpolado como string). TODA a contagem é feita
// com findRecordsByFilter(collection, filterString, sort, limit, offset) em
// LOTES de 100, incrementando o offset até vir um lote menor que 100. Os
// filtros são montados por INTERPOLAÇÃO DIRETA (o valor do corte é gerado
// aqui no servidor via toISOString(), nunca vem do cliente, e é uma data
// ISO — não há risco de injeção).
//
// NOTA 3: a deleção também processa em LOTES de 100 (offset 0, re-consulta
// após cada lote) — nunca mais de 100 registros em memória, mesmo padrão do
// expurgo de logs (audit_deletion.pb.js).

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
  // Mesmo formato de gravação do PocketBase ('YYYY-MM-DD HH:MM:SS...Z'): a
  // comparação é LEXICAL — 'T' ordena depois de ' ' e deslocaria o limite
  // dentro do próprio dia do corte.
  const cutoffIso = cutoff.toISOString().replace('T', ' ')

  // --- Biblioteca Infantil e Didática: devolvidos antes da data de corte ---
  // Lotes de 100: busca, apaga o lote, re-busca (offset 0) até não sobrar nada.
  const BATCH_SIZE = 100
  let purgedBookLoans = 0
  for (;;) {
    let batch = []
    try {
      batch = e.app.findRecordsByFilter(
        'book_loans',
        'status = "returned" && return_date != "" && return_date < "' + cutoffIso + '"',
        '-return_date',
        BATCH_SIZE,
        0,
      )
    } catch (err) {
      console.error('Falha ao listar book_loans para expurgo:', err)
      break
    }
    if (!batch.length) break

    for (const rec of batch) {
      try {
        e.app.delete(rec)
        purgedBookLoans++
      } catch (err) {
        console.error('Falha ao expurgar book_loan ' + rec.id + ':', err)
      }
    }
    if (batch.length < BATCH_SIZE) break
  }

  let purgedDidacticLoans = 0
  for (;;) {
    let batch = []
    try {
      batch = e.app.findRecordsByFilter(
        'didactic_loans',
        'status = "devolvido" && return_date != "" && return_date < "' + cutoffIso + '"',
        '-return_date',
        BATCH_SIZE,
        0,
      )
    } catch (err) {
      console.error('Falha ao listar didactic_loans para expurgo:', err)
      break
    }
    if (!batch.length) break

    for (const rec of batch) {
      try {
        e.app.delete(rec)
        purgedDidacticLoans++
      } catch (err) {
        console.error('Falha ao expurgar didactic_loan ' + rec.id + ':', err)
      }
    }
    if (batch.length < BATCH_SIZE) break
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
  // Mesmo formato de gravação do PocketBase ('YYYY-MM-DD HH:MM:SS...Z'): a
  // comparação é LEXICAL — 'T' ordena depois de ' ' e deslocaria o limite
  // dentro do próprio dia do corte.
  const cutoffIso = cutoff.toISOString().replace('T', ' ')

  // Contagem em LOTES de 100 via findRecordsByFilter (só leitura, paginação
  // por offset é estável). countRecords NÃO é aceito nesta versão da JSVM,
  // nem com filtro interpolado como string (gerava "could not convert
  // [object Object] to dbx.Expression").
  const COUNT_BATCH_SIZE = 100
  const countByBatches = (collection, filter) => {
    let count = 0
    let offset = 0
    for (;;) {
      let batch = []
      try {
        batch = e.app.findRecordsByFilter(
          collection,
          filter,
          '-return_date',
          COUNT_BATCH_SIZE,
          offset,
        )
      } catch (err) {
        console.error('Falha ao contar ' + collection + ' para expurgo:', err)
        return 0
      }
      count += batch.length
      if (batch.length < COUNT_BATCH_SIZE) break
      offset += COUNT_BATCH_SIZE
    }
    return count
  }

  const bookCount = countByBatches(
    'book_loans',
    'status = "returned" && return_date != "" && return_date < "' + cutoffIso + '"',
  )
  const didacticCount = countByBatches(
    'didactic_loans',
    'status = "devolvido" && return_date != "" && return_date < "' + cutoffIso + '"',
  )

  return e.json(200, {
    success: true,
    bookCount,
    didacticCount,
    total: bookCount + didacticCount,
    monthsOld,
    cutoffDate: cutoffIso.slice(0, 10),
  })
})
