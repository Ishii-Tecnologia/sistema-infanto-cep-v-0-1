import pb from '@/lib/pocketbase/client'
import { getErrorMessage } from '@/lib/pocketbase/errors'
import { Family } from '@/types'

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

/**
 * Conjunto dos child_id que JÁ TÊM sacolinha marcada na Lista de Entrega
 * (v0.0.301): a presença do registro em natal_entregas_criancas É a entrega —
 * "present" só distingue criança presente de "recebido por outro" (ambas
 * contam como entregue).
 */
export function deliveredChildIds(entregas: NatalEntregaCrianca[]): Set<string> {
  return new Set(entregas.map((e) => e.child_id))
}

/**
 * Critério do selo de árvore de Natal da FESTA DE NATAL (v0.0.301, agora
 * também na ficha da família): a família completa tem o selo quando
 *   a) tem lançamento antigo POR FAMÍLIA (coleção natal_entregas, critério
 *      que sempre existiu — convive com o novo), OU
 *   b) TODAS as suas crianças ATIVAS (active !== false) têm marcação na Lista
 *      de Entrega por criança (natal_entregas_criancas).
 * Criança ativa sem marcação => sem selo (nem na lista nem na ficha), mesmo
 * quando as demais já têm. Família sem criança ativa segue o critério antigo
 * (a), pois (b) fica vazio/true — sem falsos positivos.
 */
export function isNatalFamilyComplete(
  family: Pick<Family, 'id' | 'children'>,
  familyEntregadoIds: ReadonlySet<string>,
  entregasCriancas: ReadonlySet<string>,
): boolean {
  if (familyEntregadoIds.has(family.id)) return true
  const activeChildren = (family.children || []).filter((c) => c.active !== false)
  return activeChildren.length > 0 && activeChildren.every((c) => entregasCriancas.has(c.id))
}
