// pocketbase/hooks/cascade_delete_family.pb.js
//
// Exclusão em cascata server-side da FAMÍLIA, com auditoria completa.
//
// Motivação: excluir uma família que tem responsáveis, crianças, presenças,
// lançamentos DimDim, empréstimos devolvidos ou entregas da sacolinha falhava
// com o erro cru do PocketBase "Failed to delete record. Make sure that the
// record is not part of a required relation reference." Este hook remove (e
// loga em logs_exclusao) TODOS os dependentes antes de permitir o DELETE da
// família, tudo dentro da MESMA transação do DELETE.
//
// REGISTRO DO EVENTO (correção v0.0.315): o arquivo anterior usava
// onRecordBeforeDelete, que NÃO EXISTE na JSVM do PocketBase v0.23+ — o erro
// no carregamento do arquivo fazia o hook nunca ser registrado (silencioso em
// produção: o DELETE falhava com o erro cru de relação obrigatória e o stream
// de hooks ficava vazio). O hook correto é onRecordDelete, disparado ANTES
// das checagens internas de deleção (incluindo a checagem de relação
// obrigatória), dentro da mesma transação — o mesmo padrão de
// audit_deletion.pb.js e school_year_rules.pb.js deste projeto.
//
// Ordem da cascata (família):
//   1. natal_entregas + natal_entregas_criancas (sacolinha de Natal, por família)
//   2. bloqueio se houver empréstimo ATIVO/atrasado em book_loans (marker
//      EMPRESTIMO_ATIVO:; devolvidos são apagados e logados)
//   3. children (cada exclusão dispara o hook de criança abaixo, que limpa
//      attendances/dimdim/natal_entregas_criancas restantes e loga)
//   4. guardians (antes de cada um, presenças por guardian_id com log)
//   5. a própria família segue para o DELETE — a auditoria da família em si
//      vem do hook padrão de audit_deletion.pb.js
//
// Registros de OUTRAS famílias nunca são afetados: os filtros usam sempre o
// family_id/child_id do registro que está sendo excluído.
//
// NOTAS DE AMBIENTE (safety check deste projeto):
//  - sem $app.db()/newQuery/findAllRecords/countRecords com filtro: a
//    varredura usa findRecordsByFilter em lotes de 100 com offset fixo 0
//    (cada lote apagado desloca a janela);
//  - sem {} indexado por variável; sem consulta a users/_superusers;
//  - a JSVM executa cada callback em um pool separado — TODA a lógica fica
//    inline dentro dos callbacks (sem funções/constantes de nível superior
//    compartilhadas entre callbacks).

// ---------------------------------------------------------------------------
// Crianças: limpa dependentes antes da exclusão (dispara em todo DELETE de
// criança, direto ou em cascata a partir da família)
// ---------------------------------------------------------------------------
onRecordDelete((e) => {
  let falhou = false
  try {
    const app = e.app
    const childRec = e.record
    const authRecord = e.auth
    const childId = childRec.id
    const childName = childRec.getString('name') || childId

    let logsCol = null
    try {
      logsCol = app.findCollectionByNameOrId('logs_exclusao')
    } catch (err) {
      console.error('Coleção logs_exclusao não encontrada:', err)
      logsCol = null
    }

    // NOTA: book_loans NÃO é excluído na remoção da criança (registro
    // permanente do histórico de empréstimos, com snapshot dos dados). O
    // bloqueio de empréstimo ativo é feito no hook da FAMÍLIA, e apenas
    // devolvidos são apagados lá.
    const alvos = [
      {
        collection: 'attendances',
        filter: `child_id = "${childId}"`,
        type: 'Presença',
        identifier: (rec) => `Presença #${rec.id}`,
        details: (rec) =>
          `Status: ${rec.getString('status')} | Sala: ${rec.getString('classroom')}`,
      },
      {
        collection: 'dimdim_transactions',
        filter: `child_id = "${childId}"`,
        type: 'Lançamento DimDim',
        identifier: (rec) =>
          `${(rec.getString('type') || '').toUpperCase()} de ${rec.getFloat('amount')} DD`,
        details: (rec) => `Motivo: ${rec.getString('reason') || 'Sem motivo'}`,
      },
      {
        collection: 'natal_entregas_criancas',
        filter: `child_id = "${childId}"`,
        type: 'Entrega Sacolinha de Natal (Criança)',
        identifier: (rec) => rec.getString('receiver_name') || rec.id,
        details: (rec) => `Entrega de ${rec.getString('delivered_at')}`,
      },
    ]

    for (const alvo of alvos) {
      // Varredura em lotes de 100 com offset 0 (padrão do projeto): cada lote
      // apagado desloca a janela, então sempre pegamos os próximos 100 que
      // sobraram, sem carregar tudo de uma vez na memória da JSVM.
      const BATCH = 100
      for (;;) {
        if (falhou) break
        let records = []
        try {
          records = app.findRecordsByFilter(alvo.collection, alvo.filter, '-created', BATCH, 0)
        } catch (err) {
          console.error(`Falha ao listar ${alvo.collection} de ${childId}:`, err)
          break
        }
        if (!records.length) break
        for (const rec of records) {
          try {
            app.delete(rec)
          } catch (err) {
            console.error(`Falha ao excluir ${alvo.collection} ${rec.id}:`, err)
            // Um dependente que não pode ser apagado invalida a exclusão da
            // própria criança (a transação será revertida). Parar aqui evita
            // apagar e logar dezenas de registros que serão revertidos.
            falhou = true
            break
          }
          try {
            if (logsCol) {
              const logRec = new Record(logsCol)
              if (authRecord) {
                logRec.set('user_id', authRecord.id)
                logRec.set(
                  'operator_name',
                  authRecord.getString('name') || authRecord.getString('email') || 'Operador',
                )
                logRec.set('operator_role', authRecord.getString('role') || 'operador')
              } else {
                logRec.set('operator_name', 'Sistema (Interno)')
                logRec.set('operator_role', 'sistema')
              }
              logRec.set('record_type', alvo.type)
              logRec.set('record_identifier', alvo.identifier(rec))
              logRec.set('details', `${alvo.details(rec)} | Criança vinculada: ${childName}`)
              app.save(logRec)
            }
          } catch (err) {
            console.error('Falha ao gravar log de exclusão em cascata:', err)
          }
        }
        if (records.length < BATCH) break
      }
    }
  } catch (err) {
    console.error('Erro na cascata de dependentes da criança:', err)
  }
  if (falhou) {
    // Aborta a exclusão da criança (e com ela, da família) com mensagem clara.
    throw new BadRequestError(
      'Não foi possível concluir a exclusão da família: um registro vinculado não pôde ser removido. Tente novamente ou procure o suporte.',
    )
  }
  e.next()
}, 'children')

// ---------------------------------------------------------------------------
// Famílias: remove TODOS os dependentes antes da exclusão
// ---------------------------------------------------------------------------
onRecordDelete((e) => {
  let erroCascata = ''
  let familyId = ''
  try {
    const app = e.app
    const familyRec = e.record
    const authRecord = e.auth
    familyId = familyRec.id
    const familyName = familyRec.getString('reference_name') || familyId

    console.log(`[cascade_delete_family] Iniciando cascata da família ${familyId} (${familyName})`)

    let logsCol = null
    try {
      logsCol = app.findCollectionByNameOrId('logs_exclusao')
    } catch (err) {
      console.error('Coleção logs_exclusao não encontrada:', err)
      logsCol = null
    }

    const logar = (rec, type, identifier, details) => {
      try {
        if (!logsCol) return
        const logRec = new Record(logsCol)
        if (authRecord) {
          logRec.set('user_id', authRecord.id)
          logRec.set(
            'operator_name',
            authRecord.getString('name') || authRecord.getString('email') || 'Operador',
          )
          logRec.set('operator_role', authRecord.getString('role') || 'operador')
        } else {
          logRec.set('operator_name', 'Sistema (Interno)')
          logRec.set('operator_role', 'sistema')
        }
        logRec.set('record_type', type)
        logRec.set('record_identifier', identifier)
        logRec.set('details', details)
        app.save(logRec)
      } catch (err) {
        console.error('Falha ao gravar log de exclusão em cascata da família:', err)
      }
    }

    // 1. Entregas de sacolinha da família (por família)
    const alvos = [
      {
        collection: 'natal_entregas',
        filter: `family_id = "${familyId}"`,
        type: 'Entrega Sacolinha de Natal',
        identifier: (rec) => rec.getString('person_name') || rec.id,
        details: (rec) => `Entrega de ${rec.getString('delivered_at')} | Família: ${familyName}`,
      },
      {
        collection: 'natal_entregas_criancas',
        filter: `family_id = "${familyId}"`,
        type: 'Entrega Sacolinha de Natal (Criança)',
        identifier: (rec) => rec.getString('receiver_name') || rec.id,
        details: (rec) => `Entrega de ${rec.getString('delivered_at')} | Família: ${familyName}`,
      },
    ]

    for (const alvo of alvos) {
      // Varredura em lotes de 100 com offset 0 (padrão do projeto).
      const BATCH = 100
      for (;;) {
        let records = []
        try {
          records = app.findRecordsByFilter(alvo.collection, alvo.filter, '-created', BATCH, 0)
        } catch (err) {
          console.error(`Falha ao listar ${alvo.collection} de ${familyId}:`, err)
          break
        }
        if (!records.length) break
        for (const rec of records) {
          try {
            app.delete(rec)
            logar(rec, alvo.type, alvo.identifier(rec), alvo.details(rec))
          } catch (err) {
            console.error(`Falha ao excluir ${alvo.collection} ${rec.id}:`, err)
            erroCascata = `Não foi possível excluir um lançamento de entrega de sacolinha (${alvo.collection}).`
            break
          }
        }
        if (erroCascata) break
        if (records.length < BATCH) break
      }
      if (erroCascata) break
    }

    // 2. Empréstimos da biblioteca das crianças da família (regra v0.0.247):
    //    empréstimo ATIVO/atrasado BLOQUEIA a exclusão (nada é apagado);
    //    apenas devolvidos são apagados e logados.
    const BATCH_FAMILIA = 100
    if (!erroCascata) {
      let filhosEmprestimos = []
      try {
        filhosEmprestimos = app.findRecordsByFilter(
          'children',
          `family_id = "${familyId}"`,
          '-created',
          BATCH_FAMILIA,
          0,
        )
      } catch (err) {
        console.error(`Falha ao listar children (empréstimos) de ${familyId}:`, err)
        erroCascata = 'Não foi possível verificar os empréstimos da biblioteca da família.'
        filhosEmprestimos = []
      }
      for (const filho of filhosEmprestimos) {
        for (;;) {
          let emprestimos = []
          try {
            emprestimos = app.findRecordsByFilter(
              'book_loans',
              `child_id = "${filho.id}"`,
              '-created',
              BATCH_FAMILIA,
              0,
            )
          } catch (err) {
            console.error(`Falha ao listar book_loans de ${filho.id}:`, err)
            break
          }
          if (!emprestimos.length) break
          for (const emprestimo of emprestimos) {
            const status = emprestimo.getString('status')
            if (status === 'active' || status === 'overdue') {
              const titulo = emprestimo.getString('book_title') || 'um livro'
              erroCascata = `EMPRESTIMO_ATIVO: Não foi possível excluir a família: a criança ${filho.getString('name') || filho.id} está com o empréstimo do livro "${titulo}" em aberto. Registre a devolução na Biblioteca antes de excluir a família.`
              break
            }
            try {
              app.delete(emprestimo)
              logar(
                emprestimo,
                'Empréstimo',
                `Empréstimo #${emprestimo.id}`,
                `Status: ${status} | Obra: ${emprestimo.getString('book_title') || 'N/A'} | Criança vinculada: ${filho.getString('name') || filho.id} | Família: ${familyName}`,
              )
            } catch (err) {
              console.error(`Falha ao excluir book_loans ${emprestimo.id}:`, err)
              erroCascata =
                'Não foi possível excluir um empréstimo devolvido da biblioteca da família.'
              break
            }
          }
          if (erroCascata) break
          if (emprestimos.length < BATCH_FAMILIA) break
        }
        if (erroCascata) break
      }
    }

    // 3. Crianças da família. Apaga as CRIANÇAS primeiro: cada app.delete
    //    dispara o hook de children acima (presenças, DimDim e entregas por
    //    criança) e a auditoria de audit_deletion.pb.js.
    if (!erroCascata) {
      for (;;) {
        let filhos = []
        try {
          filhos = app.findRecordsByFilter(
            'children',
            `family_id = "${familyId}"`,
            '-created',
            BATCH_FAMILIA,
            0,
          )
        } catch (err) {
          console.error(`Falha ao listar children de ${familyId}:`, err)
          erroCascata = 'Não foi possível listar as crianças da família.'
          break
        }
        if (!filhos.length) break
        let falhou = false
        for (const filho of filhos) {
          try {
            app.delete(filho)
          } catch (err) {
            console.error(`Falha ao excluir child ${filho.id}:`, err)
            erroCascata = 'Não foi possível excluir uma criança vinculada à família.'
            falhou = true
            break
          }
        }
        if (falhou) break
      }
    }

    // 4. Responsáveis da família. Para cada um, apaga antes as presenças
    //    ligadas a ele (guardian_id) com log individual, para não deixar
    //    órfãs com person_kind 'guardian'. A auditoria do próprio responsável
    //    vem do hook de guardians em audit_deletion.pb.js.
    if (!erroCascata) {
      for (;;) {
        let responsaveis = []
        try {
          responsaveis = app.findRecordsByFilter(
            'guardians',
            `family_id = "${familyId}"`,
            '-created',
            BATCH_FAMILIA,
            0,
          )
        } catch (err) {
          console.error(`Falha ao listar guardians de ${familyId}:`, err)
          erroCascata = 'Não foi possível listar os responsáveis da família.'
          break
        }
        if (!responsaveis.length) break
        let falhou = false
        for (const guardian of responsaveis) {
          const guardianName = guardian.getString('name') || guardian.id
          for (;;) {
            let presencas = []
            try {
              presencas = app.findRecordsByFilter(
                'attendances',
                `guardian_id = "${guardian.id}"`,
                '-created',
                BATCH_FAMILIA,
                0,
              )
            } catch (err) {
              console.error(`Falha ao listar attendances de guardian ${guardian.id}:`, err)
              erroCascata = 'Não foi possível listar as presenças de um responsável da família.'
              falhou = true
              break
            }
            if (!presencas.length) break
            for (const presenca of presencas) {
              try {
                app.delete(presenca)
                logar(
                  presenca,
                  'Presença',
                  `Presença #${presenca.id}`,
                  `Status: ${presenca.getString('status')} | Sala: ${presenca.getString('classroom')} | Responsável vinculado: ${guardianName} | Família: ${familyName}`,
                )
              } catch (err) {
                console.error(`Falha ao excluir attendance ${presenca.id}:`, err)
                erroCascata = 'Não foi possível excluir uma presença de responsável da família.'
                falhou = true
                break
              }
            }
            if (falhou || presencas.length < BATCH_FAMILIA) break
          }
          if (falhou) break
          try {
            app.delete(guardian)
          } catch (err) {
            console.error(`Falha ao excluir guardian ${guardian.id}:`, err)
            erroCascata = 'Não foi possível excluir um responsável vinculado à família.'
            falhou = true
            break
          }
        }
        if (falhou) break
      }
    }
  } catch (err) {
    console.error('Erro na cascata da família:', err)
    // Erro inesperado: não seguir para o DELETE da família (que falharia com
    // o erro cru de relação obrigatória).
    if (!erroCascata) erroCascata = 'Erro inesperado ao remover os dados vinculados.'
  }
  if (erroCascata) {
    // Aborta a exclusão da família com mensagem clara (a transação é revertida).
    // O marker EMPRESTIMO_ATIVO: identifica o caso de biblioteca — o cliente
    // usa essa mensagem direto (ela já vem pronta e amigável).
    const msg = erroCascata.startsWith('EMPRESTIMO_ATIVO:')
      ? erroCascata.slice('EMPRESTIMO_ATIVO:'.length).trim()
      : `Não foi possível concluir a exclusão da família: ${erroCascata} Nenhum dado foi removido. Tente novamente ou procure o suporte.`
    console.error(`[cascade_delete_family] Exclusão de família ${familyId} abortada: ${msg}`)
    throw new BadRequestError(msg)
  }
  console.log(`[cascade_delete_family] Cascata da família ${familyId} concluída com sucesso`)
  e.next()
}, 'families')
