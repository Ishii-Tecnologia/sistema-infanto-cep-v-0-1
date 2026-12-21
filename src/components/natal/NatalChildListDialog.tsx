import { useEffect, useMemo, useState } from 'react'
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
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { CalendarDays, ListChecks, Users, Baby, Gift, Clock, Loader2, Eye } from 'lucide-react'
import { useToast } from '@/hooks/use-toast'
import { Child, CLASSROOMS, Family } from '@/types'
import { calculateAgeOnCutoffDate, getClassroomBadge } from '@/lib/academic'
import { useNatalPct } from '@/contexts/NatalPctContext'
import { useAcademic } from '@/contexts/AcademicContext'
import { upsertEntregaCrianca, deleteEntregaCrianca } from '@/services/natalEntregasLista'
import { NatalEntregaCrianca } from '@/services/natalEntregasCrianca'

/**
 * Lista de elegibilidade das crianças à sacolinha de Natal, aberta a partir do
 * modal "Festa de Natal — Buscar Família" (NatalFamilyDialog).
 *
 * Regras:
 *  - Ano base = ano letivo ATIVO: idades pelo corte do ano ativo (age_base_date,
 *    default 01/03 — calculateAge de lib/academic.ts) e frequência pelo ano
 *    ativo (cache NatalPctContext, services/natalPctLocal.ts).
 *  - "Isenta por idade": idade inferior à Idade Mín. da Sala A (faixas
 *    configuradas em Configurações) => elegível SEM filtro de frequência.
 *  - Demais crianças: % de presença >= mínimo configurado => "Elegível";
 *    abaixo => "Não elegível".
 *  - Marcação de recebimento em aberto por criança: marcar exige justificativa
 *    (gravada em natal_entregas_criancas.justificativa — migração 0056).
 *    Somente canLaunch altera; sem permissão a lista é somente leitura.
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

interface ChildListRow {
  child: Child
  family: Family
  idade: number | null
  isentaPorIdade: boolean
  pct: number | null
  elegivel: boolean
  motivo: string
}

/**
 * Linha única de criança: idade no corte do ano ativo + situação de elegibilidade.
 * Idade de REFERÊNCIA (corte do ano letivo ativo — calculateAgeOnCutoffDate,
 * o calculateAge com corte 01/03), NÃO a idade de exibição calculateCurrentAge.
 */
function buildChildRow(
  child: Child,
  family: Family,
  ageRef: { dd: number; mm: number },
  year: number,
  salaAMinAge: number,
  minPct: number,
  pctByChild: Record<string, { pct: number } | undefined>,
): ChildListRow {
  let idade: number | null = null
  let isenta = false

  if (child.birth_date) {
    idade = calculateAgeOnCutoffDate(child.birth_date, year || undefined, ageRef.mm - 1, ageRef.dd)
    // Idade inferior à "Idade Mín." da Sala A (faixas configuradas em
    // Configurações) => "Isenta por idade": elegível sem filtro de frequência.
    isenta = salaAMinAge > 0 && idade < salaAMinAge
  }

  const pctEntry = pctByChild[child.id]
  const pct = pctEntry ? pctEntry.pct : null
  // Sem registro de presença: não bloqueia (mesma regra de isChildEligible).
  const elegivel = isenta || (pct !== null && pct >= minPct)
  const motivo = isenta
    ? `Isenta por idade (idade mín. da Sala A: ${salaAMinAge} anos) — sacolinha sem filtro de frequência`
    : pct === null
      ? 'Sem registro de presença no ano letivo ativo'
      : pct >= minPct
        ? `Frequência ${pct}% ≥ mínimo de ${minPct}%`
        : `Frequência ${pct}% < mínimo de ${minPct}%`

  return { child, family, idade, isentaPorIdade: isenta, pct, elegivel, motivo }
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
  const [activeYear, setActiveYear] = useState<number>(year)
  const [entregas, setEntregas] = useState<NatalEntregaCrianca[]>(entregasProp)
  const [savingChildId, setSavingChildId] = useState<string | null>(null)
  const [savingDeleteChildId, setSavingDeleteChildId] = useState<string | null>(null)

  // Recarrega os dados de marcação cada vez que o diálogo abre (padrão do
  // NatalFamilyDialog: recarrega pct/minPct/ageRef sempre que abre).
  useEffect(() => {
    if (!open) return
    let cancelled = false
    import('@/services/natalEntregasLista')
      .then((m) => m.listEntregasCriancas())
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

  // Ano letivo ativo no topo (regra 5); fallback para o ano do cache.
  useEffect(() => {
    if (!open) return
    let cancelled = false
    schoolYearService
      .getActive()
      .then((sy) => {
        if (!cancelled && sy?.ano) setActiveYear(sy.ano)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [open])

  const deliveredByChild = useMemo(() => {
    const map = new Map<string, NatalEntregaCrianca>()
    for (const e of entregas) map.set(e.child_id, e)
    return map
  }, [entregas])

  /**
   * Todas as crianças ativas de todas as famílias, ordenadas por sala (Pré +
   * SALA A..SALA D, CLASSROOMS) e nome. Cada linha leva sua idade de
   * referência, % de presença no ano ativo e situação de elegibilidade.
   */
  const rows = useMemo(() => {
    const result: ChildListRow[] = []
    for (const family of families) {
      for (const child of family.children || []) {
        if (child.active === false) continue
        result.push(
          buildChildRow(child, family, ageRef, activeYear, salaAMinAge, minPct, pctByChild),
        )
      }
    }
    const roomOrder = new Map(CLASSROOMS.map((room, index) => [room.id as string, index]))
    result.sort((a, b) => {
      const ra = roomOrder.get(a.child.classroom as string) ?? 99
      const rb = roomOrder.get(b.child.classroom as string) ?? 99
      if (ra !== rb) return ra - rb
      return a.child.name.localeCompare(b.child.name, 'pt-BR')
    })
    return result
  }, [families, ageRef, activeYear, salaAMinAge, minPct, pctByChild])

  const total = rows.length
  const totalElegiveis = rows.filter((r) => r.elegivel).length
  const totalIsentas = rows.filter((r) => r.isentaPorIdade).length
  const totalRecebidas = deliveredByChild.size

  /** Marca o recebimento: cria/atualiza com justificativa obrigatória. */
  const handleSave = async (row: ChildListRow, justificativa: string) => {
    setSavingChildId(row.child.id)
    try {
      await upsertEntregaCrianca(row.child.id, row.family.id, justificativa)
      const next = await listEntregasCriancas()
      setEntregas(next)
      onEntregasChanged(next)
      toast({
        title: 'Sistema Infanto-CEP',
        description: `Recebimento de ${row.child.name} registrado.`,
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

  /** Desmarca o recebimento da criança (exclui o registro). */
  const handleDelete = async (row: ChildListRow) => {
    setSavingDeleteChildId(row.child.id)
    try {
      await deleteEntregaCrianca(row.child.id)
      const next = await listEntregasCriancas()
      setEntregas(next)
      onEntregasChanged(next)
      toast({
        title: 'Sistema Infanto-CEP',
        description: `Marcação de ${row.child.name} removida.`,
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

        {/* Totais fixos no topo, fora da área de rolagem (regra 1). */}
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="gap-1.5 text-xs">
            <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
            Ano letivo ativo: {activeYear || '—'}
          </Badge>
          <Badge variant="outline" className="gap-1.5 text-xs">
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            {total} {total === 1 ? 'criança' : 'crianças'}
          </Badge>
          <Badge variant="outline" className="gap-1.5 text-xs">
            <Gift className="h-3.5 w-3.5" aria-hidden="true" />
            {totalElegiveis} {totalElegiveis === 1 ? 'elegível' : 'elegíveis'}
          </Badge>
          <Badge variant="outline" className="gap-1.5 text-xs">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            {totalIsentas} {totalIsentas === 1 ? 'isenta por idade' : 'isentas por idade'}
          </Badge>
          <Badge variant="outline" className="gap-1.5 text-xs">
            <Baby className="h-3.5 w-3.5" aria-hidden="true" />
            {totalRecebidas} {totalRecebidas === 1 ? 'recebida' : 'recebidas'}
          </Badge>
        </div>

        <ScrollArea className="flex-1 min-h-0 pr-3">
          <div className="rounded-md border overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[28%]">Criança</TableHead>
                  <TableHead className="w-[10%]">Idade</TableHead>
                  <TableHead className="w-[12%]">Frequência</TableHead>
                  <TableHead className="w-[22%]">Situação</TableHead>
                  <TableHead className="w-[28%]">Recebimento</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <ChildRow
                    key={row.child.id}
                    row={row}
                    entrega={deliveredByChild.get(row.child.id)}
                    canLaunch={canLaunch}
                    saving={savingChildId === row.child.id}
                    deleting={savingDeleteChildId === row.child.id}
                    onSave={handleSave}
                    onDelete={handleDelete}
                  />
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
              </TableBody>
            </Table>
          </div>
        </ScrollArea>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Uma linha da tabela: dados + marcação de recebimento (toggle + justificativa). */
function ChildRow({
  row,
  entrega,
  canLaunch,
  saving,
  deleting,
  onSave,
  onDelete,
}: {
  row: ChildListRow
  entrega: NatalEntregaCrianca | undefined
  canLaunch: boolean
  saving: boolean
  deleting: boolean
  onSave: (row: ChildListRow, justificativa: string) => void
  onDelete: (row: ChildListRow) => void
}) {
  const [justificativa, setJustificativa] = useState(entrega?.justificativa ?? '')
  const [showJustificativa, setShowJustificativa] = useState(Boolean(entrega))
  const [erro, setErro] = useState<string | null>(null)

  // Marcação em aberto: ao mudar a marcação (abrir/cerrar), o campo de
  // justificativa aparece/oculta; ao desmarcar, o texto é limpo.
  useEffect(() => {
    setJustificativa(entrega?.justificativa ?? '')
    setShowJustificativa(Boolean(entrega))
    setErro(null)
  }, [entrega])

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
      setErro('Informe a justificativa para marcar o recebimento.')
      return
    }
    onSave(row, text)
  }

  const pctLabel = row.pct === null ? 'Sem registro' : `${row.pct}%`

  return (
    <TableRow>
      <TableCell className="align-top">
        <div className="font-medium text-sm">{row.child.name}</div>
        <div className="text-xs text-muted-foreground">
          {row.family.reference_name}
          {row.child.classroom ? ` · ${getClassroomBadge(row.child.classroom).rawName}` : ''}
        </div>
      </TableCell>
      <TableCell className="align-top text-sm">
        {row.idade === null ? '—' : `${row.idade} anos`}
      </TableCell>
      <TableCell className="align-top text-sm">{pctLabel}</TableCell>
      <TableCell className="align-top text-xs">
        {row.isentaPorIdade ? (
          <Badge variant="secondary" className="gap-1 text-[11px]">
            Isenta por idade
          </Badge>
        ) : row.elegivel ? (
          <Badge className="gap-1 bg-emerald-600 text-white text-[11px]">Elegível</Badge>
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
            checked={Boolean(entrega)}
            disabled={!canLaunch || saving || deleting}
            onCheckedChange={handleToggle}
            aria-label={`Marcar recebimento da sacolinha de ${row.child.name}`}
          />
          <Label htmlFor={`entrega-${row.child.id}`} className="text-xs font-normal">
            {entrega ? 'Recebeu' : 'Marcar recebimento'}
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
              aria-label={`Justificativa do recebimento de ${row.child.name}`}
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
              {entrega ? 'Atualizar justificativa' : 'Confirmar'}
            </Button>
          </div>
        )}
        {!canLaunch && entrega?.justificativa ? (
          <div className="text-xs text-muted-foreground mt-1">
            Justificativa: {entrega.justificativa}
          </div>
        ) : null}
      </TableCell>
    </TableRow>
  )
}
