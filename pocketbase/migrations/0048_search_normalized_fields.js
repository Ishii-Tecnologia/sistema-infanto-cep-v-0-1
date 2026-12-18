// 0048: campos de busca normalizados (minúsculas, sem acentos) para a busca
// de famílias em /familias — buscar "Sa" precisa achar "Sá".
//
// Campos acrescentados (text, sempre preenchidos pelo hook search_normalized):
//  - families: reference_name_normalized, address_normalized,
//    bairro_normalized, primary_phone_normalized
//  - guardians: name_normalized
//  - children: name_normalized
//
// Backfill dos registros existentes em lotes de 100 (findRecordsByFilter com
// offset), salvando um a um. Não usa countRecords nem $app.db(). Idempotente:
// só regrava registro cujo valor normalizado mudou; em banco vazio é no-op.
migrate(
  (app) => {
    // Normalização igual à do frontend (src/lib/familySearch.ts): minúsculas,
    // NFD e remoção de diacríticos. A tabela de fallback cobre o caso de o
    // runtime não ter String.prototype.normalize.
    const norm = (value) => {
      let s = String(value || '').toLowerCase()
      if (typeof s.normalize === 'function') s = s.normalize('NFD')
      s = s.replace(/[\u0300-\u036f]/g, '')
      const from = 'àáâãäåçèéêëìíîïñòóôõöùúûüýÿ'
      const to = 'aaaaaaceeeeiiiinooooouuuuyy'
      for (let i = 0; i < from.length; i++) s = s.split(from[i]).join(to[i])
      return s
    }

    const addField = (col, name) => {
      if (!col.fields.getByName(name)) {
        col.fields.add(new TextField({ name: name }))
      }
    }

    const specs = [
      {
        collection: 'families',
        pairs: [
          ['reference_name', 'reference_name_normalized'],
          ['address', 'address_normalized'],
          ['bairro', 'bairro_normalized'],
          ['primary_phone', 'primary_phone_normalized'],
        ],
      },
      { collection: 'guardians', pairs: [['name', 'name_normalized']] },
      { collection: 'children', pairs: [['name', 'name_normalized']] },
    ]

    for (const spec of specs) {
      let col
      try {
        col = app.findCollectionByNameOrId(spec.collection)
      } catch (e) {
        console.log(`[0048] coleção ${spec.collection} não encontrada: ${e}`)
        continue
      }
      for (const pair of spec.pairs) addField(col, pair[1])
      app.save(col)

      // Backfill em lotes com offset (sem countRecords / $app.db()).
      let offset = 0
      let updated = 0
      for (;;) {
        const recs = app.findRecordsByFilter(spec.collection, 'id != ""', 'id', 100, offset)
        for (const rec of recs) {
          let changed = false
          for (const pair of spec.pairs) {
            const value = norm(rec.getString(pair[0]))
            if (rec.getString(pair[1]) !== value) {
              rec.set(pair[1], value)
              changed = true
            }
          }
          if (changed) {
            app.save(rec)
            updated++
          }
        }
        if (recs.length < 100) break
        offset += 100
      }
      console.log(`[0048] ${spec.collection}: ${updated} registro(s) normalizados`)
    }
  },
  (app) => {
    const removeField = (col, name) => {
      if (col.fields.getByName(name)) col.fields.removeByName(name)
    }
    const specs = [
      {
        collection: 'families',
        names: [
          'reference_name_normalized',
          'address_normalized',
          'bairro_normalized',
          'primary_phone_normalized',
        ],
      },
      { collection: 'guardians', names: ['name_normalized'] },
      { collection: 'children', names: ['name_normalized'] },
    ]
    for (const spec of specs) {
      try {
        const col = app.findCollectionByNameOrId(spec.collection)
        for (const name of spec.names) removeField(col, name)
        app.save(col)
      } catch (e) {
        console.log(`[0048 down] ${spec.collection}: ${e}`)
      }
    }
  },
)
