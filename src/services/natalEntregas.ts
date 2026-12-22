import pb from '@/lib/pocketbase/client'
import { schoolYearService } from '@/services/schoolYear'

export interface NatalEntrega {
  id: string
  collectionId: string
  collectionName?: string
  family_id: string
  person_name: string
  delivered_at: string
  photo?: string
  created_by?: string
  /** Nome do operador logado que realizou a entrega (ausente em registros antigos). */
  operator_name?: string
  created?: string
  updated?: string
}

/** Formata uma data/hora no padrão brasileiro dd/mm/aaaa HH:mm (fuso local). */
export function formatNatalDateTime(value: Date | string): string {
  const d = typeof value === 'string' ? new Date(value) : value
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** Dia "YYYY-MM-DD" de uma data do PocketBase ("2027-03-06 00:00:00.000Z" etc.). */
function isoDay(value: string | undefined): string {
  return (value || '').slice(0, 10)
}

/** Intervalo Início→Encerramento do ano letivo ativo (strings vazias = não configurado). */
export interface EntregaVigencia {
  start: string
  end: string
}

/**
 * REGRA ÚNICA de vigência das entregas de sacolinha (Festa de Natal): a
 * entrega pertence ao ano letivo ATIVO somente se a DATA da entrega estiver
 * dentro do intervalo Início→Encerramento do ano letivo ativo (as coleções
 * natal_entregas e natal_entregas_criancas NÃO têm campo de ano — o filtro é
 * pela data). Sem intervalo configurado, vale o ano-calendário do ano ativo
 * (`year` — mesmo ano do cálculo de percentuais, NatalPctContext). Sem ano
 * nem intervalo, a entrega conta (comportamento legado).
 *
 * Usada em TODOS os pontos de exibição: selo de árvore da página, contador
 * "X de Y sacolinhas" da ficha, tick por criança e lista de lançamentos.
 */
export function entregaNoAnoAtivo(
  deliveredAt: string | undefined,
  range: EntregaVigencia,
  year: number,
): boolean {
  const day = isoDay(deliveredAt)
  if (!day) return false
  const start = isoDay(range.start)
  const end = isoDay(range.end)
  if (start && day < start) return false
  if (end && day > end) return false
  if (!start && !end && year > 0) return Number(day.slice(0, 4)) === year
  return true
}

/**
 * Intervalo do ano letivo ATIVO (ano_letivo status = "ativo") para alimentar
 * entregaNoAnoAtivo. Falha/devolve strings vazias quando não há ano ativo
 * configurado (aí o filtro cai no ano-calendário do `year` do chamador).
 */
export async function fetchVigenciaAnoAtivo(): Promise<EntregaVigencia> {
  try {
    const ano = await schoolYearService.getActive()
    return { start: isoDay(ano?.data_inicio), end: isoDay(ano?.data_fim) }
  } catch {
    return { start: '', end: '' }
  }
}

export const natalEntregasService = {
  /** Todos os lançamentos de todos as famílias (para o relatório da sacolinha). */
  async listAll(): Promise<NatalEntrega[]> {
    return pb.collection('natal_entregas').getFullList<NatalEntrega>({
      sort: '-delivered_at',
      requestKey: null,
    })
  },

  /**
   * family_id + delivered_at de TODOS os lançamentos por família (selo "Ok"
   * da Festa de Natal): payload mínimo, sem foto nem operador — a DATA vem
   * junto para a página filtrar pela vigência do ano letivo ativo
   * (entregaNoAnoAtivo). Lista completa, como listAll.
   */
  async listFamilyIds(): Promise<Pick<NatalEntrega, 'family_id' | 'delivered_at'>[]> {
    const rows = await pb
      .collection('natal_entregas')
      .getFullList<Pick<NatalEntrega, 'family_id' | 'delivered_at'>>({
        fields: 'family_id,delivered_at',
        requestKey: null,
      })
    return rows.map((r) => ({ family_id: r.family_id, delivered_at: r.delivered_at }))
  },

  async listByFamily(familyId: string): Promise<NatalEntrega[]> {
    return pb.collection('natal_entregas').getFullList<NatalEntrega>({
      filter: `family_id = "${familyId}"`,
      sort: '-delivered_at',
      requestKey: null,
    })
  },

  async create(input: {
    familyId: string
    personName: string
    deliveredAt: Date
    photo: File | null
  }): Promise<NatalEntrega> {
    const body = new FormData()
    body.append('family_id', input.familyId)
    body.append('person_name', input.personName)
    body.append('delivered_at', input.deliveredAt.toISOString())
    const operatorId = pb.authStore.record?.id
    if (operatorId) body.append('created_by', operatorId)
    const operatorName = pb.authStore.record?.name || pb.authStore.record?.email
    if (operatorName) body.append('operator_name', String(operatorName))
    if (input.photo) body.append('photo', input.photo)
    return pb.collection('natal_entregas').create<NatalEntrega>(body)
  },

  /** Exclui um lançamento (a regra de API permite somente o perfil admin). */
  async remove(id: string): Promise<void> {
    await pb.collection('natal_entregas').delete(id)
  },

  photoUrl(entrega: NatalEntrega, thumb?: string): string {
    if (!entrega.photo) return ''
    return pb.files.getURL(entrega, entrega.photo, thumb ? { thumb } : undefined)
  },
}
