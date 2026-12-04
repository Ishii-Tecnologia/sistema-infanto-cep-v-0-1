import { useEffect, useState } from 'react'
import { Gift, Percent } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { settingsService } from '@/services/settings'
import { useToast } from '@/hooks/use-toast'
import { getErrorMessage } from '@/lib/pocketbase/errors'
import {
  FESTA_NATAL_ROLE_OPTIONS,
  FESTA_NATAL_SETTING_KEY,
  normalizeFestaNatalRoles,
} from '@/hooks/useFestaNatalAccess'
import {
  FESTA_NATAL_MIN_PRESENCE_PCT_KEY,
  FESTA_NATAL_MIN_PRESENCE_PCT_DEFAULT,
  normalizeMinPresencePct,
  FESTA_NATAL_MIN_AGE_KEY,
  FESTA_NATAL_MIN_AGE_DEFAULT,
  normalizeMinAge,
} from '@/services/natalEligibility'
import type { UserRole } from '@/types'

/**
 * Seção de Configurações: escolhe quais papéis podem acessar a Festa de Natal
 * (lançamento das sacolinhas). Cada alteração é salva na hora em system_settings.
 */
export function FestaNatalAccessSettings() {
  const { toast } = useToast()
  const [roles, setRoles] = useState<UserRole[] | null>(null)
  const [minPctInput, setMinPctInput] = useState(String(FESTA_NATAL_MIN_PRESENCE_PCT_DEFAULT))
  const [minPctSaving, setMinPctSaving] = useState(false)
  const [minAgeInput, setMinAgeInput] = useState(String(FESTA_NATAL_MIN_AGE_DEFAULT))
  const [minAgeSaving, setMinAgeSaving] = useState(false)

  useEffect(() => {
    let active = true
    settingsService
      .getSetting(FESTA_NATAL_SETTING_KEY)
      .then((value) => {
        if (active) setRoles(normalizeFestaNatalRoles(value))
      })
      .catch(() => {
        if (active) setRoles(normalizeFestaNatalRoles(null))
      })
    // Percentual mínimo de presença para a sacolinha (default 70).
    settingsService
      .getSetting(FESTA_NATAL_MIN_PRESENCE_PCT_KEY)
      .then((value) => {
        if (active) setMinPctInput(String(normalizeMinPresencePct(value)))
      })
      .catch(() => {
        if (active) setMinPctInput(String(FESTA_NATAL_MIN_PRESENCE_PCT_DEFAULT))
      })
    // Idade mínima para a sacolinha (0 = sem limite de idade).
    settingsService
      .getSetting(FESTA_NATAL_MIN_AGE_KEY)
      .then((value) => {
        if (active) setMinAgeInput(String(normalizeMinAge(value)))
      })
      .catch(() => {
        if (active) setMinAgeInput(String(FESTA_NATAL_MIN_AGE_DEFAULT))
      })
    return () => {
      active = false
    }
  }, [])

  /** Persiste o percentual digitado (0–100, inteiro). */
  const handleMinPctSave = async () => {
    const parsed = Number(minPctInput)
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      toast({
        title: 'Sistema Infanto-CEP',
        description: 'Informe um percentual entre 0 e 100.',
        variant: 'destructive',
      })
      return
    }
    const previous = minPctInput
    setMinPctSaving(true)
    try {
      await settingsService.updateSetting(
        FESTA_NATAL_MIN_PRESENCE_PCT_KEY,
        Math.round(parsed),
        'Percentual mínimo de presença no ano letivo ativo para a criança receber a sacolinha da Festa de Natal',
      )
      setMinPctInput(String(Math.round(parsed)))
      toast({ title: 'Sistema Infanto-CEP', description: 'Percentual mínimo salvo.' })
    } catch (err) {
      setMinPctInput(previous)
      toast({
        title: 'Sistema Infanto-CEP',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setMinPctSaving(false)
    }
  }

  /** Persiste a idade mínima digitada (0–17, inteiro; 0 = sem limite). */
  const handleMinAgeSave = async () => {
    const parsed = Number(minAgeInput)
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 17) {
      toast({
        title: 'Sistema Infanto-CEP',
        description: 'Informe uma idade entre 0 e 17 (0 = sem limite).',
        variant: 'destructive',
      })
      return
    }
    const previous = minAgeInput
    setMinAgeSaving(true)
    try {
      await settingsService.updateSetting(
        FESTA_NATAL_MIN_AGE_KEY,
        Math.round(parsed),
        'Idade mínima (em anos, referência 01/03 do ano corrente) para a criança receber a sacolinha da Festa de Natal; 0 = sem limite',
      )
      setMinAgeInput(String(Math.round(parsed)))
      toast({ title: 'Sistema Infanto-CEP', description: 'Idade mínima salva.' })
    } catch (err) {
      setMinAgeInput(previous)
      toast({
        title: 'Sistema Infanto-CEP',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setMinAgeSaving(false)
    }
  }

  const handleToggle = async (role: UserRole, checked: boolean) => {
    if (!roles || role === 'admin') return
    const previous = roles
    const next = checked
      ? [...roles.filter((r) => r !== role), role]
      : roles.filter((r) => r !== role)
    setRoles(next)
    try {
      await settingsService.updateSetting(
        FESTA_NATAL_SETTING_KEY,
        next,
        'Papéis liberados para o lançamento das sacolinhas da Festa de Natal',
      )
    } catch (err) {
      setRoles(previous)
      toast({
        title: 'Sistema Infanto-CEP',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Gift className="h-4 w-4 text-rose-600" />
          Festa de Natal
        </CardTitle>
        <CardDescription>
          Marque os papéis que podem acessar a Festa de Natal e lançar as sacolinhas. O
          Administrador sempre tem acesso.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="festa-natal-min-presence">Percentual mínimo de presença (%)</Label>
            <div className="flex items-center gap-2">
              <Input
                id="festa-natal-min-presence"
                type="number"
                min={0}
                max={100}
                step={1}
                inputMode="numeric"
                value={minPctInput}
                onChange={(e) => setMinPctInput(e.target.value)}
                className="w-24"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleMinPctSave}
                disabled={minPctSaving}
              >
                {minPctSaving ? 'Salvando...' : 'Salvar percentual'}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Crianças com presença no ano letivo ativo abaixo deste percentual não são elegíveis
              para a sacolinha. Padrão: {FESTA_NATAL_MIN_PRESENCE_PCT_DEFAULT}%.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="festa-natal-min-age">Idade mínima (anos)</Label>
            <div className="flex items-center gap-2">
              <Input
                id="festa-natal-min-age"
                type="number"
                min={0}
                max={17}
                step={1}
                inputMode="numeric"
                value={minAgeInput}
                onChange={(e) => setMinAgeInput(e.target.value)}
                className="w-24"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleMinAgeSave}
                disabled={minAgeSaving}
              >
                {minAgeSaving ? 'Salvando...' : 'Salvar idade'}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Crianças abaixo desta idade não são elegíveis para a sacolinha. A idade é calculada em
              01/03 do ano corrente (mesma referência das salas). 0 = sem limite de idade. Padrão:
              0.
            </p>
          </div>
        </div>
        <div className="space-y-3">
          <Label className="text-[11px] font-semibold text-muted-foreground uppercase">
            <Percent className="mr-1 inline h-3 w-3" aria-hidden="true" />
            Papéis liberados
          </Label>
          {FESTA_NATAL_ROLE_OPTIONS.map((option) => {
            const isAdmin = option.value === 'admin'
            const checked = isAdmin || (roles ?? []).includes(option.value)
            const id = `festa-natal-role-${option.value}`
            return (
              <div key={option.value} className="flex items-start gap-3">
                <Checkbox
                  id={id}
                  checked={checked}
                  disabled={isAdmin || roles === null}
                  onCheckedChange={(value) => handleToggle(option.value, value === true)}
                  className="mt-0.5"
                />
                <Label htmlFor={id} className="text-sm leading-snug">
                  {option.label}
                  {isAdmin && (
                    <span className="block text-xs text-muted-foreground">
                      Sempre liberado (não pode ser desmarcado)
                    </span>
                  )}
                </Label>
              </div>
            )
          })}
        </div>
      </CardContent>
    </Card>
  )
}
