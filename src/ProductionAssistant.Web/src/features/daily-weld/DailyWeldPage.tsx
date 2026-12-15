import { useEffect, useId, useRef, useState } from 'react'
import { Check, Database, RefreshCw, Settings2, SlidersHorizontal } from 'lucide-react'
import { invoke } from '../../bridge/index'
import { useLocalData } from '../../app/LocalData'
import { isOperationAvailable } from '../../app/operationAvailability'
import { useActiveRouteParams, usePageActive } from '../../components/layout/HeaderActionsContext'
import { PageShell } from '../../components/layout/PageShell'
import { cn } from '../../components/layout/utils'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../../components/ui/alert-dialog'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '../../components/ui/input-group'
import { Label } from '../../components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs'
import type { WeldCheckResult, WeldProgress, WeldRow, WeldState } from '../../lib/types'
import { openSettingsRoute } from '../../routes/navigation'
import { GlobalConnectionRefs } from '../settings/GlobalConnectionRefs'

const WELD_STEPS = ['录入计划', '拆分预览', '完成'] as const
const EMPTY_STATE: WeldState = { configured: false, binding: { bound: false, name: '', path: '' }, usesBusinessSections: false, businessSections: [], sources: [], selected: '' }
const MONTHS = Array.from({ length: 12 }, (_, index) => ({
  value: String(index + 1).padStart(2, '0'),
  label: `${index + 1} 月`,
}))
const CHECK_STATUSES: Record<string, string> = { missing: '缺少记录', empty: '产量为空', existing: '已有产量' }

function currentMonth() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

function WeldSelect({ label, ariaLabel, value, options, placeholder, disabled, onChange }: {
  label: string
  ariaLabel?: string
  value: string
  options: { value: string; label: string }[]
  placeholder?: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  const id = useId()
  return <div className="grid min-w-0 gap-2">
    <Label htmlFor={id}>{label}</Label>
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id} aria-label={ariaLabel} className="w-full tabular-nums"><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent position="popper" className="min-w-(--radix-select-trigger-width)">
        {options.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>
}

function TonnesInput({ value, disabled, label, id, onChange }: {
  value: string
  disabled: boolean
  label: string
  id?: string
  onChange: (value: string) => void
}) {
  return <InputGroup data-disabled={disabled}>
    <InputGroupInput id={id} aria-label={label} value={value} disabled={disabled} inputMode="numeric" className="tabular-nums" onChange={event => {
      const next = event.target.value
      if (next === '' || /^\d+$/.test(next)) onChange(next)
    }} />
    <InputGroupAddon align="inline-end"><InputGroupText>吨</InputGroupText></InputGroupAddon>
  </InputGroup>
}

export function DailyWeldPage({ openSettings }: { openSettings: () => void }) {
  const local = useLocalData()
  const pageActive = usePageActive()
  const routeParams = useActiveRouteParams()
  const totalId = useId()
  const monthLabelId = useId()
  const writeHintId = useId()
  const saveHintId = useId()
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [month, setMonth] = useState(currentMonth)
  const [highlightedDate, setHighlightedDate] = useState('')
  const [targetMetric, setTargetMetric] = useState('')
  const lastConsumedNavRef = useRef('')
  const highlightedRowRef = useRef<HTMLTableRowElement | null>(null)
  const [total, setTotal] = useState('')
  const [rows, setRows] = useState<WeldRow[]>([])
  const [state, setState] = useState<WeldState>(() => {
    const cached = local.peek<WeldState>('weld.getState')
    return cached?.binding && Array.isArray(cached.sources) ? cached : EMPTY_STATE
  })
  const [bindingOpen, setBindingOpen] = useState(false)
  const [selectedBusiness, setSelectedBusiness] = useState(() => state.sources.find(source => source.id === state.selected)?.businessSection ?? '')
  const [selectedSource, setSelectedSource] = useState(state.selected)
  const [overwriteOpen, setOverwriteOpen] = useState(false)
  const [busy, setBusy] = useState<'state' | 'generate' | 'binding' | 'check' | 'write' | undefined>(() => local.peek('weld.getState') ? undefined : 'state')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [checked, setChecked] = useState<WeldCheckResult>()
  const [progress, setProgress] = useState<WeldProgress>()
  const checkInFlight = useRef(false)
  const writeInFlight = useRef(false)
  const bindingInFlight = useRef(false)

  useEffect(() => {
    local.read<WeldState>('weld.getState').then(value => {
      const next = value?.binding && Array.isArray(value.sources) ? value : EMPTY_STATE
      setState(next)
      setSelectedBusiness(next.sources.find(source => source.id === next.selected)?.businessSection || '')
      setSelectedSource(next.selected)
    }).catch(reason => setError(reason instanceof Error ? reason.message : '读取数据库配置失败')).finally(() => setBusy(undefined))
  }, [])

  useEffect(() => {
    if (!pageActive || busy) return
    const nextMonth = routeParams.month || (routeParams.date ? routeParams.date.slice(0, 7) : '')
    if (!nextMonth && !routeParams.date) return
    const navKey = routeParams.navToken || `${nextMonth}|${routeParams.date ?? ''}`
    if (lastConsumedNavRef.current === navKey) return
    lastConsumedNavRef.current = navKey

    if (nextMonth && nextMonth !== month) {
      setMonth(nextMonth)
      if (step !== 1) {
        setStep(1)
        setRows([])
        setChecked(undefined)
        setMessage('')
        setError('')
      }
    }
    setHighlightedDate(routeParams.date || '')
    setTargetMetric(routeParams.metric || '')
  }, [pageActive, busy, routeParams.month, routeParams.date, routeParams.metric, routeParams.navToken, month, step])

  useEffect(() => {
    if (step === 2 && highlightedDate && highlightedRowRef.current) {
      highlightedRowRef.current.scrollIntoView?.({ block: 'center' })
    }
  }, [step, highlightedDate, rows.length])

  const canCheck = isOperationAvailable('weld.check')
  const canWrite = isOperationAvailable('weld.write')
  const canSaveBinding = isOperationAvailable('weld.saveBinding')
  const canGenerate = /^\d+$/.test(total) && Number(total) > 0
  const sum = rows.reduce((value, row) => value + Number(row.qty || 0), 0)
  const diff = sum - Number(total || 0)
  const rowsValid = rows.length > 0 && rows.every(row => /^\d+$/.test(row.qty)) && diff === 0
  const businessSources = state.usesBusinessSections ? state.sources.filter(source => source.businessSection === selectedBusiness) : state.sources
  const locked = !!busy
  const [planYear, planMonth] = month.split('-')
  const currentYear = Number(planYear)
  const firstYear = Math.max(100, currentYear - 10)
  const lastYear = Math.min(9999, currentYear + 10)
  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, index) => {
    const year = firstYear + index
    return { value: String(year).padStart(4, '0'), label: `${year} 年` }
  })
  const checkItems = new Map(checked?.items.map(item => [item.date.slice(0, 10), item]))
  const progressText = progress && progress.current < progress.total
    ? `正在写入 ${progress.date.slice(0, 10)}（${progress.current}/${progress.total}）`
    : progress?.status || '正在准备月日计划数据…'

  function makePayload() {
    return { month, total, rows: rows.map(row => ({ date: row.date, qty: row.qty })) }
  }

  async function generate() {
    if (!canGenerate || locked) return
    setBusy('generate')
    setError('')
    setChecked(undefined)
    try {
      const generated = await invoke<Array<Omit<WeldRow, 'qty'> & { qty: number }>>('weld.generate', { month, total })
      setRows(generated.map(row => ({ ...row, qty: String(row.qty) })))
      setStep(2)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '拆分失败')
    } finally {
      setBusy(undefined)
    }
  }

  async function saveBinding() {
    if (!canSaveBinding || !selectedSource || locked || bindingInFlight.current) return
    bindingInFlight.current = true
    setBusy('binding')
    setError('')
    try {
      const next = await invoke<WeldState>('weld.saveBinding', { sourceId: selectedSource })
      setState(next)
      setSelectedSource(next.selected)
      setChecked(undefined)
      setBindingOpen(false)
      local.set('weld.getState', next)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '绑定失败')
    } finally {
      bindingInFlight.current = false
      setBusy(undefined)
    }
  }

  async function check() {
    if (!canCheck || !rowsValid || !state.binding.bound || locked || checkInFlight.current) return
    checkInFlight.current = true
    setBusy('check')
    setError('')
    setChecked(undefined)
    try {
      const result = await invoke<WeldCheckResult>('weld.check', makePayload(), 120000)
      if (!result.succeeded) throw new Error(result.message)
      setChecked(result)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '数据库检查失败')
    } finally {
      checkInFlight.current = false
      setBusy(undefined)
    }
  }

  async function write(overwriteExisting: boolean) {
    if (!canWrite || !checked || !rowsValid || !state.binding.bound || locked || writeInFlight.current) return
    writeInFlight.current = true
    setBusy('write')
    setError('')
    setProgress(undefined)
    try {
      const result = await invoke<{ succeeded: boolean; message: string }>('weld.write', { ...makePayload(), overwriteExisting }, 120000, value => setProgress(value as WeldProgress))
      if (!result.succeeded) throw new Error(result.message)
      setMessage(result.message)
      setOverwriteOpen(false)
      setStep(3)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '写入数据库失败')
    } finally {
      writeInFlight.current = false
      setBusy(undefined)
    }
  }

  function reset() {
    setStep(1)
    setRows([])
    setTotal('')
    setChecked(undefined)
    setMessage('')
    setError('')
    setProgress(undefined)
  }

  function changeBindingOpen(open: boolean) {
    if (bindingInFlight.current) return
    if (open) {
      if (locked) return
      setSelectedSource(state.selected)
      setSelectedBusiness(state.sources.find(source => source.id === state.selected)?.businessSection || '')
      setError('')
    }
    setBindingOpen(open)
  }

  return <PageShell data-shadcn-surface="">
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Badge variant="secondary" role="status" aria-label="焊接计划拆分进度" className="font-normal tabular-nums">第 {step} 步 · {WELD_STEPS[step - 1]}</Badge>
      <Button type="button" variant="outline" size="sm" aria-haspopup="dialog" disabled={locked} onClick={() => changeBindingOpen(true)}><Settings2 />焊接设置</Button>
    </div>
    <Dialog open={bindingOpen} onOpenChange={changeBindingOpen}>
      <DialogContent aria-modal="true" closeLabel="关闭焊接设置" showCloseButton={busy !== 'binding'} className="max-h-[calc(100svh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>焊接设置</DialogTitle>
            <DialogDescription>查看拆分规则和数据库绑定。</DialogDescription>
          </DialogHeader>
          <Tabs defaultValue="database">
            <TabsList aria-label="焊接设置分类">
              <TabsTrigger value="rules"><SlidersHorizontal />拆分规则</TabsTrigger>
              <TabsTrigger value="database"><Database />数据库绑定</TabsTrigger>
            </TabsList>
            <TabsContent value="rules" className="space-y-3 pt-2">
              <p className="text-sm text-muted-foreground">修改每日数值后仍需保证月度合计一致。</p>
              <dl className="divide-y divide-border/80 border-y border-border/80 text-sm">
                <div className="flex flex-wrap justify-between gap-2 py-2.5"><dt className="text-muted-foreground">分配周期</dt><dd className="font-medium tabular-nums">按所选月份的全部自然日</dd></div>
                <div className="flex flex-wrap justify-between gap-2 py-2.5"><dt className="text-muted-foreground">产量浮动</dt><dd className="font-medium tabular-nums">基准量叠加 22% 随机波动</dd></div>
                <div className="flex flex-wrap justify-between gap-2 py-2.5"><dt className="text-muted-foreground">周末权重</dt><dd className="font-medium tabular-nums">周六、周日自动降低计划权重</dd></div>
                <div className="flex flex-wrap justify-between gap-2 py-2.5"><dt className="text-muted-foreground">总量配平</dt><dd className="font-medium tabular-nums">每日取整后自动配平至月度计划</dd></div>
              </dl>
            </TabsContent>
            <TabsContent value="database" className="space-y-4 pt-2">
              {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">焊接业务</h3>
                <Badge variant={state.binding.bound ? 'secondary' : 'outline'} className="font-normal">{state.binding.bound ? '已绑定' : '未绑定'}</Badge>
              </div>
              {!state.configured || !state.sources.length
                ? <p className="text-sm text-muted-foreground">请先在系统设置中完成数据库连接并刷新数据源。</p>
                : <>
                  {state.usesBusinessSections && <WeldSelect label="业务板块" ariaLabel="焊接业务板块" value={selectedBusiness} options={state.businessSections.map(section => ({ value: section, label: section }))} placeholder="选择焊接业务板块" disabled={busy === 'binding'} onChange={value => { setSelectedBusiness(value); setSelectedSource('') }} />}
                  <WeldSelect label="主写入数据库" ariaLabel="焊接业务主写入数据库" value={selectedSource} options={businessSources.map(source => ({ value: source.id, label: source.name }))} placeholder="选择每日焊接量数据库" disabled={(state.usesBusinessSections && !selectedBusiness) || busy === 'binding'} onChange={setSelectedSource} />
                </>}
              <p className="text-sm text-muted-foreground">月度和周度汇总数据库由系统在写入时自动维护。</p>
              {!canSaveBinding && <p id={saveHintId} className="text-sm text-muted-foreground">当前版本尚未开放保存绑定。</p>}
              <GlobalConnectionRefs
                connectionIds={['teable']}
                onOpenSettings={item => {
                  setBindingOpen(false)
                  openSettingsRoute({ item })
                }}
              />
              <DialogFooter>
                <Button variant="outline" disabled={busy === 'binding'} onClick={() => changeBindingOpen(false)}>取消</Button>
                {(!state.configured || !state.sources.length) && <Button variant="outline" onClick={() => { setBindingOpen(false); openSettings() }}>前往系统设置</Button>}
                <Button disabled={!canSaveBinding || !selectedSource || busy === 'binding'} aria-describedby={canSaveBinding ? undefined : saveHintId} onClick={saveBinding}>
                  {busy === 'binding' ? '正在检测…' : '保存绑定'}
                </Button>
              </DialogFooter>
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>

    {busy === 'state' && <p role="status" className="text-sm text-muted-foreground tabular-nums">正在读取焊接配置…</p>}
    {error && !bindingOpen && !overwriteOpen && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}

    {step === 1 && <Card className="w-full max-w-3xl gap-0 overflow-hidden py-0 shadow-xs">
      <CardHeader className="border-b border-border/80 px-5 py-3.5"><CardTitle className="text-[15px] font-semibold leading-snug"><h2>计划信息</h2></CardTitle></CardHeader>
      <CardContent className="space-y-6 px-5 py-5">
        {highlightedDate && (
          <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs text-foreground tabular-nums">
            <span>
              已定位至 <strong>{highlightedDate}</strong>
              {targetMetric ? `（${targetMetric}）` : ''}
            </span>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <div role="group" aria-labelledby={monthLabelId} className="min-w-0 space-y-2">
            <p id={monthLabelId} className="text-sm font-medium">计划月份</p>
            <div className="grid grid-cols-2 gap-2">
              <WeldSelect label="年份" value={planYear} options={years} disabled={locked} onChange={year => setMonth(`${year}-${planMonth}`)} />
              <WeldSelect label="月份" value={planMonth} options={MONTHS} disabled={locked} onChange={value => setMonth(`${planYear}-${value}`)} />
            </div>
          </div>
          <div className="grid content-start gap-2">
            <Label htmlFor={totalId}>计划焊接总量</Label>
            <TonnesInput id={totalId} value={total} label="计划焊接总量" disabled={locked} onChange={setTotal} />
          </div>
        </div>
        <div className="flex justify-end">
          <Button disabled={!canGenerate || locked} onClick={generate}>{busy === 'generate' ? '正在拆分…' : '下一步：拆分预览'}</Button>
        </div>
      </CardContent>
    </Card>}

    {step === 2 && <Card className="w-full max-w-3xl gap-0 overflow-hidden py-0 shadow-xs">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 border-b border-border/80 px-5 py-4">
        <div className="space-y-1.5">
          <CardTitle className="text-[15px] font-semibold leading-snug tabular-nums"><h2>{month.replace('-', ' 年 ')} 月每日拆分详情</h2></CardTitle>
          <CardDescription>可直接修改任意一天的数值；不满意本次浮动效果可重新模拟。</CardDescription>
        </div>
        <Button variant="outline" size="sm" disabled={locked} onClick={generate}><RefreshCw />重新模拟浮动</Button>
      </CardHeader>
      <CardContent className="min-w-0 space-y-4 px-5 py-5">
        <div className="min-w-0 overflow-hidden rounded-lg border border-border/80 [&>[data-slot=table-container]]:max-h-[450px] [&>[data-slot=table-container]]:overflow-auto">
          <Table className="tabular-nums">
            <TableHeader className="sticky top-0 z-10 bg-card">
              <TableRow className="border-border/80">
                <TableHead>日期</TableHead><TableHead>星期</TableHead><TableHead>类型</TableHead><TableHead>计划量（吨）</TableHead>
                {checked && <TableHead>数据库检查</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>{rows.map((row, index) => {
              const item = checkItems.get(row.date)
              const isHighlighted = Boolean(highlightedDate && row.date === highlightedDate)
              return <TableRow
                key={row.date}
                ref={isHighlighted ? highlightedRowRef : undefined}
                data-highlighted-date={isHighlighted ? 'true' : undefined}
                className={cn('border-border/80', isHighlighted && 'bg-primary/10')}
              >
                <TableCell className="tabular-nums">{row.date}</TableCell>
                <TableCell>{row.weekday}</TableCell>
                <TableCell><Badge variant={row.isWeekend ? 'outline' : 'secondary'} className="font-normal">{row.isWeekend ? '休息日' : '工作日'}</Badge></TableCell>
                <TableCell className="w-32 min-w-28">
                  <TonnesInput value={row.qty} disabled={locked} label={`${row.date} 计划量`} onChange={qty => {
                    setChecked(undefined)
                    setRows(current => current.map((item, rowIndex) => rowIndex === index ? { ...item, qty } : item))
                  }} />
                </TableCell>
                {checked && <TableCell className="tabular-nums">{item?.existingQuantity != null ? `${item.existingQuantity} 吨` : item ? CHECK_STATUSES[item.status] ?? '—' : '—'}</TableCell>}
              </TableRow>
            })}</TableBody>
          </Table>
        </div>
        <div className="flex flex-wrap justify-between gap-2 border-t border-border/80 pt-3 text-sm tabular-nums">
          <span>共 {rows.length} 天 · 计划总量 <strong>{total}</strong> 吨</span>
          <span>拆分合计 <strong>{sum}</strong> 吨 <span className={diff === 0 ? 'text-muted-foreground' : 'text-destructive'}>{diff === 0 ? '与计划总量一致' : `偏差 ${diff > 0 ? '+' : ''}${diff} 吨，可手动调整`}</span></span>
        </div>
        {checked && <Alert role="status">
          <AlertTitle>检查完成</AlertTitle>
          <AlertDescription>{checked.hasExistingData ? '目标月份已有产量。' : '目标月份暂无产量。'}</AlertDescription>
        </Alert>}
        {busy === 'write' && !overwriteOpen && <p role="status" className="text-sm text-muted-foreground tabular-nums">{progressText}</p>}
        {!state.binding.bound && <p className="text-sm text-muted-foreground">检查数据库需要已有的主库绑定。</p>}
        {!canWrite && <p id={writeHintId} className="text-sm text-muted-foreground">当前版本尚未开放写入数据库。</p>}
        <div className="flex flex-wrap justify-between gap-2">
          <Button variant="outline" disabled={locked} onClick={() => { setChecked(undefined); setStep(1) }}>返回修改</Button>
          <div className="flex flex-wrap gap-2">
            <Button variant={canWrite && checked ? 'outline' : 'default'} disabled={!canCheck || !rowsValid || !state.binding.bound || locked} onClick={check}>
              {busy === 'check' ? '正在检查…' : '检查数据库'}
            </Button>
            <Button id={writeHintId + '-action'} variant={canWrite ? 'default' : 'outline'} disabled={!canWrite || !checked || !rowsValid || !state.binding.bound || locked} aria-describedby={canWrite ? undefined : writeHintId} onClick={() => {
              if (!canWrite || !checked || locked) return
              if (checked.hasExistingData) setOverwriteOpen(true)
              else void write(false)
            }}>写入数据库</Button>
          </div>
        </div>
      </CardContent>
    </Card>}

    {step === 3 && <Card className="w-full max-w-3xl py-6 text-center shadow-xs">
      <CardHeader>
        <div className="mx-auto mb-1 flex size-11 items-center justify-center rounded-full bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
          <Check aria-hidden="true" className="size-5" />
        </div>
        <CardTitle><h2>入库完成</h2></CardTitle>
        <CardDescription className="tabular-nums">{message || `${month} 共 ${rows.length} 天的焊接计划数据已写入数据库。`}</CardDescription>
      </CardHeader>
      <CardContent><Button onClick={reset}>拆分下一个月</Button></CardContent>
    </Card>}

    <AlertDialog open={canWrite && overwriteOpen} onOpenChange={open => { if (!writeInFlight.current) setOverwriteOpen(open) }}>
      <AlertDialogContent onCloseAutoFocus={event => {
        event.preventDefault()
        document.getElementById(writeHintId + '-action')?.focus()
      }}>
        <AlertDialogHeader>
          <AlertDialogTitle>确认覆盖已有产量</AlertDialogTitle>
          <AlertDialogDescription>{month} 已存在产量数据。继续后将按本次拆分结果覆盖该月每日产量，并更新月、周、日关联。</AlertDialogDescription>
        </AlertDialogHeader>
        {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        {busy === 'write' && <p role="status">{progressText}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy === 'write'}>取消</AlertDialogCancel>
          <Button disabled={busy === 'write'} onClick={() => void write(true)}>{busy === 'write' ? '正在写入…' : '确认覆盖并写入'}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </PageShell>
}
