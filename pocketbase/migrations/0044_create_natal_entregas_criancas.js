migrate(
  (app) => {
    try {
      app.findCollectionByNameOrId('natal_entregas_criancas')
      return // Já existe
    } catch (_) {}

    const children = app.findCollectionByNameOrId('children')
    const families = app.findCollectionByNameOrId('families')

    const entregas = new Collection({
      name: 'natal_entregas_criancas',
      type: 'base',
      listRule: "@request.auth.id != ''",
      viewRule: "@request.auth.id != ''",
      createRule: "@request.auth.id != ''",
      updateRule: null, // Marcações são imutáveis: desmarcar = excluir
      deleteRule: "@request.auth.id != ''",
      fields: [
        {
          name: 'child_id',
          type: 'relation',
          collectionId: children.id,
          maxSelect: 1,
          required: true,
        },
        {
          name: 'family_id',
          type: 'relation',
          collectionId: families.id,
          maxSelect: 1,
          required: true,
        },
        // Nome de quem recebeu a sacolinha no lugar da criança (campo livre,
        // ex.: um responsável que levou a sacolinha para casa). Obrigatório
        // quando a criança não está presente.
        { name: 'receiver_name', type: 'text', required: false, max: 200 },
        // Presente na entrega: true = criança recebeu em pessoa; false = recebeu
        // outra pessoa no lugar dela (receiver_name preenchido).
        { name: 'present', type: 'bool', required: false },
        // Data/hora do registro da marcação (padrão natal_entregas).
        { name: 'delivered_at', type: 'date', required: true },
        // Operador que fez a marcação.
        {
          name: 'created_by',
          type: 'relation',
          collectionId: '_pb_users_auth_',
          maxSelect: 1,
          required: false,
        },
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
        { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      ],
      indexes: [
        'CREATE UNIQUE INDEX idx_natal_entregas_criancas_child ON natal_entregas_criancas (child_id)',
        'CREATE INDEX idx_natal_entregas_criancas_family ON natal_entregas_criancas (family_id)',
      ],
    })

    app.save(entregas)
  },
  (app) => {
    try {
      const entregas = app.findCollectionByNameOrId('natal_entregas_criancas')
      app.delete(entregas)
    } catch (_) {}
  },
)
