import { useEffect, useId, useState } from 'react'
import { useLocalData } from '../../app/LocalData'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Button } from '../../components/ui/button'
import { Collapsible, CollapsibleContent } from '../../components/ui/collapsible'
import { Field, FieldError, FieldLabel } from '../../components/ui/field'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup } from '../../components/ui/item'
import { Switch } from '../../components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs'
import { TimePicker } from '../../components/ui/time-picker'
import { ToggleGroup, ToggleGroupItem } from '../../components/ui/toggle-group'
import type { ConfigurationSaveResult, ExecutionRules, SaveConfiguration, SubmissionConfiguration } from './business-configuration.types'
import type { SubmissionJob } from './types'
import { SettingsDeepLinkHint } from '../settings/SettingsDeepLinkHint'

const weekdays = [{ value: 1, label: '一' }, { value: 2, label: '二' }, { value: 3, label: '三' }, { value: 4, label: '四' }, { value: 5, label: '五' }, { value: 6, label: '六' }, { value: 0, label: '日' }]
const validTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
const rowClass = 'min-h-14 rounded-none border-0'
const nextRunFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const overallStatusLabels: Record<string, string> = {
  succeeded: '成功',
  partial: '部分成功',
  pending_auth: '待授权',
  failed: '失败',
}
type GroupSubmissionRunItem = {
  id?: string
  time?: string
  startedAt?: string
  finishedAt?: string
  status?: string
  overallStatus?: string
}
type LastRunSummary = { time: string; status: string }
type RuleDraft = Omit<ExecutionRules, 'retryMinutes'> & { retryMinutes: string }
const toDraft = (rules: ExecutionRules): RuleDraft => ({
  ...rules,
  businessDateMode: rules.businessDateMode ?? 'yesterday',
  conflictPolicy: rules.conflictPolicy ?? 'ask',
  retryMinutes: String(rules.retryMinutes),
})

function normalizeLastRun(runs: GroupSubmissionRunItem[]): LastRunSummary | undefined {
  return runs
    .map(run => {
      const time = run.time ?? run.finishedAt ?? run.startedAt ?? ''
      const status = run.status ?? (run.overallStatus ? overallStatusLabels[run.overallStatus] ?? run.overallStatus : '')
      const parsedTime = Date.parse(time)
      return time && status && Number.isFinite(parsedTime) ? { time, status, parsedTime } : null
    })
    .filter((item): item is LastRunSummary & { parsedTime: number } => item !== null)
    .sort((a, b) => b.parsedTime - a.parsedTime)
    .map(({ time, status }) => ({ time, status }))[0]
}

function validate(value: RuleDraft) {
  const errors: Record<string, string> = {}
  if (value.businessDateMode !== 'yesterday' && value.businessDateMode !== 'today')
    errors['rules.businessDateMode'] = '请选择有效的填报数据日期口径'
  if (!validTime(value.time)) errors['rules.time'] = '请输入有效时间，格式为 HH:mm'
  if (!value.weekdays.length) errors['rules.weekdays'] = '至少选择一个执行日'
  return errors
}

export function SubmissionExecutionRules({ configuration, save, refresh, job, loginRequired = false }: {
  configuration: SubmissionConfiguration
  save: SaveConfiguration
  refresh: () => Promise<SubmissionConfiguration | undefined>
  job?: SubmissionJob
  loginRequired?: boolean
}) {
  const local = useLocalData()
  const [draft, setDraft] = useState<Partial<RuleDraft>>()
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<ConfigurationSaveResult>()
  const [retryManually, setRetryManually] = useState(false)
  const [lastRun, setLastRun] = useState<LastRunSummary>(), [historyState, setHistoryState] = useState('loading')
  const contentId = useId()
  const stored = toDraft(configuration.rules)
  const rules = { ...stored, ...draft }
  const validation = draft ? validate(rules) : {}
  const hasErrors = Object.keys(validation).length > 0
  const errors = { ...failure?.fieldErrors, ...validation }
  const expanded = rules.automatic || !!(draft && (hasErrors || failure?.fieldErrors))

  useEffect(() => {
    let active = true
    setLastRun(undefined)
    if (!job?.id) { setHistoryState('loaded'); return }
    setHistoryState('loading')
    local.read<{ runs: GroupSubmissionRunItem[] }>('groupSubmission.getRuns', { documentId: job.id, limit: 1 }).then(result => {
      if (!Array.isArray(result?.runs)) throw new Error('执行记录响应无效')
      if (active) {
        setLastRun(normalizeLastRun(result.runs))
        setHistoryState('loaded')
      }
    }).catch(() => { if (active) setHistoryState('error') })
    return () => { active = false }
  }, [job?.id, local])

  useEffect(() => {
    if (!draft || saving || failure || retryManually || hasErrors) return
    const timer = window.setTimeout(async () => {
      setSaving(true)
      const compatibleRetryUntil =
        rules.missingData === 'wait' &&
        validTime(rules.time) &&
        rules.retryUntil <= rules.time &&
        rules.time < '23:59'
          ? '23:59'
          : rules.retryUntil
      const result = await save({
        rules: {
          ...rules,
          retryMinutes: Number(rules.retryMinutes),
          retryUntil: compatibleRetryUntil,
        },
      })
      if (result.configuration) setDraft(current => {
        if (!current || current === draft) return undefined
        const newerEdits = Object.entries(current).filter(([key, value]) => value !== draft[key as keyof RuleDraft])
        return newerEdits.length ? Object.fromEntries(newerEdits) : undefined
      })
      else setFailure(result)
      setSaving(false)
    }, 400)
    return () => window.clearTimeout(timer)
  }, [configuration.rules, draft, saving, failure, retryManually, hasErrors, save])

  function change(patch: Partial<RuleDraft>) {
    if (!failure?.conflict) setFailure(undefined)
    setDraft(current => ({ ...current, ...patch }))
  }

  async function refreshAfterConflict() {
    if (!await refresh()) return
    setRetryManually(true)
    setFailure(undefined)
  }

  const nextRun = configuration.nextRunAt ? nextRunFormat.format(new Date(configuration.nextRunAt)) : '—'
  const status = failure ? '保存失败' : retryManually ? '有未保存的修改' : draft && hasErrors ? '待修正' : draft || saving ? '保存中…' : '已保存'
  const timeError = errors['rules.time'], weekdaysError = errors['rules.weekdays']
  return <section aria-labelledby="execution-rules-title" className="min-w-0 space-y-2">
    <div className="flex items-baseline justify-between gap-3"><h2 id="execution-rules-title" className="pa-settings-group-title mb-0 text-foreground">执行规则</h2>
      <span role="status" className={failure ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>{status}</span></div>
    {failure && <Alert variant="destructive"><AlertDescription>{failure.error ?? '执行规则保存失败，请重试。'}
      {failure.conflict ? <Button variant="outline" size="sm" onClick={() => void refreshAfterConflict()}>刷新配置</Button> : !failure.fieldErrors && <Button variant="outline" size="sm" onClick={() => setFailure(undefined)}>重试保存</Button>}
    </AlertDescription></Alert>}
    {retryManually && <Alert><AlertDescription>已刷新配置。请核对当前修改后再重试保存。<Button variant="outline" size="sm" disabled={hasErrors} onClick={() => setRetryManually(false)}>重试保存</Button></AlertDescription></Alert>}
    <div className="overflow-hidden rounded-lg border border-border bg-surface-group">
      <Collapsible open={expanded}>
        <ItemGroup><Item size="sm" role="listitem" className={rowClass}>
          <ItemContent className="min-w-0"><FieldLabel htmlFor="submission-auto">自动填报</FieldLabel>
            <ItemDescription className="line-clamp-none text-xs">下次执行：{nextRun} · 上次：{historyState === 'loading' ? '读取中…' : historyState === 'error' ? '读取失败' : lastRun ? `${lastRun.time} ${lastRun.status}` : '尚未执行'}{!expanded && ` · 计划时间：${stored.time}`}{stored.automatic && !draft && !failure && !retryManually && ' · 规则已保存，待接入定时调度后生效'}</ItemDescription>
          </ItemContent>
          <ItemActions className="ml-auto"><Switch id="submission-auto" checked={rules.automatic} aria-controls={contentId} aria-expanded={expanded} onCheckedChange={automatic => change({ automatic })} /></ItemActions>
          <FieldError className="basis-full">{errors['rules.automatic']}</FieldError>
        </Item></ItemGroup>
        <CollapsibleContent id={contentId} className="overflow-hidden data-[state=open]:animate-collapsible-down data-[state=closed]:animate-collapsible-up motion-reduce:animate-none">
          <div aria-hidden="true" className="mx-4 h-px bg-border" />
          {(loginRequired || !configuration.hasBusiness) && <div className="space-y-2 px-4 pt-3">
            {loginRequired && <SettingsDeepLinkHint item="tencent" message="腾讯文档登录已过期或尚未登录，请先在设置中重新登录。" />}
            {!configuration.hasBusiness && <Alert><AlertDescription>没有可填报的业务，自动填报不会填任何内容</AlertDescription></Alert>}
          </div>}
          <ItemGroup>
            <Item size="sm" role="listitem" className={rowClass}>
              <ItemContent className="min-w-0">
                <span id="submission-date-mode-label" className="pa-settings-row-title text-foreground">填报数据日期</span>
              </ItemContent>
              <ItemActions className="ml-auto flex-col items-end gap-1">
                <Tabs
                  value={rules.businessDateMode}
                  onValueChange={value => change({ businessDateMode: value as ExecutionRules['businessDateMode'] })}
                  className="gap-0"
                >
                  <TabsList aria-labelledby="submission-date-mode-label">
                    <TabsTrigger id="submission-date-yesterday" value="yesterday">昨日</TabsTrigger>
                    <TabsTrigger id="submission-date-today" value="today">当日</TabsTrigger>
                  </TabsList>
                </Tabs>
              </ItemActions>
              <FieldError id="submission-date-mode-error" className="basis-full">{errors['rules.businessDateMode']}</FieldError>
            </Item>
            <div aria-hidden="true" className="mx-4 h-px bg-border" />
            <Item size="sm" role="listitem" className={rowClass}>
              <Field orientation="horizontal" className="flex-wrap gap-x-4 gap-y-2" data-invalid={!!timeError}>
                <FieldLabel htmlFor="submission-time" className="pa-settings-row-title text-foreground">执行时间</FieldLabel>
                <TimePicker
                  id="submission-time"
                  ariaLabel="执行时间"
                  className="ml-auto"
                  value={rules.time}
                  ariaInvalid={!!timeError}
                  ariaDescribedBy={timeError ? 'submission-time-error' : undefined}
                  onChange={time => change({ time })}
                />
                <FieldError id="submission-time-error" className="basis-full">{timeError}</FieldError>
              </Field>
            </Item>
            <div aria-hidden="true" className="mx-4 h-px bg-border" />
            <Item size="sm" role="listitem" className={rowClass}>
              <ItemContent className="min-w-0"><span id="submission-weekdays-label" className="pa-settings-row-title text-foreground">执行日</span></ItemContent>
              <ItemActions className="ml-auto min-w-0">
                <ToggleGroup
                  type="multiple"
                  spacing={1}
                  className="gap-1"
                  aria-labelledby="submission-weekdays-label"
                  aria-invalid={!!weekdaysError}
                  aria-describedby={weekdaysError ? 'submission-weekdays-error' : undefined}
                  value={rules.weekdays.map(String)}
                  onValueChange={values => change({ weekdays: values.map(Number) })}
                >
                  {weekdays.map(day => (
                    <ToggleGroupItem
                      key={day.value}
                      value={String(day.value)}
                      aria-label={'星期' + day.label}
                      className="size-7 rounded-md border border-border-strong bg-surface-control px-0 text-xs font-medium text-foreground shadow-none hover:bg-surface-hover data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                    >
                      {day.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </ItemActions>
              <FieldError id="submission-weekdays-error" className="basis-full">{weekdaysError}</FieldError>
            </Item>
          </ItemGroup>
        </CollapsibleContent>
      </Collapsible>
    </div>
  </section>
}
