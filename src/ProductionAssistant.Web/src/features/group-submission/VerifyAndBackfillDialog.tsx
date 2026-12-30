import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, ExternalLink, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { invoke } from '../../bridge/index'
import { cn } from '../../components/layout/utils'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Button } from '../../components/ui/button'
import { Checkbox } from '../../components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog'
import { Skeleton } from '../../components/ui/skeleton'
import { formatNumericDisplay, sanitizeUserFacingMessage } from './issue-copy'
import type {
  GroupSubmissionPlanItem,
  GroupSubmissionPrepareRunResult,
  GroupSubmissionRunRecord,
} from './types'

export type VerifyAndBackfillDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  documentId?: string
  targetDate: string
  hasDocumentUrl?: boolean
  candidateBusinessIds: string[]
  uncertainBusinessIds: string[]
  notWrittenBusinessIds: string[]
  onOpenDocument?: () => void
  onCompleted?: (run: GroupSubmissionRunRecord) => void
}

function formatTargetLocation(item: GroupSubmissionPlanItem): string {
  const parts = [item.target?.sheetName, item.target?.address]
    .filter((p): p is string => Boolean(p && p.trim()))
  return parts.join(' / ')
}

function formatTargetValue(item: GroupSubmissionPlanItem): string {
  const numText = formatNumericDisplay(item.sourceValue?.text, item.sourceValue?.rawNumber)
  const unit = item.sourceValue?.unit?.trim() || '吨'
  return numText === '—' ? '—' : `${numText} ${unit}`
}

function describeBlockedItem(item: GroupSubmissionPlanItem): string {
  if (item.status === 'conflict') {
    const existing = item.existing?.displayText?.trim() || item.existing?.rawValue?.trim() || '已有内容'
    return `表格已有「${existing}」，与待填值不同，请打开文档或返回概览页处理冲突`
  }
  if (item.existing?.hasFormula || item.reason?.code === 'TargetCellHasFormula') {
    return '目标单元格包含公式，系统已禁止覆盖'
  }
  if (item.status === 'missing_data' || item.reason?.code === 'MissingData') {
    return '当日暂无可填报数据，请先补充业务记录'
  }
  return sanitizeUserFacingMessage(item.reason?.message, item.reason?.code, '当前不可自动补填，请打开文档确认')
}

export function VerifyAndBackfillDialog({
  open,
  onOpenChange,
  documentId,
  targetDate,
  hasDocumentUrl = false,
  candidateBusinessIds,
  uncertainBusinessIds,
  notWrittenBusinessIds,
  onOpenDocument,
  onCompleted,
}: VerifyAndBackfillDialogProps) {
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [plan, setPlan] = useState<GroupSubmissionPrepareRunResult | null>(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [alreadySameExpanded, setAlreadySameExpanded] = useState(false)
  const requestSeqRef = useRef(0)

  const uncertainSet = useMemo(() => new Set(uncertainBusinessIds), [uncertainBusinessIds])
  const notWrittenSet = useMemo(() => new Set(notWrittenBusinessIds), [notWrittenBusinessIds])

  useEffect(() => {
    if (!open || !targetDate) return
    const reqId = ++requestSeqRef.current
    setLoading(true)
    setSubmitting(false)
    setError('')
    setPlan(null)
    setSelectedIds([])
    setAlreadySameExpanded(false)

    void invoke<GroupSubmissionPrepareRunResult>(
      'groupSubmission.prepareRun',
      {
        ...(documentId ? { documentId } : {}),
        targetDate,
        ...(candidateBusinessIds.length > 0 ? { businessIds: candidateBusinessIds } : {}),
        trigger: 'manual',
      },
      60000,
    ).then(result => {
      if (requestSeqRef.current !== reqId) return
      setPlan(result)
      if (result.blockingError?.message) {
        setError(sanitizeUserFacingMessage(result.blockingError.message, result.blockingError.code, '暂时无法读取表格最新状态，请稍后重试。'))
        return
      }
      // 仅对确认未填报/写入前失败且实时为空的项默认勾选；原待核实项（uncertain）默认不勾选。
      const defaults = (result.items ?? [])
        .filter(item =>
          item.status === 'ready_to_write' &&
          item.action === 'write' &&
          !uncertainSet.has(item.businessId) &&
          (notWrittenSet.has(item.businessId) || true),
        )
        .map(item => item.businessId)
      setSelectedIds(defaults)
    }).catch(failure => {
      if (requestSeqRef.current !== reqId) return
      setError(failure instanceof Error ? failure.message : '读取表格最新状态失败，请重试。')
    }).finally(() => {
      if (requestSeqRef.current === reqId) setLoading(false)
    })
  }, [open, documentId, targetDate, candidateBusinessIds, uncertainSet, notWrittenSet])

  const writableItems = useMemo(
    () => (plan?.items ?? []).filter(item => item.status === 'ready_to_write' && item.action === 'write'),
    [plan],
  )
  const confirmedNotWrittenItems = useMemo(
    () => writableItems.filter(item => !uncertainSet.has(item.businessId)),
    [writableItems, uncertainSet],
  )
  const uncertainEmptyItems = useMemo(
    () => writableItems.filter(item => uncertainSet.has(item.businessId)),
    [writableItems, uncertainSet],
  )
  const alreadySameItems = useMemo(
    () => (plan?.items ?? []).filter(item => item.status === 'already_same'),
    [plan],
  )
  const blockedItems = useMemo(
    () => (plan?.items ?? []).filter(
      item => !(item.status === 'ready_to_write' && item.action === 'write') && item.status !== 'already_same',
    ),
    [plan],
  )

  const toggleItem = (businessId: string, checked: boolean) => {
    setSelectedIds(current => {
      if (checked) return current.includes(businessId) ? current : [...current, businessId]
      return current.filter(id => id !== businessId)
    })
  }

  const handleSubmit = async () => {
    if (selectedIds.length === 0 || submitting || loading) return
    setSubmitting(true)
    setError('')
    try {
      const allWritableIds = writableItems.map(item => item.businessId)
      const isExactFullSet =
        selectedIds.length === allWritableIds.length &&
        allWritableIds.every(id => selectedIds.includes(id))

      let tokenToExecute = isExactFullSet ? plan?.planToken ?? null : null
      if (!tokenToExecute) {
        const subsetPlan = await invoke<GroupSubmissionPrepareRunResult>(
          'groupSubmission.prepareRun',
          {
            ...(documentId ? { documentId } : {}),
            targetDate,
            businessIds: selectedIds,
            trigger: 'manual',
          },
          60000,
        )
        if (subsetPlan.blockingError?.message) {
          setError(sanitizeUserFacingMessage(subsetPlan.blockingError.message, subsetPlan.blockingError.code))
          return
        }
        if (!subsetPlan.planToken) {
          toast.info('所选指标在表格中已一致，无需重复补填。')
          onOpenChange(false)
          return
        }
        tokenToExecute = subsetPlan.planToken
      }

      const run = await invoke<GroupSubmissionRunRecord>(
        'groupSubmission.executeRun',
        {
          planToken: tokenToExecute,
          conflictDecisions: {},
        },
        120000,
      )
      onCompleted?.(run)
      if (run.status === 'completed' || run.status === 'succeeded') {
        toast.success('已完成所选指标补填')
      } else {
        toast.warning('部分指标已处理，请查看最新状态')
      }
      onOpenChange(false)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '补填执行失败，请重试。')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!submitting) onOpenChange(next) }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>核实并补填</DialogTitle>
          <DialogDescription className="tabular-nums">
            业务日期：{targetDate} · 请对照共享表实际内容勾选确认未填报的指标进行安全补填。
          </DialogDescription>
        </DialogHeader>

        {loading && (
          <div className="space-y-3 py-2" aria-busy="true">
            <span className="sr-only">正在读取表格实时状态…</span>
            <Skeleton className="h-12 w-full rounded-lg motion-reduce:animate-none" />
            <Skeleton className="h-12 w-full rounded-lg motion-reduce:animate-none" />
            <Skeleton className="h-12 w-full rounded-lg motion-reduce:animate-none" />
          </div>
        )}

        {!loading && error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {!loading && plan && !error && (
          <div className="space-y-4">
            {confirmedNotWrittenItems.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-foreground tabular-nums">
                  确认未填报项 · {confirmedNotWrittenItems.length} 项（可安全补填）
                </div>
                <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface-group">
                  {confirmedNotWrittenItems.map(item => {
                    const checked = selectedIds.includes(item.businessId)
                    const location = formatTargetLocation(item)
                    return (
                      <label
                        key={item.businessId}
                        className="flex cursor-pointer items-start gap-3 px-3.5 py-2.5 transition-colors hover:bg-surface-hover"
                      >
                        <Checkbox
                          checked={checked}
                          disabled={submitting}
                          onCheckedChange={val => toggleItem(item.businessId, val === true)}
                          className="mt-0.5"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-medium text-foreground">{item.businessName}</span>
                            <span className="text-sm font-medium text-foreground tabular-nums">
                              {formatTargetValue(item)}
                            </span>
                          </div>
                          <div className="text-xs text-muted-foreground tabular-nums">
                            {location ? `${location} · ` : ''}表格当前为空
                          </div>
                        </div>
                      </label>
                    )
                  })}
                </div>
              </div>
            )}

            {uncertainEmptyItems.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-foreground tabular-nums">
                  待核实项 · {uncertainEmptyItems.length} 项（请对照表格确认后勾选）
                </div>
                <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface-group">
                  {uncertainEmptyItems.map(item => {
                    const checked = selectedIds.includes(item.businessId)
                    const location = formatTargetLocation(item)
                    return (
                      <label
                        key={item.businessId}
                        className="flex cursor-pointer items-start gap-3 px-3.5 py-2.5 transition-colors hover:bg-surface-hover"
                      >
                        <Checkbox
                          checked={checked}
                          disabled={submitting}
                          onCheckedChange={val => toggleItem(item.businessId, val === true)}
                          className="mt-0.5"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-medium text-foreground">{item.businessName}</span>
                            <span className="text-sm font-medium text-foreground tabular-nums">
                              {formatTargetValue(item)}
                            </span>
                          </div>
                          <div className="text-xs text-warn-text tabular-nums">
                            {location ? `${location} · ` : ''}表格当前为空，请核实确实未写入后再勾选
                          </div>
                        </div>
                      </label>
                    )
                  })}
                </div>
              </div>
            )}

            {blockedItems.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-foreground tabular-nums">
                  不可直接补填 · {blockedItems.length} 项
                </div>
                <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface-group">
                  {blockedItems.map(item => {
                    const location = formatTargetLocation(item)
                    return (
                      <div key={item.businessId} className="flex items-start gap-3 px-3.5 py-2.5">
                        <Checkbox checked={false} disabled className="mt-0.5" aria-label={`${item.businessName}不可勾选`} />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-medium text-foreground">{item.businessName}</span>
                            <span className="text-xs text-muted-foreground tabular-nums">
                              {location || '未定位'}
                            </span>
                          </div>
                          <div className="text-xs text-danger-text">
                            {describeBlockedItem(item)}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {alreadySameItems.length > 0 && (
              <div className="space-y-2">
                <button
                  type="button"
                  aria-expanded={alreadySameExpanded}
                  onClick={() => setAlreadySameExpanded(v => !v)}
                  className="flex items-center gap-1 rounded-sm px-1 py-0.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:shadow-[var(--hig-focus-ring)]"
                >
                  <ChevronRight
                    className={cn('size-3.5 transition-transform', alreadySameExpanded && 'rotate-90')}
                    aria-hidden="true"
                  />
                  <span className="tabular-nums">另有 {alreadySameItems.length} 项已一致</span>
                </button>
                {alreadySameExpanded && (
                  <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface-group">
                    {alreadySameItems.map(item => (
                      <div key={item.businessId} className="flex items-center justify-between gap-3 px-3.5 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
                          <span className="truncate text-xs text-muted-foreground">{item.businessName}</span>
                        </div>
                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                          {formatTargetValue(item)} · 已一致
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {writableItems.length === 0 && blockedItems.length === 0 && alreadySameItems.length === 0 && (
              <p className="py-4 text-center text-sm text-muted-foreground">暂无可核实的指标。</p>
            )}
          </div>
        )}

        <DialogFooter className="flex-wrap items-center justify-between gap-2 sm:justify-between">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1"
            disabled={!hasDocumentUrl || submitting}
            onClick={() => onOpenDocument?.()}
          >
            打开文档
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={loading || submitting || selectedIds.length === 0}
              onClick={() => void handleSubmit()}
            >
              {submitting && <Loader2 className="mr-1.5 size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
              <span className="tabular-nums">补填已选 {selectedIds.length} 项</span>
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
