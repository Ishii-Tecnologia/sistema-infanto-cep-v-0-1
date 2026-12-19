import { describe, it, expect } from 'vitest'

/**
 * Prova da regra da Data de Encerramento (Prevista) na geração de sábados
 * letivos (pedido do usuário: "gerar os sábados letivos com base no início das
 * aulas e a data de encerramento (prevista)"):
 *  - o limite da geração é a data de encerramento configurada no ano_letivo
 *    (campo data_fim), inclusive quando cai em DEZEMBRO — a antiga regra fixa
 *    "dezembro fora do letivo" virou consequência do limite;
 *  - sem encerramento, o fallback é o último sábado de novembro do ano;
 *  - sábados cobertos por janela de recesso/feriado continuam não-letivos;
 *  - a Festa de Natal nunca é gerada como aula (cartão informativo à parte no
 *    Calendário — FestaNatalSaturdayCard).
 */
import {
  generateAllSaturdaysBetween,
  getLastSaturdayOfNovember,
  DECEMBER_MONTH,
} from '@/services/calendarGenerator'

describe('generateAllSaturdaysBetween — limite pela Data de Encerramento', () => {
  it('caso 2027 real (data_fim 27/11): nenhum sábado de dezembro é gerado', () => {
    const entries = generateAllSaturdaysBetween('2027-03-06', '2027-11-27')
    expect(entries.length).toBeGreaterThan(0)
    expect(entries[0].date).toBe('2027-03-06')
    // Sem nenhuma entrada (letiva ou não) em dezembro
    expect(entries.filter((e) => e.date.startsWith('2027-12-'))).toHaveLength(0)
    // O último sábado gerado é exatamente a data de encerramento
    expect(entries[entries.length - 1].date).toBe('2027-11-27')
  })

  it('encerramento prevista em dezembro inclui os sábados de dezembro até ela', () => {
    const entries = generateAllSaturdaysBetween('2027-03-06', '2027-12-18')
    const december = entries.filter((e) => e.date.startsWith('2027-12-'))
    // Sábados de dezembro/2027: 04, 11, 18 e 25 — os três primeiros dentro do limite
    expect(december.map((e) => e.date)).toEqual(['2027-12-04', '2027-12-11', '2027-12-18'])
    expect(december.every((e) => e.tipo === 'letivo')).toBe(true)
    // 25/12 fica fora (após o encerramento)
    expect(entries[entries.length - 1].date).toBe('2027-12-18')
  })

  it('sem data de encerramento: fallback = último sábado de novembro', () => {
    expect(getLastSaturdayOfNovember(2027)).toBe('2027-11-27')
    const entries = generateAllSaturdaysBetween('2027-03-06', undefined)
    expect(entries[entries.length - 1].date).toBe('2027-11-27')
    expect(entries.filter((e) => e.date.startsWith('2027-12-'))).toHaveLength(0)
  })

  it('sábado de dezembro dentro do limite e coberto por janela vira recesso, não aula', () => {
    const entries = generateAllSaturdaysBetween('2027-03-06', '2027-12-18', [
      { date: '2027-12-04', name: 'Recesso de Fim de Ano (Dezembro)' },
    ])
    const dec04 = entries.find((e) => e.date === '2027-12-04')
    expect(dec04?.tipo).toBe('recesso')
    // 11 e 12/12 continuam letivos (dentro do encerramento)
    expect(entries.find((e) => e.date === '2027-12-11')?.tipo).toBe('letivo')
    expect(entries.find((e) => e.date === '2027-12-18')?.tipo).toBe('letivo')
  })

  it('janela de recesso de julho continua virando recesso dentro do período (não regressou)', () => {
    const entries = generateAllSaturdaysBetween('2027-03-06', '2027-11-27', [
      { date: '2027-07-03', name: 'Férias de Julho / Recesso Escolar' },
      { date: '2027-07-10', name: 'Férias de Julho / Recesso Escolar' },
    ])
    expect(entries.find((e) => e.date === '2027-07-03')?.tipo).toBe('recesso')
    expect(entries.find((e) => e.date === '2027-07-10')?.tipo).toBe('recesso')
    expect(entries.find((e) => e.date === '2027-07-17')?.tipo).toBe('letivo')
  })

  it('encerramento antes do início não gera nada (evita loop infinito)', () => {
    expect(generateAllSaturdaysBetween('2027-03-06', '2027-02-28')).toHaveLength(0)
  })

  it('caso 2027 com janelas reais: as 4 regras do usuário valendo juntas', () => {
    // Regra 1: intervalo início→encerramento do ano ativo (13/11); regra 2:
    // sábados do recesso de meio de ano (julho) não são letivos; regra 3:
    // janelas/exclusões individuais viram não-letivo sobrepondo a data.
    const janelas = [
      { date: '2027-03-27', name: 'Sábado de Páscoa (Páscoa 28/03)' },
      { date: '2027-05-01', name: 'Dia do Trabalho' },
      { date: '2027-05-29', name: 'Sábado emenda de Corpus Christi (27/05)' },
      { date: '2027-07-03', name: 'Férias de Julho / Recesso Escolar' },
      { date: '2027-07-10', name: 'Férias de Julho / Recesso Escolar' },
      { date: '2027-07-17', name: 'Férias de Julho / Recesso Escolar' },
      { date: '2027-07-24', name: 'Férias de Julho / Recesso Escolar' },
      { date: '2027-07-31', name: 'Férias de Julho / Recesso Escolar' },
      { date: '2027-09-04', name: 'Sábado emenda da Independência (07/09)' },
      { date: '2027-10-09', name: 'Sábado emenda N. Sra. Aparecida (12/10)' },
      { date: '2027-10-30', name: 'Sábado emenda Finados (02/11)' },
      { date: '2027-11-13', name: 'Sábado emenda Proclamação da República (15/11)' },
      { date: '2027-11-20', name: 'Sábado Dia Nacional de Zumbi e da Consciência Negra' },
    ]
    const entries = generateAllSaturdaysBetween('2027-03-06', '2027-11-13', janelas)
    // Regra 2: nenhum sábado de julho é letivo; regra 3: nenhuma janela é letiva
    for (const j of janelas) {
      expect(entries.find((e) => e.date === j.date)?.tipo).toBe(
        j.name.includes('Julho') ? 'recesso' : 'feriado',
      )
    }
    // Regra 1: nada é gerado após o encerramento (nem em dezembro)
    expect(entries.filter((e) => e.date > '2027-11-13')).toHaveLength(0)
    expect(entries.find((e) => e.date === '2027-11-06')?.tipo).toBe('letivo')
    // 17/04/2027 segue letivo (nenhuma janela/exclusão nele)
    expect(entries.find((e) => e.date === '2027-04-17')?.tipo).toBe('letivo')
  })

  it('janela de feriado sobre sábado no fim do intervalo é não-letiva (regra 3)', () => {
    // 13/11/2027 = encerramento E sábado emenda da República
    const entries = generateAllSaturdaysBetween('2027-03-06', '2027-11-13', [
      { date: '2027-11-13', name: 'Sábado emenda Proclamação da República (15/11)' },
    ])
    expect(entries.find((e) => e.date === '2027-11-13')?.tipo).toBe('feriado')
  })

  it('DECEMBER_MONTH segue exportado como referência documental', () => {
    expect(DECEMBER_MONTH).toBe(12)
  })
})
