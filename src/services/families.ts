import pb from '@/lib/pocketbase/client'
import { Family, Guardian, Child, ClassroomId } from '@/types'
import { normalizeSearchText } from '@/lib/familySearch'
import { dataUrlToFile, isBase64DataUrl } from '@/services/photos'
import {
  getClassroomScope,
  ClassroomScope,
  familyInScope,
  classroomScopeToChildFilter,
} from '@/services/classroomScope'

/**
 * Normaliza a data de nascimento digitada/ditada para ISO (YYYY-MM-DD).
 * A interface exibe e manipula a data no formato numérico dd/mm/aaaa — este
 * helper converte para ISO antes de gravar no banco. Aceita também valores
 * que já vêm em ISO (YYYY-MM-DD, com ou sem hora). Retorna null se inválido.
 */
export function normalizeBirthDateIso(raw?: string | null): string | null {
  const clean = (raw || '').trim()
  if (!clean) return null
  if (/^\d{4}-\d{2}-\d{2}( .*)?$/.test(clean) || clean.includes('T')) {
    return clean
  }
  const br = clean.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (br) {
    const [, d, m, y] = br
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`
  }
  return null
}

/** Converte dd/mm/aaaa (ou ISO) para o formato gravado no banco (ISO c/ hora). */
export function toBirthDatePayload(value?: string | null): string {
  const iso = normalizeBirthDateIso(value)
  if (!iso) return ''
  return iso.includes('T') || iso.includes(' ') ? iso : `${iso} 00:00:00.000Z`
}

/**
 * Sanitiza payload para a coleção 'families' removendo campos de sistema,
 * relações, expand ou valores inválidos de e-mail.
 */
function sanitizeFamilyPayload(data: Partial<Family>): Record<string, any> {
  const payload: Record<string, any> = {}

  if (data.reference_name !== undefined) {
    payload.reference_name = (data.reference_name || '').trim()
  }
  if (data.primary_phone !== undefined) {
    payload.primary_phone = (data.primary_phone || '').trim()
  }
  if (data.address !== undefined) {
    payload.address = (data.address || '').trim()
  }
  if (data.bairro !== undefined) {
    payload.bairro = (data.bairro || '').trim()
  }
  if (data.notes !== undefined) {
    payload.notes = (data.notes || '').trim()
  }
  // Checkbox "Cadastro Cesta Básica" da ficha da família (bool, default false)
  if (data.cesta_basica !== undefined) {
    payload.cesta_basica = Boolean(data.cesta_basica)
  }

  return payload
}

/**
 * Sanitiza payload para a coleção 'guardians' garantindo apenas campos válidos.
 * Campos inválidos/extra são simplesmente ignorados.
 */
const PHOTO_MAX_BYTES = 5 * 1024 * 1024

/**
 * Payload de foto para guardians/children, no padrão arquivo (natal_entregas):
 * a imagem sai como ARQUIVO no campo `photo` (FormData). O Base64 em photo_url
 * NÃO é mais gravado — ele é convertido em File aqui; uma URL de texto comum em
 * photo_url (não Base64) segue como fallback legado, sem conversão.
 * Retorna o FormData do payload (campos texto + arquivo photo) ou null quando
 * nada precisa ser gravado.
 */
function buildPhotoFormData(
  collection: 'children' | 'guardians',
  data: Partial<Guardian> | Partial<Child>,
): FormData | null {
  const dataUrl = typeof data.photo_url === 'string' ? data.photo_url : ''
  const fileFromDataUrl = isBase64DataUrl(dataUrl) ? dataUrlToFile(dataUrl) : null
  const hasFile = data.photo instanceof File
  if (!hasFile && !fileFromDataUrl) return null

  const file = hasFile ? (data.photo as File) : fileFromDataUrl!
  if (!file) return null
  // PocketBase limita arquivos em 5 MB — acima disso descarta com aviso
  // (photo_url Base64 original permanece intacta no registro para leitura).
  if (file.size > PHOTO_MAX_BYTES) {
    console.warn(
      `[families] foto de ${collection} maior que 5 MB (${file.size} bytes) — upload ignorado`,
    )
    return null
  }

  const form = new FormData()
  form.append('photo', file)
  return form
}

/**
 * Junta o FormData da foto com os campos texto do payload: todos os campos
 * escalares viram entradas de string no mesmo FormData (multipart), que é o
 * formato que o PocketBase aceita para create/update com arquivo.
 */
function mergeFormWithPayload(form: FormData, payload: Record<string, any>): FormData {
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined || value === null) continue
    form.append(key, typeof value === 'boolean' ? String(value) : String(value))
  }
  return form
}

function sanitizeGuardianPayload(data: Partial<Guardian>): Record<string, any> {
  const payload: Record<string, any> = {}

  if (data.family_id !== undefined && data.family_id) {
    payload.family_id = data.family_id
  }
  if (data.name !== undefined) {
    payload.name = (data.name || '').trim()
  }
  if (data.relationship !== undefined) {
    payload.relationship = (data.relationship || '').trim()
  }
  if (data.phone !== undefined) {
    payload.phone = (data.phone || '').trim()
  }
  if (data.birth_date !== undefined) {
    payload.birth_date = toBirthDatePayload(data.birth_date)
  }
  if (data.is_emergency_contact !== undefined) {
    payload.is_emergency_contact = Boolean(data.is_emergency_contact)
  }
  // Checkbox "Participa da Sala de Aula da Família (Sala D)" do wizard
  // (bool, default false — ausente/gravação falsa é tratada como false)
  if (data.participa_sala_aula !== undefined) {
    payload.participa_sala_aula = Boolean(data.participa_sala_aula)
  }
  // photo_url Base64 NÃO é gravado (novo padrão: campo arquivo photo).
  // Uma URL http(s) legada em photo_url continua sendo aceita.
  if (data.photo_url !== undefined && !isBase64DataUrl(data.photo_url)) {
    payload.photo_url = (data.photo_url || '').trim()
  }

  return payload
}

/**
 * Sanitiza payload para a coleção 'children' garantindo apenas campos válidos.
 */
function sanitizeChildPayload(data: Partial<Child>): Record<string, any> {
  const payload: Record<string, any> = {}

  if (data.family_id !== undefined && data.family_id) {
    payload.family_id = data.family_id
  }
  if (data.name !== undefined) {
    payload.name = (data.name || '').trim()
  }
  if (data.birth_date !== undefined && data.birth_date) {
    payload.birth_date = toBirthDatePayload(data.birth_date)
  }
  if (data.classroom !== undefined && data.classroom) {
    payload.classroom = data.classroom
  }
  // photo_url Base64 NÃO é gravado (novo padrão: campo arquivo photo).
  // Uma URL http(s) legada em photo_url continua sendo aceita.
  if (data.photo_url !== undefined && !isBase64DataUrl(data.photo_url)) {
    payload.photo_url = (data.photo_url || '').trim()
  }
  if (data.clothing_size !== undefined) {
    payload.clothing_size = (data.clothing_size || '').trim()
  }
  if (data.shoe_size !== undefined) {
    payload.shoe_size = (data.shoe_size || '').trim()
  }
  if (data.allergies !== undefined) {
    payload.allergies = (data.allergies || '').trim()
  }
  if (data.medical_notes !== undefined) {
    payload.medical_notes = (data.medical_notes || '').trim()
  }
  if (data.image_authorized !== undefined) {
    payload.image_authorized = data.image_authorized !== false
  }
  if (data.dimdim_balance !== undefined) {
    payload.dimdim_balance = typeof data.dimdim_balance === 'number' ? data.dimdim_balance : 0
  }
  if (data.active !== undefined) {
    payload.active = data.active !== false
  }

  return payload
}

/** Tamanho da página do modal de Famílias (paginação server-side). */
export const FAMILIES_PAGE_SIZE = 25

/** PocketBase aceita no máximo 500 itens por lote de getFullList (batch). */
const LIST_BATCH = 500

/**
 * Página de famílias direto do banco (paginação server-side). A busca, quando
 * há texto, é aplicada NO SERVIDOR antes de paginar — cobre nome de referência,
 * endereço, bairro, telefone sem máscara e os nomes dos responsáveis/crianças
 * (filtros de retro-relação family_id.name etc.), então encontra famílias fora
 * da página atual. Ordenação por reference_name, como a lista já vinha sendo
 * exibida. PocketBase devolve totalPages/totalItems na resposta.
 */
async function fetchFamiliesPage(
  page: number,
  search: string,
  scopeValue: ClassroomScope,
  childFilter: string | null,
): Promise<{ families: Family[]; totalItems: number; totalPages: number }> {
  const tokens = normalizeSearchText(search).split(/\s+/).filter(Boolean)
  const familyFilter = buildFamilySearchFilter(tokens)

  const result = await pb.collection('families').getList<Family>(page, FAMILIES_PAGE_SIZE, {
    sort: 'reference_name',
    ...(familyFilter ? { filter: familyFilter } : {}),
  })

  // Responsáveis e crianças apenas das famílias DESTA página (nada do banco
  // inteiro), em paralelo, com o recorte do escopo.
  const families = await attachChildrenToScopes(result.items, scopeValue, childFilter)
  return { families, totalItems: result.totalItems, totalPages: result.totalPages }
}

/**
 * Filtro de busca de famílias no servidor: cada palavra precisa aparecer em
 * pelo menos um dos campos pesquisáveis (MESMA regra de familyMatchesSearch,
 * só que aplicada antes de paginar). Telefone entra sem máscara.
 */
function buildFamilySearchFilter(tokens: string[]): string | null {
  if (tokens.length === 0) return null

  // Campos diretos casam com "~"; campos de retro-relação (guardians/children
  // via family_id) NESTE PocketBase só casam com o operador "?~" — o "~"
  // simples falha silenciosamente para a relação invertida (a busca por nome
  // de criança, ex. "Samira", não encontrava a família).
  const directFields = ['reference_name', 'address', 'bairro', 'primary_phone']
  const backRelationFields = [
    'guardians_via_family_id.name',
    'guardians_via_family_id.phone',
    'children_via_family_id.name',
  ]

  return tokens
    .map((token) => {
      const ors = [
        ...directFields.map((f) => `${f} ~ "${token}"`),
        ...backRelationFields.map((f) => `${f} ?~ "${token}"`),
      ]
      return `(${ors.join(' || ')})`
    })
    .join(' && ')
}

/**
 * Filtro das crianças da página: retro-relação pelos ids das famílias da
 * página + recorte do escopo de sala (quando houver).
 */
function buildPageChildrenFilter(pageIds: string[], childFilter: string | null): string {
  const inPage = pageIds.map((id) => `family_id ?= "${id}"`).join(' || ')
  return childFilter ? `(${inPage}) && ${childFilter}` : inPage
}

/**
 * Quantos ids de família entram em cada filtro de responsáveis/crianças. Um
 * filtro único com o cadastro inteiro (milhares de "family_id ?= ...") gera uma
 * URL e uma consulta enormes; em lotes, as requisições correm em paralelo e
 * cada uma fica pequena. O resultado é o mesmo.
 */
const FAMILY_ID_CHUNK = 100

function chunkIds(ids: string[], size: number): string[][] {
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += size) chunks.push(ids.slice(i, i + size))
  return chunks
}

async function attachChildrenToScopes(
  families: Family[],
  scopeValue: ClassroomScope,
  childFilter: string | null,
): Promise<Family[]> {
  const pageIds = families.map((f) => f.id)
  const idChunks = chunkIds(pageIds, FAMILY_ID_CHUNK)
  const [guardianLists, childLists] = await Promise.all([
    Promise.all(
      idChunks.map((chunk) =>
        pb.collection('guardians').getFullList<Guardian>({
          filter: `family_id ?= "${chunk.join('" || family_id ?= "')}"`,
        }),
      ),
    ),
    Promise.all(
      idChunks.map((chunk) =>
        pb.collection('children').getFullList<Child>({
          sort: 'name',
          filter: buildPageChildrenFilter(chunk, childFilter),
        }),
      ),
    ),
  ])
  // Cada família cai inteira em um único lote: a ordenação por nome das
  // crianças e a ordem dos responsáveis por família são preservadas.
  const guardians = guardianLists.flat()
  const children = childLists.flat()

  const guardianMap = new Map<string, Guardian[]>()
  for (const g of guardians) {
    const list = guardianMap.get(g.family_id) || []
    list.push(g)
    guardianMap.set(g.family_id, list)
  }

  const childMap = new Map<string, Child[]>()
  for (const c of children) {
    const list = childMap.get(c.family_id) || []
    list.push(c)
    childMap.set(c.family_id, list)
  }

  // Mesma semântica de getAll: criança fora do escopo sai da família;
  // família sem criança no escopo sai do lote.
  return families
    .filter((f) => familyInScope(scopeValue, childMap.get(f.id)))
    .map((f) => ({
      ...f,
      guardians: guardianMap.get(f.id) || [],
      children: childMap.get(f.id) || [],
    }))
}

export const familyService = {
  /**
   * Carrega UMA página de famílias do banco (paginação server-side), com a
   * busca aplicada NO SERVIDOR antes de paginar — encontrar família fora da
   * página atual funciona. Responsáveis e crianças vêm apenas das famílias da
   * página, em paralelo, já recortados pelo escopo de sala do operador.
   */
  async getPage(page: number, search: string, scope?: ClassroomScope) {
    const scopeValue = scope ?? getClassroomScope(pb.authStore.record as any)
    const childFilter = classroomScopeToChildFilter(scopeValue)
    return fetchFamiliesPage(page, search, scopeValue, childFilter)
  },

  /**
   * Lista COMPLETA de famílias (todas as páginas, em lotes de 500), no mesmo
   * formato de getAll antes da paginação: usada pela exportação CSV e
   * importação, que precisam do cadastro inteiro mesmo com a tela paginada.
   * Aceita o texto da busca da tela: quando preenchido, o servidor filtra
   * antes de devolver (a exportação sai com o recorte da busca da tela).
   */
  async getForListAll(scope?: ClassroomScope, search = ''): Promise<Family[]> {
    const scopeValue = scope ?? getClassroomScope(pb.authStore.record as any)
    const childFilter = classroomScopeToChildFilter(scopeValue)
    // Mesma busca do servidor da paginação (reference_name, endereço, bairro,
    // telefone, responsáveis e crianças via retro-relação), aplicada antes da
    // lista completa.
    const tokens = normalizeSearchText(search).split(/\s+/).filter(Boolean)
    const searchFilter = buildFamilySearchFilter(tokens)
    const families = await pb.collection('families').getFullList<Family>({
      sort: 'reference_name',
      batch: LIST_BATCH,
      ...(searchFilter ? { filter: searchFilter } : {}),
    })
    const filtered = await attachChildrenToScopes(families, scopeValue, childFilter)
    if (scopeValue !== 'all') {
      return filtered.filter((f) => (f.children?.length ?? 0) > 0)
    }
    return filtered
  },

  /**
   * Carrega TODAS as famílias (lista completa, sem paginação) no mesmo formato
   * de getForListAll: a tela de chamada (Sala D), o painel, os relatórios e a
   * Festa de Natal dependem do cadastro inteiro — comportamento antigo de
   * getAll, preservado (a paginação vale só para o modal de Famílias).
   */
  getAll(classroomOrScope?: ClassroomScope): Promise<Family[]> {
    // Compatibilidade: chamadas antigas passavam o escopo ('all') — mantido.
    return this.getForListAll(classroomOrScope)
  },

  /**
   * Carrega UMA família no mesmo formato de getAll (crianças filtradas pelo
   * escopo de sala e ordenadas por nome). Devolve null quando a família não
   * está no escopo do operador. Usada para atualizar só o registro alterado na
   * lista em memória, sem recarregar todas as famílias.
   */
  async getForList(id: string, scope?: ClassroomScope): Promise<Family | null> {
    const scopeValue = scope ?? getClassroomScope(pb.authStore.record as any)
    const childFilter = classroomScopeToChildFilter(scopeValue)

    const [family, guardians, children] = await Promise.all([
      pb.collection('families').getOne<Family>(id),
      pb.collection('guardians').getFullList<Guardian>({
        filter: `family_id = "${id}"`,
      }),
      pb.collection('children').getFullList<Child>({
        sort: 'name',
        filter: childFilter ? `family_id = "${id}" && ${childFilter}` : `family_id = "${id}"`,
      }),
    ])

    if (!familyInScope(scopeValue, children)) return null
    return { ...family, guardians, children }
  },

  async getById(id: string): Promise<Family> {
    const family = await pb.collection('families').getOne<Family>(id)
    const [guardians, children] = await Promise.all([
      pb.collection('guardians').getFullList<Guardian>({
        filter: `family_id = "${id}"`,
      }),
      pb.collection('children').getFullList<Child>({
        filter: `family_id = "${id}"`,
      }),
    ])

    return {
      ...family,
      guardians,
      children,
    }
  },

  async create(
    familyData: Partial<Family>,
    guardiansData: Partial<Guardian>[],
    childrenData: Partial<Child>[],
  ): Promise<Family> {
    const sanitizedFamily = sanitizeFamilyPayload(familyData)
    const family = await pb.collection('families').create<Family>(sanitizedFamily)

    const createdGuardians: Guardian[] = []
    for (const g of guardiansData) {
      if (g.name?.trim()) {
        const payload = sanitizeGuardianPayload({
          ...g,
          family_id: family.id,
        })
        const photoForm = buildPhotoFormData('guardians', g)
        const guard = photoForm
          ? await pb.send('/api/collections/guardians/records', {
              method: 'POST',
              body: mergeFormWithPayload(photoForm, payload),
            })
          : await pb.collection('guardians').create<Guardian>(payload)
        createdGuardians.push(guard)
      }
    }

    const createdChildren: Child[] = []
    for (const c of childrenData) {
      if (c.name?.trim()) {
        const payload = sanitizeChildPayload({
          ...c,
          family_id: family.id,
          birth_date: c.birth_date || new Date().toISOString(),
          active: true,
        })
        const photoForm = buildPhotoFormData('children', c)
        const child = photoForm
          ? await pb.send('/api/collections/children/records', {
              method: 'POST',
              body: mergeFormWithPayload(photoForm, payload),
            })
          : await pb.collection('children').create<Child>(payload)
        createdChildren.push(child)
      }
    }

    return {
      ...family,
      guardians: createdGuardians,
      children: createdChildren,
    }
  },

  async update(id: string, data: Partial<Family>): Promise<Family> {
    const sanitized = sanitizeFamilyPayload(data)
    return pb.collection('families').update<Family>(id, sanitized)
  },

  /**
   * Atualização RÁPIDA de campos da família usada pela ficha de detalhes
   * (checkbox "Cadastro Cesta Básica"): grava imediatamente, no mesmo padrão
   * do sanitizeFamilyPayload, e devolve o registro atualizado.
   */
  async saveFamilyFields(id: string, data: Partial<Family>): Promise<Family> {
    const sanitized = sanitizeFamilyPayload(data)
    return pb.collection('families').update<Family>(id, sanitized)
  },

  async updateComplete(
    familyId: string,
    familyData: Partial<Family>,
    guardiansData: Array<Partial<Guardian> & { id?: string; originalPhotoUrl?: string }>,
    childrenData: Array<Partial<Child> & { id?: string; originalPhotoUrl?: string }>,
  ): Promise<Family> {
    // 1. Atualiza dados da família com payload higienizado
    const sanitizedFamily = sanitizeFamilyPayload(familyData)
    const updatedFamily = await pb.collection('families').update<Family>(familyId, sanitizedFamily)

    // 2. Responsáveis existentes e sincronização
    const existingGuardians = await pb.collection('guardians').getFullList<Guardian>({
      filter: `family_id = "${familyId}"`,
    })
    const existingGuardianIds = new Set(existingGuardians.map((g) => g.id))
    const keptGuardianIds = new Set<string>()

    const updatedGuardians: Guardian[] = []
    for (const g of guardiansData) {
      if (!g.name?.trim()) continue

      const payload = sanitizeGuardianPayload({
        name: g.name,
        relationship: g.relationship,
        birth_date: g.birth_date,
        phone: g.phone,
        is_emergency_contact: g.is_emergency_contact,
        participa_sala_aula: g.participa_sala_aula,
        photo_url: g.photo_url,
      })
      const photoForm = buildPhotoFormData('guardians', g)

      // Foto no modo edição: sem arquivo novo, photo_url só é regravado quando
      // o usuário TROCOU (URL/Base64 nova) ou REMOVEU a foto. A URL de exibição
      // do arquivo já gravado (photoDisplayUrl) nunca volta para o campo texto.
      // Foto removida também limpa o campo arquivo `photo` (photo: '').
      if (!photoForm) {
        if (!g.photo_url && g.originalPhotoUrl) {
          payload.photo = ''
        } else if (g.photo_url === (g.originalPhotoUrl || '')) {
          delete payload.photo_url
        } else if (g.photo_url && !isBase64DataUrl(g.photo_url)) {
          // Nova URL http(s) digitada manualmente: limpa o arquivo antigo —
          // photoDisplayUrl prefere `photo` e manteria a imagem antiga na tela.
          payload.photo = ''
        }
      }

      if (g.id && existingGuardianIds.has(g.id)) {
        keptGuardianIds.add(g.id)
        const updated = photoForm
          ? await pb.send(`/api/collections/guardians/records/${g.id}`, {
              method: 'PATCH',
              body: mergeFormWithPayload(photoForm, payload),
            })
          : await pb.collection('guardians').update<Guardian>(g.id, payload)
        updatedGuardians.push(updated)
      } else {
        payload.family_id = familyId
        const created = photoForm
          ? await pb.send('/api/collections/guardians/records', {
              method: 'POST',
              body: mergeFormWithPayload(photoForm, payload),
            })
          : await pb.collection('guardians').create<Guardian>(payload)
        updatedGuardians.push(created)
      }
    }

    // Exclui responsáveis removidos
    for (const g of existingGuardians) {
      if (!keptGuardianIds.has(g.id)) {
        try {
          await pb.collection('guardians').delete(g.id)
        } catch (e) {
          console.warn('Erro ao deletar guardião removido:', e)
        }
      }
    }

    // 3. Crianças existentes e sincronização
    const existingChildren = await pb.collection('children').getFullList<Child>({
      filter: `family_id = "${familyId}"`,
    })
    const existingChildIds = new Set(existingChildren.map((c) => c.id))
    const keptChildIds = new Set<string>()

    const updatedChildren: Child[] = []
    for (const c of childrenData) {
      if (!c.name?.trim()) continue

      const payload = sanitizeChildPayload({
        name: c.name,
        birth_date: c.birth_date,
        classroom: c.classroom,
        photo_url: c.photo_url,
        clothing_size: c.clothing_size,
        shoe_size: c.shoe_size,
        allergies: c.allergies,
        medical_notes: c.medical_notes,
        image_authorized: c.image_authorized,
        active: c.active,
      })
      const photoForm = buildPhotoFormData('children', c)

      // Foto no modo edição: mesma regra dos responsáveis — a URL de exibição
      // do arquivo já gravado não é regravada; remoção limpa `photo` também.
      if (!photoForm) {
        if (!c.photo_url && c.originalPhotoUrl) {
          payload.photo = ''
        } else if (c.photo_url === (c.originalPhotoUrl || '')) {
          delete payload.photo_url
        } else if (c.photo_url && !isBase64DataUrl(c.photo_url)) {
          // Nova URL http(s) digitada manualmente: limpa o arquivo antigo —
          // photoDisplayUrl prefere `photo` e manteria a imagem antiga na tela.
          payload.photo = ''
        }
      }

      if (c.id && existingChildIds.has(c.id)) {
        keptChildIds.add(c.id)
        const updated = photoForm
          ? await pb.send(`/api/collections/children/records/${c.id}`, {
              method: 'PATCH',
              body: mergeFormWithPayload(photoForm, payload),
            })
          : await pb.collection('children').update<Child>(c.id, payload)
        updatedChildren.push(updated)
      } else {
        payload.family_id = familyId
        payload.dimdim_balance = c.dimdim_balance || 0
        payload.active = true
        const created = photoForm
          ? await pb.send('/api/collections/children/records', {
              method: 'POST',
              body: mergeFormWithPayload(photoForm, payload),
            })
          : await pb.collection('children').create<Child>(payload)
        updatedChildren.push(created)
      }
    }

    // Exclui crianças removidas
    for (const c of existingChildren) {
      if (!keptChildIds.has(c.id)) {
        try {
          await pb.collection('children').delete(c.id)
        } catch (e) {
          console.warn('Erro ao deletar criança removida:', e)
        }
      }
    }

    return {
      ...updatedFamily,
      guardians: updatedGuardians,
      children: updatedChildren,
    }
  },

  async delete(id: string): Promise<boolean> {
    // 1. Busca todas as crianças vinculadas à família para limpar registros dependentes
    try {
      const children = await pb.collection('children').getFullList<Child>({
        filter: `family_id = "${id}"`,
      })

      for (const child of children) {
        // NOTA: book_loans NÃO é excluído (registro permanente do histórico de empréstimos).
        // Apenas desvincula child_id dos empréstimos garantindo snapshot de child_name/classroom.
        try {
          const loans = await pb.collection('book_loans').getFullList<any>({
            filter: `child_id = "${child.id}"`,
          })
          for (const loan of loans) {
            const patch: Record<string, any> = { child_id: null }
            if (!loan.child_name && child.name) patch.child_name = child.name
            if (!loan.classroom && child.classroom) patch.classroom = child.classroom
            await pb.collection('book_loans').update(loan.id, patch)
          }
        } catch (loanErr) {
          console.warn('Erro ao desvincular empréstimos da criança excluída:', loanErr)
        }

        // Remove registros de frequência da criança
        try {
          const attendances = await pb.collection('attendances').getFullList({
            filter: `child_id = "${child.id}"`,
          })
          for (const att of attendances) {
            await pb.collection('attendances').delete(att.id)
          }
        } catch (attErr) {
          console.warn('Erro ao remover presenças da criança:', attErr)
        }

        // Remove transações de DimDim da criança
        try {
          const txs = await pb.collection('dimdim_transactions').getFullList({
            filter: `child_id = "${child.id}"`,
          })
          for (const tx of txs) {
            await pb.collection('dimdim_transactions').delete(tx.id)
          }
        } catch (dimErr) {
          console.warn('Erro ao remover transações dimdim da criança:', dimErr)
        }

        // Remove a criança
        try {
          await pb.collection('children').delete(child.id)
        } catch (childErr) {
          console.warn('Erro ao remover registro da criança:', childErr)
        }
      }
    } catch (fetchChildrenErr) {
      console.warn('Erro ao listar crianças para exclusão em cascata:', fetchChildrenErr)
    }

    // 2. Remove todos os guardiões vinculados à família
    try {
      const guardians = await pb.collection('guardians').getFullList<Guardian>({
        filter: `family_id = "${id}"`,
      })
      for (const guardian of guardians) {
        try {
          await pb.collection('guardians').delete(guardian.id)
        } catch (guardErr) {
          console.warn('Erro ao remover guardião:', guardErr)
        }
      }
    } catch (fetchGuardiansErr) {
      console.warn('Erro ao listar guardiões para exclusão:', fetchGuardiansErr)
    }

    // 3. Exclui a família
    await pb.collection('families').delete(id)
    return true
  },
}

export const guardianService = {
  async create(data: Partial<Guardian>): Promise<Guardian> {
    const sanitized = sanitizeGuardianPayload(data)
    const photoForm = buildPhotoFormData('guardians', data)
    return photoForm
      ? pb.send('/api/collections/guardians/records', {
          method: 'POST',
          body: mergeFormWithPayload(photoForm, sanitized),
        })
      : pb.collection('guardians').create<Guardian>(sanitized)
  },

  async update(id: string, data: Partial<Guardian>): Promise<Guardian> {
    const sanitized = sanitizeGuardianPayload(data)
    const photoForm = buildPhotoFormData('guardians', data)
    return photoForm
      ? pb.send(`/api/collections/guardians/records/${id}`, {
          method: 'PATCH',
          body: mergeFormWithPayload(photoForm, sanitized),
        })
      : pb.collection('guardians').update<Guardian>(id, sanitized)
  },

  async delete(id: string): Promise<boolean> {
    await pb.collection('guardians').delete(id)
    return true
  },
}

export const childService = {
  async create(data: Partial<Child>): Promise<Child> {
    const sanitized = sanitizeChildPayload(data)
    if (!sanitized.birth_date) {
      sanitized.birth_date = new Date().toISOString()
    }
    return pb.collection('children').create<Child>(sanitized)
  },
  async getAll(classroom?: ClassroomId, scope?: ClassroomScope): Promise<Child[]> {
    const scopeValue = scope ?? getClassroomScope(pb.authStore.record as any)
    // Professor com sala: mesmo que chamem com outra sala, trava na dele.
    const effective = scopeValue && scopeValue !== 'all' ? scopeValue : classroom
    let filter = effective ? `classroom = "${effective}"` : ''
    if (scopeValue === null) filter = 'id = ""'
    // Sem expand: os consumidores (chamada, DimDim, Biblioteca) usam apenas os
    // campos escalares — o expand de família pesava em telas que carregam a
    // lista de crianças na abertura.
    return pb.collection('children').getFullList<Child>({
      filter,
      sort: 'name',
      requestKey: null,
    })
  },

  async getById(id: string): Promise<Child> {
    return pb.collection('children').getOne<Child>(id, {
      expand: 'family_id',
    })
  },

  async update(id: string, data: Partial<Child>): Promise<Child> {
    const sanitized = sanitizeChildPayload(data)
    const photoForm = buildPhotoFormData('children', data)
    return photoForm
      ? pb.send(`/api/collections/children/records/${id}`, {
          method: 'PATCH',
          body: mergeFormWithPayload(photoForm, sanitized),
        })
      : pb.collection('children').update<Child>(id, sanitized)
  },

  async delete(id: string): Promise<boolean> {
    // Preserva histórico permanente de empréstimos: preenche snapshots e desvincula child_id
    try {
      const child = await pb.collection('children').getOne<Child>(id)
      const loans = await pb.collection('book_loans').getFullList<any>({
        filter: `child_id = "${id}"`,
      })
      for (const loan of loans) {
        const patch: Record<string, any> = { child_id: null }
        if (!loan.child_name && child.name) patch.child_name = child.name
        if (!loan.classroom && child.classroom) patch.classroom = child.classroom
        await pb.collection('book_loans').update(loan.id, patch)
      }
    } catch (err) {
      console.warn('Aviso ao desvincular empréstimos antes de excluir criança:', err)
    }

    await pb.collection('children').delete(id)
    return true
  },
}
