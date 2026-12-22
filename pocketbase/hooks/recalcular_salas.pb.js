// pocketbase/hooks/recalcular_salas.pb.js
//
// Recálculo em massa das salas das crianças pela IDADE na data de corte do
// ANO LETIVO ATIVO (o mesmo recálculo da migração 0058, mas lendo o ano e as
// faixas etárias DINAMICAMENTE, e acionado por um botão em Configurações).
//
// POST /backend/v1/infanto-cep/recalcular-salas
//   - Exclusiva de ADMINISTRADOR — validada no SERVIDOR (role = 'admin').
//   - Fonte do corte: ano_letivo ativo → getInt('ano') + 01/03 fixo
//     (o padrão da 0037/0058; age_base_date nunca é lido via getDateTime aqui).
//     Fallback: system_settings.school_year → year, depois o ano corrente.
//   - Faixas: system_settings.classrooms (id/minAge/maxAge), com o padrão
//     A=5–8, B=9–12, C=13+ como fallback.
//   - Regra (idêntica a classifyClassroomByAge + calculateAgeOnCutoffDate,
//     src/lib/academic.ts):
//       idade dentro de uma faixa → sala da faixa;
//       idade ABAIXO do mínimo da menor faixa ("Pré-Selecionadas") → MENOR sala
//         (o select `classroom` não tem valor "Pré" — telas derivam por idade);
//       idade ACIMA do máximo → última sala;
//       sem data de nascimento → não tocar.
//   - IDEMPOTENTE: grava só onde a sala gravada difere da regra.
//   - Varredura em LOTES de 100 com findRecordsByFilter + offset (countRecords
//     com filtro falha nesta JSVM — "could not convert ... to dbx.Expression").
//
// NOTA: a JSVM executa cada callback em um pool separado — TODA a lógica fica
// inline dentro do callback (sem funções/constantes de nível superior).

routerAdd('POST', '/backend/v1/infanto-cep/recalcular-salas', (e) => {
  const authRecord = e.auth
  if (!authRecord || authRecord.getString('role') !== 'admin') {
    throw new ForbiddenError(
      'Apenas Administradores possuem permissão para executar o recálculo de salas no Sistema Infanto-CEP.',
    )
  }

  // 1. Ano do corte: ano_letivo ativo (padrão da 0037/0058: getInt('ano') +
  //    01/03 fixo — age_base_date não é lido via getDateTime nesta JSVM).
  let cutoffYear = new Date().getFullYear()
  let cutoffSource = 'ano-corrente'
  try {
    const activeYear = e.app.findFirstRecordByFilter('ano_letivo', "status = 'ativo'")
    if (activeYear && activeYear.getInt('ano') > 0) {
      cutoffYear = activeYear.getInt('ano')
      cutoffSource = 'ano_letivo'
    } else {
      throw new Error('ano_letivo ativo sem ano')
    }
  } catch (activeErr) {
    try {
      const sy = e.app.findFirstRecordByFilter('system_settings', "key = 'school_year'")
      const val = sy && sy.get('value')
      const parsed = typeof val === 'string' ? JSON.parse(val) : val
      if (parsed && parsed.year) {
        cutoffYear = Number(parsed.year) || cutoffYear
        cutoffSource = 'system_settings.school_year'
      }
    } catch (_) {
      // mantém o ano corrente
    }
  }

  // 2. Faixas etárias vigentes (system_settings.classrooms).
  let rooms = [
    { id: 'A', minAge: 5, maxAge: 8 },
    { id: 'B', minAge: 9, maxAge: 12 },
    { id: 'C', minAge: 13, maxAge: 99 },
  ]
  try {
    const s = e.app.findFirstRecordByFilter('system_settings', "key = 'classrooms'")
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

  // Mesma regra de classifyClassroomByAge (src/lib/academic.ts): faixa exata;
  // abaixo do mínimo → primeira sala (Pré gravada na menor sala); acima do
  // máximo → última sala.
  const classroomForAge = (age) => {
    if (age === null) return null // sem nascimento → não tocar
    for (const room of sorted) {
      if (age >= room.minAge && age <= room.maxAge) return room.id
    }
    if (sorted.length === 0) return null
    if (age < sorted[0].minAge) return sorted[0].id // Pré → gravada na menor sala
    return sorted[sorted.length - 1].id // acima da maior faixa → última sala
  }

  // 3. Varre as crianças ativas em lotes de 100 (findRecordsByFilter + offset)
  //    e grava SÓ onde diverge (idempotente).
  const BATCH_SIZE = 100
  let offset = 0
  let scanned = 0
  let changed = 0
  let skippedNoBirth = 0
  let alreadyOk = 0
  const perTarget = {}
  const perSource = {}
  for (;;) {
    const batch = e.app.findRecordsByFilter('children', 'active = true', 'id', BATCH_SIZE, offset)
    if (!batch.length) break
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
      try {
        child.set('classroom', target)
        e.app.save(child)
        changed += 1
        perSource[current] = (perSource[current] || 0) + 1
        perTarget[target] = (perTarget[target] || 0) + 1
      } catch (saveErr) {
        console.error('Falha ao remarcar sala da criança ' + child.id + ':', saveErr)
      }
    }
    if (batch.length < BATCH_SIZE) break
    offset += BATCH_SIZE
  }

  const roomsDesc = sorted
    .map((r) => (r.maxAge === 99 ? r.id + ' ≥' + r.minAge : r.id + ' ' + r.minAge + '-' + r.maxAge))
    .join(', ')
  const roomLog = sorted.map((r) => r.id + '=' + (perTarget[r.id] || 0)).join(', ')
  const sourceLog = Object.keys(perSource)
    .map((id) => (id || '(vazia)') + '→' + perSource[id])
    .join(', ')

  console.log(
    '[recalcular-salas] corte 01/03/' +
      cutoffYear +
      ' (fonte: ' +
      cutoffSource +
      '; faixas: ' +
      roomsDesc +
      ') — varridas ' +
      scanned +
      ', atualizadas ' +
      changed +
      ', já corretas ' +
      alreadyOk +
      ', sem nascimento ' +
      skippedNoBirth +
      '; destino: ' +
      roomLog +
      (sourceLog ? '; origem: ' + sourceLog : ''),
  )

  return e.json(200, {
    success: true,
    cutoffYear,
    cutoffMonth: 3,
    cutoffDay: 1,
    cutoffSource,
    rooms: sorted,
    scanned,
    changed,
    alreadyOk,
    skippedNoBirth,
    perTarget,
    perSource,
    message:
      'Recálculo concluído no corte 01/03/' +
      cutoffYear +
      ': ' +
      scanned +
      ' criança(s) varrida(s), ' +
      changed +
      ' atualizada(s) de sala' +
      (skippedNoBirth > 0 ? ', ' + skippedNoBirth + ' sem data de nascimento não tocada(s)' : '') +
      '.',
  })
})
