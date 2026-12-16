// 0047: índices de FK usados na exclusão em cascata de família (desempenho).
//
// A exclusão de família varre, por criança/família, as coleções dependentes
// com filtro em relações que NÃO tinham índice:
//  - attendances.child_id (só existia o índice único lesson+person)
//  - attendances.guardian_id
//  - dimdim_transactions.child_id (SÓ existia como FK em idx_dimdim_child;
//    verificado: este índice já cobre child_id — mantido aqui o guard idempotente)
//  - natal_entregas_criancas.child_id (só existia o índice único child)
//  - natal_entregas_criancas.family_id (só existia o índice único family)
// Sem índice, cada findRecordsByFilter vira full table scan no SQLite e a
// exclusão de uma família com muitas presenças demora segundos.
// addIndex é idempotente; em banco vazio é no-op seguro.
migrate(
  (app) => {
    const addIdx = (colName, idxName, cols) => {
      try {
        const col = app.findCollectionByNameOrId(colName)
        col.addIndex(idxName, false, cols, '')
        app.save(col)
      } catch (err) {
        console.log(`[0047] aviso em ${colName}: ${err}`)
      }
    }
    addIdx('attendances', 'idx_attendances_child', 'child_id')
    addIdx('attendances', 'idx_attendances_guardian', 'guardian_id')
    addIdx('dimdim_transactions', 'idx_dimdim_child', 'child_id')
    addIdx('natal_entregas_criancas', 'idx_natal_entregas_criancas_child_lookup', 'child_id')
    addIdx('natal_entregas_criancas', 'idx_natal_entregas_criancas_family_lookup', 'family_id')
  },
  (app) => {
    const rmIdx = (colName, idxName) => {
      try {
        const col = app.findCollectionByNameOrId(colName)
        col.removeIndex(idxName)
        app.save(col)
      } catch (_) {}
    }
    rmIdx('attendances', 'idx_attendances_child')
    rmIdx('attendances', 'idx_attendances_guardian')
    rmIdx('dimdim_transactions', 'idx_dimdim_child')
    rmIdx('natal_entregas_criancas', 'idx_natal_entregas_criancas_child_lookup')
    rmIdx('natal_entregas_criancas', 'idx_natal_entregas_criancas_family_lookup')
  },
)
