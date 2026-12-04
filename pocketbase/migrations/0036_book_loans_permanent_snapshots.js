// Migração 0036: Registro PERMANENTE das movimentações de livros (Biblioteca Infantil e Didática).
//
// 1. Torna as relações de book_loans (copy_id, child_id) e didactic_loans (book_id, requester, request_id)
//    opcionais (required: false) e DESFAZ a exclusão em cascata (cascadeDelete: false).
//    Assim, o histórico de empréstimos permanece no banco mesmo se o livro, exemplar,
//    criança ou família forem excluídos.
// 2. Adiciona campos de snapshot em book_loans:
//    - book_title (text)
//    - book_author (text)
//    - copy_number (text)
//    - child_name (text)
//    - classroom (text)
// 3. Adiciona campos de snapshot em didactic_loans:
//    - book_title (text)
//    - book_author (text)
//    - requester_name (text)
// 4. Backfill idempotente: preenche os snapshots dos empréstimos existentes a partir
//    das relações atuais. No-op em banco vazio ou registros já preenchidos.
migrate(
  (app) => {
    // === 1. Coleção book_loans ===
    try {
      const bookLoans = app.findCollectionByNameOrId('book_loans')

      // Tornar relações opcionais e sem cascata
      const copyField = bookLoans.fields.getByName('copy_id')
      if (copyField) {
        copyField.required = false
        copyField.cascadeDelete = false
      }

      const childField = bookLoans.fields.getByName('child_id')
      if (childField) {
        childField.required = false
        childField.cascadeDelete = false
      }

      // Adicionar campos de snapshot se ainda não existirem
      const bookLoanSnapshots = [
        'book_title',
        'book_author',
        'copy_number',
        'child_name',
        'classroom',
      ]
      for (const fieldName of bookLoanSnapshots) {
        if (!bookLoans.fields.getByName(fieldName)) {
          bookLoans.fields.add(
            new TextField({
              name: fieldName,
            }),
          )
        }
      }

      app.save(bookLoans)
      console.log(
        '[0036] book_loans atualizada: relações opcionais, sem cascata e campos snapshot adicionados.',
      )

      // Backfill de book_loans
      try {
        const loans = app.findRecordsByFilter(
          'book_loans',
          'book_title = "" || book_title = null',
          '-created',
          5000,
          0,
        )
        for (const loan of loans) {
          let updated = false
          const copyId = loan.getString('copy_id')
          const childId = loan.getString('child_id')

          if (copyId) {
            try {
              const copy = app.findRecordById('book_copies', copyId)
              if (copy) {
                if (!loan.getString('copy_number')) {
                  loan.set('copy_number', copy.getString('copy_number'))
                  updated = true
                }
                const bookId = copy.getString('book_id')
                if (bookId) {
                  const book = app.findRecordById('books', bookId)
                  if (book) {
                    if (!loan.getString('book_title')) {
                      loan.set('book_title', book.getString('title'))
                      updated = true
                    }
                    if (!loan.getString('book_author')) {
                      loan.set('book_author', book.getString('author'))
                      updated = true
                    }
                  }
                }
              }
            } catch (err) {
              console.log(`[0036] aviso no backfill de copy ${copyId}: ${err}`)
            }
          }

          if (childId) {
            try {
              const child = app.findRecordById('children', childId)
              if (child) {
                if (!loan.getString('child_name')) {
                  loan.set('child_name', child.getString('name'))
                  updated = true
                }
                if (!loan.getString('classroom')) {
                  loan.set('classroom', child.getString('classroom'))
                  updated = true
                }
              }
            } catch (err) {
              console.log(`[0036] aviso no backfill de child ${childId}: ${err}`)
            }
          }

          if (updated) {
            app.save(loan)
          }
        }
        console.log(`[0036] Backfill de book_loans executado (${loans.length} avaliados).`)
      } catch (backfillErr) {
        console.log(`[0036] aviso no backfill de book_loans: ${backfillErr}`)
      }
    } catch (e) {
      console.log(`[0036] coleção book_loans não encontrada ou erro: ${e}`)
    }

    // === 2. Coleção didactic_loans ===
    try {
      const didacticLoans = app.findCollectionByNameOrId('didactic_loans')

      const bookRel = didacticLoans.fields.getByName('book_id')
      if (bookRel) {
        bookRel.required = false
        bookRel.cascadeDelete = false
      }
      const reqRel = didacticLoans.fields.getByName('requester')
      if (reqRel) {
        reqRel.required = false
        reqRel.cascadeDelete = false
      }
      const requestRel = didacticLoans.fields.getByName('request_id')
      if (requestRel) {
        requestRel.required = false
        requestRel.cascadeDelete = false
      }

      const didacticSnapshots = ['book_title', 'book_author', 'requester_name']
      for (const fieldName of didacticSnapshots) {
        if (!didacticLoans.fields.getByName(fieldName)) {
          didacticLoans.fields.add(
            new TextField({
              name: fieldName,
            }),
          )
        }
      }

      app.save(didacticLoans)
      console.log(
        '[0036] didactic_loans atualizada: relações opcionais e campos snapshot adicionados.',
      )

      // Backfill didactic_loans
      try {
        const dLoans = app.findRecordsByFilter(
          'didactic_loans',
          'book_title = "" || book_title = null',
          '-created',
          5000,
          0,
        )
        for (const dl of dLoans) {
          let updated = false
          const bookId = dl.getString('book_id')
          const reqId = dl.getString('requester')

          if (bookId) {
            try {
              const book = app.findRecordById('didactic_books', bookId)
              if (book) {
                if (!dl.getString('book_title')) {
                  dl.set('book_title', book.getString('title'))
                  updated = true
                }
                if (!dl.getString('book_author')) {
                  dl.set('book_author', book.getString('author'))
                  updated = true
                }
              }
            } catch (_) {}
          }

          if (reqId) {
            try {
              const user = app.findRecordById('users', reqId)
              if (user) {
                if (!dl.getString('requester_name')) {
                  dl.set('requester_name', user.getString('name') || user.getString('email'))
                  updated = true
                }
              }
            } catch (_) {}
          }

          if (updated) {
            app.save(dl)
          }
        }
        console.log(`[0036] Backfill de didactic_loans executado (${dLoans.length} avaliados).`)
      } catch (backfillErr) {
        console.log(`[0036] aviso no backfill de didactic_loans: ${backfillErr}`)
      }
    } catch (e) {
      console.log(`[0036] coleção didactic_loans não encontrada ou erro: ${e}`)
    }
  },
  (app) => {
    // Down migration
    try {
      const bookLoans = app.findCollectionByNameOrId('book_loans')
      const copyField = bookLoans.fields.getByName('copy_id')
      if (copyField) {
        copyField.required = true
        copyField.cascadeDelete = true
      }
      const childField = bookLoans.fields.getByName('child_id')
      if (childField) {
        childField.required = true
        childField.cascadeDelete = true
      }
      for (const fieldName of [
        'book_title',
        'book_author',
        'copy_number',
        'child_name',
        'classroom',
      ]) {
        if (bookLoans.fields.getByName(fieldName)) {
          bookLoans.fields.removeByName(fieldName)
        }
      }
      app.save(bookLoans)
    } catch (_) {}

    try {
      const didacticLoans = app.findCollectionByNameOrId('didactic_loans')
      for (const fieldName of ['book_title', 'book_author', 'requester_name']) {
        if (didacticLoans.fields.getByName(fieldName)) {
          didacticLoans.fields.removeByName(fieldName)
        }
      }
      app.save(didacticLoans)
    } catch (_) {}
  },
)
