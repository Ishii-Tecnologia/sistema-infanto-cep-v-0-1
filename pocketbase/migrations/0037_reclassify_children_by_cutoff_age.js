/// <reference path="../pb_data/types.d.ts" />
/**
 * Reclassifica crianças pela idade em 01/03 do ano letivo ATIVO (idêntica à
 * regra do frontend `classifyClassroomByBirthDate`, src/lib/academic.ts):
 * - lê as faixas etárias de system_settings.classrooms (id, minAge, maxAge);
 * - idade da criança em 01/03 do ano ativo (idade "completa até 01/03");
 * - abaixo da idade mínima → "Pré" (classroom vazio) — idade null equivale a Pré;
 * - dentro de uma faixa → sala da faixa (A, B, C, D);
 * - acima da maior faixa configurada → última sala (Sala D), como o frontend.
 * Idempotente: grava só onde a sala gravada difere da regra.
 */
migrate(
  (app) => {
    // 1. Ano letivo ativo → ano do corte de 01/03 (fallback: ano corrente)
    let cutoffYear = new Date().getFullYear()
    try {
      const activeYear = app.findFirstRecordByFilter('ano_letivo', "status = 'ativo'")
      if (activeYear && activeYear.getInt('ano') > 0) {
        cutoffYear = activeYear.getInt('ano')
      } else {
        throw new Error('ano_letivo ativo sem ano')
      }
    } catch (fallbackErr) {
      try {
        const sy = app.findFirstRecordByFilter('system_settings', "key = 'school_year'")
        const val = sy && sy.get('value')
        const parsed = typeof val === 'string' ? JSON.parse(val) : val
        if (parsed && parsed.year) cutoffYear = parsed.year
      } catch (_) {
        // mantém o ano corrente
      }
    }

    // 2. Faixas etárias vigentes (system_settings.classrooms)
    let rooms = [
      { id: 'A', minAge: 3, maxAge: 5 },
      { id: 'B', minAge: 6, maxAge: 8 },
      { id: 'C', minAge: 9, maxAge: 11 },
      { id: 'D', minAge: 12, maxAge: 14 },
    ]
    try {
      const s = app.findFirstRecordByFilter('system_settings', "key = 'classrooms'")
      const raw = s && s.get('value')
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
      if (Array.isArray(parsed) && parsed.length > 0) {
        rooms = parsed
          .filter((r) => r && r.id)
          .map((r) => ({ id: String(r.id), minAge: Number(r.minAge), maxAge: Number(r.maxAge) }))
          .filter((r) => !isNaN(r.minAge) && !isNaN(r.maxAge))
      }
    } catch (_) {
      // mantém o padrão acima
    }
    const sorted = [...rooms].sort((a, b) => a.minAge - b.minAge)

    // No JSVM o DateTime não é um Date JS: lê a string ISO por partes.
    const ageOnCutoff = (birthDate) => {
      const s = birthDate ? String(birthDate) : ''
      const match = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
      if (!match) return null
      const y = parseInt(match[1], 10)
      const m = parseInt(match[2], 10)
      const d = parseInt(match[3], 10)
      let age = cutoffYear - y
      if (m > 3 || (m === 3 && d > 1)) age -= 1
      return Math.max(0, age)
    }

    const classroomForAge = (age) => {
      if (age === null) return '' // Pré
      for (const room of sorted) {
        if (age >= room.minAge && age <= room.maxAge) return room.id
      }
      if (sorted.length === 0) return ''
      if (age < sorted[0].minAge) return '' // Pré (abaixo da menor faixa)
      return sorted[sorted.length - 1].id // acima da maior faixa → última sala
    }

    // 3. Reclassifica todas as crianças ativas. A coluna `classroom` (select
    // obrigatório) só aceita A/B/C/D — criança "Pré" (abaixo da idade mínima)
    // fica na MENOR faixa, como o frontend de classificação já fazia, e a
    // chamada não a lista (filtro por faixa em src/lib/childRoomPlacement.ts).
    const childCol = app.findCollectionByNameOrId('children')
    const records = app.findRecordsByFilter(childCol, 'active = true', 'name', 0, 0)
    let changed = 0
    for (const child of records) {
      const target = classroomForAge(ageOnCutoff(child.getDateTime('birth_date')))
      const current = child.getString('classroom')
      if (target !== current && target !== '') {
        child.set('classroom', target)
        app.save(child)
        changed += 1
      }
    }
    console.log(
      `[0037] Reclassificação por idade em 01/03/${cutoffYear}: ${changed} crianças atualizadas`,
    )
  },
  (app) => {
    // rollback: nenhuma ação — a reclassificação é reversível rodando a regra de novo
  },
)
