import React, { useEffect, useState, useMemo } from 'react'

import { useAcademic } from '@/contexts/AcademicContext'
import { useAuth } from '@/contexts/AuthContext'
import {
  attendanceReportService,
  AttendanceReportFilter,
  AttendanceReportData,
  ChildAttendanceSummary,
} from '@/services/attendanceReports'
import {
  generalReportsService,
  StudentsByClassroomReportItem,
  StudentSizesReportItem,
  SizeMissingFilter,
} from '@/services/generalReports'
import { ClassroomId, Child, Guardian } from '@/types'
import { formatClassroomAgeRange, formatDate, getClassroomBadge } from '@/lib/academic'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  BarChart3,
  Users,
  Calendar,
  Printer,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  HelpCircle,
  RefreshCw,
  Search,
  Filter,
  CalendarDays,
  TrendingUp,
  Ban,
  Eye,
  Cake,
  Shirt,
  FileText,
  ShieldAlert,
  Gift,
} from 'lucide-react'
import { ChildAttendanceDetailModal } from '@/components/ChildAttendanceDetailModal'
import { StudentsByClassroomReport } from '@/components/reports/StudentsByClassroomReport'
import { StudentSizesReport } from '@/components/reports/StudentSizesReport'
import { DeletionLogsReport } from '@/components/reports/DeletionLogsReport'
import { NatalSacolinhaReport } from '@/components/reports/NatalSacolinhaReport'
import { BirthdaysListReport } from '@/components/reports/BirthdaysListReport'
import { SortableTableHead, SortDirection } from '@/components/reports/SortableTableHead'
import { natalEntregasService, NatalEntrega } from '@/services/natalEntregas'
import { attendanceService } from '@/services/lessons'
import { Checkbox } from '@/components/ui/checkbox'
import { getClassroomScope, childInScope, familyInScope } from '@/services/classroomScope'
import pb from '@/lib/pocketbase/client'
import { familyService } from '@/services/families'
import { Family } from '@/types'
import { useToast } from '@/hooks/use-toast'

const MONTH_NAMES_FULL = [
  { value: 1, label: 'Janeiro' },
  { value: 2, label: 'Fevereiro' },
  { value: 3, label: 'Março' },
  { value: 4, label: 'Abril' },
  { value: 5, label: 'Maio' },
  { value: 6, label: 'Junho' },
  { value: 7, label: 'Julho' },
  { value: 8, label: 'Agosto' },
  { value: 9, label: 'Setembro' },
  { value: 10, label: 'Outubro' },
  { value: 11, label: 'Novembro' },
  { value: 12, label: 'Dezembro' },
]

const MONTH_NAMES = [
  { value: 3, label: 'Março' },
  { value: 4, label: 'Abril' },
  { value: 5, label: 'Maio' },
  { value: 6, label: 'Junho' },
  { value: 7, label: 'Julho' },
  { value: 8, label: 'Agosto' },
  { value: 9, label: 'Setembro' },
  { value: 10, label: 'Outubro' },
  { value: 11, label: 'Novembro' },
  { value: 12, label: 'Dezembro' },
]

export type ReportCategory =
  | 'attendance'
  | 'students_birthday'
  | 'birthdays_list'
  | 'student_sizes'
  | 'deletion_logs'
  | 'natal_sacolinha'

export default function AttendanceReportsPage() {
  const { toast } = useToast()
  const { classrooms, schoolYear, anosLetivos, loading: academicLoading } = useAcademic()
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'

  // Seletor do tipo de relatório ativo
  const [reportCategory, setReportCategory] = useState<ReportCategory>('attendance')

  // Guarda estrita: se não for admin e tentar acessar 'deletion_logs', reverte para 'attendance'
  useEffect(() => {
    if (!isAdmin && reportCategory === 'deletion_logs') {
      setReportCategory('attendance')
    }
  }, [isAdmin, reportCategory])

  // Filtros principais
  const [selectedClassroom, setSelectedClassroom] = useState<ClassroomId | 'ALL'>('ALL')
  const [periodType, setPeriodType] = useState<'all' | 'month' | 'custom'>('all')
  const [selectedMonth, setSelectedMonth] = useState<number>(3) // Padrão Março
  const [startDate, setStartDate] = useState<string>(
    () => `${schoolYear.year || new Date().getFullYear()}-03-01`,
  )
  const [endDate, setEndDate] = useState<string>(
    () => `${schoolYear.year || new Date().getFullYear()}-04-30`,
  )

  useEffect(() => {
    if (schoolYear.year) {
      setStartDate(`${schoolYear.year}-03-01`)
      setEndDate(`${schoolYear.year}-04-30`)
    }
  }, [schoolYear.year])

  // Ano letivo exibido no relatório de Frequência das Chamadas.
  // Default: ano ativo (schoolYear.year) — o mesmo comportamento de antes.
  // Pode ser trocado para outro ano que tenha calendário (ex.: 2026), para que
  // lançamentos reais daquele ano não sejam descartados pelo filtro de vigência.
  const [reportYear, setReportYear] = useState<number | null>(null)

  useEffect(() => {
    if (schoolYear.year) setReportYear(schoolYear.year)
  }, [schoolYear.year])

  const reportYearEffective = reportYear ?? schoolYear.year ?? undefined

  // Filtros locais de busca e pendências
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [onlyLowAttendance, setOnlyLowAttendance] = useState<boolean>(false)
  const [sizeMissingFilter, setSizeMissingFilter] = useState<SizeMissingFilter>('all')

  // Filtros da Lista de Aniversariantes
  // Meses marcados na Lista de Aniversariantes. Lista vazia = ano completo.
  const [birthdayMonths, setBirthdayMonths] = useState<number[]>([new Date().getMonth() + 1])
  const [includeGuardians, setIncludeGuardians] = useState<boolean>(false) // default: só crianças
  const [allGuardians, setAllGuardians] = useState<Guardian[]>([])
  const [birthdaysLoading, setBirthdaysLoading] = useState(false)

  // Dados do relatório de Entregas da Sacolinha de Natal
  const [natalEntregas, setNatalEntregas] = useState<NatalEntrega[]>([])
  const [natalFamilies, setNatalFamilies] = useState<Family[]>([])
  const [natalLoading, setNatalLoading] = useState(false)
  const [selectedNatalYear, setSelectedNatalYear] = useState<number | null>(null)

  // Sincroniza o seletor de ano letivo da Sacolinha com o ano ativo
  useEffect(() => {
    if (schoolYear.year) setSelectedNatalYear(schoolYear.year)
  }, [schoolYear.year])

  // Estados de ordenação para as duas tabelas de Frequência (Crianças e Aulas)
  const [childrenSortKey, setChildrenSortKey] = useState<string>('childName')
  const [childrenSortDir, setChildrenSortDir] = useState<SortDirection>('asc')

  const handleChildrenSort = (key: string) => {
    if (childrenSortKey === key) {
      setChildrenSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))
    } else {
      setChildrenSortKey(key)
      setChildrenSortDir('asc')
    }
  }

  const [lessonsSortKey, setLessonsSortKey] = useState<string>('date')
  const [lessonsSortDir, setLessonsSortDir] = useState<SortDirection>('asc')

  const handleLessonsSort = (key: string) => {
    if (lessonsSortKey === key) {
      setLessonsSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))
    } else {
      setLessonsSortKey(key)
      setLessonsSortDir('asc')
    }
  }

  // Dados e estado de carregamento
  const [loading, setLoading] = useState(true)
  const [rawData, setRawData] = useState<{
    lessons: any[]
    children: any[]
    attendances: any[]
  }>({ lessons: [], children: [], attendances: [] })
  const [allChildren, setAllChildren] = useState<Child[]>([])
  const [salaDGuardians, setSalaDGuardians] = useState<Guardian[]>([])
  // IDs das aulas com presença já lançada (mesma definição de "lançada" de /presenca)
  const [launchedLessonIds, setLaunchedLessonIds] = useState<Set<string>>(new Set())

  // Carrega TODOS os responsáveis (para a Lista de Aniversariantes)
  const fetchGuardians = async () => {
    try {
      setBirthdaysLoading(true)
      setAllGuardians(await generalReportsService.loadAllGuardians())
    } catch (err: any) {
      console.error('Erro ao carregar responsáveis:', err)
      toast({
        title: 'Sistema Infanto-CEP',
        description: 'Não foi possível carregar os responsáveis.',
        variant: 'destructive',
      })
    } finally {
      setBirthdaysLoading(false)
    }
  }

  useEffect(() => {
    if (!academicLoading) {
      fetchGuardians()
    }
  }, [academicLoading])

  // Modal de detalhes da criança (Relatório de Frequência)
  const [selectedChildForModal, setSelectedChildForModal] = useState<ChildAttendanceSummary | null>(
    null,
  )
  const [detailModalOpen, setDetailModalOpen] = useState(false)

  // Carrega dados do servidor
  const fetchData = async () => {
    try {
      if (!reportYearEffective) return
      setLoading(true)
      // INVALIDAÇÃO PRÉVIA: ao trocar de ano (ou em falha), os números do ano
      // anterior não podem continuar renderizando sob o rótulo do novo ano —
      // era a origem do "0 presenças herdado" ao reabrir o relatório.
      setRawData({ lessons: [], children: [], attendances: [] })
      setSalaDGuardians([])
      setLaunchedLessonIds(new Set())
      // Responsáveis da Sala D já vêm do loadReportData (mesma consulta/escopo):
      // não se busca de novo.
      // Crianças ativas (escopo do operador) já vêm do loadReportData: não há
      // segunda consulta. Ordena por sala e nome, como o antigo loadActiveChildren.
      const [data, launchedIds] = await Promise.all([
        attendanceReportService.loadReportData(reportYearEffective),
        attendanceService.getAllLaunchedLessonIds().catch(() => [] as string[]),
      ])
      setRawData(data)
      setAllChildren(
        [...data.children].sort(
          (a, b) =>
            (a.classroom || '').localeCompare(b.classroom || '') ||
            a.name.localeCompare(b.name, 'pt-BR'),
        ),
      )
      setSalaDGuardians(data.salaDGuardians)
      setLaunchedLessonIds(new Set(launchedIds))
      if (data.anoLetivoNaoEncontrado) {
        // Ano sem registro em ano_letivo: vigência padrão (01/01→31/12) usada
        // nas presenças — o operador precisa saber para interpretar os números.
        toast({
          title: 'Sistema Infanto-CEP',
          description: `Ano letivo ${reportYearEffective} não encontrado: usando o ano inteiro como período dos relatórios.`,
          variant: 'destructive',
        })
      }
      if ((data.attendanceLoadFailures || 0) > 0) {
        toast({
          title: 'Sistema Infanto-CEP',
          description: `${data.attendanceLoadFailures} aula(s) tiveram as presenças recarregadas parcialmente. Reabra o relatório para atualizar os números.`,
          variant: 'destructive',
        })
      }
    } catch (err: any) {
      // Falha (ex.: sessão expirada propagada como 401): NADA do ano anterior
      // permanece na tela — rawData já foi invalidado no início da carga.
      console.error('Erro ao carregar dados do relatório:', err)
      toast({
        title: 'Sistema Infanto-CEP',
        description:
          err?.status === 401
            ? 'Sessão expirada. Faça login novamente para recarregar os dados.'
            : 'Não foi possível carregar os dados dos relatórios.',
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!academicLoading) {
      fetchData()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportYearEffective, academicLoading])

  // ========================================================
  // 0. Dados: Entregas da Sacolinha de Natal (natal_entregas)
  // ========================================================
  const fetchNatal = async () => {
    try {
      setNatalLoading(true)
      const [entregas, familias] = await Promise.all([
        natalEntregasService.listAll(),
        familyService.getAll(),
      ])
      setNatalEntregas(entregas)
      setNatalFamilies(familias)
    } catch (err: any) {
      console.error('Erro ao carregar entregas da sacolinha:', err)
      toast({
        title: 'Sistema Infanto-CEP',
        description: 'Não foi possível carregar as entregas da sacolinha.',
        variant: 'destructive',
      })
    } finally {
      setNatalLoading(false)
    }
  }

  useEffect(() => {
    if (!academicLoading) {
      fetchNatal()
    }
  }, [academicLoading])

  const natalFiltered = useMemo(() => {
    if (!selectedNatalYear) return natalEntregas
    return natalEntregas.filter((e) => {
      const d = new Date(e.delivered_at)
      return !Number.isNaN(d.getTime()) && d.getFullYear() === selectedNatalYear
    })
  }, [natalEntregas, selectedNatalYear])

  const natalFamilyNameById = useMemo(
    () =>
      new Map(natalFamilies.map((f) => [f.id, f.reference_name || `Família ${f.id.slice(0, 6)}`])),
    [natalFamilies],
  )

  // Responsável principal/primeiro responsável por família
  const natalGuardianNameByFamilyId = useMemo(() => {
    const map = new Map<string, string>()
    for (const f of natalFamilies) {
      const g = (f.guardians || [])[0]
      if (g?.name?.trim()) map.set(f.id, g.name.trim())
    }
    return map
  }, [natalFamilies])

  const natalYears = useMemo(() => {
    const fromAnos = anosLetivos.map((a) => a.ano)
    const fromEntregas = natalEntregas
      .map((e) => new Date(e.delivered_at).getFullYear())
      .filter((y) => !Number.isNaN(y))
    return Array.from(new Set([...fromAnos, ...fromEntregas, new Date().getFullYear()]))
      .filter((y) => y > 2000)
      .sort((a, b) => b - a)
  }, [anosLetivos, natalEntregas])

  // ========================================================
  // 1. Processamento: Relatório de Frequência
  // ========================================================
  const attendanceFilter: AttendanceReportFilter = useMemo(() => {
    return {
      classroomId: selectedClassroom,
      periodType,
      month: periodType === 'month' ? selectedMonth : undefined,
      year: reportYearEffective,
      startDate: periodType === 'custom' ? startDate : undefined,
      endDate: periodType === 'custom' ? endDate : undefined,
    }
  }, [selectedClassroom, periodType, selectedMonth, startDate, endDate, reportYearEffective])

  const reportData: AttendanceReportData = useMemo(() => {
    return attendanceReportService.processReport(rawData, attendanceFilter)
  }, [rawData, attendanceFilter])

  const filteredChildSummaries = useMemo(() => {
    const list = reportData.childSummaries.filter((child) => {
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase()
        if (!child.childName.toLowerCase().includes(query)) {
          return false
        }
      }
      if (onlyLowAttendance && !child.isLowAttendance) {
        return false
      }
      return true
    })

    return [...list].sort((a, b) => {
      let valA: any
      let valB: any

      switch (childrenSortKey) {
        case 'childName':
          valA = a.childName.toLowerCase()
          valB = b.childName.toLowerCase()
          break
        case 'classroom':
          valA = a.classroom
          valB = b.classroom
          break
        case 'totalLessons':
          valA = a.totalLessons
          valB = b.totalLessons
          break
        case 'presents':
          valA = a.presents
          valB = b.presents
          break
        case 'absents':
          valA = a.absents
          valB = b.absents
          break
        case 'justified':
          valA = a.justified
          valB = b.justified
          break
        case 'percentage':
          valA = a.percentage
          valB = b.percentage
          break
        case 'isLowAttendance':
          valA = a.isLowAttendance ? 1 : 0
          valB = b.isLowAttendance ? 1 : 0
          break
        default:
          valA = a.childName
          valB = b.childName
      }

      if (valA < valB) return childrenSortDir === 'asc' ? -1 : 1
      if (valA > valB) return childrenSortDir === 'asc' ? 1 : -1
      return 0
    })
  }, [reportData.childSummaries, searchQuery, onlyLowAttendance, childrenSortKey, childrenSortDir])

  const sortedLessonSummaries = useMemo(() => {
    const list = [...reportData.lessonSummaries]
    return list.sort((a, b) => {
      let valA: any
      let valB: any

      switch (lessonsSortKey) {
        case 'date':
          valA = a.date
          valB = b.date
          break
        case 'isCanceled':
          valA = a.isCanceled ? 1 : 0
          valB = b.isCanceled ? 1 : 0
          break
        case 'presents':
          valA = a.isCanceled ? -1 : a.presents
          valB = b.isCanceled ? -1 : b.presents
          break
        case 'absents':
          valA = a.isCanceled ? -1 : a.absents
          valB = b.isCanceled ? -1 : b.absents
          break
        case 'justified':
          valA = a.isCanceled ? -1 : a.justified
          valB = b.isCanceled ? -1 : b.justified
          break
        case 'rate':
          valA = a.isCanceled ? -1 : a.rate
          valB = b.isCanceled ? -1 : b.rate
          break
        case 'isHighestAbsenceRate':
          valA = a.isHighestAbsenceRate ? 1 : 0
          valB = b.isHighestAbsenceRate ? 1 : 0
          break
        default:
          valA = a.date
          valB = b.date
      }

      if (valA < valB) return lessonsSortDir === 'asc' ? -1 : 1
      if (valA > valB) return lessonsSortDir === 'asc' ? 1 : -1
      return 0
    })
  }, [reportData.lessonSummaries, lessonsSortKey, lessonsSortDir])

  // ========================================================
  // 2. Processamento: Relatório de Alunos por Sala (com Aniversário)
  // ========================================================
  const studentsByClassroomData: StudentsByClassroomReportItem[] = useMemo(() => {
    return generalReportsService.processStudentsByClassroom(
      allChildren,
      selectedClassroom,
      salaDGuardians,
    )
  }, [allChildren, selectedClassroom, salaDGuardians])

  // ========================================================
  // 3. Processamento: Relatório de Tamanhos de Roupa e Calçado
  // ========================================================
  const studentSizesData: StudentSizesReportItem[] = useMemo(() => {
    return generalReportsService.processStudentSizes(
      allChildren,
      selectedClassroom,
      sizeMissingFilter,
    )
  }, [allChildren, selectedClassroom, sizeMissingFilter])

  // ========================================================
  // 4. Processamento: Lista de Aniversariantes
  // ========================================================
  const birthdaysData: StudentsByClassroomReportItem[] = useMemo(() => {
    const scope = getClassroomScope(pb.authStore.record as any)
    const childItems: StudentsByClassroomReportItem[] = allChildren
      .filter(
        (c) =>
          childInScope(scope, c.classroom) &&
          (selectedClassroom === 'ALL' || c.classroom === selectedClassroom),
      )
      .map((c) => ({
        id: c.id,
        name: c.name,
        birth_date: c.birth_date,
        classroom: c.classroom,
        photo_url: c.photo_url,
        active: c.active,
        family_id: c.family_id,
        familyName: c.expand?.family_id?.reference_name,
        personKind: 'child' as const,
      }))

    const guardianItems: StudentsByClassroomReportItem[] = includeGuardians
      ? allGuardians
          .filter((g) => {
            if (!g.birth_date) return false // sem data de nascimento: não entra
            const famChildren = g.expand?.family_id?.children
            return (
              familyInScope(scope, famChildren) &&
              (selectedClassroom === 'ALL' ||
                (famChildren || []).some((c) => c.classroom === selectedClassroom))
            )
          })
          .map((g) => ({
            id: g.id,
            name: g.name,
            birth_date: g.birth_date || '',
            classroom: 'D' as ClassroomId,
            photo_url: g.photo_url,
            active: true,
            family_id: g.family_id,
            familyName: g.expand?.family_id?.reference_name,
            personKind: 'guardian' as const,
          }))
      : []

    return [...childItems, ...guardianItems]
  }, [allChildren, allGuardians, includeGuardians, selectedClassroom])

  // Dispara a impressão do navegador
  const handlePrint = () => {
    window.print()
  }

  // Texto legível do período para cabeçalho e impressão
  const periodLabel = useMemo(() => {
    if (periodType === 'all') {
      return `Ano Letivo ${reportYearEffective ?? (academicLoading ? '...' : schoolYear.year)} (Completo)`
    }
    if (periodType === 'month') {
      const m = MONTH_NAMES.find((item) => item.value === selectedMonth)
      return `${m ? m.label : 'Mês'} de ${reportYearEffective ?? (academicLoading ? '...' : schoolYear.year)}`
    }
    if (periodType === 'custom') {
      return `Período de ${formatDate(startDate)} até ${formatDate(endDate)}`
    }
    return 'Geral'
  }, [
    periodType,
    selectedMonth,
    startDate,
    endDate,
    reportYearEffective,
    schoolYear.year,
    academicLoading,
  ])

  const classroomLabel = useMemo(() => {
    if (selectedClassroom === 'ALL') return 'Todas as Salas (A, B, C e D)'
    const c = classrooms.find((item) => item.id === selectedClassroom)
    return c ? `${c.name} (${c.description})` : `Sala ${selectedClassroom}`
  }, [selectedClassroom, classrooms])

  // Anos disponíveis no seletor de ano da Frequência: os que têm calendário
  // (coleção ano_letivo), que hoje mapeiam os anos com aulas em lessons.
  const reportYears = useMemo(() => {
    const base = anosLetivos.map((a) => a.ano).filter((y) => y > 2000)
    if (base.length === 0 && reportYearEffective) return [reportYearEffective]
    return [...new Set(base)].sort((a, b) => b - a)
  }, [anosLetivos, reportYearEffective])

  const reportCategoryTitle = useMemo(() => {
    switch (reportCategory) {
      case 'students_birthday':
        return 'Relatório de Alunos por Sala com Data de Aniversário'
      case 'birthdays_list':
        return 'Lista de Aniversariantes'
      case 'student_sizes':
        return 'Relatório de Tamanhos para Calçado e Roupa dos Alunos'
      case 'deletion_logs':
        return 'Logs de Exclusão e Auditoria'
      case 'natal_sacolinha':
        return 'Entregas da Sacolinha de Natal'
      case 'attendance':
      default:
        return 'Relatório de Frequência e Assiduidade'
    }
  }, [reportCategory])

  const openChildDetails = (summary: ChildAttendanceSummary) => {
    setSelectedChildForModal(summary)
    setDetailModalOpen(true)
  }

  return (
    <div className="space-y-6">
      {/* ========================================================
          CABEÇALHO EXCLUSIVO PARA IMPRESSÃO (visível apenas ao imprimir)
          ======================================================== */}
      <div className="hidden print:block mb-6 border-b-2 border-slate-800 pb-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              CEP-Coligação Espírita Progressista
            </h1>
            <p className="text-xs text-slate-600 font-medium">
              Departamento de Educação Espírita Infantil & Juventude • Sistema Infanto-CEP
            </p>
          </div>
          <div className="text-right text-xs text-slate-500">
            <p>Data de emissão: {formatDate(new Date())}</p>
            <p>Emitido por: {user?.name || 'Administração'}</p>
          </div>
        </div>

        <div className="mt-3 pt-3 border-t border-slate-300 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div>
            <span className="font-semibold text-slate-700">Tipo de Relatório: </span>
            <span className="text-slate-900 font-bold">{reportCategoryTitle}</span>
          </div>
          <div>
            <span className="font-semibold text-slate-700">Turma / Sala: </span>
            <span className="text-slate-900 font-bold">{classroomLabel}</span>
          </div>
          {reportCategory === 'birthdays_list' && (
            <>
              <div>
                <span className="font-semibold text-slate-700">Mês: </span>
                <span className="text-slate-900 font-bold">
                  {birthdayMonths.length === 0
                    ? 'Todos os Meses (Ano Completo)'
                    : [...birthdayMonths]
                        .sort((a, b) => a - b)
                        .map((n) => MONTH_NAMES.find((m) => Number(m.value) === n)?.label || n)
                        .join(', ')}
                </span>
              </div>
              <div>
                <span className="font-semibold text-slate-700">Inclui Responsáveis: </span>
                <span className="text-slate-900 font-bold">{includeGuardians ? 'Sim' : 'Não'}</span>
              </div>
            </>
          )}
          {reportCategory === 'attendance' && (
            <>
              <div>
                <span className="font-semibold text-slate-700">Período: </span>
                <span className="text-slate-900 font-bold">{periodLabel}</span>
              </div>
              <div>
                <span className="font-semibold text-slate-700">Frequência Geral: </span>
                <span className="text-slate-900 font-bold">{reportData.overallAverageRate}%</span>
              </div>
            </>
          )}
          {reportCategory === 'students_birthday' && (
            <div>
              <span className="font-semibold text-slate-700">Total de Alunos: </span>
              <span className="text-slate-900 font-bold">{studentsByClassroomData.length}</span>
            </div>
          )}
          {reportCategory === 'student_sizes' && (
            <div>
              <span className="font-semibold text-slate-700">Filtro de Informações: </span>
              <span className="text-slate-900 font-bold">
                {sizeMissingFilter === 'all' && 'Todos os alunos'}
                {sizeMissingFilter === 'missing_any' && 'Sem roupa ou calçado'}
                {sizeMissingFilter === 'missing_both' && 'Sem roupa e sem calçado'}
                {sizeMissingFilter === 'missing_clothing' && 'Sem tamanho de roupa'}
                {sizeMissingFilter === 'missing_shoe' && 'Sem tamanho de calçado'}
                {sizeMissingFilter === 'complete' && 'Tamanhos completos'}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* ========================================================
          CABEÇALHO DA TELA NA APLICAÇÃO (oculto na impressão)
          ======================================================== */}
      <div className="print:hidden flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-indigo-600 dark:text-indigo-400 font-semibold uppercase tracking-wider mb-1">
            <BarChart3 className="h-4 w-4" /> Gestão Pedagógica & Acompanhamento
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
            Relatórios
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Acompanhe a assiduidade escolar, listas de aniversariantes e conferência de tamanhos
            para doações.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Button
            variant="outline"
            size="sm"
            onClick={fetchData}
            disabled={loading}
            className="text-xs h-9 shadow-xs"
            title="Recarregar dados do servidor"
          >
            <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </Button>

          <Button
            onClick={handlePrint}
            className="bg-sky-700 hover:bg-sky-800 text-white text-xs h-9 shadow-xs font-semibold"
            title="Imprimir relatório limpo ou salvar como PDF"
          >
            <Printer className="h-3.5 w-3.5 mr-1.5" />
            Imprimir / Salvar PDF
          </Button>
        </div>
      </div>

      {/* ========================================================
          SELETOR DO TIPO DE RELATÓRIO (Abas principais de topo)
          ======================================================== */}
      <div className="print:hidden bg-sky-50/70 dark:bg-slate-800/80 p-1.5 rounded-xl border border-sky-100 dark:border-slate-700 flex flex-wrap gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setReportCategory('attendance')}
          className={`text-xs h-9 font-semibold flex items-center gap-2 border transition-colors ${
            reportCategory === 'attendance'
              ? 'bg-emerald-100/90 hover:bg-emerald-200/90 text-emerald-950 border-emerald-300 dark:bg-emerald-900/50 dark:hover:bg-emerald-900/70 dark:text-emerald-100 dark:border-emerald-700 shadow-xs ring-1 ring-emerald-400/40'
              : 'bg-sky-100/90 hover:bg-emerald-100/90 text-sky-950 hover:text-emerald-950 border-sky-200 hover:border-emerald-300 dark:bg-sky-950/40 dark:hover:bg-emerald-950/40 dark:text-sky-100 dark:hover:text-emerald-100 dark:border-sky-800 dark:hover:border-emerald-700'
          }`}
        >
          <BarChart3 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          <span>Frequência das Chamadas</span>
        </Button>

        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setReportCategory('students_birthday')}
          className={`text-xs h-9 font-semibold flex items-center gap-2 border transition-colors ${
            reportCategory === 'students_birthday'
              ? 'bg-emerald-100/90 hover:bg-emerald-200/90 text-emerald-950 border-emerald-300 dark:bg-emerald-900/50 dark:hover:bg-emerald-900/70 dark:text-emerald-100 dark:border-emerald-700 shadow-xs ring-1 ring-emerald-400/40'
              : 'bg-sky-100/90 hover:bg-emerald-100/90 text-sky-950 hover:text-emerald-950 border-sky-200 hover:border-emerald-300 dark:bg-sky-950/40 dark:hover:bg-emerald-950/40 dark:text-sky-100 dark:hover:text-emerald-100 dark:border-sky-800 dark:hover:border-emerald-700'
          }`}
        >
          <Cake className="h-4 w-4 text-pink-600 dark:text-pink-400" />
          <span>Alunos por Sala (com Aniversário)</span>
        </Button>

        {/* Relatório Lista de Aniversariantes */}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setReportCategory('birthdays_list')}
          className={`text-xs h-9 font-semibold flex items-center gap-2 border transition-colors ${
            reportCategory === 'birthdays_list'
              ? 'bg-fuchsia-100/90 hover:bg-fuchsia-200/90 text-fuchsia-950 border-fuchsia-300 dark:bg-fuchsia-900/50 dark:hover:bg-fuchsia-900/70 dark:text-fuchsia-100 dark:border-fuchsia-700 shadow-xs ring-1 ring-fuchsia-400/40'
              : 'bg-fuchsia-50/70 hover:bg-fuchsia-100/90 text-fuchsia-900 hover:text-fuchsia-950 border-fuchsia-200 hover:border-fuchsia-300 dark:bg-fuchsia-950/30 dark:hover:bg-fuchsia-950/50 dark:text-fuchsia-200 dark:border-fuchsia-800'
          }`}
        >
          <CalendarDays className="h-4 w-4 text-fuchsia-600 dark:text-fuchsia-400" />
          <span>Lista de Aniversariantes</span>
        </Button>

        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setReportCategory('student_sizes')}
          className={`text-xs h-9 font-semibold flex items-center gap-2 border transition-colors ${
            reportCategory === 'student_sizes'
              ? 'bg-emerald-100/90 hover:bg-emerald-200/90 text-emerald-950 border-emerald-300 dark:bg-emerald-900/50 dark:hover:bg-emerald-900/70 dark:text-emerald-100 dark:border-emerald-700 shadow-xs ring-1 ring-emerald-400/40'
              : 'bg-sky-100/90 hover:bg-emerald-100/90 text-sky-950 hover:text-emerald-950 border-sky-200 hover:border-emerald-300 dark:bg-sky-950/40 dark:hover:bg-emerald-950/40 dark:text-sky-100 dark:hover:text-emerald-100 dark:border-sky-800 dark:hover:border-emerald-700'
          }`}
        >
          <Shirt className="h-4 w-4 text-sky-600 dark:text-sky-400" />
          <span>Tamanhos de Roupa e Calçado</span>
        </Button>

        {/* Relatório de Entregas da Sacolinha de Natal */}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setReportCategory('natal_sacolinha')}
          className={`text-xs h-9 font-semibold flex items-center gap-2 border transition-colors ${
            reportCategory === 'natal_sacolinha'
              ? 'bg-rose-100/90 hover:bg-rose-200/90 text-rose-950 border-rose-300 dark:bg-rose-900/50 dark:hover:bg-rose-900/70 dark:text-rose-100 dark:border-rose-700 shadow-xs ring-1 ring-rose-400/40'
              : 'bg-rose-50/70 hover:bg-rose-100/90 text-rose-900 hover:text-rose-950 border-rose-200 hover:border-rose-300 dark:bg-rose-950/30 dark:hover:bg-rose-950/50 dark:text-rose-200 dark:border-rose-800'
          }`}
        >
          <Gift className="h-4 w-4 text-rose-600 dark:text-rose-400" />
          <span>Entregas da Sacolinha de Natal</span>
        </Button>

        {/* Relatório de Logs de Exclusão: EXCLUSIVO para Administrador */}
        {isAdmin && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setReportCategory('deletion_logs')}
            className={`text-xs h-9 font-semibold flex items-center gap-2 border transition-colors ${
              reportCategory === 'deletion_logs'
                ? 'bg-rose-100/90 hover:bg-rose-200/90 text-rose-950 border-rose-300 dark:bg-rose-900/50 dark:hover:bg-rose-900/70 dark:text-rose-100 dark:border-rose-700 shadow-xs ring-1 ring-rose-400/40'
                : 'bg-rose-50/70 hover:bg-rose-100/90 text-rose-900 hover:text-rose-950 border-rose-200 hover:border-rose-300 dark:bg-rose-950/30 dark:hover:bg-rose-950/50 dark:text-rose-200 dark:border-rose-800'
            }`}
          >
            <ShieldAlert className="h-4 w-4 text-rose-600 dark:text-rose-400" />
            <span>Logs de Exclusão (Admin)</span>
          </Button>
        )}
      </div>

      {/* ========================================================
          FILTROS PRINCIPAIS: SALA E CRITÉRIOS (oculto na impressão e oculto quando em Logs)
          ======================================================== */}
      {reportCategory !== 'deletion_logs' && (
        <Card className="print:hidden border-sky-100 dark:border-sky-950 shadow-sm">
          <CardHeader className="p-3.5 sm:p-4 pb-2 border-b">
            <CardTitle className="text-xs sm:text-sm font-bold flex items-center gap-2 text-slate-800 dark:text-slate-200">
              <Filter className="h-4 w-4 text-sky-600" /> Filtros do Relatório
            </CardTitle>
            <CardDescription className="text-xs">
              {reportCategory === 'attendance'
                ? 'Selecione a sala e a janela de datas que deseja consolidar.'
                : reportCategory === 'students_birthday'
                  ? 'Filtre pela turma/sala desejada ou veja todas as salas agrupadas com as datas de nascimento e aniversário.'
                  : reportCategory === 'natal_sacolinha'
                    ? 'Selecione o ano letivo para ver as entregas da sacolinha daquele ano.'
                    : reportCategory === 'birthdays_list'
                      ? 'Escolha o mês do aniversário. Marque "Incluir responsáveis" para listar também os responsáveis (apenas os que têm data de nascimento).'
                      : 'Selecione a turma/sala e filtre alunos com dados completos ou com informações faltantes de roupa e calçado.'}
            </CardDescription>
          </CardHeader>

          <CardContent className="p-3.5 sm:p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* 0. Ano Letivo (Sacolinha de Natal) */}
            {reportCategory === 'natal_sacolinha' && (
              <div className="space-y-1">
                <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Ano Letivo
                </Label>
                <Select
                  value={selectedNatalYear ? String(selectedNatalYear) : 'ALL'}
                  onValueChange={(val) => setSelectedNatalYear(val === 'ALL' ? null : Number(val))}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="Selecione o ano" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL" className="text-xs font-bold text-sky-700">
                      Todos os Anos
                    </SelectItem>
                    {natalYears.map((y) => (
                      <SelectItem key={y} value={String(y)} className="text-xs">
                        {y}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* 1. Seleção de Sala (comum a todos os relatórios) */}
            <div className="space-y-1">
              <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Turma / Sala
              </Label>
              <Select
                value={selectedClassroom}
                onValueChange={(val) => setSelectedClassroom(val as ClassroomId | 'ALL')}
              >
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue placeholder="Selecione a sala" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL" className="text-xs font-bold text-sky-700">
                    Todas as Salas (A, B, C, D)
                  </SelectItem>
                  {classrooms.map((c) => (
                    <SelectItem key={c.id} value={c.id} className="text-xs">
                      {c.name} ({formatClassroomAgeRange(c.minAge, c.maxAge)})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* 2. Campo de busca por nome (comum a todos os relatórios) */}
            <div className="space-y-1">
              <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Buscar na Lista
              </Label>
              <div className="relative">
                <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder="Buscar por nome..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="h-9 pl-8 text-xs"
                />
              </div>
            </div>

            {/* Filtros específicos de Frequência (período/datas) */}
            {reportCategory === 'attendance' && (
              <>
                <div className="space-y-1">
                  <Label
                    htmlFor="report-year-select"
                    className="text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Ano Letivo
                  </Label>
                  <Select
                    value={reportYearEffective ? String(reportYearEffective) : ''}
                    onValueChange={(val) => {
                      const y = Number(val)
                      if (!Number.isNaN(y)) setReportYear(y)
                    }}
                  >
                    <SelectTrigger id="report-year-select" className="h-9 text-xs">
                      <SelectValue placeholder="Selecione o ano" />
                    </SelectTrigger>
                    <SelectContent>
                      {reportYears.map((y) => (
                        <SelectItem key={y} value={String(y)} className="text-xs">
                          {y}
                          {y === schoolYear.year ? ' (ativo)' : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Tipo de Período
                  </Label>
                  <Select
                    value={periodType}
                    onValueChange={(val) => setPeriodType(val as 'all' | 'month' | 'custom')}
                  >
                    <SelectTrigger className="h-9 text-xs">
                      <SelectValue placeholder="Tipo de período" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all" className="text-xs">
                        Ano Completo (
                        {reportYearEffective ?? (academicLoading ? '...' : schoolYear.year)})
                      </SelectItem>
                      <SelectItem value="month" className="text-xs">
                        Mês Específico
                      </SelectItem>
                      <SelectItem value="custom" className="text-xs">
                        Intervalo de Datas Personalizado
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {periodType === 'month' && (
                  <div className="space-y-1">
                    <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Mês de Referência
                    </Label>
                    <Select
                      value={String(selectedMonth)}
                      onValueChange={(val) => setSelectedMonth(Number(val))}
                    >
                      <SelectTrigger className="h-9 text-xs">
                        <SelectValue placeholder="Selecione o mês" />
                      </SelectTrigger>
                      <SelectContent>
                        {MONTH_NAMES.map((m) => (
                          <SelectItem key={m.value} value={String(m.value)} className="text-xs">
                            {m.label} de{' '}
                            {reportYearEffective ?? (academicLoading ? '...' : schoolYear.year)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {periodType === 'custom' && (
                  <>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                          Data Inicial
                        </Label>
                        {startDate && (
                          <span className="text-[10px] text-sky-700 font-mono font-medium">
                            {formatDate(startDate)}
                          </span>
                        )}
                      </div>
                      <Input
                        type="date"
                        value={startDate}
                        onChange={(e) => setStartDate(e.target.value)}
                        className="h-9 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                          Data Final
                        </Label>
                        {endDate && (
                          <span className="text-[10px] text-sky-700 font-mono font-medium">
                            {formatDate(endDate)}
                          </span>
                        )}
                      </div>
                      <Input
                        type="date"
                        value={endDate}
                        onChange={(e) => setEndDate(e.target.value)}
                        className="h-9 text-xs"
                      />
                    </div>
                  </>
                )}

                {periodType === 'all' && (
                  <div className="space-y-1">
                    <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Calendário Letivo
                    </Label>
                    <div className="h-9 px-3 rounded-md border bg-slate-50 dark:bg-slate-900 flex items-center text-xs text-muted-foreground">
                      <CalendarDays className="h-3.5 w-3.5 mr-1.5 text-sky-600" />
                      Ano Letivo{' '}
                      {reportYearEffective ?? (academicLoading ? '...' : schoolYear.year)}
                    </div>
                  </div>
                )}
              </>
            )}

            {/* Filtros específicos de Tamanho (filtro de pendências) */}
            {reportCategory === 'student_sizes' && (
              <div className="space-y-1 sm:col-span-2">
                <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Filtro de Informações de Tamanho
                </Label>
                <Select
                  value={sizeMissingFilter}
                  onValueChange={(val) => setSizeMissingFilter(val as SizeMissingFilter)}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="Selecione a situação" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all" className="text-xs">
                      Todos os Alunos
                    </SelectItem>
                    <SelectItem value="missing_any" className="text-xs font-bold text-rose-700">
                      Sem Informação (Roupa OU Calçado)
                    </SelectItem>
                    <SelectItem value="missing_both" className="text-xs font-bold text-rose-800">
                      Sem Ambos (Sem Roupa E Sem Calçado)
                    </SelectItem>
                    <SelectItem value="missing_clothing" className="text-xs text-amber-800">
                      Apenas Sem Tamanho de Roupa
                    </SelectItem>
                    <SelectItem value="missing_shoe" className="text-xs text-amber-800">
                      Apenas Sem Tamanho de Calçado
                    </SelectItem>
                    <SelectItem value="complete" className="text-xs text-emerald-700">
                      Tamanhos Completos (Ambos Preenchidos)
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* Filtros específicos da Lista de Aniversariantes */}
            {reportCategory === 'birthdays_list' && (
              <>
                <fieldset className="space-y-1">
                  <legend className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Mês do Aniversário
                  </legend>
                  <div className="flex flex-wrap gap-1.5">
                    {MONTH_NAMES_FULL.map((m) => {
                      const n = Number(m.value)
                      const active = birthdayMonths.includes(n)
                      return (
                        <Button
                          key={m.value}
                          type="button"
                          size="sm"
                          variant={active ? 'default' : 'outline'}
                          aria-pressed={active}
                          onClick={() =>
                            setBirthdayMonths((prev) =>
                              prev.includes(n) ? prev.filter((x) => x !== n) : [...prev, n],
                            )
                          }
                          className="h-8 text-xs px-2.5"
                        >
                          {m.label}
                        </Button>
                      )
                    })}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-8 text-xs px-2.5 font-bold text-fuchsia-700"
                      onClick={() => setBirthdayMonths([])}
                      disabled={birthdayMonths.length === 0}
                    >
                      Limpar (ano completo)
                    </Button>
                  </div>
                  <p className="text-[10px] text-muted-foreground">
                    Marque um ou mais meses. Nenhum marcado = todos os meses.
                  </p>
                </fieldset>

                <div className="space-y-1">
                  <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Incluir na Lista
                  </Label>
                  <div className="h-9 px-3 rounded-md border bg-slate-50 dark:bg-slate-900 flex items-center gap-2">
                    <Checkbox
                      id="birthdays-include-guardians-filter"
                      checked={includeGuardians}
                      onCheckedChange={(checked) => setIncludeGuardians(checked === true)}
                    />
                    <Label
                      htmlFor="birthdays-include-guardians-filter"
                      className="text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                    >
                      Incluir responsáveis
                    </Label>
                  </div>
                </div>
              </>
            )}

            {/* Indicativo rápido para Aniversariantes */}
            {reportCategory === 'students_birthday' && (
              <div className="space-y-1 sm:col-span-2">
                <Label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Mês Corrente
                </Label>
                <div className="h-9 px-3 rounded-md border bg-slate-50 dark:bg-slate-900 flex items-center text-xs text-muted-foreground">
                  <Cake className="h-3.5 w-3.5 mr-1.5 text-pink-600" />
                  Data de Nascimento em padrão brasileiro (dd/mm/aaaa) com destaque mensal
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* ========================================================
          CONTEÚDO DO RELATÓRIO SELECIONADO
          ======================================================== */}

      {/* --------------------------------------------------------
          TIPO 1: RELATÓRIO DE FREQUÊNCIA
          -------------------------------------------------------- */}
      {reportCategory === 'attendance' && (
        <div className="space-y-6">
          {/* Cards de Resumo e Indicadores Rápidos */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <Card className="p-3 sm:p-4 bg-white dark:bg-slate-900 border-slate-200">
              <p className="text-[11px] font-semibold text-muted-foreground uppercase">
                Aulas Letivas
              </p>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-2xl font-bold text-slate-900 dark:text-slate-100">
                  {reportData.totalActiveLessons}
                </span>
                <span className="text-xs text-sky-600 font-medium">no período</span>
              </div>
              <p className="text-[10px] text-muted-foreground mt-1">
                (Aulas canceladas desconsideradas)
              </p>
            </Card>

            <Card className="p-3 sm:p-4 bg-white dark:bg-slate-900 border-slate-200">
              <p className="text-[11px] font-semibold text-emerald-700 uppercase">
                Presenças Registradas
              </p>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-2xl font-bold text-emerald-600">
                  {reportData.totalPresentCount}
                </span>
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
              </div>
              <p className="text-[10px] text-muted-foreground mt-1">Total de presenças</p>
            </Card>

            <Card className="p-3 sm:p-4 bg-white dark:bg-slate-900 border-slate-200">
              <p className="text-[11px] font-semibold text-rose-700 uppercase">
                Ausências Não Justificadas
              </p>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-2xl font-bold text-rose-600">
                  {reportData.totalAbsentCount}
                </span>
                <XCircle className="h-4 w-4 text-rose-500" />
              </div>
              <p className="text-[10px] text-muted-foreground mt-1">Faltas sem aviso</p>
            </Card>

            <Card className="p-3 sm:p-4 bg-white dark:bg-slate-900 border-slate-200">
              <p className="text-[11px] font-semibold text-amber-700 uppercase">
                Faltas Justificadas
              </p>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-2xl font-bold text-amber-600">
                  {reportData.totalJustifiedCount}
                </span>
                <HelpCircle className="h-4 w-4 text-amber-500" />
              </div>
              <p className="text-[10px] text-muted-foreground mt-1">Com motivo registrado</p>
            </Card>

            <Card className="p-3 sm:p-4 bg-gradient-to-br from-indigo-50 to-sky-50 dark:from-indigo-950/40 dark:to-sky-950/40 border-indigo-200 dark:border-indigo-900 col-span-2 lg:col-span-1">
              <p className="text-[11px] font-bold text-indigo-800 dark:text-indigo-300 uppercase">
                Frequência Média
              </p>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-2xl font-extrabold text-indigo-700 dark:text-indigo-300">
                  {reportData.overallAverageRate}%
                </span>
                <TrendingUp className="h-4 w-4 text-indigo-600" />
              </div>
              <p className="text-[10px] text-indigo-600/90 dark:text-indigo-400 mt-1">
                {reportData.lowAttendanceCount > 0 ? (
                  <span className="font-semibold text-rose-600 dark:text-rose-400">
                    {reportData.lowAttendanceCount} criança(s) em alerta
                  </span>
                ) : (
                  'Turma com bom engajamento'
                )}
              </p>
            </Card>
          </div>

          {/* Sábado Crítico com mais ausências (Destaque visual) */}
          {reportData.criticalSaturday && (
            <div className="p-3 sm:p-4 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/60 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 text-xs">
              <div className="flex items-center space-x-2.5">
                <div className="p-2 rounded-lg bg-amber-100 text-amber-800 shrink-0">
                  <AlertTriangle className="h-4 w-4" />
                </div>
                <div>
                  <p className="font-bold text-amber-950 dark:text-amber-200">
                    Sábado com Maior Taxa de Faltas no Período
                  </p>
                  <p className="text-amber-800 dark:text-amber-300">
                    Aula #{reportData.criticalSaturday.sessionNumber} em{' '}
                    <strong>{formatDate(reportData.criticalSaturday.date)}</strong> — Tema:{' '}
                    <em>{reportData.criticalSaturday.centralTheme}</em>
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 font-medium shrink-0">
                <Badge
                  variant="outline"
                  className="bg-white border-amber-300 text-amber-900 text-xs"
                >
                  {reportData.criticalSaturday.absents} falta(s) +{' '}
                  {reportData.criticalSaturday.justified} justificada(s)
                </Badge>
                <Badge className="bg-amber-600 text-white text-xs">
                  {reportData.criticalSaturday.rate}% presença
                </Badge>
              </div>
            </div>
          )}

          {/* Abas de Visualização de Frequência: Por Criança / Por Aula */}
          <Tabs defaultValue="children" className="w-full">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b pb-3 print:hidden">
              <TabsList className="bg-slate-100 dark:bg-slate-800">
                <TabsTrigger value="children" className="text-xs flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5" />
                  Visão por Criança ({filteredChildSummaries.length})
                </TabsTrigger>
                <TabsTrigger value="lessons" className="text-xs flex items-center gap-1.5">
                  <Calendar className="h-3.5 w-3.5" />
                  Visão por Sábado / Aula ({reportData.lessonSummaries.length})
                </TabsTrigger>
              </TabsList>

              {/* Indicador do ano exibido (evita confundir com o ano ativo) */}
              <span
                aria-live="polite"
                className="text-xs font-semibold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 rounded-full px-2.5 py-1 inline-flex items-center gap-1.5"
              >
                <CalendarDays className="h-3.5 w-3.5" />
                Exibindo ano letivo{' '}
                {reportYearEffective ?? (academicLoading ? '...' : schoolYear.year)}
              </span>

              {/* Filtros rápidos da tabela de crianças */}
              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  type="button"
                  variant={onlyLowAttendance ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setOnlyLowAttendance(!onlyLowAttendance)}
                  className={`h-8 text-xs font-semibold ${
                    onlyLowAttendance
                      ? 'bg-rose-600 hover:bg-rose-700 text-white'
                      : 'text-rose-700 border-rose-200 hover:bg-rose-50'
                  }`}
                >
                  <AlertTriangle className="h-3.5 w-3.5 mr-1" />
                  Apenas Frequência Baixa (&lt;70% ou faltas consecutivas)
                </Button>
              </div>
            </div>

            {/* ABA 1: VISÃO POR CRIANÇA */}
            <TabsContent value="children" className="space-y-4 pt-3">
              <Card className="border shadow-xs overflow-hidden">
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader className="bg-slate-50 dark:bg-slate-900 text-xs">
                      <TableRow>
                        <SortableTableHead
                          columnKey="childName"
                          currentSortKey={childrenSortKey}
                          currentDirection={childrenSortDir}
                          onSort={handleChildrenSort}
                        >
                          Criança
                        </SortableTableHead>
                        <SortableTableHead
                          columnKey="classroom"
                          currentSortKey={childrenSortKey}
                          currentDirection={childrenSortDir}
                          onSort={handleChildrenSort}
                        >
                          Sala
                        </SortableTableHead>
                        <SortableTableHead
                          columnKey="totalLessons"
                          currentSortKey={childrenSortKey}
                          currentDirection={childrenSortDir}
                          onSort={handleChildrenSort}
                          align="center"
                        >
                          Total Aulas
                        </SortableTableHead>
                        <SortableTableHead
                          columnKey="presents"
                          currentSortKey={childrenSortKey}
                          currentDirection={childrenSortDir}
                          onSort={handleChildrenSort}
                          align="center"
                          className="text-emerald-700 dark:text-emerald-400"
                        >
                          Presenças
                        </SortableTableHead>
                        <SortableTableHead
                          columnKey="absents"
                          currentSortKey={childrenSortKey}
                          currentDirection={childrenSortDir}
                          onSort={handleChildrenSort}
                          align="center"
                          className="text-rose-700 dark:text-rose-400"
                        >
                          Ausências
                        </SortableTableHead>
                        <SortableTableHead
                          columnKey="justified"
                          currentSortKey={childrenSortKey}
                          currentDirection={childrenSortDir}
                          onSort={handleChildrenSort}
                          align="center"
                          className="text-amber-700 dark:text-amber-400"
                        >
                          Justificadas
                        </SortableTableHead>
                        <SortableTableHead
                          columnKey="percentage"
                          currentSortKey={childrenSortKey}
                          currentDirection={childrenSortDir}
                          onSort={handleChildrenSort}
                          align="center"
                        >
                          Frequência
                        </SortableTableHead>
                        <SortableTableHead
                          columnKey="isLowAttendance"
                          currentSortKey={childrenSortKey}
                          currentDirection={childrenSortDir}
                          onSort={handleChildrenSort}
                        >
                          Situação / Alerta
                        </SortableTableHead>
                        <TableHead className="text-right font-bold text-slate-800 dark:text-slate-200 print:hidden">
                          Ações
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="text-xs">
                      {filteredChildSummaries.map((child) => {
                        const badge = getClassroomBadge(child.classroom, classrooms)
                        const isCritical = child.isLowAttendance

                        return (
                          <TableRow
                            key={child.childId}
                            className={`transition-colors ${
                              isCritical
                                ? 'bg-rose-50/40 dark:bg-rose-950/20 border-l-4 border-l-rose-500'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-900/50'
                            }`}
                          >
                            <TableCell className="font-semibold text-slate-900 dark:text-slate-100">
                              <div className="flex items-center space-x-2.5">
                                <div className="h-8 w-8 rounded-full overflow-hidden bg-slate-200 border shrink-0">
                                  {child.photoUrl ? (
                                    <img
                                      src={child.photoUrl}
                                      alt={child.childName}
                                      loading="lazy"
                                      decoding="async"
                                      width={32}
                                      height={32}
                                      className="h-full w-full object-cover"
                                    />
                                  ) : (
                                    <div className="h-full w-full flex items-center justify-center font-bold text-slate-600 text-[10px]">
                                      {child.childName.slice(0, 2).toUpperCase()}
                                    </div>
                                  )}
                                </div>
                                <span className="font-bold">{child.childName}</span>
                              </div>
                            </TableCell>

                            <TableCell>
                              <Badge
                                variant="outline"
                                className={`text-[10px] font-semibold border ${badge.color}`}
                              >
                                {badge.name}
                              </Badge>
                            </TableCell>

                            <TableCell className="text-center font-semibold">
                              {child.totalLessons}
                            </TableCell>

                            <TableCell className="text-center font-bold text-emerald-600">
                              {child.presents}
                            </TableCell>

                            <TableCell className="text-center font-bold text-rose-600">
                              {child.absents}
                            </TableCell>

                            <TableCell className="text-center font-bold text-amber-600">
                              {child.justified}
                            </TableCell>

                            <TableCell className="text-center">
                              <div className="flex items-center justify-center space-x-1.5">
                                <span
                                  className={`font-extrabold text-xs ${
                                    child.percentage >= 85
                                      ? 'text-emerald-700'
                                      : child.percentage >= 70
                                        ? 'text-sky-700'
                                        : 'text-rose-700 font-black'
                                  }`}
                                >
                                  {child.percentage}%
                                </span>
                              </div>
                            </TableCell>

                            <TableCell>
                              {child.isLowAttendance ? (
                                <div className="flex items-center gap-1.5 text-rose-700 dark:text-rose-400 font-semibold text-[11px]">
                                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                  <span>{child.warningReason || 'Frequência Baixa (< 70%)'}</span>
                                </div>
                              ) : (
                                <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 text-[11px] font-medium">
                                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                                  <span>Frequência Regular</span>
                                </div>
                              )}
                            </TableCell>

                            <TableCell className="text-right print:hidden">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => openChildDetails(child)}
                                className="h-7 text-xs px-2 text-sky-700 hover:text-sky-900 hover:bg-sky-50"
                                title="Ver histórico detalhado por aula"
                              >
                                <Eye className="h-3.5 w-3.5 mr-1" />
                                Detalhes
                              </Button>
                            </TableCell>
                          </TableRow>
                        )
                      })}

                      {filteredChildSummaries.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={9} className="text-center py-8 text-muted-foreground">
                            Nenhuma criança encontrada para os filtros aplicados.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
              </Card>
            </TabsContent>

            {/* ABA 2: VISÃO POR AULA / SÁBADO LETIVO */}
            <TabsContent value="lessons" className="space-y-4 pt-3">
              <Card className="border shadow-xs overflow-hidden">
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader className="bg-slate-50 dark:bg-slate-900 text-xs">
                      <TableRow>
                        <SortableTableHead
                          columnKey="date"
                          currentSortKey={lessonsSortKey}
                          currentDirection={lessonsSortDir}
                          onSort={handleLessonsSort}
                        >
                          Sábado / Aula
                        </SortableTableHead>
                        <SortableTableHead
                          columnKey="isCanceled"
                          currentSortKey={lessonsSortKey}
                          currentDirection={lessonsSortDir}
                          onSort={handleLessonsSort}
                          align="center"
                        >
                          Status
                        </SortableTableHead>
                        <SortableTableHead
                          columnKey="presents"
                          currentSortKey={lessonsSortKey}
                          currentDirection={lessonsSortDir}
                          onSort={handleLessonsSort}
                          align="center"
                          className="text-emerald-700 dark:text-emerald-400"
                        >
                          Presenças
                        </SortableTableHead>
                        <SortableTableHead
                          columnKey="absents"
                          currentSortKey={lessonsSortKey}
                          currentDirection={lessonsSortDir}
                          onSort={handleLessonsSort}
                          align="center"
                          className="text-rose-700 dark:text-rose-400"
                        >
                          Ausências
                        </SortableTableHead>
                        <SortableTableHead
                          columnKey="justified"
                          currentSortKey={lessonsSortKey}
                          currentDirection={lessonsSortDir}
                          onSort={handleLessonsSort}
                          align="center"
                          className="text-amber-700 dark:text-amber-400"
                        >
                          Justificadas
                        </SortableTableHead>
                        <SortableTableHead
                          columnKey="rate"
                          currentSortKey={lessonsSortKey}
                          currentDirection={lessonsSortDir}
                          onSort={handleLessonsSort}
                          align="center"
                        >
                          Taxa de Presença
                        </SortableTableHead>
                        <SortableTableHead
                          columnKey="isHighestAbsenceRate"
                          currentSortKey={lessonsSortKey}
                          currentDirection={lessonsSortDir}
                          onSort={handleLessonsSort}
                        >
                          Observação do Sábado
                        </SortableTableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="text-xs">
                      {sortedLessonSummaries.map((lesson) => {
                        const isCanceled = lesson.isCanceled
                        const isCritical = lesson.isHighestAbsenceRate && !isCanceled

                        return (
                          <TableRow
                            key={lesson.lessonId}
                            className={`transition-colors ${
                              isCanceled
                                ? 'bg-slate-100/60 dark:bg-slate-900/60 text-muted-foreground line-through-text'
                                : isCritical
                                  ? 'bg-amber-50/50 dark:bg-amber-950/20 border-l-4 border-l-amber-500'
                                  : 'hover:bg-slate-50 dark:hover:bg-slate-900/50'
                            }`}
                          >
                            <TableCell className="font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                              <div>
                                <span className="font-bold">{formatDate(lesson.date)}</span>
                                {lesson.sessionNumber && (
                                  <p className="text-[11px] text-muted-foreground">
                                    Aula #{lesson.sessionNumber}
                                  </p>
                                )}
                              </div>
                            </TableCell>

                            <TableCell className="text-center">
                              {isCanceled ? (
                                <Badge
                                  variant="outline"
                                  className="text-[10px] border-slate-300 text-slate-600 bg-slate-100"
                                >
                                  <Ban className="h-3 w-3 mr-1" /> Cancelada
                                </Badge>
                              ) : launchedLessonIds.has(lesson.lessonId) ? (
                                <Badge
                                  variant="outline"
                                  className="text-[10px] border-emerald-300 text-emerald-800 bg-emerald-50"
                                >
                                  Realizada
                                </Badge>
                              ) : (
                                <Badge
                                  variant="outline"
                                  className="text-[10px] border-sky-300 text-sky-800 bg-sky-50 dark:border-sky-700 dark:text-sky-300 dark:bg-sky-950/40"
                                >
                                  Agendada
                                </Badge>
                              )}
                            </TableCell>

                            <TableCell className="text-center font-bold text-emerald-600">
                              {isCanceled ? '—' : lesson.presents}
                            </TableCell>

                            <TableCell className="text-center font-bold text-rose-600">
                              {isCanceled ? '—' : lesson.absents}
                            </TableCell>

                            <TableCell className="text-center font-bold text-amber-600">
                              {isCanceled ? '—' : lesson.justified}
                            </TableCell>

                            <TableCell className="text-center">
                              {isCanceled ? (
                                <span className="text-muted-foreground">—</span>
                              ) : (
                                <span
                                  className={`font-extrabold ${
                                    lesson.rate >= 80
                                      ? 'text-emerald-700'
                                      : lesson.rate >= 60
                                        ? 'text-sky-700'
                                        : 'text-rose-700'
                                  }`}
                                >
                                  {lesson.rate}%
                                </span>
                              )}
                            </TableCell>

                            <TableCell>
                              {isCanceled ? (
                                <span className="text-xs text-rose-700 dark:text-rose-400 font-medium">
                                  Motivo: {lesson.cancelReason || 'Cancelada no calendário'}
                                </span>
                              ) : isCritical ? (
                                <span className="inline-flex items-center gap-1 text-xs text-amber-800 dark:text-amber-300 font-semibold bg-amber-100 dark:bg-amber-950/60 px-2 py-0.5 rounded-md border border-amber-300">
                                  <AlertTriangle className="h-3 w-3" /> Sábado com mais faltas no
                                  período
                                </span>
                              ) : (
                                <span className="text-xs text-muted-foreground">Normal</span>
                              )}
                            </TableCell>
                          </TableRow>
                        )
                      })}

                      {sortedLessonSummaries.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                            Nenhuma aula cadastrada para o período selecionado.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
              </Card>
            </TabsContent>
          </Tabs>
        </div>
      )}

      {/* --------------------------------------------------------
          TIPO 2: RELATÓRIO DE ALUNOS POR SALA (COM ANIVERSÁRIO)
          -------------------------------------------------------- */}
      {reportCategory === 'students_birthday' && (
        <StudentsByClassroomReport
          students={studentsByClassroomData}
          selectedClassroom={selectedClassroom}
          classrooms={classrooms}
          searchQuery={searchQuery}
        />
      )}

      {/* --------------------------------------------------------
          TIPO 3: RELATÓRIO DE TAMANHOS DE ROUPA E CALÇADO
          -------------------------------------------------------- */}
      {reportCategory === 'student_sizes' && (
        <StudentSizesReport
          students={studentSizesData}
          selectedClassroom={selectedClassroom}
          classrooms={classrooms}
          searchQuery={searchQuery}
          missingFilter={sizeMissingFilter}
          onMissingFilterChange={setSizeMissingFilter}
        />
      )}

      {/* --------------------------------------------------------
          TIPO 3.5: LISTA DE ANIVERSARIANTES
          -------------------------------------------------------- */}
      {reportCategory === 'birthdays_list' && (
        <BirthdaysListReport
          students={birthdaysData}
          selectedMonths={birthdayMonths}
          includeGuardians={includeGuardians}
          onIncludeGuardiansChange={setIncludeGuardians}
          selectedClassroom={selectedClassroom}
          classrooms={classrooms}
          searchQuery={searchQuery}
        />
      )}

      {/* --------------------------------------------------------
          TIPO 4: RELATÓRIO DE LOGS DE EXCLUSÃO (SOMENTE ADMINISTRADOR)
          -------------------------------------------------------- */}
      {reportCategory === 'deletion_logs' && isAdmin && <DeletionLogsReport />}

      {/* --------------------------------------------------------
          TIPO 5: ENTREGAS DA SACOLINHA DE NATAL
          -------------------------------------------------------- */}
      {reportCategory === 'natal_sacolinha' && (
        <NatalSacolinhaReport
          entregas={natalFiltered}
          familyNameById={natalFamilyNameById}
          guardianNameByFamilyId={natalGuardianNameByFamilyId}
          loading={natalLoading}
        />
      )}

      {/* ========================================================
          RODAPÉ DE IMPRESSÃO LIMPO COM ASSINATURA INSTITUCIONAL
          ======================================================== */}
      <div className="hidden print:block mt-8 pt-6 border-t border-slate-300 text-xs">
        <div className="flex justify-between items-end">
          <div className="space-y-1">
            <p className="font-bold text-slate-800">CEP-Coligação Espírita Progressista</p>
            <p className="text-slate-600">Secretaria Pedagógica • Sistema Infanto-CEP</p>
            <p className="text-[10px] text-slate-500">
              Relatório gerado automaticamente para arquivo, controle e atendimento às famílias.
            </p>
          </div>
          <div className="text-center border-t border-slate-400 w-56 pt-2">
            <p className="font-semibold text-slate-800">Coordenação / Dirigente</p>
            <p className="text-[10px] text-slate-500">Assinatura do Responsável</p>
          </div>
        </div>
      </div>

      {/* Modal de Detalhes da Criança (Usado no relatório de Frequência) */}
      <ChildAttendanceDetailModal
        summary={selectedChildForModal}
        open={detailModalOpen}
        onOpenChange={setDetailModalOpen}
      />
    </div>
  )
}
