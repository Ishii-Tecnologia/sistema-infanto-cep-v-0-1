/// <reference path="../pb_data/types.d.ts" />
/**
 * REFÁZ a remarcação em massa das salas por idade (0057 aplicou sem efeito —
 * nenhuma criança mudou de sala). Segue o PADRÃO DA 0037, que funcionou neste
 * backend: ano do corte via getInt('ano') do ano_letivo ativo com 01/03 FIXO
 * (fallback system_settings.school_year, depois 2027). A leitura de
 * age_base_date via getDateTime() da 0057 é a suspeita da falha silenciosa e
 * NÃO é repetida aqui.
 *
 * Regra (idêntica à do frontend classifyClassroomByAge +
 * calculateAgeOnCutoffDate, src/lib/academic.ts), faixas lidas de
 * system_settings.classrooms (hoje: A=5–8, B=9–12, C=13+):
 * - idade dentro de uma faixa → sala da faixa (A, B, C, D);
 * - idade ABAIXO da menor faixa ("Pré-Selecionadas") → MENOR sala (A): o campo
 *   `classroom` é select obrigatório sem valor "Pré" — é lá que as Pré ficam
 *   gravadas; as telas as derivam por idade (src/lib/childRoomPlacement.ts);
 * - idade ACIMA da maior faixa → última sala;
 * - criança sem data de nascimento → não tocar.
 * Idempotente: grava só onde a sala gravada difere da regra — rodar de novo
 * não muda nada. Varredura em lotes de 100 com findRecordsByFilter + offset
 * (countRecords com filter não funciona nesta JSVM).
 */
migrate(
  (app) => {
    // 1. Ano letivo ativo → ano do corte de 01/03 (padrão da 0037).
    let cutoffYear = 2027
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
        if (parsed && parsed.year) cutoffYear = Number(parsed.year) || cutoffYear
      } catch (_) {
        // mantém 2027
      }
    }

    // 2. Faixas etárias vigentes (system_settings.classrooms).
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
        const mapped = parsed
          .filter((r) => r && r.id)
          .map((r) => ({ id: String(r.id), minAge: Number(r.minAge), maxAge: Number(r.maxAge) }))
          .filter((r) => !isNaN(r.minAge) && !isNaN(r.maxAge))
        if (mapped.length > 0) rooms = mapped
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
      const mo = parseInt(match[2], 10)
      const d = parseInt(match[3], 10)
      let age = cutoffYear - y
      if (mo > 3 || (mo === 3 && d > 1)) age -= 1
      return Math.max(0, age)
    }

    // Mesma regra de classifyClassroomByAge: faixa exata; abaixo do mínimo →
    // primeira sala (Pré fica gravada em A); acima do máximo → última sala.
    const classroomForAge = (age) => {
      if (age === null) return null // sem nascimento → não tocar
      for (const room of sorted) {
        if (age >= room.minAge && age <= room.maxAge) return room.id
      }
      if (sorted.length === 0) return null
      if (age < sorted[0].minAge) return sorted[0].id // Pré → gravada na menor sala
      return sorted[sorted.length - 1].id // acima da maior faixa → última sala
    }

    // 3. Varre as crianças ativas em lotes de 100 (findRecordsByFilter + offset
    // — countRecords com filter falha nesta JSVM) e grava SÓ onde diverge.
    const pageSize = 100
    let offset = 0
    let scanned = 0
    let changed = 0
    let skippedNoBirth = 0
    let alreadyOk = 0
    const perTarget = {}
    const perSource = {}
    for (;;) {
      const batch = app.findRecordsByFilter('children', 'active = true', 'id', pageSize, offset)
      if (batch.length === 0) break
      scanned += batch.length
      for (const child of batch) {
        const current = child.getString('classroom')
        const birthRaw = String(child.getDateTime('birth_date') || '')
        const age = ageOnCutoff(birthRaw)
        if (age === null) {
          skippedNoBirth += 1
          continue
        }
        const target = classroomForAge(age)
        if (target === null || target === current) {
          alreadyOk += 1
          continue
        }
        child.set('classroom', target)
        app.save(child)
        changed += 1
        perSource[current] = (perSource[current] || 0) + 1
        perTarget[target] = (perTarget[target] || 0) + 1
      }
      offset += batch.length
    }

    const roomLog = sorted.map((r) => `${r.id}=${perTarget[r.id] || 0}`).join(', ')
    const sourceLog = Object.keys(perSource)
      .map((id) => `${id || '(vazia)'}→${perSource[id]}`)
      .join(', ')
    console.log(
      `[0058] Remarcação de salas por idade no corte 01/03/${cutoffYear}: varridas ${scanned}, atualizadas ${changed}, já corretas ${alreadyOk}, sem nascimento (não tocadas) ${skippedNoBirth}; destino por sala: ${roomLog}${sourceLog ? `; origem: ${sourceLog}` : ''}`,
    )
  },
  (app) => {
    // rollback: nenhuma ação — a migração é idempotente; rodar a regra de novo
    // em cima do estado atual não muda nada (o próprio up é o idempotente).
  },
)
