//
// Limpa a chamada de UMA aula+sala: apaga TODOS os registros de presença
// (attendances) daquela aula naquela sala, deixando o lançamento em aberto
// de novo. A coleção launched_lessons_cache é atualizada automaticamente:
// o hook launched_lessons_cache_sync.pb.js reage ao delete de cada presença e
// remove a linha (lesson_id, classroom) quando a aula/sala fica sem nenhuma.
//
// POST /ceps/attendance-clear  { lesson_id, classroom }
// ->  { deleted: <quantidade apagada> }
//
// Permissão: Administrador, ou Professor ATRIBUÍDO à sala em questão
// (users.assigned_classroom). Dirigente/Auxiliar/Bibliotecário e professor de
// outra sala recebem 403.
//
// A JSVM executa cada callback em um pool separado — toda a lógica fica inline
// dentro do callback (sem funções/constantes de nível superior).
routerAdd(
  'POST',
  '/ceps/attendance-clear',
  (e) => {
    const app = e.app
    const auth = e.auth

    const role = auth.getString('role') || ''
    const assignedClassroom = auth.getString('assigned_classroom') || ''
    if (role !== 'admin' && !(role === 'professor' && assignedClassroom)) {
      throw new ForbiddenError('Seu perfil não tem permissão para limpar a chamada.')
    }

    let body = {}
    try {
      const infoBody = e.requestInfo().body
      if (infoBody && typeof infoBody === 'object') {
        body = infoBody
      }
    } catch (_) {
      body = {}
    }

    const lessonId = String(body.lesson_id || body.lessonId || '')
    const classroom = String(body.classroom || '')
    if (!lessonId) {
      throw new BadRequestError('Aula não informada (lesson_id).')
    }

    const validRooms = ['A', 'B', 'C', 'D']
    if (validRooms.indexOf(classroom) === -1) {
      throw new BadRequestError('Sala inválida ou não informada (classroom).')
    }

    // Professor só pode limpar a chamada da PRÓPRIA sala.
    if (role === 'professor' && assignedClassroom !== classroom) {
      throw new ForbiddenError('Você só pode limpar a chamada da sua própria sala.')
    }

    // Aula precisa existir (mensagem amigável em vez de erro de relação cru).
    try {
      app.findRecordById('lessons', lessonId)
    } catch (_) {
      throw new BadRequestError('Aula não encontrada. Atualize a tela e tente de novo.')
    }

    let deleted = 0
    app.runInTransaction((txApp) => {
      for (;;) {
        // Lotes de 100: apagar tudo de uma vez com getFullList estouraria a
        // memória da JSVM em salas com muitas presenças (padrão do purge_book_loans).
        let batch = []
        try {
          batch = txApp.findRecordsByFilter(
            'attendances',
            'lesson_id = "' + lessonId + '" && classroom = "' + classroom + '"',
            '',
            100,
            0,
          )
        } catch (_) {
          batch = []
        }
        if (batch.length === 0) break
        for (const rec of batch) {
          txApp.delete(rec)
          deleted++
        }
      }
    })

    return e.json(200, { deleted: deleted })
  },
  $apis.requireAuth('users'),
)
