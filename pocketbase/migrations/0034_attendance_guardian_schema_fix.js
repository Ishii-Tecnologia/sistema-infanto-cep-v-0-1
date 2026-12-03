// Correção da presença de RESPONSÁVEL (Sala D).
//
// A migração 0032 foi marcada como aplicada, mas o esquema vivo de attendances
// não tinha person_kind/guardian_id, child_id continuava obrigatório e o índice
// único ainda era (lesson_id, child_id). Resultado: gravar a chamada da Sala D
// falhava para os responsáveis. Esta migração completa o modelo de forma
// idempotente: adiciona os campos que faltam, torna child_id opcional e troca o
// índice único para (lesson_id, person_kind, child_id, guardian_id).
// Em SQLite, NULL é distinto em índice único, então responsáveis (child_id NULL)
// não colidem entre si nem com crianças.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('attendances')

    if (!col.fields.getByName('person_kind')) {
      col.fields.add(
        new SelectField({
          name: 'person_kind',
          values: ['child', 'guardian'],
          maxSelect: 1,
        }),
      )
    }
    if (!col.fields.getByName('guardian_id')) {
      col.fields.add(
        new RelationField({
          name: 'guardian_id',
          collectionId: app.findCollectionByNameOrId('guardians').id,
          maxSelect: 1,
        }),
      )
    }
    const childField = col.fields.getByName('child_id')
    if (childField && childField.required) {
      childField.required = false
    }
    app.save(col)

    // Índice: remove o antigo (lesson_id, child_id) e cria o novo, se ainda não existir.
    const col2 = app.findCollectionByNameOrId('attendances')
    col2.removeIndex('idx_attendances_lesson_child')
    col2.addIndex(
      'idx_attendances_lesson_person',
      true,
      'lesson_id, person_kind, child_id, guardian_id',
      '',
    )
    app.save(col2)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('attendances')
    col.removeIndex('idx_attendances_lesson_person')
    col.addIndex('idx_attendances_lesson_child', true, 'lesson_id, child_id', '')
    app.save(col)

    const col2 = app.findCollectionByNameOrId('attendances')
    col2.fields.removeByName('person_kind')
    col2.fields.removeByName('guardian_id')
    const childField = col2.fields.getByName('child_id')
    if (childField) childField.required = true
    app.save(col2)
  },
)
