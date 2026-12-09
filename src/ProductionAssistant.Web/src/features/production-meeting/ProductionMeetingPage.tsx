import { useEffect, useRef, useState } from 'react'
import { FileSpreadsheet, FolderOpen, LoaderCircle } from 'lucide-react'
import { invoke } from '../../bridge/index'
import { HeaderActions } from '../../components/layout/HeaderActionsContext'
import { PageShell } from '../../components/layout/PageShell'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card, CardContent } from '../../components/ui/card'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { Separator } from '../../components/ui/separator'

interface Result { resultId: string; outputPath: string; meetingDate: string; sheetNames: string[] }
const name = (path: string) => path.split(/[\\/]/).pop()

export function ProductionMeetingPage() {
  const [path, setPath] = useState('')
  const [result, setResult] = useState<Result>()
  const [busy, setBusy] = useState<'pick' | 'export' | 'open'>()
  const [error, setError] = useState('')
  const locked = useRef(false)
  const version = useRef(0)
  useEffect(() => () => { version.current++ }, [])

  function changePath(value: string) {
    if (locked.current) return
    setPath(value); setResult(undefined); setError('')
  }

  async function perform(action: 'pick' | 'export' | 'open') {
    if (locked.current || (action === 'export' && !path.trim()) || (action === 'open' && !result)) return
    locked.current = true; const current = ++version.current
    setBusy(action); setError(''); if (action === 'export') setResult(undefined)
    try {
      if (action === 'pick') {
        const file = await invoke<{ path?: string }>('meeting.pickFile', { path: path.trim() }, 600000)
        if (current === version.current && file.path) { setPath(file.path); setResult(undefined) }
      } else if (action === 'export') {
        const next = await invoke<Result>('meeting.export', { path: path.trim() }, 1800000)
        if (current === version.current) setResult(next)
      } else await invoke('meeting.openOutput', { resultId: result!.resultId })
    } catch (error) { if (current === version.current) setError(error instanceof Error ? error.message : String(error)) }
    finally { if (current === version.current) { locked.current = false; setBusy(undefined) } }
  }

  return <PageShell data-shadcn-surface="">
    <HeaderActions>
      <Badge variant="secondary" className="font-normal">{busy === 'export' ? '正在拆分' : result ? '拆分完成' : '等待拆分'}</Badge>
    </HeaderActions>

    {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}

    <Card className="@container/meeting gap-0 overflow-hidden border-border/80 py-0 shadow-xs">
      <CardContent className="grid min-w-0 px-0 @min-[820px]/meeting:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        <section className="flex min-w-0 flex-col gap-5 p-6">
          <div className="border-b border-border/80 pb-3">
            <h2 className="text-[15px] font-semibold leading-snug">源文件</h2>
          </div>
          <div className="grid min-w-0 gap-2">
            <Label htmlFor="meeting-source">生产会资料 Excel</Label>
            <div className="flex min-w-0 gap-2">
              <Input
                id="meeting-source"
                value={path}
                disabled={!!busy}
                onChange={event => changePath(event.target.value)}
                placeholder="选择 .xlsx、.xlsm 或 .xls 文件"
                className="min-w-0 flex-1"
              />
              <Button variant="outline" disabled={!!busy} onClick={() => void perform('pick')}>
                <FolderOpen className="size-4" />选择文件
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">源文件需包含一个工作表，按已发运、在制、预投三个分段拆分。</p>
          </div>
          <details className="border-t border-border/80 pt-3 text-sm text-muted-foreground">
            <summary className="cursor-pointer font-medium text-foreground">拆分规则</summary>
            <div className="mt-2 space-y-1.5 text-xs leading-relaxed">
              <p>生成包含三个独立工作表的 .xlsx，保存到源文件所在目录，保留源文件。</p>
              <p>保留原有内容、公式和布局，清除红色与绿色背景填充。宏不会保留到输出文件。</p>
            </div>
          </details>
          <div className="mt-auto flex justify-end pt-2">
            <Button disabled={!!busy || !path.trim()} onClick={() => void perform('export')}>
              {busy === 'export' && <LoaderCircle className="size-4 animate-spin" />}
              {busy === 'export' ? '正在拆分…' : result ? '重新拆分' : '开始拆分'}
            </Button>
          </div>
        </section>

        <Separator className="@min-[820px]/meeting:hidden" />
        <Separator orientation="vertical" className="hidden self-stretch @min-[820px]/meeting:block" />

        <section className="flex min-w-0 flex-col gap-5 p-6" aria-live="polite">
          <div className="flex items-center justify-between gap-2 border-b border-border/80 pb-3">
            <h2 className="text-[15px] font-semibold leading-snug">拆分结果</h2>
            {result && <Badge variant="secondary" className="font-normal tabular-nums">{result.sheetNames.length} 个工作表</Badge>}
          </div>
          {result ? <>
            <div className="flex items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                <FileSpreadsheet className="size-4" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <h3 className="truncate text-sm font-semibold">{name(result.outputPath)}</h3>
                <p className="text-xs text-muted-foreground tabular-nums">开会日期 · {result.meetingDate}</p>
              </div>
            </div>
            <ol className="divide-y divide-border/80 border-y border-border/80 text-sm">
              {result.sheetNames.map(sheet => <li key={sheet} className="py-2">{sheet}</li>)}
            </ol>
            <div className="mt-auto space-y-3">
              <div className="space-y-1">
                <span className="text-xs font-medium text-muted-foreground">文件位置</span>
                <p className="break-all text-xs text-muted-foreground tabular-nums">{result.outputPath}</p>
              </div>
              <Button variant="outline" disabled={!!busy} onClick={() => void perform('open')}>
                <FolderOpen className="size-4" />打开文件位置
              </Button>
            </div>
          </> : <div className="flex flex-1 flex-col items-center justify-center gap-2 py-10 text-center">
            {busy === 'export' ? <LoaderCircle className="size-6 animate-spin text-muted-foreground" /> : <FileSpreadsheet className="size-6 text-muted-foreground" />}
            <strong className="text-sm font-medium">{busy === 'export' ? '正在生成拆分文件' : '尚未生成拆分文件'}</strong>
            <p className="text-xs text-muted-foreground">{busy === 'export' ? '正在检查并处理工作表，请稍候。' : '选择源文件后开始拆分。'}</p>
          </div>}
        </section>
      </CardContent>
    </Card>
  </PageShell>
}
