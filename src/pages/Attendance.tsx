import React, { useEffect, useMemo, useRef, useState } from 'react'
import { attendanceService } from '@/services/lessons'
import { loadCalendarSaturdays } from '@/services/calendarSaturdays'
import { childService, familyService } from '@/services/families'
import { photoDisplayUrl } from '@/services/photos'
import {
  getClassroomRoster,
  RosterParticipant,
  rosterParticipantName,
} from '@/services/classroomRoster'
import { Family, Lesson, Child, ClassroomId, AttendanceStatus, Attendance } from '@/types'
import {
  calculateCurrentAge,
  formatClassroomAgeRange,
  formatDate,
  getClassroomBadge,
} from '@/lib/academic'
import { useAcademic } from '@/contexts/AcademicContext'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  ClipboardCheck,
  CheckCircle2,
  XCircle,
  HelpCircle,
  Calendar,
  Sparkles,
  Save,
  MessageSquare,
  AlertCircle,
  Smartphone,
  Eraser,
} from 'lucide-react'
import { useToast } from '@/hooks/use-toast'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { getClassroomScope, ClassroomScope } from '@/services/classroomScope'
import { useAuth } from '@/contexts/AuthContext'
import { filterChildrenForClassroomRoster } from '@/lib/childRoomPlacement'
import {
  extractFieldErrors,
  getFriendlyDeleteErrorMessage,
  isAuthExpiredError,
} from '@/lib/pocketbase/errors'
import ImageLightbox from '@/components/ImageLightbox'

/**
 * Sábado a lançar: o PRIMEIRO sábado NÃO cancelado do calendário APÓS a última
 * data já lançada (que tem chamada registrada). Se a última lançada for a
 * última do calendário, devolve a própria última lançada (fica selecionada).
 * Se nada foi lançado, aponta para o primeiro sábado do calendário.
 * Aulas canceladas são puladas na busca do próximo (não há chamada a lançar).
 */
export function pickNextToLaunchId(lessons: Lesson[], launchedIds: Set<string>): string | null {
  const sorted = [...lessons]
    .filter((l) => l.status !== 'canceled')
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
  if (sorted.length === 0) return null

  const lessonTime = (l: Lesson) => new Date(`${l.date.slice(0, 10)}T12:00:00`).getTime()
  const launched = sorted.filter((l) => launchedIds.has(l.id))
  if (launched.length === 0) return sorted[0].id

  const lastLaunched = launched[launched.length - 1]
  const next = sorted.find((l) => lessonTime(l) > lessonTime(lastLaunched))
  return next ? next.id : lastLaunched.id
}

export default function AttendancePage() {
  const { toast } = useToast()
  const { user } = useAuth()
  const { classrooms, schoolYear, loading: academicLoading } = useAcademic()
  // Escopo de sala do operador: professor fica fixo na sua sala (null = sem sala, vê nada).
  const classroomScope: ClassroomScope = getClassroomScope(user)
  const [lessons, setLessons] = useState<Lesson[]>([])
  const [selectedLessonId, setSelectedLessonId] = useState<string>('')
  // Aula escolhida por ID na listagem (não por índice): a listagem pode ter
  // mais de um registro com o mesmo "#n" (ex.: sessão 2 em 2026 e 2027), e o
  // usuário precisa ver a data junto do número para escolher a certa.
  const [selectedClassroom, setSelectedClassroom] = useState<ClassroomId>(
    classroomScope && classroomScope !== 'all' ? classroomScope : 'A',
  )
  const [children, setChildren] = useState<Child[]>([])
  // Sala D: responsáveis participantes entram na chamada (roster unificado).
  const [salaDGuardians, setSalaDGuardians] = useState<RosterParticipant[]>([])
  const [attendances, setAttendances] = useState<
    Record<string, { status: AttendanceStatus; justification: string; notes: string }>
  >({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  // Lançamento já realizado para a aula selecionada (algum registro gravado)?
  const [hasSavedAttendance, setHasSavedAttendance] = useState(false)
  // IDs das aulas que já têm presenças gravadas na sala selecionada (badge
  // "✓ Lançada" no seletor e base da pré-seleção da próxima aula).
  const [launchedLessonIds, setLaunchedLessonIds] = useState<Set<string>>(new Set())
  // Aulas cuja confirmação de relançamento o usuário já respondeu na sessão.
  const confirmAskedRef = useRef<Set<string>>(new Set())
  // Limpeza da chamada: apagar TODOS os registros de presença da aula+sala.
  const [clearing, setClearing] = useState(false)
  const [clearDialogOpen, setClearDialogOpen] = useState(false)
  // Espelhos do estado lidos dentro de efeitos sem depender deles (evita
  // recarregar a chamada quando crianças/roster/aulas terminam de chegar).
  const childrenRef = useRef<Child[]>([])
  const salaDGuardiansRef = useRef<RosterParticipant[]>([])
  const lessonsRef = useRef<Lesson[]>([])
  useEffect(() => {
    childrenRef.current = children
  }, [children])
  useEffect(() => {
    salaDGuardiansRef.current = salaDGuardians
  }, [salaDGuardians])
  useEffect(() => {
    lessonsRef.current = lessons
  }, [lessons])
  // Data da aula atual (usada na mensagem de confirmação).
  const [currentLessonDate, setCurrentLessonDate] = useState<string>('')
  // Diálogo de confirmação de relançamento (chamada já gravada nesta data).
  const [reLaunchDialogOpen, setReLaunchDialogOpen] = useState(false)
  const resolveRelaunchRef = useRef<((ok: boolean) => void) | null>(null)
  // Lightbox de foto ampliada (criança ou responsável da chamada).
  const [lightbox, setLightbox] = useState<{ src: string; title: string } | null>(null)

  /**
   * Carga inicial (e troca de sala) em PARALELO: aulas+planos, os IDs das
   * aulas já lançadas na sala e a lista de famílias (necessária só para o
   * roster da Sala D) saem juntos — antes, cada consulta esperava a anterior,
   * e o primeiro render ficava preso na cascata.
   *
   * Pré-seleção: o primeiro sábado NÃO cancelado do calendário APÓS a última
   * data já lançada (ou o primeiro do calendário, quando nada foi lançado).
   */
  useEffect(() => {
    if (academicLoading) return
    let cancelled = false
    setLoading(true)

    const applyPreselection = (orderedLessons: Lesson[], launchedIds: Set<string>) => {
      if (cancelled) return
      if (orderedLessons.length === 0) return
      const nextId = pickNextToLaunchId(orderedLessons, launchedIds)
      if (nextId) {
        setSelectedLessonId(nextId)
        return
      }
      // pickNextToLaunchId só devolve null quando não há sábado não cancelado
      // no calendário da sala: cai para a primeira aula da listagem.
      setSelectedLessonId(orderedLessons[0].id)
    }

    const familiesPromise =
      selectedClassroom === 'D' ? familyService.getAll('all') : Promise.resolve([] as Family[])

    Promise.all([
      // Mesma fonte do Calendário (/calendario): sábados do ano letivo (com a
      // defesa de intervalo Início → Encerramento / janelas de feriado) e as
      // aulas correspondentes aos sábados LETIVOS — mesmos sábados, mesma
      // situação (letivo/cancelado/recesso).
      loadCalendarSaturdays(schoolYear.year),
      attendanceService.getLaunchedLessonIds(selectedClassroom),
      familiesPromise,
      // Lista da chamada: crianças da sala, sem expand (a ficha usa só os
      // campos escalares) — o expand de família pesava sem necessidade.
      childService.getAll(selectedClassroom, classroomScope),
    ])
      .then(([{ lessons: data }, launchedIds, allFamilies, classChildren]) => {
        if (cancelled) return
        setLessons(data)
        // Chamada lista somente crianças dentro da faixa etária da sala — idade
        // na DATA BASE do ano letivo ativo (ex.: 01/03/2027, ou a data
        // customizada de ano_letivo.age_base_date), mesma regra da classificação.
        const rosterChildren = filterChildrenForClassroomRoster(
          classChildren,
          selectedClassroom,
          classrooms,
          schoolYear.year,
          schoolYear.ageBaseDate,
        )
        setChildren(rosterChildren)
        childrenRef.current = rosterChildren
        const launched = new Set(launchedIds)
        setLaunchedLessonIds(launched)
        // Roster da Sala D depende só das famílias — pode renderizar junto.
        const roster =
          selectedClassroom === 'D'
            ? getClassroomRoster('D', allFamilies).filter((p) => p.kind === 'guardian')
            : []
        salaDGuardiansRef.current = roster
        setSalaDGuardians(roster)
        // A regra roda SEMPRE que a sala muda (e na carga inicial): aula
        // posterior à última lançada da sala recém-carregada. A escolha manual
        // do operador segue valendo até a PRÓXIMA troca de sala — nada aqui
        // re-dispara depois (aulas não recarregam sem mudar de sala/ano).
        applyPreselection(data, launched)
      })
      .catch((err) => {
        console.error('Erro ao carregar a chamada:', err)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
  }, [schoolYear.year, academicLoading, selectedClassroom, classroomScope, classrooms])

  /**
   * Presenças da aula selecionada: dispara quando o efeito de carga definiu a
   * aula (pré-seleção por sala) ou quando o operador escolhe manualmente —
   * sem expand (usa só campos escalares).
   */
  useEffect(() => {
    if (!selectedLessonId) return
    let cancelled = false
    setLoading(true)
    attendanceService
      .getByLessonAndClassroom(selectedLessonId, selectedClassroom)
      .then((existingAttendances) => {
        if (cancelled) return
        // Mapeia registros existentes (crianças E responsáveis da Sala D)
        const attMap: Record<
          string,
          { status: AttendanceStatus; justification: string; notes: string }
        > = {}
        for (const att of existingAttendances) {
          if (att.person_kind === 'guardian' && att.guardian_id) {
            attMap[`guardian:${att.guardian_id}`] = {
              status: att.status,
              justification: att.justification || '',
              notes: att.notes || '',
            }
          } else if (att.child_id) {
            attMap[att.child_id] = {
              status: att.status,
              justification: att.justification || '',
              notes: att.notes || '',
            }
          }
        }
        // Para crianças sem chamada ainda, padrão inicial é "presente" ao tocar.
        // A Sala D pode ainda estar esperando o roster (famílias): usa o valor
        // atual via ref, sem re-disparar este efeito.
        for (const c of childrenRef.current) {
          if (!attMap[c.id]) {
            attMap[c.id] = { status: 'present', justification: '', notes: '' }
          }
        }
        for (const g of salaDGuardiansRef.current) {
          if (!attMap[g.key]) {
            attMap[g.key] = { status: 'present', justification: '', notes: '' }
          }
        }
        setAttendances(attMap)
        setCurrentLessonDate(lessonsRef.current.find((l) => l.id === selectedLessonId)?.date || '')
        setHasSavedAttendance(existingAttendances.length > 0)
      })
      .catch((err) => console.error('Erro ao carregar chamada:', err))
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // children/salaDGuardians/lessons entram via refs, lendo o estado atual na
    // hora — o efeito não precisa re-disparar por causa deles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLessonId, selectedClassroom])

  /**
   * Pergunta ao operador se deseja atualizar uma chamada já lançada. Resolve
   * via AlertDialog (não window.confirm): true = atualizar, false = cancelar.
   */
  const askRelaunchConfirmation = () =>
    new Promise<boolean>((resolve) => {
      resolveRelaunchRef.current = resolve
      setReLaunchDialogOpen(true)
    })

  const settleRelaunchConfirmation = (ok: boolean) => {
    setReLaunchDialogOpen(false)
    resolveRelaunchRef.current?.(ok)
    resolveRelaunchRef.current = null
  }

  const handleStatusChange = (childId: string, status: AttendanceStatus) => {
    setAttendances((prev) => ({
      ...prev,
      [childId]: {
        ...prev[childId],
        status,
      },
    }))
  }

  const handleNotesChange = (childId: string, notes: string) => {
    setAttendances((prev) => ({
      ...prev,
      [childId]: {
        ...prev[childId],
        notes,
      },
    }))
  }

  const handleJustificationChange = (childId: string, justification: string) => {
    setAttendances((prev) => ({
      ...prev,
      [childId]: {
        ...prev[childId],
        justification,
      },
    }))
  }

  const handleSaveAttendance = async () => {
    if (!selectedLessonId) return

    // Lançamento já realizado nesta data: confirma com o operador antes de
    // gravar por cima (uma única vez por aula nesta sessão). Se cancelar,
    // nada é gravado e as marcações permanecem como estão.
    const confirmKey = `${selectedLessonId}|${selectedClassroom}`
    if (hasSavedAttendance && !confirmAskedRef.current.has(confirmKey)) {
      confirmAskedRef.current.add(confirmKey)
      const confirmed = await askRelaunchConfirmation()
      if (!confirmed) {
        return // nada é gravado
      }
    }

    try {
      setSaving(true)
      const payload = [
        ...children.map((c) => {
          const att = attendances[c.id] || { status: 'present', justification: '', notes: '' }
          return {
            lessonId: selectedLessonId,
            childId: c.id,
            classroom: selectedClassroom,
            status: att.status,
            justification: att.justification,
            notes: att.notes,
          }
        }),
        // Sala D: responsáveis participantes vão para o servidor com
        // person_kind='guardian' (child_id nulo) — não afetam salas A/B/C.
        ...salaDGuardians.map((g) => {
          const att = attendances[g.key] || {
            status: 'present' as AttendanceStatus,
            justification: '',
            notes: '',
          }
          return {
            lessonId: selectedLessonId,
            childId: '',
            classroom: selectedClassroom,
            status: att.status,
            justification: att.justification,
            notes: att.notes,
            personKind: 'guardian' as const,
            guardianId: g.id,
          }
        }),
      ]

      await attendanceService.bulkSaveAttendances(payload)
      // A aula recém-gravada entra no conjunto de "já lançadas" (badge ✓ no
      // seletor) sem esperar nova leitura do banco.
      setLaunchedLessonIds((prev) => {
        if (prev.has(selectedLessonId)) return prev
        const next = new Set(prev)
        next.add(selectedLessonId)
        return next
      })
      setHasSavedAttendance(true)
      toast({
        title: 'Chamada salva no servidor!',
        description: `Presenças da Sala ${selectedClassroom} gravadas com sucesso.`,
      })
    } catch (err: any) {
      const isAuth = isAuthExpiredError(err)
      const fieldErrors = extractFieldErrors(err)
      const detail = isAuth
        ? 'Sua sessão expirou. Faça login novamente e repita a gravação.'
        : Object.values(fieldErrors).join(' ') || err?.message || 'Ocorreu uma falha na gravação.'
      toast({
        title: 'Erro ao salvar chamada',
        description: detail,
        variant: 'destructive',
      })
    } finally {
      setSaving(false)
    }
  }

  const currentLesson = lessons.find((l) => l.id === selectedLessonId)
  const currentPlan = currentLesson?.plans?.find((p) => p.classroom === selectedClassroom)
  const classroomBadge = getClassroomBadge(selectedClassroom, classrooms)
  // Sugerido na lista do seletor: primeiro sábado sem chamada (badge
  // "Próximo a lançar" + linha de sugestão abaixo do seletor).
  const nextToLaunchId = useMemo(
    () => pickNextToLaunchId(lessons, launchedLessonIds),
    [lessons, launchedLessonIds],
  )
  const nextToLaunch = lessons.find((l) => l.id === nextToLaunchId)
  // Total exibido no botão de salvar = itens do payload da chamada
  // (crianças + responsáveis participantes na Sala D), na sala/aula atual.
  const attendanceRosterCount = children.length + salaDGuardians.length
  const selectedClassroomName =
    classrooms.find((c) => c.id === selectedClassroom)?.name || `Sala ${selectedClassroom}`

  // Limpar chamada: administrador sempre; professor somente quando a aula em
  // tela é a SUA sala (classroomScope). Dirigente, Auxiliar, Bibliotecário e
  // professor de outra sala não veem o botão — a permissão também é validada
  // no servidor (POST /ceps/attendance-clear).
  const canClearAttendance =
    user?.role === 'admin' ||
    (user?.role === 'professor' && !!classroomScope && selectedClassroom === classroomScope)

  /**
   * Apaga TODOS os registros de presença da aula+sala selecionada (rota no
   * servidor, em transação). O cache de aulas lançadas do servidor
   * (launched_lessons_cache) é atualizado pelo hook de sync ao apagar as
   * presenças — aqui, o estado local volta a constar como não lançado.
   */
  const handleConfirmClearAttendance = async () => {
    if (!selectedLessonId) return
    setClearDialogOpen(false)
    try {
      setClearing(true)
      await attendanceService.clearLessonAttendance(selectedLessonId, selectedClassroom)
      setLaunchedLessonIds((prev) => {
        if (!prev.has(selectedLessonId)) return prev
        const next = new Set(prev)
        next.delete(selectedLessonId)
        return next
      })
      setAttendances({})
      setHasSavedAttendance(false)
      toast({
        title: 'Chamada apagada!',
        description: `Presenças da ${selectedClassroomName}${currentLesson ? ` no sábado ${formatDate(currentLesson.date)}` : ''} foram removidas. O lançamento voltou a ficar em aberto.`,
      })
    } catch (err) {
      toast({
        title: 'Erro ao limpar a chamada',
        description: getFriendlyDeleteErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setClearing(false)
    }
  }

  // Estatísticas rápidas
  const countPresent = Object.values(attendances).filter((a) => a.status === 'present').length
  const countAbsent = Object.values(attendances).filter((a) => a.status === 'absent').length
  const countJustified = Object.values(attendances).filter((a) => a.status === 'justified').length

  return (
    <div className="space-y-4 max-w-3xl mx-auto">
      {/* Cabeçalho da Chamada */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-1.5 text-xs text-indigo-600 dark:text-indigo-400 font-semibold uppercase tracking-wider mb-0.5">
            <Smartphone className="h-4 w-4" /> Chamada no Celular • Salvamento Direto
          </div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Registro de Presença
          </h1>
          {hasSavedAttendance && currentLesson && (
            <Badge
              variant="outline"
              className="mt-1 border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
            >
              Chamada de {formatDate(currentLesson.date)} já lançada — salvar vai atualizar os dados
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <Button
            onClick={handleSaveAttendance}
            disabled={saving}
            className="bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm w-full sm:w-auto"
          >
            <Save className="h-4 w-4 mr-2" />
            {saving ? 'Gravando...' : 'Salvar Chamada'}
          </Button>
          {canClearAttendance && (
            <Button
              type="button"
              variant="outline"
              disabled={saving || clearing || !hasSavedAttendance}
              onClick={() => setClearDialogOpen(true)}
              className="border-rose-300 text-rose-700 hover:bg-rose-50 hover:text-rose-800 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/40 w-full sm:w-auto"
            >
              <Eraser className="h-4 w-4 mr-2" />
              {clearing ? 'Limpando...' : 'Limpar chamada'}
            </Button>
          )}
        </div>
      </div>

      {/* Seletores de Data da Aula e Sala */}
      <Card className="border-indigo-100 dark:border-indigo-950">
        <CardContent className="p-3 sm:p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label className="text-xs font-semibold">Sábado Letivo</Label>
            <Select value={selectedLessonId} onValueChange={setSelectedLessonId}>
              <SelectTrigger className="h-9 text-xs">
                <SelectValue placeholder="Selecione o sábado" />
                {hasSavedAttendance && currentLesson && (
                  <Badge
                    variant="outline"
                    className="ml-2 hidden sm:inline-flex border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300 text-[10px] px-1.5 py-0 gap-0.5"
                  >
                    ✓ Lançada
                  </Badge>
                )}
              </SelectTrigger>
              <SelectContent>
                {lessons.map((l) => {
                  // Datas repetem "#n" entre anos (ex.: sessão 2 em 2026 e 2027);
                  // sem a data junto, a escolha da aula fica ambígua para o usuário.
                  const dateStr = formatDate(l.date)
                  const label = `${dateStr} • Aula #${l.session_number}`
                  const launched = launchedLessonIds.has(l.id)
                  return (
                    <SelectItem key={l.id} value={l.id} className="text-xs">
                      {launched && (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      )}
                      <span
                        className={
                          launched
                            ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                            : undefined
                        }
                      >
                        {l.status === 'canceled'
                          ? `${label} (CANCELADA)`
                          : `${label} - ${l.central_theme}`}
                      </span>
                      {launched && (
                        <span className="ml-2 inline-flex items-center rounded border border-emerald-300 bg-emerald-50 px-1 text-[10px] font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-400">
                          ✓ Lançada
                        </span>
                      )}
                      {l.id === nextToLaunchId && !launched && (
                        <span className="ml-2 inline-flex items-center rounded border border-indigo-300 bg-indigo-50 px-1 text-[10px] font-semibold text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300">
                          Próximo a lançar
                        </span>
                      )}
                    </SelectItem>
                  )
                })}
              </SelectContent>
            </Select>
            {nextToLaunch && (
              <p className="mt-1 flex items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                Sugestão: {formatDate(nextToLaunch.date)} • Aula #{nextToLaunch.session_number} —
                próximo sábado a lançar, após a última chamada lançada
              </p>
            )}
          </div>

          <div className="space-y-1">
            <Label className="text-xs font-semibold">Turma / Sala</Label>
            {classroomScope === 'all' ? (
              <Select
                value={selectedClassroom}
                onValueChange={(val) => setSelectedClassroom(val as ClassroomId)}
              >
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue placeholder="Selecione a sala" />
                </SelectTrigger>
                <SelectContent>
                  {classrooms.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name} ({formatClassroomAgeRange(c.minAge, c.maxAge)})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <div className="h-9 flex items-center px-3 rounded-md border border-sky-200 dark:border-sky-900/60 bg-sky-50 dark:bg-sky-950/40 text-xs font-semibold text-sky-800 dark:text-sky-300">
                {classroomScope
                  ? `Sala ${classroomScope} (sua sala)`
                  : 'Sem sala alocada — procure a direção'}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Cabeçalho Pedagógico da Sala */}
      {currentLesson && (
        <Card className="bg-gradient-to-r from-slate-900 to-indigo-950 text-white border-0 shadow-sm">
          <CardContent className="p-4 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <Badge
                variant="outline"
                className={`font-semibold border-white/20 text-white ${classroomBadge.color}`}
              >
                {classroomBadge.name}
              </Badge>
              <span className="text-sky-200">
                Data: <strong>{formatDate(currentLesson.date)}</strong>
              </span>
            </div>

            <div>
              <p className="text-xs text-sky-200 uppercase font-semibold">
                Tema Central do Sábado:
              </p>
              <h2 className="text-base sm:text-lg font-bold text-white leading-tight">
                {currentLesson.central_theme}
              </h2>
            </div>

            {currentPlan && (
              <div className="pt-1.5 border-t border-white/10 text-xs text-sky-100 flex items-center justify-between">
                <span className="truncate">
                  Plano da Sala: <strong>{currentPlan.title}</strong>
                </span>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Barra de Totais da Chamada */}
      <div className="grid grid-cols-3 gap-2 text-center text-xs">
        <div className="p-2 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 text-emerald-800 dark:text-emerald-200 font-semibold">
          {countPresent} Presente(s)
        </div>
        <div className="p-2 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 text-rose-800 dark:text-rose-200 font-semibold">
          {countAbsent} Ausente(s)
        </div>
        <div className="p-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 text-amber-800 dark:text-amber-200 font-semibold">
          {countJustified} Justificada(s)
        </div>
      </div>

      {/* Lista de Alunos para Chamada Otimizada para Celular */}
      <div className="space-y-3">
        {children.map((child) => {
          const att = attendances[child.id] || { status: 'present', justification: '', notes: '' }

          return (
            <Card
              key={child.id}
              className={`transition-all border-l-4 ${
                att.status === 'present'
                  ? 'border-l-emerald-500 bg-white dark:bg-slate-900'
                  : att.status === 'absent'
                    ? 'border-l-rose-500 bg-rose-50/10 dark:bg-slate-900'
                    : 'border-l-amber-500 bg-amber-50/10 dark:bg-slate-900'
              }`}
            >
              <CardContent className="p-3.5 space-y-3">
                {/* Linha da Criança: Foto, Nome e Alergias */}
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-2.5">
                    <div className="h-10 w-10 rounded-full overflow-hidden bg-slate-200 shrink-0">
                      {photoDisplayUrl(child) ? (
                        <button
                          type="button"
                          onClick={() =>
                            setLightbox({
                              src: photoDisplayUrl(child)!,
                              title: child.name,
                            })
                          }
                          aria-label={`Ampliar foto de ${child.name}`}
                          title="Ampliar foto"
                          className="block h-full w-full cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                        >
                          <img
                            src={photoDisplayUrl(child, '100x100')!}
                            alt={child.name}
                            loading="lazy"
                            decoding="async"
                            width={40}
                            height={40}
                            className="h-full w-full object-cover"
                          />
                        </button>
                      ) : (
                        <div className="h-full w-full flex items-center justify-center font-bold text-slate-600 text-xs">
                          {child.name.slice(0, 2).toUpperCase()}
                        </div>
                      )}
                    </div>

                    <div>
                      <p className="font-bold text-sm text-slate-900 dark:text-slate-100 leading-tight">
                        {child.name}
                      </p>
                      {child.birth_date ? (
                        <p className="text-[11px] text-muted-foreground leading-tight mt-0.5">
                          Nasc. {formatDate(child.birth_date)} ·{' '}
                          {calculateCurrentAge(child.birth_date)} anos
                        </p>
                      ) : null}
                      {child.allergies ? (
                        <p className="text-[11px] text-rose-600 font-semibold flex items-center gap-1 mt-0.5">
                          <AlertCircle className="h-3 w-3" /> Alergia: {child.allergies}
                        </p>
                      ) : (
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          Saldo: <strong>{child.dimdim_balance || 0} DimDim</strong>
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Botões de Presença Grandes (Otimizados para toque no celular) */}
                <div className="grid grid-cols-3 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={att.status === 'present' ? 'default' : 'outline'}
                    onClick={() => handleStatusChange(child.id, 'present')}
                    className={`h-11 text-xs font-semibold flex items-center justify-center gap-1.5 ${
                      att.status === 'present'
                        ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs'
                        : 'border-slate-200 hover:bg-emerald-50 hover:text-emerald-700'
                    }`}
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    Presente
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant={att.status === 'absent' ? 'default' : 'outline'}
                    onClick={() => handleStatusChange(child.id, 'absent')}
                    className={`h-11 text-xs font-semibold flex items-center justify-center gap-1.5 ${
                      att.status === 'absent'
                        ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-xs'
                        : 'border-slate-200 hover:bg-rose-50 hover:text-rose-700'
                    }`}
                  >
                    <XCircle className="h-4 w-4" />
                    Ausente
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant={att.status === 'justified' ? 'default' : 'outline'}
                    onClick={() => handleStatusChange(child.id, 'justified')}
                    className={`h-11 text-xs font-semibold flex items-center justify-center gap-1.5 ${
                      att.status === 'justified'
                        ? 'bg-amber-600 hover:bg-amber-700 text-white shadow-xs'
                        : 'border-slate-200 hover:bg-amber-50 hover:text-amber-700'
                    }`}
                  >
                    <HelpCircle className="h-4 w-4" />
                    Justificada
                  </Button>
                </div>

                {/* Campo de Justificativa se ausência for justificada */}
                {att.status === 'justified' && (
                  <div className="space-y-1 pt-1">
                    <Label className="text-[11px] text-amber-800 dark:text-amber-300">
                      Motivo da Justificativa
                    </Label>
                    <Input
                      placeholder="Ex: Viagem com a família, atestado médico..."
                      value={att.justification}
                      onChange={(e) => handleJustificationChange(child.id, e.target.value)}
                      className="text-xs h-8"
                    />
                  </div>
                )}

                {/* Campo de Observação Pedagógica vinculada à criança e aula */}
                <div className="space-y-1 pt-1">
                  <Label className="text-[11px] text-muted-foreground flex items-center gap-1">
                    <MessageSquare className="h-3 w-3" /> Observação do aluno neste sábado:
                  </Label>
                  <Input
                    placeholder="Ex: Muito participativo, ajudou os colegas, esqueceu a apostila..."
                    value={att.notes}
                    onChange={(e) => handleNotesChange(child.id, e.target.value)}
                    className="text-xs h-8"
                  />
                </div>
              </CardContent>
            </Card>
          )
        })}

        {/* Sala D: responsáveis participantes em seção própria após as crianças */}
        {salaDGuardians.length > 0 && (
          <>
            <p className="pt-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Responsáveis (Sala D)
            </p>
            {salaDGuardians.map((g) => {
              const att = attendances[g.key] || {
                status: 'present' as AttendanceStatus,
                justification: '',
                notes: '',
              }

              return (
                <Card
                  key={g.key}
                  className={`transition-all border-l-4 ${
                    att.status === 'present'
                      ? 'border-l-emerald-500 bg-white dark:bg-slate-900'
                      : att.status === 'absent'
                        ? 'border-l-rose-500 bg-rose-50/10 dark:bg-slate-900'
                        : 'border-l-amber-500 bg-amber-50/10 dark:bg-slate-900'
                  }`}
                >
                  <CardContent className="p-3.5 space-y-3">
                    <div className="flex items-center space-x-2.5">
                      <div className="h-10 w-10 rounded-full overflow-hidden bg-slate-300 shrink-0 flex items-center justify-center">
                        {g.guardian && photoDisplayUrl(g.guardian) ? (
                          <button
                            type="button"
                            onClick={() =>
                              setLightbox({
                                src: photoDisplayUrl(g.guardian)!,
                                title: rosterParticipantName(g),
                              })
                            }
                            aria-label={`Ampliar foto de ${rosterParticipantName(g)}`}
                            title="Ampliar foto"
                            className="block h-full w-full cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                          >
                            <img
                              src={photoDisplayUrl(g.guardian, '100x100')!}
                              alt={rosterParticipantName(g)}
                              loading="lazy"
                              decoding="async"
                              width={40}
                              height={40}
                              className="h-full w-full object-cover"
                            />
                          </button>
                        ) : (
                          <div className="h-full w-full flex items-center justify-center font-bold text-slate-600 text-xs">
                            {rosterParticipantName(g).slice(0, 2).toUpperCase()}
                          </div>
                        )}
                      </div>
                      <div>
                        <p className="font-bold text-sm text-slate-900 dark:text-slate-100 leading-tight">
                          {rosterParticipantName(g)}
                        </p>
                        <p className="text-[11px] text-indigo-600 dark:text-indigo-400 font-semibold mt-0.5">
                          Responsável • Sala D
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant={att.status === 'present' ? 'default' : 'outline'}
                        onClick={() => handleStatusChange(g.key, 'present')}
                        className={`h-11 text-xs font-semibold flex items-center justify-center gap-1.5 ${
                          att.status === 'present'
                            ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs'
                            : 'border-slate-200 hover:bg-emerald-50 hover:text-emerald-700'
                        }`}
                      >
                        <CheckCircle2 className="h-4 w-4" /> Presente
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={att.status === 'absent' ? 'default' : 'outline'}
                        onClick={() => handleStatusChange(g.key, 'absent')}
                        className={`h-11 text-xs font-semibold flex items-center justify-center gap-1.5 ${
                          att.status === 'absent'
                            ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-xs'
                            : 'border-slate-200 hover:bg-rose-50 hover:text-rose-700'
                        }`}
                      >
                        <XCircle className="h-4 w-4" /> Ausente
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={att.status === 'justified' ? 'default' : 'outline'}
                        onClick={() => handleStatusChange(g.key, 'justified')}
                        className={`h-11 text-xs font-semibold flex items-center justify-center gap-1.5 ${
                          att.status === 'justified'
                            ? 'bg-amber-600 hover:bg-amber-700 text-white shadow-xs'
                            : 'border-slate-200 hover:bg-amber-50 hover:text-amber-700'
                        }`}
                      >
                        <HelpCircle className="h-4 w-4" /> Justificada
                      </Button>
                    </div>

                    {att.status === 'justified' && (
                      <div className="space-y-1 pt-1">
                        <Label className="text-[11px] text-amber-800 dark:text-amber-300">
                          Motivo da Justificativa
                        </Label>
                        <Input
                          placeholder="Ex: Viagem com a família, atestado médico..."
                          value={att.justification}
                          onChange={(e) => handleJustificationChange(g.key, e.target.value)}
                          className="text-xs h-8"
                        />
                      </div>
                    )}

                    <div className="space-y-1 pt-1">
                      <Label className="text-[11px] text-muted-foreground flex items-center gap-1">
                        <MessageSquare className="h-3 w-3" /> Observação neste sábado:
                      </Label>
                      <Input
                        placeholder="Ex: Acompanhou a turma, ajudou na atividade..."
                        value={att.notes}
                        onChange={(e) => handleNotesChange(g.key, e.target.value)}
                        className="text-xs h-8"
                      />
                    </div>
                  </CardContent>
                </Card>
              )
            })}
          </>
        )}

        {children.length === 0 && !loading && (
          <div className="p-8 text-center text-muted-foreground bg-white dark:bg-slate-900 rounded-xl border">
            <ClipboardCheck className="h-8 w-8 mx-auto text-slate-400 mb-2" />
            <p className="text-xs font-medium">
              {selectedClassroom === 'D' && salaDGuardians.length > 0
                ? `Nenhuma criança matriculada na Sala D — apenas ${salaDGuardians.length} responsável(is) participante(s).`
                : `Nenhuma criança matriculada na Sala ${selectedClassroom}.`}
            </p>
          </div>
        )}
      </div>

      {/* Botão de Rodapé Flutuante ou Fixo para Salvar */}
      <div className="pt-2 sticky bottom-4">
        <Button
          onClick={handleSaveAttendance}
          disabled={saving}
          className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold h-12 shadow-lg"
        >
          <Save className="h-5 w-5 mr-2" />
          {saving
            ? 'Gravando presenças no servidor...'
            : attendanceRosterCount > 0
              ? `Salvar Chamada da ${selectedClassroomName} (${attendanceRosterCount})`
              : `Salvar Chamada da ${selectedClassroomName}`}
        </Button>
      </div>

      {/* Confirmação de relançamento: chamada desta data já foi gravada */}
      <AlertDialog
        open={reLaunchDialogOpen}
        onOpenChange={(open) => {
          if (!open) settleRelaunchConfirmation(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Chamada já lançada nesta data</AlertDialogTitle>
            <AlertDialogDescription>
              {currentLessonDate
                ? `A chamada do sábado ${formatDate(currentLessonDate)} já foi lançada nesta sala.`
                : 'A chamada desta aula já foi lançada nesta sala.'}{' '}
              Deseja atualizar os dados e gravar por cima?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => settleRelaunchConfirmation(false)}>
              Não, cancelar
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => settleRelaunchConfirmation(true)}>
              Sim, atualizar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Confirmação da limpeza: apaga TODOS os registros de presença da
        aula+sala selecionada — a chamada volta a ficar em aberto. */}
      <AlertDialog open={clearDialogOpen} onOpenChange={setClearDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Limpar chamada?</AlertDialogTitle>
            <AlertDialogDescription>
              {currentLesson
                ? `Todas as presenças do sábado ${formatDate(currentLesson.date)} na ${selectedClassroomName} serão apagadas.`
                : `Todas as presenças da ${selectedClassroomName} nesta aula serão apagadas.`}{' '}
              A chamada voltará a ficar em aberto. Esta ação não pode ser desfeita.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmClearAttendance}>
              Sim, apagar chamada
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Lightbox da foto ampliada — sobre a página/modal de presenças; fechar
         (X, clique no fundo ou ESC) não altera o estado da chamada. */}
      <ImageLightbox
        src={lightbox?.src ?? null}
        alt={lightbox?.title}
        title={lightbox?.title}
        onClose={() => setLightbox(null)}
      />
    </div>
  )
}
