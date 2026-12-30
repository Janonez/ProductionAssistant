import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, ChevronRight, RefreshCw, XCircle } from 'lucide-react'
import { useLocalData } from '../../app/LocalData'
import { SectionHeader } from '../../components/layout/SectionHeader'
import { cn } from '../../components/layout/utils'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Button } from '../../components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../components/ui/sheet'
import { sanitizeUserFacingMessage } from './issue-copy'
import { sortRunsByUpdatedAt, type BackfillContext } from './state'
import type { GroupSubmissionRunItem, GroupSubmissionRunRecord } from './types'

const triggerLabels: Record<string, string> = {
  manual: '手动填报',
  automatic: '自动填报',
  scheduled: '自动填报',
}

type BadgeVariant = 'success' | 'warning' | 'destructive' | 'outline' | 'secondary'

const runStatusMeta: Record<string, { label: string; variant: BadgeVariant }> = {
  completed: { label: '已完成', variant: 'success' },
  succeeded: { label: '已完成', variant: 'success' },
  partial: { label: '部分完成', variant: 'warning' },
  pending_auth: { label: '待授权', variant: 'warning' },
  uncertain: { label: '结果待确认', variant: 'warning' },
  failed: { label: '失败', variant: 'destructive' },
  blocked: { label: '已阻断', variant: 'destructive' },
}

const itemStatusMeta: Record<string, { label: string; variant: BadgeVariant }> = {
  completed: { label: '已写入', variant: 'success' },
  already_same: { label: '一致跳过', variant: 'secondary' },
  conflict_pending: { label: '待授权', variant: 'warning' },
  conflict_skipped: { label: '冲突跳过', variant: 'warning' },
  missing_data: { label: '数据缺失', variant: 'warning' },
  uncertain: { label: '待确认', variant: 'warning' },
  blocked: { label: '已阻断', variant: 'destructive' },
  failed: { label: '失败', variant: 'destructive' },
  skipped: { label: '已跳过', variant: 'outline' },
}

const dateTimeMinuteFormat = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

const dateTimeSecondFormat = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

function formatDateTime(value?: string | null, withSeconds = false): string {
  if (!value) return '未记录'
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) return value
  return (withSeconds ? dateTimeSecondFormat : dateTimeMinuteFormat).format(new Date(parsed))
}

function cleanParenSpacing(text: string): string {
  return text.replace(/\s*（\s*/g, '（').replace(/\s*）\s*/g, '）').trim()
}

function isZeroItemValue(item: GroupSubmissionRunItem): boolean {
  if (item.numericValue === 0) return true
  const raw = item.valueText?.trim() ?? ''
  return raw === '0' || raw === '0.0'
}

function renderStatusIndicator(label: string, variant: BadgeVariant) {
  if (variant === 'success') {
    return (
      <span data-slot="badge" data-variant="success" className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
        {label}
      </span>
    )
  }
  if (variant === 'warning') {
    return (
      <span data-slot="badge" data-variant="warning" className="inline-flex w-fit shrink-0 items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warn-text">
        <AlertTriangle aria-hidden="true" className="size-3 shrink-0" />
        {label}
      </span>
    )
  }
  if (variant === 'destructive') {
    return (
      <span data-slot="badge" data-variant="destructive" className="inline-flex w-fit shrink-0 items-center gap-1 rounded-full bg-destructive/15 px-2 py-0.5 text-xs font-medium text-danger-text">
        <XCircle aria-hidden="true" className="size-3 shrink-0" />
        {label}
      </span>
    )
  }
  return (
    <span data-slot="badge" data-variant={variant} className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />
      {label}
    </span>
  )
}

function formatItemValue(item: GroupSubmissionRunItem): string {
  const raw = item.valueText?.trim() || (item.numericValue != null ? String(item.numericValue) : '')
  if (!raw) return '—'
  if (item.unit && !raw.endsWith(item.unit)) return `${raw} ${item.unit}`
  return raw
}

function getRunMeta(status: string) {
  return runStatusMeta[status] ?? { label: status || '未知', variant: 'outline' as const }
}

function getItemMeta(status: string) {
  return itemStatusMeta[status] ?? { label: status || '未知', variant: 'outline' as const }
}

function buildSheetBackfillContext(run: GroupSubmissionRunRecord): BackfillContext | null {
  const uncertainBusinessIds: string[] = []
  const notWrittenBusinessIds: string[] = []
  const businessIds: string[] = []
  const seen = new Set<string>()
  for (const item of run.items ?? []) {
    if (!item.businessId || item.status === 'completed' || item.status === 'already_same' || item.status === 'skipped') {
      continue
    }
    if (!seen.has(item.businessId)) {
      seen.add(item.businessId)
      businessIds.push(item.businessId)
    }
    if (item.status === 'uncertain') {
      uncertainBusinessIds.push(item.businessId)
    } else if (item.status === 'failed' || item.status === 'blocked' || item.status === 'missing_data') {
      notWrittenBusinessIds.push(item.businessId)
    }
  }
  if (businessIds.length === 0 || !run.targetDate) return null
  return {
    targetDate: run.targetDate,
    businessIds,
    uncertainBusinessIds,
    notWrittenBusinessIds,
  }
}

export function SubmissionHistory({
  id,
  refreshNonce = 0,
  onLoadingChange,
  onOpenBackfill,
}: {
  id?: string
  refreshNonce?: number
  onLoadingChange?: (loading: boolean) => void
  onOpenBackfill?: (backfill: BackfillContext) => void
}) {
  const local = useLocalData()
  const [runs, setRuns] = useState<GroupSubmissionRunRecord[]>(
    () => sortRunsByUpdatedAt(local.peek<{ runs: GroupSubmissionRunRecord[] }>('groupSubmission.getRuns', { documentId: id })?.runs ?? []),
  )
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(() => !!id && !local.peek('groupSubmission.getRuns', { documentId: id }))
  const [selectedRun, setSelectedRun] = useState<GroupSubmissionRunRecord | null>(null)
  const generation = useRef(0)
  const inFlight = useRef(false)
  const lastRefreshNonce = useRef(refreshNonce)

  useEffect(() => {
    onLoadingChange?.(loading)
  }, [loading, onLoadingChange])

  const load = useCallback(async (refresh = false) => {
    if (!id || inFlight.current) return
    const current = ++generation.current
    inFlight.current = true
    setLoading(refresh || !local.peek('groupSubmission.getRuns', { documentId: id }))
    setError('')
    try {
      const result = await local.read<{ runs: GroupSubmissionRunRecord[] }>('groupSubmission.getRuns', { documentId: id }, refresh)
      if (!Array.isArray(result.runs)) throw new Error('历史记录响应无效，请重新读取。')
      if (current === generation.current) setRuns(sortRunsByUpdatedAt(result.runs))
    } catch (failure) {
      if (current === generation.current) setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (current === generation.current) {
        inFlight.current = false
        setLoading(false)
      }
    }
  }, [id, local])

  useEffect(() => {
    inFlight.current = false
    setRuns(sortRunsByUpdatedAt(local.peek<{ runs: GroupSubmissionRunRecord[] }>('groupSubmission.getRuns', { documentId: id })?.runs ?? []))
    void load()
    return () => {
      generation.current++
      inFlight.current = false
    }
  }, [load])

  useEffect(() => {
    if (refreshNonce === lastRefreshNonce.current) return
    lastRefreshNonce.current = refreshNonce
    void load(true)
  }, [refreshNonce, load])

  const selectedMeta = selectedRun ? getRunMeta(selectedRun.status) : null
  const selectedTriggerText = selectedRun
    ? (triggerLabels[selectedRun.trigger] ?? selectedRun.trigger ?? '未记录')
    : ''

  return (
    <div className="min-w-0">
      <SectionHeader
        title="执行记录"
        meta={runs.length > 0 ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            共 {runs.length} 条
          </span>
        ) : undefined}
        actions={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:shadow-[var(--hig-focus-ring)] active:scale-[0.99]"
            aria-label="刷新记录"
            disabled={!id || loading}
            onClick={() => void load(true)}
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin motion-reduce:animate-none')} aria-hidden="true" />
            刷新
          </Button>
        }
      />
      {error && (
        <Alert className="mb-2.5" variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {loading && runs.length === 0 && (
        <p role="status" className="mb-2.5 text-sm text-muted-foreground">正在读取历史记录…</p>
      )}
      <div
        role="region"
        aria-label="集团填报历史"
        className="overflow-hidden rounded-xl border border-border bg-surface-group"
      >
        {runs.length > 0 ? (
          <ul className="m-0 list-none p-0">
            {runs.map((run, index) => {
              const meta = getRunMeta(run.status)
              const timeText = formatDateTime(run.updatedAt ?? run.finishedAt ?? run.startedAt)
              const triggerText = triggerLabels[run.trigger] ?? run.trigger ?? '未记录'
              return (
                <li key={run.runId} className="relative">
                  {index > 0 && <div aria-hidden="true" className="mx-4 h-px bg-border" />}
                  <button
                    type="button"
                    onClick={() => setSelectedRun(run)}
                    aria-label={`${timeText} ${triggerText} ${meta.label}`}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors outline-none hover:bg-surface-hover focus-visible:shadow-[var(--hig-focus-ring-inset)]"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="pa-settings-row-title text-foreground tabular-nums">{timeText}</span>
                        <span className="pa-settings-row-desc text-muted-foreground">{triggerText}</span>
                      </div>
                      <div className="pa-settings-row-desc text-muted-foreground tabular-nums">
                        填报日期：{run.targetDate || '未记录'}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {renderStatusIndicator(meta.label, meta.variant)}
                      <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
                    </div>
                  </button>
                </li>
              )
            })}
          </ul>
        ) : !loading && !error ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">
            {id ? '暂无执行记录。' : '请先配置文档连接。'}
          </p>
        ) : null}
      </div>

      <Sheet open={!!selectedRun} onOpenChange={open => { if (!open) setSelectedRun(null) }}>
        <SheetContent side="right" belowTitleBar aria-label="填报详情" className="overflow-y-auto sm:max-w-md">
          {selectedRun && selectedMeta && (
            <>
              <SheetHeader className="border-b border-border pb-4">
                <SheetTitle>填报详情</SheetTitle>
                <SheetDescription className="tabular-nums">
                  {selectedTriggerText} · {selectedRun.targetDate || '日期未记录'}
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-6 px-4 pb-6">
                <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <span className="pa-settings-row-desc text-muted-foreground">填报日期</span>
                    <span className="pa-settings-row-title text-foreground tabular-nums">{selectedRun.targetDate || '未记录'}</span>
                  </div>
                  <div aria-hidden="true" className="mx-4 h-px bg-border" />
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <span className="pa-settings-row-desc text-muted-foreground">执行时间</span>
                    <span className="pa-settings-row-title text-foreground tabular-nums">
                      {formatDateTime(selectedRun.updatedAt ?? selectedRun.finishedAt ?? selectedRun.startedAt, true)}
                    </span>
                  </div>
                  <div aria-hidden="true" className="mx-4 h-px bg-border" />
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <span className="pa-settings-row-desc text-muted-foreground">执行结果</span>
                    {renderStatusIndicator(selectedMeta.label, selectedMeta.variant)}
                  </div>
                </div>

                {selectedRun.failureAttribution?.summaryText && (
                  <Alert>
                    <AlertDescription>{selectedRun.failureAttribution.summaryText}</AlertDescription>
                  </Alert>
                )}

                {selectedRun.blockingError && (
                  <Alert variant="destructive">
                    <AlertDescription>
                      {sanitizeUserFacingMessage(selectedRun.blockingError.message, selectedRun.blockingError.code)}
                    </AlertDescription>
                  </Alert>
                )}

                <div>
                  <SectionHeader
                    as="h3"
                    title="指标写入明细"
                    actions={
                      onOpenBackfill && buildSheetBackfillContext(selectedRun) ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => {
                            const ctx = buildSheetBackfillContext(selectedRun)
                            if (ctx) {
                              setSelectedRun(null)
                              onOpenBackfill(ctx)
                            }
                          }}
                        >
                          核实并补填
                        </Button>
                      ) : undefined
                    }
                  />
                  {selectedRun.items.length > 0 ? (
                    <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
                      {selectedRun.items.map((item, index) => {
                        const itemMeta = getItemMeta(item.status)
                        const location = [item.target?.sheetName, item.target?.address]
                          .filter((part): part is string => Boolean(part && part.trim()))
                          .map(part => cleanParenSpacing(part))
                          .join(' / ')
                        const zeroValue = isZeroItemValue(item)
                        const cleanItemError = item.errorMessage
                          ? sanitizeUserFacingMessage(item.errorMessage, item.errorCode)
                          : null
                        return (
                          <div key={`${item.businessId}-${index}`}>
                            {index > 0 && <div aria-hidden="true" className="mx-4 h-px bg-border" />}
                            <div className="space-y-1 px-4 py-3">
                              <div className="flex items-center justify-between gap-3">
                                <div className="flex min-w-0 items-center gap-2">
                                  <span className="pa-settings-row-title truncate text-foreground">{item.businessName}</span>
                                  {renderStatusIndicator(itemMeta.label, itemMeta.variant)}
                                </div>
                                <span className={cn(
                                  'pa-settings-row-title shrink-0 text-right tabular-nums',
                                  zeroValue ? 'font-normal text-muted-foreground' : 'text-foreground',
                                )}>
                                  {formatItemValue(item)}
                                </span>
                              </div>
                              {location && (
                                <div className="pa-settings-row-desc text-muted-foreground tabular-nums">{location}</div>
                              )}
                              {item.recoveredByReadback === true && (
                                <p className="m-0 text-xs text-muted-foreground">二次核验已确认写入</p>
                              )}
                              {cleanItemError && (
                                <p className="m-0 text-xs break-words text-danger-text">{cleanItemError}</p>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <p className="rounded-xl border border-border bg-surface-group px-4 py-6 text-center text-sm text-muted-foreground">
                      此记录未包含指标明细。
                    </p>
                  )}
                </div>

                {selectedRun.attempts && selectedRun.attempts.length > 1 && (
                  <div>
                    <SectionHeader as="h3" title="重试记录" />
                    <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
                      {[...selectedRun.attempts]
                        .sort((a, b) => a.attemptIndex - b.attemptIndex)
                        .map((attempt, index) => {
                          const writtenCount = attempt.writtenItems?.length ?? 0
                          const pendingCount = attempt.pendingItems?.length ?? 0
                          const summaryParts: string[] = []
                          if (writtenCount > 0) summaryParts.push(`写入 ${writtenCount} 项`)
                          if (pendingCount > 0) summaryParts.push(`待处理 ${pendingCount} 项`)
                          if (attempt.blockingError?.message) {
                            summaryParts.push(sanitizeUserFacingMessage(attempt.blockingError.message, attempt.blockingError.code))
                          }
                          const summaryText = summaryParts.join(' · ') || '已核对，无变更'
                          return (
                            <div key={`${attempt.attemptIndex}-${attempt.startedAt}`}>
                              {index > 0 && <div aria-hidden="true" className="mx-4 h-px bg-border" />}
                              <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                                <span className="pa-settings-row-title shrink-0 text-foreground tabular-nums">
                                  {formatDateTime(attempt.startedAt, true)}
                                </span>
                                <span className="pa-settings-row-desc min-w-0 truncate text-right text-muted-foreground">
                                  {summaryText}
                                </span>
                              </div>
                            </div>
                          )
                        })}
                    </div>
                  </div>
                )}

                <details className="rounded-xl border border-border bg-surface-group px-4 py-3 text-xs text-muted-foreground">
                  <summary className="cursor-pointer font-medium select-none hover:text-foreground">
                    技术详情
                  </summary>
                  <div className="mt-2.5 space-y-2 break-all tabular-nums">
                    <div>运行编号：{selectedRun.runId}</div>
                    {selectedRun.blockingError?.code && (
                      <div>阻塞码：{selectedRun.blockingError.code}</div>
                    )}
                    {selectedRun.items.map((item, idx) => (
                      <div key={`tech-${item.businessId}-${idx}`} className="border-t border-border pt-1.5">
                        <div>{item.businessName}（{item.businessId}）· 状态：{item.status}</div>
                        {item.writeStage && <div>阶段：{item.writeStage}</div>}
                        {item.errorCode && <div>错误码：{item.errorCode}</div>}
                        {item.rawErrorCode && <div>原始错误码：{item.rawErrorCode}</div>}
                        {item.rawErrorMessage && <div>原始错误：{item.rawErrorMessage}</div>}
                        {item.recoveredByReadback !== undefined && item.recoveredByReadback !== null && (
                          <div>二次回读转正：{item.recoveredByReadback ? '是' : '否'}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </details>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}
