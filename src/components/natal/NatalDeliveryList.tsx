import { useEffect, useMemo, useState } from 'react'
import { Baby, Check, Gift, Lock, Search, Users, X, CalendarDays } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Family, ClassroomId, CLASSROOMS } from '@/types'
import { calculateCurrentAge } from '@/lib/academic'
import { normalizeSearchText } from '@/lib/familySearch'
import { photoDisplayUrl } from '@/services/photos'
import { ImageLightbox } from '@/components/ImageLightbox'
import {
  NatalEntregaCrianca,
  isEntregaEfetivada,
  natalEntregasCriancaService,
} from '@/services/natalEntregasCrianca'
import { computeNatalChildSituacao } from '@/services/natalEligibility'
import { entregaNoAnoAtivo, fetchVigenciaAnoAtivo, EntregaVigencia } from '@/services/natalEntregas'
import { useNatalPct } from '@/contexts/NatalPctContext'
import { useAcademic } from '@/contexts/AcademicContext'
import { useToast } from '@/hooks/use-toast'
import { getErrorMessage } from '@/lib/pocketbase/errors'

/**
 * Lista de entrega de sacolinhas POR CRIANÇA (pedido do usuário, v0.0.287):
 * - agrupada por sala (Sala A, B, C, D) e, dentro de cada sala, em ORDEM
 *   ALFABÉTICA pelo nome;
 * - crianças com MENOS DE 5 ANOS (idade atual, calculateCurrentAge) ficam no
 *   grupo "Pré", exibido PRIMEIRO;
 * - marcação individual: cada criança tem seu próprio controle entregue/não;
 * - quando a criança não está presente na entrega, campo de texto para o nome
 *   de quem recebeu a sacolinha no lugar dela (salvo junto com a marcação);
 * - v0.0.356: a lista mostra SOMENTE as crianças LIBERADAS — isto é, com
 *   registro em natal_entregas_criancas feito na coluna "Liberação" do modal
 *   de Elegibilidade (checkbox "Liberar recebimento"). Crianças não liberadas
 *   NÃO aparecem, nem no Pré nem nas salas;
 * - v0.0.368: a regra é "OU": a criança entra na lista quando é ELEGÍVEL pela
 *   situação do ano letivo ativo (isenta por idade => "Elegível", OU atinge o
 *   % de presença mínimo => "Atende à frequência") OU está LIBERADA na
 *   Elegibilidade (coluna "Liberação" marcada — registro em
 *   natal_entregas_criancas). Liberadas com justificativa exibem o selo
 *   "Elegível justificado". Não elegível SEM liberação nunca aparece;
 * - v0.0.374: a LIBERAÇÃO vale pela existência do registro, SEM filtro de
 *   data — é ato cadastral do presente, não entrega datada do ano. Só as
 *   ENTREGAS seguem a vigência do ano letivo ativo (contadores, selos, ticks);
 * - v0.0.362: cada criança exibe a SITUAÇÃO DE ELEGIBILIDADE do ano letivo
 *   ATIVO — MESMA regra do modal de Elegibilidade (computeNatalChildSituacao,
 *   services/natalEligibility.ts): Elegível (isenta por idade) / Atende à
 *   frequência / Não elegível; liberada com justificativa = "Elegível
 *   justificado". TODAS as marcações de entrega seguem a vigência do ano
 *   letivo ativo (entregaNoAnoAtivo — regra única em services/natalEntregas.ts):
 *   entregas de anos anteriores não aparecem nem contam nos contadores.
 *
 * Visualizar é aberto a todos (padrão /festa-natal); MARCAR é restrito ao
 * mesmo padrão de permissão do lançamento por família (canLaunch).
 */

/** Idade mínima para o grupo "Pré": menos de 5 anos = idade atual < 5. */
const PRE_MAX_AGE = 5

interface ChildDeliveryState {
  entrega: NatalEntregaCrianca | null
}

/**
 * Uma criança é considerada LIBERADA quando tem registro em
 * natal_entregas_criancas vindo da coluna "Liberação" do modal de Elegibilidade
 * (natalEntregasLista.upsertEntregaCrianca). A existência do registro basta —
 * o checkbox só grava quando a justificativa é confirmada, então todo registro
 * existente é uma liberação válida.
 */
export function isChildLiberada(
  childId: string,
  entregas: readonly NatalEntregaCrianca[],
): boolean {
  return entregas.some((e) => e.child_id === childId)
}

interface NatalDeliveryListProps {
  families: Family[]
  entregas: NatalEntregaCrianca[]
  canLaunch: boolean
  onClose: () => void
  /** Avisa a página que as marcações mudaram (para o selo "Ok" das famílias). */
  onEntregasChanged: () => void
}

/** Nome de sala amigável a partir do ClassroomId (fallback para o valor cru). */
function classroomLabel(id: ClassroomId | string): string {
  const letter = String(id || '')
    .trim()
    .toUpperCase()
  return letter ? `Sala ${letter}` : String(id)
}

export function NatalDeliveryList({
  families,
  entregas,
  canLaunch,
  onClose,
  onEntregasChanged,
}: NatalDeliveryListProps) {
  const { toast } = useToast()
  // Cache da página /festa-natal: ano letivo ativo, mínimo de presença e data
  // de corte das idades — a MESMA fonte do modal de Elegibilidade.
  const { pctByChild, year, minPct, ageRef } = useNatalPct()
  // Idade Mín. da Sala A — faixas etárias configuradas em Configurações
  // (mesma fonte do modal de Elegibilidade: AcademicContext, derivado sem estado).
  const { classrooms } = useAcademic()
  const salaAMinAge = classrooms.find((c) => c.id === 'A')?.minAge ?? CLASSROOMS[0].minAge
  const [savingChildId, setSavingChildId] = useState<string | null>(null)
  // Criança cuja marcação está aberta para edição do nome de quem recebeu
  const [editingChildId, setEditingChildId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  // Busca local por nome da criança (sobre os dados já carregados)
  const [query, setQuery] = useState('')
  const searchTerm = normalizeSearchText(query.trim())
  // Foto ampliada no lightbox (mesmo componente do cadastro de Famílias e da
  // ficha da família na Festa de Natal).
  const [lightboxImage, setLightboxImage] = useState<{
    src: string
    title: string
    description?: string
  } | null>(null)
  // Intervalo do ano letivo ATIVO (regra única em services/natalEntregas.ts):
  // filtra TODAS as marcações exibidas/contadas no modal — entregas de anos
  // anteriores (fora do intervalo Início→Encerramento) ficam de fora.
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

  /**
   * TODOS os registros de natal_entregas_criancas, SEM filtro de data — mapa
   * child_id -> registro (v0.0.374). É por aqui que a LIBERAÇÃO é lida: ela é
   * um ato cadastral feito no presente (checkbox "Liberar recebimento" do modal
   * de Elegibilidade) e vale pela existência do registro, independentemente da
   * data. Como só há UM registro por criança (índice único em child_id), este
   * mapa também é onde a marcação de entrega é procurada para delete+create.
   */
  const registroByChild = useMemo(() => {
    const map = new Map<string, NatalEntregaCrianca>()
    for (const e of entregas) map.set(e.child_id, e)
    return map
  }, [entregas])

  /** Abre o lightbox com a foto ampliada da criança (arquivo novo ou Base64 legado). */
  const openChildPhotoLightbox = (child: Family['children'][number], family: Family) => {
    // Versão cheia (sem thumb) — o thumb 100x100 fica só no avatar da lista.
    const photoSrc = photoDisplayUrl(child)
    if (!photoSrc) return
    setLightboxImage({
      src: photoSrc,
      title: child.name,
      description: family.reference_name,
    })
  }

  /**
   * Marcações de ENTREGA válidas para o ano letivo ATIVO (v0.0.362, regra única
   * entregaNoAnoAtivo): só elas contam nos contadores. A LIBERAÇÃO (v0.0.374)
   * não passa por aqui — vale pela existência do registro, sem filtro de data
   * (registroByChild), pois é ato cadastral do presente, não entrega datada.
   */
  const entregasAno = useMemo(
    () => entregas.filter((e) => entregaNoAnoAtivo(e.delivered_at, activeRange, year)),
    [entregas, activeRange, year],
  )

  // Mapa child_id -> marcação atual do ANO ATIVO (entregasAno): marcações de
  // anos anteriores não são exibidas nem permitem "desmarcar" aqui.
  const entregaByChild = useMemo(() => {
    const map = new Map<string, NatalEntregaCrianca>()
    for (const e of entregasAno) map.set(e.child_id, e)
    return map
  }, [entregasAno])

  /**
   * Agrupa as crianças que ENTRAM na lista por sala/Pré, em ordem alfabética
   * dentro de cada grupo. Ordem de exibição: "Pré" primeiro, depois Sala A..D.
   * Situação avaliada dentro da vigência do ano letivo ativo; liberação vale
   * pela existência do registro, SEM filtro de data (v0.0.374).
   *
   * v0.0.368 — REGRA "OU" (frase do usuário): a criança entra na lista quando
   * é ELEGÍVEL pela situação do ano ativo (isenta por idade => "Elegível" OU
   * atinge o % mínimo => "Atende à frequência") OU está LIBERADA na
   * Elegibilidade (coluna "Liberação" marcada). Não elegível SEM liberação
   * nunca aparece.
   */
  const groups = useMemo(() => {
    const pre: Array<{ child: Family['children'][number]; family: Family }> = []
    const bySala = new Map<string, Array<{ child: Family['children'][number]; family: Family }>>()
    // Liberações (child_id -> registro): a existência do registro basta como
    // liberação — o checkbox só grava com justificativa confirmada. SEM filtro
    // de vigência: a liberação é um ato cadastral feito no presente, não uma
    // entrega datada do ano (v0.0.374).
    const liberacaoByChild = registroByChild
    for (const family of families) {
      for (const child of family.children || []) {
        const liberacao = liberacaoByChild.get(child.id)
        // REGRA "OU": ELEGÍVEL pela situação (isenta OU atende %) OU liberada
        // (registro em natal_entregas_criancas). Regra única
        // computeNatalChildSituacao — a mesma do modal de Elegibilidade.
        const sit = computeNatalChildSituacao(child, ageRef, year, salaAMinAge, minPct, pctByChild)
        const elegivelPelaSituacao = sit.situacao === 'isenta' || sit.situacao === 'atende'
        if (!elegivelPelaSituacao && !liberacao) continue
        const age = calculateCurrentAge(child.birth_date || '')
        const key = age < PRE_MAX_AGE ? 'pre' : String(child.classroom || 'pre')
        if (key === 'pre') {
          pre.push({ child, family })
        } else {
          const list = bySala.get(key) || []
          list.push({ child, family })
          bySala.set(key, list)
        }
      }
    }

    const sortByName = (
      a: { child: Family['children'][number]; family: Family },
      b: { child: Family['children'][number]; family: Family },
    ) => a.child.name.localeCompare(b.child.name, 'pt-BR', { sensitivity: 'base' })

    pre.sort(sortByName)
    for (const list of bySala.values()) list.sort(sortByName)

    // Salas na ordem configurada (A, B, C, D — Settings/CLASSROOMS), ignorando
    // salas sem nenhuma criança na lista.
    const orderMap = new Map(CLASSROOMS.map((room, idx) => [room.id as string, idx]))
    const salas = [...bySala.keys()].sort(
      (a, b) => (orderMap.get(a) ?? 99) - (orderMap.get(b) ?? 99) || a.localeCompare(b),
    )
    return { pre, salas, bySala }
  }, [families, registroByChild, ageRef, year, salaAMinAge, minPct, pctByChild])

  const totalChildren =
    groups.pre.length + groups.salas.reduce((s, k) => s + groups.bySala.get(k)!.length, 0)
  // Contador "X de Y": SOMENTE entregas EFETIVADAS dentro da vigência do ano
  // letivo ativo — registro de liberação (present=false, sem receiver_name) não
  // é entrega e não conta.
  const totalDelivered = useMemo(() => entregasAno.filter(isEntregaEfetivada).length, [entregasAno])

  const toggleDelivery = async (
    child: Family['children'][number],
    family: Family,
    current: NatalEntregaCrianca | null,
  ) => {
    if (!canLaunch || savingChildId) return
    setSavingChildId(child.id)
    try {
      // Registro REAL da criança (registroByChild, SEM filtro de data): a entrega
      // exibida (current) pode ser null quando só existe a liberação gravada
      // fora da vigência — o delete precisa desse registro para não colidir com
      // o índice único em child_id, e a justificativa da liberação vem dele.
      const registro = registroByChild.get(child.id) ?? current
      if (current && isEntregaEfetivada(current)) {
        // Desmarcar a entrega: o registro é único por criança e guarda TAMBÉM
        // a liberação ("Liberação" do modal de Elegibilidade, migração 0056).
        // Excluir sem recriar apagaria a liberação e a criança sairia da
        // lista; com updateRule null não há como limpar o entregue via update.
        // Preserva a liberação E a justificativa: recria o registro sem entrega
        // (present=false), sem receiver_name e mantendo a data original
        // (delivered_at) — a liberação volta a valer, só a entrega sai.
        // current vem de registroByChild (SEM filtro de data), então o registro
        // de liberação antigo (fora da vigência) é apagado/recriado aqui e não
        // colide com o índice único em child_id.
        await natalEntregasCriancaService.delete(registro.id)
        await natalEntregasCriancaService.create({
          childId: child.id,
          familyId: family.id,
          present: false,
          receiverName: '',
          deliveredAt: new Date(current.delivered_at),
          justificativa: registro.justificativa,
        })
      } else {
        // Marcar entrega (v0.0.362): a criança da lista já tem registro (a
        // liberação, quando existir) — delete + create com present=true,
        // PRESERVANDO a justificativa da liberação (migração 0056). A data da
        // marcação (delivered_at = agora) é o que a regra de vigência
        // (entregaNoAnoAtivo) usa para associar a entrega ao ano letivo ativo.
        // current vem de registroByChild (SEM filtro de data): delete do registro
        // antigo (mesmo fora da vigência) evita colisão no índice único child_id.
        if (registro) await natalEntregasCriancaService.delete(registro.id)
        await natalEntregasCriancaService.create({
          childId: child.id,
          familyId: family.id,
          present: true,
          receiverName: '',
          justificativa: registro?.justificativa,
        })
      }
      setEditingChildId(null)
      setEditingName('')
      onEntregasChanged()
      // A página recarrega a lista completa de entregas (fonte única de verdade)
    } catch (err) {
      toast({
        title: 'Sistema Infanto-CEP',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setSavingChildId(null)
    }
  }

  /** Salva o nome de quem recebeu no lugar da criança ausente. */
  const saveReceiverName = async () => {
    if (!editingChildId || savingChildId) return
    const name = editingName.trim()
    if (!name) {
      toast({
        title: 'Sistema Infanto-CEP',
        description: 'Informe o nome de quem recebeu a sacolinha.',
        variant: 'destructive',
      })
      return
    }
    const pair = findByChildId(editingChildId)
    // Registro REAL (registroByChild, SEM filtro de data): o delete+create não
    // pode deixar o registro antigo para trás (índice único em child_id) e a
    // justificativa da liberação vem dele — mesmo gravada fora da vigência.
    const current = registroByChild.get(editingChildId) ?? null
    if (!pair) return
    setSavingChildId(editingChildId)
    try {
      // Marcações são imutáveis (updateRule null): recria com o nome informado,
      // PRESERVANDO a liberação (justificativa) que veio no registro atual —
      // delete + create perderia a justificativa gravada no modal de
      // Elegibilidade (migração 0056). delivered_at = agora (a entrega é agora;
      // a vigência do ano ativo avalia por essa data). current vem de
      // registroByChild (SEM filtro de data) — sem colisão de índice único.
      if (current) await natalEntregasCriancaService.delete(current.id)
      await natalEntregasCriancaService.create({
        childId: pair.child.id,
        familyId: pair.family.id,
        justificativa: current?.justificativa,
        present: false,
        receiverName: name,
      })
      setEditingChildId(null)
      setEditingName('')
      onEntregasChanged()
    } catch (err) {
      toast({
        title: 'Sistema Infanto-CEP',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setSavingChildId(null)
    }
  }

  const findByChildId = (childId: string) => {
    for (const family of families) {
      for (const child of family.children || []) {
        if (child.id === childId) return { child, family }
      }
    }
    return null
  }

  const renderChildRow = (pair: { child: Family['children'][number]; family: Family }) => {
    const { child, family } = pair
    const entrega = entregaByChild.get(child.id) ?? null
    const saving = savingChildId === child.id
    const age = calculateCurrentAge(child.birth_date || '')
    const photoUrl = photoDisplayUrl(child, '100x100')
    const fullPhotoUrl = photoDisplayUrl(child)
    const isPre = age < PRE_MAX_AGE
    // Situação de elegibilidade do ano letivo ATIVO — MESMA regra do modal de
    // Elegibilidade (computeNatalChildSituacao, services/natalEligibility.ts).
    const sit = computeNatalChildSituacao(child, ageRef, year, salaAMinAge, minPct, pctByChild)
    // Liberação vale pela existência do registro, SEM filtro de data
    // (v0.0.374): registro gravado fora da vigência do ano ativo continua
    // exibindo o selo "Elegível justificado" e mantendo a criança na lista.
    const liberada = registroByChild.get(child.id) ?? null

    return (
      <li
        key={child.id}
        className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 border-b border-border/60 last:border-b-0"
      >
        {fullPhotoUrl ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              openChildPhotoLightbox(child, family)
            }}
            className="shrink-0 rounded-full cursor-pointer transition-transform hover:scale-105 hover:ring-2 hover:ring-rose-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
            title={`Clique para ampliar a foto de ${child.name}`}
            aria-label={`Ampliar foto de ${child.name}`}
          >
            <img
              src={photoUrl || fullPhotoUrl}
              alt={`Foto de ${child.name}`}
              width={40}
              height={40}
              loading="lazy"
              className="h-10 w-10 rounded-full object-cover bg-slate-100 dark:bg-slate-800"
            />
          </button>
        ) : (
          <img
            src={photoUrl || undefined}
            alt={`Foto de ${child.name}`}
            width={40}
            height={40}
            loading="lazy"
            className="h-10 w-10 rounded-full object-cover shrink-0 bg-slate-100 dark:bg-slate-800"
          />
        )}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium truncate">
            {child.name}
            {isPre && (
              <span className="ml-2 text-[11px] font-normal text-muted-foreground">
                {age} {age === 1 ? 'ano' : 'anos'}
              </span>
            )}
          </p>
          <p className="text-[11px] text-muted-foreground truncate">
            {family.reference_name}
            {entrega && !entrega.present && entrega.receiver_name
              ? ` — recebido por ${entrega.receiver_name}`
              : ''}
          </p>
          {/* Situação de elegibilidade do ano ativo (mesma do modal de
              Elegibilidade) — badge + motivo em linha própria. */}
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
            {sit.situacao === 'isenta' ? (
              <Badge className="gap-1 bg-emerald-600 text-white text-[10px]">Elegível</Badge>
            ) : sit.situacao === 'atende' ? (
              <Badge variant="secondary" className="gap-1 text-[10px]">
                Atende à frequência
              </Badge>
            ) : (
              <Badge variant="destructive" className="gap-1 text-[10px]">
                Não elegível
              </Badge>
            )}
            {/* Liberação com justificativa = "Elegível justificado" (mesmo
                rótulo da ficha da família). */}
            {liberada?.justificativa ? (
              <Badge
                variant="outline"
                className="gap-1 text-[10px] border-emerald-300 text-emerald-700 dark:border-emerald-900 dark:text-emerald-300"
              >
                Elegível justificado
              </Badge>
            ) : null}
            <span className="text-[10px] text-muted-foreground">{sit.motivo}</span>
          </div>
        </div>

        {canLaunch ? (
          <div className="flex items-center gap-2 shrink-0">
            {entrega && isEntregaEfetivada(entrega) ? (
              <>
                <Badge
                  variant="outline"
                  className={
                    entrega.present
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900'
                      : 'bg-sky-50 text-sky-700 border-sky-300 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-900'
                  }
                >
                  {entrega.present ? 'Entregue' : `Recebido por ${entrega.receiver_name || '—'}`}
                </Badge>
                {!entrega.present && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={saving}
                    onClick={() => {
                      setEditingChildId(editingChildId === child.id ? null : child.id)
                      setEditingName(entrega.receiver_name || '')
                    }}
                    aria-label={`Editar quem recebeu a sacolinha de ${child.name}`}
                  >
                    Editar
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saving}
                  onClick={() => toggleDelivery(child, family, entrega)}
                  aria-label={`Desmarcar entrega da sacolinha de ${child.name}`}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </Button>
              </>
            ) : (
              <>
                {/* Ainda não entregue: criança só LIBERADA (registro presente=false,
                    sem receiver_name) ou sem nenhum registro — ambos caem aqui.
                    toggleDelivery grava entregas com delivered_at = agora, que é o
                    que associa a entrega ao ano letivo ativo (vigência). */}
                <Button
                  type="button"
                  size="sm"
                  disabled={saving}
                  onClick={() => toggleDelivery(child, family, entrega)}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white"
                  aria-label={`Marcar entrega da sacolinha de ${child.name}`}
                >
                  <Check className="h-4 w-4 mr-1" aria-hidden="true" />
                  Entregar
                </Button>
                {/* Registro sem a criança presente: abre direto o campo de
                    quem recebeu (salva present=false + receiver_name). */}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saving}
                  onClick={() => openReceiverForChild(child.id)}
                  aria-label={`Registrar entrega da sacolinha de ${child.name} com criança ausente`}
                >
                  Criança ausente
                </Button>
              </>
            )}
          </div>
        ) : (
          <div className="shrink-0">
            {entrega && isEntregaEfetivada(entrega) ? (
              <Badge
                variant="outline"
                className={
                  entrega.present
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900'
                    : 'bg-sky-50 text-sky-700 border-sky-300 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-900'
                }
              >
                {entrega.present ? 'Entregue' : `Recebido por ${entrega.receiver_name || '—'}`}
              </Badge>
            ) : (
              <span className="text-[11px] text-muted-foreground">Não entregue</span>
            )}
          </div>
        )}

        {/* Campo "quem recebeu" — abre ao registrar entrega sem a criança presente.
            Também serve para editar o nome depois (mesmo campo). */}
        {editingChildId === child.id && (
          <div className="w-full pt-1 pl-[52px] space-y-1.5">
            <Label htmlFor={`receiver-${child.id}`} className="text-xs">
              Quem recebeu a sacolinha (a criança não está presente)
            </Label>
            <div className="flex gap-2">
              <Input
                id={`receiver-${child.id}`}
                value={editingName}
                onChange={(e) => setEditingName(e.target.value)}
                placeholder="Nome de quem recebeu"
                autoComplete="off"
              />
              <Button
                type="button"
                size="sm"
                disabled={saving}
                onClick={saveReceiverName}
                className="bg-sky-600 hover:bg-sky-700 text-white shrink-0"
              >
                Salvar
              </Button>
              {/* Cancela a edição sem gravar nada e descarta o texto digitado */}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving}
                onClick={() => {
                  setEditingChildId(null)
                  setEditingName('')
                }}
                className="shrink-0"
              >
                Voltar
              </Button>
            </div>
          </div>
        )}
      </li>
    )
  }

  /** Alternativa de registro sem a criança presente: para uma criança SEM
      marcação, o operador pode registrar direto o nome de quem recebeu. */
  const openReceiverForChild = (childId: string) => {
    setEditingChildId(childId)
    setEditingName('')
  }

  const matchesSearch = (pair: { child: Family['children'][number]; family: Family }) =>
    !searchTerm || normalizeSearchText(pair.child.name).includes(searchTerm)

  const visiblePre = groups.pre.filter(matchesSearch)
  const visibleSalas = groups.salas
    .map((sala) => ({ sala, pairs: groups.bySala.get(sala)!.filter(matchesSearch) }))
    .filter((g) => !searchTerm || g.pairs.length > 0)
  const noSearchResults = !!searchTerm && visiblePre.length === 0 && visibleSalas.length === 0

  const renderGroup = (
    title: string,
    pairs: Array<{ child: Family['children'][number]; family: Family }>,
    isPreGroup: boolean,
  ) => (
    <section className="rounded-lg border bg-card">
      <header className="flex items-center justify-between gap-2 px-3 py-2 border-b rounded-t-lg bg-slate-800 text-white dark:bg-slate-950">
        <h3 className="text-sm font-semibold flex items-center gap-1.5">
          {isPreGroup ? (
            <Baby className="h-4 w-4 text-rose-400" aria-hidden="true" />
          ) : (
            <Gift className="h-4 w-4 text-rose-400" aria-hidden="true" />
          )}
          {title}
        </h3>
        <span className="text-xs text-slate-200">
          {pairs.length} {pairs.length === 1 ? 'criança' : 'crianças'}
        </span>
      </header>
      {pairs.length === 0 ? (
        <p className="px-3 py-3 text-xs text-muted-foreground">Nenhuma criança neste grupo.</p>
      ) : (
        <ul className="divide-y divide-border/60">{pairs.map(renderChildRow)}</ul>
      )}
    </section>
  )

  return (
    <>
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              <Gift className="h-5 w-5 text-rose-600" />
              Lista de Entrega de Sacolinhas — por criança
              {/* Ano letivo ativo AO LADO DO TÍTULO — mesmo padrão do modal de
                  Elegibilidade e da ficha da família (pedido do usuário). */}
              <Badge variant="outline" className="gap-1.5 text-sm">
                <CalendarDays className="h-4 w-4" aria-hidden="true" />
                {year || '—'}
              </Badge>
            </DialogTitle>
            <DialogDescription>
              Só aparecem aqui as crianças ELEGÍVEIS pela situação do ano letivo ativo (isenta por
              idade ou frequência ≥ mínimo) ou foram liberadas na Elegibilidade (coluna "Liberação")
              — liberadas com justificativa. {totalDelivered} de {totalChildren} já com a sacolinha
              marcada como entregue (vigência {year || '—'}).{' '}
              {canLaunch
                ? 'Toque em "Entregar" para marcar; em "Editar" para registrar quem recebeu quando a criança não estiver presente.'
                : 'Somente visualização — a marcação é restrita aos papéis autorizados.'}
            </DialogDescription>
          </DialogHeader>

          {/* Contadores do modal — SOMENTE entregas efetivadas dentro da
              vigência do ano letivo ativo (liberação não é entrega). */}
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="gap-1.5 text-xs">
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              {totalChildren} {totalChildren === 1 ? 'criança liberada' : 'crianças liberadas'}
            </Badge>
            <Badge variant="outline" className="gap-1.5 text-xs">
              <Gift className="h-3.5 w-3.5" aria-hidden="true" />
              {totalDelivered}/{totalChildren} sacolinhas entregues
            </Badge>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="natal-busca-crianca" className="text-xs">
              Buscar criança pelo nome
            </Label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="natal-busca-crianca"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar criança por nome..."
                autoComplete="off"
                className="pl-8"
              />
            </div>
          </div>

          {!canLaunch && (
            <div role="alert" className="flex items-start gap-2 text-sm text-muted-foreground">
              <Lock className="h-4 w-4 mt-0.5 text-rose-600 shrink-0" />
              <p>
                Somente visualização — peça a um Administrador para liberar a marcação em
                Configurações.
              </p>
            </div>
          )}

          <div className="space-y-4">
            {(!searchTerm || visiblePre.length > 0) &&
              renderGroup('Pré (menos de 5 anos)', visiblePre, true)}
            {visibleSalas.map(({ sala, pairs }) => renderGroup(classroomLabel(sala), pairs, false))}
            {noSearchResults && (
              <p role="status" className="text-sm text-muted-foreground">
                Nenhuma criança encontrada para "{query.trim()}".
              </p>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Foto ampliada — lightbox sobre o Dialog (pointer-events-auto no root,
        clique no fundo fecha, ESC fecha; comportamento já resolvido no
        componente compartilhado). */}
      {lightboxImage && (
        <ImageLightbox
          src={lightboxImage.src}
          title={lightboxImage.title}
          description={lightboxImage.description}
          onClose={() => setLightboxImage(null)}
        />
      )}
    </>
  )
}
