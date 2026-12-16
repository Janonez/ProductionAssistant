import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useLocalData } from '../../app/LocalData'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Badge } from '../../components/ui/badge'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../components/ui/sheet'
import { sortRunsByUpdatedAt } from './state'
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

const dateTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

function formatDateTime(value?: string | null): string {
  if (!value) return '未记录'
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) return value
  return dateTimeFormat.format(new Date(parsed))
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

export function SubmissionHistory({
  id,
  refreshNonce = 0,
  onLoadingChange,
}: {
  id?: string
  refreshNonce?: number
  onLoadingChange?: (loading: boolean) => void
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

  return (
    <div className="space-y-4">
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {loading && runs.length === 0 && (
        <p role="status" className="text-sm text-muted-foreground">正在读取历史记录…</p>
      )}
      <div
        role="region"
        aria-label="集团填报历史"
        className="overflow-hidden rounded-lg border border-border bg-surface-group"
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
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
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
                      <Badge variant={meta.variant}>{meta.label}</Badge>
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
                  {selectedRun.targetDate || '日期未记录'} · {formatDateTime(selectedRun.updatedAt ?? selectedRun.finishedAt ?? selectedRun.startedAt)}
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-5 px-4 pb-6">
                <div className="overflow-hidden rounded-lg border border-border bg-surface-group">
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <span className="pa-settings-row-desc text-muted-foreground">填报日期</span>
                    <span className="pa-settings-row-title text-foreground tabular-nums">{selectedRun.targetDate || '未记录'}</span>
                  </div>
                  <div aria-hidden="true" className="mx-4 h-px bg-border" />
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <span className="pa-settings-row-desc text-muted-foreground">执行时间</span>
                    <span className="pa-settings-row-title text-foreground tabular-nums">
                      {formatDateTime(selectedRun.updatedAt ?? selectedRun.finishedAt ?? selectedRun.startedAt)}
                    </span>
                  </div>
                  <div aria-hidden="true" className="mx-4 h-px bg-border" />
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <span className="pa-settings-row-desc text-muted-foreground">执行方式</span>
                    <span className="pa-settings-row-title text-foreground">
                      {triggerLabels[selectedRun.trigger] ?? selectedRun.trigger ?? '未记录'}
                    </span>
                  </div>
                  <div aria-hidden="true" className="mx-4 h-px bg-border" />
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <span className="pa-settings-row-desc text-muted-foreground">执行结果</span>
                    <Badge variant={selectedMeta.variant}>{selectedMeta.label}</Badge>
                  </div>
                </div>

                {selectedRun.blockingError && (
                  <Alert variant="destructive">
                    <AlertDescription>{selectedRun.blockingError.message}</AlertDescription>
                  </Alert>
                )}

                <div className="space-y-2">
                  <h3 className="pa-settings-group-title mb-0 text-foreground">指标写入明细</h3>
                  {selectedRun.items.length > 0 ? (
                    <div className="overflow-hidden rounded-lg border border-border bg-surface-group">
                      {selectedRun.items.map((item, index) => {
                        const itemMeta = getItemMeta(item.status)
                        const location = [item.target?.sheetName, item.target?.address].filter(Boolean).join(' · ')
                        return (
                          <div key={`${item.businessId}-${index}`}>
                            {index > 0 && <div aria-hidden="true" className="mx-4 h-px bg-border" />}
                            <div className="space-y-1 px-4 py-3">
                              <div className="flex items-center justify-between gap-3">
                                <div className="flex min-w-0 items-center gap-2">
                                  <span className="pa-settings-row-title truncate text-foreground">{item.businessName}</span>
                                  <Badge variant={itemMeta.variant}>{itemMeta.label}</Badge>
                                </div>
                                <span className="pa-settings-row-title shrink-0 text-right text-foreground tabular-nums">
                                  {formatItemValue(item)}
                                </span>
                              </div>
                              {location && (
                                <div className="pa-settings-row-desc text-muted-foreground">{location}</div>
                              )}
                              {item.errorMessage && (
                                <p className="m-0 text-xs break-words text-danger-text">{item.errorMessage}</p>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <p className="rounded-lg border border-border bg-surface-group px-4 py-6 text-center text-sm text-muted-foreground">
                      此记录未包含指标明细。
                    </p>
                  )}
                </div>

                {selectedRun.attempts && selectedRun.attempts.length > 1 && (
                  <div className="space-y-2">
                    <h3 className="pa-settings-group-title mb-0 text-foreground">重试记录</h3>
                    <div className="overflow-hidden rounded-lg border border-border bg-surface-group">
                      {[...selectedRun.attempts]
                        .sort((a, b) => a.attemptIndex - b.attemptIndex)
                        .map((attempt, index) => {
                          const writtenCount = attempt.writtenItems?.length ?? 0
                          const pendingCount = attempt.pendingItems?.length ?? 0
                          const summaryParts: string[] = []
                          if (writtenCount > 0) summaryParts.push(`写入 ${writtenCount} 项`)
                          if (pendingCount > 0) summaryParts.push(`待处理 ${pendingCount} 项`)
                          if (attempt.blockingError?.message) summaryParts.push(attempt.blockingError.message)
                          const summaryText = summaryParts.join(' · ') || '已核对，无变更'
                          return (
                            <div key={`${attempt.attemptIndex}-${attempt.startedAt}`}>
                              {index > 0 && <div aria-hidden="true" className="mx-4 h-px bg-border" />}
                              <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                                <span className="pa-settings-row-title shrink-0 text-foreground tabular-nums">
                                  {formatDateTime(attempt.startedAt)}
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
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}
