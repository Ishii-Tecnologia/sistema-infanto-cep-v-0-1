import { useEffect, useState } from 'react'
import { Gift } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { DatePickerBR } from '@/components/DatePickerBR'
import { settingsService } from '@/services/settings'
import { useToast } from '@/hooks/use-toast'
import { getErrorMessage } from '@/lib/pocketbase/errors'
import { formatDate } from '@/lib/academic'
import {
  FESTA_NATAL_DATE_KEY,
  fetchFestaNatalDate,
  getFirstSundayOfDecember,
  normalizeFestaNatalDate,
  notifyFestaNatalDateChanged,
} from '@/hooks/useFestaNatalDate'
import { schoolYearService } from '@/services/schoolYear'

/**
 * Seção de Configurações > Parâmetros: data da Festa de Natal do ano letivo
 * ativo. Sem configuração gravada, o campo exibe (e o Calendário usa) o
 * primeiro domingo de dezembro do ano ativo — default calculado dinamicamente,
 * nunca persistido como data fixa.
 */
export function FestaNatalDateSettings() {
  const { toast } = useToast()
  const [dateInput, setDateInput] = useState('')
  const [isDefault, setIsDefault] = useState(true)
  const [activeYear, setActiveYear] = useState(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    fetchFestaNatalDate()
      .then((res) => {
        if (!active) return
        setDateInput(res.date)
        setIsDefault(res.isDefault)
      })
      .catch((err) => {
        // Falha de leitura (rede/sessão): nunca mostrar o default como se a
        // configuração salva tivesse sumido — avisa e mantém o campo vazio.
        if (active) {
          setDateInput('')
          toast({
            title: 'Sistema Infanto-CEP',
            description: `Não foi possível carregar a data salva: ${getErrorMessage(err)}`,
            variant: 'destructive',
          })
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    schoolYearService
      .getActive()
      .then((ano) => {
        if (active) setActiveYear(ano?.ano ?? 0)
      })
      .catch(() => {
        if (active) setActiveYear(0)
      })
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Persiste a data escolhida em system_settings (chave festa_natal_date). */
  const handleSave = async () => {
    const normalized = normalizeFestaNatalDate(dateInput)
    if (!normalized) {
      toast({
        title: 'Sistema Infanto-CEP',
        description: 'Informe a data da Festa de Natal antes de salvar.',
        variant: 'destructive',
      })
      return
    }
    setSaving(true)
    try {
      await settingsService.updateSetting(
        FESTA_NATAL_DATE_KEY,
        normalized,
        'Data da Festa de Natal do ano letivo ativo (aparece ao final da lista de sábados do Calendário)',
      )
      // O campo passa a refletir EXATAMENTE o que foi gravado (normalizado),
      // não o texto digitado — prova visual do valor que chegou ao banco.
      const saved = await fetchFestaNatalDate()
      setDateInput(saved.isDefault ? '' : saved.date)
      setIsDefault(saved.isDefault)
      // Revalida o cartão da Festa de Natal no Calendário (se montado).
      notifyFestaNatalDateChanged()
      toast({
        title: 'Sistema Infanto-CEP',
        description: `Data da Festa de Natal salva: ${formatDate(normalized)}.`,
      })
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

  /** Limpa a configuração gravada: volta a usar o default dinâmico. */
  const handleRestoreDefault = async () => {
    setSaving(true)
    try {
      await settingsService.updateSetting(FESTA_NATAL_DATE_KEY, '', '')
      const fallbackYear = activeYear || new Date().getFullYear()
      setDateInput(getFirstSundayOfDecember(fallbackYear))
      setIsDefault(true)
      // Revalida o cartão da Festa de Natal no Calendário (se montado).
      notifyFestaNatalDateChanged()
      toast({
        title: 'Sistema Infanto-CEP',
        description: `Configuração removida — usando o primeiro domingo de dezembro de ${fallbackYear} como default.`,
      })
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

  const effectiveYear = activeYear || new Date().getFullYear()

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Gift className="h-4 w-4 text-rose-600" />
          Festa de Natal — Data
        </CardTitle>
        <CardDescription>
          Data da Festa de Natal do ano letivo {effectiveYear || 'ativo'}. Aparece ao final da lista
          de sábados do Calendário, apenas como informação (não é aula).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="festa-natal-date">Data da Festa de Natal</Label>
            {dateInput && (
              <span className="text-[10px] text-indigo-600 font-mono font-medium">
                {formatDate(dateInput)}
              </span>
            )}
          </div>
          <DatePickerBR
            value={dateInput}
            onChange={(val) => setDateInput(val)}
            disabled={loading || saving}
          />
          {isDefault && !loading && (
            <p className="text-xs text-muted-foreground">
              Default: primeiro domingo de dezembro de {effectiveYear} (configuração não gravada —
              qualquer data salva aqui passa a valer para o ano).
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            onClick={handleSave}
            disabled={saving || loading}
            className="bg-orange-200 text-orange-900 hover:bg-orange-300 border border-orange-300"
          >
            {saving ? 'Salvando...' : 'Salvar data'}
          </Button>
          {!isDefault && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleRestoreDefault}
              disabled={saving || loading}
            >
              Voltar ao default
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
