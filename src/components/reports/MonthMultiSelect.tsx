import React from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'
import { Cake, ChevronDown, X } from 'lucide-react'

interface MonthMultiSelectProps {
  id?: string
  months: { value: number; label: string }[]
  selected: number[]
  onChange: (months: number[]) => void
}

/**
 * Dropdown de seleção múltipla de meses com checkbox.
 * Nenhum mês marcado = todos os meses (ano completo).
 */
export function MonthMultiSelect({ id, months, selected, onChange }: MonthMultiSelectProps) {
  const allSelected = selected.length === 0
  const sorted = React.useMemo(() => [...selected].sort((a, b) => a - b), [selected])

  const labelOf = (n: number) => months.find((m) => m.value === n)?.label ?? String(n)

  const fullSummary = allSelected ? 'Todos os meses' : sorted.map(labelOf).join(', ')

  // Gatilho fechado resume a seleção: até 2 meses por extenso, depois "+N"
  const triggerText = allSelected
    ? fullSummary
    : sorted.length <= 2
      ? fullSummary
      : `${sorted.slice(0, 2).map(labelOf).join(', ')} +${sorted.length - 2}`

  const toggleMonth = (n: number) => {
    onChange(selected.includes(n) ? selected.filter((x) => x !== n) : [...selected, n])
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          title={fullSummary}
          aria-label={`Mês do Aniversário: ${fullSummary}`}
          className="h-9 w-full justify-between gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200"
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <Cake className="h-3.5 w-3.5 text-pink-600 shrink-0" aria-hidden="true" />
            <span className="truncate">{triggerText}</span>
          </span>
          <ChevronDown className="h-4 w-4 opacity-50 shrink-0" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          Marque os meses desejados
        </DropdownMenuLabel>
        <div className="max-h-64 overflow-y-auto">
          {months.map((m) => (
            <DropdownMenuCheckboxItem
              key={m.value}
              checked={selected.includes(m.value)}
              onCheckedChange={() => toggleMonth(m.value)}
              // impede o fechamento do menu ao marcar/desmarcar
              onSelect={(e) => e.preventDefault()}
              className="text-xs"
            >
              {m.label}
            </DropdownMenuCheckboxItem>
          ))}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => onChange([])}
          disabled={allSelected}
          className="text-xs font-bold text-fuchsia-700 focus:text-fuchsia-800 dark:text-fuchsia-400 dark:focus:text-fuchsia-300"
        >
          <X className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
          Limpar seleção (ano completo)
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
