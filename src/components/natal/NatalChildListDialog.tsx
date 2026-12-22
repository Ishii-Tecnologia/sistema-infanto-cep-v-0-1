import { Fragment, useEffect, useMemo, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Search, CalendarDays, ListChecks, Users, Baby, Gift, Loader2, Eye } from 'lucide-react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useToast } from '@/hooks/use-toast'
import { Child, CLASSROOMS, ClassroomInfo, Family } from '@/types'
import { classifyClassroomByAge, getClassroomBadge } from '@/lib/academic'
import {
  computeNatalChildSituacao,
  NatalSituacaoKind,
  NatalChildSituacao,
} from '@/services/natalEligibility'
import { cn } from '@/lib/utils'
import { useNatalPct } from '@/contexts/NatalPctContext'
import { useAcademic } from '@/contexts/AcademicContext'
import {
  upsertEntregaCrianca,
  deleteEntregaCrianca,
  listEntregasCriancas,
} from '@/services/natalEntregasLista'
import { NatalEntregaCrianca } from '@/services/natalEntregasCrianca'
import { getErrorMessage } from '@/lib/pocketbase/errors'
import { normalizeSearchText } from '@/lib/familySearch'

/**
 * Lista de elegibilidade das crianças à sacolinha de Natal, aberta a partir do
 * modal "Festa de Natal — Buscar Família" (NatalFamilyDialog).
 *
 * Regras:
 *  - Ano base = ano letivo ATIVO (vindo do cache de percentuais da página):
 *    idades pelo corte do ano ativo (age_base_date, default 01/03) e
 *    frequência pelo ano ativo (NatalPctContext, services/natalPctLocal.ts).
 *  - "Elegível" SOMENTE para isentas por idade (idade inferior à Idade Mín.
 *    da Sala A, faixas configuradas em Configurações) — sem filtro extra.
 *  - TODAS as demais crianças são avaliadas pelo filtro do % de presença
 *    configurado: sem registro de presença ou % abaixo do mínimo =>
 *    "Não elegível"; % >= mínimo => "Atende à frequência" (ainda precisa de
 *    liberação com justificativa para receber a sacolinha).
 *  - LIBERAÇÃO (v0.0.350, antes "Recebimento"): marcar com justificativa
 *    (gravada em natal_entregas_criancas.justificativa — migração 0056)
 *    LIBERA a criança: só a liberada aparece na Lista de Entrega da página
 *    (filtro por justificativa em NatalDeliveryList). Situação exibe
 *    "Elegível justificado". Somente canLaunch altera; sem permissão a lista
 *    é somente leitura.
 *  - TODAS as crianças cadastradas aparecem (todas as salas, isentas e não
 *    elegíveis incluídas) — a página carrega o cadastro inteiro via
 *    familyService.getAll('all'), sem paginação nem filtro de sala.
 *  - Recalcula só quando abre; marcações atualizadas em memória (sem refetch).
 */

interface NatalChildListDialogProps {
  families: Family[]
  /** Marcações por criança já carregadas pela página (recarregadas ao abrir). */
  entregas: NatalEntregaCrianca[]
  /** Somente usuários autorizados (festa_natal_roles / admin) alteram marcações. */
  canLaunch: boolean
  open: boolean
  onClose: () => void
  /** Notifica a página (a lista de marcações vive nela) — sem refetch completo. */
  onEntregasChanged: (entregas: NatalEntregaCrianca[]) => void
}

/**
 * Linha única de criança: idade no corte do ano ativo + situação de elegibilidade.
 * A regra ÚNICA mora em services/natalEligibility.ts (computeNatalChildSituacao)
 * — compartilhada com a Lista de Entrega por criança (NatalDeliveryList), que
 * exibe a MESMA situação do ano letivo ativo ao lado de cada criança.
 */
interface ChildListRow extends NatalChildSituacao {
  child: Child
  family: Family
  /** Sala do bloco (classificação do sistema): 'pre' | ClassroomId | 'sem-sala'. */
  roomKey: string
}

/** Chave do bloco das crianças menores que a Idade Mín. da Sala A. */
const PRE_ROOM_KEY = 'pre'
/** Chave do bloco das crianças sem sala classificável (sem data de nascimento). */
const SEM_SALA_ROOM_KEY = 'sem-sala'

/**
 * MESMA classificação de salas do sistema (lib/academic.ts): idade na data de
 * corte do ano ativo (01/03 por padrão) contra as faixas etárias configuradas
 * em Configurações (classifyClassroomByAge). Idade MENOR que a Idade Mín. da
 * Sala A => bloco "Pré-Selecionadas"; sem data de nascimento usa a sala
 * gravada no cadastro (mesmo fallback de getChildClassroomBadge).
 */
function resolveRoomKey(
  idade: number | null,
  storedClassroom: string | undefined,
  classrooms: ClassroomInfo[],
  salaAMinAge: number,
): string {
  if (idade !== null) {
    if (salaAMinAge > 0 && idade < salaAMinAge) return PRE_ROOM_KEY
    return classifyClassroomByAge(idade, classrooms) as string
  }
  return storedClassroom || SEM_SALA_ROOM_KEY
}

/**
 * Agrupa as linhas por sala CLASSIFICADA por faixa etária (não pela sala
 * gravada no cadastro): um bloco "Pré-Selecionadas" primeiro (menores que a
 * Idade Mín. da Sala A), depois Sala A..D (na ordem de CLASSROOMS), cada um
 * em ordem alfabética dentro de si — a ordem vem de `rows`, já ordenada por
 * sala classificada + nome (pt-BR). Sala sem criança some da lista; criança
 * sem data de nascimento e sem sala gravada fica no bloco "Sem sala", no fim.
 */
function groupChildRows(rows: ChildListRow[]) {
  const buckets = new Map<string, ChildListRow[]>()
  for (const row of rows) {
    const key = row.roomKey
    const list = buckets.get(key) || []
    list.push(row)
    buckets.set(key, list)
  }
  const out: Array<{
    key: string
    label: string
    color: string
    count: number
    rows: ChildListRow[]
  }> = []
  const pre = buckets.get(PRE_ROOM_KEY)
  if (pre && pre.length > 0) {
    out.push({
      key: PRE_ROOM_KEY,
      label: 'Pré-Selecionadas',
      color: 'bg-pink-100 text-pink-800 border-pink-300',
      count: pre.length,
      rows: pre,
    })
  }
  for (const room of CLASSROOMS) {
    const list = buckets.get(room.id as string)
    if (!list || list.length === 0) continue
    const badge = getClassroomBadge(room.id)
    out.push({
      key: room.id as string,
      label: room.name,
      color: badge.color,
      count: list.length,
      rows: list,
    })
  }
  const leftover = buckets.get(SEM_SALA_ROOM_KEY)
  if (leftover && leftover.length > 0) {
    out.push({
      key: SEM_SALA_ROOM_KEY,
      label: 'Sem sala',
      color: 'bg-slate-100 text-slate-800 border-slate-300',
      count: leftover.length,
      rows: leftover,
    })
  }
  return out
}
export function NatalChildListDialog({
  families,
  entregas: entregasProp,
  canLaunch,
  open,
  onClose,
  onEntregasChanged,
}: NatalChildListDialogProps) {
  const { toast } = useToast()
  const { pctByChild, year, minPct, ageRef } = useNatalPct()
  // Idade Mín. da Sala A — faixas etárias configuradas em Configurações
  // (mesma fonte do NatalFamilyDialog: AcademicContext, derivado sem estado).
  const { classrooms } = useAcademic()
  const salaAMinAge = classrooms.find((c) => c.id === 'A')?.minAge ?? CLASSROOMS[0].minAge
  const [entregas, setEntregas] = useState<NatalEntregaCrianca[]>(entregasProp)
  const [savingChildId, setSavingChildId] = useState<string | null>(null)
  const [savingDeleteChildId, setSavingDeleteChildId] = useState<string | null>(null)
  // Busca por nome da criança (contendo, sem caixa/acentos — normalizeSearchText).
  const [search, setSearch] = useState('')
  // Filtro por sala ('ALL' = todas; caso contrário o id da sala ou 'SEM_SALA').
  const [salaFilter, setSalaFilter] = useState<string>('ALL')

  // Recarrega os dados de marcação cada vez que o diálogo abre (padrão do
  // NatalFamilyDialog: recarrega pct/minPct/ageRef sempre que abre); a busca e
  // o filtro de sala recomeçam do zero a cada abertura.
  useEffect(() => {
    if (!open) return
    setSearch('')
    setSalaFilter('ALL')
    let cancelled = false
    listEntregasCriancas()
      .then((list) => {
        if (cancelled) return
        setEntregas(list)
        onEntregasChanged(list)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const liberadaByChild = useMemo(() => {
    const map = new Map<string, NatalEntregaCrianca>()
    for (const e of entregas) map.set(e.child_id, e)
    return map
  }, [entregas])

  /**
   * TODAS as crianças ativas de todas as famílias, ordenadas pela sala
   * CLASSIFICADA por faixa etária (Pré-Selecionadas + Sala A..D, CLASSROOMS)
   * e nome. Cada linha leva sua idade de referência, % de presença no ano
   * ativo, situação de elegibilidade e a sala do bloco (roomKey).
   */
  const rows = useMemo(() => {
    const result: ChildListRow[] = []
    for (const family of families) {
      for (const child of family.children || []) {
        if (child.active === false) continue
        // Situação de elegibilidade do ano letivo ATIVO — regra ÚNICA em
        // services/natalEligibility.ts (compartilhada com a Lista de Entrega).
        const situacao = computeNatalChildSituacao(
          child,
          ageRef,
          year,
          salaAMinAge,
          minPct,
          pctByChild,
        )
        const roomKey = resolveRoomKey(
          situacao.idade,
          child.classroom as string | undefined,
          classrooms,
          salaAMinAge,
        )
        result.push({ child, family, roomKey, ...situacao })
      }
    }
    const roomOrder = new Map<string, number>([
      [PRE_ROOM_KEY, 0],
      ...CLASSROOMS.map((room, index) => [room.id as string, index + 1] as const),
      [SEM_SALA_ROOM_KEY, 99],
    ])
    result.sort((a, b) => {
      const ra = roomOrder.get(a.roomKey) ?? 99
      const rb = roomOrder.get(b.roomKey) ?? 99
      if (ra !== rb) return ra - rb
      return a.child.name.localeCompare(b.child.name, 'pt-BR')
    })
    return result
  }, [families, ageRef, year, salaAMinAge, minPct, pctByChild, classrooms])

  /**
   * Lista FILTRADA pela busca por nome da criança (contendo, sem diferenciar
   * caixa nem acentos — mesma normalização da busca de famílias) COMBINADA com
   * o filtro por sala (v0.0.373; 'PRE' = bloco Pré-Selecionadas). Vazios =>
   * todas as crianças. Os badges de resumo continuam com os TOTAIS gerais.
   */
  const filteredRows = useMemo(() => {
    const q = normalizeSearchText(search).trim()
    return rows.filter((row) => {
      if (salaFilter !== 'ALL') {
        const room =
          row.roomKey === PRE_ROOM_KEY
            ? 'PRE'
            : row.roomKey === SEM_SALA_ROOM_KEY
              ? 'SEM_SALA'
              : row.roomKey
        if (room !== salaFilter) return false
      }
      if (q && !normalizeSearchText(row.child.name).includes(q)) return false
      return true
    })
  }, [rows, search, salaFilter])

  const groups = useMemo(() => groupChildRows(rows), [rows])
  const filteredGroups = useMemo(() => groupChildRows(filteredRows), [filteredRows])
  const searching = normalizeSearchText(search).trim().length > 0

  const total = rows.length
  // "Elegível" = apenas as isentas por idade (idade < idade mín. da Sala A).
  const totalElegiveis = rows.filter((r) => r.situacao === 'isenta').length
  const totalLiberadas = liberadaByChild.size

  /** Marca a liberação: cria/atualiza com justificativa obrigatória. */
  const handleSave = async (row: ChildListRow, justificativa: string) => {
    setSavingChildId(row.child.id)
    try {
      await upsertEntregaCrianca(row.child.id, row.family.id, justificativa)
      const next = await listEntregasCriancas()
      setEntregas(next)
      onEntregasChanged(next)
      toast({
        title: 'Sistema Infanto-CEP',
        description: `Liberação de ${row.child.name} registrada.`,
      })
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

  /** Desmarca a liberação da criança (exclui o registro). */
  const handleDelete = async (row: ChildListRow) => {
    setSavingDeleteChildId(row.child.id)
    try {
      await deleteEntregaCrianca(row.child.id)
      const next = await listEntregasCriancas()
      setEntregas(next)
      onEntregasChanged(next)
      toast({
        title: 'Sistema Infanto-CEP',
        description: `Liberação de ${row.child.name} removida.`,
      })
    } catch (err) {
      toast({
        title: 'Sistema Infanto-CEP',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setSavingDeleteChildId(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-4xl max-h-[85dvh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <ListChecks className="h-5 w-5 text-rose-600" aria-hidden="true" />
            Crianças cadastradas — elegibilidade à sacolinha
            {/* Ano letivo ativo AO LADO DO TÍTULO (pedido do usuário, v0.0.358). */}
            <Badge variant="outline" className="gap-1.5 text-sm">
              <CalendarDays className="h-4 w-4" aria-hidden="true" />
              {year || '—'}
            </Badge>
            {!canLaunch && (
              <Badge variant="outline" className="gap-1 text-[11px]">
                <Eye className="h-3 w-3" aria-hidden="true" />
                Somente visualização
              </Badge>
            )}
          </DialogTitle>
          <DialogDescription>
            Ano base = ano letivo ativo: idades pelo corte de {String(ageRef.dd).padStart(2, '0')}/
            {String(ageRef.mm).padStart(2, '0')} do ano, frequência no ano ativo.
          </DialogDescription>
        </DialogHeader>

        {/* Totais fixos no topo, fora da área de rolagem (o ano letivo ativo
            ficou ao lado do título, pedido do usuário). */}
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="gap-1.5 text-xs">
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            {total} {total === 1 ? 'criança' : 'crianças'}
          </Badge>
          <Badge variant="outline" className="gap-1.5 text-xs">
            <Gift className="h-3.5 w-3.5" aria-hidden="true" />
            {totalElegiveis} {totalElegiveis === 1 ? 'elegível' : 'elegíveis'} (isentas por idade)
          </Badge>
          <Badge variant="outline" className="gap-1.5 text-xs">
            <Baby className="h-3.5 w-3.5" aria-hidden="true" />
            {totalLiberadas} {totalLiberadas === 1 ? 'liberada' : 'liberadas'}
          </Badge>
        </div>

        {/* Busca por nome + filtro por sala (v0.0.373, combinados); os badges
            de resumo acima continuam com os totais gerais. */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_180px]">
          <div className="space-y-1.5">
            <Label htmlFor="natal-child-search" className="text-xs font-medium">
              Buscar criança
            </Label>
            <div className="relative">
              <Search
                className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="natal-child-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Digite o nome da criança…"
                autoComplete="off"
                className="pl-8"
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="natal-child-sala" className="text-xs font-medium">
              Sala
            </Label>
            <Select value={salaFilter} onValueChange={setSalaFilter}>
              <SelectTrigger id="natal-child-sala" aria-label="Filtrar por sala">
                <SelectValue placeholder="Todas" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">Todas</SelectItem>
                <SelectItem value="PRE">Pré-Selecionadas</SelectItem>
                {CLASSROOMS.map((room) => (
                  <SelectItem key={room.id} value={room.id}>
                    {room.name}
                  </SelectItem>
                ))}
                <SelectItem value="SEM_SALA">Sem sala</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Corpo com rolagem PRÓPRIA (pedido do usuário: a lista deve correr —
            147 crianças navegáveis dentro do modal). Área de altura limitada
            com overflow-y-auto (ScrollArea do Radix não rola quando a tabela
            interna força a altura); cabeçalho do modal e badges ficam fixos
            fora da área. min-h-0 é o que permite o flex-1 encolher. */}
        <div className="flex-1 min-h-0 overflow-y-auto pr-1 motion-safe:scroll-smooth">
          <div className="rounded-md border overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[28%]">Criança</TableHead>
                  <TableHead className="w-[10%]">Idade</TableHead>
                  <TableHead className="w-[12%]">Frequência</TableHead>
                  <TableHead className="w-[22%]">Situação</TableHead>
                  <TableHead className="w-[28%]">Liberação</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredGroups.map((group) => (
                  <Fragment key={group.key}>
                    {/* Tarja azul-escura do bloco da sala: NOME + QUANTIDADE
                        (v0.0.373, pedido do usuário). */}
                    <TableRow className="bg-slate-800 hover:bg-slate-800">
                      <TableCell colSpan={5} className="py-2">
                        <div className="flex items-center gap-2 text-white">
                          <span className="text-xs font-bold tracking-wide uppercase">
                            {group.label}
                          </span>
                          <span className="text-xs font-medium text-slate-200">
                            — {group.count} {group.count === 1 ? 'criança' : 'crianças'}
                          </span>
                        </div>
                      </TableCell>
                    </TableRow>
                    {group.rows.map((row) => (
                      <ChildRow
                        key={row.child.id}
                        row={row}
                        liberacao={liberadaByChild.get(row.child.id)}
                        canLaunch={canLaunch}
                        saving={savingChildId === row.child.id}
                        deleting={savingDeleteChildId === row.child.id}
                        onSave={handleSave}
                        onDelete={handleDelete}
                      />
                    ))}
                  </Fragment>
                ))}
                {rows.length === 0 && (
                  <TableRow>
                    <TableCell
                      colSpan={5}
                      className="text-center text-sm text-muted-foreground py-8"
                    >
                      Nenhuma criança cadastrada.
                    </TableCell>
                  </TableRow>
                )}
                {rows.length > 0 && filteredRows.length === 0 && (
                  <TableRow>
                    <TableCell
                      colSpan={5}
                      className="text-center text-sm text-muted-foreground py-8"
                    >
                      Nenhuma criança encontrada para os filtros aplicados
                      {search.trim() ? ` ("${search.trim()}")` : ''}.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Uma linha da tabela: dados + marcação de liberação (toggle + justificativa). */
function ChildRow({
  row,
  liberacao,
  canLaunch,
  saving,
  deleting,
  onSave,
  onDelete,
}: {
  row: ChildListRow
  liberacao: NatalEntregaCrianca | undefined
  canLaunch: boolean
  saving: boolean
  deleting: boolean
  onSave: (row: ChildListRow, justificativa: string) => void
  onDelete: (row: ChildListRow) => void
}) {
  const [justificativa, setJustificativa] = useState(liberacao?.justificativa ?? '')
  const [showJustificativa, setShowJustificativa] = useState(Boolean(liberacao))
  const [erro, setErro] = useState<string | null>(null)

  // Marcação em aberto: ao mudar a marcação (abrir/cerrar), o campo de
  // justificativa aparece/oculta; ao desmarcar, o texto é limpo.
  useEffect(() => {
    setJustificativa(liberacao?.justificativa ?? '')
    setShowJustificativa(Boolean(liberacao))
    setErro(null)
  }, [liberacao])

  const handleToggle = (checked: boolean | 'indeterminate') => {
    if (!canLaunch) return
    if (checked) {
      setShowJustificativa(true)
      setErro(null)
    } else {
      onDelete(row)
    }
  }

  const handleSaveClick = () => {
    const text = justificativa.trim()
    if (!text) {
      setErro('Informe a justificativa para liberar o recebimento.')
      return
    }
    onSave(row, text)
  }

  const pctLabel =
    row.situacao === 'isenta' ? 'Isenta' : row.pct === null ? 'Sem registro' : `${row.pct}%`

  return (
    <TableRow>
      <TableCell className="align-top">
        <div className="font-medium text-sm">{row.child.name}</div>
        <div className="text-xs text-muted-foreground">{row.family.reference_name}</div>
      </TableCell>
      <TableCell className="align-top text-sm">
        {row.idade === null ? '—' : `${row.idade} anos`}
      </TableCell>
      <TableCell className="align-top text-sm">{pctLabel}</TableCell>
      <TableCell className="align-top text-xs">
        {row.situacao === 'isenta' ? (
          <Badge className="gap-1 bg-emerald-600 text-white text-[11px]">Elegível</Badge>
        ) : row.situacao === 'atende' ? (
          <Badge variant="secondary" className="gap-1 text-[11px]">
            Atende à frequência
          </Badge>
        ) : (
          <Badge variant="destructive" className="gap-1 text-[11px]">
            Não elegível
          </Badge>
        )}
        <div className="text-muted-foreground mt-1">{row.motivo}</div>
      </TableCell>
      <TableCell className="align-top">
        <div className="flex items-center gap-2">
          <Checkbox
            id={`entrega-${row.child.id}`}
            checked={Boolean(liberacao)}
            disabled={!canLaunch || saving || deleting}
            onCheckedChange={handleToggle}
            aria-label={`Liberar recebimento da sacolinha de ${row.child.name}`}
          />
          <Label htmlFor={`entrega-${row.child.id}`} className="text-xs font-normal">
            {liberacao ? 'Liberada' : 'Liberar recebimento'}
          </Label>
        </div>
        {showJustificativa && canLaunch && (
          <div className="mt-1.5 space-y-1">
            <Input
              value={justificativa}
              onChange={(e) => {
                setJustificativa(e.target.value)
                if (erro) setErro(null)
              }}
              placeholder="Justificativa (obrigatória)"
              aria-label={`Justificativa da liberação de ${row.child.name}`}
              maxLength={500}
            />
            {erro && <p className="text-xs text-destructive">{erro}</p>}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7"
              disabled={saving}
              onClick={handleSaveClick}
            >
              {saving ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : null}
              {liberacao ? 'Atualizar justificativa' : 'Confirmar'}
            </Button>
          </div>
        )}
        {!canLaunch && liberacao?.justificativa ? (
          <div className="text-xs text-muted-foreground mt-1">
            Justificativa: {liberacao.justificativa}
          </div>
        ) : null}
      </TableCell>
    </TableRow>
  )
}
