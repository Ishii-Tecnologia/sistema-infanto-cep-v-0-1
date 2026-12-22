import { useEffect, useMemo, useState } from 'react'
import {
  Gift,
  Eye,
  Search,
  Users,
  Baby,
  RefreshCw,
  ListChecks,
  ClipboardList,
  CalendarDays,
} from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { familyService } from '@/services/families'
import {
  natalEntregasService,
  entregaNoAnoAtivo,
  fetchVigenciaAnoAtivo,
  EntregaVigencia,
  NatalEntrega,
} from '@/services/natalEntregas'
import { Family } from '@/types'
import { familyMatchesSearch } from '@/lib/familySearch'
import { formatPhoneBR } from '@/lib/phoneBR'
import { useToast } from '@/hooks/use-toast'
import { getErrorMessage } from '@/lib/pocketbase/errors'
import { VoiceTextInput } from '@/components/VoiceTextInput'
import { NatalFamilyDialog } from '@/components/natal/NatalFamilyDialog'
import { NatalDeliveryList } from '@/components/natal/NatalDeliveryList'
import { NatalChildListDialog } from '@/components/natal/NatalChildListDialog'
import {
  NatalEntregaCrianca,
  deliveredChildIds,
  isNatalFamilyComplete,
  natalEntregasCriancaService,
} from '@/services/natalEntregasCrianca'
import natalTreeImg from '@/assets/image-80489.png'
import { useFestaNatalAccess } from '@/hooks/useFestaNatalAccess'
import { NatalPctProvider, useNatalPct } from '@/contexts/NatalPctContext'

/**
 * Festa de Natal: a busca de famílias fica direto na página — sem etapa
 * intermediária. Selecionar uma família abre a ficha de sacolinha; fechar
 * volta para a busca. TODOS os usuários veem a lista (somente leitura); o
 * LANÇAMENTO da sacolinha fica restrito aos papéis autorizados nas
 * Configurações (admin sempre liberado) — ver useFestaNatalAccess.
 *
 * v0.0.235: a página é envolvida em NatalPctProvider, que busca os percentuais
 * de presença UMA vez (cache em memória enquanto a página vive) — o modal da
 * família consome o mapa pronto, sem buscas por abertura (regra de cálculo
 * intacta: services/natalPctLocal.ts). Um botão "Atualizar" refaz a busca
 * (presenças novas lançadas durante o dia aparecem sem sair da página).
 *
 * Vigência (v0.0.359): TODAS as informações de entrega (selo de árvore e
 * contador "X de Y") consideram SOMENTE entregas dentro do intervalo
 * Início→Encerramento do ano letivo ativo (entregaNoAnoAtivo — regra única em
 * services/natalEntregas.ts); sem intervalo configurado, vale o ano-calendário
 * do ano ativo (NatalPctContext.year).
 */
function FestaNatalPageInner() {
  const { toast } = useToast()
  const { year } = useNatalPct()
  const [families, setFamilies] = useState<Family[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Family | null>(null)
  /** Lista de entrega por CRIANÇA (v0.0.287): marcações individuais carregadas
      na abertura da página e refrescadas pelo botão "Atualizar". */
  const [entregasCriancas, setEntregasCriancas] = useState<NatalEntregaCrianca[]>([])
  const [deliveryListOpen, setDeliveryListOpen] = useState(false)
  /** Lista de elegibilidade das crianças (sacolinha de Natal) — v0.0.345+. */
  const [childListOpen, setChildListOpen] = useState(false)
  /** Linhas mínimas (family_id + delivered_at) dos lançamentos por família —
      a DATA vem junto para filtrar pela vigência do ano letivo ativo (regra
      única entregaNoAnoAtivo). Atualizado localmente pelo modal
      (onEntregasChanged) — SEM refetch de nada (o refetch completo ao fechar a
      ficha era a maior lentidão, v0.0.249). */
  const [entregasRows, setEntregasRows] = useState<
    Pick<NatalEntrega, 'family_id' | 'delivered_at'>[]
  >([])
  const { allowed: canLaunch, loading: accessLoading } = useFestaNatalAccess()
  // Cache dos percentuais de presença (buscado UMA vez no mount, refrescável
  // pelo botão "Atualizar"). O modal da família apenas o consome — sem novas
  // requisições por abertura (v0.0.235).
  const { refresh, refreshing } = useNatalPct()

  // Intervalo do ano letivo ATIVO (regra única em services/natalEntregas.ts):
  // alimenta o filtro de vigência do selo "Ok" e do contador "X de Y".
  const [activeRange, setActiveRange] = useState<EntregaVigencia>({ start: '', end: '' })
  useEffect(() => {
    let cancelled = false
    fetchVigenciaAnoAtivo().then((vigencia) => {
      if (!cancelled) setActiveRange(vigencia)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const loadFamilies = async () => {
    setLoading(true)
    try {
      // Escopo forçado 'all': a Festa de Natal não aplica NENHUM filtro de
      // sala/papel na lista — TODAS as famílias cadastradas aparecem para
      // qualquer usuário autenticado (a regra de papéis controla apenas o
      // lançamento da sacolinha, ver useFestaNatalAccess).
      // Famílias (com responsáveis/crianças, em lotes no serviço) e só os
      // family_id dos lançamentos para o selo "Ok" — sem baixar foto/datas.
      const [familyList, entregaIds, entregasCriancas] = await Promise.all([
        familyService.getAll('all'),
        natalEntregasService.listFamilyIds(),
        natalEntregasCriancaService.listAll().catch(() => [] as NatalEntregaCrianca[]),
      ])
      setFamilies(familyList)
      setEntregasRows(entregaIds)
      setEntregasCriancas(entregasCriancas)
    } catch (err) {
      toast({
        title: 'Sistema Infanto-CEP',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadFamilies()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const filtered = families.filter((f) => familyMatchesSearch(f, search))

  /**
   * Marcações por criança VÁLIDAS para o ano letivo ATIVO (regra única
   * entregaNoAnoAtivo): alimenta o selo "Ok" e o contador da ficha.
   */
  const entregasCriancasAno = useMemo(
    () => entregasCriancas.filter((e) => entregaNoAnoAtivo(e.delivered_at, activeRange, year)),
    [entregasCriancas, activeRange, year],
  )
  /**
   * Selo "Ok" (árvore de Natal) — MESMO critério da ficha (v0.0.301/0.302):
   * lançamento antigo por família OU todas as crianças ativas da família
   * entregues pela Lista de Entrega. Somente entregas DENTRO da vigência do
   * ano letivo ativo (entregaNoAnoAtivo). Derivado AQUI da lista de marcações
   * (entregasCriancasAno), que o modal da Lista de Entrega refresca via
   * onEntregasChanged — sem refetch de famílias.
   */
  const deliveredChildren = useMemo(
    () => deliveredChildIds(entregasCriancasAno),
    [entregasCriancasAno],
  )
  /**
   * family_ids com lançamento por família DENTRO da vigência do ano letivo
   * ativo (mesma regra entregaNoAnoAtivo) — alimenta o selo "Ok" dos cards.
   */
  const entregaFamilyIdsAno = useMemo(() => {
    const set = new Set<string>()
    for (const e of entregasRows) {
      if (entregaNoAnoAtivo(e.delivered_at, activeRange, year)) set.add(e.family_id)
    }
    return set
  }, [entregasRows, activeRange, year])
  const completeFamilyIds = useMemo(() => {
    const set = new Set<string>()
    for (const fam of families) {
      if (isNatalFamilyComplete(fam, entregaFamilyIdsAno, deliveredChildren)) set.add(fam.id)
    }
    return set
  }, [families, entregaFamilyIdsAno, deliveredChildren])

  // Totais da lista COMPLETA carregada do banco — ficam fixos no topo e NÃO
  // mudam com a busca, para o usuário ver sempre o tamanho da lista inteira.
  const totalFamilies = families.length
  const totalChildren = families.reduce((sum, f) => sum + (f.children?.length || 0), 0)

  const handleCloseFamily = () => {
    setSelected(null)
    // v0.0.249: fechar a ficha NÃO refaz o fetch completo de famílias +
    // entregas (era a maior lentidão depois de lançar). A página já recebeu
    // onEntregasChanged do modal, que atualizou apenas o selo "Ok" da família
    // afetada. O botão "Atualizar" segue disponível para um refetch completo.
  }

  /**
   * Selo "Ok" atualizado pelo modal (lançou/excluiu sacolinha): ajusta APENAS o
   * id da família afetada no Set em memória — sem refetch de famílias, sem
   * refetch de entregas, sem flash na lista. O botão "Atualizar" continua
   * disponível para quem quiser recarregar tudo.
   */
  const handleEntregasChanged = (familyId: string, hasEntregas: boolean) => {
    // Lançamento novo = hoje (dentro da vigência); excluiu a última => família
    // sai do selo. A data real vai junto para a regra de vigência filtrar.
    setEntregasRows((prev) => {
      const outras = prev.filter((e) => e.family_id !== familyId)
      if (hasEntregas) {
        return [...outras, { family_id: familyId, delivered_at: new Date().toISOString() }]
      }
      return outras
    })
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          {/* Totais de famílias e crianças lado a lado, na MESMA LINHA do
              título (pedido do usuário). Em telas estreitas o título quebra
              para uma linha e os dois badges juntos ficam na de baixo.
              Totais da lista completa — não mudam com a busca. */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Gift className="h-6 w-6 text-rose-600" />
              Festa de Natal — Buscar Família
            </h1>
            {!loading && families.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="gap-1.5 text-xs">
                  <Users className="h-3.5 w-3.5" aria-hidden="true" />
                  {totalFamilies} {totalFamilies === 1 ? 'família' : 'famílias'}
                </Badge>
                <Badge variant="outline" className="gap-1.5 text-xs">
                  <Baby className="h-3.5 w-3.5" aria-hidden="true" />
                  {totalChildren} {totalChildren === 1 ? 'criança' : 'crianças'}
                </Badge>
                {/* Ano letivo ativo ao lado da quantidade de crianças (pedido
                    do usuário) — mesmo padrão de badge do modal de
                    Elegibilidade. */}
                <Badge variant="outline" className="gap-1.5 text-xs">
                  <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                  {year || '—'}
                </Badge>
              </div>
            )}
          </div>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Busque a família e consulte as entregas das sacolinhas de Natal.
          </p>
          {!accessLoading && !canLaunch && (
            <p className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900">
              <Eye className="h-3 w-3" aria-hidden="true" />
              Somente visualização — lançamento restrito a papéis autorizados.
            </p>
          )}
        </div>
        {/* Botões e busca empilhados na MESMA coluna à direita: a caixa de busca
            fica abaixo dos botões e a coluna usa stretch, de modo que a borda
            esquerda da busca fique exatamente alinhada com a borda esquerda do
            botão "Lista de Entrega" (pedido do usuário). */}
        <div className="flex flex-col gap-2 shrink-0">
          <div className="flex items-center gap-2">
            {/* Lista de entrega POR CRIANÇA (v0.0.287): abre o modal com todas as
                crianças agrupadas em Pré + salas, em ordem alfabética. */}
            <Button
              type="button"
              size="sm"
              onClick={() => setDeliveryListOpen(true)}
              className="bg-rose-600 hover:bg-rose-700 text-white"
            >
              <ListChecks className="h-4 w-4 mr-1.5" aria-hidden="true" />
              Lista de Entrega
            </Button>
            {/* Lista de elegibilidade das crianças: frequência + marcação de
                recebimento com justificativa (aberta a todos, gravação segue
                canLaunch). */}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setChildListOpen(true)}
              title="Lista das crianças cadastradas com frequência e elegibilidade à sacolinha de Natal"
            >
              <ClipboardList className="h-4 w-4 mr-1.5" aria-hidden="true" />
              Elegibilidade
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={refresh}
              disabled={refreshing}
              title="Recarregar os percentuais de presença e as marcações da lista de entrega"
            >
              <RefreshCw
                className={`h-4 w-4 mr-1.5 ${refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {refreshing ? 'Atualizando...' : 'Atualizar'}
            </Button>
          </div>
          {/* Mesmo padrão de voz dos campos de Famílias: VoiceTextInput
              (useVoiceInput + VoiceMicButton, dedup v0.0.113). O modo 'replace'
              troca o texto da busca pelo enunciado ditado. */}
          <div className="relative w-full sm:w-80">
            <Search className="absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            <VoiceTextInput
              placeholder="Buscar por nome da família, responsável ou aluno..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              voiceMode="replace"
              className="pl-9"
              aria-label="Buscar por nome da família, responsável ou aluno"
              autoFocus
            />
          </div>
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Card key={i} className="animate-pulse">
              <CardHeader className="pb-2">
                <div className="h-5 w-2/3 bg-muted rounded" />
                <div className="h-3 w-1/3 bg-muted rounded mt-2" />
              </CardHeader>
              <CardContent className="pt-0">
                <div className="h-3 w-3/4 bg-muted rounded" />
              </CardContent>
            </Card>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {filtered.map((fam) => (
            <Card
              key={fam.id}
              className="hover:border-rose-300 transition-all cursor-pointer shadow-xs"
              onClick={() => setSelected(fam)}
            >
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <CardTitle className="text-base font-bold truncate">
                      {fam.reference_name}
                    </CardTitle>
                    <CardDescription className="text-xs mt-1">
                      {formatPhoneBR(fam.primary_phone || '') || 'Sem telefone registrado'}
                    </CardDescription>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <Badge variant="outline" className="text-xs">
                      {fam.children?.length || 0} criança(s)
                    </Badge>
                    {completeFamilyIds.has(fam.id) && (
                      <div className="flex items-center gap-1.5">
                        <img
                          src={natalTreeImg}
                          alt=""
                          width={40}
                          height={40}
                          className="h-10 w-10 object-contain shrink-0"
                        />
                        <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                          Ok
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="pt-0 space-y-1.5">
                <p className="text-xs text-slate-700 dark:text-slate-300 truncate">
                  {(fam.guardians || []).map((g) => g.name).join(', ') || 'Sem responsáveis'}
                </p>
                {/* Nomes das crianças direto da família carregada (getAll anexa
                    guardians/children em memória — v0.0.216: sem expand).
                    Lista pequena para facilitar a identificação da família. */}
                {fam.children && fam.children.length > 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    <Baby
                      className="inline h-3 w-3 mr-1 align-[-2px] text-rose-400"
                      aria-hidden="true"
                    />
                    <span className="sr-only">Crianças: </span>
                    {fam.children.map((c) => c.name).join(', ')}
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground/70 italic">
                    Sem crianças cadastradas
                  </p>
                )}
              </CardContent>
            </Card>
          ))}
          {filtered.length === 0 && (
            <div className="flex flex-col items-center gap-2 text-muted-foreground col-span-full py-10">
              <Users className="h-8 w-8" />
              <p className="text-sm">Nenhuma família encontrada.</p>
            </div>
          )}
        </div>
      )}

      <NatalFamilyDialog
        family={selected}
        onClose={handleCloseFamily}
        onEntregasChanged={handleEntregasChanged}
        entregasCriancas={entregasCriancas}
        entregaFamilyIds={entregaFamilyIdsAno}
        canLaunch={!accessLoading && canLaunch}
      />

      {deliveryListOpen && (
        <NatalDeliveryList
          families={families}
          entregas={entregasCriancas}
          canLaunch={!accessLoading && canLaunch}
          onClose={() => setDeliveryListOpen(false)}
          onEntregasChanged={() => {
            // Recarrega apenas as marcações por criança (sem refetch de
            // famílias). O selo "Ok" é derivado destas marcações na renderização
            // (isFamilyOk): todas as crianças ativas entregues => selo.
            natalEntregasCriancaService
              .listAll()
              .then((list) => setEntregasCriancas(list))
              .catch(() => undefined)
          }}
        />
      )}

      {childListOpen && (
        <NatalChildListDialog
          families={families}
          entregas={entregasCriancas}
          canLaunch={!accessLoading && canLaunch}
          open={childListOpen}
          onClose={() => setChildListOpen(false)}
          onEntregasChanged={(list) => setEntregasCriancas(list)}
        />
      )}
    </div>
  )
}

/**
 * Página pronta: o provider fica FORA do conteúdo e carrega os percentuais em
 * paralelo ao carregamento das famílias — quando o usuário abre a primeira
 * ficha, o mapa já está quase sempre pronto (sem espera visível).
 */
export default function FestaNatalPage() {
  return (
    <NatalPctProvider>
      <FestaNatalPageInner />
    </NatalPctProvider>
  )
}
