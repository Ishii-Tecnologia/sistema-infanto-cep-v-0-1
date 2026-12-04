// 0037: Correção da aprovação de solicitações da Biblioteca Didática.
//
// A updateRule de didactic_requests criada na migração 0028 exigia que TODOS
// os campos protegidos chegassem "zerados" na requisição
// (@request.body.requester = '' && @request.body.book_id = '' && ... &&
// @request.body.loan_id = ''). O PocketBase valida essa regra ANTES de
// executar o hook didactic_library.pb.js, que é quem preenche decided_at e
// loan_id e grava a solicitação dentro da transação de aprovação. Em versões
// recentes do PocketBase (v0.36/Skip Cloud) a comparação de campos de data/
// texto com a string vazia passou a falhar mesmo quando o campo não vem no
// corpo da requisição, e o update era rejeitado com 404 "The requested
// resource wasn't found" — impossibilitando aprovar ou recusar qualquer
// solicitação pela tela.
//
// O papel exigido (admin/dirigente/bibliotecário) continua na regra, e a
// proteção dos campos continua garantida pelo hook server-side
// (didactic_library.pb.js), que só permite a transição pendente →
// aprovada/recusada e sobrescreve decided_at/loan_id no servidor.
migrate(
  (app) => {
    const requests = app.findCollectionByNameOrId('didactic_requests')
    requests.updateRule =
      "@request.auth.id != '' && (@request.auth.role = 'admin' || @request.auth.role = 'dirigente' || @request.auth.role = 'bibliotecario')"
    app.save(requests)
  },
  (app) => {
    const requests = app.findCollectionByNameOrId('didactic_requests')
    requests.updateRule =
      "@request.auth.id != '' && (@request.auth.role = 'admin' || @request.auth.role = 'dirigente' || @request.auth.role = 'bibliotecario') && @request.body.requester = '' && @request.body.book_id = '' && @request.body.quantity = 0 && @request.body.use_date = '' && @request.body.notes = '' && @request.body.decided_at = '' && @request.body.loan_id = ''"
    app.save(requests)
  },
)
