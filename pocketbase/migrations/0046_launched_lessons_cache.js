//
// Cache incremental de aulas com presença lançada, por sala.
//
// A rota /ceps/launched-lessons varria toda a coleção attendances em páginas
// de 500 para descobrir os lesson_id distintos de uma sala — com dezenas de
// milhares de presenças isso ficou lento. Esta migração cria a coleção
// launched_lessons_cache (uma linha por lesson_id + classroom que já tem
// presença) e popula o cache com o backfill das presenças existentes.
//
// Gravação do cache a partir de agora: hooks em pocketbase/hooks/ (bulk de
// presença, create/update/delete em attendances).
//
// Idempotente: pode ser reaplicado sem duplicar (checa existência antes de
// criar cada linha; índice único protege contra corrida).
//
migrate(
  (app) => {
    // 1. Coleção (só se ainda não existir — idempotência)
    let col
    try {
      col = app.findCollectionByNameOrId('launched_lessons_cache')
    } catch (_) {
      col = new Collection({
        name: 'launched_lessons_cache',
        type: 'base',
        // Somente leitura via API para usuários autenticados; escrita só
        // server-side (hooks/superuser). A rota /ceps/launched-lessons consome
        // a coleção diretamente no servidor, não pelas regras.
        listRule: "@request.auth.id != ''",
        viewRule: "@request.auth.id != ''",
        createRule: null,
        updateRule: null,
        deleteRule: null,
        fields: [
          {
            name: 'lesson_id',
            type: 'relation',
            required: true,
            collectionId: app.findCollectionByNameOrId('lessons').id,
            maxSelect: 1,
            cascadeDelete: false,
          },
          {
            name: 'classroom',
            type: 'select',
            required: true,
            values: ['A', 'B', 'C', 'D'],
            maxSelect: 1,
          },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE UNIQUE INDEX idx_llc_lesson_classroom ON launched_lessons_cache (lesson_id, classroom)',
          'CREATE INDEX idx_llc_classroom ON launched_lessons_cache (classroom, created)',
        ],
      })
      app.save(col)
      col = app.findCollectionByNameOrId('launched_lessons_cache')
    }

    // 2. Backfill: presenças existentes -> cache (lotes de 100 com offset).
    const pageSize = 100
    for (const room of ['A', 'B', 'C', 'D']) {
      const seen = new Map() // lesson_id -> cache record (se já existir)
      let offset = 0
      for (;;) {
        const recs = app.findRecordsByFilter(
          'attendances',
          'classroom = "' + room + '"',
          '',
          pageSize,
          offset,
        )
        for (const att of recs) {
          const lessonId = att.getString('lesson_id')
          if (!lessonId) continue
          if (seen.has(lessonId)) continue
          seen.set(lessonId, null)
          // Já existe cache para esta aula/sala? (idempotência em reaplicação)
          let existing = null
          try {
            existing = app.findFirstRecordByFilter(
              'launched_lessons_cache',
              'lesson_id = "' + lessonId + '" && classroom = "' + room + '"',
            )
          } catch (_) {
            existing = null
          }
          if (existing) {
            seen.set(lessonId, existing)
            continue
          }
          try {
            const rec = new Record(col)
            rec.set('lesson_id', lessonId)
            rec.set('classroom', room)
            app.save(rec)
          } catch (err) {
            // Corrida com outro processo gravando o mesmo par: segue.
            console.log(
              'backfill launched_lessons_cache: par existente ' + lessonId + '/' + room + ':',
              err,
            )
          }
        }
        if (recs.length < pageSize) break
        offset += pageSize
      }
    }
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('launched_lessons_cache')
      app.delete(col)
    } catch (_) {
      // nada a reverter
    }
  },
)
