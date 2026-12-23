//
// 0059: repovoar o cache launched_lessons_cache a partir das presenças reais.
//
// O hook de sincronização (launched_lessons_cache_sync.pb.js) usava os hooks
// LEGADOS onRecordAfterCreate/Update/Delete, que no PocketBase v0.36 nunca
// disparam — desde o backfill da migração 0046 (15/12/2026) nenhum lançamento
// novo entrou no cache, e o seletor de Sábado Letivo de /presenca sugeria
// aulas cuja chamada já tinha sido gravada. O hook foi reescrito com os hooks
// v0.23+ (onRecordCreate/Update/Delete); esta migração reconstrói o cache
// idempotentemente (uma linha por lesson_id + classroom com presença real):
// rodar de novo em qualquer cópia reproduz exatamente o mesmo estado.
//
// Limitação da JSVM (vale para hooks e migrações): countRecords com filter
// falha — usa findRecordsByFilter em lotes de 100 com offset.
//
migrate(
  (app) => {
    // 1. Presenças existentes -> conjunto de pares "lessonId|classroom".
    const pairs = {}
    const pageSize = 100
    let offset = 0
    for (;;) {
      const batch = app.findRecordsByFilter('attendances', '', '-created', pageSize, offset)
      if (batch.length === 0) break
      for (const att of batch) {
        const lessonId = att.getString('lesson_id')
        const classroom = att.getString('classroom')
        if (!lessonId || !classroom) continue
        pairs[lessonId + '|' + classroom] = { lessonId, classroom }
      }
      if (batch.length < pageSize) break
      offset += pageSize
    }

    // 2. Cache atual -> conjunto de pares já representados.
    const existing = {}
    offset = 0
    for (;;) {
      const batch = app.findRecordsByFilter(
        'launched_lessons_cache',
        '',
        '-created',
        pageSize,
        offset,
      )
      if (batch.length === 0) break
      for (const rec of batch) {
        const lessonId = rec.getString('lesson_id')
        const classroom = rec.getString('classroom')
        if (!lessonId || !classroom) continue
        existing[lessonId + '|' + classroom] = rec
      }
      if (batch.length < pageSize) break
      offset += pageSize
    }

    // 3. Cria as linhas que faltam e remove as que não têm mais presença.
    let created = 0
    let removed = 0
    for (const key in pairs) {
      if (existing[key]) continue
      const col = app.findCollectionByNameOrId('launched_lessons_cache')
      const rec = new Record(col)
      rec.set('lesson_id', pairs[key].lessonId)
      rec.set('classroom', pairs[key].classroom)
      app.save(rec)
      created++
    }
    for (const key in existing) {
      if (pairs[key]) continue
      app.delete(existing[key])
      removed++
    }

    console.log(
      '0059 backfill launched_lessons_cache: criadas ' + created + ', removidas ' + removed,
    )
  },
  (app) => {
    // down: nada — o cache é derivável das presenças; não há estado anterior a restaurar.
  },
)
