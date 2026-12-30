import type { ExecutionRules, SubmissionReadiness } from './business-configuration.types'
import {
  buildRunIssueItems,
  buildWorkbenchIssues,
  resolveIssueCopy,
  type WorkbenchAutoSkippedItem,
  type WorkbenchIssueItem,
  type WorkbenchNormalItem,
} from './issue-copy'
import type {
  GroupSubmissionPrepareRunResult,
  GroupSubmissionRunRecord,
} from './types'

export type GroupSubmissionWorkbenchState =
  | 'done'
  | 'uptodate'
  | 'issues_manual'
  | 'unfetched'
  | 'login'
  | 'dbfail'
  | 'expired'
  | 'running'
  | 'clean'
  | 'writing'
  | 'partial'
  | 'uncertain'
  | 'failed'
  | 'busy'
  | 'scheduled_waiting'
  | 'scheduled_retrying'
  | 'issues_auto'
  | 'mixed'
  | 'norun'

export type StatusTone = 'success' | 'warning' | 'destructive' | 'info' | 'neutral'

export type BackfillContext = {
  targetDate: string
  businessIds: string[]
  uncertainBusinessIds: string[]
  notWrittenBusinessIds: string[]
}

export type StatusPrimaryAction =
  | { kind: 'prepare'; label: string; variant: 'default' | 'outline' }
  | { kind: 'execute'; label: string; variant: 'default' | 'outline' }
  | { kind: 'authorize-run-conflicts'; runId: string; decisions: Record<string, 'overwrite' | 'skip'>; label: string; variant: 'default' | 'outline' }
  | { kind: 'open-backfill'; label: string; variant: 'default' | 'outline'; backfill: BackfillContext }
  | { kind: 'retry-unwritten'; label: string; variant: 'default' | 'outline'; businessIds: string[] }
  | { kind: 'history'; label: string; variant: 'default' | 'outline' }
  | { kind: 'settings'; item: 'tencent' | 'teable'; label: string; variant: 'default' | 'outline' }
  | { kind: 'configure'; label: string; variant: 'default' | 'outline' }

export type DbConnectionAlert = {
  reason: string
  autoRecoverable: boolean
  actionLabel: string
}

export type WorkbenchDerivedModel = {
  state: GroupSubmissionWorkbenchState
  tone: StatusTone
  title: string
  description: string
  primaryAction: StatusPrimaryAction | null
  hideDetails: boolean
  showLastRun: boolean
  latestRun: GroupSubmissionRunRecord | null
  dbConnectionAlert: DbConnectionAlert | null
  actionRequired: WorkbenchIssueItem[]
  autoSkipped: WorkbenchAutoSkippedItem[]
  normalItems: WorkbenchNormalItem[]
  readyItems: WorkbenchNormalItem[]
  alreadySameItems: WorkbenchNormalItem[]
  writableCount: number
  writtenSummaryLabel?: string
}

export type DeriveWorkbenchInput = {
  preparing: boolean
  writing?: boolean
  plan: GroupSubmissionPrepareRunResult | null
  activeRun?: GroupSubmissionRunRecord | null
  busyError?: { code: string; message?: string } | null
  writeFailureMessage?: string | null
  conflictDecisions?: Record<string, 'skip' | 'overwrite'>
  runs: readonly GroupSubmissionRunRecord[]
  documentId?: string
  documentUrl?: string
  businessDate?: string
  configurationRevision?: number
  readiness?: SubmissionReadiness
  rules?: ExecutionRules
  tencentConnectionStatus?: string
  teableConnectionStatus?: string
  nowMs?: number
}

const LOGIN_BLOCKING_CODES = new Set(['LoginRequired', 'AccountLoginRequired'])
const DB_FAIL_BLOCKING_CODES = new Set(['CatalogUnavailable', 'DataFetchFailed', 'DataSourceNeedsRebind'])
const BUSY_BLOCKING_CODES = new Set(['OperationBusy', 'ProfileBusy', 'PlanExecuting', 'RecorderBusy'])

function parseTimestamp(value?: string | null): number {
  if (!value) return Number.NEGATIVE_INFINITY
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY
}

export function sortRunsByUpdatedAt(runs: readonly GroupSubmissionRunRecord[]): GroupSubmissionRunRecord[] {
  return [...runs].sort((a, b) => {
    const timeA = parseTimestamp(a.updatedAt ?? a.finishedAt ?? a.startedAt)
    const timeB = parseTimestamp(b.updatedAt ?? b.finishedAt ?? b.startedAt)
    return timeB - timeA
  })
}

export function pickLatestRun(runs: readonly GroupSubmissionRunRecord[]): GroupSubmissionRunRecord | null {
  if (!runs || runs.length === 0) return null
  return sortRunsByUpdatedAt(runs)[0] ?? null
}

function isPlanExpired(
  plan: GroupSubmissionPrepareRunResult,
  configurationRevision?: number,
  nowMs: number = Date.now(),
): boolean {
  // Plans without an executable planToken (e.g. all missing_data or all already_same)
  // represent read-only preflight results and must never be treated as expired.
  if (!plan.planToken?.trim()) {
    return false
  }
  if (
    typeof configurationRevision === 'number' &&
    Number.isFinite(configurationRevision) &&
    plan.configurationRevision !== configurationRevision
  ) {
    return true
  }
  const rawExpiresAt = plan.expiresAt?.trim()
  if (rawExpiresAt && !rawExpiresAt.startsWith('0001-01-01')) {
    const expiresMs = Date.parse(rawExpiresAt)
    if (Number.isFinite(expiresMs) && expiresMs > 0 && nowMs >= expiresMs) {
      return true
    }
  }
  return false
}

function filterMatchingRunsForDate(
  runs: readonly GroupSubmissionRunRecord[],
  documentId?: string,
  documentUrl?: string,
  businessDate?: string,
): GroupSubmissionRunRecord[] {
  const normalizedUrl = documentUrl?.trim()
  return runs.filter(run => {
    if (businessDate && run.targetDate !== businessDate) return false
    if (normalizedUrl) {
      if (run.documentUrl?.trim() !== normalizedUrl) return false
    } else if (documentId && run.documentId && run.documentId !== documentId) {
      return false
    }
    return true
  })
}

function buildBackfillContextFromRun(run: GroupSubmissionRunRecord): BackfillContext | null {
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
      if (!uncertainBusinessIds.includes(item.businessId)) {
        uncertainBusinessIds.push(item.businessId)
      }
    } else if (item.status === 'failed' || item.status === 'blocked' || item.status === 'missing_data') {
      if (!notWrittenBusinessIds.includes(item.businessId)) {
        notWrittenBusinessIds.push(item.businessId)
      }
    }
  }

  if (businessIds.length === 0) return null
  return {
    targetDate: run.targetDate,
    businessIds,
    uncertainBusinessIds,
    notWrittenBusinessIds,
  }
}

function foldSameDayRunItems(runs: readonly GroupSubmissionRunRecord[]): {
  items: NonNullable<GroupSubmissionRunRecord['items']>
  latestRun: GroupSubmissionRunRecord | null
} {
  if (runs.length === 0) return { items: [], latestRun: null }
  const ascending = [...runs].sort((a, b) => {
    const timeA = parseTimestamp(a.updatedAt ?? a.finishedAt ?? a.startedAt)
    const timeB = parseTimestamp(b.updatedAt ?? b.finishedAt ?? b.startedAt)
    return timeA - timeB
  })
  const map = new Map<string, GroupSubmissionRunRecord['items'][number]>()
  const order: string[] = []
  for (const run of ascending) {
    for (const item of run.items ?? []) {
      if (!item.businessId) continue
      const existing = map.get(item.businessId)
      if (!existing) {
        map.set(item.businessId, item)
        order.push(item.businessId)
        continue
      }
      const isConverged = existing.status === 'completed' || existing.status === 'already_same'
      if (isConverged) {
        if (item.status === 'completed' || (item.status === 'already_same' && existing.status === 'already_same')) {
          map.set(item.businessId, item)
        }
        continue
      }
      map.set(item.businessId, item)
    }
  }
  return {
    items: order.map(id => map.get(id)!),
    latestRun: ascending[ascending.length - 1] ?? null,
  }
}

function isRunDoneForToday(
  runs: readonly GroupSubmissionRunRecord[],
  documentId?: string,
  documentUrl?: string,
  businessDate?: string,
): GroupSubmissionRunRecord | null {
  const matching = filterMatchingRunsForDate(runs, documentId, documentUrl, businessDate)
  if (matching.length === 0) return null
  const latestForDate = pickLatestRun(matching)
  if (!latestForDate) return null
  const folded = foldSameDayRunItems(matching)
  if (folded.items.length > 0) {
    const allConverged = folded.items.every(
      item => item.status === 'completed' || item.status === 'already_same' || item.status === 'skipped',
    )
    if (allConverged && (latestForDate.status === 'completed' || latestForDate.status === 'succeeded' || !latestForDate.blockingError)) {
      return latestForDate
    }
    return null
  }
  if (latestForDate.status !== 'completed' && latestForDate.status !== 'succeeded') return null
  return latestForDate
}

function formatLocalTimeHHmm(iso?: string | null): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  const date = new Date(ms)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function isMissedScheduledRunForDate(
  businessDate: string | undefined,
  rules: ExecutionRules | undefined,
  nowMs: number,
): boolean {
  if (!rules?.automatic || !businessDate || !/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) return false
  const timeMatch = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(rules.time?.trim() ?? '')
  if (!timeMatch) return false

  const [y, m, d] = businessDate.split('-').map(Number)
  const scheduledDate = rules.businessDateMode === 'today'
    ? new Date(y, m - 1, d)
    : new Date(y, m - 1, d + 1)

  const nowDate = new Date(nowMs)
  if (
    scheduledDate.getFullYear() !== nowDate.getFullYear() ||
    scheduledDate.getMonth() !== nowDate.getMonth() ||
    scheduledDate.getDate() !== nowDate.getDate()
  ) {
    return false
  }

  if (!rules.weekdays.includes(scheduledDate.getDay())) return false

  const scheduledAtMs = new Date(
    scheduledDate.getFullYear(),
    scheduledDate.getMonth(),
    scheduledDate.getDate(),
    Number(timeMatch[1]),
    Number(timeMatch[2]),
    0,
    0,
  ).getTime()

  return nowMs >= scheduledAtMs
}

const EMPTY_LISTS = {
  actionRequired: [] as WorkbenchIssueItem[],
  autoSkipped: [] as WorkbenchAutoSkippedItem[],
  normalItems: [] as WorkbenchNormalItem[],
  readyItems: [] as WorkbenchNormalItem[],
  alreadySameItems: [] as WorkbenchNormalItem[],
  writableCount: 0,
}

export function deriveWorkbenchModel(input: DeriveWorkbenchInput): WorkbenchDerivedModel {
  const latestRun = pickLatestRun(input.runs)

  if (input.busyError && BUSY_BLOCKING_CODES.has(input.busyError.code)) {
    return {
      state: 'busy',
      tone: 'info',
      title: '有另一个写入任务正在进行',
      description: '它结束后会自动继续这次填报。',
      primaryAction: null,
      hideDetails: true,
      showLastRun: Boolean(latestRun),
      latestRun,
      dbConnectionAlert: null,
      ...EMPTY_LISTS,
    }
  }

  if (input.writing) {
    return {
      state: 'writing',
      tone: 'info',
      title: '正在写入',
      description: '正在向共享表写入已核对的数据，请勿重复操作…',
      primaryAction: null,
      hideDetails: true,
      showLastRun: false,
      latestRun,
      dbConnectionAlert: null,
      ...EMPTY_LISTS,
    }
  }

  if (input.preparing) {
    return {
      state: 'running',
      tone: 'info',
      title: '正在核对',
      description: '正在读取最新业务数据与共享表单元格状态…',
      primaryAction: null,
      hideDetails: true,
      showLastRun: false,
      latestRun,
      dbConnectionAlert: null,
      ...EMPTY_LISTS,
    }
  }

  const activeRun = input.activeRun
  if (activeRun) {
    if (activeRun.blockingError?.code && BUSY_BLOCKING_CODES.has(activeRun.blockingError.code)) {
      return {
        state: 'busy',
        tone: 'info',
        title: '有另一个写入任务正在进行',
        description: '它结束后会自动继续这次填报。',
        primaryAction: null,
        hideDetails: true,
        showLastRun: Boolean(latestRun),
        latestRun,
        dbConnectionAlert: null,
        ...EMPTY_LISTS,
      }
    }

    const runIssues = buildRunIssueItems(activeRun)
    const activeBackfill = buildBackfillContextFromRun(activeRun)
    if (activeRun.status === 'uncertain' || (activeRun.summary?.uncertain ?? 0) > 0) {
      const uncertainCount = activeRun.summary?.uncertain || runIssues.length || 1
      return {
        state: 'uncertain',
        tone: 'warning',
        title: `${uncertainCount} 项不确定是否写入`,
        description: activeRun.failureAttribution?.summaryText || '同步状态未知，请到文档里确认。',
        primaryAction: activeBackfill
          ? { kind: 'open-backfill', label: '核实并补填', variant: 'default', backfill: activeBackfill }
          : { kind: 'prepare', label: '重新核对', variant: 'outline' },
        hideDetails: false,
        showLastRun: Boolean(latestRun),
        latestRun,
        dbConnectionAlert: null,
        actionRequired: runIssues,
        autoSkipped: [],
        normalItems: [],
        readyItems: [],
        alreadySameItems: [],
        writableCount: 0,
      }
    }

    if (activeRun.status === 'partial') {
      const completedCount = activeRun.summary?.completed ?? 0
      const unwrittenIds = (activeRun.items ?? [])
        .filter(item => item.status === 'failed' || item.status === 'blocked' || item.status === 'conflict_pending')
        .map(item => item.businessId)
      const unwrittenCount = unwrittenIds.length ||
        ((activeRun.summary?.failed ?? 0) + (activeRun.summary?.blocked ?? 0) + (activeRun.summary?.conflictPending ?? 0))
      const hasNotWritten = (activeRun.items ?? []).some(
        item => item.status === 'failed' && (item.errorCode === 'AbortedAfterUncertainWrite' || item.errorCode === 'LocalCommitMismatch'),
      )
      return {
        state: 'partial',
        tone: 'warning',
        title: `写入了 ${completedCount} 项，${unwrittenCount} 项没有写入`,
        description: activeRun.failureAttribution?.summaryText || activeRun.blockingError?.message?.trim() || '部分指标未写入成功，请检查后重试未写入项。',
        primaryAction: hasNotWritten && activeBackfill
          ? { kind: 'open-backfill', label: '核实并补填', variant: 'default', backfill: activeBackfill }
          : unwrittenIds.length > 0
            ? { kind: 'retry-unwritten', label: '重试未写入项', variant: 'default', businessIds: unwrittenIds }
            : { kind: 'prepare', label: '重试未写入项', variant: 'default' },
        hideDetails: false,
        showLastRun: Boolean(latestRun),
        latestRun,
        dbConnectionAlert: null,
        actionRequired: runIssues,
        autoSkipped: [],
        normalItems: [],
        readyItems: [],
        alreadySameItems: [],
        writableCount: 0,
      }
    }

    if (activeRun.status === 'failed' || activeRun.status === 'blocked') {
      const firstError = activeRun.blockingError?.message?.trim() ||
        activeRun.items?.find(item => item.errorMessage?.trim())?.errorMessage?.trim() ||
        '写入过程发生异常，请重试。'
      return {
        state: 'failed',
        tone: 'destructive',
        title: '填报失败',
        description: firstError,
        primaryAction: { kind: 'prepare', label: '重试', variant: 'default' },
        hideDetails: true,
        showLastRun: Boolean(latestRun),
        latestRun,
        dbConnectionAlert: null,
        ...EMPTY_LISTS,
      }
    }
  }

  if (input.writeFailureMessage?.trim()) {
    return {
      state: 'failed',
      tone: 'destructive',
      title: '填报失败',
      description: input.writeFailureMessage.trim(),
      primaryAction: { kind: 'prepare', label: '重试', variant: 'default' },
      hideDetails: true,
      showLastRun: Boolean(latestRun),
      latestRun,
      dbConnectionAlert: null,
      ...EMPTY_LISTS,
    }
  }

  const plan = input.plan
  if (plan) {
    const blockCode = plan.blockingError?.code?.trim() ?? ''
    if (blockCode) {
      if (BUSY_BLOCKING_CODES.has(blockCode)) {
        return {
          state: 'busy',
          tone: 'info',
          title: '有另一个写入任务正在进行',
          description: '它结束后会自动继续这次填报。',
          primaryAction: null,
          hideDetails: true,
          showLastRun: Boolean(latestRun),
          latestRun,
          dbConnectionAlert: null,
          ...EMPTY_LISTS,
        }
      }

      if (LOGIN_BLOCKING_CODES.has(blockCode)) {
        return {
          state: 'login',
          tone: 'destructive',
          title: '需要重新登录腾讯文档',
          description: '腾讯文档登录在设置里统一管理。',
          primaryAction: { kind: 'settings', item: 'tencent', label: '前往设置重新登录', variant: 'default' },
          hideDetails: true,
          showLastRun: Boolean(latestRun),
          latestRun,
          dbConnectionAlert: null,
          ...EMPTY_LISTS,
        }
      }

      if (DB_FAIL_BLOCKING_CODES.has(blockCode)) {
        const isRebind = blockCode === 'DataSourceNeedsRebind'
        const reason = isRebind
          ? '数据表或字段已变更，无法自动恢复，请重新绑定数据来源。'
          : plan.blockingError?.message?.trim() || '无法连接数据源目录或读取业务数据。'
        return {
          state: 'dbfail',
          tone: 'destructive',
          title: '取数失败',
          description: isRebind
            ? '部分数据来源需要重新绑定，无法自动恢复。'
            : '读取数据源时发生异常，请检查连接后重试。',
          primaryAction: { kind: 'prepare', label: '立即重试', variant: 'default' },
          hideDetails: false,
          showLastRun: Boolean(latestRun),
          latestRun,
          dbConnectionAlert: {
            reason,
            autoRecoverable: !isRebind,
            actionLabel: isRebind ? '重新绑定' : '去设置检查',
          },
          ...EMPTY_LISTS,
        }
      }

      const blockCopy = resolveIssueCopy(blockCode, plan.blockingError?.message)
      return {
        state: 'issues_manual',
        tone: 'warning',
        title: blockCopy.title,
        description: blockCopy.description,
        primaryAction: { kind: 'configure', label: '前往配置', variant: 'outline' },
        hideDetails: false,
        showLastRun: Boolean(latestRun),
        latestRun,
        dbConnectionAlert: null,
        ...EMPTY_LISTS,
      }
    }

    if (isPlanExpired(plan, input.configurationRevision, input.nowMs)) {
      return {
        state: 'expired',
        tone: 'neutral',
        title: '核对结果已过期',
        description: '数据可能有变化，需要重新核对。',
        primaryAction: { kind: 'prepare', label: '重新核对', variant: 'default' },
        hideDetails: true,
        showLastRun: Boolean(latestRun),
        latestRun,
        dbConnectionAlert: null,
        ...EMPTY_LISTS,
      }
    }

    const built = buildWorkbenchIssues(plan.items, { targetDate: plan.targetDate })
    const readyItems = built.normalItems.filter(item => !item.alreadySame)
    const alreadySameItems = built.normalItems.filter(item => item.alreadySame)
    const overwriteItems = built.actionRequired.filter(
      item => item.action.kind === 'conflict-decision' && input.conflictDecisions?.[item.action.businessId] === 'overwrite',
    )
    const writableCount = readyItems.length + overwriteItems.length

    if (built.actionRequired.length > 0) {
      const onlyDataFailures = built.actionRequired.every(item => item.category === 'data_error')
      if (onlyDataFailures && built.normalItems.length === 0) {
        const hasRebind = built.actionRequired.some(item => item.autoRecoverable === false)
        return {
          state: 'dbfail',
          tone: 'destructive',
          title: '取数失败',
          description: hasRebind
            ? '数据来源已失效，无法自动恢复，请重新绑定。'
            : '读取业务数据失败，请检查数据库连接后重试。',
          primaryAction: { kind: 'prepare', label: '立即重试', variant: 'default' },
          hideDetails: false,
          showLastRun: Boolean(latestRun),
          latestRun,
          dbConnectionAlert: {
            reason: hasRebind
              ? '数据表或字段已变更，无法自动恢复，请重新绑定数据来源。'
              : built.actionRequired[0].reason,
            autoRecoverable: !hasRebind,
            actionLabel: hasRebind ? '重新绑定' : '去设置检查',
          },
          actionRequired: built.actionRequired,
          autoSkipped: built.autoSkipped,
          normalItems: built.normalItems,
          readyItems,
          alreadySameItems,
          writableCount,
        }
      }

      const normalCount = built.normalItems.length
      const description = normalCount > 0
        ? `其余 ${normalCount} 项已核对`
        : '请先处理下方异常项后再核对或写入。'

      let primaryAction: StatusPrimaryAction = { kind: 'prepare', label: '重新核对', variant: 'outline' }
      if (writableCount === 1 && readyItems.length === 0) {
        primaryAction = { kind: 'execute', label: `写入 ${overwriteItems[0].title}（覆盖）`, variant: 'default' }
      } else if (writableCount > 0) {
        primaryAction = { kind: 'execute', label: `确认写入 ${writableCount} 项`, variant: 'default' }
      }

      return {
        state: 'issues_manual',
        tone: 'warning',
        title: `有 ${built.actionRequired.length} 项需要你处理`,
        description,
        primaryAction,
        hideDetails: false,
        showLastRun: Boolean(latestRun),
        latestRun,
        dbConnectionAlert: null,
        actionRequired: built.actionRequired,
        autoSkipped: built.autoSkipped,
        normalItems: built.normalItems,
        readyItems,
        alreadySameItems,
        writableCount,
      }
    }

    if (built.normalItems.length > 0 && readyItems.length === 0) {
      return {
        state: 'uptodate',
        tone: 'success',
        title: '文档里已经是最新数据',
        description: `共核对 ${alreadySameItems.length} 项指标，当前无需修改。`,
        primaryAction: null,
        hideDetails: false,
        showLastRun: Boolean(latestRun),
        latestRun,
        dbConnectionAlert: null,
        actionRequired: [],
        autoSkipped: built.autoSkipped,
        normalItems: built.normalItems,
        readyItems,
        alreadySameItems,
        writableCount: 0,
      }
    }

    return {
      state: 'clean',
      tone: 'info',
      title: '可以写入',
      description: `${readyItems.length} 项数据已核对，没有冲突。`,
      primaryAction: { kind: 'execute', label: `确认写入 ${readyItems.length} 项`, variant: 'default' },
      hideDetails: false,
      showLastRun: Boolean(latestRun),
      latestRun,
      dbConnectionAlert: null,
      actionRequired: [],
      autoSkipped: built.autoSkipped,
      normalItems: built.normalItems,
      readyItems,
      alreadySameItems,
      writableCount: readyItems.length,
    }
  }

  if (input.tencentConnectionStatus === 'expired') {
    return {
      state: 'login',
      tone: 'destructive',
      title: '需要重新登录腾讯文档',
      description: '腾讯文档登录在设置里统一管理。',
      primaryAction: { kind: 'settings', item: 'tencent', label: '前往设置重新登录', variant: 'default' },
      hideDetails: true,
      showLastRun: Boolean(latestRun),
      latestRun,
      dbConnectionAlert: null,
      ...EMPTY_LISTS,
    }
  }

  const catalogIssue = input.readiness?.issues.find(
    issue => issue.code === 'CatalogUnavailable' || issue.code === 'DataSourceNeedsRebind',
  )
  if (
    input.teableConnectionStatus === 'error' ||
    (catalogIssue && (input.readiness?.runnableBusinesses ?? 0) === 0)
  ) {
    const isRebind = catalogIssue?.code === 'DataSourceNeedsRebind'
    return {
      state: 'dbfail',
      tone: 'destructive',
      title: '取数失败',
      description: isRebind
        ? '数据来源需要重新绑定，无法自动恢复。'
        : '当前无法连接数据源，请检查数据库连接后重试。',
      primaryAction: { kind: 'prepare', label: '立即重试', variant: 'default' },
      hideDetails: false,
      showLastRun: Boolean(latestRun),
      latestRun,
      dbConnectionAlert: {
        reason: isRebind
          ? '数据表或字段已变更，无法自动恢复，请重新绑定数据来源。'
          : catalogIssue?.message || '数据源连接异常，请前往设置检查。',
        autoRecoverable: !isRebind,
        actionLabel: isRebind ? '重新绑定' : '去设置检查',
      },
      ...EMPTY_LISTS,
    }
  }

  const nowMs = input.nowMs ?? Date.now()
  const matchingRuns = filterMatchingRunsForDate(input.runs, input.documentId, input.documentUrl, input.businessDate)
  const doneRun = isRunDoneForToday(input.runs, input.documentId, input.documentUrl, input.businessDate)
  if (doneRun) {
    return {
      state: 'done',
      tone: 'success',
      title: '今天的填报已完成',
      description: '目标文档已完成核对与写入，可随时查看执行详情。',
      primaryAction: { kind: 'history', label: '查看记录', variant: 'outline' },
      hideDetails: false,
      showLastRun: true,
      latestRun: doneRun,
      dbConnectionAlert: null,
      ...EMPTY_LISTS,
    }
  }

  const foldedSameDay = foldSameDayRunItems(matchingRuns)
  const latestMatchingForDate = foldedSameDay.latestRun
  if (latestMatchingForDate && foldedSameDay.items.length > 0) {
    const foldedRun: GroupSubmissionRunRecord = {
      ...latestMatchingForDate,
      items: foldedSameDay.items,
    }
    const writtenItems: WorkbenchNormalItem[] = []
    const autoSkipped: WorkbenchAutoSkippedItem[] = []
    for (const item of foldedSameDay.items) {
      if (item.status === 'completed' || item.status === 'already_same') {
        writtenItems.push({
          key: `written:${item.businessId}`,
          businessId: item.businessId,
          title: item.businessName,
          valueText: item.valueText?.trim() || (item.numericValue != null ? String(item.numericValue) : '—'),
          unit: item.unit?.trim() || '吨',
          alreadySame: item.status === 'already_same',
        })
      } else if (item.errorCode === 'TargetCellHasFormula' || item.status === 'skipped') {
        autoSkipped.push({
          key: `skipped:${item.businessId}`,
          title: item.businessName,
          reason: item.errorCode === 'TargetCellHasFormula'
            ? '这个格是公式，系统不会去动它'
            : (item.errorMessage?.trim() || '已按规则自动跳过'),
          tag: item.errorCode === 'TargetCellHasFormula' ? '公式格' : '已跳过',
        })
      }
    }

    const actionRequired = buildRunIssueItems(foldedRun, {
      includeMissingData: true,
      allowConflictDecision: true,
    })

    const hasUncertain = foldedSameDay.items.some(item => item.status === 'uncertain')
    const hasUnwrittenFailures = foldedSameDay.items.some(
      item => item.status === 'failed' && (item.errorCode === 'AbortedAfterUncertainWrite' || item.errorCode === 'LocalCommitMismatch'),
    )
    const backfill = buildBackfillContextFromRun(foldedRun)

    if ((hasUncertain || hasUnwrittenFailures) && backfill) {
      const uncertainCount = foldedSameDay.items.filter(item => item.status === 'uncertain').length
      return {
        state: hasUncertain ? 'uncertain' : writtenItems.length > 0 ? 'partial' : 'failed',
        tone: hasUncertain || writtenItems.length > 0 ? 'warning' : 'destructive',
        title: hasUncertain
          ? `${uncertainCount} 项不确定是否写入`
          : writtenItems.length > 0
            ? `已写入 ${writtenItems.length} 项，${actionRequired.length} 项需要你处理`
            : '上次填报未完成',
        description: latestMatchingForDate.failureAttribution?.summaryText || '请对照表格核实写入结果并补填未完成指标。',
        primaryAction: { kind: 'open-backfill', label: '核实并补填', variant: 'default', backfill },
        hideDetails: false,
        showLastRun: Boolean(latestRun),
        latestRun,
        dbConnectionAlert: null,
        actionRequired,
        autoSkipped,
        normalItems: writtenItems,
        readyItems: writtenItems.filter(item => !item.alreadySame),
        alreadySameItems: writtenItems.filter(item => item.alreadySame),
        writableCount: 0,
        writtenSummaryLabel: writtenItems.length > 0 ? `已写入 ${writtenItems.length} 项` : undefined,
      }
    }

    if (
      (latestMatchingForDate.trigger === 'scheduled' || latestMatchingForDate.trigger === 'automatic') &&
      writtenItems.length > 0 &&
      actionRequired.length > 0
    ) {
      const overwriteItems = actionRequired.filter(
        item => item.action.kind === 'conflict-decision' && input.conflictDecisions?.[item.action.businessId] === 'overwrite',
      )
      let primaryAction: StatusPrimaryAction = { kind: 'prepare', label: '立即重试', variant: 'outline' }
      if (overwriteItems.length === 1 && overwriteItems[0].action.kind === 'conflict-decision') {
        const bId = overwriteItems[0].action.businessId
        primaryAction = {
          kind: 'authorize-run-conflicts',
          runId: latestMatchingForDate.runId,
          decisions: { [bId]: 'overwrite' },
          label: `写入${overwriteItems[0].title}（覆盖）`,
          variant: 'default',
        }
      } else if (overwriteItems.length > 1) {
        const decisions: Record<string, 'overwrite' | 'skip'> = {}
        for (const item of overwriteItems) {
          if (item.action.kind === 'conflict-decision') {
            decisions[item.action.businessId] = 'overwrite'
          }
        }
        primaryAction = {
          kind: 'authorize-run-conflicts',
          runId: latestMatchingForDate.runId,
          decisions,
          label: `确认写入 ${overwriteItems.length} 项`,
          variant: 'default',
        }
      }

      const nextRetryMs = parseTimestamp(latestMatchingForDate.nextRetryAt)
      const nextRetryHHmm = nextRetryMs > nowMs ? formatLocalTimeHHmm(latestMatchingForDate.nextRetryAt) : null
      const description = nextRetryHHmm
        ? `缺的数据补上后会自动重试，下次 ${nextRetryHHmm}`
        : latestMatchingForDate.failureAttribution?.summaryText || '请处理下方未完成项后手动重试或确认写入。'

      return {
        state: 'mixed',
        tone: 'warning',
        title: `已写入 ${writtenItems.length} 项，${actionRequired.length} 项需要你处理`,
        description,
        primaryAction,
        hideDetails: false,
        showLastRun: Boolean(latestRun),
        latestRun,
        dbConnectionAlert: null,
        actionRequired,
        autoSkipped,
        normalItems: writtenItems,
        readyItems: writtenItems.filter(item => !item.alreadySame),
        alreadySameItems: writtenItems.filter(item => item.alreadySame),
        writableCount: overwriteItems.length,
        writtenSummaryLabel: `已写入 ${writtenItems.length} 项`,
      }
    }
  }

  if (matchingRuns.length === 0 && isMissedScheduledRunForDate(input.businessDate, input.rules, nowMs)) {
    return {
      state: 'norun',
      tone: 'warning',
      title: '今天的自动填报没有运行',
      description: `${input.rules!.time} 没有运行记录，可能是软件没有打开。`,
      primaryAction: { kind: 'prepare', label: '立即获取数据', variant: 'default' },
      hideDetails: false,
      showLastRun: Boolean(latestRun),
      latestRun,
      dbConnectionAlert: null,
      ...EMPTY_LISTS,
    }
  }

  return {
    state: 'unfetched',
    tone: 'neutral',
    title: '还没有取今天的数据',
    description: '获取最新业务数据并核对共享表目标单元格状态。',
    primaryAction: { kind: 'prepare', label: '获取数据', variant: 'default' },
    hideDetails: false,
    showLastRun: Boolean(latestRun),
    latestRun,
    dbConnectionAlert: null,
    ...EMPTY_LISTS,
  }
}
