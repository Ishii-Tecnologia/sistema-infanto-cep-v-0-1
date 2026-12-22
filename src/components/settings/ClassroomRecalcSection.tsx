import { useState } from 'react'
import { Calculator, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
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
import { formatClassroomAgeRange } from '@/lib/academic'
import { ClassroomRecalcResponse, recalcularSalasPorIdade } from '@/services/classroomRecalc'

/**
 * Seção "Recálculo de Salas por Idade" — exclusiva de ADMIN.
 * Rodo a mesma regra da migração 0058 (idade na data de corte 01/03 do ano
 * letivo ativo), lendo o ano e as faixas etárias dinamicamente. Idempotente:
 * o servidor só grava onde a sala gravada difere da classificação. A permissão
 * também é validada no servidor (rota pb_hook só responde a role = 'admin').
 */
export default function ClassroomRecalcSection() {
  const { toast } = useToast()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [recalculating, setRecalculating] = useState(false)
  const [result, setResult] = useState<ClassroomRecalcResponse | null>(null)

  const handleRecalc = async () => {
    setRecalculating(true)
    try {
      const res = await recalcularSalasPorIdade()
      setResult(res)
      setConfirmOpen(false)
      toast({
        title: 'Recálculo de salas concluído',
        description: res.message,
      })
    } catch (err) {
      toast({
        title: 'Erro ao recalcular as salas',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setRecalculating(false)
    }
  }

  const summary = result
    ? [
        `${result.scanned} criança(s) ativa(s) varrida(s) no corte 01/03/${result.cutoffYear}`,
        `${result.changed} sala(s) atualizada(s)`,
        `${result.alreadyOk} já correta(s)`,
        result.skippedNoBirth > 0
          ? `${result.skippedNoBirth} sem data de nascimento (não tocada(s))`
          : null,
        Object.keys(result.perTarget).length > 0
          ? 'Destino: ' +
            Object.entries(result.perTarget)
              .map(([sala, qtd]) => `${qtd} para a Sala ${sala}`)
              .join(', ')
          : 'Nenhuma criança mudou de sala',
      ].filter(Boolean)
    : []

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base font-bold flex items-center gap-2">
          <Calculator className="h-4 w-4 text-indigo-600" />
          Recálculo de Salas por Idade
        </CardTitle>
        <CardDescription className="text-xs">
          Recalcula a sala de TODAS as crianças ativas usando a idade na data de corte (01/03) do
          ano letivo ATIVO e as faixas etárias vigentes. Idempotente: só grava onde a sala gravada
          difere da classificação. Menores que a Idade Mín. da primeira sala ("Pré-Selecionadas")
          ficam gravados nela.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        <Button
          onClick={() => setConfirmOpen(true)}
          disabled={recalculating}
          className="w-full bg-indigo-600 hover:bg-indigo-700 text-white"
        >
          {recalculating ? (
            <>
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              Recalculando...
            </>
          ) : (
            <>
              <RefreshCw className="h-4 w-4 mr-2" />
              Recalcular Salas pela Idade (Ano Letivo Ativo)
            </>
          )}
        </Button>

        {result && (
          <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900 border text-[11px] space-y-1">
            <p className="font-bold text-slate-800 dark:text-slate-200">
              Resumo do último recálculo
            </p>
            <ul className="list-disc list-inside space-y-0.5 text-muted-foreground">
              {summary.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p className="text-muted-foreground">
              Faixas usadas:{' '}
              {result.rooms
                .map((r) => `Sala ${r.id} (${formatClassroomAgeRange(r.minAge, r.maxAge)})`)
                .join(', ')}
            </p>
          </div>
        )}
      </CardContent>

      <Dialog open={confirmOpen} onOpenChange={(open) => !recalculating && setConfirmOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Recalcular salas pela idade?</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                <p>
                  A sala gravada no cadastro de cada criança será atualizada pela classificação por
                  idade na data de corte de 01/03 do ano letivo ATIVO, usando as faixas etárias
                  vigentes das salas.
                </p>
                <p>
                  Crianças sem data de nascimento não são alteradas. O recálculo é idempotente:
                  apenas registros em desacordo com a regra são gravados. A operação afeta todas as
                  famílias e relatórios agrupados por sala.
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setConfirmOpen(false)}
              disabled={recalculating}
            >
              Cancelar
            </Button>
            <Button onClick={handleRecalc} disabled={recalculating}>
              {recalculating ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Recalculando...
                </>
              ) : (
                'Recalcular agora'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
