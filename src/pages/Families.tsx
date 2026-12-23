import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  familyService,
  guardianService,
  childService,
  FAMILIES_PAGE_SIZE,
} from '@/services/families'
import { photoDisplayUrl } from '@/services/photos'
import { auditLogService } from '@/services/auditLogs'
import { Family, Guardian, Child, ClassroomId } from '@/types'
import { Pencil } from 'lucide-react'
import {
  calculateAgeOnCutoffDate,
  formatClassroomAgeRange,
  formatDate,
  getChildClassroomBadge,
  getClassroomBadge,
} from '@/lib/academic'
import { useAcademic } from '@/contexts/AcademicContext'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Users,
  UserPlus,
  Search,
  Download,
  Loader2,
  Phone,
  MapPin,
  Heart,
  AlertCircle,
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronRight,
  ChevronLeft,
  Trash2,
  Plus,
} from 'lucide-react'
import { useToast } from '@/hooks/use-toast'
import { ImageCaptureInput } from '@/components/ImageCaptureInput'
import { DatePickerBR } from '@/components/DatePickerBR'
import { VoiceTextInput } from '@/components/VoiceTextInput'
import { VoicePhoneInput } from '@/components/VoicePhoneInput'
import { formatPhoneBR, onlyDigits } from '@/lib/phoneBR'
import { FamiliesCsvTools } from '@/components/FamiliesCsvTools'
import { exportFamiliesCsv } from '@/services/familiesCsv'

// Sugestões do campo "Grau de Parentesco" (digitação livre continua valendo)
const RELATIONSHIP_SUGGESTIONS = [
  'Mãe',
  'Pai',
  'Avó',
  'Avô',
  'Tio',
  'Tia',
  'Padrasto',
  'Madrasta',
  'Irmão',
  'Irmã',
  'Primo',
  'Prima',
  'Tutor',
  'Tutora',
  'Outro',
]
import { ImageLightbox } from '@/components/ImageLightbox'

// Estilo comum do checkbox "Cadastro Cesta Básica" (ficha de detalhes, modal
// "Editar Informações" e wizard "Cadastro da Família"): box VERDE quando
// marcado e CINZA CLARO quando desmarcado — idêntico em todas as ocorrências.
const CESTA_BASICA_CHECKBOX_CLASS =
  'data-[state=checked]:bg-emerald-600 data-[state=checked]:border-emerald-600 data-[state=checked]:text-white data-[state=unchecked]:bg-slate-200 data-[state=unchecked]:border-slate-300'

// Estilo do checkbox "Participa da Sala de Aula da Família (Sala D)" na ficha
// do responsável do wizard: box VERDE CLARO quando marcado e CINZA (padrão)
// quando desmarcado.
const SALA_AULA_CHECKBOX_CLASS =
  'data-[state=checked]:bg-emerald-400 data-[state=checked]:border-emerald-400 data-[state=checked]:text-white data-[state=unchecked]:bg-slate-200 data-[state=unchecked]:border-slate-300'
import {
  getErrorMessage,
  getFriendlyDeleteErrorMessage,
  isAuthExpiredError,
} from '@/lib/pocketbase/errors'
import pb from '@/lib/pocketbase/client'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'

// Responsável vazio do wizard — campos padrão (novos cards começam "Mãe"/contato
// de emergência, "Pai" vem do botão "Adicionar Responsável")
function emptyWizardGuardian(relationship = 'Mãe') {
  return {
    name: '',
    relationship,
    birth_date: '',
    phone: '',
    is_emergency_contact: relationship !== 'Pai',
    participa_sala_aula: false,
    photo_url: '',
    originalPhotoUrl: '',
    photo: undefined as File | undefined,
  }
}

function emptyWizardChild() {
  return {
    name: '',
    birth_date: '',
    classroom: 'A' as ClassroomId,
    clothing_size: '',
    shoe_size: '',
    allergies: '',
    medical_notes: '',
    image_authorized: true,
    photo_url: '',
    originalPhotoUrl: '',
    photo: undefined as File | undefined,
  }
}

// Identidade local estável dos responsáveis no wizard (chave de card e da guarda
// de microfone-ativo da propagação): nunca enviada ao banco
let guardianUidSeq = 0
function nextGuardianUid() {
  guardianUidSeq += 1
  return `g${guardianUidSeq}`
}

export default function FamiliesPage() {
  const navigate = useNavigate()
  const { logout, hasRole } = useAuth()
  const { toast } = useToast()
  const {
    classrooms,
    schoolYear,
    loading: academicLoading,
    classifyChild,
    calculateAge,
    ageRefDate,
    calculateCurrentAge,
  } = useAcademic()
  // Lista PAGINADA (server-side): só as famílias da página atual + contagem
  // total (o rótulo "X famílias" vem de totalItems, sem ler tudo).
  const [families, setFamilies] = useState<Family[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  // Texto efetivamente enviado ao servidor (busca com debounce de 300ms)
  const [searchQuery, setSearchQuery] = useState('')
  const [page, setPage] = useState(1)
  const [totalItems, setTotalItems] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [classroomFilter, setClassroomFilter] = useState<string>('all')
  const [selectedFamily, setSelectedFamily] = useState<Family | null>(null)
  const [lightboxImage, setLightboxImage] = useState<{
    src: string
    title?: string
    description?: string
  } | null>(null)

  // Estado do Wizard de Cadastro em 4 etapas
  const [wizardOpen, setWizardOpen] = useState(false)
  const [editingFamily, setEditingFamily] = useState<Family | null>(null)
  const [currentStep, setCurrentStep] = useState(1)
  const [saving, setSaving] = useState(false)

  // Valor do checkbox "Cadastro Cesta Básica" da ficha: reflete o registro
  // aberto (recarregado após salvar) e grava no banco via saveFamilyFields.
  const [cestaBasica, setCestaBasica] = useState(false)
  const [cestaBasicaSaving, setCestaBasicaSaving] = useState(false)
  // Id do responsável cujo checkbox "Sala D" está gravando (desabilita só ele)
  const [salaDTogglingId, setSalaDTogglingId] = useState<string | null>(null)
  const classroomFilterActive = classroomFilter !== 'all'

  // Estado da Exclusão de Família
  const [deleteModalOpen, setDeleteModalOpen] = useState(false)
  const [familyToDelete, setFamilyToDelete] = useState<Family | null>(null)
  const [deleting, setDeleting] = useState(false)

  const canDeleteFamily = hasRole(['admin', 'dirigente'])
  // CSV (exportar/importar/modelo) fica visível apenas para Admin
  const canManageCsv = hasRole(['admin'])
  // Exportação de CSV (com fotos como URL): disponível para todos os papéis com
  // acesso de leitura à página (Admin, Dirigente, Professor e Auxiliar); os
  // controles que GRAVAM (Importar/Modelo) continuam restritos ao Admin.
  const [exportingCsv, setExportingCsv] = useState(false)

  const handleExportCsv = async () => {
    setExportingCsv(true)
    try {
      // Mesma fonte do Exportar do Admin: busca TODAS as famílias no servidor
      // com a busca ativa da tela (a exportação sai com o recorte da tela).
      const all = await familyService.getForListAll(undefined, searchQuery)
      if (all.length === 0) {
        toast({
          title: 'Nada para exportar',
          description: searchQuery.trim()
            ? `Nenhuma família casa com a busca "${searchQuery.trim()}". Limpe a busca para exportar todo o cadastro.`
            : 'Nenhuma família cadastrada ainda no Sistema Infanto-CEP.',
        })
        return
      }
      exportFamiliesCsv(all)
      toast({
        title: 'CSV exportado',
        description: `Arquivo com ${all.length} família(s) gerado${
          searchQuery.trim() ? ' (com o filtro da busca aplicado)' : ''
        }. Abra no Excel — os acentos são preservados e as URLs de foto ficam clicáveis.`,
      })
    } catch (err) {
      toast({
        title: 'Erro ao exportar CSV',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setExportingCsv(false)
    }
  }

  // Dados do Wizard (a família não tem mais campo de e-mail: o campo foi
  // retirado da interface na v0.0.172 e a coluna foi removida do banco na
  // migração 0029)
  const [wizardFamily, setWizardFamily] = useState<{
    reference_name: string
    primary_phone: string
    address: string
    bairro: string
    notes: string
    // Checkbox "Cadastro Cesta Básica" (wizard de inclusão e "Editar Informações")
    cesta_basica: boolean
  }>({
    reference_name: '',
    primary_phone: '',
    address: '',
    bairro: '',
    notes: '',
    cesta_basica: false,
  })

  // Controle da sugestão automática do Nome de Referência da Família: enquanto
  // o usuário NÃO edita o campo à mão, ele acompanha o nome do Responsável #1
  // ("Família " + nome). Depois de uma edição manual, o valor digitado (ou
  // ditado) é respeitado e deixa de ser sobrescrito pela sugestão.
  const [refNameTouched, setRefNameTouched] = useState(false)

  const [wizardGuardians, setWizardGuardians] = useState<
    Array<{
      id?: string
      name: string
      relationship: string
      birth_date?: string
      phone: string
      is_emergency_contact: boolean
      // Checkbox "Participa da Sala de Aula da Família (Sala D)" — persistido
      // por responsável no campo guardians.participa_sala_aula
      participa_sala_aula: boolean
      photo_url: string
      // URL de exibição da foto ORIGINAL (arquivo gravado ou legada photo_url):
      // base de comparação para detectar troca/remoção da foto no updateComplete
      originalPhotoUrl: string
      // Foto nova como ARQUIVO (campo `photo`, padrão natal_entregas): undefined
      // quando o responsável não recebeu foto nova nesta sessão do wizard
      photo?: File
      // Controle interno da propagação do Telefone Principal: true quando o
      // usuário editou o telefone deste responsável manualmente (ou por voz)
      // para um valor diferente do da família — passa a ser respeitado.
      phoneManuallyEdited?: boolean
      // Identidade local do responsável no wizard (estável entre edições):
      // chave dos cards e da guarda de microfone-ativo da propagação. Nunca é
      // enviado ao banco (o sanitizeGuardianPayload só escolhe campos válidos).
      uid: string
    }>
  >(() => [{ ...emptyWizardGuardian(), uid: nextGuardianUid() }])

  // Bump quando o ARRAY de responsáveis muda de composição (adicionar/remove):
  // reavalia a propagação do telefone também nesses momentos, sem depender da
  // identidade do array no efeito (que dispararia em toda edição de campo).
  const [wizardGuardiansVersion, setWizardGuardiansVersion] = useState(0)
  const bumpGuardiansVersion = () => setWizardGuardiansVersion((v) => v + 1)

  // Campos de telefone de responsáveis com o microfone ATIVO neste momento:
  // a propagação pula esses campos (ditado em curso ancora o texto-base de
  // forma lazy; setValue externo conflitaria com o rascunho pendente).
  const guardiansListeningRef = useRef<Set<string>>(new Set())
  const handleGuardianListeningChange = (uid: string, listening: boolean) => {
    if (listening) guardiansListeningRef.current.add(uid)
    else guardiansListeningRef.current.delete(uid)
  }

  const [wizardChildren, setWizardChildren] = useState<
    Array<{
      id?: string
      name: string
      birth_date: string
      classroom: ClassroomId
      clothing_size?: string
      shoe_size?: string
      allergies: string
      medical_notes: string
      image_authorized: boolean
      photo_url: string
      // URL de exibição da foto ORIGINAL (arquivo gravado ou legada photo_url):
      // base de comparação para detectar troca/remoção da foto no updateComplete
      originalPhotoUrl: string
      // Foto nova como ARQUIVO (campo `photo`, padrão natal_entregas): undefined
      // quando a criança não recebeu foto nova nesta sessão do wizard
      photo?: File
    }>
  >([emptyWizardChild()])

  // Sugestão viva do Nome de Referência da Família: enquanto o usuário NÃO
  // editou o campo à mão (refNameTouched), ele acompanha em tempo real o nome
  // do Responsável #1, precedido da palavra "Família" (ex.: "Família João da
  // Silva" — sem vírgula). Edição manual (digitação ou ditado no campo) congela
  // a sugestão: o valor editado é respeitado e não é mais sobrescrito.
  useEffect(() => {
    if (refNameTouched) return
    const g0Name = (wizardGuardians[0]?.name || '').trim()
    const suggested = g0Name ? `Família ${g0Name}` : ''
    setWizardFamily((prev) =>
      prev.reference_name === suggested ? prev : { ...prev, reference_name: suggested },
    )
  }, [wizardGuardians, refNameTouched])

  // PROPAGAÇÃO VIVA do "Telefone Principal / WhatsApp" (aba 1.Família) para os
  // telefones dos responsáveis (aba 2): enquanto o usuário digita/dita o
  // telefone principal, todo responsável que ainda NÃO editou manualmente o
  // próprio telefone reflete automaticamente o número — inclusive responsáveis
  // já adicionados antes de o telefone ser informado. Regras:
  // - Telefone Principal vazio NUNCA limpa o telefone do responsável;
  // - Telefone editado manualmente pelo usuário (phoneManuallyEdited) não é
  //   sobrescrito — volta a acompanhar só se voltar a ficar igual ao da família;
  // - Não propaga enquanto o microfone do próprio campo do responsável está
  //   ATIVO (o VoicePhoneInput ancora o texto-base de forma lazy; um setValue
  //   externo em cima do ditado em curso conflitaria com o rascunho pendente).
  const famPhone = wizardFamily.primary_phone || ''
  const famPhoneDigits = onlyDigits(famPhone)
  useEffect(() => {
    if (!famPhoneDigits) return // telefone principal vazio: não apaga
    setWizardGuardians((prev) => {
      let changed = false
      const next = prev.map((g) => {
        if (g.phoneManuallyEdited) return g // editado manualmente: respeitado
        // Ditado em curso neste campo: não pisar no pipeline de voz.
        if (guardiansListeningRef.current.has(g.uid)) return g
        // Comparação por dígitos: máscara parcial ("(11) 9" vs "119") não conta
        // como diferença — o valor propagado é sempre o da família, formatado.
        if (onlyDigits(g.phone || '') === famPhoneDigits) return g
        changed = true
        return { ...g, phone: famPhone }
      })
      return changed ? next : prev
    })
  }, [famPhone, famPhoneDigits, wizardGuardiansVersion])

  const checkAuthAndHandleExpired = (err: unknown): boolean => {
    if (!pb.authStore.isValid || isAuthExpiredError(err)) {
      toast({
        title: 'Sessão Expirada',
        description:
          'Sua sessão no Sistema Infanto-CEP expirou. Você está sendo redirecionado para a tela de login.',
        variant: 'destructive',
      })
      logout()
      navigate('/login')
      return true
    }
    return false
  }

  // Carrega UMA página (server-side). A busca vem com debounce (searchQuery) e
  // é aplicada NO SERVIDOR antes de paginar — família fora da página atual é
  // encontrada. Responsáveis/crianças vêm apenas das famílias da página.
  const loadFamilies = async (targetPage = page, targetSearch = searchQuery): Promise<void> => {
    try {
      setLoading(true)
      const {
        families: pageFamilies,
        totalItems,
        totalPages,
      } = await familyService.getPage(targetPage, targetSearch)
      setFamilies(pageFamilies)
      setTotalItems(totalItems)
      setTotalPages(Math.max(totalPages, 1))
    } catch (err) {
      console.error('Erro ao carregar famílias:', err)
      if (checkAuthAndHandleExpired(err)) return
      toast({
        title: 'Erro ao carregar famílias',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }

  // Busca com DEBOUNCE: o filtro vai ao servidor 300ms após a última digitação.
  // Toda mudança de busca volta para a primeira página.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearchQuery(search.trim())
      setPage(1)
    }, 300)
    return () => clearTimeout(t)
  }, [search])

  // Recarrega a página atual sempre que a página ou a busca efetiva mudam.
  useEffect(() => {
    loadFamilies(page, searchQuery)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, searchQuery])

  // Nova família cujo nome ordena FORA dos limites da página atual: pula para a
  // página 1 (alfabeticamente antes de tudo) — o efeito acima recarrega.
  const scheduleFirstPageReload = () => setPage(1)

  // Atualiza SÓ esta família na lista da página em memória (sem recarregar tudo;
  // preserva o ganho da v0.0.267). Família fora do escopo do operador sai da
  // página, como após um recarregamento. Nova família entra na página ATUAL
  // quando ela cabe e o nome de referência está dentro dos limites dela; quando
  // não, volta para a PRIMEIRA página (que é recarregada pelo efeito de página/
  // busca, já buscando a ordenação alfabética do servidor).
  const refreshFamilyInList = async (familyId: string, isNew = false) => {
    try {
      const fresh = await familyService.getForList(familyId)
      if (!fresh) {
        // Fora do escopo (ou apagada): sai da página sem recarregar tudo
        setFamilies((prev) => prev.filter((f) => f.id !== familyId))
        setTotalItems((n) => Math.max(0, n - 1))
        return
      }
      if (isNew) {
        setTotalItems((n) => n + 1)
      }
      setFamilies((prev) => {
        const exists = prev.some((f) => f.id === familyId)
        if (exists) {
          // Edição: troca o item e reordena a página (reference_name)
          const next = prev.map((f) => (f.id === familyId ? fresh : f))
          return [...next].sort((a, b) =>
            a.reference_name < b.reference_name ? -1 : a.reference_name > b.reference_name ? 1 : 0,
          )
        }
        // Nova família: só entra na página se ela couber e o nome ordenar
        // dentro dos limites dela (senão a página recarrega em outra posição).
        if (!isNew) return prev
        const fitsPage = prev.length < FAMILIES_PAGE_SIZE || page < totalPages
        const first = prev[0]?.reference_name ?? ''
        const last = prev[prev.length - 1]?.reference_name ?? ''
        const inBounds =
          prev.length === 0 || (fresh.reference_name >= first && fresh.reference_name <= last)
        if (fitsPage && inBounds) {
          const next = [...prev, fresh]
          return [...next].sort((a, b) =>
            a.reference_name < b.reference_name ? -1 : a.reference_name > b.reference_name ? 1 : 0,
          )
        }
        // Fora da página atual: recarrega a PRIMEIRA página, onde a família
        // aparece pela ordenação alfabética (recarregada pelo efeito abaixo).
        scheduleFirstPageReload()
        return prev
      })
    } catch (err) {
      console.error('Erro ao atualizar família na lista:', err)
      // Falha ao reler só este registro: recarrega a página como fallback
      await loadFamilies(page, searchQuery)
    }
  }

  const handleOpenWizard = () => {
    setEditingFamily(null)
    setCurrentStep(1)
    setRefNameTouched(false)
    setWizardFamily({
      reference_name: '',
      primary_phone: '',
      address: '',
      bairro: '',
      notes: '',
      cesta_basica: false,
    })
    setWizardGuardians([{ ...emptyWizardGuardian(), uid: nextGuardianUid() }])
    bumpGuardiansVersion()
    setWizardChildren([emptyWizardChild()])
    setWizardOpen(true)
  }

  const handleBirthDateChange = (index: number, dateStr: string) => {
    // A data chega em ISO (YYYY-MM-DD) — o DatePickerBR exibe dd/mm/aaaa.
    const updated = [...wizardChildren]
    const autoClass = dateStr ? classifyChild(dateStr) : undefined
    updated[index] = {
      ...updated[index],
      birth_date: dateStr,
      classroom: autoClass || updated[index].classroom || 'A',
    }
    setWizardChildren(updated)
  }

  // Novo responsável vem com o telefone pré-preenchido com o "Telefone
  // Principal / WhatsApp" da aba 1.Família (formatado com a máscara, como já
  // está no campo de origem) — o usuário ainda pode editar ou apagar antes de
  // salvar. O ditado por voz do VoicePhoneInput continua funcionando sobre
  // esse valor pré-preenchido.
  const handleAddGuardian = () => {
    setWizardGuardians((prev) => [
      ...prev,
      {
        ...emptyWizardGuardian('Pai'),
        phone: wizardFamily.primary_phone || '',
        uid: nextGuardianUid(),
      },
    ])
    bumpGuardiansVersion()
  }

  // Edição do telefone de UM responsável: quando o usuário digita/dita um valor
  // DIFERENTE do Telefone Principal da família, o telefone dele passa a ser
  // considerado "editado manualmente" e deixa de acompanhar a propagação
  // automática (limpar o campo também conta — não volta a ser preenchido).
  const handleGuardianPhoneChange = (index: number, value: string) => {
    setWizardGuardians((prev) =>
      prev.map((g, i) => {
        if (i !== index) return g
        const familyPhoneDigits = onlyDigits(wizardFamily.primary_phone || '')
        const newValueDigits = onlyDigits(value || '')
        // Comparação por dígitos (máscara irrelevante): igualou ao Telefone
        // Principal -> volta a acompanhar a propagação; diferente (ou vazio) ->
        // passa a ser respeitado e não é mais sobrescrito.
        if (newValueDigits && newValueDigits === familyPhoneDigits) {
          return { ...g, phone: value, phoneManuallyEdited: false }
        }
        return { ...g, phone: value, phoneManuallyEdited: true }
      }),
    )
  }

  const handleRemoveGuardian = (index: number) => {
    if (wizardGuardians.length > 1) {
      setWizardGuardians(wizardGuardians.filter((_, i) => i !== index))
      bumpGuardiansVersion()
    }
  }

  const handleAddChild = () => {
    setWizardChildren([...wizardChildren, emptyWizardChild()])
  }

  const handleRemoveChild = (index: number) => {
    if (wizardChildren.length > 1) {
      setWizardChildren(wizardChildren.filter((_, i) => i !== index))
    }
  }

  const handleSaveWizard = async () => {
    if (!wizardFamily.reference_name.trim()) {
      toast({
        title: 'Atenção',
        description: 'O nome da família é obrigatório.',
        variant: 'destructive',
      })
      return
    }

    if (!pb.authStore.isValid) {
      checkAuthAndHandleExpired(new Error('Sessão expirada'))
      return
    }

    try {
      setSaving(true)
      let savedId: string
      if (editingFamily) {
        await familyService.updateComplete(
          editingFamily.id,
          wizardFamily,
          wizardGuardians.map(({ uid, phoneManuallyEdited, ...g }) => g),
          wizardChildren,
        )
        savedId = editingFamily.id
        toast({
          title: 'Ficha atualizada com sucesso!',
          description:
            'As informações da família, responsáveis e crianças foram salvas no Sistema Infanto-CEP.',
        })
      } else {
        const created = await familyService.create(
          wizardFamily,
          wizardGuardians.map(({ uid, phoneManuallyEdited, ...g }) => g),
          wizardChildren,
        )
        savedId = created.id
        toast({
          title: 'Família cadastrada com sucesso!',
          description:
            'Os responsáveis e crianças foram vinculados e classificados no Sistema Infanto-CEP.',
        })
      }
      setWizardOpen(false)
      setSelectedFamily(null)
      await refreshFamilyInList(savedId, !editingFamily)
    } catch (err: any) {
      if (checkAuthAndHandleExpired(err)) return
      toast({
        title: editingFamily ? 'Erro ao salvar alterações' : 'Erro ao cadastrar',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setSaving(false)
    }
  }

  // Abre o wizard em MODO EDIÇÃO preenchido com os dados da ficha da família
  const handleRequestDelete = (fam: Family) => {
    setFamilyToDelete(fam)
    setDeleteModalOpen(true)
  }

  const handleConfirmDelete = async () => {
    if (!familyToDelete) return

    if (!pb.authStore.isValid) {
      checkAuthAndHandleExpired(new Error('Sessão expirada'))
      return
    }

    try {
      setDeleting(true)
      const refName = familyToDelete.reference_name
      const gCount = familyToDelete.guardians?.length || 0
      const cCount = familyToDelete.children?.length || 0

      await familyService.delete(familyToDelete.id)

      // Grava log explícito de auditoria para exclusão de família em cascata
      auditLogService.recordLog({
        recordType: 'Família (Cascata)',
        recordIdentifier: refName,
        details: `Exclusão em cascata concluída: ${gCount} responsável(is) e ${cCount} criança(s) associada(s) removidos.`,
      })

      toast({
        title: 'Sistema Infanto-CEP',
        description: `A ficha da família "${refName}" e seus registros foram removidos com sucesso do Sistema Infanto-CEP.`,
      })

      setDeleteModalOpen(false)
      setFamilyToDelete(null)
      setSelectedFamily(null)
      const deletedId = familyToDelete.id
      setFamilies((prev) => prev.filter((f) => f.id !== deletedId))
      setTotalItems((n) => Math.max(0, n - 1))
    } catch (err: any) {
      if (checkAuthAndHandleExpired(err)) return
      toast({
        title: 'Erro ao excluir família',
        description: getFriendlyDeleteErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setDeleting(false)
    }
  }

  const handleOpenEditWizard = (fam: Family) => {
    setEditingFamily(fam)
    setCurrentStep(1)
    setWizardFamily({
      reference_name: fam.reference_name || '',
      primary_phone: formatPhoneBR(fam.primary_phone || ''),
      address: fam.address || '',
      bairro: fam.bairro || '',
      notes: fam.notes || '',
      cesta_basica: fam.cesta_basica === true,
    })
    // Propagação do Telefone Principal no modo edição: um responsável existente
    // só é tratado como "editado manualmente" (não acompanha a propagação) se
    // tiver um telefone PRÓPRIO diferente do Telefone Principal da família.
    // Sem telefone ou com o mesmo número, ele volta a acompanhar a propagação
    // viva — sem sobrescrever números diferentes gravados no banco.
    // Sugestão do Nome de Referência no modo edição: se o valor gravado já é
    // "Família + nome do Responsável #1", o campo é considerado intacto e
    // continua acompanhando o nome; se for outro valor, é editado à mão e
    // respeitado (não é sobrescrito pela sugestão).
    const g0Name = fam.guardians?.[0]?.name || ''
    const suggestedRef = g0Name ? `Família ${g0Name}` : ''
    setRefNameTouched(!!suggestedRef && (fam.reference_name || '').trim() !== suggestedRef)
    const famPhoneDigits = onlyDigits(fam.primary_phone || '')
    setWizardGuardians(
      (fam.guardians || []).length > 0
        ? fam.guardians!.map((g) => ({
            id: g.id,
            name: g.name || '',
            relationship: g.relationship || '',
            birth_date: (g.birth_date || '').slice(0, 10),
            phone: formatPhoneBR(g.phone || ''),
            is_emergency_contact: !!g.is_emergency_contact,
            // Checkbox "Participa da Sala de Aula" volta carregado do registro
            participa_sala_aula: g.participa_sala_aula === true,
            // Foto existente (arquivo migrado v0.0.153 ou Base64/URL legada)
            // aparece na ficha de edição via photoDisplayUrl
            photo_url: photoDisplayUrl(g) || '',
            originalPhotoUrl: photoDisplayUrl(g) || '',
            phoneManuallyEdited:
              !!onlyDigits(g.phone || '') && onlyDigits(g.phone || '') !== famPhoneDigits,
            uid: nextGuardianUid(),
          }))
        : [{ ...emptyWizardGuardian(), uid: nextGuardianUid() }],
    )
    bumpGuardiansVersion()
    setWizardChildren(
      (fam.children || []).length > 0
        ? fam.children!.map((c) => {
            const rawBirth = (c.birth_date || '').slice(0, 10)
            const autoClass = rawBirth ? classifyChild(rawBirth) : undefined
            return {
              id: c.id,
              name: c.name || '',
              birth_date: rawBirth,
              classroom: (autoClass || c.classroom || 'A') as ClassroomId,
              clothing_size: c.clothing_size || '',
              shoe_size: c.shoe_size || '',
              allergies: c.allergies || '',
              medical_notes: c.medical_notes || '',
              image_authorized: c.image_authorized !== false,
              // Foto existente (arquivo migrado v0.0.153 ou Base64/URL legada)
              // aparece na ficha de edição via photoDisplayUrl
              photo_url: photoDisplayUrl(c) || '',
              originalPhotoUrl: photoDisplayUrl(c) || '',
              // Foto existente (arquivo ou Base64) continua no registro;
              // photo (File) só é definido quando o usuário trocar a foto.
              photo: undefined as File | undefined,
            }
          })
        : [emptyWizardChild()],
    )
    setWizardOpen(true)
  }

  // Filtro de SALA: fica no cliente (a busca por texto é no servidor, aplicada
  // antes de paginar). A página pode encolher além do total do servidor quando
  // o recorte de sala esconde crianças — o rótulo continua com o total geral.
  const filteredFamilies = useMemo(
    () =>
      classroomFilter === 'all'
        ? families
        : families.filter((f) => (f.children || []).some((c) => c.classroom === classroomFilter)),
    [families, classroomFilter],
  )

  // Alunos em DESTAQUE quando o filtro de sala está aplicado: apenas as
  // crianças da sala indicada aparecem na ficha (card e modal), para o usuário
  // ver rapidamente quais crianças daquela sala estão em cada família.
  const childrenInFilteredClassroom = (fam: Family) =>
    (fam.children || []).filter((c) => c.classroom === classroomFilter)

  // Checkbox "Cadastro Cesta Básica" da ficha: o valor exibido segue a família
  // aberta; ao alternar, grava imediatamente no banco (saveFamilyFields) e
  // recarrega a lista ao final para a ficha refletir o valor gravado.
  const handleToggleCestaBasica = async (checked: boolean) => {
    if (!selectedFamily) return
    if (!pb.authStore.isValid) {
      checkAuthAndHandleExpired(new Error('Sessão expirada'))
      return
    }
    setCestaBasica(checked)
    setCestaBasicaSaving(true)
    try {
      const updated = await familyService.saveFamilyFields(selectedFamily.id, {
        cesta_basica: checked,
      })
      setFamilies((prev) =>
        prev.map((f) => (f.id === updated.id ? { ...f, cesta_basica: checked } : f)),
      )
      setSelectedFamily((prev) =>
        prev && prev.id === updated.id ? { ...prev, cesta_basica: checked } : prev,
      )
      toast({
        title: checked ? 'Cadastro Cesta Básica marcado' : 'Cadastro Cesta Básica desmarcado',
        description: `A família "${updated.reference_name}" foi atualizada no Sistema Infanto-CEP.`,
      })
    } catch (err) {
      setCestaBasica(!checked) // reverte o clique em caso de falha
      if (checkAuthAndHandleExpired(err)) return
      toast({
        title: 'Erro ao salvar Cesta Básica',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setCestaBasicaSaving(false)
    }
  }

  // Checkbox "Sala D" do card do responsável na ficha: grava imediatamente via
  // guardianService.update (participa_sala_aula) e reflete na ficha e na lista.
  const handleToggleSalaD = async (guardian: Guardian, checked: boolean) => {
    if (!selectedFamily) return
    if (!pb.authStore.isValid) {
      checkAuthAndHandleExpired(new Error('Sessão expirada'))
      return
    }
    setSalaDTogglingId(guardian.id)
    try {
      await guardianService.update(guardian.id, { participa_sala_aula: checked })
      const updatedGuardians = (selectedFamily.guardians || []).map((g) =>
        g.id === guardian.id ? { ...g, participa_sala_aula: checked } : g,
      )
      const updatedFamily: Family = { ...selectedFamily, guardians: updatedGuardians }
      setSelectedFamily(updatedFamily)
      setFamilies((prev) => prev.map((f) => (f.id === updatedFamily.id ? updatedFamily : f)))
      toast({
        title: checked ? 'Participação na Sala D marcada' : 'Participação na Sala D desmarcada',
        description: `${guardian.name} ${
          checked ? 'agora compõe' : 'não compõe mais'
        } a lista de alunos da Sala D no Sistema Infanto-CEP.`,
      })
    } catch (err) {
      if (checkAuthAndHandleExpired(err)) return
      toast({
        title: 'Erro ao salvar participação na Sala D',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setSalaDTogglingId(null)
    }
  }

  // A ficha (modal) segue a família selecionada: sincroniza o checkbox com o
  // valor gravado no banco ao abrir, ao reabrir e após recarregar a lista.
  useEffect(() => {
    if (selectedFamily) {
      setCestaBasica(selectedFamily.cesta_basica === true)
    }
  }, [selectedFamily?.id, selectedFamily?.cesta_basica])

  return (
    <div className="space-y-6">
      {/* Cabeçalho da página */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Famílias e Alunos
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Cadastro de famílias, responsáveis, crianças e classificação automática nas salas A a D.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          {/* Exportar CSV: visível para todos os papéis com acesso de leitura à
              página (a busca ativa da tela define o recorte exportado). Os
              controles que GRAVAM (Importar/Modelo) continuam só para Admin. */}
          <Button
            variant="outline"
            size="sm"
            onClick={handleExportCsv}
            disabled={exportingCsv}
            title="Baixa um arquivo .csv com as famílias da busca atual, responsáveis e crianças (uma linha por criança), incluindo URLs clicáveis das fotos"
          >
            {exportingCsv ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <Download className="h-4 w-4 mr-2" />
            )}
            {exportingCsv ? 'Exportando...' : 'Exportar CSV'}
          </Button>
          {canManageCsv && (
            <FamiliesCsvTools
              families={families}
              searchText={search}
              onImported={loadFamilies}
              onExportAll={() => familyService.getForListAll(undefined, searchQuery)}
            />
          )}
          <Button
            onClick={handleOpenWizard}
            className="bg-indigo-600 hover:bg-indigo-700 text-white"
          >
            <UserPlus className="h-4 w-4 mr-2" />
            Cadastrar Família (3 Etapas)
          </Button>
        </div>
      </div>

      {/* Barra de Busca e Filtros */}
      <Card>
        <CardContent className="p-4 flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            {/* Mesmo padrão de voz do campo de busca do Festa de Natal:
                VoiceTextInput (useVoiceInput + VoiceMicButton, dedup v0.0.113).
                O modo 'replace' troca o texto da busca pelo enunciado ditado;
                o ditado alimenta o MESMO estado (search), passando pelo debounce
                e pela busca server-side como a digitação manual. */}
            <VoiceTextInput
              placeholder="Buscar por nome da família, responsável ou aluno..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              voiceMode="replace"
              aria-label="Buscar por nome da família, responsável ou aluno"
              className="pl-9"
            />
          </div>

          <div className="w-full sm:w-48">
            <Select value={classroomFilter} onValueChange={setClassroomFilter}>
              <SelectTrigger>
                <SelectValue placeholder="Filtrar por sala" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todas as Salas</SelectItem>
                {classrooms.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name} ({formatClassroomAgeRange(c.minAge, c.maxAge)})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Lista de Famílias */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {filteredFamilies.map((fam) => (
          <Card
            key={fam.id}
            className="hover:border-indigo-300 transition-all cursor-pointer shadow-xs"
            onClick={() => setSelectedFamily(fam)}
          >
            <CardHeader className="pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-start justify-between">
                <div>
                  <CardTitle className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {fam.reference_name}
                  </CardTitle>
                  <CardDescription className="text-xs mt-1 flex items-center gap-1.5">
                    <Phone className="h-3 w-3 text-indigo-500" />
                    {formatPhoneBR(fam.primary_phone || '') || 'Sem telefone registrado'}
                  </CardDescription>
                </div>
                <Badge variant="outline" className="text-xs bg-slate-100 dark:bg-slate-800">
                  {fam.children?.length || 0} criança(s)
                </Badge>
              </div>
            </CardHeader>

            <CardContent className="pt-3 space-y-3">
              {/* Responsáveis */}
              <div>
                <p className="text-[11px] font-semibold text-muted-foreground uppercase mb-1">
                  Responsáveis
                </p>
                <div className="space-y-1">
                  {(fam.guardians || []).map((g) => (
                    <div
                      key={g.id}
                      className="text-xs flex items-center justify-between text-slate-700 dark:text-slate-300"
                    >
                      <span className="font-medium truncate">
                        {g.name} ({g.relationship})
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        {g.participa_sala_aula === true && (
                          <Badge
                            variant="outline"
                            className="text-[10px] px-1.5 py-0 bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800"
                          >
                            Sala D
                          </Badge>
                        )}
                        {g.is_emergency_contact && (
                          <span className="text-[10px] text-rose-600 bg-rose-50 dark:bg-rose-950/40 px-1.5 py-0.2 rounded font-semibold">
                            Emergência
                          </span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Crianças — em destaque quando o filtro de sala está aplicado */}
              <div>
                <p className="text-[11px] font-semibold text-muted-foreground uppercase mb-1">
                  {classroomFilterActive
                    ? `Alunos da Sala ${classroomFilter}`
                    : 'Crianças Matriculadas'}
                </p>
                <div className="space-y-1.5">
                  {(classroomFilterActive
                    ? childrenInFilteredClassroom(fam)
                    : fam.children || []
                  ).map((c) => {
                    const age = calculateCurrentAge(c.birth_date)
                    // Badge de sala na idade da "Data de referência das idades"
                    // (corte da classificação), como no wizard.
                    const ageAtCutoff = calculateAge(c.birth_date)
                    const badge = getChildClassroomBadge(
                      c.classroom,
                      c.birth_date ? ageAtCutoff : null,
                      classrooms,
                    )
                    const isFilteredChild = classroomFilterActive
                    return (
                      <div
                        key={c.id}
                        className={`flex items-center justify-between p-1.5 rounded-md text-xs border ${
                          isFilteredChild
                            ? 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-300 dark:border-indigo-700 ring-1 ring-indigo-200 dark:ring-indigo-800'
                            : 'bg-slate-50 dark:bg-slate-900 border-slate-100 dark:border-slate-800'
                        }`}
                      >
                        <div className="flex items-center space-x-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              const photoSrc = photoDisplayUrl(c)
                              if (photoSrc) {
                                e.stopPropagation()
                                setLightboxImage({
                                  src: photoSrc,
                                  title: c.name,
                                  description: `${badge.isPre ? badge.name : `Sala ${c.classroom}`} • ${age} anos`,
                                })
                              }
                            }}
                            className={`h-6 w-6 rounded-full overflow-hidden bg-slate-200 shrink-0 transition-transform ${
                              photoDisplayUrl(c)
                                ? 'cursor-pointer hover:scale-110 hover:ring-2 hover:ring-indigo-500'
                                : ''
                            }`}
                            title={
                              photoDisplayUrl(c)
                                ? `Clique para ampliar foto de ${c.name}`
                                : undefined
                            }
                          >
                            {photoDisplayUrl(c) ? (
                              <img
                                src={photoDisplayUrl(c, '100x100')!}
                                alt={c.name}
                                loading="lazy"
                                decoding="async"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <span className="text-[10px] flex items-center justify-center h-full text-slate-600 font-bold">
                                {c.name.charAt(0)}
                              </span>
                            )}
                          </button>
                          <span className="font-medium truncate max-w-[130px]">{c.name}</span>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] text-muted-foreground">{age} anos</span>
                          <Badge
                            variant="outline"
                            className={`text-[10px] px-1.5 py-0 ${badge.color}`}
                          >
                            {badge.isPre ? badge.name : c.classroom}
                          </Badge>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            </CardContent>
          </Card>
        ))}

        {filteredFamilies.length === 0 && !loading && (
          <div className="col-span-full py-12 text-center text-muted-foreground">
            <Users className="h-10 w-10 mx-auto text-slate-400 mb-2" />
            <p className="font-medium text-sm">
              Nenhuma família encontrada para os critérios informados.
            </p>
          </div>
        )}
      </div>

      {/* Paginação server-side: contagem total e navegação de páginas */}
      {totalItems > 0 && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
          <p className="text-xs text-muted-foreground">
            {totalItems} {totalItems === 1 ? 'família' : 'famílias'}
            {classroomFilterActive && ' (total geral; recorte de sala aplicado na página)'} • Página{' '}
            {page} de {totalPages}
          </p>
          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage(1)}
              disabled={page <= 1 || loading}
              aria-label="Ir para a primeira página"
            >
              <ChevronLeft className="h-4 w-4" />
              <ChevronLeft className="h-4 w-4 -ml-3" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1 || loading}
              aria-label="Página anterior"
            >
              <ChevronLeft className="h-4 w-4" />
              Anterior
            </Button>
            <span className="text-xs font-medium px-2 tabular-nums">
              {page} / {totalPages}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page >= totalPages || loading}
              aria-label="Próxima página"
            >
              Próxima
              <ChevronRight className="h-4 w-4" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage(totalPages)}
              disabled={page >= totalPages || loading}
              aria-label="Ir para a última página"
            >
              <ChevronRight className="h-4 w-4" />
              <ChevronRight className="h-4 w-4 -ml-3" />
            </Button>
          </div>
        </div>
      )}

      {/* Modal: Detalhes da Família Selecionada */}
      <Dialog open={!!selectedFamily} onOpenChange={(open) => !open && setSelectedFamily(null)}>
        <DialogContent
          className="max-w-2xl max-h-[90vh] overflow-y-auto"
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => e.preventDefault()}
        >
          {selectedFamily && (
            <div>
              <DialogHeader className="border-b pb-3">
                <DialogTitle className="text-xl font-bold flex items-center justify-between">
                  <span>{selectedFamily.reference_name}</span>
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground">
                  Ficha completa da família cadastrada no sistema
                </DialogDescription>
              </DialogHeader>

              <div className="py-4 space-y-5">
                {/* Contatos da família */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 dark:bg-slate-900 p-3 rounded-lg">
                  <div>
                    <span className="text-muted-foreground block">Telefone Principal:</span>
                    <strong className="text-slate-800 dark:text-slate-200">
                      {formatPhoneBR(selectedFamily.primary_phone || '') || 'Não informado'}
                    </strong>
                  </div>
                  <div>
                    <span className="text-muted-foreground block">Endereço Completo:</span>
                    <strong className="text-slate-800 dark:text-slate-200">
                      {selectedFamily.address || 'Não informado'}
                    </strong>
                  </div>
                  <div>
                    <span className="text-muted-foreground block">Bairro:</span>
                    <strong className="text-slate-800 dark:text-slate-200">
                      {selectedFamily.bairro || 'Não informado'}
                    </strong>
                  </div>
                </div>

                {/* Responsáveis */}
                <div>
                  <h4 className="text-sm font-bold text-slate-800 dark:text-slate-200 mb-2">
                    Responsáveis
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {(selectedFamily.guardians || []).map((g) => (
                      <div
                        key={g.id}
                        className="p-3 border rounded-lg flex items-center space-x-3 text-xs"
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            const photoSrc = photoDisplayUrl(g)
                            if (photoSrc) {
                              e.stopPropagation()
                              setLightboxImage({
                                src: photoSrc,
                                title: g.name,
                                description: `${g.relationship}${
                                  g.phone ? ` • ${formatPhoneBR(g.phone)}` : ''
                                }`,
                              })
                            }
                          }}
                          className={`h-10 w-10 rounded-full overflow-hidden bg-slate-200 shrink-0 transition-transform ${
                            photoDisplayUrl(g)
                              ? 'cursor-pointer hover:scale-105 hover:ring-2 hover:ring-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500'
                              : ''
                          }`}
                          title={
                            photoDisplayUrl(g) ? `Clique para ampliar foto de ${g.name}` : undefined
                          }
                        >
                          {photoDisplayUrl(g) ? (
                            <img
                              src={photoDisplayUrl(g, '100x100')!}
                              alt={g.name}
                              loading="lazy"
                              decoding="async"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="h-full w-full flex items-center justify-center font-bold text-slate-600">
                              {g.name.slice(0, 2).toUpperCase()}
                            </div>
                          )}
                        </button>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="font-bold text-slate-900 dark:text-slate-100 truncate">
                              {g.name}
                            </p>
                            {g.participa_sala_aula === true && (
                              <Badge
                                variant="outline"
                                className="text-[10px] px-1.5 py-0 shrink-0 bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800"
                              >
                                Sala D
                              </Badge>
                            )}
                            <label
                              className="flex items-center gap-1.5 cursor-pointer select-none shrink-0"
                              title="Participa da Sala de Aula da Família (Sala D)"
                            >
                              <Checkbox
                                className={CESTA_BASICA_CHECKBOX_CLASS}
                                checked={g.participa_sala_aula === true}
                                disabled={salaDTogglingId === g.id}
                                onCheckedChange={(v) => handleToggleSalaD(g, v === true)}
                              />
                              <span className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                                Sala D
                              </span>
                              {salaDTogglingId === g.id && (
                                <span className="text-[10px] text-muted-foreground">
                                  salvando...
                                </span>
                              )}
                            </label>
                          </div>
                          <p className="text-muted-foreground truncate">
                            {g.relationship} • {formatPhoneBR(g.phone || '') || 'Sem tel'}
                            {g.birth_date
                              ? ` • ${calculateCurrentAge(g.birth_date)} anos (Nasc: ${formatDate(g.birth_date)})`
                              : ''}
                          </p>
                          {g.is_emergency_contact && (
                            <Badge
                              variant="outline"
                              className="text-[10px] bg-rose-50 text-rose-700 border-rose-200 mt-1"
                            >
                              Contato de Emergência
                            </Badge>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Checkbox: Cadastro Cesta Básica (persistido no banco) */}
                <label className="flex items-center gap-2 text-sm font-medium cursor-pointer select-none py-1">
                  <Checkbox
                    className={CESTA_BASICA_CHECKBOX_CLASS}
                    checked={cestaBasica}
                    disabled={cestaBasicaSaving}
                    onCheckedChange={(v) => handleToggleCestaBasica(v === true)}
                  />
                  Cadastro Cesta Básica
                  {cestaBasicaSaving && (
                    <span className="text-[11px] text-muted-foreground font-normal">
                      salvando...
                    </span>
                  )}
                </label>

                {/* Crianças e observações médicas */}
                <div>
                  <h4 className="text-sm font-bold text-slate-800 dark:text-slate-200 mb-2">
                    {classroomFilterActive
                      ? `Alunos da Sala ${classroomFilter}`
                      : 'Crianças Matriculadas'}
                  </h4>
                  <div className="space-y-3">
                    {(classroomFilterActive
                      ? childrenInFilteredClassroom(selectedFamily)
                      : selectedFamily.children || []
                    ).map((c) => {
                      const age = calculateCurrentAge(c.birth_date)
                      // Badge de sala na idade da "Data de referência das idades"
                      // (corte da classificação), como no wizard.
                      const ageAtCutoff = calculateAge(c.birth_date)
                      const badge = getChildClassroomBadge(
                        c.classroom,
                        c.birth_date ? ageAtCutoff : null,
                        classrooms,
                      )
                      return (
                        <div
                          key={c.id}
                          className={`p-3.5 border rounded-xl space-y-2 text-xs ${
                            classroomFilterActive
                              ? 'bg-indigo-50/60 dark:bg-indigo-950/30 border-indigo-300 dark:border-indigo-700 ring-1 ring-indigo-200 dark:ring-indigo-800'
                              : 'bg-white dark:bg-slate-900'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <div className="flex items-center space-x-2.5">
                              <button
                                type="button"
                                onClick={(e) => {
                                  const photoSrc = photoDisplayUrl(c)
                                  if (photoSrc) {
                                    e.stopPropagation()
                                    setLightboxImage({
                                      src: photoSrc,
                                      title: c.name,
                                      description: `${badge.name} • ${age} anos • Nasc: ${formatDate(c.birth_date)}`,
                                    })
                                  }
                                }}
                                className={`h-9 w-9 rounded-full overflow-hidden bg-slate-200 shrink-0 transition-transform ${
                                  photoDisplayUrl(c)
                                    ? 'cursor-pointer hover:scale-105 hover:ring-2 hover:ring-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500'
                                    : ''
                                }`}
                                title={
                                  photoDisplayUrl(c)
                                    ? `Clique para ampliar foto de ${c.name}`
                                    : undefined
                                }
                              >
                                {photoDisplayUrl(c) ? (
                                  <img
                                    src={photoDisplayUrl(c, '100x100')!}
                                    alt={c.name}
                                    loading="lazy"
                                    decoding="async"
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <span className="text-xs flex items-center justify-center h-full text-slate-600 font-bold">
                                    {c.name.charAt(0)}
                                  </span>
                                )}
                              </button>
                              <div>
                                <p className="font-bold text-sm text-slate-900 dark:text-slate-100">
                                  {c.name}
                                </p>
                                <p className="text-muted-foreground text-[11px]">
                                  Nasc: {formatDate(c.birth_date)} ({age} anos; {ageAtCutoff} em{' '}
                                  {ageRefDate}/{academicLoading ? '...' : schoolYear.year})
                                </p>
                              </div>
                            </div>

                            <Badge variant="outline" className={`font-semibold ${badge.color}`}>
                              {badge.name}
                            </Badge>
                          </div>

                          <div className="grid grid-cols-2 gap-2 pt-2 border-t text-[11px]">
                            <div>
                              <span className="text-muted-foreground">Tamanho de Roupa:</span>
                              <p className="font-medium text-slate-800 dark:text-slate-200">
                                {c.clothing_size || 'Não informado'}
                              </p>
                            </div>
                            <div>
                              <span className="text-muted-foreground">Tamanho de Calçado:</span>
                              <p className="font-medium text-slate-800 dark:text-slate-200">
                                {c.shoe_size || 'Não informado'}
                              </p>
                            </div>
                            <div>
                              <span className="text-muted-foreground">Alergias:</span>
                              <p className="font-medium text-rose-600">
                                {c.allergies || 'Nenhuma alergia relatada'}
                              </p>
                            </div>
                            <div>
                              <span className="text-muted-foreground">Uso de Imagem:</span>
                              <p className="font-medium">
                                {c.image_authorized ? 'Autorizado' : 'Não autorizado'}
                              </p>
                            </div>
                            {c.medical_notes && (
                              <div className="col-span-2">
                                <span className="text-muted-foreground">Observações Médicas:</span>
                                <p className="font-medium text-slate-700 dark:text-slate-300">
                                  {c.medical_notes}
                                </p>
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </div>

              <DialogFooter className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2 border-t pt-3">
                <div>
                  {canDeleteFamily && (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label="Excluir Família"
                      title="Excluir Família"
                      className="border-rose-300 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-800"
                      onClick={() => handleRequestDelete(selectedFamily)}
                    >
                      <Trash2 className="h-4 w-4 text-rose-600" aria-hidden="true" />
                    </Button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    className="border-indigo-300 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                    onClick={() => handleOpenEditWizard(selectedFamily)}
                  >
                    <Pencil className="h-4 w-4 mr-2" />
                    Editar Informações
                  </Button>
                  <Button variant="outline" onClick={() => setSelectedFamily(null)}>
                    Fechar Ficha
                  </Button>
                </div>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* WIZARD DE CADASTRO EM 4 ETAPAS */}
      <Dialog open={wizardOpen} onOpenChange={setWizardOpen}>
        <DialogContent
          className="max-w-2xl max-h-[92vh] overflow-y-auto"
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => e.preventDefault()}
        >
          <DialogHeader className="border-b pb-3">
            <div className="flex items-center justify-between">
              <DialogTitle className="text-lg font-bold">
                {editingFamily ? 'Editar Ficha da Família' : 'Cadastro da Família'}
              </DialogTitle>
              <Badge
                variant="outline"
                className="text-xs bg-indigo-50 text-indigo-700 border-indigo-200"
              >
                Etapa {currentStep} de 3
              </Badge>
            </div>
            <DialogDescription className="text-xs">
              {editingFamily && 'Editando ficha existente — altere os campos e salve.'}
              {currentStep === 1 &&
                'Etapa 1: Dados da família e responsáveis legais — tudo em uma única ficha'}
              {currentStep === 2 && 'Etapa 2: Crianças, data de nascimento e classificação de sala'}
              {currentStep === 3 && 'Etapa 3: Revisão geral e confirmação do cadastro'}
            </DialogDescription>
          </DialogHeader>

          {/* Indicador de passos */}
          <div className="flex items-center justify-between px-2 pt-2 pb-1 border-b text-xs font-medium">
            <span
              className={currentStep === 1 ? 'text-indigo-600 font-bold' : 'text-muted-foreground'}
            >
              1. Cadastro
            </span>
            <span className="text-slate-300">›</span>
            <span
              className={currentStep === 2 ? 'text-indigo-600 font-bold' : 'text-muted-foreground'}
            >
              2. Crianças
            </span>
            <span className="text-slate-300">›</span>
            <span
              className={currentStep === 3 ? 'text-indigo-600 font-bold' : 'text-muted-foreground'}
            >
              3. Revisão
            </span>
          </div>

          <div className="py-4">
            {/* ETAPA 1: CADASTRO — Família + Responsáveis em uma única ficha */}
            {currentStep === 1 && (
              <div className="space-y-4">
                {/* RESPONSÁVEIS — no TOPO da ficha (ordem de preenchimento: os dados
                    do Responsável #1 alimentam a sugestão do Nome de Referência,
                    que fica logo abaixo; nenhum campo foi removido) */}
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">
                    Responsáveis
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    Pelo menos um responsável é obrigatório — o Nome de Referência da Família, logo
                    abaixo, é sugerido automaticamente a partir do nome do Responsável #1.
                  </p>
                </div>

                {wizardGuardians.map((guardian, index) => (
                  <div
                    key={guardian.uid}
                    className="p-3 border rounded-lg space-y-3 bg-slate-50/50 dark:bg-slate-900/50 relative"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                        Responsável #{index + 1}
                      </span>
                      {wizardGuardians.length > 1 && (
                        <Button
                          size="icon"
                          variant="ghost"
                          onClick={() => handleRemoveGuardian(index)}
                          className="h-6 w-6 text-rose-500 hover:bg-rose-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs">Nome Completo *</Label>
                        <VoiceTextInput
                          placeholder="Nome do responsável"
                          value={guardian.name}
                          onChange={(e) => {
                            const updated = [...wizardGuardians]
                            updated[index] = { ...updated[index], name: e.target.value }
                            setWizardGuardians(updated)
                            // A sugestão viva do Nome de Referência ("Família " + nome
                            // do Responsável #1) é aplicada pelo efeito centralizado —
                            // cobre digitação E ditado, e para quando refNameTouched.
                          }}
                        />
                      </div>

                      <div className="space-y-1">
                        <Label className="text-xs">Grau de Parentesco</Label>
                        <VoiceTextInput
                          placeholder="Mãe, Pai, Avô, Tutora..."
                          suggestions={RELATIONSHIP_SUGGESTIONS}
                          voiceMode="replace"
                          value={guardian.relationship}
                          onChange={(e) => {
                            const updated = [...wizardGuardians]
                            updated[index].relationship = e.target.value
                            setWizardGuardians(updated)
                          }}
                        />
                      </div>

                      <div className="space-y-1">
                        <Label className="text-xs">Data de Nascimento</Label>
                        <DatePickerBR
                          value={guardian.birth_date}
                          onChange={(isoDate) => {
                            const updated = [...wizardGuardians]
                            updated[index].birth_date = isoDate
                            setWizardGuardians(updated)
                          }}
                          placeholder="dd/mm/aaaa"
                          enableVoice
                        />
                        {guardian.birth_date && (
                          <span className="text-[10px] text-indigo-600 font-mono font-medium leading-none">
                            {calculateCurrentAge(guardian.birth_date)} anos
                          </span>
                        )}
                      </div>

                      <div className="space-y-1">
                        <Label className="text-xs">Telefone</Label>
                        <VoicePhoneInput
                          placeholder="(11) 99999-9999"
                          value={guardian.phone}
                          onListeningChange={(listening) =>
                            handleGuardianListeningChange(guardian.uid, listening)
                          }
                          onChange={(e) => handleGuardianPhoneChange(index, e.target.value)}
                        />
                      </div>

                      {/* Checkbox "Participa da Sala de Aula da Família (Sala D)" —
                          abaixo de Data de Nascimento e Telefone; verde claro
                          marcado, cinza (padrão) desmarcado. */}
                      <div className="flex items-center space-x-2 sm:col-span-2 pt-1">
                        <Checkbox
                          id={`guardian_sala_aula_${index}`}
                          checked={guardian.participa_sala_aula}
                          onCheckedChange={(checked) => {
                            const updated = [...wizardGuardians]
                            updated[index].participa_sala_aula = checked === true
                            setWizardGuardians(updated)
                          }}
                          className={SALA_AULA_CHECKBOX_CLASS}
                        />
                        <Label
                          htmlFor={`guardian_sala_aula_${index}`}
                          className="text-xs cursor-pointer font-medium"
                        >
                          Participa da Sala de Aula da Família (Sala D)
                        </Label>
                      </div>

                      <div className="space-y-1 sm:col-span-2">
                        <ImageCaptureInput
                          label="Foto do Responsável"
                          description="Câmera do celular, colar ou upload"
                          placeholder="Cole uma imagem, envie arquivo ou tire uma foto..."
                          value={guardian.photo_url}
                          previewShape="circle"
                          aspectRatio="square"
                          onChange={(newPhoto) => {
                            const updated = [...wizardGuardians]
                            updated[index].photo_url = newPhoto
                            setWizardGuardians(updated)
                          }}
                          onFileChange={(file) => {
                            const updated = [...wizardGuardians]
                            updated[index].photo = file ?? undefined
                            setWizardGuardians(updated)
                          }}
                        />
                      </div>
                    </div>

                    <div className="flex items-center space-x-2 pt-1">
                      <input
                        type="checkbox"
                        id={`emerg_${index}`}
                        checked={guardian.is_emergency_contact}
                        onChange={(e) => {
                          const updated = [...wizardGuardians]
                          updated[index].is_emergency_contact = e.target.checked
                          setWizardGuardians(updated)
                        }}
                        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 h-4 w-4"
                      />
                      <Label
                        htmlFor={`emerg_${index}`}
                        className="text-xs cursor-pointer font-medium"
                      >
                        Marcar como contato preferencial para emergências
                      </Label>
                    </div>
                  </div>
                ))}

                <Button
                  type="button"
                  variant="outline"
                  onClick={handleAddGuardian}
                  className="w-full text-xs border-dashed"
                >
                  <Plus className="h-3.5 w-3.5 mr-1" />
                  Adicionar Outro Responsável
                </Button>

                {/* DADOS DA FAMÍLIA — abaixo dos responsáveis (o Nome de
                    Referência é sugerido a partir do Responsável #1, já
                    preenchido acima; ordem de preenchimento apenas) */}
                <div className="pt-3 border-t space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="ref_name">Nome de Referência da Família *</Label>
                    <VoiceTextInput
                      id="ref_name"
                      placeholder="Ex: Família Silva Santos"
                      value={wizardFamily.reference_name}
                      onChange={(e) => {
                        setWizardFamily({ ...wizardFamily, reference_name: e.target.value })
                        // Edição manual (digitação ou ditado neste campo) congela
                        // a sugestão automática — o valor editado é respeitado.
                        setRefNameTouched(true)
                      }}
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Como a família será identificada nas listas e relatórios. Sugerido
                      automaticamente como "Família" + nome do Responsável #1 — edite à mão se
                      preferir.
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="fam_phone">Telefone Principal / WhatsApp</Label>
                    <VoicePhoneInput
                      id="fam_phone"
                      placeholder="(11) 98765-4321"
                      value={wizardFamily.primary_phone}
                      onChange={(e) =>
                        setWizardFamily({ ...wizardFamily, primary_phone: e.target.value })
                      }
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1.5 sm:col-span-2">
                      <Label htmlFor="fam_address">Endereço Completo</Label>
                      <VoiceTextInput
                        id="fam_address"
                        placeholder="Rua, número, complemento"
                        value={wizardFamily.address}
                        onChange={(e) =>
                          setWizardFamily({ ...wizardFamily, address: e.target.value })
                        }
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="fam_bairro">Bairro</Label>
                      <VoiceTextInput
                        id="fam_bairro"
                        placeholder="Nome do bairro"
                        value={wizardFamily.bairro}
                        onChange={(e) =>
                          setWizardFamily({ ...wizardFamily, bairro: e.target.value })
                        }
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="fam_notes">Observações Gerais</Label>
                    <VoiceTextInput
                      id="fam_notes"
                      placeholder="Notas adicionais sobre a família..."
                      value={wizardFamily.notes}
                      onChange={(e) => setWizardFamily({ ...wizardFamily, notes: e.target.value })}
                    />
                  </div>

                  {/* Checkbox "Cadastro Cesta Básica": mesmo campo persistido da
                      ficha de detalhes (families.cesta_basica). No modo edição ele
                      já vem carregado com o valor gravado; na criação, default
                      desmarcado. Gravado ao salvar junto com os demais campos. */}
                  <label className="flex items-center gap-2 text-sm font-medium cursor-pointer select-none py-1">
                    <Checkbox
                      className={CESTA_BASICA_CHECKBOX_CLASS}
                      checked={wizardFamily.cesta_basica}
                      onCheckedChange={(v) =>
                        setWizardFamily((prev) => ({ ...prev, cesta_basica: v === true }))
                      }
                    />
                    Cadastro Cesta Básica
                  </label>
                </div>
              </div>
            )}

            {/* ETAPA 2: CRIANÇAS COM FOTO E CLASSIFICAÇÃO AUTOMÁTICA */}
            {currentStep === 2 && (
              <div className="space-y-4">
                <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 p-2.5 rounded-lg text-xs text-amber-900 dark:text-amber-200">
                  <strong>Classificação Automática:</strong> A sala é calculada imediatamente a
                  partir da idade completa na Data de referência das idades ({ageRefDate}
                  {academicLoading ? '...' : `/${schoolYear.year}`}) e das faixas configuradas.
                </div>

                {wizardChildren.map((child, index) => {
                  // Idade exibida = idade ATUAL (hoje); a da "Data de referência das
                  // idades" alimenta só o badge (é o corte da classificação).
                  const calculatedAge = calculateCurrentAge(child.birth_date)
                  const ageAtCutoff = calculateAge(child.birth_date)
                  const badge = getChildClassroomBadge(
                    child.classroom,
                    child.birth_date ? ageAtCutoff : null,
                    classrooms,
                  )

                  return (
                    <div
                      key={index}
                      className="p-3.5 border rounded-xl space-y-3 bg-white dark:bg-slate-900 shadow-xs relative"
                    >
                      <div className="flex items-center justify-between border-b pb-2">
                        <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                          Criança #{index + 1}
                        </span>

                        <div className="flex items-center gap-2">
                          <Badge variant="outline" className={`text-xs ${badge.color}`}>
                            {badge.name}
                            {child.birth_date && !badge.isPre ? ` (${calculatedAge} anos)` : ''}
                          </Badge>
                          {wizardChildren.length > 1 && (
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => handleRemoveChild(index)}
                              className="h-6 w-6 text-rose-500 hover:bg-rose-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>

                      {/* Rótulos com linha de altura fixa (h-4) para que "Nome da
                          Criança" e "Data de Nascimento" fiquem alinhados na
                          mesma base, e os inputs abaixo também (ambos h-10). */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                        <div className="space-y-1">
                          <div className="h-4 flex items-center">
                            <Label className="text-xs leading-none">Nome da Criança *</Label>
                          </div>
                          <VoiceTextInput
                            placeholder="Nome completo do aluno"
                            className="h-10"
                            value={child.name}
                            onChange={(e) => {
                              const updated = [...wizardChildren]
                              updated[index].name = e.target.value
                              setWizardChildren(updated)
                            }}
                          />
                        </div>

                        <div className="space-y-1">
                          <div className="h-4 flex items-center justify-between">
                            <Label className="text-xs leading-none">Data de Nascimento *</Label>
                            {child.birth_date && (
                              <span className="text-[10px] text-indigo-600 font-mono font-medium leading-none">
                                {formatDate(child.birth_date)} (
                                {calculateCurrentAge(child.birth_date)} anos)
                              </span>
                            )}
                          </div>
                          <DatePickerBR
                            value={child.birth_date}
                            onChange={(isoDate) => handleBirthDateChange(index, isoDate)}
                            placeholder="dd/mm/aaaa"
                            enableVoice
                            className="h-10"
                            inputClassName="h-10"
                          />
                        </div>

                        <div className="space-y-1">
                          <Label className="text-xs">Tamanho de Roupa</Label>
                          <VoiceTextInput
                            placeholder="Ex: 8, 10, P, M..."
                            value={child.clothing_size || ''}
                            onChange={(e) => {
                              const updated = [...wizardChildren]
                              updated[index].clothing_size = e.target.value
                              setWizardChildren(updated)
                            }}
                          />
                        </div>

                        <div className="space-y-1">
                          <Label className="text-xs">Tamanho de Calçado</Label>
                          <VoiceTextInput
                            placeholder="Ex: 28, 32, 35..."
                            value={child.shoe_size || ''}
                            onChange={(e) => {
                              const updated = [...wizardChildren]
                              updated[index].shoe_size = e.target.value
                              setWizardChildren(updated)
                            }}
                          />
                        </div>

                        <div className="space-y-1">
                          <Label className="text-xs">Alergias ou Restrições Alimentares</Label>
                          <VoiceTextInput
                            placeholder="Ex: Amendoim, Lactose, Nenhuma..."
                            value={child.allergies}
                            onChange={(e) => {
                              const updated = [...wizardChildren]
                              updated[index].allergies = e.target.value
                              setWizardChildren(updated)
                            }}
                          />
                        </div>

                        <div className="space-y-1">
                          <Label className="text-xs">Observações Médicas / Remédios</Label>
                          <VoiceTextInput
                            placeholder="Ex: Usa bombinha, atenção para..."
                            value={child.medical_notes}
                            onChange={(e) => {
                              const updated = [...wizardChildren]
                              updated[index].medical_notes = e.target.value
                              setWizardChildren(updated)
                            }}
                          />
                        </div>

                        <div className="space-y-1 sm:col-span-2">
                          <ImageCaptureInput
                            label="Foto da Criança"
                            description="Câmera do celular, colar ou upload"
                            placeholder="Cole uma imagem, envie arquivo ou tire uma foto..."
                            value={child.photo_url}
                            previewShape="circle"
                            aspectRatio="square"
                            onChange={(newPhoto) => {
                              const updated = [...wizardChildren]
                              updated[index].photo_url = newPhoto
                              setWizardChildren(updated)
                            }}
                            onFileChange={(file) => {
                              const updated = [...wizardChildren]
                              updated[index].photo = file ?? undefined
                              setWizardChildren(updated)
                            }}
                          />
                        </div>
                      </div>

                      <div className="flex items-center space-x-2 pt-1 border-t">
                        <input
                          type="checkbox"
                          id={`img_auth_${index}`}
                          checked={child.image_authorized}
                          onChange={(e) => {
                            const updated = [...wizardChildren]
                            updated[index].image_authorized = e.target.checked
                            setWizardChildren(updated)
                          }}
                          className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 h-4 w-4"
                        />
                        <Label
                          htmlFor={`img_auth_${index}`}
                          className="text-xs cursor-pointer font-medium"
                        >
                          Autorização de uso de imagem para mural pedagógico e atividades internas
                        </Label>
                      </div>
                    </div>
                  )
                })}

                <Button
                  type="button"
                  variant="outline"
                  onClick={handleAddChild}
                  className="w-full text-xs border-dashed"
                >
                  <Plus className="h-3.5 w-3.5 mr-1" />
                  Adicionar Outra Criança
                </Button>
              </div>
            )}

            {/* ETAPA 3: REVISÃO E CONFIRMAÇÃO */}
            {currentStep === 3 && (
              <div className="space-y-4 text-xs">
                <div className="p-3 bg-slate-50 dark:bg-slate-900 rounded-lg space-y-1">
                  <p className="font-bold text-sm text-slate-900 dark:text-slate-100">
                    {wizardFamily.reference_name || 'Nome não preenchido'}
                  </p>
                  <p className="text-muted-foreground">
                    {wizardFamily.primary_phone || 'Sem telefone'}
                  </p>
                  <p className="text-muted-foreground">{wizardFamily.address || 'Sem endereço'}</p>
                  <p className="text-muted-foreground">
                    Bairro: {wizardFamily.bairro || 'Sem bairro'}
                  </p>
                </div>

                <div>
                  <p className="font-bold text-slate-800 dark:text-slate-200 mb-1">Responsáveis:</p>
                  <div className="space-y-1">
                    {wizardGuardians.map((g, i) => (
                      <div
                        key={g.uid}
                        className="p-2 border rounded bg-white dark:bg-slate-900 flex justify-between items-center"
                      >
                        <div>
                          <span>
                            {g.name || 'Sem nome'} ({g.relationship})
                          </span>
                          {g.birth_date && (
                            <span className="text-muted-foreground ml-2">
                              • {calculateCurrentAge(g.birth_date)} anos (Nasc:{' '}
                              {formatDate(g.birth_date)})
                            </span>
                          )}
                        </div>
                        <span className="text-muted-foreground">{g.phone}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="font-bold text-slate-800 dark:text-slate-200 mb-1">
                    Crianças e Salas Definidas:
                  </p>
                  <div className="space-y-1.5">
                    {wizardChildren.map((c, i) => {
                      const age = calculateCurrentAge(c.birth_date)
                      // Badge de sala na idade da "Data de referência das idades"
                      // (corte da classificação), como no wizard.
                      const ageAtCutoff = calculateAge(c.birth_date)
                      const badge = getChildClassroomBadge(
                        c.classroom,
                        c.birth_date ? ageAtCutoff : null,
                        classrooms,
                      )
                      return (
                        <div
                          key={i}
                          className="p-2 border rounded bg-white dark:bg-slate-900 flex items-center justify-between"
                        >
                          <div>
                            <span className="font-bold">{c.name || 'Sem nome'}</span>
                            {c.birth_date && (
                              <span className="text-muted-foreground ml-2">
                                • Nasc: {formatDate(c.birth_date)} ({age} anos)
                              </span>
                            )}
                            {(c.clothing_size || c.shoe_size) && (
                              <span className="text-muted-foreground block text-[11px] mt-0.5">
                                {c.clothing_size ? `Roupa: ${c.clothing_size}` : ''}
                                {c.clothing_size && c.shoe_size ? ' • ' : ''}
                                {c.shoe_size ? `Calçado: ${c.shoe_size}` : ''}
                              </span>
                            )}
                          </div>
                          <Badge variant="outline" className={badge.color}>
                            {badge.name}
                          </Badge>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          <DialogFooter className="flex items-center justify-between gap-2 border-t pt-3">
            <div className="flex items-center gap-2">
              {currentStep > 1 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentStep(currentStep - 1)}
                >
                  <ChevronLeft className="h-4 w-4 mr-1" />
                  Voltar
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setWizardOpen(false)}
                className="text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
              >
                Cancelar
              </Button>
            </div>

            <div className="flex items-center gap-2">
              {currentStep < 3 ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setCurrentStep(currentStep + 1)}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white"
                >
                  Avançar
                  <ChevronRight className="h-4 w-4 ml-1" />
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  onClick={handleSaveWizard}
                  disabled={saving}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  {saving
                    ? 'Gravando...'
                    : editingFamily
                      ? 'Salvar Alterações'
                      : 'Confirmar e Salvar Cadastro'}
                </Button>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal de Confirmação de Exclusão de Família */}
      <Dialog
        open={deleteModalOpen}
        onOpenChange={(open) => {
          if (!deleting) {
            setDeleteModalOpen(open)
            if (!open) setFamilyToDelete(null)
          }
        }}
      >
        <DialogContent
          className="max-w-md"
          onInteractOutside={(e) => deleting && e.preventDefault()}
          onEscapeKeyDown={(e) => deleting && e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-600">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              Excluir Ficha da Família
            </DialogTitle>
            <DialogDescription className="text-xs">
              Você está prestes a remover a família{' '}
              <strong>{familyToDelete?.reference_name}</strong> do cadastro da instituição{' '}
              <strong>CEP-Coligação Espírita Progressista</strong>.
            </DialogDescription>
          </DialogHeader>

          <div className="py-2 space-y-2 text-xs text-slate-700 dark:text-slate-300">
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 space-y-1.5">
              <p className="font-semibold text-rose-800 dark:text-rose-300 flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                Esta ação é irreversível e definitiva.
              </p>
              <ul className="list-disc list-inside text-rose-700 dark:text-rose-400 space-y-1 text-[11px]">
                <li>A ficha da família será completamente removida do sistema.</li>
                <li>
                  Os responsáveis cadastrados ({familyToDelete?.guardians?.length || 0}) e as
                  crianças vinculadas ({familyToDelete?.children?.length || 0}) serão
                  desvinculados/excluídos.
                </li>
                <li>
                  Registros dependentes associados às crianças (presenças, transações de DimDim e
                  empréstimos) serão limpos para não deixar órfãos no banco de dados.
                </li>
              </ul>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Deseja realmente confirmar a exclusão da família{' '}
              <strong className="text-slate-900 dark:text-slate-100">
                {familyToDelete?.reference_name}
              </strong>
              ?
            </p>
          </div>

          <DialogFooter className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setDeleteModalOpen(false)
                setFamilyToDelete(null)
              }}
              disabled={deleting}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={handleConfirmDelete}
              disabled={deleting}
              className="bg-rose-600 hover:bg-rose-700 text-white"
            >
              <Trash2 className="h-4 w-4 mr-1.5" />
              {deleting ? 'Excluindo...' : 'Sim, Excluir Família'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Lightbox para fotos ampliadas de responsáveis e crianças */}
      {lightboxImage && (
        <ImageLightbox
          src={lightboxImage.src}
          title={lightboxImage.title}
          description={lightboxImage.description}
          onClose={() => setLightboxImage(null)}
        />
      )}
    </div>
  )
}
