/// <reference path="../pb_data/types.d.ts" />
/**
 * Remarcação em massa das salas das crianças pela IDADE na data de corte
 * 01/03 do ano letivo ativo — idêntica à regra do frontend
 * `classifyClassroomByAge` + `calculateAgeOnCutoffDate` (src/lib/academic.ts):
 * - lê as faixas etárias de system_settings.classrooms (id, minAge, maxAge);
 * - idade da criança "completa até" a data base do ano letivo ativo
 *   (age_base_date do ano_letivo, por padrão 01/03 do ano);
 * - idade dentro de uma faixa → sala da faixa (A, B, C, D);
 * - idade ABAIXO da menor faixa ("Pré") → MENOR sala (A): o campo `classroom`
 *   é select obrigatório sem valor "Pré" — é lá que as Pré-Selecionadas ficam
 *   gravadas hoje; as telas as tratam por idade (badge "Pré" e fora da chamada,
 *   src/lib/childRoomPlacement.ts), então gravar em A mantém tudo alinhado;
 * - idade ACIMA da maior faixa → última sala, como o frontend;
 * - criança sem data de nascimento → não tocar.
 * Idempotente: grava só onde a sala gravada difere da regra. Rodar de novo
 * não muda nada.
 */
migrate(
  (app) => {
    // 1. Ano letivo ativo → corte (age_base_date ou 01/03 do ano; fallback 01/03/2027)
    let cutoffYear = 2027
    let baseYear = 2027
    let baseMonth = 3
    let baseDay = 1
    try {
      const activeYear = app.findFirstRecordByFilter('ano_letivo', "status = 'ativo'")
      if (activeYear && activeYear.getInt('ano') > 0) {
        cutoffYear = activeYear.getInt('ano')
        const iso = String(activeYear.getDateTime('age_base_date') || '')
        const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/)
        if (m) {
          baseYear = parseInt(m[1], 10)
          baseMonth = parseInt(m[2], 10)
          baseDay = parseInt(m[3], 10)
        } else {
          baseYear = cutoffYear
        }
      } else {
        throw new Error('ano_letivo ativo sem ano')
      }
    } catch (fallbackErr) {
      try {
        const sy = app.findFirstRecordByFilter('system_settings', "key = 'school_year'")
        const raw = sy && sy.get('value')
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
        if (parsed && parsed.year) {
          cutoffYear = Number(parsed.year)
          baseYear = cutoffYear
        }
        const ageBase = parsed && parsed.ageBaseDate ? String(parsed.ageBaseDate) : ''
        const m = ageBase.match(/^(\d{4})-(\d{2})-(\d{2})/)
        if (m) {
          baseYear = parseInt(m[1], 10)
          baseMonth = parseInt(m[2], 10)
          baseDay = parseInt(m[3], 10)
        }
      } catch (_) {
        // mantém 01/03/2027
      }
    }

    // 2. Faixas etárias vigentes (system_settings.classrooms)
    let rooms = [
      { id: 'A', minAge: 5, maxAge: 8 },
      { id: 'B', minAge: 9, maxAge: 12 },
      { id: 'C', minAge: 13, maxAge: 99 },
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

    // Sala deve pertencer aos valores do select `classroom` (A/B/C/D) para poder ser gravada.
    let allowed = ['A', 'B', 'C', 'D']
    try {
      const childCol = app.findCollectionByNameOrId('children')
      const classroomField = childCol.fields.getByName('classroom')
      const values = classroomField && classroomField.get('values')
      if (Array.isArray(values) && values.length > 0) {
        allowed = values.map((v) => String(v))
      }
    } catch (_) {
      // mantém A/B/C/D
    }

    // No JSVM o DateTime não é um Date JS: lê a string ISO por partes.
    const ageOnCutoff = (birthDate) => {
      const s = birthDate ? String(birthDate) : ''
      const match = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
      if (!match) return null
      const y = parseInt(match[1], 10)
      const mo = parseInt(match[2], 10)
      const d = parseInt(match[3], 10)
      let age = baseYear - y
      if (mo > baseMonth || (mo === baseMonth && d > baseDay)) age -= 1
      return Math.max(0, age)
    }

    // Mesma regra de classifyClassroomByAge: faixa exata; abaixo do mínimo →
    // primeira sala (Pré fica em A); acima do máximo → última sala.
    const classroomForAge = (age) => {
      if (age === null) return null // sem nascimento → não tocar
      for (const room of sorted) {
        if (age >= room.minAge && age <= room.maxAge && allowed.indexOf(room.id) !== -1) {
          return room.id
        }
      }
      if (sorted.length === 0) return null
      if (age < sorted[0].minAge) return sorted[0].id // Pré → gravada na menor sala
      const last = sorted[sorted.length - 1].id
      return allowed.indexOf(last) !== -1 ? last : null
    }

    // 3. Reclassifica as crianças ativas em lotes de 100 (countRecords com
    // filter não funciona neste JSVM; varre com findRecordsByFilter + offset).
    const childColName = 'children'
    const pageSize = 100
    let offset = 0
    let changed = 0
    let skippedNoBirth = 0
    const perTarget = {}
    const perSource = {}
    let batch
    do {
      batch = app.findRecordsByFilter(childColName, 'active = true', 'name', pageSize, offset)
      for (const child of batch) {
        const current = child.getString('classroom')
        const birthRaw = String(child.getDateTime('birth_date') || '')
        const age = ageOnCutoff(birthRaw)
        if (age === null) {
          skippedNoBirth += 1
          continue
        }
        const target = classroomForAge(age)
        if (target === null || target === current) continue
        child.set('classroom', target)
        app.save(child)
        changed += 1
        perSource[current] = (perSource[current] || 0) + 1
        perTarget[target] = (perTarget[target] || 0) + 1
      }
      offset += batch.length
    } while (batch.length === pageSize)

    const roomIds = ['A', 'B', 'C', 'D'].filter((id) => allowed.indexOf(id) !== -1)
    const perRoomLog = roomIds
      .map((id) => `${id}=${perTarget[id] || 0}`)
      .concat(['sem sala=' + (perTarget[''] || 0)])
      .join(', ')
    const sourceLog = Object.keys(perSource)
      .map((id) => `${id || '(vazia)'}→${perSource[id]}`)
      .join(', ')
    console.log(
      `[0057] Remarcação de salas por idade no corte ${String(baseDay).padStart(2, '0')}/${String(baseMonth).padStart(2, '0')}/${baseYear}: ${changed} crianças atualizadas (por sala destino: ${perRoomLog}); sem nascimento (não tocadas): ${skippedNoBirth}${sourceLog ? '; origem: ' + sourceLog : ''}`,
    )
  },
  (app) => {
    // rollback: nenhuma ação — idempotente; rodar de novo recoloca pela regra
  },
)
