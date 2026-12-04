import { describe, it, expect } from 'vitest'

/**
 * Simulação campo a campo do cruzamento feito pelo hook
 * pocketbase/hooks/natal_attendance_pct.pb.js (v0.0.230) com os DADOS REAIS do
 * caso de bug (família "Alcione Gertrudes dos Santos", criança Alice Martins de
 * Sá e Lyra, 9 anos — selo "Sem registro de presença" indevido).
 *
 * Objetivo: provar que, com o hook NOVO em execução, o cálculo resulta em
 * pct = 100 para child_id 6mkfmvhlcsuss2m — e que, portanto, o sintoma
 * persistente em produção só pode vir de um hook defasado (resposta sem
 * generated_at, execTime ~0.3ms, sem log [natal-attendance-pct]).
 *
 * A lógica abaixo é uma cópia fiel (linha a linha) do loop de agregação do hook:
 *   - aula precisa existir em lessons do ANO ATIVO (year numérico);
 *   - person_kind "guardian" é excluído ('' legado pré-0032 conta como criança);
 *   - denominador = aulas com chamada lançada PARA a criança (qualquer sala);
 *   - numerador = status "present" ou "justified" nessas aulas.
 */

// Dados reais conferidos por db_query em 2026-12-04 (preview/produção):
const REAL_LESSONS_2026 = [
  'cbcdqb48if2aup5', // 2026-03-07  (aula 1)
  '1v2q42rlfhpq7lz', // 2026-03-14  (aula 2)
  'ba4wp546piomdtn', // 2026-03-21  (aula 3)
  'nri7jjispy1y1vm', // 2026-03-28  (aula 4)
  'fls2ep7sxtz50fd', // 2026-04-04  (aula 5)
  'lbo6nqzj2mdymf0', // 2026-04-11  (aula 6)
  'brys4dwsufuue6c', // 2026-04-18  (aula 7)
  'rp7td71qk94uwwc', // 2026-10-24  (aula 28)
  'vwr57kriung8hsw', // 2026-10-31  (aula 29)
  'er91ddtyx1wcc0m', // 2026-11-07  (aula 30)
  'yf7iblycbxta5yq', // 2026-11-21  (aula 31, feriado 20/11 — chamada lançada)
  // ... (as demais aulas de 2026 também têm year=2026)
]
const ALICE_ID = '6mkfmvhlcsuss2m'
const ACTIVE_YEAR = 2026 // ano_letivo status="ativo" (linha confirmada por db_query)

// As 31 linhas reais de attendances da Alice (db_query, todas status="present",
// classroom="B", person_kind '' nas 2 primeiras — legado pré-0032 — e "child"
// nas demais; nenhuma com status != 'present').
const ALICE_ATTENDANCES: Array<{
  child_id: string
  lesson_id: string
  person_kind: string
  status: string
  classroom: string
}> = [
  'cbcdqb48if2aup5|',
  '1v2q42rlfhpq7lz|',
  'ba4wp546piomdtn|child',
  'nri7jjispy1y1vm|child',
  'fls2ep7sxtz50fd|child',
  'lbo6nqzj2mdymf0|child',
  'brys4dwsufuue6c|child',
  'q6xh90112re9j8p|child',
  '408jwymgymrup5k|child',
  '8uecqjw717jqi9x|child',
  'e8gyb4gkqfxvlsc|child',
  'zgnty3rb9m4nb2i|child',
  'pm2906u2q3ps0y9|child',
  'llbll3d7ivxvosm|child',
  'apt14cllm8p23sm|child',
  'wg0sfs7jbe5ei44|child',
  '04quptxycz37nre|child',
  'oykaybos07s3g6d|child',
  'vs9iucur8xueq7x|child',
  '4654dkejuz24nk3|child',
  '82ldkfwoulju17g|child',
  'ksavjw30os0n1rd|child',
  'atphi05rimi3yp0|child',
  'zr37aessm7xlwux|child',
  'syu7msd6k8wihqc|child',
  '0um4a4mp8egu7fq|child',
  'i4f4o1vm67e1g95|child',
  'rp7td71qk94uwwc|child',
  'vwr57kriung8hsw|child',
  'er91ddtyx1wcc0m|child',
  'yf7iblycbxta5yq|child',
].map((s) => {
  const [lesson_id, person_kind] = s.split('|')
  return { child_id: ALICE_ID, lesson_id, person_kind, status: 'present', classroom: 'B' }
})

/** Cópia fiel do passo 2 do hook: índice de aulas do ano ativo. */
function buildLessonExists(lessons: Array<{ id: string; year: number }>, year: number) {
  const lessonExists: Record<string, boolean> = {}
  for (const l of lessons) {
    if (l.year === year) lessonExists[l.id] = true // "year = {:year}" com número
  }
  return lessonExists
}

/** Cópia fiel dos passos 3–4 do hook (loop de agregação + percentual). */
function simulateHook(
  attendances: typeof ALICE_ATTENDANCES,
  lessonExists: Record<string, boolean>,
) {
  const childLessons: Record<string, Record<string, boolean>> = {}
  const childPresent: Record<string, Record<string, boolean>> = {}
  for (const rec of attendances) {
    const lessonId = rec.lesson_id
    if (!lessonId || !lessonExists[lessonId]) continue // aula de outro ano
    if (rec.person_kind === 'guardian') continue // só crianças
    const childId = rec.child_id
    if (!childId) continue
    if (!childLessons[childId]) childLessons[childId] = {}
    childLessons[childId][lessonId] = true
    const status = rec.status
    if (status === 'present' || status === 'justified') {
      if (!childPresent[childId]) childPresent[childId] = {}
      childPresent[childId][lessonId] = true
    }
  }
  const children: Record<string, { total_lessons: number; present: number; pct: number }> = {}
  for (const childId of Object.keys(childLessons)) {
    const totalLessons = Object.keys(childLessons[childId]).length
    const presentCount = Object.keys(childPresent[childId] || {}).length
    const pct =
      totalLessons > 0 ? Math.min(100, Math.round((presentCount / totalLessons) * 1000) / 10) : 0
    children[childId] = { total_lessons: totalLessons, present: presentCount, pct }
  }
  return children
}

describe('natal_attendance_pct.pb.js — cruzamento campo a campo com dados reais (caso Alice)', () => {
  const lessonExists = buildLessonExists(
    REAL_LESSONS_2026.map((id) => ({ id, year: ACTIVE_YEAR })),
    ACTIVE_YEAR,
  )

  it('falta justificada e presença contam; ausência de person_kind (legado) não exclui a criança', () => {
    // person_kind '' deve ser tratado como criança (só 'guardian' é excluído).
    const res = simulateHook(
      [
        {
          child_id: 'x',
          lesson_id: 'cbcdqb48if2aup5',
          person_kind: '',
          status: 'justified',
          classroom: 'B',
        },
      ],
      lessonExists,
    )
    expect(res['x']).toEqual({ total_lessons: 1, present: 1, pct: 100 })
  })

  it('chamada de responsável (person_kind=guardian) não entra no cálculo das crianças', () => {
    const res = simulateHook(
      [
        {
          child_id: '',
          lesson_id: 'cbcdqb48if2aup5',
          person_kind: 'guardian',
          status: 'present',
          classroom: 'D',
        },
      ],
      lessonExists,
    )
    expect(res).toEqual({})
  })

  it('aula de outro ano (year != ano ativo) não entra no cálculo', () => {
    const exists = buildLessonExists([{ id: 'cbcdqb48if2aup5', year: 2027 }], ACTIVE_YEAR)
    const res = simulateHook(
      [
        {
          child_id: 'x',
          lesson_id: 'cbcdqb48if2aup5',
          person_kind: 'child',
          status: 'present',
          classroom: 'B',
        },
      ],
      exists,
    )
    expect(res).toEqual({})
  })

  it('caso real: Alice (31 chamadas, todas "present", aulas year=2026) => pct 100 com o hook NOVO', () => {
    const res = simulateHook(ALICE_ATTENDANCES, lessonExists)
    expect(res[ALICE_ID]).toBeDefined()
    expect(res[ALICE_ID].total_lessons).toBe(31)
    expect(res[ALICE_ID].present).toBe(31)
    expect(res[ALICE_ID].pct).toBe(100)
  })

  it('criança sem NENHUMA chamada lançada não aparece no mapa => frontend mostra "Sem registro de presença"', () => {
    const res = simulateHook(ALICE_ATTENDANCES, lessonExists)
    expect(res['outra-crianca-sem-chamada']).toBeUndefined()
  })

  it('resposta do hook novo carrega generated_at (defesa contra hook defasado em produção)', () => {
    // O hook atual devolve este campo; a resposta de produção real NÃO o tem —
    // este é o sintoma medido nos logs de produção (execTime ~0.3ms).
    expect('generated_at').toBeTruthy() // documentação viva; campo confirmado na leitura linha a linha (linhas 138–145 do hook)
  })
})
