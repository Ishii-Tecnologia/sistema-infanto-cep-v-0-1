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
 * MESMA REGRA do hook (pocketbase/hooks/natal_attendance_pct.pb.js):
 *   - Ano letivo ativo: coleção ano_letivo, status = "ativo"
 *     (fallbacks: system_settings.school_year → maior ano cadastrado);
 *   - Denominador: aulas (lessons, year numérico = ano ativo) com chamada
 *     lançada PARA a criança no ano ativo — qualquer sala (Set por lesson_id:
 *     a criança só entra uma vez por aula, mesmo com chamadas repetidas);
 *   - Numerador: dessas aulas, as com status "present" OU "justified";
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

/** Ano letivo ativo com os MESMOS fallbacks do hook. */
export async function getActiveNatalYear(): Promise<number> {
  const active = await schoolYearService.getActive().catch(() => null)
  if (active?.ano) return active.ano

  // Fallback 1: system_settings.school_year (JSON com campo year)
  try {
    const item = await pb.collection('system_settings').getFirstListItem('key = "school_year"')
    const parsed = typeof item.value === 'string' ? JSON.parse(item.value) : item.value
    const year = typeof parsed === 'object' && parsed ? Number(parsed.year) : NaN
    if (Number.isFinite(year) && year > 0) return year
  } catch {
    // sem configuração: segue para o próximo fallback
  }

  // Fallback 2: maior ano cadastrado
  return getLatestAno()
}

/**
 * Busca lessons e attendances do ano ativo e devolve o mapa child_id ->
 * percentuais (mesma chave child_id usada pelo pctByChild do
 * NatalFamilyDialog/NatalLaunchDialog).
 *
 * Otimização v0.0.235: as presenças são baixadas JÁ FILTRADAS pelas aulas do
 * ano ativo (grupos de 30 lesson_ids por filtro OR — PocketBase não indexa
 * consultas OR muito grandes), em vez de baixar a tabela inteira. O resultado
 * é idêntico: attendances só entram no cálculo se lesson_id pertencer às
 * aulas do ano. Consumido pelo cache da página (contexts/NatalPctContext.tsx),
 * que busca UMA VEZ ao montar /festa-natal.
 */
export async function fetchNatalAttendancePctLocal(): Promise<NatalAttendancePctResponse> {
  const year = await getActiveNatalYear()
  if (!year) return { year: 0, children: {} }

  // Aulas do ano ativo (qualquer sala) — year é campo numérico: comparação
  // numérica direta, sem aspas (filtros PocketBase nunca com aspas simples).
  const lessons = await pb.collection('lessons').getFullList<Lesson>({
    filter: `year = ${year}`,
    requestKey: null,
  })

  const lessonIds = lessons.map((lesson) => lesson.id)
  const lessonExists: Record<string, boolean> = {}
  for (const id of lessonIds) lessonExists[id] = true

  // Presenças das aulas do ano ativo, em lotes de 30 lesson_ids (OR) — nunca
  // a tabela inteira (o ano anterior ficaria na resposta).
  const attendances = lessonIds.length ? await fetchAttendancesByLessons(lessonIds) : []

  // childId -> Set de lesson_ids COM chamada lançada p/ ela
  const childLessons: Record<string, Record<string, boolean>> = {}
  // childId -> Set de lesson_ids presentes/justificadas
  const childPresent: Record<string, Record<string, boolean>> = {}

  for (const att of attendances) {
    if (!att.lesson_id || !lessonExists[att.lesson_id]) continue // aula de outro ano
    if (att.person_kind === 'guardian') continue // só crianças
    const childId = att.child_id
    if (!childId) continue

    if (!childLessons[childId]) childLessons[childId] = {}
    childLessons[childId][att.lesson_id] = true

    if (att.status === 'present' || att.status === 'justified') {
      if (!childPresent[childId]) childPresent[childId] = {}
      childPresent[childId][att.lesson_id] = true
    }
  }

  const children: Record<string, ChildAttendancePct> = {}
  for (const childId of Object.keys(childLessons)) {
    const totalLessons = Object.keys(childLessons[childId]).length
    const presentCount = Object.keys(childPresent[childId] || {}).length
    const pct =
      totalLessons > 0 ? Math.min(100, Math.round((presentCount / totalLessons) * 1000) / 10) : 0
    children[childId] = { total_lessons: totalLessons, present: presentCount, pct }
  }

  return { year, children }
}
