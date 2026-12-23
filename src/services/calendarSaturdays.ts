import { schoolYearService } from '@/services/schoolYear'
import { lessonService } from '@/services/lessons'
import { AnoLetivo, Lesson, SabadoLetivo } from '@/types'
import { toIsoDateOnly } from '@/services/calendarGenerator'

const nextIsoDay = (isoDate: string): string => {
  const dt = new Date(`${isoDate}T12:00:00Z`)
  dt.setUTCDate(dt.getUTCDate() + 1)
  return dt.toISOString().split('T')[0]
}

const lastSaturdayOfNovemberFallback = (year: number): string => {
  const lastNovDay = new Date(Date.UTC(year, 11, 0, 12, 0, 0))
  while (lastNovDay.getUTCDay() !== 6) {
    lastNovDay.setUTCDate(lastNovDay.getUTCDate() - 1)
  }
  return lastNovDay.toISOString().split('T')[0]
}

/**
 * Fonte ÚNICA dos sábados usados em /calendario e /presenca: lê o ano letivo,
 * filtra os sábados pelo intervalo Início → Encerramento (ou pelas janelas de
 * feriado configuradas — a mesma defesa do Calendário) e devolve as AULAS
 * (lessons) correspondentes às datas de sábado LETIVO, já com planos por sala.
 *
 * Sábados de recesso/feriado/evento NÃO viram aula — não há chamada a lançar.
 *
 * Desempenho: as aulas do ano são buscadas em paralelo com a leitura do ano
 * letivo, e sábados + janelas são lidos em paralelo (mesmas consultas, sem
 * alterar o resultado).
 */
export async function loadCalendarSaturdays(
  anoNum: number,
): Promise<{ sabs: SabadoLetivo[]; lessons: Lesson[] }> {
  // Não depende do ano letivo: dispara já. O catch evita rejeição não tratada
  // caso a leitura do ano falhe antes do await abaixo.
  const allLessonsPromise = lessonService.getAll(anoNum)
  allLessonsPromise.catch(() => {})

  const anoRec: AnoLetivo | null = await schoolYearService.getByAno(anoNum)
  let sabs: SabadoLetivo[] = []
  if (anoRec) {
    const [allSabs, janelas] = await Promise.all([
      schoolYearService.getSabados(anoRec.id),
      schoolYearService.getJanelas(anoRec.id).catch(() => []),
    ])
    const startIso = anoRec.data_inicio ? toIsoDateOnly(anoRec.data_inicio) : ''
    const endIso = anoRec.data_fim
      ? toIsoDateOnly(anoRec.data_fim)
      : lastSaturdayOfNovemberFallback(anoRec.ano)
    if (startIso && endIso) {
      const janelaDates = new Set(
        janelas.flatMap((j) => {
          const ini = j.data_inicio ? toIsoDateOnly(j.data_inicio) : ''
          const fim = j.data_fim ? toIsoDateOnly(j.data_fim) : ''
          const dates: string[] = []
          if (ini && fim) {
            let cur = ini
            while (cur <= fim && dates.length < 400) {
              dates.push(cur)
              cur = nextIsoDay(cur)
            }
          } else if (ini) {
            dates.push(ini)
          }
          return dates
        }),
      )
      sabs = allSabs.filter((s) => {
        const d = s.data ? toIsoDateOnly(s.data) : ''
        if (!d) return true
        return (d >= startIso && d <= endIso) || janelaDates.has(d)
      })
    } else {
      sabs = allSabs
    }
  }

  const letivoDates = new Set(
    sabs.filter((s) => s.tipo === 'letivo').map((s) => (s.data ? toIsoDateOnly(s.data) : '')),
  )
  // Aulas (lessons) nos sábados letivos — a mesma lista que o Calendário deriva.
  const allLessons = await allLessonsPromise
  const lessons = allLessons.filter((l) => l.date && letivoDates.has(l.date.slice(0, 10)))

  return { sabs, lessons }
}
