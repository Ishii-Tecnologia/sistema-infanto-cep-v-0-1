import { useMemo, useState } from 'react'
import { BookOpen, ClipboardList, Printer, Users } from 'lucide-react'
import { BookLoan, Child, ClassroomId, CLASSROOMS } from '@/types'
import { formatDate } from '@/lib/academic'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { isLoanPending } from '@/services/library'

const CLASSROOM_LABELS: Record<string, string> = CLASSROOMS.reduce(
  (acc, c) => ({ ...acc, [c.id]: c.name }),
  {},
)

export function classroomName(classroom?: ClassroomId | string): string {
  if (!classroom) return '—'
  return CLASSROOM_LABELS[classroom] || String(classroom)
}

interface LoanReportsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  loans: BookLoan[]
  booksTitleById: Record<string, string>
  children: Child[]
}

type SituacaoFiltro = 'todos' | 'emprestados' | 'devolvidos'

export default function LoanReportsDialog({
  open,
  onOpenChange,
  loans,
  booksTitleById,
  children,
}: LoanReportsDialogProps) {
  const [tab, setTab] = useState<'livros' | 'criancas'>('livros')
  const [situacao, setSituacao] = useState<SituacaoFiltro>('todos')
  const [buscaLivros, setBuscaLivros] = useState('')
  const [buscaCriancas, setBuscaCriancas] = useState('')

  const childById = useMemo(() => new Map(children.map((c) => [c.id, c])), [children])

  // Empréstimos resolvidos: livro, criança e sala resolvidos em memória ou via snapshot permanente.
  const resolved = useMemo(() => {
    return loans.map((l) => {
      const copy: any = (l as any).expand?.copy_id
      const bookId: string | undefined = copy?.book_id
      const liveBookTitle = bookId ? booksTitleById[bookId] : undefined
      const isBookDeleted = !liveBookTitle && (!copy || !bookId)
      const rawBookTitle = liveBookTitle || l.book_title || 'Livro'
      const bookTitle = isBookDeleted ? `${rawBookTitle} (excluído)` : rawBookTitle

      const childId: string | undefined = (l as any).child_id
      const liveChild = childId ? childById.get(childId) : undefined
      const isChildDeleted = !liveChild
      const rawChildName = liveChild?.name || l.child_name || 'Criança'
      const childName = isChildDeleted ? `${rawChildName} (excluído)` : rawChildName
      const classroom = liveChild?.classroom || l.classroom

      return {
        loan: l,
        childId: childId || `deleted:${l.id}`,
        isChildDeleted,
        bookId: bookId || `deleted:${rawBookTitle}`,
        isBookDeleted,
        rawBookTitle,
        rawChildName,
        bookTitle,
        childName,
        classroom,
        pendente: isLoanPending(l),
      }
    })
  }, [loans, booksTitleById, childById])

  const counts = useMemo(
    () => ({
      todos: resolved.length,
      emprestados: resolved.filter((r) => r.pendente).length,
      devolvidos: resolved.filter((r) => !r.pendente).length,
    }),
    [resolved],
  )

  const filteredBySituacao = useMemo(
    () =>
      resolved.filter((r) =>
        situacao === 'todos' ? true : situacao === 'emprestados' ? r.pendente : !r.pendente,
      ),
    [resolved, situacao],
  )

  // ===== Relatório 1: por livro =====
  const bookRows = useMemo(() => {
    const busca = buscaLivros.trim().toLowerCase()
    const byBook = new Map<
      string,
      {
        key: string
        title: string
        isDeleted: boolean
        total: number
        emprestados: number
        devolvidos: number
        loans: typeof resolved
      }
    >()
    for (const r of filteredBySituacao) {
      const groupKey = r.bookId
      let entry = byBook.get(groupKey)
      if (!entry) {
        entry = {
          key: groupKey,
          title: r.bookTitle,
          isDeleted: r.isBookDeleted,
          total: 0,
          emprestados: 0,
          devolvidos: 0,
          loans: [],
        }
        byBook.set(groupKey, entry)
      }
      entry.total++
      if (r.pendente) entry.emprestados++
      else entry.devolvidos++
      entry.loans.push(r)
    }
    return Array.from(byBook.values())
      .filter((e) => !busca || e.title.toLowerCase().includes(busca))
      .sort((a, b) => b.total - a.total || a.title.localeCompare(b.title))
  }, [filteredBySituacao, buscaLivros])

  // ===== Relatório 2: por criança =====
  const childRows = useMemo(() => {
    const busca = buscaCriancas.trim().toLowerCase()
    const byChild = new Map<
      string,
      {
        key: string
        name: string
        isDeleted: boolean
        classroom?: string
        total: number
        pendentes: number
        loans: typeof resolved
      }
    >()
    for (const r of resolved) {
      const groupKey = r.childId
      let entry = byChild.get(groupKey)
      if (!entry) {
        entry = {
          key: groupKey,
          name: r.childName,
          isDeleted: r.isChildDeleted,
          classroom: r.classroom,
          total: 0,
          pendentes: 0,
          loans: [],
        }
        byChild.set(groupKey, entry)
      }
      entry.total++
      if (r.pendente) entry.pendentes++
      entry.loans.push(r)
    }
    return Array.from(byChild.values())
      .filter((e) => !busca || e.name.toLowerCase().includes(busca))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [resolved, buscaCriancas, childById])

  const handlePrint = () => window.print()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[90dvh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ClipboardList className="h-5 w-5 text-indigo-600" /> Relatórios da Biblioteca
          </DialogTitle>
          <DialogDescription className="text-xs">
            Movimentação de empréstimos do acervo e histórico por criança, considerando o escopo da
            sua sala.
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as 'livros' | 'criancas')}
          className="flex flex-col flex-1 min-h-0 gap-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <TabsList className="grid grid-cols-2 w-full sm:w-96">
              <TabsTrigger value="livros" className="gap-1.5">
                <BookOpen className="h-4 w-4" /> Por Livro
              </TabsTrigger>
              <TabsTrigger value="criancas" className="gap-1.5">
                <Users className="h-4 w-4" /> Por Criança
              </TabsTrigger>
            </TabsList>
            <Button variant="outline" size="sm" onClick={handlePrint} className="gap-1.5">
              <Printer className="h-4 w-4" /> Imprimir
            </Button>
          </div>

          {/* ===== ABA: POR LIVRO ===== */}
          <TabsContent
            value="livros"
            className="space-y-3 min-h-0 flex flex-col data-[state=inactive]:hidden"
          >
            <div className="flex flex-col sm:flex-row gap-2">
              <Input
                placeholder="Buscar livro por título..."
                value={buscaLivros}
                onChange={(e) => setBuscaLivros(e.target.value)}
                className="text-xs"
                aria-label="Buscar livro por título"
              />
              <div className="flex gap-1.5">
                {(
                  [
                    ['todos', `Todos (${counts.todos})`],
                    ['emprestados', `Emprestados (${counts.emprestados})`],
                    ['devolvidos', `Devolvidos (${counts.devolvidos})`],
                  ] as [SituacaoFiltro, string][]
                ).map(([value, label]) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={situacao === value ? 'default' : 'outline'}
                    onClick={() => setSituacao(value)}
                    className="text-xs h-8 flex-1 sm:flex-none"
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>

            <ScrollArea className="flex-1 min-h-0 rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Livro</TableHead>
                    <TableHead className="text-xs text-center">Total</TableHead>
                    <TableHead className="text-xs text-center">Emprestados</TableHead>
                    <TableHead className="text-xs text-center">Devolvidos</TableHead>
                    <TableHead className="text-xs">Quem pegou</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {bookRows.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={5}
                        className="text-xs text-center text-muted-foreground py-8"
                      >
                        Nenhum empréstimo registrado.
                      </TableCell>
                    </TableRow>
                  ) : (
                    bookRows.map((row) => (
                      <TableRow key={row.key}>
                        <TableCell className="text-xs font-medium max-w-[220px]">
                          <span className="line-clamp-2 flex items-center gap-1.5">
                            <span>{row.title}</span>
                            {row.isDeleted && (
                              <Badge
                                variant="outline"
                                className="text-[10px] text-muted-foreground border-dashed"
                              >
                                excluído
                              </Badge>
                            )}
                          </span>
                        </TableCell>
                        <TableCell className="text-xs text-center">{row.total}</TableCell>
                        <TableCell className="text-xs text-center">
                          {row.emprestados > 0 ? (
                            <Badge className="bg-indigo-100 text-indigo-800 hover:bg-indigo-100">
                              {row.emprestados}
                            </Badge>
                          ) : (
                            <span className="text-muted-foreground">0</span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-center">
                          {row.devolvidos > 0 ? (
                            <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100">
                              {row.devolvidos}
                            </Badge>
                          ) : (
                            <span className="text-muted-foreground">0</span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground max-w-[260px]">
                          <span className="line-clamp-2">
                            {row.loans
                              .map((r) => `${r.childName} (${formatDate(r.loan.loan_date)})`)
                              .join(', ')}
                          </span>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </ScrollArea>
          </TabsContent>

          {/* ===== ABA: POR CRIANÇA ===== */}
          <TabsContent
            value="criancas"
            className="min-h-0 flex flex-col data-[state=inactive]:hidden"
          >
            <div className="space-y-3">
              <Input
                placeholder="Buscar criança por nome..."
                value={buscaCriancas}
                onChange={(e) => setBuscaCriancas(e.target.value)}
                className="text-xs"
                aria-label="Buscar criança por nome"
              />
              {childRows.length === 0 ? (
                <p className="text-xs text-center text-muted-foreground py-8">
                  Nenhuma criança com empréstimos registrados.
                </p>
              ) : (
                <div className="space-y-2">
                  {childRows.map((row) => (
                    <details
                      key={row.key}
                      className="rounded-md border bg-slate-50/60 dark:bg-slate-900/40"
                    >
                      <summary className="flex flex-wrap items-center gap-2 cursor-pointer select-none p-3 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800/60 rounded-md">
                        <span className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                          <span>{row.name}</span>
                          {row.isDeleted && (
                            <Badge
                              variant="outline"
                              className="text-[10px] text-muted-foreground border-dashed"
                            >
                              excluído
                            </Badge>
                          )}
                        </span>
                        <Badge variant="outline" className="text-[10px]">
                          {classroomName(row.classroom)}
                        </Badge>
                        <span className="ml-auto flex items-center gap-1.5">
                          <Badge className="bg-slate-100 text-slate-700 hover:bg-slate-100">
                            {row.total} {row.total === 1 ? 'livro pego' : 'livros pegos'}
                          </Badge>
                          {row.pendentes > 0 ? (
                            <Badge className="bg-indigo-100 text-indigo-800 hover:bg-indigo-100">
                              {row.pendentes} pendente{row.pendentes > 1 ? 's' : ''}
                            </Badge>
                          ) : (
                            <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100">
                              Em dia
                            </Badge>
                          )}
                        </span>
                      </summary>
                      <div className="px-3 pb-3">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead className="text-xs">Livro</TableHead>
                              <TableHead className="text-xs">Data do empréstimo</TableHead>
                              <TableHead className="text-xs">Situação</TableHead>
                              <TableHead className="text-xs">Devolução</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {row.loans.map((r) => (
                              <TableRow key={r.loan.id}>
                                <TableCell className="text-xs">{r.bookTitle}</TableCell>
                                <TableCell className="text-xs">
                                  {formatDate(r.loan.loan_date)}
                                </TableCell>
                                <TableCell className="text-xs">
                                  {r.pendente ? (
                                    <Badge className="bg-indigo-100 text-indigo-800 hover:bg-indigo-100">
                                      {r.loan.status === 'overdue' ? 'Atrasado' : 'Emprestado'}
                                    </Badge>
                                  ) : (
                                    <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100">
                                      Devolvido
                                    </Badge>
                                  )}
                                </TableCell>
                                <TableCell className="text-xs">
                                  {r.loan.return_date ? formatDate(r.loan.return_date) : '—'}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    </details>
                  ))}
                </div>
              )}
            </div>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
