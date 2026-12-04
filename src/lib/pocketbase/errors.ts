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

/** Mensagem amigável para falhas de exclusão (com tratamento de 401/sessão expirada). */
export function getFriendlyDeleteErrorMessage(error: unknown): string {
  if (isAuthExpiredError(error)) {
    return 'Sua sessão expirou. Faça login novamente para concluir a exclusão.'
  }
  const msg = getErrorMessage(error)
  return msg || 'Não foi possível concluir a exclusão. Tente novamente.'
}

export function getErrorMessage(error: unknown): string {
  if (!(error instanceof ClientResponseError)) {
    return error instanceof Error ? error.message : 'Ocorreu um erro inesperado.'
  }
  const msgs = Object.values(extractFieldErrors(error))
  return msgs.length > 0 ? msgs.join(' ') : error.message || 'Ocorreu um erro inesperado.'
}
