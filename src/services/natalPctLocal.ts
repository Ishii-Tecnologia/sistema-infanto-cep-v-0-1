import pb from '@/lib/pocketbase/client'
import { schoolYearService } from '@/services/schoolYear'
import { Attendance, Lesson } from '@/types'
import { ChildAttendancePct, NatalAttendancePctResponse } from '@/services/natalEligibility'

/**
 * Percentual de presença por criança no ano letivo ATIVO — Festa de Natal —
 * calculado NO PRÓPRIO FRONTEND (navegador).
 *
 * Motivo: o backend de produção vinha executando uma versão antiga do hook
 * natal_attendance_pct.pb.js mesmo após publish — a rota respondia 200 em
 * ~0.3ms, sem varrer presenças (e o frontend tratava a resposta vazia como
 * "Sem registro de presença"). O cálculo passa a ser feito a partir dos dados
 * que o app já pode ler; a rota do servidor continua existindo, mas deixou de
 * ser a fonte da UI.
 *
 * MESMA REGRA dos relatórios de presença (services/attendanceReports.ts):
 *   - Ano letivo ativo: coleção ano_letivo, status = "ativo"
 *     (fallbacks: system_settings.school_year → maior ano cadastrado);
 *   - Denominador: AULAS NÃO CANCELADAS (status != "canceled") do ano ativo
 *     DENTRO DA VIGÊNCIA (Início→Encerramento do ano_letivo ativo; sem
 *     intervalo configurado, todas as aulas do ano);
 *   - Numerador: registros de presença REAIS da criança nessas aulas
 *     (status "present"). Falta e falta justificada NÃO somam presença
 *     (mesma contagem de presents/absents/justified dos relatórios);
 *   - person_kind = "guardian" é excluído ('' legado pré-0032 conta como
 *     criança — só "guardian" é chamada de responsável);
 *   - Percentual 0–100, arredondado em 1 casa, teto em 100;
 *   - Criança sem NENHUM attendance no ano fica fora do mapa (o diálogo mostra
 *     o selo neutro "Sem registro de presença").
 */

/** Tamanho do lote de lesson_ids por filtro OR (PocketBase não indexa OR grande). */
const ATTENDANCE_BATCH_SIZE = 30

/**
 * Baixa attendances de um conjunto de lesson_ids em lotes de filtros OR
 * (lesson_id = "a" || lesson_id = "b" || ...), paginando cada lote até
 * esgotar. Aspas duplas: ids não contêm aspas, mas o filtro é string.
 */
async function fetchAttendancesByLessons(lessonIds: string[]): Promise<Attendance[]> {
  const all: Attendance[] = []
  for (let i = 0; i < lessonIds.length; i += ATTENDANCE_BATCH_SIZE) {
    const batch = lessonIds.slice(i, i + ATTENDANCE_BATCH_SIZE)
    const filter = batch.map((id) => `lesson_id = "${id}"`).join(' || ')
    const items = await pb.collection('attendances').getFullList<Attendance>({
      filter,
      requestKey: null,
    })
    all.push(...items)
  }
  return all
}

/** Maior `ano` cadastrado em ano_letivo (último fallback do hook). */
async function getLatestAno(): Promise<number> {
  const all = await pb.collection('ano_letivo').getList(1, 1, {
    sort: '-ano',
    requestKey: null,
  })
  const first = all.items[0] as { ano?: number } | undefined
  return first?.ano ?? 0
}

/** Dia "YYYY-MM-DD" de uma data PocketBase ("2027-03-06 00:00:00.000Z" etc.). */
function isoDay(value: string | undefined): string {
  return (value || '').slice(0, 10)
}

/**
 * Ano letivo ativo + vigência (Início→Encerramento), com os MESMOS fallbacks do
 * hook. `start`/`end` vazios = vigência não configurada (todas as aulas do ano).
 */
export async function getActiveNatalYearVigencia(): Promise<{
  year: number
  start: string
  end: string
}> {
  const active = await schoolYearService.getActive().catch(() => null)
  if (active?.ano) {
    return { year: active.ano, start: isoDay(active.data_inicio), end: isoDay(active.data_fim) }
  }

  // Fallback 1: system_settings.school_year (JSON com campo year)
  let year = 0
  try {
    const item = await pb.collection('system_settings').getFirstListItem('key = "school_year"')
    const parsed = typeof item.value === 'string' ? JSON.parse(item.value) : item.value
    const parsedYear = typeof parsed === 'object' && parsed ? Number(parsed.year) : NaN
    if (Number.isFinite(parsedYear) && parsedYear > 0) year = parsedYear
  } catch {
    // sem configuração: segue para o próximo fallback
  }
  if (!year) year = await getLatestAno()
  return { year, start: '', end: '' }
}

/** Ano letivo ativo (mantido para compatibilidade com quem só precisa do ano). */
export async function getActiveNatalYear(): Promise<number> {
  return (await getActiveNatalYearVigencia()).year
}

/**
 * CÁLCULO PURO (testável): agrega as presenças por criança a partir das aulas
 * não canceladas da vigência e dos registros de presença reais — a MESMA regra
 * dos relatórios de presença (attendanceReports.processReport):
 * total_lessons = aulas elegíveis; present/absent/justified = contagem de
 * registros da criança nessas aulas; pct = present / total_lessons (0–100,
 * 1 casa). Criança sem NENHUM registro fica fora do mapa.
 */
export function aggregateNatalPct(
  lessons: Lesson[],
  attendances: Attendance[],
  vigencia: { start: string; end: string },
): Record<string, ChildAttendancePct> {
  // 1. Aulas elegíveis do ano ativo: NÃO canceladas e dentro da vigência
  //    (Início→Encerramento; extremos abertos quando não configurados).
  const lessonEligible: Record<string, boolean> = {}
  for (const lesson of lessons) {
    if (lesson.status === 'canceled') continue
    const day = isoDay(lesson.date)
    if (!day) continue
    if (vigencia.start && day < vigencia.start) continue
    if (vigencia.end && day > vigencia.end) continue
    lessonEligible[lesson.id] = true
  }

  // 2. Agrega os registros de presença reais por criança (mesma contagem dos
  //    relatórios: present/absent/justified; guardian excluído).
  const childCounts: Record<string, { present: number; absent: number; justified: number }> = {}
  for (const att of attendances) {
    if (!att.lesson_id || !lessonEligible[att.lesson_id]) continue // aula fora/cancelada
    if (att.person_kind === 'guardian') continue // só crianças
    const childId = att.child_id
    if (!childId) continue

    if (!childCounts[childId]) childCounts[childId] = { present: 0, absent: 0, justified: 0 }
    if (att.status === 'present') childCounts[childId].present++
    else if (att.status === 'absent') childCounts[childId].absent++
    else if (att.status === 'justified') childCounts[childId].justified++
  }

  // 3. Percentual: presentes ÷ aulas não canceladas da vigência (1 casa, teto 100).
  const totalLessons = Object.keys(lessonEligible).length
  const children: Record<string, ChildAttendancePct> = {}
  for (const childId of Object.keys(childCounts)) {
    const counts = childCounts[childId]
    const pct =
      totalLessons > 0 ? Math.min(100, Math.round((counts.present / totalLessons) * 1000) / 10) : 0
    children[childId] = {
      total_lessons: totalLessons,
      present: counts.present,
      absent: counts.absent,
      justified: counts.justified,
      pct,
    }
  }
  return children
}

/**
 * Busca lessons e attendances do ano ativo e devolve o mapa child_id ->
 * percentuais (mesma chave child_id usada pelo pctByChild do
 * NatalFamilyDialog/NatalLaunchDialog/NatalChildListDialog).
 *
 * A presenças são baixadas JÁ FILTRADAS pelas aulas do ano ativo (grupos de 30
 * lesson_ids por filtro OR — PocketBase não indexa consultas OR muito grandes),
 * em vez de baixar a tabela inteira. A seleção de aulas elegíveis (não
 * canceladas, dentro da vigência) e a agregação ficam em aggregateNatalPct.
 * Consumido pelo cache da página (contexts/NatalPctContext.tsx), que busca UMA
 * VEZ ao montar /festa-natal.
 */
export async function fetchNatalAttendancePctLocal(): Promise<NatalAttendancePctResponse> {
  const { year, start, end } = await getActiveNatalYearVigencia()
  if (!year) return { year: 0, children: {} }

  // Aulas do ano ativo (qualquer sala) — year é campo numérico: comparação
  // numérica direta, sem aspas (filtros PocketBase nunca com aspas simples).
  const lessons = await pb.collection('lessons').getFullList<Lesson>({
    filter: `year = ${year}`,
    requestKey: null,
  })

  const lessonIds = lessons.map((lesson) => lesson.id)

  // Presenças das aulas do ano ativo, em lotes de 30 lesson_ids (OR) — nunca
  // a tabela inteira (o ano anterior ficaria na resposta).
  const attendances = lessonIds.length ? await fetchAttendancesByLessons(lessonIds) : []

  return { year, children: aggregateNatalPct(lessons, attendances, { start, end }) }
}
