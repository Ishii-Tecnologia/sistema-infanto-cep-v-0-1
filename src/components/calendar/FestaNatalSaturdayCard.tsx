import { Gift } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { formatDate } from '@/lib/academic'
import { useFestaNatalDate } from '@/hooks/useFestaNatalDate'

/**
 * Cartão INFORMATIVO da Festa de Natal — sempre o ÚLTIMO da lista de sábados
 * do Calendário (/calendario). Não é aula: não cria registro em lessons,
 * não entra em presença e não afeta a geração do calendário. A data vem de
 * system_settings (chave festa_natal_date), com default dinâmico do primeiro
 * domingo de dezembro do ano letivo ativo (hook useFestaNatalDate).
 */
export function FestaNatalSaturdayCard() {
  const { date, loading } = useFestaNatalDate()
  if (loading || !date) return null

  return (
    <div
      className="p-3 rounded-lg border text-xs bg-rose-50/50 dark:bg-rose-950/20 border-rose-200 dark:border-rose-900 transition-all cursor-default"
      aria-label={`Festa de Natal — ${formatDate(date)} (informativo, não é aula)`}
    >
      <div className="flex items-center justify-between mb-1">
        <div className="flex items-center gap-2">
          <span className="font-mono font-bold text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80 px-2 py-0.5 rounded border border-rose-200 dark:border-slate-700">
            {formatDate(date)}
          </span>
        </div>
        <Badge
          variant="outline"
          className="text-[10px] bg-rose-600 text-white border-rose-600 gap-1"
        >
          <Gift className="h-3 w-3" aria-hidden="true" />
          Festa de Natal
        </Badge>
      </div>
      <p className="font-semibold text-slate-800 dark:text-slate-200 mt-1">
        Festa de Natal — Encontro de Encerramento
      </p>
      <p className="text-[10px] text-muted-foreground italic mt-0.5">
        Data informativa para os operadores — não é aula letiva (sem chamada de presença).
        Configurável em Configurações &gt; Parâmetros.
      </p>
    </div>
  )
}
