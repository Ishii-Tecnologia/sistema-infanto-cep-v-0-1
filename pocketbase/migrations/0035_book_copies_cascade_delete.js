// Migração 0035: permite excluir um livro do acervo quando não há empréstimo no histórico.
//
// Até aqui, excluir um livro que possuía exemplares falhava com o erro técnico
// "Failed to delete record. Make sure that the record is not part of a required
// relation reference.", porque:
//   - book_copies.book_id é uma relação REQUIRED sem cascadeDelete (o livro não
//     podia ser apagado enquanto tivesse exemplares);
//   - book_loans.copy_id é uma relação REQUIRED sem cascadeDelete (o exemplar não
//     podia ser apagado enquanto tivesse empréstimo, mesmo devolvido).
//
// Aqui a exclusão em cascata é habilitada nas duas relações: apagar o livro leva
// os exemplares junto, e apagar um exemplar leva os empréstimos dele. O bloqueio
// por histórico de empréstimos (ativo ou devolvido) passa a ser responsabilidade
// do serviço/tela (libraryService.deleteBook), preservando os registros de
// empréstimo — nenhum dado de empréstimo é apagado por esta migração.
//
// down: restaura o estado anterior (sem cascadeDelete).
migrate(
  (app) => {
    const copies = app.findCollectionByNameOrId('book_copies')
    if (!copies.fields.getByName('book_id')) {
      throw new Error('book_copies.book_id não encontrado')
    }
    copies.fields.getByName('book_id').cascadeDelete = true
    app.save(copies)

    const loans = app.findCollectionByNameOrId('book_loans')
    if (!loans.fields.getByName('copy_id')) {
      throw new Error('book_loans.copy_id não encontrado')
    }
    loans.fields.getByName('copy_id').cascadeDelete = true
    app.save(loans)
  },
  (app) => {
    const copies = app.findCollectionByNameOrId('book_copies')
    copies.fields.getByName('book_id').cascadeDelete = false
    app.save(copies)

    const loans = app.findCollectionByNameOrId('book_loans')
    loans.fields.getByName('copy_id').cascadeDelete = false
    app.save(loans)
  },
)
