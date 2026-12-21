import pb from '@/lib/pocketbase/client'
import { getErrorMessage } from '@/lib/pocketbase/errors'
import { NatalEntregaCrianca } from '@/services/natalEntregasCrianca'

/**
 * Marcação de recebimento da sacolinha (por CRIANÇA) na lista de elegibilidade
 * do modal "Festa de Natal — Buscar Família".
 *
 * Reutiliza a collection natal_entregas_criancas (v0.0.287): o campo
 * `justificativa` (texto livre) é a justificativa do recebimento — preenchida
 * na própria lista, o registro do recebimento fica inalterado. updateRule é
 * null na collection: desmarcar = excluir o registro (mesma regra da Lista
 * de Entrega).
 */

/** Cria (ou atualiza, se já existir) a marcação de recebimento da criança. */
export async function upsertEntregaCrianca(
  childId: string,
  familyId: string,
  justificativa: string,
): Promise<void> {
  const existing = await pb
    .collection('natal_entregas_criancas')
    .getFirstListItem(`child_id = "${childId}"`, { requestKey: null })
    .catch(() => null)

  try {
    if (existing) {
      await pb.collection('natal_entregas_criancas').update(existing.id, {
        justificativa: justificativa || '',
      })
      return
    }

    await pb.collection('natal_entregas_criancas').create({
      child_id: childId,
      family_id: familyId,
      justificativa: justificativa || '',
    })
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
