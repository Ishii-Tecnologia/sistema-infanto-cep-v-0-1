import { useEffect, useId, useState } from 'react'
import { CalendarClock, Loader2, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useToast } from '@/hooks/use-toast'
import { getErrorMessage } from '@/lib/pocketbase/errors'
import {
  PURGE_DEFAULT_MONTHS_OLD,
  bookLoanPurgeService,
  PurgeMovimentacoesCountResponse,
} from '@/services/bookLoanPurge'

const PERIODO_OPTIONS = [
  { value: 12, label: '12 meses (1 ano)' },
  { value: 24, label: '24 meses (2 anos)' },
  { value: 36, label: '36 meses (3 anos)' },
  { value: 60, label: '60 meses (5 anos)' },
]

const ZERO_COUNT: PurgeMovimentacoesCountResponse = {
  success: true,
  bookCount: 0,
  didacticCount: 0,
  total: 0,
  monthsOld: PURGE_DEFAULT_MONTHS_OLD,
  cutoffDate: '',
}

/**
 * Seção "Expurgo de Movimentações de Livros" — exclusiva de ADMIN.
 * Contagem antes de executar, confirmação explícita e resultado com
 * quantos registros foram efetivamente removidos. O bloqueio também é
 * validado no servidor (rota pb_hook só responde a role = 'admin').
 */
export default function BookLoanPurgeSection() {
  const { toast } = useToast()
  const selectId = useId()

  const [monthsOld, setMonthsOld] = useState<number>(PURGE_DEFAULT_MONTHS_OLD)
  const [counting, setCounting] = useState(false)
  const [count, setCount] = useState<PurgeMovimentacoesCountResponse>(ZERO_COUNT)
  const [countLoaded, setCountLoaded] = useState(false)

  const [confirmOpen, setConfirmOpen] = useState(false)
  const [confirmText, setConfirmText] = useState('')
  const [purging, setPurging] = useState(false)

  useEffect(() => {
    let cancelled = false
    setCounting(true)
    setCountLoaded(false)
    bookLoanPurgeService
      .countOldReturnedLoans(monthsOld)
      .then((res) => {
        if (cancelled) return
        setCount(res)
        setCountLoaded(true)
      })
      .catch((err) => {
        if (cancelled) return
        setCount(ZERO_COUNT)
        setCountLoaded(true)
        toast({
          title: 'Erro ao contar movimentações',
          description: getErrorMessage(err),
          variant: 'destructive',
        })
      })
      .finally(() => {
        if (!cancelled) setCounting(false)
      })
    return () => {
      cancelled = true
    }
  }, [monthsOld, toast])

  const handlePurge = async () => {
    setPurging(true)
    try {
      const res = await bookLoanPurgeService.purgeOldReturnedLoans(monthsOld)
      toast({
        title: 'Expurgo concluído',
        description: res.message,
      })
      setConfirmOpen(false)
      setConfirmText('')
      // Recarrega a contagem após o expurgo
      const refreshed = await bookLoanPurgeService.countOldReturnedLoans(monthsOld)
      setCount(refreshed)
    } catch (err) {
      toast({
        title: 'Erro ao executar expurgo',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setPurging(false)
    }
  }

  const canConfirm = confirmText.trim().toUpperCase() === 'EXPURGAR'

  return (
    <Card className="border-red-200 dark:border-red-900/50">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Trash2 className="h-5 w-5 text-red-600" aria-hidden="true" />
          Expurgo de Movimentações de Livros
        </CardTitle>
        <CardDescription>
          Remove permanentemente empréstimos <strong>devolvidos</strong> mais antigos que o período
          escolhido, na Biblioteca Infantil e na Biblioteca Didática. Empréstimos ativos ou
          atrasados nunca são removidos. A operação é irreversível e fica registrada nos Logs de
          Exclusão.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor={selectId}>Período de expurgo</Label>
          <p className="text-[11px] text-muted-foreground">
            Serão expurgadas apenas movimentações devolvidas antes de:{' '}
            <strong>{count.cutoffDate || '—'}</strong>
          </p>
          <select
            id={selectId}
            value={monthsOld}
            onChange={(e) => setMonthsOld(Number(e.target.value))}
            className="max-w-xs w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {PERIODO_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                Devolvidos há mais de {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="rounded-md border bg-slate-50 dark:bg-slate-900/50 p-3 text-sm space-y-1">
          {counting || !countLoaded ? (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Calculando contagem…
            </p>
          ) : (
            <>
              <p>
                Biblioteca Infantil (empréstimos devolvidos no período):{' '}
                <strong>{count.bookCount}</strong>
              </p>
              <p>
                Biblioteca Didática (empréstimos devolvidos no período):{' '}
                <strong>{count.didacticCount}</strong>
              </p>
              <p className="font-semibold">
                Total a ser removido: <strong>{count.total}</strong>
              </p>
            </>
          )}
        </div>

        <Button
          variant="destructive"
          onClick={() => {
            setConfirmText('')
            setConfirmOpen(true)
          }}
          disabled={counting || purging}
          className="gap-2"
        >
          <CalendarClock className="h-4 w-4" aria-hidden="true" />
          Expurgar movimentações antigas
        </Button>

        {/* Confirmação explícita */}
        <Dialog open={confirmOpen} onOpenChange={(open) => !purging && setConfirmOpen(open)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Trash2 className="h-5 w-5 text-red-600" aria-hidden="true" />
                Confirmar expurgo permanente
              </DialogTitle>
              <DialogDescription>
                Esta operação é <strong>irreversível</strong>: {count.total} movimentação(ões)
                devolvida(s) há mais de {monthsOld} mês(es) serão removidas permanentemente do
                Sistema Infanto-CEP ({count.bookCount} da Biblioteca Infantil e{' '}
                {count.didacticCount} da Biblioteca Didática).
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5 py-1">
              <Label htmlFor="purge-confirm-input">
                Para confirmar, digite <strong>EXPURGAR</strong> abaixo
              </Label>
              <Input
                id="purge-confirm-input"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="EXPURGAR"
                autoComplete="off"
                disabled={purging}
              />
            </div>
            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={purging}>
                Cancelar
              </Button>
              <Button variant="destructive" onClick={handlePurge} disabled={!canConfirm || purging}>
                {purging && <Loader2 className="h-4 w-4 mr-1 animate-spin" aria-hidden="true" />}
                {purging ? 'Expurgando…' : 'Expurgar agora'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  )
}
