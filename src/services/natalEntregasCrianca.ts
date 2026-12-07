import pb from '@/lib/pocketbase/client'
import { getErrorMessage } from '@/lib/pocketbase/errors'

/**
 * Registro de entrega INDIVIDUAL de sacolinha por criança (Festa de Natal).
 * Um registro por criança: sacolinha entregue, por quem foi recebida (quando a
 * criança não está presente) e data/hora da marcação. A ausência de registro
 * significa "ainda não entregue".
 */
export interface NatalEntregaCrianca {
  id: string
  child_id: string
  family_id: string
  /** Nome de quem recebeu a sacolinha no lugar da criança (vazio quando presente). */
  receiver_name: string
  /** true = criança recebeu em pessoa; false = outra pessoa recebeu no lugar dela. */
  present: boolean
  delivered_at: string
  created: string
  updated: string
  expand?: {
    child_id?: { id: string; name: string; classroom?: string; birth_date?: string }
  }
}

export const natalEntregasCriancaService = {
  /** Lista completa das marcações (a tela usa para o estado de cada criança). */
  async listAll(): Promise<NatalEntregaCrianca[]> {
    return pb.collection('natal_entregas_criancas').getFullList<NatalEntregaCrianca>({
      sort: '-created',
      requestKey: null,
    })
  },

  /** Marca/registra a entrega da sacolinha de UMA criança. */
  async create(input: {
    childId: string
    familyId: string
    present: boolean
    receiverName?: string
    deliveredAt?: Date
  }): Promise<NatalEntregaCrianca> {
    const payload: Record<string, unknown> = {
      child_id: input.childId,
      family_id: input.familyId,
      present: Boolean(input.present),
      receiver_name: (input.receiverName || '').trim(),
      delivered_at: (input.deliveredAt ?? new Date()).toISOString(),
      created_by: pb.authStore.record?.id,
    }
    return pb.collection('natal_entregas_criancas').create<NatalEntregaCrianca>(payload)
  },

  /** Remove a marcação (desmarcar a entrega da criança). */
  async delete(id: string): Promise<void> {
    await pb.collection('natal_entregas_criancas').delete(id)
  },
}

/** Mensagem amigável para falha de marcação (mesmo padrão dos outros modais). */
export function friendlyEntregaCriancaError(err: unknown): string {
  return getErrorMessage(err)
}
