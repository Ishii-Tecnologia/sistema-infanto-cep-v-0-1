// pocketbase/migrations/0042_fix_didactic_orphan_approved_request.js
//
// Complemento da 0041: solicitação 'aprovada' cujo vínculo (loan_id) foi
// perdido e cujo pedido NÃO casa por solicitante (quem devolveu o exemplar
// foi outro operador, no mesmo livro/quantidade). A devolução já aconteceu e
// o acervo já foi restituído — a solicitação deve aparecer como 'devolvida'.
//
// Regra conservadora (idempotente, roda em qualquer cópia do projeto):
// solicitação 'aprovada' SEM loan_id, SEM decisão posterior pendente e sem
// NENHUM empréstimo 'ativo' do mesmo livro com a mesma quantidade →
// 'devolvida' (todo pedido aprovado do acervo já se encerrou).
// Pendente e recusada nunca são tocadas; estoque não é alterado.

migrate(
  (app) => {
    app
      .db()
      .newQuery(
        "UPDATE didactic_requests SET status = 'devolvida' WHERE status = 'aprovada' AND COALESCE(loan_id, '') = '' AND quantity > 0 AND NOT EXISTS (SELECT 1 FROM didactic_loans l WHERE l.book_id = didactic_requests.book_id AND l.quantity = didactic_requests.quantity AND l.status = 'ativo')",
      )
      .execute()
  },
  (app) => {
    // Down: no-op — restaurar 'aprovada' reabriria um ciclo já encerrado.
  },
)
