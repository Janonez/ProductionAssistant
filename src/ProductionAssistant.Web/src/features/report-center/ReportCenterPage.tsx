import { useEffect, useId, useRef, useState } from 'react'
import { CalendarIcon, Copy, FileSpreadsheet, LoaderCircle, Settings2 } from 'lucide-react'
import { zhCN } from 'date-fns/locale/zh-CN'
import { invoke } from '../../bridge/index'
import { useLocalData } from '../../app/LocalData'
import { PageShell } from '../../components/layout/PageShell'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Calendar } from '../../components/ui/calendar'
import { Card, CardContent } from '../../components/ui/card'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { Input } from '../../components/ui/input'
import { Label } from '../../components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover'
import { Separator } from '../../components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip'
import { formatDate } from '../../lib/calendar'
import type { ReportCenterState, ReportRunProgress, ReportRunSummary } from '../../lib/types'
import { openSettingsRoute } from '../../routes/navigation'
import { GlobalConnectionRefs } from '../settings/GlobalConnectionRefs'
import { GLOBAL_CONNECTION_MODULES, resolveIntranetConnectionState } from '../settings/useGlobalConnections'

type Config = { sourceRoot: string; outputRoot: string; reportUrl: string; username: string; password: string }
const period = (offset = 0) => {
  const today = new Date()
  return {
    startDate: new Date(Date.UTC(today.getFullYear(), today.getMonth() + offset - 1, 21)).toISOString().slice(0, 10),
    endDate: new Date(Date.UTC(today.getFullYear(), today.getMonth() + offset, 20)).toISOString().slice(0, 10),
  }
}
const blankConfig: Config = { sourceRoot: '', outputRoot: '', reportUrl: '', username: '', password: '' }
const configFrom = (state: ReportCenterState): Config => ({ sourceRoot: state.sourceRoot, outputRoot: state.outputRoot, reportUrl: state.reportUrl, username: state.username, password: '' })
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
const monthLabel = (date: string) => date ? `${date.slice(0, 4)} 年 ${Number(date.slice(5, 7))} 月` : '—'
const stageLabels = { prepare: '准备中', collect: '正在导出日报', parse: '正在读取数据', summary: '正在生成汇总', complete: '正在完成' }

function ReportDatePicker({ label, value, disabled, onChange }: {
  label: string
  value: string
  disabled?: boolean
  onChange: (value: string) => void
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const parsed = value ? new Date(`${value}T12:00:00`) : undefined
  const selected = parsed && formatDate(parsed) === value ? parsed : undefined
  return <div className="date-picker grid min-w-0 gap-2">
    <Label htmlFor={id}>{label}</Label>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          aria-label={label}
          className="date-trigger w-full justify-between font-normal tabular-nums"
        >
          <span className={selected ? undefined : 'text-muted-foreground'}>{selected ? value.replaceAll('-', '/') : '请选择日期'}</span>
          <CalendarIcon className="size-4 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start" aria-label={`选择${label}`}>
        <Calendar
          mode="single"
          required
          selected={selected}
          defaultMonth={selected}
          autoFocus
          locale={zhCN}
          disabled={disabled}
          labels={{ labelDayButton: date => formatDate(date), labelNext: () => '下一月', labelPrevious: () => '上一月' }}
          onSelect={date => { if (date) { onChange(formatDate(date)); setOpen(false) } }}
        />
      </PopoverContent>
    </Popover>
  </div>
}

export function ReportCenterPage() {
  const local = useLocalData()
  const [state, setState] = useState<ReportCenterState>(() => local.peek<ReportCenterState>('report.getState')!)
  const [range, setRange] = useState(period)
  const [config, setConfig] = useState<Config>(blankConfig)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [busy, setBusy] = useState<'load' | 'save' | 'auth' | 'run' | undefined>(state ? undefined : 'load')
  const [error, setError] = useState('')
  const [settingsError, setSettingsError] = useState('')
  const [result, setResult] = useState<ReportRunSummary>()
  const [progress, setProgress] = useState<ReportRunProgress>()
  const [failed, setFailed] = useState(false)
  const [copied, setCopied] = useState(false)
  const operation = useRef(0)
  const locked = useRef(false)
  const days = Math.floor((Date.parse(`${range.endDate}T00:00:00Z`) - Date.parse(`${range.startDate}T00:00:00Z`)) / 86400000) + 1
  const rangeError = !Number.isFinite(days) ? '请选择完整日期。' : days < 1 ? '结束日期不能早于开始日期。' : days > 366 ? '单次统计范围不能超过 366 天。' : ''
  const percentage = progress?.total ? Math.min(100, Math.max(0, Math.round(progress.current / progress.total * 100))) : 0

  async function load() {
    const version = ++operation.current
    locked.current = true; setBusy('load'); setError('')
    try { const next = await local.read<ReportCenterState>('report.getState'); if (version === operation.current) setState(next) }
    catch (error) { if (version === operation.current) setError(errorText(error)) }
    finally { if (version === operation.current) { locked.current = false; setBusy(undefined) } }
  }
  useEffect(() => { void load(); return () => { operation.current++ } }, [])

  function changeRange(next: typeof range) {
    if (locked.current) return
    setRange(next); setResult(undefined); setProgress(undefined); setFailed(false); setError(''); setCopied(false)
  }
  function changeSettings(open: boolean) {
    if (locked.current) return
    setSettingsOpen(open); setSettingsError('')
    setConfig(open && state ? configFrom(state) : blankConfig)
  }
  async function saveConfig(event: React.FormEvent) {
    event.preventDefault()
    if (locked.current || !state) return
    const payload = { ...config, sourceRoot: config.sourceRoot.trim(), outputRoot: config.outputRoot.trim(), reportUrl: config.reportUrl.trim(), username: config.username.trim() }
    if (JSON.stringify(payload) === JSON.stringify(configFrom(state))) { changeSettings(false); return }
    const version = ++operation.current
    locked.current = true; setBusy('save'); setSettingsError('')
    try {
      const next = await invoke<ReportCenterState>('report.saveConfig', payload)
      if (version !== operation.current) return
      setState(next); setSettingsOpen(false); setConfig(blankConfig); setResult(undefined); setProgress(undefined); setFailed(false); setError('')
      local.set('report.getState', next)
    } catch (error) { if (version === operation.current) setSettingsError(errorText(error)) }
    finally { if (version === operation.current) { locked.current = false; setBusy(undefined) } }
  }
  async function authenticate() {
    if (locked.current || !state?.credentialsConfigured) return
    const version = ++operation.current
    locked.current = true; setBusy('auth'); setError('')
    try {
      await invoke('report.authenticate', undefined, 10 * 60 * 1000)
      const next = await local.read<ReportCenterState>('report.getState', undefined, true)
      if (version === operation.current) setState(next)
    } catch (error) { if (version === operation.current) setError(errorText(error)) }
    finally { if (version === operation.current) { locked.current = false; setBusy(undefined) } }
  }
  async function run() {
    if (locked.current || !state?.authenticated || rangeError) return
    const version = ++operation.current
    const snapshot = { ...range }
    locked.current = true; setBusy('run'); setError(''); setResult(undefined); setFailed(false); setCopied(false)
    setProgress({ stage: 'prepare', current: 0, total: days, message: '' })
    try {
      const next = await invoke<ReportRunSummary>('report.run', snapshot, 30 * 60 * 1000, value => {
        if (version === operation.current && locked.current) setProgress(value as ReportRunProgress)
      })
      if (version === operation.current) { setResult(next); setProgress(undefined) }
    } catch (error) { if (version === operation.current) { setError(errorText(error)); setFailed(true); setProgress(undefined) } }
    finally { if (version === operation.current) { locked.current = false; setBusy(undefined) } }
  }
  async function copyPath() {
    if (!result) return
    try { await navigator.clipboard.writeText(result.summaryPath); setCopied(true) }
    catch { setError('无法复制，请选中文件路径手动复制。') }
  }

  return <PageShell data-shadcn-surface="">
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Badge variant={state?.authenticated ? 'secondary' : 'outline'} className="font-normal">
        {busy === 'load' ? '加载中' : state?.authenticated ? '已验证登录' : '未验证登录'}
      </Badge>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="outline" size="icon" className="size-8" aria-label="报表设置" disabled={!!busy || !state} onClick={() => changeSettings(true)}>
            <Settings2 className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>报表设置</TooltipContent>
      </Tooltip>
    </div>

    {error && (
      <Alert variant="destructive" role="alert">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>{error}</span>
          {!state && <Button variant="outline" size="sm" disabled={!!busy} onClick={() => void load()}>重新加载</Button>}
        </AlertDescription>
      </Alert>
    )}

    <Card className="@container/report gap-0 overflow-hidden border-border/80 py-0 shadow-xs">
      <CardContent className="grid min-w-0 px-0 @min-[820px]/report:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        <section className="flex min-w-0 flex-col gap-5 p-6">
          <div className="flex items-center justify-between gap-2 border-b border-border/80 pb-3">
            <h2 className="text-[15px] font-semibold leading-snug">统计范围</h2>
            {!rangeError && <Badge variant="secondary" className="font-normal tabular-nums">{days} 天</Badge>}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <ReportDatePicker label="开始日期" value={range.startDate} disabled={!!busy} onChange={startDate => changeRange({ ...range, startDate })} />
            <ReportDatePicker label="结束日期" value={range.endDate} disabled={!!busy} onChange={endDate => changeRange({ ...range, endDate })} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-2">
              <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={() => changeRange(period())}>本期</Button>
              <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={() => changeRange(period(-1))}>上期</Button>
            </div>
            <span className={rangeError ? 'text-xs text-destructive' : 'text-xs text-muted-foreground tabular-nums'}>
              {rangeError || `汇总月份 · ${monthLabel(range.endDate)}`}
            </span>
          </div>
          <div className="mt-auto space-y-4 border-t border-border/80 pt-4">
            {busy === 'run' && (
              <div className="space-y-2" role="status">
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="flex items-center gap-2"><LoaderCircle className="size-4 animate-spin" />{stageLabels[progress?.stage || 'prepare']}</span>
                  {progress && ['collect', 'parse'].includes(progress.stage) && <span className="tabular-nums">{progress.current} / {progress.total}</span>}
                </div>
                <div
                  className="h-2 w-full overflow-hidden rounded-full bg-muted"
                  role="progressbar"
                  aria-label={stageLabels[progress?.stage || 'prepare']}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percentage}
                >
                  <div className="h-full bg-primary transition-[width]" style={{ width: `${percentage}%` }} />
                </div>
                {progress?.message && (
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer font-medium text-foreground">处理详情</summary>
                    <p className="mt-1">{progress.message}</p>
                  </details>
                )}
              </div>
            )}
            {!state?.credentialsConfigured && state && (
              <p className="text-xs text-muted-foreground">
                请先配置报表连接。<Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => changeSettings(true)}>报表设置</Button>
              </p>
            )}
            {state?.credentialsConfigured && !state.authenticated && <p className="text-xs text-muted-foreground">请先验证登录。</p>}
            <div className="flex flex-wrap justify-end gap-2">
              {state?.credentialsConfigured && (
                <Button variant="outline" disabled={!!busy} onClick={authenticate}>
                  {busy === 'auth' && <LoaderCircle className="size-4 animate-spin" />}
                  {busy === 'auth' ? '验证中…' : state?.authenticated ? '重新验证' : '验证登录'}
                </Button>
              )}
              <Button disabled={!!busy || !state?.authenticated || !!rangeError} onClick={run}>
                {busy === 'run' ? '正在汇总…' : failed ? '重新汇总' : '开始汇总'}
              </Button>
            </div>
          </div>
        </section>

        <Separator className="@min-[820px]/report:hidden" />
        <Separator orientation="vertical" className="hidden self-stretch @min-[820px]/report:block" />

        <section className="flex min-w-0 flex-col gap-5 p-6" aria-live="polite">
          <div className="flex items-center justify-between gap-2 border-b border-border/80 pb-3">
            <h2 className="text-[15px] font-semibold leading-snug">汇总结果</h2>
            {result && <Badge variant="secondary" className="font-normal">已完成</Badge>}
          </div>
          {result ? <>
            <div className="flex items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                <FileSpreadsheet className="size-4" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <h3 className="text-sm font-semibold tabular-nums">{monthLabel(result.period.endDate)}设备台时汇总</h3>
                <p className="text-xs text-muted-foreground tabular-nums">{result.period.startDate} — {result.period.endDate}</p>
              </div>
            </div>
            <dl className="divide-y divide-border/80 border-y border-border/80 text-sm tabular-nums">
              <div className="flex items-center justify-between gap-2 py-2.5">
                <dt className="text-muted-foreground">日报</dt>
                <dd className="font-medium">{result.parsedReports} / {result.plannedReports} 份</dd>
              </div>
              <div className="flex items-center justify-between gap-2 py-2.5">
                <dt className="text-muted-foreground">设备</dt>
                <dd className="font-medium">{result.deviceCount} 台</dd>
              </div>
            </dl>
            <div className="space-y-2">
              <span className="text-xs font-medium text-muted-foreground">文件位置</span>
              <p className="break-all text-xs text-muted-foreground tabular-nums">{result.summaryPath}</p>
              <Button variant="outline" size="sm" onClick={copyPath}>
                <Copy className="size-4" />{copied ? '已复制' : '复制路径'}
              </Button>
            </div>
            <details className="border-t border-border/80 pt-3 text-xs text-muted-foreground">
              <summary className="cursor-pointer font-medium text-foreground">汇总明细</summary>
              <div className="mt-2 space-y-1 tabular-nums">
                <p>数据点：{result.actualDataPoints} / {result.expectedDataPoints}</p>
                {result.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
              </div>
            </details>
          </> : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-10 text-center">
              {busy === 'run' || busy === 'load' ? <LoaderCircle className="size-6 animate-spin text-muted-foreground" /> : <FileSpreadsheet className="size-6 text-muted-foreground" />}
              <strong className="text-sm font-medium">{busy === 'load' ? '正在读取报表配置' : busy === 'run' ? '正在生成汇总' : failed ? '未生成汇总文件' : '尚未生成汇总'}</strong>
              <p className="text-xs text-muted-foreground">{busy === 'load' ? '配置读取完成后即可选择统计范围。' : busy === 'run' ? '完成后可在这里查看文件。' : failed ? '处理错误后，可重新汇总。' : '选择统计范围后开始汇总。'}</p>
            </div>
          )}
        </section>
      </CardContent>
    </Card>

    <Dialog open={settingsOpen} onOpenChange={changeSettings}>
      <DialogContent aria-modal="true" closeLabel="关闭报表设置" showCloseButton={!busy} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>报表设置</DialogTitle>
          <DialogDescription>设置报表连接与文件保存位置。</DialogDescription>
        </DialogHeader>
        <form onSubmit={saveConfig} className="space-y-4">
          <fieldset disabled={!!busy} className="grid gap-3 border-0 p-0 m-0">
            <legend className="text-xs font-medium text-muted-foreground">报表连接</legend>
            <div className="grid gap-2">
              <Label htmlFor="report-url">报表网页</Label>
              <Input id="report-url" type="url" required value={config.reportUrl} onChange={event => setConfig({ ...config, reportUrl: event.target.value })} placeholder="https://…" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="report-username">账号</Label>
                <Input id="report-username" required autoComplete="username" value={config.username} onChange={event => setConfig({ ...config, username: event.target.value })} />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="report-password">密码</Label>
                <Input id="report-password" type="password" required={!state?.credentialsConfigured} autoComplete="new-password" value={config.password} onChange={event => setConfig({ ...config, password: event.target.value })} placeholder={state?.credentialsConfigured ? '留空保持原密码' : '请输入密码'} />
              </div>
            </div>
          </fieldset>
          <Separator />
          <fieldset disabled={!!busy} className="grid gap-3 border-0 p-0 m-0">
            <legend className="text-xs font-medium text-muted-foreground">保存位置</legend>
            <div className="grid gap-2">
              <Label htmlFor="report-source-root">原始日报</Label>
              <Input id="report-source-root" required value={config.sourceRoot} onChange={event => setConfig({ ...config, sourceRoot: event.target.value })} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="report-output-root">汇总文件</Label>
              <Input id="report-output-root" required value={config.outputRoot} onChange={event => setConfig({ ...config, outputRoot: event.target.value })} />
            </div>
          </fieldset>
          {settingsError && <Alert variant="destructive" role="alert"><AlertDescription>{settingsError}</AlertDescription></Alert>}
          <GlobalConnectionRefs
            connectionIds={['intranet']}
            connectionsOverride={
              state
                ? {
                    intranet: {
                      id: 'intranet',
                      name: '内网系统 / 帆软',
                      ...resolveIntranetConnectionState(state),
                      modules: GLOBAL_CONNECTION_MODULES.intranet,
                    },
                  }
                : undefined
            }
            onOpenSettings={item => {
              setSettingsOpen(false)
              openSettingsRoute({ item })
            }}
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" type="button" disabled={!!busy}>取消</Button>
            </DialogClose>
            <Button type="submit" disabled={!!busy}>{busy === 'save' ? '保存中…' : '保存设置'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </PageShell>
}
