import pb from '@/lib/pocketbase/client'
import { getClassroomScope, classroomScopeToChildFilter } from '@/services/classroomScope'
import { loadCalendarSaturdays } from '@/services/calendarSaturdays'
import { toIsoDateOnly } from '@/services/calendarGenerator'
import { schoolYearService } from '@/services/schoolYear'
import {
  Lesson,
  Child,
  ClassroomId,
  ClassroomInfo,
  Attendance,
  AttendanceStatus,
  Family,
  Guardian,
} from '@/types'
import { photoDisplayUrl } from '@/services/photos'
import { expectedClassroomForChild } from '@/lib/childRoomPlacement'

/** Divide uma lista em lotes de no máximo `size` itens. */
function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) {
    out.push(list.slice(i, i + size))
  }
  return out
}

export interface AttendanceReportFilter {
  classroomId: ClassroomId | 'ALL'
  /** 'all' = vigência completa do ano letivo escolhido; 'month' = um mês da vigência. */
  periodType: 'month' | 'all'
  month?: number // 1-12
  year?: number
}

export interface ChildAttendanceSummary {
  childId: string
  childName: string
  classroom: ClassroomId
  photoUrl?: string
  /** 'child' (padrão) ou 'guardian' (responsável participante da Sala D). */
  personKind?: 'child' | 'guardian'
  totalLessons: number
  presents: number
  absents: number
  justified: number
  percentage: number
  consecutiveAbsences: number
  isLowAttendance: boolean
  warningReason?: string
  details: Array<{
    lessonId: string
    lessonDate: string
    sessionNumber?: number
    theme: string
    status: AttendanceStatus | 'unregistered'
    justification?: string
    notes?: string
  }>
}

export interface LessonAttendanceSummary {
  lessonId: string
  sessionNumber?: number
  date: string
  centralTheme: string
  thematicBlock?: string
  status: 'scheduled' | 'completed' | 'canceled'
  cancelReason?: string
  totalExpected: number
  presents: number
  absents: number
  justified: number
  rate: number // % presente
  isCanceled: boolean
  isHighestAbsenceRate?: boolean
}

export interface AttendanceReportData {
  lessons: Lesson[]
  children: Child[]
  attendances: Attendance[]
  childSummaries: ChildAttendanceSummary[]
  lessonSummaries: LessonAttendanceSummary[]
  totalActiveLessons: number
  overallAverageRate: number
  totalPresentCount: number
  totalAbsentCount: number
  totalJustifiedCount: number
  lowAttendanceCount: number
  criticalSaturday?: LessonAttendanceSummary
}

/** Um registro de chamada é de RESPONSÁVEL (Sala D)? */
function isGuardianAttendance(att: Attendance): boolean {
  return att.person_kind === 'guardian' || (!att.child_id && !!att.guardian_id)
}

/** Chave de chamada de um participante: id puro (criança) ou guardian:<id>. */
function participantKey(kind: 'child' | 'guardian', id: string): string {
  return kind === 'guardian' ? `guardian:${id}` : id
}

export const attendanceReportService = {
  /**
   * Carrega os dados brutos necessários para relatórios:
   * Aulas, Crianças ativas, Chamadas registradas e Responsáveis da Sala D.
   *
   * Presenças: restritas à vigência do ano letivo ativo — MESMA fonte de
   * loadCalendarSaturdays (ano_letivo: Início → Encerramento). Sem intervalo
   * configurado, usa 01/01 a 31/12 do ano. O filtro é via relação
   * (lesson_id.date), pois attendances não tem campo de data.
   */
  async loadReportData(year?: number): Promise<{
    lessons: Lesson[]
    children: Child[]
    attendances: Attendance[]
    salaDGuardians: Guardian[]
    /** Nº de aulas cujas presenças não puderam ser carregadas (falha de rede/429). */
    attendanceLoadFailures?: number
    /** True quando não há registro de ano_letivo para o ano pedido (vigência padrão). */
    anoLetivoNaoEncontrado?: boolean
    /** Faixas etárias das salas (system_settings.classrooms) usadas na classificação. */
    classrooms?: ClassroomInfo[]
    /** Data base das idades (age_base_date do ano letivo; fallback 01/03 do ano). */
    ageBaseDate?: string
  }> {
    // FONTE ÚNICA: sábados letivos do Calendário (mesma definição de /calendario
    // e /presenca). Aulas do relatório = lessons nas datas tipo='letivo'
    // dentro da vigência do ano letivo ativo — não canceladas aqui (o
    // processReport mantém canceladas como linha informativa).
    if (!year) {
      return { lessons: [], children: [], attendances: [], salaDGuardians: [] }
    }
    // Falhas de carga de presenças contadas (e não engolidas): a página avisa
    // quando > 0, para nenhum "0 presenças" aparecer silenciosamente.
    let attendanceLoadFailures = 0
    const scope = getClassroomScope(pb.authStore.record as any)
    const scopeFilter = classroomScopeToChildFilter(scope)
    const childFilter = ['active = true', scopeFilter].filter(Boolean).join(' && ')

    // Responsáveis da Sala D: professores com sala diferente de D (ou sem sala)
    // não os enxergam — falha segura no mesmo espírito do escopo de crianças.
    const canSeeSalaDGuardians = scope === 'all' || scope === 'D'
    const guardiansPromise: Promise<Guardian[]> = canSeeSalaDGuardians
      ? pb.collection('guardians').getFullList<Guardian>({
          filter: 'participa_sala_aula = true',
          sort: 'name',
          expand: 'family_id',
          requestKey: null,
        })
      : Promise.resolve([])

    // Vigência do ano letivo ativo (mesma fonte do Calendário): registro único
    // e barato, lido antes para restringir as aulas consideradas. Sem intervalo
    // configurado, usa 01/01 a 31/12 do próprio ano.
    const anoRec = await schoolYearService.getByAno(year)
    const startIso = anoRec?.data_inicio ? toIsoDateOnly(anoRec.data_inicio) : `${year}-01-01`
    const endIso = anoRec?.data_fim ? toIsoDateOnly(anoRec.data_fim) : `${year}-12-31`
    // Data base das idades: age_base_date do ano letivo pedido, com fallback
    // 01/03 dele — MESMA referência que a chamada (/presenca) usa para montar
    // o roster da sala.
    const ageBaseDate = anoRec?.age_base_date
      ? toIsoDateOnly(anoRec.age_base_date)
      : `${year}-03-01`
    // Ano sem registro em ano_letivo: a vigência usada é a padrão (01/01→31/12)
    // e a página avisa o operador — pode explicar números menores que o esperado.
    const anoLetivoNaoEncontrado = !anoRec

    // Faixas etárias das salas: MESMA configuração que a chamada usa para
    // classificar cada criança na sala da sua faixa etária.
    const classroomsPromise: Promise<ClassroomInfo[]> = pb
      .collection('system_settings')
      .getFirstListItem<{ value: ClassroomInfo[] }>("key='classrooms'")
      .then((s) => (Array.isArray(s?.value) ? s.value : []))
      .catch(() => [])

    const [calendarResult, children, salaDGuardians, classrooms] = await Promise.all([
      loadCalendarSaturdays(year),
      pb.collection('children').getFullList<Child>({
        filter: childFilter,
        sort: 'name',
        expand: 'family_id',
        requestKey: null,
      }),
      guardiansPromise,
      classroomsPromise,
    ])

    // Aulas do Calendário dentro da vigência do ano (fonte idêntica a
    // /calendario e /presenca) — e NÃO filtro por relação (lesson_id.date) na
    // consulta de presenças: neste backend o filtro de retro-relação SEM o
    // operador "?" casa de forma inconsistente (Anabella Pereira dos Santos,
    // com presença na aula de 06/03/2027 dentro da vigência, aparecia com 0
    // presenças no relatório). O join é feito aqui, em memória: as presenças
    // contadas são exatamente as das aulas do Calendário, à prova de falhas de
    // sintaxe de filtro do SDK.
    const lessons = calendarResult.lessons.filter((lesson) => {
      const rawDate = lesson.date ? lesson.date.slice(0, 10) : ''
      if (!rawDate) return false
      return rawDate >= startIso && rawDate <= endIso
    })

    // Presenças: TODAS as aulas envolvidas, em uma consulta por lesson_id
    // (campo direto — sem relação no filtro). Consultas em lotes de 25 IDs
    // mantêm a URL bem dentro dos limites; o agrupamento em memória dispensa o
    // expand de lesson_id (o join já foi feito acima) e o expand pesado das
    // relações child/guardian.
    //
    // À PROVA DE FALHA SILENCIOSA: antes, um lote que falhasse (URL longa,
    // 429, timeout) era engolido por `.catch(() => [])` e o relatório exibia
    // 0 presenças para TODAS as crianças — mesmo com a chamada lançada no
    // banco (caso Anabella Pereira dos Santos, aula 06/03/2027 Sala A).
    // Agora: lote menor e, em caso de falha, repetição aula a aula; erros
    // ficam registrados no console em vez de sumirem.
    // Sem `sort` no attendances: a ordem é irrelevante (o join é em memória por
    // lesson_id+child_id e a dedup é por id) e o campo usado no sort pode não
    // existir em alguma cópia do banco — um 400 aqui derrubaria o lote inteiro
    // e zeraria as presenças silenciosamente.
    const fetchAttendancesForLesson = async (lessonId: string): Promise<Attendance[]> => {
      try {
        return await pb.collection('attendances').getFullList<Attendance>({
          filter: `lesson_id = "${lessonId}"`,
          requestKey: null,
        })
      } catch (err) {
        const status = (err as any)?.status || (err as any)?.statusCode
        // Sessão expirada (401): propaga — engolir aqui esconderia o problema
        // e exibiria 0 presenças com a chamada lançada no banco.
        if (status === 401) throw err
        console.error(`Falha ao carregar presenças da aula ${lessonId}:`, err)
        attendanceLoadFailures++
        return []
      }
    }

    const fetchAttendanceChunk = async (chunkIds: string[]): Promise<Attendance[]> => {
      try {
        return await pb.collection('attendances').getFullList<Attendance>({
          filter: chunkIds.map((id) => `lesson_id = "${id}"`).join(' || '),
          requestKey: null,
        })
      } catch (err) {
        console.error('Falha no lote de presenças; repetindo aula a aula:', err)
        const perLesson = await Promise.all(chunkIds.map(fetchAttendancesForLesson))
        return perLesson.flat()
      }
    }

    const lessonIds = lessons.map((l) => l.id)
    const attendanceLists = await Promise.all(chunk(lessonIds, 25).map(fetchAttendanceChunk))

    // Dedup por id: garante que nenhuma chamada conte em dobro e que a lista
    // final tenha exatamente um registro por linha do banco.
    const attendancesById = new Map<string, Attendance>()
    for (const att of attendanceLists.flat()) {
      if (att && att.id) attendancesById.set(att.id, att)
    }
    const attendances = [...attendancesById.values()]

    return {
      lessons,
      children,
      attendances,
      salaDGuardians,
      attendanceLoadFailures,
      anoLetivoNaoEncontrado,
      classrooms,
      ageBaseDate,
    }
  },

  /**
   * Processa os relatórios com base nos filtros selecionados:
   * - Filtra as aulas do período e da sala selecionada.
   * - Aulas canceladas NÃO entram na contagem de frequência das crianças.
   * - Calcula presenças, ausências, faltas justificadas, taxa percentual e faltas consecutivas.
   * - Destaca crianças com frequência abaixo de 70% ou 2+ faltas consecutivas.
   * - Identifica os sábados com maior número/taxa de faltas.
   * - Sala D (ou "Todas"): responsáveis marcados (participa_sala_aula) entram
   *   como participantes, com presença resolvida pelos registros
   *   person_kind='guardian' (chave guardian:<id>).
   */
  processReport(
    rawData: {
      lessons: Lesson[]
      children: Child[]
      attendances: Attendance[]
      salaDGuardians?: Guardian[]
      /** Faixas etárias das salas (de loadReportData) p/ classificar o roster. */
      classrooms?: ClassroomInfo[]
      /** Data base das idades (age_base_date do ano letivo). */
      ageBaseDate?: string
    },
    filter: AttendanceReportFilter,
  ): AttendanceReportData {
    const { lessons, children, attendances } = rawData
    const salaDGuardians = rawData.salaDGuardians || []

    // 1. Filtrar aulas pelo período escolhido
    // - 'all' (Ano Completo): aulas já vieram restritas à vigência do ano
    //   letivo escolhido (loadReportData) — sem restrição adicional.
    // - 'month' (Mês): restringe ao mês/ano escolhidos.
    // Tipos inesperados são tolerados para não zerar o relatório numa
    // mudança futura do seletor.
    const filterPeriod = filter.periodType === 'month' ? 'month' : 'all'
    const filteredLessons = lessons.filter((lesson) => {
      // Extrair data normalizada (YYYY-MM-DD)
      const rawDate = lesson.date ? lesson.date.slice(0, 10) : ''
      if (!rawDate) return false

      if (filterPeriod === 'month' && filter.month) {
        const lessonDate = new Date(rawDate + 'T12:00:00Z')
        const lessonMonth = lessonDate.getUTCMonth() + 1
        const lessonYear = lessonDate.getUTCFullYear()
        if (filter.year && lessonYear !== filter.year) return false
        return lessonMonth === filter.month
      }

      // 'all': sem restrição adicional além da vigência do ano
      return true
    })

    // Aulas ativas do período (desconsiderando aulas com status 'canceled')
    const activeLessons = filteredLessons.filter((l) => l.status !== 'canceled')

    // 2. Filtrar crianças pela sala escolhida — MESMA LISTA DA CHAMADA
    // (/presenca): classificação por idade na data base do ano letivo
    // (expectedClassroomForChild, MESMO serviço de filterChildrenForClassroomRoster),
    // e NÃO pelo campo classroom gravado, que pode estar desatualizado. Fora de
    // qualquer faixa ("Pré", menor que a Idade Mín. da Sala A) a criança NÃO
    // entra em nenhuma sala — igual na chamada. Sem configuração de salas
    // disponível, cai no campo gravado (comportamento antigo).
    const hasRosterConfig =
      Array.isArray(rawData.classrooms) && rawData.classrooms.length > 0 && !!filter.year
    const childrenForFilter: Child[] = hasRosterConfig
      ? children
          .map((child) => ({
            child,
            expected: expectedClassroomForChild(
              child,
              rawData.classrooms as ClassroomInfo[],
              filter.year as number,
              rawData.ageBaseDate,
            ),
          }))
          .filter((entry) => entry.expected !== null)
          .map((entry) => ({ ...entry.child, classroom: entry.expected as ClassroomId }))
      : children

    const filteredChildren = childrenForFilter.filter((child) => {
      if (filter.classroomId === 'ALL') return true
      return child.classroom === filter.classroomId
    })

    // Responsáveis da Sala D entram quando o filtro inclui a sala D
    // (sala D selecionada ou "Todas as salas"). Salas A/B/C: só crianças.
    const rosterGuardians: Guardian[] =
      filter.classroomId === 'ALL' || filter.classroomId === 'D' ? salaDGuardians : []

    // Mapeamento rápido de chamadas:
    // - crianças: `lessonId_childId`
    // - responsáveis (Sala D): `lessonId_guardian:<guardianId>`
    const attMap = new Map<string, Attendance>()
    for (const att of attendances) {
      if (isGuardianAttendance(att)) {
        if (att.guardian_id) {
          attMap.set(`${att.lesson_id}_${participantKey('guardian', att.guardian_id)}`, att)
        }
      } else if (att.child_id) {
        attMap.set(`${att.lesson_id}_${participantKey('child', att.child_id)}`, att)
      }
    }

    // Resumo de frequência de um participante (criança OU responsável da Sala D)
    const buildParticipantSummary = (
      kind: 'child' | 'guardian',
      participantId: string,
      participantName: string,
      classroom: ClassroomId,
      photoUrl?: string,
    ): ChildAttendanceSummary => {
      const pKey = participantKey(kind, participantId)
      let presents = 0
      let absents = 0
      let justified = 0

      // Detalhes cronológicos por aula ativa do período
      const details: ChildAttendanceSummary['details'] = []

      // Rastreamento de faltas consecutivas nas aulas ativas
      let consecutiveAbsences = 0
      let maxConsecutiveAbsences = 0

      for (const lesson of activeLessons) {
        const key = `${lesson.id}_${pKey}`
        const att = attMap.get(key)
        const dateStr = lesson.date ? lesson.date.slice(0, 10) : ''

        if (att) {
          if (att.status === 'present') {
            presents++
            consecutiveAbsences = 0
          } else if (att.status === 'absent') {
            absents++
            consecutiveAbsences++
            if (consecutiveAbsences > maxConsecutiveAbsences) {
              maxConsecutiveAbsences = consecutiveAbsences
            }
          } else if (att.status === 'justified') {
            justified++
            consecutiveAbsences = 0
          }

          details.push({
            lessonId: lesson.id,
            lessonDate: dateStr,
            sessionNumber: lesson.session_number,
            theme: lesson.central_theme,
            status: att.status,
            justification: att.justification,
            notes: att.notes,
          })
        } else {
          // Não houve registro de chamada lançado para o participante nesta aula
          details.push({
            lessonId: lesson.id,
            lessonDate: dateStr,
            sessionNumber: lesson.session_number,
            theme: lesson.central_theme,
            status: 'unregistered',
          })
        }
      }

      const totalLessons = activeLessons.length
      // % de presença calculada sobre o total de aulas realizadas no período
      // (Se não houver aulas no período, porcentagem é 100%)
      const percentage = totalLessons > 0 ? Math.round((presents / totalLessons) * 100) : 100

      // Destaque de frequência baixa: abaixo de 70% OU 2 ou mais faltas consecutivas
      const hasConsecutiveAbsenceAlert = maxConsecutiveAbsences >= 2
      const isPercentageLow = totalLessons > 0 && percentage < 70
      const isLowAttendance = totalLessons > 0 && (isPercentageLow || hasConsecutiveAbsenceAlert)

      let warningReason: string | undefined
      if (isPercentageLow && hasConsecutiveAbsenceAlert) {
        warningReason = `Frequência de ${percentage}% e ${maxConsecutiveAbsences} faltas consecutivas`
      } else if (isPercentageLow) {
        warningReason = `Frequência de ${percentage}% (abaixo do mínimo de 70%)`
      } else if (hasConsecutiveAbsenceAlert) {
        warningReason = `${maxConsecutiveAbsences} faltas consecutivas no período`
      }

      return {
        childId: pKey,
        childName: participantName,
        classroom,
        photoUrl,
        personKind: kind,
        totalLessons,
        presents,
        absents,
        justified,
        percentage,
        consecutiveAbsences: maxConsecutiveAbsences,
        isLowAttendance,
        warningReason,
        details,
      }
    }

    // 3. Processar visão por participante (crianças + responsáveis da Sala D)
    const childSummaries: ChildAttendanceSummary[] = filteredChildren.map((child) =>
      buildParticipantSummary(
        'child',
        child.id,
        child.name,
        child.classroom,
        photoDisplayUrl(child) || undefined,
      ),
    )

    for (const guardian of rosterGuardians) {
      childSummaries.push(
        buildParticipantSummary(
          'guardian',
          guardian.id,
          guardian.name,
          'D',
          photoDisplayUrl(guardian) || undefined,
        ),
      )
    }

    // 4. Processar visão por aula (taxa de presença e faltas por sábado letivo)
    const lessonSummaries: LessonAttendanceSummary[] = filteredLessons.map((lesson) => {
      const isCanceled = lesson.status === 'canceled'
      const dateStr = lesson.date ? lesson.date.slice(0, 10) : ''

      if (isCanceled) {
        return {
          lessonId: lesson.id,
          sessionNumber: lesson.session_number,
          date: dateStr,
          centralTheme: lesson.central_theme,
          thematicBlock: lesson.thematic_block,
          status: 'canceled',
          cancelReason: lesson.cancel_reason || 'Aula cancelada no calendário institucional',
          totalExpected: 0,
          presents: 0,
          absents: 0,
          justified: 0,
          rate: 0,
          isCanceled: true,
        }
      }

      let presents = 0
      let absents = 0
      let justified = 0

      for (const child of filteredChildren) {
        const key = `${lesson.id}_${participantKey('child', child.id)}`
        const att = attMap.get(key)
        if (att) {
          if (att.status === 'present') presents++
          else if (att.status === 'absent') absents++
          else if (att.status === 'justified') justified++
        }
      }

      for (const guardian of rosterGuardians) {
        const key = `${lesson.id}_${participantKey('guardian', guardian.id)}`
        const att = attMap.get(key)
        if (att) {
          if (att.status === 'present') presents++
          else if (att.status === 'absent') absents++
          else if (att.status === 'justified') justified++
        }
      }

      const totalExpected = filteredChildren.length + rosterGuardians.length
      // Taxa de presença do sábado
      const rate = totalExpected > 0 ? Math.round((presents / totalExpected) * 100) : 0

      return {
        lessonId: lesson.id,
        sessionNumber: lesson.session_number,
        date: dateStr,
        centralTheme: lesson.central_theme,
        thematicBlock: lesson.thematic_block,
        status: lesson.status,
        cancelReason: lesson.cancel_reason,
        totalExpected,
        presents,
        absents,
        justified,
        rate,
        isCanceled: false,
      }
    })

    // 5. Identificar o sábado ativo com maior número/taxa de faltas
    const activeLessonSummaries = lessonSummaries.filter((l) => !l.isCanceled)
    let maxAbsenceCount = -1
    let criticalSaturday: LessonAttendanceSummary | undefined

    for (const item of activeLessonSummaries) {
      const totalUnattended = item.absents + item.justified
      if (totalUnattended > maxAbsenceCount && totalUnattended > 0) {
        maxAbsenceCount = totalUnattended
        criticalSaturday = item
      }
    }

    if (criticalSaturday) {
      for (const item of lessonSummaries) {
        if (item.lessonId === criticalSaturday.lessonId) {
          item.isHighestAbsenceRate = true
        }
      }
    }

    // 6. Totais globais
    const totalPresentCount = childSummaries.reduce((acc, c) => acc + c.presents, 0)
    const totalAbsentCount = childSummaries.reduce((acc, c) => acc + c.absents, 0)
    const totalJustifiedCount = childSummaries.reduce((acc, c) => acc + c.justified, 0)
    const totalExpectedSlots = childSummaries.length * activeLessons.length
    const overallAverageRate =
      totalExpectedSlots > 0 ? Math.round((totalPresentCount / totalExpectedSlots) * 100) : 100
    const lowAttendanceCount = childSummaries.filter((c) => c.isLowAttendance).length

    return {
      lessons: filteredLessons,
      children: filteredChildren,
      attendances,
      childSummaries,
      lessonSummaries,
      totalActiveLessons: activeLessons.length,
      overallAverageRate,
      totalPresentCount,
      totalAbsentCount,
      totalJustifiedCount,
      lowAttendanceCount,
      criticalSaturday,
    }
  },
}
