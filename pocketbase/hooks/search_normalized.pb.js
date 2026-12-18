// Mantém os campos *_normalized (minúsculas, sem acentos) sincronizados em
// families, guardians e children — base da busca sem acento em /familias
// (buildFamilySearchFilter em src/services/families.ts) e em /festa-natal.
//
// Roda em todo create/update, qualquer que seja o caminho de gravação (wizard,
// importação CSV, edição, API), então o valor normalizado nunca fica para trás.
//
// IMPORTANTE (JSVM): callbacks rodam em um pool de VMs separado — NADA de
// função top-level é referenciado dentro deles; a lógica fica inline.
onRecordCreate(
  (e) => {
    const rec = e.record
    const pairsByCollection = {
      families: [
        ['reference_name', 'reference_name_normalized'],
        ['address', 'address_normalized'],
        ['bairro', 'bairro_normalized'],
        ['primary_phone', 'primary_phone_normalized'],
      ],
      guardians: [['name', 'name_normalized']],
      children: [['name', 'name_normalized']],
    }
    const pairs = pairsByCollection[rec.collection().name] || []
    const from = 'àáâãäåçèéêëìíîïñòóôõöùúûüýÿ'
    const to = 'aaaaaaceeeeiiiinooooouuuuyy'
    for (const pair of pairs) {
      let s = String(rec.getString(pair[0]) || '').toLowerCase()
      if (typeof s.normalize === 'function') s = s.normalize('NFD')
      s = s.replace(/[\u0300-\u036f]/g, '')
      for (let i = 0; i < from.length; i++) s = s.split(from[i]).join(to[i])
      rec.set(pair[1], s)
    }
    e.next()
  },
  'families',
  'guardians',
  'children',
)

onRecordUpdate(
  (e) => {
    const rec = e.record
    const pairsByCollection = {
      families: [
        ['reference_name', 'reference_name_normalized'],
        ['address', 'address_normalized'],
        ['bairro', 'bairro_normalized'],
        ['primary_phone', 'primary_phone_normalized'],
      ],
      guardians: [['name', 'name_normalized']],
      children: [['name', 'name_normalized']],
    }
    const pairs = pairsByCollection[rec.collection().name] || []
    const from = 'àáâãäåçèéêëìíîïñòóôõöùúûüýÿ'
    const to = 'aaaaaaceeeeiiiinooooouuuuyy'
    for (const pair of pairs) {
      let s = String(rec.getString(pair[0]) || '').toLowerCase()
      if (typeof s.normalize === 'function') s = s.normalize('NFD')
      s = s.replace(/[\u0300-\u036f]/g, '')
      for (let i = 0; i < from.length; i++) s = s.split(from[i]).join(to[i])
      rec.set(pair[1], s)
    }
    e.next()
  },
  'families',
  'guardians',
  'children',
)
