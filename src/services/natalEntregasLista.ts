import pb from '@/lib/pocketbase/client'
import { getErrorMessage } from '@/lib/pocketbase/errors'
import { NatalEntregaCrianca } from '@/services/natalEntregasCrianca'

/**
 * Marcação de liberação de recebimento da sacolinha (por CRIANÇA) na lista de
 * elegibilidade do modal "Crianças cadastradas — elegibilidade à sacolinha".
 *
 * Reutiliza a collection natal_entregas_criancas (v0.0.287): o campo
 * `justificativa` (migração 0056) é a justificativa da liberação — preenchida
 * na própria lista, o registro do recebimento fica inalterado. Desmarcar =
 * excluir o registro (mesma regra da Lista de Entrega).
 *
 * IMPORTANTE (v0.0.358): `delivered_at` é campo OBRIGATÓRIO na collection —
 * criar sem ele faz o PocketBase rejeitar com "Cannot be blank." (erro visto
 * ao liberar criança com justificativa digitada). O create envia agora
 * delivered_at = agora, present = false e receiver_name = "" (a liberação não
 * é entrega; a Lista de Entrega preserva delivered_at ao marcar depois).
 */

/** Cria (ou atualiza, se já existir) a marcação de liberação da criança. */
export async function upsertEntregaCrianca(
  childId: string,
  familyId: string,
  justificativa: string,
): Promise<void> {
  const collection = pb.collection('natal_entregas_criancas')
  const existing = await collection
    .getFirstListItem(`child_id = "${childId}"`, { requestKey: null })
    .catch(() => null)

  try {
    if (existing) {
      await collection.update(existing.id, {
        justificativa: justificativa || '',
      })
      return
    }

    try {
      await collection.create({
        child_id: childId,
        family_id: familyId,
        present: false,
        receiver_name: '',
        delivered_at: new Date().toISOString(),
        justificativa: justificativa || '',
      })
    } catch (err) {
      // Corrida benigna: outro usuário liberou a mesma criança entre a
      // consulta e o create (índice único por child_id) — atualiza o registro
      // que passou a existir em vez de falhar.
      const raced = await collection
        .getFirstListItem(`child_id = "${childId}"`, { requestKey: null })
        .catch(() => null)
      if (!raced) throw err
      await collection.update(raced.id, { justificativa: justificativa || '' })
    }
  } catch (err) {
    throw new Error(getErrorMessage(err))
  }
}

/** Desmarca o recebimento (exclui o registro da criança). */
export async function deleteEntregaCrianca(childId: string): Promise<void> {
  try {
    const existing = await pb
      .collection('natal_entregas_criancas')
      .getFirstListItem(`child_id = "${childId}"`, { requestKey: null })
      .catch(() => null)
    if (existing) await pb.collection('natal_entregas_criancas').delete(existing.id)
  } catch (err) {
    throw new Error(getErrorMessage(err))
  }
}

/** Recarrega as marcações (a lista é pequena — uma requisição paginada). */
export async function listEntregasCriancas(): Promise<NatalEntregaCrianca[]> {
  return pb.collection('natal_entregas_criancas').getFullList<NatalEntregaCrianca>({
    sort: '-created',
    requestKey: null,
  })
}
