import pb from '@/lib/pocketbase/client'

export interface PurgeMovimentacoesResponse {
  success: boolean
  purgedBookLoans: number
  purgedDidacticLoans: number
  total: number
  monthsOld: number
  cutoffDate: string
  message: string
}

export interface PurgeMovimentacoesCountResponse {
  success: boolean
  bookCount: number
  didacticCount: number
  total: number
  monthsOld: number
  cutoffDate: string
}

/** Período padrão do expurgo: empréstimos devolvidos há mais de 2 anos. */
export const PURGE_DEFAULT_MONTHS_OLD = 24

export const bookLoanPurgeService = {
  /**
   * Conta (SEM apagar) as movimentações devolvidas mais antigas que o período,
   * chamando a rota server-side exclusiva de administrador.
   */
  async countOldReturnedLoans(monthsOld: number): Promise<PurgeMovimentacoesCountResponse> {
    return pb.send<PurgeMovimentacoesCountResponse>(
      '/backend/v1/infanto-cep/expurgo-movimentacoes',
      {
        method: 'GET',
        query: { monthsOld: String(Math.floor(monthsOld) || PURGE_DEFAULT_MONTHS_OLD) },
      },
    )
  },

  /**
   * Executa o expurgo permanente (após confirmação explícita na tela),
   * chamando a rota server-side exclusiva de administrador.
   */
  async purgeOldReturnedLoans(monthsOld: number): Promise<PurgeMovimentacoesResponse> {
    return pb.send<PurgeMovimentacoesResponse>('/backend/v1/infanto-cep/expurgo-movimentacoes', {
      method: 'POST',
      body: { monthsOld: Math.floor(monthsOld) || PURGE_DEFAULT_MONTHS_OLD },
    })
  },
}
