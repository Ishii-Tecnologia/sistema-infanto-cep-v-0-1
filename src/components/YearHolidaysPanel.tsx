import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Calendar,
  Plus,
  X,
  RefreshCw,
  Copy,
  AlertCircle,
  Pencil,
  AlertTriangle,
} from 'lucide-react'
import { useToast } from '@/hooks/use-toast'
import { useAuth } from '@/contexts/AuthContext'
import { useAcademic, SchoolYearConfig, RecessSaturday } from '@/contexts/AcademicContext'
import { formatDate } from '@/lib/academic'
import { syncOrRegenerateCalendar } from '@/services/calendarGenerator'
import { schoolYearService } from '@/services/schoolYear'
import { auditLogService } from '@/services/auditLogs'
import { AnoLetivo, SabadoLetivo, JanelaFeriado, Lesson } from '@/types'
import { DatePickerBR } from '@/components/DatePickerBR'
import pb from '@/lib/pocketbase/client'
import { isAuthExpiredError, getFriendlySyncErrorMessage } from '@/lib/pocketbase/errors'
import {
  groupJanelas,
  nextDay,
  toIsoDay,
  JanelaGroup,
  eachDayInclusive,
} from '@/services/janelaGrouping'
import { getLastSaturdayOfNovember } from '@/services/calendarGenerator'
import { withRetry } from '@/services/lessonsDateRotation'

/**
 * Deriva o tipo de sabado_letivo a partir do nome da janela de feriado
 * (mesmas palavras-chave usadas em calendarGenerator.generateAllSaturdaysBetween).
 */
function tipoFromJanelaNome(nome: string): 'feriado' | 'recesso' | 'evento' {
  const nameLower = (nome || '').toLowerCase()
  if (
    nameLower.includes('bingo') ||
    nameLower.includes('festa') ||
    nameLower.includes('evento') ||
    nameLower.includes('confraterniza') ||
    nameLower.includes('feira') ||
    nameLower.includes('mostra') ||
    nameLower.includes('noite')
  ) {
    return 'evento'
  }
  if (
    nameLower.includes('feriado') ||
    nameLower.includes('páscoa') ||
    nameLower.includes('pascoa') ||
    nameLower.includes('tiradentes') ||
    nameLower.includes('independência') ||
    nameLower.includes('independencia') ||
    nameLower.includes('aparecida') ||
    nameLower.includes('finados') ||
    nameLower.includes('república') ||
    nameLower.includes('republica') ||
    nameLower.includes('trabalho') ||
    nameLower.includes('carnaval') ||
    nameLower.includes('corpus') ||
    nameLower.includes('zumbi') ||
    nameLower.includes('consciência') ||
    nameLower.includes('consciencia')
  ) {
    return 'feriado'
  }
  return 'recesso'
}

/**
 * Painel "Ano Letivo e Janelas de Feriados" — fonte única de verdade do
 * calendário. Antes vivia na página de Configurações (/configuracoes) e foi
 * movido para dentro do modal/página "Calendário e Matriz Pedagógica"
 * (/calendario), mantendo exatamente a mesma funcionalidade e a mesma
 * restrição de acesso (apenas Admin e Dirigente editam; demais papéis
 * visualizam somente leitura).
 */
export default function YearHolidaysPanel({
  onDataChanged,
  readOnly: readOnlyProp = false,
}: {
  onDataChanged?: () => void
  /** Força modo somente leitura (ex.: quando embutido em outro modal); papéis sem permissão já são tratados internamente */
  readOnly?: boolean
}) {
  const { toast } = useToast()
  const navigate = useNavigate()
  const { user: currentUser } = useAuth()
  const {
    schoolYear,
    activeAnoLetivo,
    anosLetivos,
    recessSaturdays: academicRecesses,
    reloadSettings,
    saveSchoolYearAndRecesses,
  } = useAcademic()

  // Edição de Ano Letivo e Feriados (Fonte Única de Verdade)
  const [selectedYearNum, setSelectedYearNum] = useState<number>(schoolYear.year || 2026)
  const [selectedAnoLetivoRecord, setSelectedAnoLetivoRecord] = useState<AnoLetivo | null>(
    activeAnoLetivo,
  )
  const [yearForm, setYearForm] = useState<SchoolYearConfig>(schoolYear)
  const [recessList, setRecessList] = useState<RecessSaturday[]>(academicRecesses)
  const [sabadosDoAno, setSabadosDoAno] = useState<SabadoLetivo[]>([])
  const [janelasDoAno, setJanelasDoAno] = useState<JanelaFeriado[]>([])
  const [newRecessDate, setNewRecessDate] = useState('')
  const [newRecessName, setNewRecessName] = useState('')
  const [savingYear, setSavingYear] = useState(false)
  const [syncingCalendar, setSyncingCalendar] = useState(false)
  const [replicating, setReplicating] = useState(false)

  // Modal de Alteração de Janela de Feriado / Recesso
  const [editJanelaModalOpen, setEditJanelaModalOpen] = useState(false)
  const [editingJanelaId, setEditingJanelaId] = useState<string | null>(null)
  const [editingJanelaIndex, setEditingJanelaIndex] = useState<number | null>(null)
  /** IDs das janelas (janela_feriado) que compõem o grupo/faixa em edição */
  const [editingGroupJanelaIds, setEditingGroupJanelaIds] = useState<string[]>([])
  /** Grupo/faixa completo em edição (pode conter várias janelas, uma por sábado) */
  const [editingGroup, setEditingGroup] = useState<JanelaGroup | null>(null)
  const [editJanelaNome, setEditJanelaNome] = useState('')
  const [editJanelaStart, setEditJanelaStart] = useState('')
  const [editJanelaEnd, setEditJanelaEnd] = useState('')
  const [savingEditJanela, setSavingEditJanela] = useState(false)

  // Modal de Confirmação de Exclusão de Janela de Feriado / Recesso
  const [deleteRecessModalOpen, setDeleteRecessModalOpen] = useState(false)
  const [recessToDeleteIndex, setRecessToDeleteIndex] = useState<number | null>(null)
  /** Grupo/faixa completo marcado para exclusão — pode conter várias janelas (uma por sábado) */
  const [recessToDeleteGroup, setRecessToDeleteGroup] = useState<JanelaGroup | null>(null)
  const [deletingRecess, setDeletingRecess] = useState(false)

  // Guarda de permissão para Admin e Dirigente
  const canManage = currentUser?.role === 'admin' || currentUser?.role === 'dirigente'

  // Auxiliar e outros papéis visualizam o painel apenas para consulta
  const readOnly = !canManage || readOnlyProp

  // Notifica o pai (Calendário) para recarregar os sábados/aulas do ano
  const notifyDataChanged = () => {
    try {
      onDataChanged?.()
    } catch {
      /* non-fatal */
    }
  }

  // Modal para criar novo ano letivo
  const [newYearModalOpen, setNewYearModalOpen] = useState(false)
  const [newYearInput, setNewYearInput] = useState<number>(new Date().getFullYear() + 1)

  useEffect(() => {
    if (activeAnoLetivo) {
      setSelectedYearNum(activeAnoLetivo.ano)
      setSelectedAnoLetivoRecord(activeAnoLetivo)
    } else if (schoolYear.year) {
      setSelectedYearNum(schoolYear.year)
    }
  }, [activeAnoLetivo, schoolYear.year])

  // Quando selectedYearNum muda, busca o registro correspondente da coleção ano_letivo
  // Se o ano selecionado não tiver registros, campos aparecem VAZIOS com placeholder (nunca herdar silenciosamente)
  useEffect(() => {
    let active = true

    async function fetchYearDetails() {
      if (!selectedYearNum) return
      try {
        const found = await schoolYearService.getByAno(selectedYearNum)
        if (!active) return

        if (found) {
          setSelectedAnoLetivoRecord(found)
          setYearForm({
            year: found.ano,
            startDate: found.data_inicio ? found.data_inicio.split('T')[0] : '',
            endDate: found.data_fim ? found.data_fim.split('T')[0] : '',
            ageBaseDate: found.age_base_date
              ? found.age_base_date.split('T')[0]
              : `${found.ano}-03-01`,
            winterBreakStart: found.winter_break_start
              ? found.winter_break_start.split('T')[0]
              : '',
            winterBreakEnd: found.winter_break_end ? found.winter_break_end.split('T')[0] : '',
          })

          const [sabs, jans] = await Promise.all([
            schoolYearService.getSabados(found.id),
            schoolYearService.getJanelas(found.id),
          ])
          if (!active) return
          setSabadosDoAno(sabs)
          setJanelasDoAno(jans)
          setRecessList(
            jans.map((j) => ({
              date: j.data_inicio.split('T')[0],
              name: j.nome,
            })),
          )
        } else {
          // Ano não cadastrado no banco: campos totalmente vazios com placeholder
          setSelectedAnoLetivoRecord(null)
          setYearForm({
            year: selectedYearNum,
            startDate: '',
            endDate: '',
            ageBaseDate: `${selectedYearNum}-03-01`,
            winterBreakStart: '',
            winterBreakEnd: '',
          })
          setSabadosDoAno([])
          setJanelasDoAno([])
          setRecessList([])
        }
      } catch (err) {
        console.warn('Erro ao buscar ano letivo selecionado:', err)
      }
    }

    fetchYearDetails()

    return () => {
      active = false
    }
  }, [selectedYearNum])

  const handleCreateNewYear = async () => {
    if (!newYearInput || newYearInput < 2000 || newYearInput > 2100) {
      toast({
        title: 'Ano inválido',
        description: 'Informe um ano de 4 dígitos válido.',
        variant: 'destructive',
      })
      return
    }

    try {
      // Verifica se já existe
      const existing = await schoolYearService.getByAno(newYearInput)
      if (existing) {
        toast({
          title: 'Ano já cadastrado',
          description: `O ano letivo ${newYearInput} já existe na lista.`,
        })
        setSelectedYearNum(newYearInput)
        setNewYearModalOpen(false)
        return
      }

      const created = await schoolYearService.create({
        ano: newYearInput,
        data_inicio: `${newYearInput}-03-01 00:00:00.000Z`,
        status: 'planejado',
        age_base_date: `${newYearInput}-03-01 00:00:00.000Z`,
      })

      toast({
        title: 'Ano criado!',
        description: `Ano letivo ${newYearInput} criado no Sistema Infanto-CEP.`,
      })

      setSelectedYearNum(newYearInput)
      setNewYearModalOpen(false)
      await reloadSettings()
      notifyDataChanged()
    } catch (err: unknown) {
      toast({
        title: 'Erro ao criar ano',
        description: getFriendlySyncErrorMessage(err, 'criação de ano letivo'),
        variant: 'destructive',
      })
    }
  }

  const handleReplicateFromPreviousYear = async () => {
    if (!selectedAnoLetivoRecord) {
      toast({
        title: 'Ano não salvo',
        description: 'Salve o ano letivo antes de replicar dados para ele.',
        variant: 'destructive',
      })
      return
    }

    // Busca o ano imediatamente anterior cadastrado
    const previousYears = anosLetivos.filter((a) => a.ano < selectedAnoLetivoRecord.ano)
    if (previousYears.length === 0) {
      toast({
        title: 'Nenhum ano anterior encontrado',
        description:
          'Não há um ano letivo anterior cadastrado para ser usado como base de replicação.',
        variant: 'destructive',
      })
      return
    }

    const sourceAno = previousYears[0] // o mais recente antes deste

    try {
      setReplicating(true)
      const res = await schoolYearService.replicateFromYear(
        sourceAno.id,
        selectedAnoLetivoRecord.id,
        selectedAnoLetivoRecord.ano,
      )

      const domDesloc = res.domingosDeslocados ?? 0
      const conflitosQtd = res.conflitosDetectados ?? 0
      const detalhesMsg = [
        `Clonados ${res.sabadosClonados} sábados e ${res.janelasClonadas} janelas de ${sourceAno.ano}.`,
        domDesloc > 0
          ? `${domDesloc} data(s) caíram em domingo e foram deslocadas para o sábado anterior.`
          : 'Nenhuma data caiu em domingo.',
        conflitosQtd > 0
          ? `${conflitosQtd} conflito(s) com feriados móveis sinalizados para revisão manual.`
          : 'Sem conflitos de feriados móveis.',
        'Todos os registros foram marcados com revisão pendente no Sistema Infanto-CEP.',
      ].join(' ')

      toast({
        title: 'Replicação concluída!',
        description: detalhesMsg,
      })

      // Refetch
      const [sabs, jans, updatedAno] = await Promise.all([
        schoolYearService.getSabados(selectedAnoLetivoRecord.id),
        schoolYearService.getJanelas(selectedAnoLetivoRecord.id),
        schoolYearService.getById(selectedAnoLetivoRecord.id),
      ])
      setSabadosDoAno(sabs)
      setJanelasDoAno(jans)
      setSelectedAnoLetivoRecord(updatedAno)
      setRecessList(
        jans.map((j) => ({
          date: j.data_inicio.split('T')[0],
          name: j.nome,
        })),
      )
      await reloadSettings()
    } catch (err: unknown) {
      toast({
        title: 'Erro na replicação',
        description: getFriendlySyncErrorMessage(err, 'replicação do ano letivo'),
        variant: 'destructive',
      })
    } finally {
      setReplicating(false)
    }
  }

  const handleSaveYearAndHolidays = async () => {
    try {
      setSavingYear(true)
      if (!yearForm.startDate) {
        toast({
          title: 'Data de início obrigatória',
          description: 'Preencha a data de início das aulas antes de salvar.',
          variant: 'destructive',
        })
        return
      }

      const targetYear = selectedYearNum || yearForm.year || new Date().getFullYear()
      const normalizedConfig: SchoolYearConfig = {
        ...yearForm,
        year: targetYear,
        ageBaseDate: yearForm.ageBaseDate || `${targetYear}-03-01`,
      }

      // Se houver recesso de meio de ano preenchido, assegura que seus sábados estejam na lista
      const updatedRecesses = [...recessList]
      if (normalizedConfig.winterBreakStart && normalizedConfig.winterBreakEnd) {
        const cleanStart = normalizedConfig.winterBreakStart.split('T')[0]
        const cleanEnd = normalizedConfig.winterBreakEnd.split('T')[0]
        const [sy, sm, sd] = cleanStart.split('-').map(Number)
        const [ey, em, ed] = cleanEnd.split('-').map(Number)
        if (sy && sm && sd && ey && em && ed) {
          const cur = new Date(Date.UTC(sy, sm - 1, sd, 12, 0, 0))
          const end = new Date(Date.UTC(ey, em - 1, ed, 12, 0, 0))
          while (cur <= end) {
            if (cur.getUTCDay() === 6) {
              const y = cur.getUTCFullYear()
              const m = String(cur.getUTCMonth() + 1).padStart(2, '0')
              const d = String(cur.getUTCDate()).padStart(2, '0')
              const dateStr = `${y}-${m}-${d}`
              if (!updatedRecesses.some((r) => r.date === dateStr)) {
                updatedRecesses.push({
                  date: dateStr,
                  name: 'Férias de Julho / Recesso Escolar',
                })
              }
            }
            cur.setUTCDate(cur.getUTCDate() + 1)
          }
          updatedRecesses.sort((a, b) => a.date.localeCompare(b.date))
          setRecessList(updatedRecesses)
        }
      }

      setYearForm(normalizedConfig)

      // 1. Salva ou atualiza o registro na coleção ano_letivo
      let anoRec = selectedAnoLetivoRecord
      if (!anoRec) {
        anoRec = await schoolYearService.getByAno(targetYear)
      }

      const anoPayload = {
        ano: targetYear,
        data_inicio: `${normalizedConfig.startDate} 00:00:00.000Z`,
        data_fim: normalizedConfig.endDate
          ? `${normalizedConfig.endDate} 00:00:00.000Z`
          : undefined,
        status: (anoRec ? anoRec.status : 'ativo') as 'ativo' | 'planejado' | 'encerrado',
        age_base_date: normalizedConfig.ageBaseDate
          ? `${normalizedConfig.ageBaseDate} 00:00:00.000Z`
          : `${targetYear}-03-01 00:00:00.000Z`,
        winter_break_start: normalizedConfig.winterBreakStart
          ? `${normalizedConfig.winterBreakStart} 00:00:00.000Z`
          : undefined,
        winter_break_end: normalizedConfig.winterBreakEnd
          ? `${normalizedConfig.winterBreakEnd} 00:00:00.000Z`
          : undefined,
        // christmas_date fora do payload: o salvamento deste painel NUNCA toca a
        // data da Festa de Natal — ela vive em system_settings (festa_natal_date),
        // editada só em Configurações > Parâmetros.
      }

      if (anoRec) {
        anoRec = await schoolYearService.update(anoRec.id, anoPayload)
      } else {
        anoRec = await schoolYearService.create(anoPayload)
      }
      setSelectedAnoLetivoRecord(anoRec)

      // 2. Persiste as janelas de feriado na coleção janela_feriado vinculadas a este ano_letivo
      // (Com validação de sobreposição no backend). Criações em paralelo — eram
      // uma requisição por janela em série, o gargalo quando a lista cresce.
      await Promise.allSettled(
        updatedRecesses.map(async (rec) => {
          const dStr = rec.date.split('T')[0]
          const existingJan = janelasDoAno.find((j) => toIsoDay(j.data_inicio) === dStr)
          if (!existingJan) {
            try {
              await schoolYearService.createJanela({
                ano_letivo_id: anoRec.id,
                data_inicio: `${dStr} 00:00:00.000Z`,
                data_fim: `${dStr} 23:59:59.000Z`,
                nome: rec.name.substring(0, 120),
                revisado: true,
              })
            } catch (err: any) {
              console.warn('Validação de janela ao salvar:', err?.message)
            }
          }
        }),
      )

      // O ano acabou de ser gravado acima (mesmo payload): pula a reconsulta e
      // o update redundante dentro de saveSchoolYearAndRecesses.
      await saveSchoolYearAndRecesses(normalizedConfig, updatedRecesses, {
        savedAnoRec: anoRec,
        skipAnoUpdate: true,
      })
      // Recarga das configurações roda sem bloquear: saveSchoolYearAndRecesses
      // já atualizou os estados do contexto (era o await mais caro do salvamento).
      reloadSettings().catch(() => {})

      const [updatedSabs, updatedJans] = await Promise.all([
        schoolYearService.getSabados(anoRec.id),
        schoolYearService.getJanelas(anoRec.id),
      ])
      setSabadosDoAno(updatedSabs)
      setJanelasDoAno(updatedJans)
      notifyDataChanged()

      toast({
        title: 'Ano Letivo e Feriados Salvos!',
        description: `Configurações para ${normalizedConfig.year} registradas na fonte única de verdade (Sistema Infanto-CEP).`,
      })
    } catch (err: unknown) {
      toast({
        title: 'Erro ao salvar ano letivo',
        description: getFriendlySyncErrorMessage(err, 'ano letivo'),
        variant: 'destructive',
      })
    } finally {
      setSavingYear(false)
    }
  }

  /** Ano resolvido (string ISO) que o painel vai sincronizar a partir de targetYear */
  const resolveAnoRec = async (
    targetYear: number,
    startDate: string,
  ): Promise<AnoLetivo | null> => {
    let anoRec = selectedAnoLetivoRecord
    if (!anoRec) {
      anoRec = await schoolYearService.getByAno(targetYear)
      if (!anoRec) {
        anoRec = await schoolYearService.create({
          ano: targetYear,
          data_inicio: `${startDate} 00:00:00.000Z`,
          status: 'ativo',
          age_base_date: `${targetYear}-03-01 00:00:00.000Z`,
        })
      }
      setSelectedAnoLetivoRecord(anoRec)
    }
    return anoRec
  }

  /**
   * Reconcilia sabado_letivo/lessons com as janelas atualmente configuradas
   * (recessSaturdays). Retorna a ação da geração, a contagem de sábados e
   * quantos sábados voltaram a constar como letivos (reativados).
   * É a mesma sincronização do botão "Sincronizar Calendário de Sábados",
   * também chamada ao excluir uma janela de feriado (para reabilitar na hora
   * os sábados que ela bloqueava).
   */
  const performCalendarSync = async (
    recesses: RecessSaturday[],
  ): Promise<{ action: string; count: number; reactivated: number }> => {
    const targetYear = selectedYearNum || yearForm.year || new Date().getFullYear()
    const normalizedConfig: SchoolYearConfig = {
      ...yearForm,
      year: targetYear,
      ageBaseDate: yearForm.ageBaseDate || `${targetYear}-03-01`,
    }
    setYearForm(normalizedConfig)

    // Garante que o ano letivo esteja salvo
    const anoRec = await resolveAnoRec(targetYear, normalizedConfig.startDate)
    if (!anoRec) {
      throw new Error('Ano letivo não encontrado para sincronizar o calendário.')
    }

    // Fonte única de bloqueio: APENAS as janelas ATIVAS gravadas em
    // janela_feriado. A lista local/system_settings (recesses) pode conter
    // resíduos de janelas já excluídas (ex.: 16/10/2027 "Reunião da equipe") e
    // fazia sábados sem janela ativa permanecerem recesso/feriado após a
    // sincronização. Regra: dentro do intervalo Início → Encerramento, todo
    // sábado SEM janela ativa é letivo; com janela ativa, mantém o tipo dela.
    // Se a leitura das janelas falhar, cai no parâmetro recebido para não
    // sincronizar sem nenhuma exclusão.
    let janelasFetchOk = true
    let janelasAtivas: JanelaFeriado[] = []
    try {
      janelasAtivas = await schoolYearService.getJanelas(anoRec.id)
    } catch (jErr) {
      janelasFetchOk = false
      console.warn('Leitura de janelas de feriado falhou; usando lista local:', jErr)
    }
    // toIsoDay e NÃO split('T')[0]: a API do PocketBase devolve as datas com
    // ESPAÇO ("2027-07-03 00:00:00.000Z") — split('T') não cortava nada, as
    // chaves ficavam "sujas" e nunca casavam com as datas limpas (YYYY-MM-DD)
    // do gerador e das janelas. Era a CAUSA do re-mark de julho/2027 como
    // letivo (passo 3) e de 20/11 e 27/11/2027 não converterem para recesso.
    //
    // janelaAtivaEm(d) testa o INTERVALO [data_inicio, data_fim] de cada janela
    // e NÃO só a data_inicio — antes uma janela que começasse antes do primeiro
    // sábado da faixa (ex.: início na sexta) deixava os sábados seguintes sem
    // cobertura, e os passos 2.5/3 podiam re-marcá-los como letivos depois da
    // geração (passo 1), que também considera data_fim.
    const toIsoJanelaDay = (v: string | undefined): string => {
      if (!v) return ''
      const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/)
      return m ? `${m[1]}-${m[2]}-${m[3]}` : toIsoDay(v)
    }
    const janelasNorm: Array<{ ini: string; fim: string; name: string }> = janelasAtivas
      .map((j) => ({
        ini: toIsoJanelaDay(j.data_inicio),
        fim: toIsoJanelaDay(j.data_fim) || toIsoJanelaDay(j.data_inicio),
        name: j.nome || 'Feriado / Recesso',
      }))
      .filter((j) => !!j.ini)
    const janelaAtivaEm = (d: string) =>
      janelasNorm.find((j) => d >= j.ini && d <= j.fim) || undefined

    // Expande cada janela sobre TODOS os dias do seu intervalo (eachDayInclusive,
    // com limite de segurança embutido) — o passo 1 (geração) e o 3.5 (garantia
    // final) passam a ver exatamente o mesmo conjunto de datas cobertas.
    const janelaByDate = new Map<string, RecessSaturday>()
    for (const j of janelasNorm) {
      for (const d of eachDayInclusive(j.ini, j.fim)) {
        if (!janelaByDate.has(d)) janelaByDate.set(d, { date: d, name: j.name })
      }
    }
    // Fallback local (leitura do banco falhou): cada recess da lista cobre o
    // próprio dia — comportamento anterior.
    if (!janelasFetchOk) {
      for (const r of recesses) {
        const d = toIsoJanelaDay(r.date)
        if (d && !janelaByDate.has(d)) janelaByDate.set(d, r)
      }
    }

    const recessesForSync: RecessSaturday[] = janelasFetchOk
      ? janelasNorm.map((j) => ({ date: j.ini, name: j.name }))
      : recesses

    // Mapa janela-ativa por data (YYYY-MM-DD limpo) — construído UMA vez antes
    // de todos os passos (1, 2, 2.5, 3 e 3.5 consultam o mesmo mapa).

    // Sincroniza o calendário de aulas (lessons) — aplica a rotação de datas
    // e (re)cria aulas faltantes respeitando o índice único idx_lessons_date
    const res = await syncOrRegenerateCalendar(normalizedConfig, recessesForSync)

    // Sincroniza também a coleção sabado_letivo com todas as datas (letivas e não letivas).
    // Reaproveita a lista de aulas já lida pela geração (res.lessons) — era um
    // refetch completo redundante de lessons por sincronização.
    const updatedLessons: Lesson[] = res.lessons ?? []
    const lessonById = new Map(updatedLessons.map((l) => [l.id, l] as const))

    // Cópia de trabalho mutável: cada passo aplica o patch também no objeto
    // local depois de gravar, então NÃO é preciso reler sabado_letivo entre os
    // passos (eram 3 refetches completos por sincronização).
    const workingSabs: SabadoLetivo[] = (await schoolYearService.getSabados(anoRec.id)).map(
      (s) => ({ ...s }),
    )

    // 0. Limpa links obsoletos: sabado_letivo apontando para uma aula cuja data
    // difere da data do próprio sábado (resíduo de rotações anteriores — ex.:
    // 26/06 → aula de 19/06, 03/07 → aula de 26/06). O Calendário casa por
    // lesson_id antes de data, então o link velho exibia a aula no sábado errado.
    for (const sab of workingSabs) {
      const lid = sab.lesson_id
      if (!lid) continue
      const sabDate = toIsoDay(sab.data)
      const lesson = lessonById.get(lid)
      if (lesson && sabDate && lesson.date && toIsoDay(lesson.date) !== sabDate) {
        try {
          await schoolYearService.updateSabado(sab.id, { lesson_id: '' })
          sab.lesson_id = ''
        } catch (err) {
          console.warn('Limpeza de lesson_id obsoleto ignorada:', err)
        }
      }
    }

    const sabadosByLessonId = new Map<string, SabadoLetivo>()
    const sabadosByDate = new Map<string, SabadoLetivo>()
    for (const sab of workingSabs) {
      if (sab.lesson_id) sabadosByLessonId.set(sab.lesson_id, sab)
      const d = toIsoDay(sab.data)
      if (d) sabadosByDate.set(d, sab)
    }

    const reactivatedCountBefore = workingSabs.filter((s) => s.tipo !== 'letivo').length

    // Regras 1 e 3 do usuário: a lista de letivos cobre APENAS o intervalo
    // Data de Início → Data de Encerramento do ano, e datas apontadas como
    // não-letivas pela geração (recesso de meio de ano, janelas de feriado
    // excluídas do calendário) NUNCA voltam a ser letivas só porque existe
    // uma linha de aula (mesmo cancelada) naquela data.
    const letivoDateSet = new Set(
      (res.allEntries ?? []).filter((e) => e.tipo === 'letivo').map((e) => e.date),
    )
    const nonLetivoEntryMap = new Map(
      (res.allEntries ?? []).filter((e) => e.tipo !== 'letivo').map((e) => [e.date, e] as const),
    )

    // 1. Processa todas as aulas letivas
    for (const l of updatedLessons) {
      const lDate = toIsoDay(l.date)
      // Aula fora do intervalo gerado ou sobre uma exclusão: o passo 2 e o
      // passo 2.5 cuidam dessas datas — aqui nada as reativa como letivas.
      if (!lDate || !letivoDateSet.has(lDate)) continue
      // Janela ativa cobre a data: a linha permanece no tipo da janela — NUNCA
      // re-marcar como letiva, nunca criar linha letiva e nunca vincular aula
      // aqui (regra 3; causa do re-mark de julho/2027 e de 20/11 e 27/11/2027).
      if (janelaByDate.has(lDate)) continue
      // Casa primeiro pela DATA (linha do sábado correspondente) e só depois
      // pelo lesson_id — evita "mover" linhas por links obsoletos.
      const matchedSab =
        (lDate ? sabadosByDate.get(lDate) : undefined) || sabadosByLessonId.get(l.id)
      if (matchedSab) {
        const currentSabDate = toIsoDay(matchedSab.data)
        const previousLessonLink = matchedSab.lesson_id
        const patchPayload: Partial<SabadoLetivo> = {}
        if (currentSabDate !== lDate) {
          patchPayload.data = `${lDate} 00:00:00.000Z`
          sabadosByDate.delete(currentSabDate)
        }
        if (matchedSab.lesson_id !== l.id) {
          patchPayload.lesson_id = l.id
        }
        if (matchedSab.tipo !== 'letivo') {
          patchPayload.tipo = 'letivo'
        }
        // Ao reativar (não-letivo → letivo) a descrição volta a ser o tema da
        // aula — não pode permanecer o nome da janela antiga (ex.: "Reunião da
        // equipe - sem alunos" no 16/10/2027).
        if (l.central_theme && (matchedSab.tipo !== 'letivo' || !matchedSab.descricao)) {
          patchPayload.descricao = l.central_theme
        }
        if (Object.keys(patchPayload).length > 0) {
          try {
            await withRetry(() => schoolYearService.updateSabado(matchedSab.id, patchPayload))
            Object.assign(matchedSab, patchPayload)
            // Aula cancelada pela janela antiga (ex.: 20/11/2027): a janela não
            // existe mais, então a aula volta a programada (presenças/planos
            // preservados — nada é excluído).
            if (patchPayload.tipo === 'letivo' && l.status === 'canceled') {
              try {
                await withRetry(() =>
                  pb.collection('lessons').update(l.id, {
                    status: 'scheduled',
                    cancel_reason: '',
                  }),
                )
                l.status = 'scheduled'
              } catch (lErr) {
                console.warn('Reativação da aula ignorada:', lErr)
              }
            }
            if (previousLessonLink && patchPayload.lesson_id !== previousLessonLink) {
              sabadosByLessonId.delete(previousLessonLink)
            }
            if (patchPayload.lesson_id) {
              sabadosByLessonId.set(patchPayload.lesson_id, matchedSab)
            }
            sabadosByDate.set(lDate, matchedSab)
          } catch (sabErr) {
            console.warn('Atualização de sabado_letivo ignorada:', sabErr)
          }
        }
      } else {
        // Cria o sábado letivo correspondente
        try {
          // withRetry: sem ele um 429 (Too Many Requests) descartava em
          // silêncio a criação das linhas letivas (ex.: 27/11/2027 sumia da lista).
          const created = await withRetry(() =>
            schoolYearService.createSabado({
              ano_letivo_id: anoRec.id,
              data: `${lDate} 00:00:00.000Z`,
              tipo: 'letivo',
              descricao: l.central_theme || `Aula #${l.session_number}`,
              lesson_id: l.id,
              revisado: true,
            }),
          )
          sabadosByDate.set(lDate, created)
          sabadosByLessonId.set(l.id, created)
        } catch (createErr) {
          console.warn('Criação de sabado_letivo ignorada:', createErr)
        }
      }
    }

    // 2. Processa os sábados não letivos (eventos, feriados, recessos) a partir de allEntries ou janelas
    if (res.allEntries) {
      for (const entry of res.allEntries) {
        if (entry.tipo === 'letivo') continue
        const matchedSab = sabadosByDate.get(entry.date)
        const desc =
          entry.nome ||
          (entry.tipo === 'evento'
            ? 'Evento Escolar'
            : entry.tipo === 'feriado'
              ? 'Feriado'
              : 'Recesso Escolar')
        if (matchedSab) {
          const patchPayload: Partial<SabadoLetivo> = {}
          if (matchedSab.tipo !== entry.tipo) {
            patchPayload.tipo = entry.tipo
          }
          // Ao converter letivo → feriado/recesso a descrição passa a ser o
          // nome da janela (não pode permanecer o tema antigo da aula).
          if (
            matchedSab.tipo !== entry.tipo ||
            !matchedSab.descricao ||
            matchedSab.descricao.startsWith('Aula #')
          ) {
            patchPayload.descricao = desc
          }
          if (matchedSab.lesson_id) {
            patchPayload.lesson_id = ''
          }
          if (Object.keys(patchPayload).length > 0) {
            try {
              const previousLessonLink = matchedSab.lesson_id
              await withRetry(() => schoolYearService.updateSabado(matchedSab.id, patchPayload))
              Object.assign(matchedSab, patchPayload)
              if (previousLessonLink && patchPayload.lesson_id === '') {
                sabadosByLessonId.delete(previousLessonLink)
              }
            } catch (err) {
              console.warn('Atualização de sábado não-letivo ignorada:', err)
            }
          }
        } else {
          try {
            const created = await schoolYearService.createSabado({
              ano_letivo_id: anoRec.id,
              data: `${entry.date} 00:00:00.000Z`,
              tipo: entry.tipo,
              descricao: desc,
              revisado: true,
            })
            sabadosByDate.set(entry.date, created)
          } catch (createErr) {
            console.warn('Criação de sábado não-letivo ignorada:', createErr)
          }
        }
      }
    }

    // 2.5 Normaliza linhas 'letivo' cuja data ficou FORA do intervalo gerado
    // (antes do início ou depois do encerramento) — não podem constar como
    // letivas (regra 1). Ex.: aulas canceladas de dezembro/2027 com "Recesso de
    // Fim de Ano". Se existe janela de feriado na data (ex.: 20/11/2027, Zumbi e
    // Consciência Negra), vale o nome/tipo dela (regra 3). A aula vinculada NÃO
    // é excluída — apenas deixa de marcar a linha como letiva (presenças e
    // planos permanecem preservados).
    for (const sab of workingSabs) {
      if (sab.tipo !== 'letivo') continue
      const d = sab.data ? toIsoDay(sab.data) : ''
      if (!d || letivoDateSet.has(d) || nonLetivoEntryMap.has(d)) continue
      const janela = janelaByDate.get(d)
      const lesson = sab.lesson_id ? lessonById.get(sab.lesson_id) : undefined
      // Aula extra ATIVA fora da matriz (criada manualmente): preserva a linha
      if (!janela && lesson && lesson.status !== 'canceled') continue
      const patchPayload: Partial<SabadoLetivo> = {}
      if (janela) {
        patchPayload.tipo = tipoFromJanelaNome(janela.name)
        patchPayload.descricao = janela.name
      } else {
        patchPayload.tipo = 'recesso'
      }
      if (sab.lesson_id) patchPayload.lesson_id = ''
      try {
        const previousLessonLink = sab.lesson_id
        await withRetry(() => schoolYearService.updateSabado(sab.id, patchPayload))
        Object.assign(sab, patchPayload)
        if (previousLessonLink) sabadosByLessonId.delete(previousLessonLink)
      } catch (err) {
        console.warn('Normalização de sábado fora do intervalo ignorada:', err)
      }
    }

    // 2.7 Remove sábados cuja data está FORA do intervalo Início → Encerramento
    // e não pertence a nenhuma janela de feriado (ex.: "Recesso de Fim de Ano
    // (Dezembro)" da migração 0052 ou recriados por replicação/fluxos antigos).
    // A lista do Calendário NÃO deve exibi-los em absoluto — a data não é
    // letiva nem consta como recesso visível. A aula vinculada NÃO é excluída:
    // apenas deixa de apontar para a linha (presenças e planos preservados).
    const startIso = toIsoDay(normalizedConfig.startDate)
    const endIso = normalizedConfig.endDate
      ? toIsoDay(normalizedConfig.endDate)
      : getLastSaturdayOfNovember(targetYear)
    for (const sab of [...workingSabs]) {
      const d = sab.data ? toIsoDay(sab.data) : ''
      // Remove APENAS o que está FORA do intervalo e sem janela (ex.:
      // dezembro/2027 com encerramento em 27/11). A condição invertida fazia a
      // sincronização pular exatamente essas linhas e dezembro nunca saía.
      if (!d) continue
      const janela = janelaByDate.get(d)
      if (d >= startIso && d <= endIso) continue
      if (janela) continue
      if (sab.lesson_id) {
        try {
          await schoolYearService.updateSabado(sab.id, { lesson_id: '' })
          if (sab.lesson_id) sabadosByLessonId.delete(sab.lesson_id)
          sab.lesson_id = ''
        } catch (unErr) {
          console.warn('Desvinculação de aula em sábado fora do intervalo ignorada:', unErr)
        }
      }
      try {
        await schoolYearService.deleteSabado(sab.id)
        sabadosByDate.delete(d)
        const idx = workingSabs.indexOf(sab)
        if (idx >= 0) workingSabs.splice(idx, 1)
        console.log(`Sábado fora do intervalo letivo removido da lista: ${d}`)
      } catch (rmErr) {
        console.warn('Remoção de sabado_letivo fora do intervalo ignorada:', rmErr)
      }
    }

    // 3. Reconcilia sábados NÃO-letivos DENTRO do intervalo Início →
    // Encerramento: com janela ativa na data permanecem como estão (regra 3 —
    // ex.: 20/11/2027 Zumbi e Consciência Negra, sábados de julho); SEM janela
    // ativa voltam a letivo — MESMO sem aula vinculada (ex.: 16/10/2027
    // 'recesso'/'aula normal' com lesson_id vazio, resíduo de janela já
    // excluída que a geração via no parâmetro local). Antes esta etapa só
    // reagia quando a data constava como letiva em allEntries; qualquer linha
    // órfã fora desse conjunto (ou com a geração rodando sobre a lista local)
    // permanecia recesso para sempre. A aula do dia, se existir, é vinculada
    // e reativada quando cancelada (presenças e planos nunca excluídos).
    // Duplicidade na mesma data: mantida a linha letiva, os órfãos são
    // removidos como antes.
    for (const sab of [...workingSabs]) {
      if (sab.tipo === 'letivo') continue
      const d = toIsoDay(sab.data)
      if (!d) continue
      if (janelaByDate.has(d)) continue // janela ativa cobre a data
      if (d < startIso || d > endIso) continue // fora do intervalo: passo 2.7 cuida
      const letivoRowOnDate = workingSabs.find(
        (o) => o.id !== sab.id && o.tipo === 'letivo' && toIsoDay(o.data) === d,
      )
      if (letivoRowOnDate) {
        try {
          await schoolYearService.deleteSabado(sab.id)
          sabadosByDate.delete(d)
          const idx = workingSabs.indexOf(sab)
          if (idx >= 0) workingSabs.splice(idx, 1)
        } catch (rmErr) {
          console.warn('Remoção de sabado_letivo órfão ignorada:', rmErr)
        }
      } else {
        // Vincula a aula do próprio dia quando a linha não tem vínculo — cobre
        // também registros sem aula vinculada (16/10/2027).
        let lesson = sab.lesson_id ? lessonById.get(sab.lesson_id) : undefined
        if (!lesson) {
          lesson = updatedLessons.find((l) => l.date && toIsoDay(l.date) === d)
        }
        const patchPayload: Partial<SabadoLetivo> = { tipo: 'letivo' }
        if (lesson && sab.lesson_id !== lesson.id) patchPayload.lesson_id = lesson.id
        // Preserva a descrição atual quando não há tema de aula para aplicar
        patchPayload.descricao = lesson?.central_theme || sab.descricao || 'Letivo'
        try {
          const previousLessonLink = sab.lesson_id
          await withRetry(() => schoolYearService.updateSabado(sab.id, patchPayload))
          Object.assign(sab, patchPayload)
          if (previousLessonLink && patchPayload.lesson_id !== previousLessonLink) {
            sabadosByLessonId.delete(previousLessonLink)
          }
          if (patchPayload.lesson_id) {
            sabadosByLessonId.set(patchPayload.lesson_id, sab)
            // Aula cancelada por janela antiga volta a programada
            const linked = lessonById.get(patchPayload.lesson_id)
            if (linked && linked.status === 'canceled') {
              try {
                await withRetry(() =>
                  pb.collection('lessons').update(linked.id, {
                    status: 'scheduled',
                    cancel_reason: '',
                  }),
                )
                linked.status = 'scheduled'
              } catch (lErr) {
                console.warn('Reativação da aula ignorada:', lErr)
              }
            }
          }
        } catch (raErr) {
          console.warn('Reativação de sabado_letivo órfão ignorada:', raErr)
        }
      }
    }

    // 3.5 GARANTIA FINAL — nenhuma linha coberta por janela ativa termina a
    // sincronização como 'letivo', venha de onde vier o estado anterior (foi
    // exatamente isso que re-marcou julho/2027 como letivo). Converte o
    // tipo/descrição para os da janela e apenas DESVINCULA a aula (nunca
    // exclui — presenças e planos permanecem preservados).
    for (const sab of workingSabs) {
      if (sab.tipo !== 'letivo') continue
      const d = toIsoDay(sab.data)
      const janela = d ? janelaByDate.get(d) : undefined
      if (!janela) continue
      const patchPayload: Partial<SabadoLetivo> = {
        tipo: tipoFromJanelaNome(janela.name),
        descricao: janela.name,
      }
      if (sab.lesson_id) patchPayload.lesson_id = ''
      try {
        const previousLessonLink = sab.lesson_id
        await withRetry(() => schoolYearService.updateSabado(sab.id, patchPayload))
        Object.assign(sab, patchPayload)
        if (previousLessonLink) sabadosByLessonId.delete(previousLessonLink)
      } catch (jErr) {
        console.warn('Conversão de sábado coberto por janela ignorada:', jErr)
      }
    }

    // Sem refetch final de sabado_letivo: workingSabs é a cópia de trabalho que
    // acompanhou todas as escritas — é exatamente o estado pós-sincronização
    // (o Calendário (pai) refaz a própria carga via onDataChanged).
    setSabadosDoAno(workingSabs)

    const reactivated = Math.max(
      0,
      reactivatedCountBefore - workingSabs.filter((s) => s.tipo !== 'letivo').length,
    )

    return { action: res.action, count: res.count, reactivated }
  }

  const handleSyncCalendarDates = async () => {
    try {
      setSyncingCalendar(true)
      if (!yearForm.startDate) {
        toast({
          title: 'Data de início obrigatória',
          description: 'Defina a Data de Início das Aulas antes de sincronizar o calendário.',
          variant: 'destructive',
        })
        return
      }

      const targetYear = selectedYearNum || yearForm.year || new Date().getFullYear()
      const normalizedConfig: SchoolYearConfig = {
        ...yearForm,
        year: targetYear,
        ageBaseDate: yearForm.ageBaseDate || `${targetYear}-03-01`,
      }
      setYearForm(normalizedConfig)

      // Primeiro salva as configurações no banco (resolveAnoRec evita a
      // reconsulta do ano que performCalendarSync faria logo em seguida)
      const anoRec = await resolveAnoRec(targetYear, normalizedConfig.startDate)
      await saveSchoolYearAndRecesses(normalizedConfig, recessList, { savedAnoRec: anoRec })

      const syncRes = await performCalendarSync(recessList)
      // Recarrega a lista de sábados do Calendário (pai) — sem isto a lista
      // exibida continuava mostrando o estado anterior à sincronização.
      notifyDataChanged()

      const syncDescription =
        syncRes.action === 'updated_dates'
          ? `As datas dos ${syncRes.count} sábados foram ajustadas às novas janelas sem perder planos ou presenças.`
          : syncRes.action === 'completed_matrix'
            ? `A matriz de ${syncRes.count} sábados para ${normalizedConfig.year} foi atualizada e completada com sucesso.`
            : `Foram gerados ${syncRes.count} sábados letivos para o ano ${normalizedConfig.year}.`
      toast({
        title: 'Calendário sincronizado com sucesso!',
        description:
          syncRes.reactivated > 0
            ? `${syncDescription} ${syncRes.reactivated} sábado(s) voltaram a constar como letivos.`
            : syncDescription,
      })
    } catch (err: any) {
      if (isAuthExpiredError(err)) {
        toast({
          title: 'Sessão Expirada',
          description:
            'Sua sessão expirou durante a sincronização. Por favor, faça login novamente.',
          variant: 'destructive',
        })
        setTimeout(() => {
          navigate('/login')
        }, 1500)
        return
      }

      const errMsg = getFriendlySyncErrorMessage(err, 'calendário')
      toast({
        title: 'Erro ao sincronizar calendário',
        description: errMsg,
        variant: 'destructive',
      })
    } finally {
      setSyncingCalendar(false)
    }
  }

  const handleAddRecess = async () => {
    if (!newRecessDate || !newRecessName) {
      toast({
        title: 'Dados incompletos',
        description: 'Informe a data e o nome do recesso/feriado.',
        variant: 'destructive',
      })
      return
    }

    const dStr = newRecessDate.split('T')[0]

    // Validação preventiva no frontend de sobreposição
    const duplicate = recessList.some((r) => r.date.split('T')[0] === dStr)
    if (duplicate) {
      toast({
        title: 'Sobreposição detectada',
        description: `Já existe um recesso/feriado configurado para a data ${formatDate(dStr)} neste ano letivo.`,
        variant: 'destructive',
      })
      return
    }

    // Se houver ano salvo, tenta gravar direto na coleção janela_feriado para validar sobreposição no backend
    if (selectedAnoLetivoRecord) {
      try {
        const created = await schoolYearService.createJanela({
          ano_letivo_id: selectedAnoLetivoRecord.id,
          data_inicio: `${dStr} 00:00:00.000Z`,
          data_fim: `${dStr} 23:59:59.000Z`,
          nome: newRecessName.substring(0, 120),
          revisado: true,
        })
        setJanelasDoAno([...janelasDoAno, created])
      } catch (err: unknown) {
        toast({
          title: 'Sobreposição de feriados',
          description: getFriendlySyncErrorMessage(err, 'cadastro de janela de feriado'),
          variant: 'destructive',
        })
        return
      }
    }

    const updated = [...recessList, { date: newRecessDate, name: newRecessName }]
    updated.sort((a, b) => a.date.localeCompare(b.date))
    setRecessList(updated)
    setNewRecessDate('')
    setNewRecessName('')
    toast({ title: 'Janela de recesso adicionada!' })
  }

  const handleRequestRemoveRecess = (group: JanelaGroup, indexToRemove: number) => {
    setRecessToDeleteIndex(indexToRemove)
    setRecessToDeleteGroup(group)
    setDeleteRecessModalOpen(true)
  }

  const handleConfirmRemoveRecess = async () => {
    if (recessToDeleteIndex === null) return
    const group = recessToDeleteGroup
    try {
      setDeletingRecess(true)
      // Faixa agrupada: remove TODAS as janelas do grupo (uma por sábado do recesso)
      const janelaIds = group?.janelas.map((j) => j.id) ?? []
      if (janelaIds.length > 0 && selectedAnoLetivoRecord) {
        let removedCount = 0
        for (const id of janelaIds) {
          try {
            await schoolYearService.deleteJanela(id)
            removedCount++
          } catch {
            /* segue com as demais janelas do grupo */
          }
        }
        if (removedCount > 0) {
          const removedIds = new Set(janelaIds)
          setJanelasDoAno(janelasDoAno.filter((j) => !removedIds.has(j.id)))

          const periodoTxt = group
            ? group.isMultiDay
              ? `${formatDate(group.startDate)} a ${formatDate(group.endDate)}`
              : formatDate(group.startDate)
            : ''
          auditLogService.recordLog({
            recordType: 'Janela de Recesso/Feriado',
            recordIdentifier: group?.nome || 'Janela de Recesso',
            details: `Removida da configuração do ano letivo • Período: ${periodoTxt} • ${removedCount} janela(s) de sábado`,
          })
        }
      }
      // Remove da lista local todas as datas pertencentes ao grupo
      const groupDates = new Set(group?.janelas.map((j) => toIsoDay(j.data_inicio)) ?? [])
      const remaining =
        groupDates.size > 0
          ? recessList.filter((r) => !groupDates.has(r.date.split('T')[0]))
          : recessList.filter((_, i) => i !== recessToDeleteIndex)
      setRecessList(remaining)

      // Reabilita imediatamente os sábados que a janela excluída bloqueava:
      // sem isso, o sabado_letivo/lesson da data permanecia marcado como
      // feriado/recesso (órfão) até uma sincronização manual do calendário.
      let syncRes: { reactivated: number } | null = null
      if (remaining.length !== recessList.length) {
        syncRes = await performCalendarSync(remaining)
      }

      toast({
        title: 'Sistema Infanto-CEP',
        description:
          syncRes !== null
            ? `A janela "${group?.nome}" foi removida do calendário no Sistema Infanto-CEP. ${syncRes.reactivated > 0 ? `${syncRes.reactivated} sábado(s) voltaram a constar como letivos.` : ''}`.trim()
            : `A janela "${group?.nome}" foi removida com sucesso do calendário no Sistema Infanto-CEP.`,
      })
      setDeleteRecessModalOpen(false)
      setRecessToDeleteIndex(null)
      setRecessToDeleteGroup(null)
      notifyDataChanged()
    } finally {
      setDeletingRecess(false)
    }
  }

  const handleOpenEditJanela = (group: JanelaGroup, index: number) => {
    setEditingJanelaIndex(index)
    setEditingGroup(group)
    setEditingGroupJanelaIds(group.janelas.map((j) => j.id))
    setEditingJanelaId(group.janelas[0]?.id || null)
    setEditJanelaNome(group.nome)
    setEditJanelaStart(group.startDate)
    setEditJanelaEnd(group.endDate)
    setEditJanelaModalOpen(true)
  }

  const handleSaveEditJanela = async () => {
    if (!canManage) {
      toast({
        title: 'Acesso Restrito',
        description: 'Apenas Administradores e Dirigentes podem alterar janelas de feriado.',
        variant: 'destructive',
      })
      return
    }

    const trimmedNome = editJanelaNome.trim()
    if (!trimmedNome) {
      toast({
        title: 'Nome obrigatório',
        description: 'Informe o nome ou motivo da janela de recesso/feriado.',
        variant: 'destructive',
      })
      return
    }

    if (!editJanelaStart || !editJanelaEnd) {
      toast({
        title: 'Datas obrigatórias',
        description: 'Informe a data de início e a data de fim da janela de recesso.',
        variant: 'destructive',
      })
      return
    }

    const sStr = editJanelaStart.split('T')[0]
    const eStr = editJanelaEnd.split('T')[0]

    if (eStr < sStr) {
      toast({
        title: 'Data inválida',
        description: 'A data de fim não pode ser anterior à data de início.',
        variant: 'destructive',
      })
      return
    }

    try {
      setSavingEditJanela(true)

      // Sábados dentro do novo período (modelo do banco: UMA janela por sábado do recesso)
      const saturdaysInRange: string[] = []
      {
        let cur = sStr
        let guard = 0
        while (cur <= eStr && guard < 200) {
          const [y, m, d] = cur.split('-').map(Number)
          if (y && m && d && new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay() === 6) {
            saturdaysInRange.push(cur)
          }
          cur = nextDay(cur)
          guard++
        }
      }

      // Faixa agrupada (várias janelas) ou período que cruza vários sábados:
      // recria UMA janela por sábado, mantendo o modelo de dados atual
      // (geração/sincronização do calendário continuam funcionando igual).
      const targetJanelaIds =
        editingGroupJanelaIds.length > 0
          ? editingGroupJanelaIds
          : editingJanelaId
            ? [editingJanelaId]
            : []
      const needsPerSaturday =
        !!selectedAnoLetivoRecord && (targetJanelaIds.length > 1 || saturdaysInRange.length > 1)

      if (needsPerSaturday) {
        const originalIds = new Set(targetJanelaIds)
        for (const id of targetJanelaIds) {
          try {
            await schoolYearService.deleteJanela(id)
          } catch (delErr) {
            console.warn('Remoção de janela antiga do grupo ignorada:', delErr)
          }
        }
        if (saturdaysInRange.length > 0) {
          for (const dateStr of saturdaysInRange) {
            try {
              await schoolYearService.createJanela({
                ano_letivo_id: selectedAnoLetivoRecord.id,
                nome: trimmedNome.substring(0, 120),
                data_inicio: `${dateStr} 00:00:00.000Z`,
                data_fim: `${dateStr} 23:59:59.000Z`,
                revisado: true,
              })
            } catch (createErr) {
              toast({
                title: 'Erro ao recriar janelas do recesso',
                description: getFriendlySyncErrorMessage(
                  createErr,
                  'criação de janelas do recesso',
                ),
                variant: 'destructive',
              })
            }
          }
        } else {
          // Período sem nenhum sábado: mantém como uma única janela multi-dia
          try {
            await schoolYearService.createJanela({
              ano_letivo_id: selectedAnoLetivoRecord.id,
              nome: trimmedNome.substring(0, 120),
              data_inicio: `${sStr} 00:00:00.000Z`,
              data_fim: `${eStr} 23:59:59.000Z`,
              revisado: true,
            })
          } catch (createErr) {
            toast({
              title: 'Erro ao recriar janela do recesso',
              description: getFriendlySyncErrorMessage(createErr, 'criação de janela do recesso'),
              variant: 'destructive',
            })
          }
        }
        setJanelasDoAno(janelasDoAno.filter((j) => !originalIds.has(j.id)))
      } else if (editingJanelaId && selectedAnoLetivoRecord) {
        await schoolYearService.updateJanela(editingJanelaId, {
          nome: trimmedNome.substring(0, 120),
          data_inicio: `${sStr} 00:00:00.000Z`,
          data_fim: `${eStr} 23:59:59.000Z`,
          revisado: true,
        })
      } else if (selectedAnoLetivoRecord) {
        // Se ainda não tinha ID gravado
        await schoolYearService.createJanela({
          ano_letivo_id: selectedAnoLetivoRecord.id,
          nome: trimmedNome.substring(0, 120),
          data_inicio: `${sStr} 00:00:00.000Z`,
          data_fim: `${eStr} 23:59:59.000Z`,
          revisado: true,
        })
      }

      // Recarrega lista de janelas da fonte de verdade
      if (selectedAnoLetivoRecord) {
        const jans = await schoolYearService.getJanelas(selectedAnoLetivoRecord.id)
        setJanelasDoAno(jans)
        setRecessList(
          jans.map((j) => ({
            date: j.data_inicio.split('T')[0],
            name: j.nome,
          })),
        )
      } else if (editingGroup) {
        // Ano ainda não salvo no banco: recompõe a lista local substituindo o grupo
        const groupDates = new Set(
          editingGroup.janelas.length > 0
            ? editingGroup.janelas.map((j) => toIsoDay(j.data_inicio))
            : [editingGroup.startDate],
        )
        const rebuilt = recessList.filter((r) => !groupDates.has(r.date.split('T')[0]))
        const newDates = saturdaysInRange.length > 0 ? saturdaysInRange : [sStr]
        for (const dStr of newDates) {
          rebuilt.push({ date: dStr, name: trimmedNome })
        }
        rebuilt.sort((a, b) => a.date.localeCompare(b.date))
        setRecessList(rebuilt)
      } else {
        const updated = [...recessList]
        if (editingJanelaIndex !== null && updated[editingJanelaIndex]) {
          updated[editingJanelaIndex] = { date: sStr, name: trimmedNome }
          updated.sort((a, b) => a.date.localeCompare(b.date))
          setRecessList(updated)
        }
      }

      toast({
        title: 'Janela alterada com sucesso!',
        description: `A janela "${trimmedNome}" foi atualizada no Sistema Infanto-CEP.`,
      })
      setEditJanelaModalOpen(false)
      setEditingJanelaId(null)
      setEditingJanelaIndex(null)
      setEditingGroup(null)
      setEditingGroupJanelaIds([])
    } catch (err: unknown) {
      toast({
        title: 'Sobreposição de feriados',
        description: getFriendlySyncErrorMessage(err, 'edição de janela de feriado'),
        variant: 'destructive',
      })
    } finally {
      setSavingEditJanela(false)
    }
  }

  return (
    <>
      {/* Ano Letivo e Janelas de Feriados - EDITÁVEL E FONTE ÚNICA DE VERDADE */}
      <Card id="ano-letivo" className="scroll-mt-24">
        <CardHeader>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <Calendar className="h-4 w-4 text-indigo-600" />
                Ano Letivo e Janelas de Feriados
                {selectedAnoLetivoRecord?.replicado_de && (
                  <Badge
                    variant="outline"
                    className="bg-amber-50 text-amber-700 border-amber-200 text-[10px] font-normal"
                  >
                    herdado de{' '}
                    {anosLetivos.find((a) => a.id === selectedAnoLetivoRecord.replicado_de)?.ano ||
                      'ano anterior'}
                  </Badge>
                )}
              </CardTitle>
              <CardDescription className="text-xs">
                Fonte única de verdade: selecione o ano letivo, defina as datas institucionais,
                adicione janelas de feriados ou replique do ano anterior com recálculo automático de
                domingos.
              </CardDescription>
            </div>

            {/* Seletor de Ano Letivo + Botão Novo Ano */}
            <div className="flex items-center gap-2">
              {canManage && (
                <Select
                  value={String(selectedYearNum)}
                  onValueChange={(val) => setSelectedYearNum(parseInt(val, 10))}
                >
                  <SelectTrigger className="w-[140px] h-9 text-xs font-semibold">
                    <SelectValue placeholder="Ano Letivo" />
                  </SelectTrigger>
                  <SelectContent>
                    {anosLetivos.map((a) => (
                      <SelectItem key={a.id} value={String(a.ano)}>
                        {a.ano} {a.status === 'ativo' ? '• Ativo' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}

              {canManage && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setNewYearModalOpen(true)}
                  className="h-9 text-xs"
                  title="Cadastrar novo ano letivo"
                >
                  <Plus className="h-3.5 w-3.5 mr-1" />
                  Novo Ano
                </Button>
              )}

              {canManage && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleReplicateFromPreviousYear}
                  disabled={replicating || !selectedAnoLetivoRecord}
                  className="h-9 text-xs border-indigo-200 text-indigo-700 hover:bg-indigo-50"
                  title="Replicar sábados e feriados do ano letivo anterior recalculando datas (domingos ajustados para sábados)"
                >
                  <Copy className="h-3.5 w-3.5 mr-1" />
                  {replicating ? 'Replicando...' : 'Replicar do ano anterior'}
                </Button>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="text-xs space-y-4">
          {/* Alerta quando o ano selecionado não tiver registros salvos */}
          {!selectedAnoLetivoRecord && (
            <div className="p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg text-amber-900 dark:text-amber-200 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-600" />
              <span>
                O ano letivo <strong>{selectedYearNum}</strong> ainda não possui configuração
                gravada. Preencha os campos abaixo com as datas oficiais ou clique em{' '}
                <em>Replicar do ano anterior</em>.
              </span>
            </div>
          )}

          {/* Linha 1: Parâmetros do Calendário */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 p-3.5 rounded-lg bg-slate-50 dark:bg-slate-900 border">
            <div className="space-y-1">
              <Label className="text-xs font-semibold">Ano Selecionado</Label>
              <Input
                type="number"
                readOnly
                value={selectedYearNum}
                className="bg-slate-100 dark:bg-slate-800 font-bold"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">Data de Início das Aulas</Label>
                {yearForm.startDate && (
                  <span className="text-[10px] text-indigo-600 font-mono font-medium">
                    {formatDate(yearForm.startDate)}
                  </span>
                )}
              </div>
              <DatePickerBR
                value={yearForm.startDate}
                onChange={(val) => setYearForm({ ...yearForm, startDate: val })}
                disabled={readOnly}
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">Data de Encerramento (Prevista)</Label>
                {yearForm.endDate && (
                  <span className="text-[10px] text-indigo-600 font-mono font-medium">
                    {formatDate(yearForm.endDate)}
                  </span>
                )}
              </div>
              <DatePickerBR
                value={yearForm.endDate || ''}
                onChange={(val) => setYearForm({ ...yearForm, endDate: val })}
                disabled={readOnly}
              />
              <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-tight">
                Limite da sincronização de sábados: sem ela, o fim é o último sábado de novembro; se
                cair em dezembro, os sábados de dezembro até ela viram letivos.
              </p>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">Início do Recesso de Meio de Ano</Label>
                {yearForm.winterBreakStart && (
                  <span className="text-[10px] text-indigo-600 font-mono font-medium">
                    {formatDate(yearForm.winterBreakStart)}
                  </span>
                )}
              </div>
              <DatePickerBR
                value={yearForm.winterBreakStart || ''}
                onChange={(val) => setYearForm({ ...yearForm, winterBreakStart: val })}
                disabled={readOnly}
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">Fim do Recesso de Meio de Ano</Label>
                {yearForm.winterBreakEnd && (
                  <span className="text-[10px] text-indigo-600 font-mono font-medium">
                    {formatDate(yearForm.winterBreakEnd)}
                  </span>
                )}
              </div>
              <DatePickerBR
                value={yearForm.winterBreakEnd || ''}
                onChange={(val) => setYearForm({ ...yearForm, winterBreakEnd: val })}
                disabled={readOnly}
              />
            </div>
          </div>

          {/* Linha 2: Sábados com Recesso Configurados */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-bold text-slate-800 dark:text-slate-200">
                Sábados com Recesso / Feriados Excluídos do Calendário ({recessList.length})
              </Label>
            </div>

            <div className="max-h-60 overflow-y-auto space-y-1.5 border rounded-lg p-2 bg-slate-50/50 dark:bg-slate-900/30">
              {(() => {
                // Faixas agrupadas: janelas contíguas de mesmo nome viram UMA linha
                // (ex.: Férias de Julho = 5 sábados exibidos como 03/07 a 31/07)
                const recessGroups: JanelaGroup[] = selectedAnoLetivoRecord
                  ? groupJanelas(janelasDoAno)
                  : recessList
                      .map((r) => ({
                        startDate: r.date.split('T')[0],
                        endDate: r.date.split('T')[0],
                        nome: r.name,
                        janelas: [] as JanelaFeriado[],
                        isMultiDay: false,
                      }))
                      .sort((a, b) => a.startDate.localeCompare(b.startDate))

                return recessGroups.map((group, i) => (
                  <div
                    key={`${group.startDate}-${group.endDate}-${group.nome}-${i}`}
                    className="flex items-center justify-between p-2 rounded bg-white dark:bg-slate-900 border text-xs gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <Badge
                        variant="outline"
                        className="font-mono text-[10px] font-semibold text-indigo-700 bg-indigo-50 border-indigo-200 shrink-0"
                      >
                        {group.isMultiDay
                          ? `${formatDate(group.startDate)} a ${formatDate(group.endDate)}`
                          : formatDate(group.startDate)}
                      </Badge>
                      <span
                        className="font-medium text-slate-800 dark:text-slate-200 truncate"
                        title={group.nome}
                      >
                        {group.nome}
                      </span>
                      {group.janelas.length > 1 && (
                        <Badge
                          variant="outline"
                          className="text-[10px] font-normal text-slate-500 border-slate-200 dark:border-slate-700 shrink-0"
                        >
                          {group.janelas.length} sábados
                        </Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {canManage && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleOpenEditJanela(group, i)}
                          className="h-7 px-2 text-xs text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                          title="Alterar período e nome desta janela de feriado"
                        >
                          <Pencil className="h-3 w-3 mr-1" />
                          Alterar
                        </Button>
                      )}
                      {canManage && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleRequestRemoveRecess(group, i)}
                          className="h-7 w-7 p-0 text-rose-600 hover:text-rose-800 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                          title="Remover recesso"
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                ))
              })()}
            </div>

            {/* Formulário para Adicionar Sábado com Recesso */}
            {canManage && (
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-1 items-end">
                <div className="sm:col-span-4 space-y-1">
                  <div className="flex items-center justify-between">
                    <Label className="text-[11px]">Data do Sábado de Recesso</Label>
                    {newRecessDate && (
                      <span className="text-[10px] text-indigo-600 font-mono">
                        {formatDate(newRecessDate)}
                      </span>
                    )}
                  </div>
                  <DatePickerBR value={newRecessDate} onChange={(val) => setNewRecessDate(val)} />
                </div>
                <div className="sm:col-span-6 space-y-1">
                  <Label className="text-[11px]">Nome / Motivo do Recesso</Label>
                  <Input
                    placeholder="Ex: Sábado de Páscoa ou Recesso Municipal"
                    value={newRecessName}
                    onChange={(e) => setNewRecessName(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleAddRecess}
                    className="w-full text-xs h-9"
                  >
                    <Plus className="h-3.5 w-3.5 mr-1" />
                    Adicionar
                  </Button>
                </div>
              </div>
            )}
          </div>

          {canManage && (
            <div className="pt-3 border-t flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <Button
                  onClick={handleSaveYearAndHolidays}
                  disabled={savingYear || syncingCalendar}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white w-full sm:w-auto"
                >
                  {savingYear ? 'Salvando...' : 'Salvar Ano Letivo e Datas'}
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  onClick={handleSyncCalendarDates}
                  disabled={savingYear || syncingCalendar}
                  className="border-indigo-300 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 w-full sm:w-auto"
                  title="Sincroniza as datas das aulas respeitando a data de início e os recessos configurados"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 mr-1.5 ${syncingCalendar ? 'animate-spin' : ''}`}
                  />
                  {syncingCalendar ? 'Sincronizando...' : 'Sincronizar Calendário de Sábados'}
                </Button>
              </div>

              <p className="text-[11px] text-muted-foreground">
                As datas salvas definem o cálculo de corte de idade (01/03) e a geração de sábados.
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Modal: Cadastrar Novo Ano Letivo */}
      <Dialog open={newYearModalOpen} onOpenChange={setNewYearModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Criar Novo Ano Letivo</DialogTitle>
            <DialogDescription className="text-xs">
              Informe o ano de 4 dígitos para cadastrar um novo ciclo no{' '}
              <strong>CEP-Coligação Espírita Progressista</strong>.
            </DialogDescription>
          </DialogHeader>

          <div className="py-2 space-y-2 text-xs">
            <Label>Ano Letivo (4 dígitos)</Label>
            <Input
              type="number"
              placeholder="Ex: 2028"
              value={newYearInput}
              onChange={(e) => setNewYearInput(parseInt(e.target.value, 10) || 0)}
            />
            <p className="text-[11px] text-muted-foreground">
              O novo ano será criado com status <em>planejado</em> e campos vazios prontos para
              configuração ou replicação.
            </p>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setNewYearModalOpen(false)}>
              Cancelar
            </Button>
            <Button
              size="sm"
              onClick={handleCreateNewYear}
              className="bg-indigo-600 hover:bg-indigo-700 text-white"
            >
              Criar Ano Letivo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal: Alterar Janela de Feriado / Recesso */}
      <Dialog open={editJanelaModalOpen} onOpenChange={setEditJanelaModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-indigo-700 dark:text-indigo-400">
              <Calendar className="h-4 w-4" />
              Alterar Janela de Feriado / Recesso
            </DialogTitle>
            <DialogDescription className="text-xs">
              Atualize o nome e as datas de início e fim da janela cadastrada para o ano letivo{' '}
              {selectedYearNum}.
            </DialogDescription>
          </DialogHeader>

          <div className="py-2 space-y-3 text-xs">
            <div className="space-y-1">
              <Label className="text-xs font-semibold">Nome / Motivo do Recesso *</Label>
              <Input
                placeholder="Ex: Sábado de Páscoa ou Recesso Municipal"
                value={editJanelaNome}
                onChange={(e) => setEditJanelaNome(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-semibold">Data de Início *</Label>
                  {editJanelaStart && (
                    <span className="text-[10px] text-indigo-600 font-mono">
                      {formatDate(editJanelaStart)}
                    </span>
                  )}
                </div>
                <DatePickerBR value={editJanelaStart} onChange={(val) => setEditJanelaStart(val)} />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-semibold">Data de Fim *</Label>
                  {editJanelaEnd && (
                    <span className="text-[10px] text-indigo-600 font-mono">
                      {formatDate(editJanelaEnd)}
                    </span>
                  )}
                </div>
                <DatePickerBR value={editJanelaEnd} onChange={(val) => setEditJanelaEnd(val)} />
              </div>
            </div>

            {editingGroupJanelaIds.length > 1 && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded p-2">
                Este período agrupa <strong>{editingGroupJanelaIds.length} sábados</strong> do
                recesso. Ao salvar, as janelas dos sábados dentro do novo período serão recriadas
                com o novo nome e período (o resto do calendário não é afetado).
              </p>
            )}
            <p className="text-[11px] text-muted-foreground">
              A alteração será validada contra sobreposições com outras janelas cadastradas. Para
              aplicar ao calendário após salvar, utilize o botão &quot;Sincronizar Calendário de
              Sábados&quot;.
            </p>
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setEditJanelaModalOpen(false)}
              disabled={savingEditJanela}
            >
              Cancelar
            </Button>
            <Button
              size="sm"
              onClick={handleSaveEditJanela}
              disabled={savingEditJanela}
              className="bg-indigo-600 hover:bg-indigo-700 text-white"
            >
              {savingEditJanela ? 'Salvando...' : 'Salvar Alteração'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal: Confirmar Exclusão de Janela de Feriado / Recesso */}
      <Dialog
        open={deleteRecessModalOpen}
        onOpenChange={(open) => {
          if (!deletingRecess) {
            setDeleteRecessModalOpen(open)
            if (!open) setRecessToDeleteIndex(null)
          }
        }}
      >
        <DialogContent
          className="max-w-md"
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-600">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              Excluir Janela de Recesso / Feriado
            </DialogTitle>
            <DialogDescription className="text-xs">
              Você está prestes a remover a janela de feriado/recesso{' '}
              <strong>{recessToDeleteGroup?.nome || ''}</strong> do calendário do ano letivo{' '}
              {selectedYearNum}.
            </DialogDescription>
          </DialogHeader>

          <div className="py-2 space-y-2 text-xs text-slate-700 dark:text-slate-300">
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 space-y-1.5">
              <p className="font-semibold text-rose-800 dark:text-rose-300 flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                Esta ação é irreversível e definitiva.
              </p>
              <ul className="list-disc list-inside text-rose-700 dark:text-rose-400 space-y-1 text-[11px]">
                {recessToDeleteGroup && recessToDeleteGroup.janelas.length > 1 && (
                  <li>
                    Esta faixa agrupa <strong>{recessToDeleteGroup.janelas.length} sábados</strong>{' '}
                    do recesso; todas as janelas serão removidas juntas.
                  </li>
                )}
                <li>
                  A janela de recesso/feriado será desvinculada deste ano letivo no{' '}
                  <strong>Sistema Infanto-CEP</strong>.
                </li>
                <li>
                  Os sábados anteriormente bloqueados por este feriado poderão voltar a constar como
                  dias letivos regulares após a sincronização do calendário.
                </li>
              </ul>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Deseja realmente confirmar a exclusão da janela{' '}
              <strong className="text-slate-900 dark:text-slate-100">
                {recessToDeleteGroup?.nome || ''}
              </strong>
              ?
            </p>
          </div>

          <DialogFooter className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setDeleteRecessModalOpen(false)
                setRecessToDeleteIndex(null)
              }}
              disabled={deletingRecess}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={handleConfirmRemoveRecess}
              disabled={deletingRecess}
              className="bg-rose-600 hover:bg-rose-700 text-white"
            >
              {deletingRecess ? 'Excluindo...' : 'Sim, Excluir Janela'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
