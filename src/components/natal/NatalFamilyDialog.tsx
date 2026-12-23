import { useEffect, useMemo, useState } from 'react'
import {
  Check,
  Eye,
  Phone,
  Trash2,
  Percent,
  Sparkles,
  CalendarDays,
  CalendarCheck,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Family, Guardian, Child } from '@/types'
import { formatPhoneBR } from '@/lib/phoneBR'
import { getClassroomBadge } from '@/lib/academic'
import { useToast } from '@/hooks/use-toast'
import { getErrorMessage } from '@/lib/pocketbase/errors'
import { useAuth } from '@/contexts/AuthContext'
import {
  natalEntregasService,
  formatNatalDateTime,
  entregaNoAnoAtivo,
  fetchVigenciaAnoAtivo,
  NatalEntrega,
} from '@/services/natalEntregas'
import { photoDisplayUrl } from '@/services/photos'
import { ImageLightbox } from '@/components/ImageLightbox'
import { isChildEligible, isChildAgeExempt } from '@/services/natalEligibility'
import { ageLabelFromBirthDate } from '@/services/natalAge'
import { useAcademic } from '@/contexts/AcademicContext'
import { useNatalPct } from '@/contexts/NatalPctContext'
import {
  NatalEntregaCrianca,
  deliveredChildIds,
  isNatalFamilyComplete,
  natalReceivingName,
} from '@/services/natalEntregasCrianca'
import natalTreeImg from '@/assets/image-80489.png'

interface NatalFamilyDialogProps {
  family: Family | null
  onClose: () => void
  /**
   * Avisa a página quando os lançamentos desta família mudam (lançou a primeira
   * sacolinha / excluiu a última) — a página ajusta o selo "Ok" LOCALMENTE,
   * sem refetch de famílias/entregas (v0.0.249: fechar a ficha não recarrega
   * nada; a lista de cards fica exatamente como estava).
   */
  onEntregasChanged?: (familyId: string, hasEntregas: boolean) => void
  /**
   * Marcações da Lista de Entrega POR CRIANÇA (v0.0.302): a página mantém esta
   * lista viva (onEntregasChanged da Lista de Entrega) e a passa como prop — a
   * ficha usa para o ícone de árvore ("todas as crianças entregues") sem fazer
   * NENHUMA consulta nova por abertura.
   */
  entregasCriancas?: NatalEntregaCrianca[]
  /** IDs com lançamento antigo POR FAMÍLIA (coleção natal_entregas) — selo que sempre existiu. */
  entregaFamilyIds?: ReadonlySet<string>
  /** false => ficha em modo somente visualização (sem lançar/excluir). */
  canLaunch?: boolean
}

/* ageLabelFromBirthDate: helper em services/natalAge.ts */
/* entregaNoAnoAtivo: regra única de vigência em services/natalEntregas.ts */

/**
 * Ficha da família na Festa de Natal: responsáveis, crianças e lançamentos
 * antigos por família (somente leitura — o lançamento de sacolinha é feito
 * EXCLUSIVAMENTE pela Lista de Entrega por criança, NatalDeliveryList; o botão
 * "Lançar Sacolinha" saiu da ficha). Cliques nas fotos de responsáveis abrem o
 * mesmo lightbox ampliado usado no cadastro de famílias (ImageLightbox), que
 * funciona sobre modal Radix (pointer-events-auto no root).
 *
 * Elegibilidade da sacolinha: ELEGÍVEL = ISENTA por idade (idade — na data de
 * referência configurada — menor que a Idade Mín. da Sala A) OU percentual de
 * presença no ano letivo ATIVO >= o mínimo configurado em system_settings
 * (festa_natal_min_presence_pct, default 70%). O percentual é calculado NO
 * PRÓPRIO FRONTEND (services/natalPctLocal.ts) e consumido do CACHE DA PÁGINA
 * (contexts/NatalPctContext.tsx) — buscado uma única vez ao entrar em
 * /festa-natal, sem requisições por abertura de ficha (v0.0.235; a regra
 * v0.0.229 de recarregar dados ao abrir o diálogo é cumprida pelo refetch no
 * mount da página). O percentual só é critério para quem NÃO é isento por
 * idade. Crianças não elegíveis aparecem com selo
 * "X% de presença — abaixo do mínimo".
 *
 * Quando canLaunch é false, a ficha abre em modo somente visualização: o botão
 * de excluir lançamento fica oculto (o aviso da seção de lançamentos explica).
 */
export function NatalFamilyDialog({
  family,
  onClose,
  onEntregasChanged,
  entregasCriancas = [],
  entregaFamilyIds,
  canLaunch = true,
}: NatalFamilyDialogProps) {
  const { toast } = useToast()
  const [entregas, setEntregas] = useState<NatalEntrega[]>([])
  const [lightboxImage, setLightboxImage] = useState<{
    src: string
    title?: string
    description?: string
  } | null>(null)
  const [entregaToDelete, setEntregaToDelete] = useState<NatalEntrega | null>(null)
  const [deleting, setDeleting] = useState(false)
  const { hasRole } = useAuth()
  // Cache da página /festa-natal (buscado UMA vez no mount da página) —
  // substitui o fetch + settings recarregados por abertura (v0.0.229/0.234).
  const { pctByChild, minPct, ageRef, year, loading: pctLoading } = useNatalPct()
  // Idade Mín. da Sala A — faixas etárias configuradas em Configurações
  // (card "Configuração de Salas e Faixas Etárias"). Derivado (não estado):
  // acompanha a configuração sem precisar de sincronização.
  const { classrooms } = useAcademic()
  const salaAMinAge = classrooms.find((c) => c.id === 'A')?.minAge ?? 0
  // Intervalo do ano letivo ATIVO (ano_letivo status = "ativo"): usado para
  // filtrar lançamentos de ANOS ANTERIORES na ficha (pedido do usuário) —
  // a coleção não tem campo de ano, o filtro é pela data da entrega.
  const [activeRange, setActiveRange] = useState<{ start: string; end: string }>({
    start: '',
    end: '',
  })
  useEffect(() => {
    let cancelled = false
    // Regra única (services/natalEntregas.ts): intervalo Início→Encerramento
    // do ano letivo ativo; strings vazias quando não há intervalo configurado.
    fetchVigenciaAnoAtivo().then((vigencia) => {
      if (!cancelled) setActiveRange(vigencia)
    })
    return () => {
      cancelled = true
    }
  }, [])
  /**
   * Marcações da Lista de Entrega por criança VÁLIDAS para o ano letivo ATIVO
   * (mesma regra única entregaNoAnoAtivo): alimenta o ícone de árvore, o
   * contador "X de Y", o tick verde e a liberação exibidos na ficha.
   */
  const entregasCriancasAno = useMemo(
    () => entregasCriancas.filter((e) => entregaNoAnoAtivo(e.delivered_at, activeRange, year)),
    [entregasCriancas, activeRange, year],
  )
  // Excluir lançamento: só admin autorizado (some no modo somente visualização).
  const canDeleteEntrega = canLaunch && hasRole(['admin'])
  const familyId = family?.id
  // "Quem está recebendo a sacolinha" (v0.0.304): reflete a Lista de Entrega
  // por criança — quando a família tem marcações, mostra quem EFETIVAMENTE
  // recebeu a sacolinha mais recente (responsável do cadastro na entrega
  // normal "Entregar"; o nome digitado em "Quem recebeu a sacolinha" quando a
  // criança estava ausente). Sem nenhuma marcação por criança, mantém o
  // comportamento antigo: responsável principal (primeiro da lista, sem
  // reordenação no serviço) — critério do lançamento antigo por família.
  // Derivado da prop entregasCriancas (mantida viva pela página via
  // onEntregasChanged da Lista de Entrega): atualiza ao vivo, sem consultas.
  const receivingName = useMemo(() => {
    if (!family) return '—'
    return natalReceivingName(family, entregasCriancasAno) || family.guardians?.[0]?.name || '—'
  }, [family, entregasCriancasAno])

  /** Exclui o lançamento confirmado e remove a linha da lista local. */
  const handleConfirmDelete = async () => {
    if (!entregaToDelete) return
    setDeleting(true)
    try {
      await natalEntregasService.remove(entregaToDelete.id)
      setEntregas((prev) => {
        const next = prev.filter((x) => x.id !== entregaToDelete.id)
        // Selo "Ok": excluiu a última sacolinha => família sai do selo, tudo
        // localmente na página (sem refetch — v0.0.249). Conta só as entregas
        // DENTRO do ano letivo ativo (mesma regra da lista exibida).
        const noAno = next.filter((e) => entregaNoAnoAtivo(e.delivered_at, activeRange, year))
        onEntregasChanged?.(entregaToDelete.family_id, noAno.length > 0)
        return next
      })
      toast({ title: 'Sistema Infanto-CEP', description: 'Lançamento excluído.' })
      setEntregaToDelete(null)
    } catch (err) {
      toast({
        title: 'Sistema Infanto-CEP',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setDeleting(false)
    }
  }

  const loadEntregas = async (id: string) => {
    try {
      const list = await natalEntregasService.listByFamily(id)
      setEntregas(list)
      // Selo "Ok" da lista de cards: atualizado LOCALMENTE na página (sem
      // refetch de nada — v0.0.249). Somente entregas do ano letivo ativo.
      const noAno = list.filter((e) => entregaNoAnoAtivo(e.delivered_at, activeRange, year))
      onEntregasChanged?.(id, noAno.length > 0)
    } catch (err) {
      toast({
        title: 'Sistema Infanto-CEP',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    }
  }

  useEffect(() => {
    setLightboxImage(null)
    setEntregaToDelete(null)
    if (familyId) loadEntregas(familyId)
    else setEntregas([])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [familyId])

  /**
   * Percentuais + mínimo + data de referência vêm do CACHE DA PÁGINA
   * (contexts/NatalPctContext.tsx), buscado UMA vez no mount de /festa-natal —
   * v0.0.235. A regra v0.0.229 (recarregar dados ao abrir o diálogo) continua
   * cumprida: o provider refaz a busca completa no mount da página (recarregar
   * a página refresca — o botão "Atualizar" foi retirado). Em caso de falha no
   * primeiro carregamento, o cache preserva o estado de erro e a página avisa;
   * os dados anteriores nunca são zerados silenciosamente.
   */

  /** Abre o lightbox com a foto do responsável/criança (arquivo novo ou Base64 legado). */
  const openPhotoLightbox = (person: Guardian | Child, relationshipOrSala?: string) => {
    const photoSrc = photoDisplayUrl(person)
    if (!photoSrc) return
    setLightboxImage({
      src: photoSrc,
      title: person.name,
      description: relationshipOrSala,
    })
  }

  /**
   * Ícone de árvore de Natal da FICHA (v0.0.302): MESMO critério do selo "Ok"
   * da lista principal — lançamento antigo por família OU todas as crianças
   * ATIVAS da família com sacolinha marcada na Lista de Entrega. A lista de
   * marcações vem da PÁGINA (prop entregasCriancas, mantida viva pelo
   * onEntregasChanged da Lista de Entrega): ao marcar/desmarcar a última
   * criança e reabrir a ficha, o ícone já reflete o estado atual sem
   * recarregar a página.
   */
  const familyComplete = useMemo(() => {
    if (!family) return false
    return isNatalFamilyComplete(
      family,
      entregaFamilyIds ?? new Set<string>(),
      deliveredChildIds(entregasCriancasAno),
    )
  }, [family, entregaFamilyIds, entregasCriancasAno])

  /**
   * Contador "X de Y sacolinha(s) entregue(s)" (v0.0.306): X = crianças ATIVAS da
   * família com marcação na Lista de Entrega por criança; Y = total de crianças
   * ativas (mesma lista usada pela árvore/selo). Derivado das props — sem
   * consultas. Com lançamento antigo POR FAMÍLIA, a família já está entregue
   * inteira, então o contador mostra Y de Y.
   */
  const activeChildren = useMemo(
    () => (family?.children || []).filter((c) => c.active !== false),
    [family],
  )
  const totalActive = activeChildren.length
  const deliveredIds = useMemo(() => deliveredChildIds(entregasCriancasAno), [entregasCriancasAno])
  // Mapa child_id -> liberação (registro em natal_entregas_criancas, regra
  // v0.0.350/354): exibe na ficha se a criança está LIBERADA e a justificativa
  // ("Elegível justificado"). Somente leitura — sem alterar a lógica.
  // v0.0.374: SEM filtro de vigência — a liberação é um ato cadastral feito no
  // presente e vale pela existência do registro, mesmo gravada fora do
  // intervalo Início→Encerramento do ano letivo ativo.
  const liberadaByChild = useMemo(() => {
    const map = new Map<string, NatalEntregaCrianca>()
    for (const e of entregasCriancas) map.set(e.child_id, e)
    return map
  }, [entregasCriancas])
  const deliveredActive = useMemo(
    () => activeChildren.filter((c) => deliveredIds.has(c.id)).length,
    [activeChildren, deliveredIds],
  )
  // Lançamentos VISÍVEIS (pedido do usuário): somente os do ano letivo ATIVO —
  // entregas de anos anteriores ficam de fora da lista da ficha. O selo/árvore
  // e o contador usam o MESMO filtro (entregaNoAnoAtivo, regra única).
  const entregasVisiveis = useMemo(
    () => entregas.filter((e) => entregaNoAnoAtivo(e.delivered_at, activeRange, year)),
    [entregas, activeRange, year],
  )
  const shownDelivered = entregasVisiveis.length > 0 ? totalActive : deliveredActive

  return (
    <Dialog open={!!family} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        {family && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate">{family.reference_name}</span>
                  {/* Ano letivo ativo ao lado do título — mesmo padrão do modal
                      de Elegibilidade (pedido do usuário). */}
                  <Badge variant="outline" className="shrink-0 gap-1.5 text-sm">
                    <CalendarDays className="h-4 w-4" aria-hidden="true" />
                    {year || '—'}
                  </Badge>
                </span>
                {familyComplete && (
                  <img
                    src={natalTreeImg}
                    alt=""
                    title="Todas as sacolinhas desta família foram entregues"
                    width={40}
                    height={40}
                    className="h-10 w-10 object-contain shrink-0"
                  />
                )}
              </DialogTitle>
              <DialogDescription className="flex items-center gap-1.5">
                <Phone className="h-3 w-3" />
                {formatPhoneBR(family.primary_phone || '') || 'Sem telefone registrado'}
              </DialogDescription>
            </DialogHeader>

            <div
              className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 dark:border-rose-900 dark:bg-rose-950/40"
              data-testid="sacolinha-receiver"
            >
              <p className="text-[11px] font-semibold text-rose-700 uppercase dark:text-rose-300">
                Quem está recebendo a sacolinha
              </p>
              <p className="text-sm font-semibold text-rose-900 truncate dark:text-rose-100">
                {receivingName}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-[11px] font-semibold text-muted-foreground uppercase mb-1">
                  Responsáveis
                </p>
                {(family.guardians || []).length === 0 && (
                  <p className="text-xs text-muted-foreground">Nenhum responsável cadastrado.</p>
                )}
                {(family.guardians || []).map((g) => {
                  // Thumb 100x100 (tamanho configurado no campo photo, migração
                  // 0022) para o avatar 8x8 — evita baixar o arquivo inteiro
                  // (até 5 MB) só para um círculo pequeno; padrão da Chamada.
                  const photoSrc = photoDisplayUrl(g, '100x100')
                  return (
                    <div key={g.id} className="flex items-center gap-2 py-0.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          openPhotoLightbox(g, g.relationship || undefined)
                        }}
                        className={`h-8 w-8 rounded-full overflow-hidden bg-slate-200 shrink-0 transition-transform ${
                          photoSrc
                            ? 'cursor-pointer hover:scale-105 hover:ring-2 hover:ring-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-500'
                            : 'cursor-default'
                        }`}
                        title={photoSrc ? `Clique para ampliar foto de ${g.name}` : undefined}
                        aria-label={
                          photoSrc ? `Ampliar foto de ${g.name}` : `Sem foto de ${g.name}`
                        }
                      >
                        {photoSrc ? (
                          <img
                            src={photoSrc}
                            alt={g.name}
                            className="h-full w-full object-cover"
                            loading="lazy"
                            decoding="async"
                          />
                        ) : (
                          <span className="text-[10px] flex items-center justify-center h-full text-slate-600 font-bold">
                            {g.name.charAt(0)}
                          </span>
                        )}
                      </button>
                      <p className="text-xs font-medium min-w-0">
                        {g.name} {g.relationship ? `(${g.relationship})` : ''}
                      </p>
                    </div>
                  )
                })}
              </div>
              <div>
                {/* Ano letivo ativo ao lado da quantidade de crianças, na linha
                    de baixo do título — mesmo padrão de badge do modal de
                    Elegibilidade (pedido do usuário). */}
                <p className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground uppercase">
                  Crianças — elegibilidade à sacolinha ({(family.children || []).length})
                  <Badge variant="outline" className="gap-1 text-[10px] font-semibold">
                    <CalendarDays className="h-3 w-3" aria-hidden="true" />
                    {year || '—'}
                  </Badge>
                </p>
                {(family.children || []).length === 0 && (
                  <p className="text-xs text-muted-foreground">Nenhuma criança cadastrada.</p>
                )}
                {(family.children || []).map((c) => {
                  // Thumb 100x100 no avatar 8x8 (tamanho configurado na
                  // migração 0022) — a foto cheia só é pedida no lightbox.
                  const photoSrc = photoDisplayUrl(c, '100x100')
                  const age = ageLabelFromBirthDate(c.birth_date)
                  const sala = getClassroomBadge(c.classroom).rawName
                  const pctInfo = pctByChild[c.id]
                  const liberada = liberadaByChild.get(c.id)
                  const ageExempt = isChildAgeExempt(
                    c.birth_date,
                    salaAMinAge,
                    ageRef.dd,
                    ageRef.mm,
                  )
                  const eligible = ageExempt || isChildEligible(pctInfo?.pct, minPct)
                  // Tick verde "já recebeu": mesmo critério do contador e da árvore —
                  // marcada na Lista de Entrega por criança, ou família com lançamento
                  // antigo por família (todas as crianças ativas entregues).
                  const childDelivered =
                    (entregasVisiveis.length > 0 && c.active !== false) || deliveredIds.has(c.id)
                  return (
                    <div
                      key={c.id}
                      className={`flex items-center gap-2 py-0.5 ${eligible ? '' : 'opacity-60'}`}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          openPhotoLightbox(c, [sala, age].filter(Boolean).join(' • ') || undefined)
                        }}
                        className={`h-8 w-8 rounded-full overflow-hidden bg-slate-200 shrink-0 transition-transform ${
                          photoSrc
                            ? 'cursor-pointer hover:scale-105 hover:ring-2 hover:ring-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-500'
                            : 'cursor-default'
                        }`}
                        title={photoSrc ? `Clique para ampliar foto de ${c.name}` : undefined}
                        aria-label={
                          photoSrc ? `Ampliar foto de ${c.name}` : `Sem foto de ${c.name}`
                        }
                      >
                        {photoSrc ? (
                          <img
                            src={photoSrc}
                            alt={c.name}
                            className="h-full w-full object-cover"
                            loading="lazy"
                            decoding="async"
                          />
                        ) : (
                          <span className="text-[10px] flex items-center justify-center h-full text-slate-600 font-bold">
                            {c.name.charAt(0)}
                          </span>
                        )}
                      </button>
                      {childDelivered && (
                        <span
                          role="img"
                          aria-label={`${c.name} já recebeu a sacolinha`}
                          title="Sacolinha já entregue"
                          className="inline-flex shrink-0"
                        >
                          <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                        </span>
                      )}
                      <p className="text-xs font-medium min-w-0">
                        {c.name}
                        {age ? ` — ${age}` : ''}
                      </p>
                      {pctLoading ? (
                        <span className="text-[10px] text-muted-foreground">…</span>
                      ) : ageExempt ? (
                        // Ordem dos selos: isenta por idade > percentual > sem registro
                        <span
                          className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900"
                          title={`Isenta por idade — nova demais para frequentar a Sala A (idade mín. ${salaAMinAge} anos, ref. ${String(ageRef.dd).padStart(2, '0')}/${String(ageRef.mm).padStart(2, '0')})`}
                        >
                          <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                          Isenta por idade
                        </span>
                      ) : pctInfo ? (
                        <span
                          className={`ml-auto inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold border ${
                            eligible
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900'
                              : 'bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                          }`}
                        >
                          <Percent className="h-2.5 w-2.5" aria-hidden="true" />
                          {pctInfo.pct}% de presença
                          {!eligible && ` — abaixo do mínimo (${minPct}%)`}
                        </span>
                      ) : (
                        <span
                          className="ml-auto inline-flex shrink-0 items-center rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700"
                          title="Nenhuma chamada lançada para esta criança no ano letivo ativo — não elegível sem liberação"
                        >
                          Sem registro de presença
                        </span>
                      )}
                      {/* Liberação (v0.0.350/354): registro em
                          natal_entregas_criancas — com ou sem justificativa.
                          Com justificativa = "Elegível justificado". */}
                      {liberada && (
                        <span
                          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-700 border border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-900"
                          title={
                            liberada.justificativa
                              ? `Elegível justificado — liberação: ${liberada.justificativa}`
                              : 'Liberada para receber a sacolinha'
                          }
                        >
                          <CalendarCheck className="h-2.5 w-2.5" aria-hidden="true" />
                          {liberada.justificativa ? 'Liberada (justificada)' : 'Liberada'}
                        </span>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>

            {!canLaunch && (
              <div className="pt-2">
                <p className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900">
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  Somente visualização
                </p>
              </div>
            )}

            <div className="space-y-2 pt-2">
              <p className="text-[11px] font-semibold text-muted-foreground uppercase">
                Lançamentos desta família
              </p>
              {totalActive > 0 && (
                <p
                  className={`text-xs font-medium ${
                    familyComplete
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : 'text-muted-foreground'
                  }`}
                  data-testid="sacolinhas-contador"
                >
                  {shownDelivered} de {totalActive} sacolinha(s) entregue(s)
                </p>
              )}
              {!canLaunch && (
                <p className="mb-2 flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                  <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  Somente visualização — seu papel não tem permissão para lançar sacolinhas.
                </p>
              )}
              {entregasVisiveis.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  Nenhum lançamento no ano letivo ativo ({year || '—'}) — entregas de anos
                  anteriores não são exibidas.
                </p>
              )}
              {entregasVisiveis.map((e) => {
                const url = natalEntregasService.photoUrl(e, '400x400')
                const person = [...(family.guardians || []), ...(family.children || [])].find(
                  (p) => p.name === e.person_name,
                )
                const age = ageLabelFromBirthDate(person?.birth_date)
                const fullUrl = url ? natalEntregasService.photoUrl(e) : ''
                return (
                  <div
                    key={e.id}
                    className="flex items-center gap-3 rounded-md border p-2 bg-white dark:bg-slate-900"
                  >
                    {url ? (
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation()
                          setLightboxImage({
                            src: fullUrl,
                            title: e.person_name,
                            description: formatNatalDateTime(e.delivered_at),
                          })
                        }}
                        className="h-16 w-16 rounded shrink-0 overflow-hidden cursor-pointer transition-transform hover:scale-105 hover:ring-2 hover:ring-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-500"
                        title={`Clique para ampliar foto de ${e.person_name}`}
                        aria-label={`Ampliar foto de ${e.person_name}`}
                      >
                        <img
                          src={url}
                          alt={`Foto de ${e.person_name}`}
                          className="h-full w-full object-cover"
                          loading="lazy"
                          decoding="async"
                        />
                      </button>
                    ) : (
                      <div className="h-16 w-16 rounded bg-slate-100 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-semibold truncate">
                        {e.person_name}
                        {age ? <span className="font-normal"> · {age}</span> : ''}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {formatNatalDateTime(e.delivered_at)}
                        {e.operator_name ? ` — Operador: ${e.operator_name}` : ''}
                      </p>
                      {canDeleteEntrega && (
                        <button
                          type="button"
                          onClick={() => setEntregaToDelete(e)}
                          className="mt-1 text-rose-600 hover:text-rose-700 focus:outline-none focus:ring-2 focus:ring-rose-500 rounded p-0.5"
                          title={`Excluir lançamento de ${e.person_name}`}
                          aria-label={`Excluir lançamento de ${e.person_name}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            <div className="flex justify-end pt-2">
              <Button type="button" variant="outline" onClick={() => onClose()}>
                Fechar
              </Button>
            </div>

            <Dialog
              open={!!entregaToDelete}
              onOpenChange={(o) => {
                if (!o && !deleting) setEntregaToDelete(null)
              }}
            >
              <DialogContent className="max-w-sm">
                <DialogHeader>
                  <DialogTitle>Excluir lançamento?</DialogTitle>
                  <DialogDescription>
                    O lançamento de <strong>{entregaToDelete?.person_name}</strong> será excluído
                    permanentemente desta família.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setEntregaToDelete(null)}
                    disabled={deleting}
                  >
                    Cancelar
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleConfirmDelete}
                    disabled={deleting}
                    className="bg-rose-600 hover:bg-rose-700 text-white"
                  >
                    <Trash2 className="h-4 w-4 mr-1.5" />
                    {deleting ? 'Excluindo...' : 'Sim, Excluir'}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </>
        )}
      </DialogContent>

      {/* Lightbox de foto ampliada — mesmo componente do cadastro de famílias */}
      {lightboxImage && (
        <ImageLightbox
          src={lightboxImage.src}
          title={lightboxImage.title}
          description={lightboxImage.description}
          onClose={() => setLightboxImage(null)}
        />
      )}
    </Dialog>
  )
}
