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
      // Sem filtro de situação: apaga presentes, ausentes E justificadas da
      // aula+sala. Lotes de 100 (getFullList estouraria a memória da JSVM em
      // salas com muitas presenças). Erros NÃO são engolidos: se algo falhar,
      // a transação inteira é desfeita e a chamada continua como estava.
      for (;;) {
        const batch = txApp.findRecordsByFilter(
          'attendances',
          'lesson_id = "' + lessonId + '" && classroom = "' + classroom + '"',
          '',
          100,
          0,
        )
        if (batch.length === 0) break
        for (const rec of batch) {
          txApp.delete(rec)
          deleted++
        }
      }

      // Confere que nada sobrou na aula+sala antes de confirmar.
      const leftover = txApp.findRecordsByFilter(
        'attendances',
        'lesson_id = "' + lessonId + '" && classroom = "' + classroom + '"',
        '',
        1,
        0,
      )
      if (leftover.length > 0) {
        throw new BadRequestError('Não foi possível apagar todas as presenças desta chamada.')
      }

      // Remove a linha do cache de aulas lançadas explicitamente (não depende
      // só do hook de delete), para o sábado voltar a "não lançada" e aparecer
      // como próximo a lançar.
      let cache = null
      try {
        cache = txApp.findFirstRecordByFilter(
          'launched_lessons_cache',
          'lesson_id = "' + lessonId + '" && classroom = "' + classroom + '"',
        )
      } catch (_) {
        cache = null
      }
      if (cache) {
        txApp.delete(cache)
      }
    })

    return e.json(200, { deleted: deleted })
  },
  $apis.requireAuth('users'),
)
