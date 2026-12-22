import pb from '@/lib/pocketbase/client'

export interface ClassroomRecalcResponse {
  success: boolean
  /** Ano do corte (ano letivo ativo usado como base). */
  cutoffYear: number
  cutoffMonth: number
  cutoffDay: number
  /** De onde veio o ano do corte: ano_letivo | system_settings.school_year | ano-corrente. */
  cutoffSource: string
  /** Faixas etárias usadas (lidas de system_settings.classrooms). */
  rooms: { id: string; minAge: number; maxAge: number }[]
  /** Crianças ativas varridas. */
  scanned: number
  /** Crianças cuja sala foi atualizada. */
  changed: number
  /** Crianças que já estavam na sala correta (nada gravado). */
  alreadyOk: number
  /** Crianças sem data de nascimento (não tocadas). */
  skippedNoBirth: number
  /** Atualizadas por sala destino. */
  perTarget: Record<string, number>
  /** Atualizadas por sala de origem. */
  perSource: Record<string, number>
  message: string
}

/**
 * Recalcula as salas de todas as crianças ativas pela idade na data de corte
 * (01/03) do ano letivo ativo — o mesmo recálculo da migração 0058, mas lendo
 * o ano e as faixas etárias dinamicamente. Idempotente: só grava onde a sala
 * difere. Rota server-side exclusiva de Administrador (validada no servidor).
 */
export async function recalcularSalasPorIdade(): Promise<ClassroomRecalcResponse> {
  return pb.send<ClassroomRecalcResponse>('/backend/v1/infanto-cep/recalcular-salas', {
    method: 'POST',
  })
}
