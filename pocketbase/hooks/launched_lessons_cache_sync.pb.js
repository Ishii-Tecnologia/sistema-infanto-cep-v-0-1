//
// Manutenção do cache launched_lessons_cache (aulas com presença lançada, por
// sala) a partir das gravações da coleção attendances.
//
// A rota /ceps/launched-lessons lê SOMENTE o cache (migração 0046), então este
// hook é quem mantém o cache fiel às presenças:
//
//   create/update de attendances -> garante a linha (lesson_id, classroom)
//   delete de attendances        -> se a aula/sala ficou sem nenhuma presença,
//                                   remove a linha do cache
//
// ATENÇÃO (v0.0.399): onRecordAfterCreate/Update/Delete são nomes LEGADOS,
// pré-v0.23 — no PocketBase v0.36 eles NUNCA disparam e o cache ficava parado
// desde o backfill da migração 0046 (nenhum lançamento novo de 15/12/2026 em
// diante entrava no cache e o seletor de /presenca sugeria a aula errada).
// Reescrito com os hooks v0.23+ (onRecordCreate/Update/Delete + e.next()).
//
// Cobertura completa: o bulk da chamada (/ceps/attendance-bulk) grava presenças
// dentro de uma transação e dispara os hooks padrão de create/update do
// PocketBase — este hook roda para cada linha gravada lá também.
//
// Idempotente: create/update nunca duplica (índice único + checagem antes de
// gravar); delete só limpa quando a aula/sala realmente não tem mais presença.
//
// IMPORTANTE (limitação da JSVM do PocketBase): callbacks rodam em um pool de
// VMs separado — NADA de escopo top-level pode ser referenciado dentro deles.
// Sempre chama e.next() (nunca retorna sem repassar ao próximo handler).
// (onRecord* sem "After" = hook ANTES da operação persistir: para create/update
// é seguro, a linha da presença já está no registro; para delete, a checagem
// "ainda restam presenças?" precisa ignorar a linha que está sendo apagada —
// por isso compara também o id do registro.)
//
onRecordCreate((e) => {
  try {
    const rec = e.record
    const lessonId = rec.getString('lesson_id') || ''
    const classroom = rec.getString('classroom') || ''
    if (!lessonId || !classroom) return e.next()
    const app = e.app
    let existing = null
    try {
      existing = app.findFirstRecordByFilter(
        'launched_lessons_cache',
        'lesson_id = "' + lessonId + '" && classroom = "' + classroom + '"',
      )
    } catch (_) {
      existing = null
    }
    if (!existing) {
      const col = app.findCollectionByNameOrId('launched_lessons_cache')
      const cache = new Record(col)
      cache.set('lesson_id', lessonId)
      cache.set('classroom', classroom)
      app.save(cache)
    }
  } catch (err) {
    console.error('launched_lessons_cache (create):', err)
  }
  e.next()
}, 'attendances')

onRecordUpdate((e) => {
  try {
    const rec = e.record
    const lessonId = rec.getString('lesson_id') || ''
    const classroom = rec.getString('classroom') || ''
    if (!lessonId || !classroom) return e.next()
    const app = e.app
    let existing = null
    try {
      existing = app.findFirstRecordByFilter(
        'launched_lessons_cache',
        'lesson_id = "' + lessonId + '" && classroom = "' + classroom + '"',
      )
    } catch (_) {
      existing = null
    }
    if (!existing) {
      const col = app.findCollectionByNameOrId('launched_lessons_cache')
      const cache = new Record(col)
      cache.set('lesson_id', lessonId)
      cache.set('classroom', classroom)
      app.save(cache)
    }
  } catch (err) {
    console.error('launched_lessons_cache (update):', err)
  }
  e.next()
}, 'attendances')

onRecordDelete((e) => {
  try {
    const rec = e.record
    const lessonId = rec.getString('lesson_id') || ''
    const classroom = rec.getString('classroom') || ''
    if (!lessonId || !classroom) return e.next()
    const app = e.app

    // Ainda existe alguma presença desta aula/sala? (limit 1 basta)
    let remaining = []
    try {
      remaining = app.findRecordsByFilter(
        'attendances',
        'lesson_id = "' +
          lessonId +
          '" && classroom = "' +
          classroom +
          '" && id != "' +
          rec.id +
          '"',
        '',
        1,
        0,
      )
    } catch (_) {
      remaining = []
    }
    if (remaining.length > 0) return e.next()

    // Remove a linha do cache, se existir.
    let cache = null
    try {
      cache = app.findFirstRecordByFilter(
        'launched_lessons_cache',
        'lesson_id = "' + lessonId + '" && classroom = "' + classroom + '"',
      )
    } catch (_) {
      cache = null
    }
    if (cache) {
      app.delete(cache)
    }
  } catch (err) {
    console.error('launched_lessons_cache (delete):', err)
  }
  e.next()
}, 'attendances')
