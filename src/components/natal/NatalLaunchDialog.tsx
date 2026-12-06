import React, { useEffect, useRef, useState } from 'react'
import { Camera, Image as ImageIcon, Gift, Lock, Percent, Baby, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { VoiceTextInput } from '@/components/VoiceTextInput'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Family, Child } from '@/types'
import { natalEntregasService, formatNatalDateTime } from '@/services/natalEntregas'
import { useToast } from '@/hooks/use-toast'
import { getErrorMessage } from '@/lib/pocketbase/errors'
import { useFestaNatalAccess } from '@/hooks/useFestaNatalAccess'
import { isChildEligible, ChildAttendancePct, isChildAgeExempt } from '@/services/natalEligibility'

interface NatalLaunchDialogProps {
  family: Family
  /** Crianças elegíveis (percentual >= mínimo OU isentas por idade) — a sacolinha é para elas. */
  eligibleChildren: Child[]
  /** Mínimo de presença configurado (para o rótulo de não elegíveis). */
  minPresencePct: number
  /** Percentuais por child_id (mesma fonte do diálogo da família). */
  pctByChild: Record<string, ChildAttendancePct>
  /** Idade Mín. da Sala A e data de referência — para a isenção por idade. */
  salaAMinAge: number
  /** Data de referência (dd/mm) das idades — vem do diálogo da família. */
  ageRef: { dd: number; mm: number }
  pctLoading: boolean
  onClose: () => void
  onSaved: () => void
}

/**
 * Ficha de lançamento da sacolinha. Montado apenas quando aberto, então o nome
 * sugerido e a data/hora são calculados no momento da abertura.
 *
 * Elegibilidade: mostra as CRIANÇAS ELEGÍVEIS da família (percentual de presença
 * no ano ativo >= mínimo configurado) como sugestão de quem recebe, e lista as
 * não elegíveis com o selo "X% de presença — abaixo do mínimo". O campo de nome
 * continua livre (ex.: um responsável pode receber), mas as crianças abaixo do
 * mínimo aparecem marcadas para conferência do operador.
 */
export function NatalLaunchDialog({
  family,
  eligibleChildren,
  minPresencePct,
  pctByChild,
  salaAMinAge,
  ageRef,
  pctLoading,
  onClose,
  onSaved,
}: NatalLaunchDialogProps) {
  const { toast } = useToast()
  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)

  // Nome sugerido: primeira criança ELEGÍVEL; sem criança elegível, o primeiro
  // responsável (o campo continua editável — um responsável pode receber).
  const suggestedName = eligibleChildren[0]?.name || family.guardians?.[0]?.name || ''
  const [personName, setPersonName] = useState(suggestedName)
  const [nameTouched, setNameTouched] = useState(false)
  const [openedAt] = useState<Date>(() => new Date())
  const [photo, setPhoto] = useState<File | null>(null)
  const [photoPreview, setPhotoPreview] = useState('')
  const [saving, setSaving] = useState(false)
  // Mesma regra da página: só papéis liberados (ou Administrador) lançam
  const { allowed, loading: accessLoading } = useFestaNatalAccess()
  const blocked = !accessLoading && !allowed

  // Mesma regra do diálogo da família: isenta por idade NUNCA é ineligível.
  const ineligibleChildren = (family.children || []).filter((c) => {
    if (isChildAgeExempt(c.birth_date, salaAMinAge, ageRef.dd, ageRef.mm)) return false
    const info = pctByChild[c.id]
    return !isChildEligible(info?.pct, minPresencePct)
  })

  /** Rótulo do motivo pelo qual a criança está fora da lista de elegíveis. */
  const ineligibleLabel = (c: Child): string => {
    const info = pctByChild[c.id]
    return info
      ? c.name + ' — ' + info.pct + '% de presença — abaixo do mínimo'
      : c.name + ' — sem presença'
  }

  // Sugestão do primeiro responsável enquanto o usuário não editar o campo
  useEffect(() => {
    if (!nameTouched) setPersonName(suggestedName)
  }, [suggestedName, nameTouched])

  // Preview local da foto escolhida, antes de salvar
  useEffect(() => {
    if (!photo) {
      setPhotoPreview('')
      return
    }
    const url = URL.createObjectURL(photo)
    setPhotoPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [photo])

  const handlePhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) setPhoto(file)
  }

  const handleSave = async () => {
    if (!allowed) return
    const name = personName.trim()
    if (!name) {
      toast({
        title: 'Sistema Infanto-CEP',
        description: 'Informe o nome de quem recebe a sacolinha.',
        variant: 'destructive',
      })
      return
    }
    setSaving(true)
    try {
      await natalEntregasService.create({
        familyId: family.id,
        personName: name,
        deliveredAt: openedAt,
        photo,
      })
      toast({ title: 'Sistema Infanto-CEP', description: 'Sacolinha registrada com sucesso.' })
      onSaved()
    } catch (err) {
      toast({
        title: 'Sistema Infanto-CEP',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Gift className="h-5 w-5 text-rose-600" />
            Lançar Sacolinha
          </DialogTitle>
          {/* Mesmo responsável principal (primeiro da lista) do destaque "Quem está recebendo a sacolinha" da ficha anterior. */}
          <DialogDescription>{family.guardians?.[0]?.name || '—'}</DialogDescription>
        </DialogHeader>

        {blocked ? (
          <div role="alert" className="flex items-start gap-2 text-sm text-muted-foreground">
            <Lock className="h-4 w-4 mt-0.5 text-rose-600 shrink-0" />
            <p>
              Somente visualização — seu papel não tem permissão para lançar as sacolinhas da Festa
              de Natal. Peça a um Administrador para liberar em Configurações.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Crianças elegíveis (>= mínimo) e não elegíveis — conferência do
                operador antes de digitar quem recebe. */}
            {(family.children || []).length > 0 && (
              <div className="space-y-1.5">
                <Label>Crianças da família</Label>
                {pctLoading ? (
                  <p className="text-xs text-muted-foreground">Calculando presenças...</p>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-1.5">
                      {eligibleChildren.length === 0 && (
                        <p className="text-xs text-muted-foreground">
                          Nenhuma criança atinge o mínimo de {minPresencePct}% de presença.
                        </p>
                      )}
                      {eligibleChildren.map((c) => {
                        const info = pctByChild[c.id]
                        // Mesma prioridade de selos do diálogo da família:
                        // isenta por idade > percentual.
                        const exempt = isChildAgeExempt(
                          c.birth_date,
                          salaAMinAge,
                          ageRef.dd,
                          ageRef.mm,
                        )
                        return (
                          <span
                            key={c.id}
                            className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900"
                            title={
                              exempt
                                ? `Isenta por idade — nova demais para frequentar a Sala A (idade mín. ${salaAMinAge} anos, ref. ${String(ageRef.dd).padStart(2, '0')}/${String(ageRef.mm).padStart(2, '0')})`
                                : undefined
                            }
                          >
                            <Baby className="h-3 w-3" aria-hidden="true" />
                            {c.name}
                            {exempt ? (
                              <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                            ) : (
                              info && (
                                <span className="inline-flex items-center text-[10px]">
                                  <Percent className="h-2.5 w-2.5" aria-hidden="true" />
                                  {info.pct}%
                                </span>
                              )
                            )}
                          </span>
                        )
                      })}
                    </div>
                    {ineligibleChildren.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {ineligibleChildren.map((c) => (
                          <span
                            key={c.id}
                            className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800 border border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800"
                          >
                            {ineligibleLabel(c)}
                          </span>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="natal-person">Quem está recebendo a sacolinha</Label>
              <VoiceTextInput
                id="natal-person"
                value={personName}
                onChange={(e) => {
                  setNameTouched(true)
                  setPersonName(e.target.value)
                }}
                placeholder="Nome de quem recebe"
              />
            </div>

            <div className="space-y-1.5">
              <Label>Data e hora</Label>
              <Input value={formatNatalDateTime(openedAt)} readOnly />
            </div>

            <div className="space-y-2">
              <Label>Foto</Label>
              {photoPreview ? (
                <img
                  src={photoPreview}
                  alt="Pré-visualização da foto"
                  className="w-full max-h-64 object-contain rounded-md border bg-slate-50"
                />
              ) : (
                <p className="text-xs text-muted-foreground">Nenhuma foto selecionada.</p>
              )}
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => cameraRef.current?.click()}
                  aria-label="Tirar foto com a câmera"
                >
                  <Camera className="h-4 w-4 mr-2" />
                  Tirar foto
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => galleryRef.current?.click()}
                  aria-label="Escolher foto da galeria"
                >
                  <ImageIcon className="h-4 w-4 mr-2" />
                  Galeria
                </Button>
              </div>
              <input
                ref={cameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={handlePhoto}
              />
              <input
                ref={galleryRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handlePhoto}
              />
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button
            onClick={handleSave}
            disabled={saving || accessLoading || !allowed}
            className="bg-rose-600 hover:bg-rose-700 text-white"
          >
            {saving ? 'Salvando...' : 'Salvar lançamento'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
