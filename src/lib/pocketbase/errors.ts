import { ClientResponseError } from 'pocketbase'

export type FieldErrors = Record<string, string>

export function extractFieldErrors(error: unknown): FieldErrors {
  if (!(error instanceof ClientResponseError)) return {}
  const data = error.response?.data
  if (!data || typeof data !== 'object') return {}
  const errors: FieldErrors = {}
  for (const [field, detail] of Object.entries(data)) {
    if (
      detail &&
      typeof detail === 'object' &&
      'message' in detail &&
      typeof (detail as { message: unknown }).message === 'string'
    ) {
      errors[field] = (detail as { message: string }).message
    }
  }
  return errors
}

/** true quando o erro é de sessão expirada / não autenticado (401). */
export function isAuthExpiredError(error: unknown): boolean {
  return error instanceof ClientResponseError && error.status === 401
}

/** true quando o PocketBase respondeu 404 (registro ou coleção não encontrada). */
export function isNotFoundError(error: unknown): boolean {
  return error instanceof ClientResponseError && error.status === 404
}

/**
 * Mensagem amigável para falhas ao aprovar/recusar uma solicitação da
 * Biblioteca Didática. O caso mais comum é a solicitação não estar mais
 * pendente (já decidida por outro bibliotecário) ou ter sido removida —
 * o PocketBase responde 404 quando a updateRule nega o acesso ao registro.
 */
export function getFriendlyRequestDecisionErrorMessage(error: unknown): string {
  if (isAuthExpiredError(error)) {
    return 'Sua sessão expirou. Faça login novamente para concluir a operação.'
  }
  if (isNotFoundError(error)) {
    return 'Esta solicitação não está mais disponível. Ela pode ter sido decidida por outro usuário ou removida — atualize a lista.'
  }
  const msg = getErrorMessage(error)
  return msg || 'Não foi possível concluir a operação. Tente novamente.'
}

/** true quando o erro é a falha crua de relação obrigatória do PocketBase. */
export function isRequiredRelationDeleteError(error: unknown): boolean {
  if (!(error instanceof ClientResponseError) || error.status !== 400) return false
  return getErrorMessage(error).toLowerCase().includes('not part of a required relation reference')
}

/** Mensagem amigável para falhas de exclusão (com tratamento de 401/sessão expirada). */
export function getFriendlyDeleteErrorMessage(error: unknown): string {
  if (isAuthExpiredError(error)) {
    return 'Sua sessão expirou. Faça login novamente para concluir a exclusão.'
  }
  const msg = getErrorMessage(error)
  if (isRequiredRelationDeleteError(error)) {
    return 'Não foi possível concluir a exclusão: ainda existem registros vinculados a esta família no Sistema Infanto-CEP. Atualize a página e tente novamente; se o problema persistir, procure o suporte.'
  }
  return msg || 'Não foi possível concluir a exclusão. Tente novamente.'
}

/**
 * Mensagem amigável em português para falhas de sincronização (calendário de
 * sábados, ano letivo etc.). Substitui o texto bruto do PocketBase (ex.:
 * "Failed to update record.") por uma explicação em português. Quando o erro é
 * uma violação do índice único de datas das aulas (idx_lessons_date), explica
 * a colisão em linguagem de usuário.
 */
export function getFriendlySyncErrorMessage(error: unknown, contexto: string): string {
  if (isAuthExpiredError(error)) {
    return 'Sua sessão expirou. Faça login novamente para concluir a sincronização.'
  }
  const msg = getErrorMessage(error)
  const normalized = (msg || '').toLowerCase()
  const isUniqueViolation =
    error instanceof ClientResponseError &&
    error.status === 400 &&
    (normalized.includes('failed to update record') ||
      normalized.includes('unique constraint') ||
      normalized.includes('idx_lessons_date') ||
      normalized.includes('value already exists'))
  if (isUniqueViolation) {
    return `Não foi possível concluir a sincronização do ${contexto}: duas aulas ficaram com a mesma data. Tente sincronizar novamente — o sistema separa as datas automaticamente; se persistir, verifique se há duas aulas cadastradas para o mesmo sábado.`
  }
  if (normalized.includes('too many requests') || normalized.includes('429')) {
    return 'Muitas requisições simultâneas. Tente novamente em instantes.'
  }
  // Nunca devolve texto bruto em inglês: se a mensagem parece técnica (sem
  // acentos/pt-BR óbvios), cai na mensagem genérica amigável.
  const looksLikeRawEnglish = /^[a-z0-9 .,'"!?:;()-]+$/i.test(msg) && !/[ãáâàéêíóôõúç]/i.test(msg)
  if (msg && !looksLikeRawEnglish) {
    return msg
  }
  return `Não foi possível concluir a sincronização do ${contexto}. Tente novamente em instantes.`
}

export function withFriendlySyncError<T>(
  fn: () => Promise<T>,
  contexto = 'calendário',
): Promise<T> {
  return fn().catch((err) => {
    throw new Error(getFriendlySyncErrorMessage(err, contexto))
  })
}

export function getErrorMessage(error: unknown): string {
  if (!(error instanceof ClientResponseError)) {
    return error instanceof Error ? error.message : 'Ocorreu um erro inesperado.'
  }
  const msgs = Object.values(extractFieldErrors(error))
  return msgs.length > 0 ? msgs.join(' ') : error.message || 'Ocorreu um erro inesperado.'
}
