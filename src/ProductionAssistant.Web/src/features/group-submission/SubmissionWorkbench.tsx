import { useState, type ReactNode } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronRight,
  Clock,
  ExternalLink,
  Loader2,
  Lock,
  XCircle,
} from 'lucide-react'
import { cn } from '../../components/layout/utils'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { BusinessDatePicker } from './BusinessDatePicker'
import {
  deriveWorkbenchModel,
  type GroupSubmissionWorkbenchState,
  type StatusPrimaryAction,
  type StatusTone,
} from './state'
import type { NavigateInDocumentOptions } from '../../routes/navigation'
import { ROUTES } from '../../routes/routeTable'
import type { WorkbenchIssueItem } from './issue-copy'
import type { ExecutionRules, SubmissionReadiness } from './business-configuration.types'
import type { WeldMonthReminderData } from './weld-month-reminder'
import type {
  GroupSubmissionPrepareRunResult,
  GroupSubmissionRunRecord,
} from './types'

type BadgeVariant = 'success' | 'warning' | 'destructive' | 'outline' | 'secondary'

const TRIGGER_LABELS: Record<string, string> = {
  manual: '手动填报',
  automatic: '自动填报',
  scheduled: '自动填报',
}

const RUN_STATUS_META: Record<string, { label: string; variant: BadgeVariant }> = {
  completed: { label: '已完成', variant: 'success' },
  succeeded: { label: '已完成', variant: 'success' },
  partial: { label: '部分完成', variant: 'warning' },
  pending_auth: { label: '待授权', variant: 'warning' },
  uncertain: { label: '结果待确认', variant: 'warning' },
  failed: { label: '失败', variant: 'destructive' },
  blocked: { label: '已阻断', variant: 'destructive' },
}

const DATE_TIME_FORMAT = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function formatDateTime(value?: string | null): string {
  if (!value) return '未记录'
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) return value
  return DATE_TIME_FORMAT.format(new Date(parsed))
}

function StatusGlyph({ tone, spinning, state }: { tone: StatusTone; spinning?: boolean; state?: GroupSubmissionWorkbenchState }) {
  const toneClass =
    tone === 'success'
      ? 'bg-success/15 text-ok-text'
      : tone === 'warning'
        ? 'bg-warning/15 text-warn-text'
        : tone === 'destructive'
          ? 'bg-destructive/15 text-danger-text'
          : tone === 'info'
            ? 'bg-primary/15 text-primary'
            : 'bg-muted text-muted-foreground'

  return (
    <div
      aria-hidden="true"
      className={cn('flex size-11 shrink-0 items-center justify-center rounded-full', toneClass)}
    >
      {spinning ? (
        <Loader2 className="size-5 animate-spin motion-reduce:animate-none" />
      ) : state === 'norun' ? (
        <Clock className="size-5" />
      ) : tone === 'success' ? (
        <Check className="size-5" />
      ) : tone === 'warning' ? (
        <AlertTriangle className="size-5" />
      ) : tone === 'destructive' ? (
        <AlertCircle className="size-5" />
      ) : (
        <Clock className="size-5" />
      )}
    </div>
  )
}

function SeverityDot({ severity }: { severity: WorkbenchIssueItem['severity'] }) {
  const dotClass =
    severity === 'blocking'
      ? 'bg-destructive'
      : severity === 'decision'
        ? 'bg-warning'
        : 'bg-muted-foreground'
  return <span aria-hidden="true" className={cn('mt-1.5 size-2 shrink-0 rounded-full', dotClass)} />
}

export type SubmissionWorkbenchProps = {
  documentId?: string
  documentName?: string
  documentUrl?: string
  businessDate?: string
  defaultBusinessDate?: string
  isManualDate?: boolean
  configurationRevision?: number
  readiness?: SubmissionReadiness
  rules?: ExecutionRules
  plan?: GroupSubmissionPrepareRunResult | null
  activeRun?: GroupSubmissionRunRecord | null
  runs?: readonly GroupSubmissionRunRecord[]
  preparing?: boolean
  writing?: boolean
  openingDocument?: boolean
  loading?: boolean
  busyError?: { code: string; message?: string } | null
  writeFailureMessage?: string | null
  conflictDecisions?: Record<string, 'skip' | 'overwrite'>
  authorizingConflictId?: string | null
  error?: ReactNode
  tencentConnectionStatus?: string
  teableConnectionStatus?: string
  weldMonthReminder?: WeldMonthReminderData | null
  nowMs?: number
  onPrepareRun?: () => void
  onExecuteRun?: () => void
  onAuthorizeRunConflicts?: (runId: string, decisions: Record<string, 'overwrite' | 'skip'>) => void
  onRetryUnwritten?: (businessIds: string[]) => void
  onDateChange?: (nextDate: string) => void
  onResetDate?: () => void
  onConflictDecisionChange?: (businessId: string, decision: 'skip' | 'overwrite') => void
  onOpenDocument?: () => void
  onOpenHistory?: () => void
  onConfigure?: () => void
  onOpenSettings?: (item: 'tencent' | 'teable') => void
  onNavigateModule?: (routeTag: string, params?: NavigateInDocumentOptions) => void
}

export function SubmissionWorkbench({
  documentId,
  documentName,
  documentUrl,
  businessDate,
  defaultBusinessDate,
  isManualDate = false,
  configurationRevision,
  readiness,
  rules,
  plan = null,
  activeRun = null,
  runs = [],
  preparing = false,
  writing = false,
  openingDocument = false,
  loading = false,
  busyError = null,
  writeFailureMessage = null,
  conflictDecisions = {},
  authorizingConflictId = null,
  error,
  tencentConnectionStatus,
  teableConnectionStatus,
  weldMonthReminder = null,
  nowMs,
  onPrepareRun,
  onExecuteRun,
  onAuthorizeRunConflicts,
  onRetryUnwritten,
  onDateChange,
  onResetDate,
  onConflictDecisionChange,
  onOpenDocument,
  onOpenHistory,
  onConfigure,
  onOpenSettings,
  onNavigateModule,
}: SubmissionWorkbenchProps) {
  const [normalExpanded, setNormalExpanded] = useState(false)

  const model = deriveWorkbenchModel({
    preparing,
    writing,
    plan,
    activeRun,
    busyError,
    writeFailureMessage,
    conflictDecisions,
    runs,
    documentId,
    documentUrl,
    businessDate,
    configurationRevision,
    readiness,
    rules,
    tencentConnectionStatus,
    teableConnectionStatus,
    nowMs,
  })

  const resolvedDocName = plan?.document?.documentName?.trim() || documentName?.trim() || (documentUrl ? '腾讯文档' : '未配置目标文档')
  const resolvedDate = plan?.targetDate?.trim() || businessDate?.trim() || '未记录日期'
  const inputDateValue = /^\d{4}-\d{2}-\d{2}$/.test(resolvedDate) ? resolvedDate : ''
  const showManualBadge = isManualDate || (Boolean(defaultBusinessDate) && Boolean(inputDateValue) && inputDateValue !== defaultBusinessDate)
  const hasDocumentUrl = Boolean(plan?.document?.documentUrl?.trim() || documentUrl?.trim())
  const isActionLocked = preparing || writing || model.state === 'busy'

  const handlePrimaryAction = (action: StatusPrimaryAction) => {
    switch (action.kind) {
      case 'prepare':
        onPrepareRun?.()
        break
      case 'execute':
        onExecuteRun?.()
        break
      case 'authorize-run-conflicts':
        onAuthorizeRunConflicts?.(action.runId, action.decisions)
        break
      case 'retry-unwritten':
        onRetryUnwritten?.(action.businessIds)
        break
      case 'history':
        onOpenHistory?.()
        break
      case 'settings':
        onOpenSettings?.(action.item)
        break
      case 'configure':
        onConfigure?.()
        break
    }
  }

  const renderIssueAction = (item: WorkbenchIssueItem) => {
    const action = item.action
    switch (action.kind) {
      case 'navigate':
        return (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0 gap-1 text-primary hover:text-primary"
            onClick={() => onNavigateModule?.(action.routeTag, action.params)}
          >
            {action.label}
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </Button>
        )
      case 'open-document':
        return (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0 gap-1"
            disabled={!hasDocumentUrl || openingDocument}
            onClick={() => onOpenDocument?.()}
          >
            {action.label}
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </Button>
        )
      case 'configure':
        return (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0 gap-1 text-primary hover:text-primary"
            onClick={() => onConfigure?.()}
          >
            {action.label}
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </Button>
        )
      case 'open-settings':
        return (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0 gap-1"
            onClick={() => onOpenSettings?.(action.item)}
          >
            {action.label}
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </Button>
        )
      case 'conflict-decision': {
        const decision = conflictDecisions[action.businessId] ?? 'skip'
        const isAuthorizing = authorizingConflictId === action.businessId
        return (
          <div
            role="group"
            aria-label={`${item.title}冲突处理`}
            className="inline-flex shrink-0 items-center rounded-md border border-border bg-muted p-0.5"
          >
            <button
              type="button"
              aria-pressed={decision === 'skip'}
              disabled={isActionLocked || isAuthorizing}
              onClick={() => onConflictDecisionChange?.(action.businessId, 'skip')}
              className={cn(
                'rounded-sm px-2.5 py-1 text-xs font-medium transition-colors outline-none focus-visible:shadow-[var(--hig-focus-ring)] disabled:opacity-50',
                decision === 'skip'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              跳过
            </button>
            <button
              type="button"
              aria-pressed={decision === 'overwrite'}
              disabled={isActionLocked || isAuthorizing}
              onClick={() => onConflictDecisionChange?.(action.businessId, 'overwrite')}
              className={cn(
                'rounded-sm px-2.5 py-1 text-xs font-medium transition-colors outline-none focus-visible:shadow-[var(--hig-focus-ring)] disabled:opacity-50',
                decision === 'overwrite'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              覆盖
            </button>
          </div>
        )
      }
      case 'readonly-tag':
        return (
          <Badge variant="warning" className="shrink-0">
            {action.label}
          </Badge>
        )
    }
  }

  const latestRun = model.latestRun
  const latestRunMeta = latestRun
    ? (RUN_STATUS_META[latestRun.status] ?? { label: latestRun.status || '未知', variant: 'outline' as const })
    : null

  return (
    <div className="space-y-6" data-workbench-state={model.state}>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <section
        aria-label="填报状态"
        aria-busy={loading && !plan ? true : undefined}
        className="overflow-hidden rounded-xl border border-border bg-surface-group"
      >
        {loading && !plan ? (
          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4">
            <div className="flex min-w-0 flex-1 items-center gap-3.5">
              <div aria-hidden="true" className="size-11 shrink-0 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
              <div className="min-w-0 flex-1 space-y-2">
                <span className="sr-only">正在读取配置…</span>
                <div aria-hidden="true" className="h-4 w-36 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />
                <div aria-hidden="true" className="h-3.5 w-56 max-w-full animate-pulse rounded-md bg-muted motion-reduce:animate-none" />
              </div>
            </div>
            <div aria-hidden="true" className="h-8 w-24 shrink-0 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4">
            <div className="flex min-w-0 flex-1 items-center gap-3.5">
              <StatusGlyph
                tone={model.tone}
                spinning={model.state === 'running' || model.state === 'writing' || model.state === 'busy'}
                state={model.state}
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <h2 className="m-0 text-base font-semibold leading-snug text-foreground">
                  {model.title}
                </h2>
                <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                  {model.description}
                </p>
              </div>
            </div>

            {model.primaryAction && (
              <Button
                type="button"
                variant={model.primaryAction.variant}
                size="sm"
                className="shrink-0 gap-1.5"
                disabled={isActionLocked}
                onClick={() => handlePrimaryAction(model.primaryAction!)}
              >
                {model.primaryAction.label}
                {model.primaryAction.kind === 'settings' && (
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                )}
              </Button>
            )}
          </div>
        )}

        <div aria-hidden="true" className="mx-4 h-px bg-black/[0.06] dark:bg-white/[0.08]" />

        <div
          aria-label="目标文档信息"
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2.5"
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-muted-foreground">
            <div className="inline-flex shrink-0 flex-nowrap items-center gap-1.5">
              <span className="shrink-0 whitespace-nowrap">数据日期</span>
              {onDateChange ? (
                <>
                  <BusinessDatePicker
                    id="workbench-target-date"
                    label="数据日期"
                    value={inputDateValue}
                    invalid={false}
                    disabled={isActionLocked || loading}
                    triggerClassName="h-7 w-auto shrink-0 gap-1.5 px-2.5 text-xs whitespace-nowrap"
                    popoverClassName="w-64"
                    onChange={next => {
                      if (next) onDateChange(next)
                    }}
                  />
                  <span className="sr-only">{resolvedDate}</span>
                  {showManualBadge && (
                    <>
                      <Badge variant="secondary" className="shrink-0 whitespace-nowrap">
                        手动选择
                      </Badge>
                      {onResetDate && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 shrink-0 whitespace-nowrap px-2 text-xs text-muted-foreground hover:text-foreground"
                          disabled={isActionLocked || loading}
                          onClick={() => onResetDate()}
                        >
                          恢复默认
                        </Button>
                      )}
                    </>
                  )}
                </>
              ) : (
                <span className="shrink-0 whitespace-nowrap font-medium text-foreground tabular-nums" aria-label="数据日期">
                  {resolvedDate}
                </span>
              )}
            </div>
            <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-border" />
            <div className="flex min-w-0 items-center gap-1">
              <span className="shrink-0 whitespace-nowrap">目标文档：</span>
              <span className="min-w-0 truncate font-medium text-foreground" title={resolvedDocName}>
                {resolvedDocName}
              </span>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 shrink-0 gap-1 rounded-md border-black/10 bg-white px-2.5 text-xs font-medium whitespace-nowrap text-foreground shadow-[0_1px_1px_rgba(0,0,0,0.04)] outline-none hover:bg-neutral-50 focus-visible:shadow-[var(--hig-focus-ring)] active:scale-[0.99] dark:border-white/10 dark:bg-neutral-800 dark:hover:bg-neutral-700/80"
            disabled={!hasDocumentUrl || openingDocument || loading}
            onClick={() => onOpenDocument?.()}
          >
            打开文档
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </section>

      {!model.hideDetails && model.dbConnectionAlert && (
        <section aria-label="数据库连接状态" className="space-y-2.5">
          <h3 className="pa-settings-group-title mb-0 text-foreground">数据库连接</h3>
          <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-destructive" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="pa-settings-row-title text-foreground">数据库连接</div>
                  <p className="pa-settings-row-desc m-0 text-muted-foreground">
                    {model.dbConnectionAlert.reason}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0 gap-1"
                onClick={() => onOpenSettings?.('teable')}
              >
                {model.dbConnectionAlert.actionLabel}
                <ExternalLink className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </section>
      )}

      {!model.hideDetails && model.actionRequired.length > 0 && (
        <section aria-label="需要处理的异常" className="space-y-2.5">
          <h3 className="pa-settings-group-title mb-0 text-foreground tabular-nums">
            需要处理 · {model.actionRequired.length} 项
          </h3>
          <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
            {model.actionRequired.map((item, index) => (
              <div key={item.key}>
                {index > 0 && <div aria-hidden="true" className="mx-4 h-px bg-border" />}
                <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <SeverityDot severity={item.severity} />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="pa-settings-row-title text-foreground">{item.title}</div>
                      <p className="pa-settings-row-desc m-0 text-muted-foreground">{item.reason}</p>
                      {item.technicalDetail && (
                        <details className="pt-0.5 text-xs text-muted-foreground">
                          <summary className="cursor-pointer select-none hover:text-foreground">
                            技术详情
                          </summary>
                          <p className="mt-1 mb-0 break-all">{item.technicalDetail}</p>
                        </details>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center self-center">
                    {renderIssueAction(item)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {!model.hideDetails && model.autoSkipped.length > 0 && (
        <section aria-label="已自动跳过" className="space-y-2.5">
          <h3 className="pa-settings-group-title mb-0 text-foreground tabular-nums">
            已自动跳过 · {model.autoSkipped.length} 项
          </h3>
          <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
            {model.autoSkipped.map((item, index) => (
              <div key={item.key}>
                {index > 0 && <div aria-hidden="true" className="mx-4 h-px bg-border" />}
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-muted-foreground" />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="pa-settings-row-title text-foreground">{item.title}</div>
                      <p className="pa-settings-row-desc m-0 text-muted-foreground">{item.reason}</p>
                    </div>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                    <Lock className="size-3.5" aria-hidden="true" />
                    {item.tag}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {!model.hideDetails && model.normalItems.length > 0 && (
        <section aria-label="正常核对明细" className="space-y-2.5">
          <button
            type="button"
            aria-expanded={normalExpanded}
            onClick={() => setNormalExpanded(current => !current)}
            className="flex items-center gap-1 rounded-sm px-1 py-0.5 text-xs font-semibold text-foreground transition-colors outline-none hover:text-primary focus-visible:shadow-[var(--hig-focus-ring)]"
          >
            <ChevronRight
              className={cn('size-3.5 transition-transform', normalExpanded && 'rotate-90')}
              aria-hidden="true"
            />
            <span className="tabular-nums">
              {model.writtenSummaryLabel
                ? model.writtenSummaryLabel
                : model.readyItems.length > 0 && model.alreadySameItems.length > 0
                  ? `待写入 ${model.readyItems.length} 项，另有 ${model.alreadySameItems.length} 项已一致无需写入`
                  : model.readyItems.length > 0
                    ? `待写入 ${model.readyItems.length} 项`
                    : `已有 ${model.alreadySameItems.length} 项一致，无需写入`}
            </span>
          </button>

          {normalExpanded && (
            <div className="overflow-hidden rounded-lg border border-border bg-surface-group">
              {[...model.readyItems, ...model.alreadySameItems].map((item, index) => (
                <div key={item.key}>
                  {index > 0 && <div aria-hidden="true" className="mx-4 h-px bg-border" />}
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="pa-settings-row-title truncate text-foreground">
                        {item.title}
                      </span>
                      <Badge variant={item.alreadySame ? 'outline' : 'secondary'} className="shrink-0">
                        {item.alreadySame ? '已一致' : model.state === 'mixed' ? '已写入' : '待写入'}
                      </Badge>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="pa-settings-row-title text-right text-foreground tabular-nums">
                        {item.valueText} {item.unit}
                      </span>
                      <Check className="size-4 text-ok-text" aria-hidden="true" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {weldMonthReminder && (
        <section aria-label="提醒" className="space-y-2.5">
          <h3 className="pa-settings-group-title mb-0 text-foreground">提醒</h3>
          <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
            <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-warning" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="pa-settings-row-title text-foreground">
                    下个月的焊接数据还没有分解
                  </div>
                  <p className="pa-settings-row-desc m-0 text-muted-foreground">
                    {weldMonthReminder.monthNumber} 月的每日焊接量要在月底前分解好，否则 1 日起每天都会缺焊接量
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center self-center">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="shrink-0 gap-1 text-primary hover:text-primary"
                  onClick={() =>
                    onNavigateModule?.(ROUTES.dailyWeld, {
                      month: weldMonthReminder.targetMonth,
                      source: 'group-submission',
                    })
                  }
                >
                  去每日焊接
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>
          </div>
        </section>
      )}

      {model.showLastRun && latestRun && latestRunMeta && (
        <section aria-label="最近一次运行" className="space-y-2.5">
          <h3 className="pa-settings-group-title mb-0 text-foreground">最近一次运行</h3>
          <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
            <button
              type="button"
              onClick={() => onOpenHistory?.()}
              className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors outline-none hover:bg-surface-hover focus-visible:shadow-[var(--hig-focus-ring-inset)]"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="pa-settings-row-title text-foreground tabular-nums">
                    {formatDateTime(latestRun.updatedAt ?? latestRun.finishedAt ?? latestRun.startedAt)}
                  </span>
                  <span className="pa-settings-row-desc text-muted-foreground">
                    {TRIGGER_LABELS[latestRun.trigger] ?? latestRun.trigger ?? '手动填报'}
                  </span>
                </div>
                <div className="pa-settings-row-desc text-muted-foreground tabular-nums">
                  填报日期：{latestRun.targetDate || '未记录'}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {latestRunMeta.variant === 'success' ? (
                  <span data-slot="badge" data-variant="success" className="inline-flex items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-400">
                    <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
                    {latestRunMeta.label}
                  </span>
                ) : latestRunMeta.variant === 'warning' ? (
                  <span data-slot="badge" data-variant="warning" className="inline-flex w-fit shrink-0 items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                    <AlertTriangle aria-hidden="true" className="size-3 shrink-0" />
                    {latestRunMeta.label}
                  </span>
                ) : latestRunMeta.variant === 'destructive' ? (
                  <span data-slot="badge" data-variant="destructive" className="inline-flex w-fit shrink-0 items-center gap-1 rounded-full bg-red-500/12 px-2 py-0.5 text-xs font-medium text-red-700 dark:text-red-400">
                    <XCircle aria-hidden="true" className="size-3 shrink-0" />
                    {latestRunMeta.label}
                  </span>
                ) : (
                  <span data-slot="badge" data-variant={latestRunMeta.variant} className="inline-flex items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-400">
                    <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-neutral-400 dark:bg-neutral-500" />
                    {latestRunMeta.label}
                  </span>
                )}
                <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
              </div>
            </button>
          </div>
        </section>
      )}
    </div>
  )
}
