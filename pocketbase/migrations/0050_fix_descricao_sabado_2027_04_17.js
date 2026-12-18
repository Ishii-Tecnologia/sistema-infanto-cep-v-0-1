migrate(
  (app) => {
    // Complemento da 0049: o sábado de 17/04/2027 voltou a ser letivo, mas
    // ficou com a descrição antiga "Sábado emenda de Tiradentes (21/04)" —
    // enganosa agora que a data é um encontro letivo normal. Troca a descrição
    // pelo tema central da aula vinculada (ou texto neutro).
    const sabados = app.findRecordsByFilter(
      'sabado_letivo',
      'data >= "2027-04-17 00:00:00.000Z" && data <= "2027-04-17 23:59:59.000Z"',
      '',
      50,
      0,
    )
    for (const sab of sabados) {
      if (sab.getString('tipo') !== 'letivo') continue
      const desc = sab.getString('descricao') || ''
      if (!desc.toLowerCase().includes('emenda')) continue
      let novaDesc = ''
      const lessonId = sab.getString('lesson_id')
      if (lessonId) {
        try {
          const aula = app.findRecordById('lessons', lessonId)
          novaDesc = aula.getString('central_theme') || ''
        } catch (_) {
          novaDesc = ''
        }
      }
      if (!novaDesc) novaDesc = 'Aula'
      sab.set('descricao', novaDesc)
      app.save(sab)
    }
  },
  (app) => {
    // Reversão no-op.
  },
)
