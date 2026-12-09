import { useEffect, useRef, useState } from 'react'
import { FileCheck2, FolderOpen, LoaderCircle } from 'lucide-react'
import { invoke } from '../../bridge/index'
import { HeaderActions } from '../../components/layout/HeaderActionsContext'
import { PageShell } from '../../components/layout/PageShell'
import { cn } from '../../components/layout/utils'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card, CardContent } from '../../components/ui/card'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { Separator } from '../../components/ui/separator'

interface Audit {
  auditId: string
  workspace: { rootPath: string; workbookPath: string; year: number; month: number }
  issues: { severity: string; sheet: string; location: string; message: string; canAutoFix: boolean }[]
  sheetCount: number; repaired: boolean; canExport: boolean
}
interface Output { outputFolder: string; files: string[] }
interface Repair { backupPath: string; changedCells: number; changedRows: number }
type Action = 'audit' | 'repair' | 'export' | 'pickFolder' | 'openOutput'
const labels = { audit: '正在检查', repair: '正在备份修复并复查', export: '正在导出', openOutput: '正在打开目录' }
const fileName = (path: string) => path.split(/[\\/]/).pop()

export function PlanPdfPage() {
  const [path, setPath] = useState('')
  const [audit, setAudit] = useState<Audit>()
  const [repair, setRepair] = useState<Repair>()
  const [output, setOutput] = useState<Output>()
  const [busy, setBusy] = useState<Action>()
  const [confirm, setConfirm] = useState<'repair' | 'export'>()
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('全部')
  const [progress, setProgress] = useState<{ current: number; total: number; name: string }>()
  const locked = useRef(false)
  const version = useRef(0)
  useEffect(() => () => { version.current++ }, [])
  const errors = audit?.issues.filter(issue => issue.severity === '错误').length || 0
  const warnings = audit?.issues.filter(issue => issue.severity === '警告').length || 0
  const canRepair = audit?.issues.some(issue => issue.canAutoFix) || false

  function changePath(value: string) {
    if (locked.current) return
    setPath(value); setAudit(undefined); setOutput(undefined); setRepair(undefined); setError(''); setProgress(undefined); setFilter('全部')
  }

  async function execute(action: Action) {
    if (locked.current || (action === 'audit' && !path.trim())) return
    if (['repair', 'export', 'openOutput'].includes(action) && !audit) return
    const current = ++version.current
    locked.current = true; setBusy(action); setError(''); setConfirm(undefined)
    if (action === 'audit') { setAudit(undefined); setRepair(undefined); setFilter('全部') }
    if (action === 'repair') { setAudit(value => value && { ...value, repaired: false, canExport: false }); setRepair(undefined) }
    if (['audit', 'repair', 'export'].includes(action)) { setOutput(undefined); setProgress(undefined) }
    try {
      if (action === 'pickFolder') {
        const next = await invoke<{ path?: string }>('plan.pickFolder', { path: path.trim() }, 10 * 60 * 1000)
        if (current !== version.current) return
        if (next.path) { locked.current = false; changePath(next.path); locked.current = true }
      } else {
        const next = await invoke<Audit | Output | { audit: Audit; repair: Repair }>(`plan.${action}`, { path: path.trim(), auditId: audit?.auditId, confirmed: action === 'repair' || action === 'export' }, 30 * 60 * 1000, value => {
          if (current === version.current && locked.current) setProgress(value as typeof progress)
        })
        if (current !== version.current) return
        if (action === 'audit') setAudit(next as Audit)
        if (action === 'repair') { const result = next as { audit: Audit; repair: Repair }; setAudit(result.audit); setRepair(result.repair) }
        if (action === 'export') setOutput(next as Output)
      }
    } catch (error) {
      if (current === version.current) {
        setError(error instanceof Error ? error.message : String(error))
        if (action === 'repair' || action === 'export') setAudit(value => value && { ...value, canExport: false, repaired: false })
      }
    } finally { if (current === version.current) { locked.current = false; setBusy(undefined); setProgress(undefined) } }
  }

  const status = busy && busy !== 'pickFolder' ? labels[busy] : output ? '候选 PDF 已生成' : !audit ? '等待检查' : errors ? '存在待处理错误' : audit.canExport ? '可以导出' : '检查完成，待修复'
  const filteredIssues = audit?.issues.filter(issue => filter === '全部' || issue.severity === filter) ?? []

  return <PageShell data-shadcn-surface="">
    <HeaderActions>
      <Badge variant="secondary" className="font-normal tabular-nums">{status}</Badge>
    </HeaderActions>

    <Card className="gap-0 border-border/80 py-0 shadow-xs">
      <CardContent className="space-y-4 p-6">
        <div className="grid min-w-0 gap-2">
          <Label htmlFor="plan-folder">月度目录</Label>
          <div className="flex min-w-0 flex-wrap gap-2">
            <Input
              id="plan-folder"
              value={path}
              disabled={!!busy}
              placeholder="选择包含一二三级计划的月份目录"
              onChange={event => changePath(event.target.value)}
              className="min-w-[220px] flex-1"
            />
            <Button variant="outline" disabled={!!busy} onClick={() => void execute('pickFolder')}>
              <FolderOpen className="size-4" />选择目录
            </Button>
            <Button disabled={!!busy || !path.trim()} onClick={() => void execute('audit')}>
              {audit ? '重新检查' : '检查计划'}
            </Button>
          </div>
        </div>
        {error && <Alert variant="destructive" role="alert"><AlertDescription className="whitespace-pre-line">{error}</AlertDescription></Alert>}
        {busy && busy !== 'pickFolder' && (
          <div className="space-y-2 border-t border-border/80 pt-3 text-sm" role="status">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />{labels[busy]}</span>
              {busy === 'export' && progress && <span className="text-xs text-muted-foreground tabular-nums">{progress.current} / {progress.total} · {progress.name}</span>}
            </div>
            {busy === 'export' && progress && <progress aria-label="PDF 导出进度" className="h-2 w-full overflow-hidden rounded-full accent-primary" max={progress.total || 11} value={progress.current} />}
          </div>
        )}
      </CardContent>
    </Card>

    <Card className="@container/plan gap-0 overflow-hidden border-border/80 py-0 shadow-xs">
      <CardContent className="grid min-w-0 px-0 @min-[880px]/plan:grid-cols-[minmax(0,3fr)_auto_minmax(0,2fr)]">
        <section className="flex min-w-0 flex-col gap-4 p-6">
          <div className="flex items-center justify-between gap-2 border-b border-border/80 pb-3">
            <h2 className="text-[15px] font-semibold leading-snug">检查结果</h2>
            {audit && <Badge variant="secondary" className="font-normal tabular-nums">{audit.sheetCount} 个工作表</Badge>}
          </div>
          {audit ? <>
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <strong className="font-semibold tabular-nums">{audit.workspace.year} 年 {audit.workspace.month} 月计划</strong>
              <span className="text-xs text-muted-foreground">{fileName(audit.workspace.workbookPath)}</span>
            </div>
            <div className="flex flex-wrap gap-2" aria-label="问题筛选">
              {['全部', '错误', '警告'].map(value => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={filter === value ? 'secondary' : 'outline'}
                  aria-pressed={filter === value}
                  className="tabular-nums"
                  onClick={() => setFilter(value)}
                >
                  {value} <span className="ml-1 text-muted-foreground">{value === '全部' ? audit.issues.length : value === '错误' ? errors : warnings}</span>
                </Button>
              ))}
            </div>
            <div className="max-h-72 overflow-y-auto rounded-lg border border-border/80 divide-y divide-border/80">
              {filteredIssues.map((issue, index) => (
                <article key={index} className="space-y-1 px-4 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant="outline"
                      className={cn(
                        'font-normal',
                        issue.severity === '错误'
                          ? 'border-destructive/30 bg-destructive/12 text-destructive'
                          : 'border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300',
                      )}
                    >
                      {issue.severity}
                    </Badge>
                    <strong className="font-medium tabular-nums">{issue.sheet}{issue.location && ` · ${issue.location}`}</strong>
                    <span className="ml-auto text-xs text-muted-foreground">{issue.canAutoFix ? '可自动修复' : '需手动处理'}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">{issue.message}</p>
                </article>
              ))}
              {!filteredIssues.length && (
                <p className="px-4 py-6 text-center text-sm text-muted-foreground">{audit.issues.length ? `没有${filter}` : '未发现检查问题'}</p>
              )}
            </div>
            <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-border/80 pt-3">
              <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                {errors ? '时间等业务错误必须在 Excel 中手动处理，再重新检查；格式警告可单独修复。' : audit.canExport ? '检查通过，可以导出候选 PDF。' : '格式警告必须修复并复查通过后才能导出。'}
              </span>
              <Button variant="outline" disabled={!!busy || !canRepair} onClick={() => setConfirm('repair')}>
                {audit.repaired ? '再次修复' : '备份并修复'}
              </Button>
            </div>
            {repair && (
              <details className="border-t border-border/80 pt-3 text-xs text-muted-foreground">
                <summary className="cursor-pointer font-medium text-foreground">备份与修复明细</summary>
                <div className="mt-2 space-y-1 tabular-nums">
                  <p>已调整 {repair.changedCells} 个单元格、{repair.changedRows} 行。</p>
                  <p className="break-all">备份：{repair.backupPath}</p>
                </div>
              </details>
            )}
          </> : busy === 'audit' ? (
            <p role="status" className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />正在检查计划…</p>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-10 text-center">
              <FileCheck2 className="size-6 text-muted-foreground" />
              <strong className="text-sm font-medium">尚未检查计划</strong>
              <p className="text-xs text-muted-foreground">选择月度目录后，查看需要处理的问题。</p>
            </div>
          )}
        </section>

        <Separator className="@min-[880px]/plan:hidden" />
        <Separator orientation="vertical" className="hidden self-stretch @min-[880px]/plan:block" />

        <section className="flex min-w-0 flex-col gap-4 p-6">
          <div className="flex items-center justify-between gap-2 border-b border-border/80 pb-3">
            <h2 className="text-[15px] font-semibold leading-snug">导出结果</h2>
            {output && <Badge variant="secondary" className="font-normal tabular-nums">{output.files.length} 份 PDF</Badge>}
          </div>
          {output ? <>
            <div className="max-h-64 divide-y divide-border/80 overflow-y-auto rounded-lg border border-border/80 text-sm">
              {output.files.map(file => <p key={file} className="truncate px-3.5 py-2">{fileName(file)}</p>)}
            </div>
            <div className="space-y-2">
              <div className="space-y-1">
                <span className="text-xs font-medium text-muted-foreground">文件位置</span>
                <p className="break-all text-xs text-muted-foreground tabular-nums">{output.outputFolder}</p>
              </div>
              <Button variant="outline" disabled={!!busy} onClick={() => void execute('openOutput')}>
                <FolderOpen className="size-4" />打开输出目录
              </Button>
            </div>
          </> : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-10 text-center">
              {busy === 'export' ? <LoaderCircle className="size-6 animate-spin text-muted-foreground" /> : <FileCheck2 className="size-6 text-muted-foreground" />}
              <strong className="text-sm font-medium">{busy === 'export' ? '正在生成候选 PDF' : '尚未导出'}</strong>
              <p className="text-xs text-muted-foreground">处理全部错误和警告后，在当前月度目录的“生产助手预览”文件夹生成 11 份候选 PDF。</p>
            </div>
          )}
          <div className="mt-auto flex justify-end border-t border-border/80 pt-3">
            <Button disabled={!!busy || !audit?.canExport} onClick={() => setConfirm('export')}>
              {output ? '重新导出 PDF' : '导出 PDF'}
            </Button>
          </div>
        </section>
      </CardContent>
    </Card>

    <Dialog open={!!confirm} onOpenChange={open => { if (!open) setConfirm(undefined) }}>
      <DialogContent aria-modal="true" closeLabel="关闭确认" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{confirm === 'repair' ? '确认备份并修复' : '确认导出 PDF'}</DialogTitle>
          <DialogDescription>
            {confirm === 'repair'
              ? '将先备份 Excel，再清除发运计划中的纯空行、修复格式和序号，并自动复查。其他计划的间隔行和合并标题保留；日期和时间需在 Excel 中手动处理。'
              : '将在当前月度目录的“生产助手预览”文件夹生成 11 份候选 PDF，不修改 Excel。'}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" autoFocus>取消</Button>
          </DialogClose>
          <Button onClick={() => confirm && void execute(confirm)}>
            {confirm === 'repair' ? '备份并修复' : '确认导出'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </PageShell>
}
