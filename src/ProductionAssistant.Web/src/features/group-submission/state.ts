import type { SubmissionReadiness } from './business-configuration.types'
import {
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
  | 'scheduled_waiting'
  | 'scheduled_retrying'
  | 'issues_auto'

export type StatusTone = 'success' | 'warning' | 'destructive' | 'info' | 'neutral'

export type StatusPrimaryAction =
  | { kind: 'prepare'; label: string; variant: 'default' | 'outline' }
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
}

export type DeriveWorkbenchInput = {
  preparing: boolean
  plan: GroupSubmissionPrepareRunResult | null
  runs: readonly GroupSubmissionRunRecord[]
  documentId?: string
  businessDate?: string
  configurationRevision?: number
  readiness?: SubmissionReadiness
  tencentConnectionStatus?: string
  teableConnectionStatus?: string
  nowMs?: number
}

const LOGIN_BLOCKING_CODES = new Set(['LoginRequired', 'AccountLoginRequired'])
const DB_FAIL_BLOCKING_CODES = new Set(['CatalogUnavailable', 'DataFetchFailed', 'DataSourceNeedsRebind'])

function parseTimestamp(value?: string | null): number {
  if (!value) return Number.NEGATIVE_INFINITY
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY
}

export function pickLatestRun(runs: readonly GroupSubmissionRunRecord[]): GroupSubmissionRunRecord | null {
  if (!runs || runs.length === 0) return null
  let best = runs[0]
  let bestTime = parseTimestamp(best.updatedAt ?? best.finishedAt ?? best.startedAt)
  for (let i = 1; i < runs.length; i++) {
    const candidate = runs[i]
    const candidateTime = parseTimestamp(candidate.updatedAt ?? candidate.finishedAt ?? candidate.startedAt)
    if (candidateTime > bestTime) {
      best = candidate
      bestTime = candidateTime
    }
  }
  return best
}

function isPlanExpired(
  plan: GroupSubmissionPrepareRunResult,
  configurationRevision?: number,
  nowMs: number = Date.now(),
): boolean {
  if (
    typeof configurationRevision === 'number' &&
    Number.isFinite(configurationRevision) &&
    plan.configurationRevision !== configurationRevision
  ) {
    return true
  }
  if (plan.expiresAt) {
    const expiresMs = Date.parse(plan.expiresAt)
    if (Number.isFinite(expiresMs) && nowMs >= expiresMs) {
      return true
    }
  }
  return false
}

function isRunDoneForToday(
  latestRun: GroupSubmissionRunRecord | null,
  documentId?: string,
  businessDate?: string,
): boolean {
  if (!latestRun) return false
  if (latestRun.status !== 'completed' && latestRun.status !== 'succeeded') return false
  if (documentId && latestRun.documentId && latestRun.documentId !== documentId) return false
  if (businessDate && latestRun.targetDate && latestRun.targetDate !== businessDate) return false
  return true
}

export function deriveWorkbenchModel(input: DeriveWorkbenchInput): WorkbenchDerivedModel {
  const latestRun = pickLatestRun(input.runs)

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
      actionRequired: [],
      autoSkipped: [],
      normalItems: [],
    }
  }

  const plan = input.plan
  if (plan) {
    const blockCode = plan.blockingError?.code?.trim() ?? ''
    if (blockCode) {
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
          actionRequired: [],
          autoSkipped: [],
          normalItems: [],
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
          actionRequired: [],
          autoSkipped: [],
          normalItems: [],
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
        actionRequired: [],
        autoSkipped: [],
        normalItems: [],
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
        actionRequired: [],
        autoSkipped: [],
        normalItems: [],
      }
    }

    const built = buildWorkbenchIssues(plan.items, { targetDate: plan.targetDate })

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
        }
      }

      const normalCount = built.normalItems.length
      const description = normalCount > 0
        ? `其余 ${normalCount} 项已核对`
        : '请先处理下方异常项后再重新核对。'

      return {
        state: 'issues_manual',
        tone: 'warning',
        title: `有 ${built.actionRequired.length} 项需要你处理`,
        description,
        primaryAction: { kind: 'prepare', label: '重新核对', variant: 'outline' },
        hideDetails: false,
        showLastRun: Boolean(latestRun),
        latestRun,
        dbConnectionAlert: null,
        actionRequired: built.actionRequired,
        autoSkipped: built.autoSkipped,
        normalItems: built.normalItems,
      }
    }

    if (built.normalItems.length > 0 && built.normalItems.every(item => item.alreadySame)) {
      return {
        state: 'uptodate',
        tone: 'success',
        title: '文档里已经是最新数据',
        description: `共核对 ${built.normalItems.length} 项指标，当前无需修改。`,
        primaryAction: null,
        hideDetails: false,
        showLastRun: Boolean(latestRun),
        latestRun,
        dbConnectionAlert: null,
        actionRequired: [],
        autoSkipped: built.autoSkipped,
        normalItems: built.normalItems,
      }
    }

    return {
      state: 'clean',
      tone: 'success',
      title: `${built.normalItems.length} 项数据已核对，没有冲突`,
      description: '已核对业务数据与目标单元格，可直接查看待写入明细。',
      primaryAction: { kind: 'prepare', label: '重新核对', variant: 'outline' },
      hideDetails: false,
      showLastRun: Boolean(latestRun),
      latestRun,
      dbConnectionAlert: null,
      actionRequired: [],
      autoSkipped: built.autoSkipped,
      normalItems: built.normalItems,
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
      actionRequired: [],
      autoSkipped: [],
      normalItems: [],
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
      actionRequired: [],
      autoSkipped: [],
      normalItems: [],
    }
  }

  if (isRunDoneForToday(latestRun, input.documentId, input.businessDate)) {
    return {
      state: 'done',
      tone: 'success',
      title: '今天的填报已完成',
      description: '目标文档已完成核对与写入，可随时查看执行详情。',
      primaryAction: { kind: 'history', label: '查看记录', variant: 'outline' },
      hideDetails: false,
      showLastRun: true,
      latestRun,
      dbConnectionAlert: null,
      actionRequired: [],
      autoSkipped: [],
      normalItems: [],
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
    actionRequired: [],
    autoSkipped: [],
    normalItems: [],
  }
}
