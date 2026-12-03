//
// Gravação em LOTE da chamada (tela /presenca).
//
// Antes, o app gravava a chamada de uma sala com ~1 requisição HTTP por pessoa
// (create/update em attendances, concorrência 5). Com dezenas de alunos isso
// significava dezenas de requisições — cada uma com seu RTT — e a gravação
// levava vários segundos. Este hook recebe TODAS as presenças da sala em UM
// único POST e grava tudo dentro de UMA transação.
//
// Corpo esperado (JSON):
// {
//   lesson_id: "<id da aula>",
//   records: [
//     { classroom: "A", status: "present", justification: "", notes: "",
//       person_kind: "child" | "guardian",
//       child_id: "<id>" (crianças) | guardian_id: "<id>" (responsáveis Sala D) }
//   ]
// }
//
// Aceita também camelCase (lessonId, childId, guardianId, personKind) e os
// nomes de lista entries/items no lugar de records.
//
// Para cada registro: se já existir presença da mesma pessoa na mesma aula
// (qualquer variante legada do índice único — person_kind preenchido, vazio ou
// ausente), ATUALIZA; senão, CRIA. Tudo dentro de uma transação: ou grava a
// chamada inteira, ou nada muda.
//
// Resposta: { saved, created, updated }
//
// A JSVM executa cada callback em um pool separado — toda a lógica fica inline
// dentro do callback (sem funções/constantes de nível superior).
routerAdd(
  'POST',
  '/ceps/attendance-bulk',
  (e) => {
    const app = e.app
    const auth = e.auth

    // Mesmas regras de escrita da coleção attendances (admin/dirigente/professor/auxiliar).
    const role = auth.getString('role') || ''
    if (role !== 'admin' && role !== 'dirigente' && role !== 'professor' && role !== 'auxiliar') {
      throw new ForbiddenError('Seu perfil não tem permissão para lançar presença.')
    }

    // Leitura do corpo: e.requestInfo().body é o caminho documentado do JSVM
    // (o corpo JSON já vem parseado e pode ser lido várias vezes).
    // e.bindBody({}) com objeto JS solto NÃO popula os campos (o dst precisa
    // ser struct tipada) e fazia a rota enxergar o corpo vazio — o erro
    // "Aula não informada (lesson_id)" da v0.0.211, mesmo com o campo no JSON.
    let body = {}
    try {
      const infoBody = e.requestInfo().body
      if (infoBody && typeof infoBody === 'object') {
        body = infoBody
      }
    } catch (_) {
      body = {}
    }

    // Aceita as duas convenções de nome (snake_case e camelCase) e os três
    // nomes de lista, para não quebrar clientes novos nem o fallback
    // por-pessoa do frontend.
    const lessonId = String(body.lesson_id || body.lessonId || '')
    const records = Array.isArray(body.records)
      ? body.records
      : Array.isArray(body.entries)
        ? body.entries
        : Array.isArray(body.items)
          ? body.items
          : []

    if (!lessonId) {
      throw new BadRequestError('Aula não informada (lesson_id).')
    }
    if (records.length === 0) {
      throw new BadRequestError('Nenhuma presença para gravar.')
    }

    // Normalização por item: aceita também camelCase (childId, guardianId,
    // personKind) vindo de clientes antigos/novos sem quebrar o fallback.
    for (const r of records) {
      if (r.child_id === undefined && r.childId !== undefined) r.child_id = r.childId
      if (r.guardian_id === undefined && r.guardianId !== undefined) r.guardian_id = r.guardianId
      if (r.person_kind === undefined && r.personKind !== undefined) r.person_kind = r.personKind
    }

    // Aula precisa existir (mensagem amigável em vez de erro de relação cru).
    try {
      app.findRecordById('lessons', lessonId)
    } catch (_) {
      throw new BadRequestError('Aula não encontrada. Atualize a tela e tente de novo.')
    }

    // Validação antecipada: rejeita payload malformado ANTES de abrir a transação.
    const validRooms = ['A', 'B', 'C', 'D']
    const validStatuses = ['present', 'absent', 'justified']
    for (const r of records) {
      const kind = String(r.person_kind || 'child')
      if (validRooms.indexOf(String(r.classroom || '')) === -1) {
        throw new BadRequestError('Sala inválida: ' + String(r.classroom || '(vazio)'))
      }
      if (validStatuses.indexOf(String(r.status || '')) === -1) {
        throw new BadRequestError('Situação de presença inválida.')
      }
      if (kind !== 'child' && kind !== 'guardian') {
        throw new BadRequestError('Tipo de participante inválido (person_kind).')
      }
      if (kind === 'guardian' && !r.guardian_id) {
        throw new BadRequestError('Responsável sem identificador (guardian_id).')
      }
      if (kind === 'child' && !r.child_id) {
        throw new BadRequestError('Criança sem identificador (child_id).')
      }
    }

    let created = 0
    let updated = 0

    app.runInTransaction((txApp) => {
      for (const r of records) {
        const classroom = String(r.classroom)
        const status = String(r.status)
        const justification = String(r.justification || '')
        const notes = String(r.notes || '')
        const kind = String(r.person_kind || 'child')

        // Um registro por pessoa/aula, cobrindo as variantes legadas do índice:
        // person_kind pode estar vazio ou ausente em linhas gravadas antes da
        // migração 0032/0034 — para crianças a linha antiga é child_id com
        // person_kind vazio; para responsáveis é sempre guardian_id.
        let existing = null
        try {
          existing = txApp.findFirstRecordByFilter(
            'attendances',
            kind === 'guardian'
              ? 'lesson_id = "' + lessonId + '" && guardian_id = "' + String(r.guardian_id) + '"'
              : 'lesson_id = "' + lessonId + '" && child_id = "' + String(r.child_id) + '"',
          )
        } catch (_) {
          existing = null
        }

        if (existing) {
          existing.set('classroom', classroom)
          existing.set('status', status)
          existing.set('justification', justification)
          existing.set('notes', notes)
          existing.set('person_kind', kind)
          if (kind === 'guardian') {
            existing.set('guardian_id', String(r.guardian_id))
            existing.set('child_id', null)
          } else {
            existing.set('child_id', String(r.child_id))
            existing.set('guardian_id', null)
          }
          txApp.save(existing)
          updated++
        } else {
          const col = txApp.findCollectionByNameOrId('attendances')
          const rec = new Record(col)
          rec.set('lesson_id', lessonId)
          rec.set('classroom', classroom)
          rec.set('status', status)
          rec.set('justification', justification)
          rec.set('notes', notes)
          rec.set('person_kind', kind)
          if (kind === 'guardian') {
            rec.set('guardian_id', String(r.guardian_id))
            rec.set('child_id', null)
          } else {
            rec.set('child_id', String(r.child_id))
            rec.set('guardian_id', null)
          }
          txApp.save(rec)
          created++
        }
      }
    })

    return e.json(200, { saved: created + updated, created: created, updated: updated })
  },
  $apis.requireAuth('users'),
)
