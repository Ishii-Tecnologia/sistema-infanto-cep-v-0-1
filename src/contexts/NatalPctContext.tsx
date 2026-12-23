import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import React from 'react'
import {
  ChildAttendancePct,
  NatalAttendancePctResponse,
  AGE_REFERENCE_DATE_KEY,
  FESTA_NATAL_MIN_PRESENCE_PCT_KEY,
  FESTA_NATAL_MIN_PRESENCE_PCT_DEFAULT,
  normalizeMinPresencePct,
  parseAgeReferenceDate,
  AGE_REFERENCE_DATE_DEFAULT,
} from '@/services/natalEligibility'
import { settingsService } from '@/services/settings'
import { fetchNatalAttendancePctLocal } from '@/services/natalPctLocal'

/**
 * Cache dos percentuais de presença da Festa de Natal (v0.0.235):
 *
 * Os dados (ano letivo ativo + aulas + presenças + settings) são buscados UMA
 * VEZ quando a página /festa-natal monta — não a cada abertura de ficha. O
 * modal da família (NatalFamilyDialog) passa a consumir o mapa pronto
 * (child_id -> percentuais), o que elimina as dezenas de requisições e o
 * recálculo completo que ele executava a cada abertura (v0.0.229/0.234).
 *
 * Mesma regra de cálculo validada (services/natalPctLocal.ts): denominador =
 * AULAS NÃO CANCELADAS dentro da vigência do ano letivo ativo (Início→
 * Encerramento); numerador = registros de presença REAIS (status "present")
 * da criança nessas aulas; "guardian" excluído; criança sem NENHUM registro
 * fica fora do mapa (selo "Sem registro de presença").
 *
 * A regra v0.0.229 de recarregar dados ao abrir o diálogo é cumprida pelo
 * refetch no MOUNT da página (dados frescos a cada entrada em /festa-natal).
 * O botão "Atualizar" da página foi retirado (v0.0.389): recarregar a página
 * refaz a busca.
 *
 * O cache vive no provider (montado pela página /festa-natal): ao sair da
 * página ele é descartado, e ao voltar é recarregado do zero.
 */

export interface NatalPctState {
  /** child_id -> percentuais (mesma chave usada pelos selos dos diálogos). */
  pctByChild: Record<string, ChildAttendancePct>
  /** Ano letivo ativo usado no cálculo (0 quando não há ano configurado). */
  year: number
  /** Mínimo de presença configurado (default 70). */
  minPct: number
  /** Data de referência (dd/mm) para o cálculo das idades. */
  ageRef: { dd: number; mm: number }
  /** true durante o PRIMEIRO carregamento (sem dados anteriores para mostrar). */
  loading: boolean
  /** true quando há um refetch em andamento (dados anteriores preservados). */
  refreshing: boolean
  /** true quando a última tentativa de carregamento falhou (cache vazio). */
  error: boolean
  /** Refaz a busca completa (sem botão na página — exposto para reuso futuro). */
  refresh: () => void
}

const NatalPctContext = createContext<NatalPctState | null>(null)

interface NatalPctProviderProps {
  children: React.ReactNode
}

export function NatalPctProvider({ children }: NatalPctProviderProps) {
  const [data, setData] = useState<NatalAttendancePctResponse | null>(null)
  const [minPct, setMinPct] = useState<number>(FESTA_NATAL_MIN_PRESENCE_PCT_DEFAULT)
  const [ageRef, setAgeRef] = useState<{ dd: number; mm: number }>(() =>
    parseAgeReferenceDate(AGE_REFERENCE_DATE_DEFAULT),
  )
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    return () => {
      mountedRef.current = false
    }
  }, [])

  const load = useCallback(async (isRefresh: boolean) => {
    if (isRefresh) setRefreshing(true)
    else setLoading(true)
    setError(false)
    try {
      // Settings toleram falha (fallback para o default, como na v0.0.229):
      // só a busca dos percentuais pode rejeitar o Promise.all.
      const [pctRes, minPctRaw, ageRefRaw] = await Promise.all([
        fetchNatalAttendancePctLocal(),
        settingsService.getSetting(FESTA_NATAL_MIN_PRESENCE_PCT_KEY).catch(() => null),
        settingsService.getSetting(AGE_REFERENCE_DATE_KEY).catch(() => null),
      ])
      if (!mountedRef.current) return
      setData(pctRes)
      setMinPct(normalizeMinPresencePct(minPctRaw))
      setAgeRef(parseAgeReferenceDate(ageRefRaw))
    } catch (err) {
      console.warn('natal-pct-cache: falha ao carregar percentuais', err)
      if (mountedRef.current) setError(true)
      throw err
    } finally {
      if (mountedRef.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [])

  useEffect(() => {
    load(false).catch(() => {
      /* erro já sinalizado via setError; o toast fica na página */
    })
  }, [load])

  const refresh = useCallback(() => {
    load(true).catch(() => {
      /* idem */
    })
  }, [load])

  const value = useMemo<NatalPctState>(
    () => ({
      pctByChild: data?.children ?? {},
      year: data?.year ?? 0,
      minPct,
      ageRef,
      loading,
      refreshing,
      error,
      refresh,
    }),
    [data, minPct, ageRef, loading, refreshing, error, refresh],
  )

  return <NatalPctContext.Provider value={value}>{children}</NatalPctContext.Provider>
}

/** Consumidor do cache; null só ocorre fora de NatalPctProvider (bug de montagem). */
export function useNatalPct(): NatalPctState {
  const ctx = useContext(NatalPctContext)
  if (!ctx) {
    throw new Error('useNatalPct deve ser usado dentro de NatalPctProvider (página /festa-natal)')
  }
  return ctx
}
