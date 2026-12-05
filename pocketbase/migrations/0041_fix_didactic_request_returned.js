// pocketbase/migrations/0041_fix_didactic_request_returned.js
//
// Corrige solicitações da Biblioteca Didática marcadas como 'aprovada' cujo
// empréstimo vinculado já está 'devolvido': a solicitação deve estar
// 'devolvida'. Cobre dois formatos de inconsistência (ambos reais neste banco):
//   1. solicitação 'aprovada' COM loan_id apontando para empréstimo 'devolvido';
//   2. solicitação 'aprovada' SEM loan_id, mas existe empréstimo (de qualquer
//      solicitação, inclusive já devolvida) para o mesmo livro + solicitante,
//      criado DEPOIS da aprovação da solicitação — vínculo perdido pelo bug
//      antigo de gravação do loan_id.
//
// Idempotente: roda por UPDATE SQL com EXISTS, sem findFirst (que lança
// 'sql: no rows in result set' quando vazio); em banco vazio/consistente não
// altera nenhuma linha. Pendente e recusada nunca são tocadas; a aprovação
// (transação no hook) e o estoque ficam intactos.

migrate(
  (app) => {
    // Caso 1 — vínculo direto pelo loan_id.
    app
      .db()
      .newQuery(
        "UPDATE didactic_requests SET status = 'devolvida', decided_at = COALESCE(NULLIF(decided_at, ''), (SELECT l.return_date FROM didactic_loans l WHERE l.id = didactic_requests.loan_id AND l.status = 'devolvido' AND l.return_date != '')) WHERE status = 'aprovada' AND EXISTS (SELECT 1 FROM didactic_loans l WHERE l.id = didactic_requests.loan_id AND l.status = 'devolvido')",
      )
      .execute()

    // Caso 2 — vínculo perdido (loan_id vazio): mesmo livro + mesmo solicitante,
    // empréstimo 'devolvido' criado após a aprovação (decided_at).
    app
      .db()
      .newQuery(
        "UPDATE didactic_requests SET loan_id = (SELECT l.id FROM didactic_loans l WHERE l.status = 'devolvido' AND l.book_id = didactic_requests.book_id AND l.requester = didactic_requests.requester AND l.created > didactic_requests.decided_at ORDER BY l.created DESC LIMIT 1) WHERE status = 'aprovada' AND COALESCE(loan_id, '') = '' AND decided_at != '' AND EXISTS (SELECT 1 FROM didactic_loans l WHERE l.status = 'devolvido' AND l.book_id = didactic_requests.book_id AND l.requester = didactic_requests.requester AND l.created > didactic_requests.decided_at)",
      )
      .execute()

    // Caso 2 — segundo passo: a solicitação agora vinculada também vira 'devolvida'.
    app
      .db()
      .newQuery(
        "UPDATE didactic_requests SET status = 'devolvida' WHERE status = 'aprovada' AND COALESCE(loan_id, '') != '' AND EXISTS (SELECT 1 FROM didactic_loans l WHERE l.id = didactic_requests.loan_id AND l.status = 'devolvido')",
      )
      .execute()
  },
  (app) => {
    // Down: no-op — restaurar 'aprovada' reabriria um empréstimo já devolvido.
  },
)
