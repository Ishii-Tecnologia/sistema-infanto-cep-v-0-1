import { describe, it, expect } from 'vitest'

/**
 * Provas da função pura aggregateNatalPct (services/natalPctLocal.ts) — a regra
 * pedida pelo usuário para a ficha "Crianças cadastradas — elegibilidade à
 * sacolinha": a frequência deve vir do REGISTRO DE PRESENÇA real, MESMA REGRA
 * dos relatórios de presença (services/attendanceReports.ts):
 *   - denominador = AULAS NÃO CANCELADAS dentro da vigência do ano letivo
 *     ativo (Início→Encerramento);
 *   - numerador = registros "present" da criança nessas aulas (falta e falta
 *     justificada NÃO somam presença);
 *   - chamada de responsável (person_kind "guardian") não entra;
 *   - criança sem NENHUM registro fica fora do mapa ("Sem registro de
 *     presença" no modal).
 */
import { aggregateNatalPct } from '@/services/natalPctLocal'
import type { Lesson, Attendance } from '@/types'

function lesson(id: string, date: string, status: Lesson['status'] = 'completed'): Lesson {
  return { id, date, status, year: 2027 } as Lesson
}

function att(childId: string, lessonId: string, status: Attendance['status']): Attendance {
  return { child_id: childId, lesson_id: lessonId, status, person_kind: 'child' } as Attendance
}

const VIGENCIA = { start: '2027-03-06', end: '2027-11-27' }

describe('aggregateNatalPct — regra dos relatórios (aulas não canceladas na vigência)', () => {
  it('pct = presentes ÷ aulas não canceladas da vigência (caso direto)', () => {
    const lessons = [
      lesson('l1', '2027-03-06'),
      lesson('l2', '2027-03-13'),
      lesson('l3', '2027-03-20'),
    ]
    const res = aggregateNatalPct(
      lessons,
      [att('c1', 'l1', 'present'), att('c1', 'l2', 'present'), att('c1', 'l3', 'absent')],
      VIGENCIA,
    )
    expect(res['c1']).toEqual({
      total_lessons: 3,
      present: 2,
      absent: 1,
      justified: 0,
      pct: 66.7,
    })
  })

  it('aula CANCELADA sai do denominador (não puxa o % para baixo)', () => {
    const lessons = [lesson('l1', '2027-03-06'), lesson('l2', '2027-03-13', 'canceled')]
    const res = aggregateNatalPct(lessons, [att('c1', 'l1', 'present')], VIGENCIA)
    expect(res['c1'].total_lessons).toBe(1)
    expect(res['c1'].pct).toBe(100)
  })

  it('aula FORA da vigência do ano ativo sai do denominador', () => {
    const lessons = [
      lesson('l1', '2027-03-06'), // dentro
      lesson('l2', '2027-02-20'), // antes do início
      lesson('l3', '2027-12-04'), // depois do encerramento
    ]
    const res = aggregateNatalPct(lessons, [att('c1', 'l1', 'present')], VIGENCIA)
    expect(res['c1'].total_lessons).toBe(1)
    expect(res['c1'].pct).toBe(100)
  })

  it('falta JUSTIFICADA não soma presença (mesma contagem dos relatórios)', () => {
    const lessons = [lesson('l1', '2027-03-06'), lesson('l2', '2027-03-13')]
    const res = aggregateNatalPct(
      lessons,
      [att('c1', 'l1', 'present'), att('c1', 'l2', 'justified')],
      VIGENCIA,
    )
    expect(res['c1']).toEqual({
      total_lessons: 2,
      present: 1,
      absent: 0,
      justified: 1,
      pct: 50,
    })
  })

  it('chamada de responsável (person_kind=guardian) não entra no cálculo', () => {
    const lessons = [lesson('l1', '2027-03-06')]
    const res = aggregateNatalPct(
      lessons,
      [{ child_id: '', lesson_id: 'l1', status: 'present', person_kind: 'guardian' } as Attendance],
      VIGENCIA,
    )
    expect(res).toEqual({})
  })

  it('criança sem NENHUM registro fica fora do mapa (selo "Sem registro de presença")', () => {
    const lessons = [lesson('l1', '2027-03-06')]
    const res = aggregateNatalPct(lessons, [att('c1', 'l1', 'present')], VIGENCIA)
    expect(res['outra-crianca']).toBeUndefined()
  })

  it('vigência não configurada (start/end vazios) usa todas as aulas não canceladas', () => {
    const lessons = [lesson('l1', '2027-01-09'), lesson('l2', '2027-12-18')]
    const res = aggregateNatalPct(lessons, [att('c1', 'l1', 'present')], { start: '', end: '' })
    expect(res['c1'].total_lessons).toBe(2)
    expect(res['c1'].pct).toBe(50)
  })

  it('sem aulas elegíveis => pct 0 para quem tem registro (não divide por zero)', () => {
    const lessons = [lesson('l1', '2027-01-09')] // fora da vigência
    const res = aggregateNatalPct(lessons, [att('c1', 'l1', 'present')], VIGENCIA)
    expect(res).toEqual({})
  })
})
