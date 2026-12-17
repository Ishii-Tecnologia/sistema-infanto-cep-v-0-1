// pocketbase/hooks/cascade_delete_family.pb.js
//
// Exclusão em cascata server-side da FAMÍLIA, com auditoria completa.
//
// Motivação: excluir uma família que tem responsáveis, crianças, presenças,
// lançamentos DimDim, empréstimos ou entregas da sacolinha falhava com o erro
// cru do PocketBase "Failed to delete record. Make sure that the record is not
// part of a required relation reference." A cascata do banco cobre as relações
// (migração 0026), mas cada exclusão em cascata não passa pelas regras de API
// nem grava log — e o padrão do sistema é registrar TODA exclusão em
// logs_exclusao (ver audit_deletion.pb.js). Este hook garante os dois pontos:
//
// 1. Antes de qualquer criança ser excluída (direta ou em cascata via família),
//    os registros dependentes dela são removidos com log individual:
//    attendances, dimdim_transactions e natal_entregas_criancas.
// 2. Antes de qualquer família ser excluída, as entregas de sacolinha
//    (natal_entregas e natal_entregas_criancas) dela são removidas com log
//    individual.
// 3. A própria família e seus filhos diretos (guardians, children) seguem
//    gerando log pelo hook padrão de auditoria (audit_deletion.pb.js).
//
// Registros de OUTRAS famílias nunca são afetados: os filtros usam sempre o
// family_id/child_id do registro que está sendo excluído.
//
// NOTA: a JSVM executa cada callback em um pool separado — TODA a lógica fica
// inline dentro dos callbacks (sem funções/constantes de nível superior).
//
// DESEMPENHO (v0.0.309):
//  - findCollectionByNameOrId('logs_exclusao') saiu do laço: é buscada UMA vez
//    por callback (consultas repetidas dentro do laço custavam uma varredura
//    extra por registro apagado);
//  - varredura em lotes de 100 com offset em vez de carregar tudo de uma vez
//    (padrão aceito pela verificação de segurança deste projeto; o JSVM não
//    aceita countRecords com filtro nem SQL direto);
//  - natal_entregas_criancas entrou no hook da família — era apagada só pelo
//    hook da criança (com delete por criança) ou não era apagada/logada;
//  - o hook da criança SAI do laço no primeiro sinal de falha real: um erro
//    em um dependente aborta a exclusão da criança (regra de negócio), então
//    continuar apagando/logando os outros é trabalho perdido — e o usuário
//    esperava o dobro do tempo para ver o toast de erro.

// Crianças: limpa dependentes antes da exclusão
onRecordBeforeDelete((e) => {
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

    // NOTA: book_loans NÃO é mais excluído na remoção da criança/família
    // (registro permanente do histórico de empréstimos, com snapshot dos dados).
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
      // Varredura em lotes de 100 com offset (padrão do projeto): evita
      // carregar milhares de presenças de uma vez na memória da JSVM.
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
        // Offset fixo em 0: cada lote apagado desloca a janela, então sempre
        // pegamos os próximos 100 que sobraram.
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

// Famílias: remove entregas de sacolinha antes da exclusão
onRecordBeforeDelete((e) => {
  let erroCascata = ''
  try {
    const app = e.app
    const familyRec = e.record
    const authRecord = e.auth
    const familyId = familyRec.id
    const familyName = familyRec.getString('reference_name') || familyId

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
        console.error('Falha ao gravar log de exclusão de entrega de sacolinha:', err)
      }
    }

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
      // Varredura em lotes de 100 com offset (padrão do projeto): evita
      // carregar tudo de uma vez na memória da JSVM.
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
          } catch (err) {
            console.error(`Falha ao excluir ${alvo.collection} ${rec.id}:`, err)
            continue
          }
          logar(rec, alvo.type, alvo.identifier(rec), alvo.details(rec))
        }
        if (records.length < BATCH) break
      }
    }
    // Empréstimos da biblioteca das crianças da família (regra da v0.0.247):
    // empréstimo ATIVO/atrasado BLOQUEIA a exclusão (nada é apagado); apenas
    // devolvidos são apagados em cascata (histórico permanente, mas a criança
    // deixa de existir — o snapshot segue no log de auditoria).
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

    // Crianças e responsáveis da família. Apaga as CRIANÇAS primeiro: cada
    // app.delete dispara o hook de children (presenças, DimDim e entregas por
    // criança) e o log de auditoria de audit_deletion.pb.js.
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

    // Depois os responsáveis: para cada um, apaga antes as presenças ligadas
    // a ele (guardian_id) com log individual, para não deixar órfãs com
    // person_kind 'guardian'. A auditoria do próprio responsável vem do hook
    // de guardians em audit_deletion.pb.js.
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
              } catch (err) {
                console.error(`Falha ao excluir attendance ${presenca.id}:`, err)
                erroCascata = 'Não foi possível excluir uma presença de responsável da família.'
                falhou = true
                break
              }
              logar(
                presenca,
                'Presença',
                `Presença #${presenca.id}`,
                `Status: ${presenca.getString('status')} | Sala: ${presenca.getString('classroom')} | Responsável vinculado: ${guardianName} | Família: ${familyName}`,
              )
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
    console.error('Erro na cascata de entregas da sacolinha:', err)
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
  e.next()
}, 'families')
