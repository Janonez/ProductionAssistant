import type { NavigateInDocumentOptions } from '../../routes/navigation'
import type { GroupSubmissionPlanItem, GroupSubmissionRunRecord } from './types'

export type SourceValueStatus = 'ok' | 'missing' | 'needs_rebind' | 'error'

export type IssueCopy = {
  title: string
  description: string
  category:
    | 'login'
    | 'config'
    | 'permission'
    | 'formula'
    | 'missing_data'
    | 'data_error'
    | 'position'
    | 'busy'
    | 'conflict'
    | 'already_same'
    | 'unknown'
}

export type IssueSeverity = 'blocking' | 'decision' | 'readonly'

export type WorkbenchIssueAction =
  | { kind: 'navigate'; label: string; routeTag: string; params?: NavigateInDocumentOptions }
  | { kind: 'open-document'; label: string }
  | { kind: 'configure'; label: string }
  | { kind: 'open-settings'; item: 'tencent' | 'teable'; label: string }
  | { kind: 'conflict-decision'; businessId: string }
  | { kind: 'readonly-tag'; label: string }

export type WorkbenchIssueItem = {
  key: string
  businessId?: string
  title: string
  reason: string
  severity: IssueSeverity
  category: IssueCopy['category']
  action: WorkbenchIssueAction
  autoRecoverable?: boolean
  technicalDetail?: string
}

export type WorkbenchAutoSkippedItem = {
  key: string
  title: string
  reason: string
  tag: string
  technicalDetail?: string
}

export type WorkbenchNormalItem = {
  key: string
  businessId: string
  title: string
  valueText: string
  unit: string
  alreadySame: boolean
}

export type BuiltWorkbenchIssues = {
  actionRequired: WorkbenchIssueItem[]
  autoSkipped: WorkbenchAutoSkippedItem[]
  normalItems: WorkbenchNormalItem[]
}

const KNOWN_ERROR_COPY: Record<string, IssueCopy> = {
  DocumentUnconfigured: {
    title: '请先绑定腾讯文档',
    description: '请前往配置绑定目标腾讯文档表格链接后再开始核对。',
    category: 'config',
  },
  InvalidDocumentUrl: {
    title: '请更换有效的腾讯文档链接',
    description: '当前文档链接格式无效，请前往配置更新为有效的腾讯文档表格链接。',
    category: 'config',
  },
  CatalogUnavailable: {
    title: '请检查数据库连接并刷新目录',
    description: '当前无法读取数据源目录，请前往设置检查数据库连接状态。',
    category: 'data_error',
  },
  NoBusinesses: {
    title: '请先添加填报业务',
    description: '当前尚未配置可核对的填报业务，请前往配置添加业务并录制填写位置。',
    category: 'config',
  },
  LoginRequired: {
    title: '请重新扫码登录腾讯文档',
    description: '当前腾讯文档登录已失效，请前往设置完成扫码登录后继续核对。',
    category: 'login',
  },
  AccountLoginRequired: {
    title: '请重新扫码登录腾讯文档',
    description: '当前腾讯文档登录已失效，请前往设置完成扫码登录后继续核对。',
    category: 'login',
  },
  AccessDenied: {
    title: '请确认当前账号的文档访问权限',
    description: '当前登录账号无权访问目标腾讯文档，请前往配置检查或更换有权限的账号。',
    category: 'config',
  },
  DocumentReadOnly: {
    title: '请申请表格编辑权限',
    description: '当前账号对该腾讯文档仅有只读权限，请联系管理员开通编辑权限或前往配置检查。',
    category: 'config',
  },
  CellProtected: {
    title: '目标单元格受保护',
    description: '目标单元格处于保护区域，请打开文档解除保护或联系管理员开放编辑权限。',
    category: 'permission',
  },
  PermissionDenied: {
    title: '目标单元格无写入权限',
    description: '目标单元格当前没有写入权限，请打开文档确认编辑权限。',
    category: 'permission',
  },
  PermissionUnverified: {
    title: '未能确认目标单元格写入权限',
    description: '未能确认目标单元格的实时写入权限，请打开文档确认或重新核对。',
    category: 'permission',
  },
  TargetCellHasFormula: {
    title: '目标单元格包含公式，已自动保护',
    description: '目标单元格是公式，不能覆盖，已自动跳过',
    category: 'formula',
  },
  SnapshotIncomplete: {
    title: '表格数据尚未加载完整',
    description: '表格数据分块尚未加载完整，请稍候重新核对；若持续出现，请检查网络连接。',
    category: 'busy',
  },
  RecorderBusy: {
    title: '请先结束当前位置录制',
    description: '当前有正在进行的位置录制任务，请完成或取消录制后再发起核对。',
    category: 'busy',
  },
  ManualSessionBusy: {
    title: '请先关闭手动打开的文档窗口',
    description: '检测到人工浏览器窗口正在使用目标文档，请关闭该窗口后重新核对。',
    category: 'busy',
  },
  ProfileBusy: {
    title: '请等待当前文档操作完成',
    description: '腾讯文档会话正忙，请稍候片刻再重新核对。',
    category: 'busy',
  },
  OperationBusy: {
    title: '请等待上一次操作完成',
    description: '后台正在处理上一次表格请求，请稍候再重新核对。',
    category: 'busy',
  },
  DataSourceNeedsRebind: {
    title: '请重新绑定数据来源',
    description: '数据表或字段已变更，无法自动恢复，请重新绑定数据来源。',
    category: 'data_error',
  },
  DataFetchFailed: {
    title: '取数失败，请检查数据库连接',
    description: '读取业务数据时发生异常，请检查数据库连接与来源配置后重试。',
    category: 'data_error',
  },
  MissingData: {
    title: '当日暂无可填报数据',
    description: '业务模块里没有这一天的记录，请补充后再重新核对。',
    category: 'missing_data',
  },
  PositionUnconfigured: {
    title: '请先录制填写位置',
    description: '该业务尚未设置目标单元格位置，请前往配置完成位置录制。',
    category: 'position',
  },
  PositionInvalid: {
    title: '请重新录制填写位置',
    description: '该业务的填写位置已失效或配置无效，请前往配置重新录制。',
    category: 'position',
  },
  SheetNotFound: {
    title: '共享表里还没有对应工作表',
    description: '共享表里还没有对应月份的工作表，请先新建',
    category: 'position',
  },
  SheetMissing: {
    title: '共享表里还没有对应工作表',
    description: '共享表里还没有对应月份的工作表，请先新建',
    category: 'position',
  },
  DateColumnNotFound: {
    title: '未找到目标日期列',
    description: '未在目标工作表中匹配到当日对应的日期列，请前往配置重新录制位置。',
    category: 'position',
  },
  RoundTripMismatch: {
    title: '表格定位标识不一致',
    description: '目标表头或行标识与录制时不一致，请前往配置重新录制填写位置。',
    category: 'position',
  },
  ValueConflict: {
    title: '目标单元格已有不同内容',
    description: '请核对目标单元格中的现有内容与本次待填数值是否一致。',
    category: 'conflict',
  },
  AlreadySame: {
    title: '目标单元格内容已是最新',
    description: '目标单元格当前数值与待填数据一致，无需重复更新。',
    category: 'already_same',
  },
  WorkerPreflightFailed: {
    title: '请重新核对表格',
    description: '读取腾讯文档表格时发生异常，请稍后重试或检查登录与文档连接状态。',
    category: 'busy',
  },
  WorkerBlocked: {
    title: '请检查文档状态后重试',
    description: '当前无法完成表格预检，请检查腾讯文档连接与登录状态后重试。',
    category: 'busy',
  },
  PageClosed: {
    title: '请重新发起核对',
    description: '腾讯文档页面已关闭，请重新点击核对以恢复检查。',
    category: 'busy',
  },
  FrameDetached: {
    title: '请重新发起核对',
    description: '腾讯文档页面发生刷新或切换，请重新点击核对以读取最新内容。',
    category: 'busy',
  },
  BrowserUnavailable: {
    title: '请检查本地浏览器环境后重试',
    description: '当前无法启动或连接内置文档浏览器，请确认本机环境正常后重试。',
    category: 'busy',
  },
  SessionClosed: {
    title: '请重新发起核对',
    description: '腾讯文档会话已结束，请重新点击核对建立会话。',
    category: 'busy',
  },
  WriteStateUncertain: {
    title: '写入结果待核实',
    description: '写入状态未能确认，请核对表格实际内容后决定是否补填。',
    category: 'busy',
  },
  AbortedAfterUncertainWrite: {
    title: '因前序待核实已安全中止',
    description: '前序指标结果待确认，该项已安全中止且未写入表格。',
    category: 'busy',
  },
  LocalCommitMismatch: {
    title: '表格内容未更新',
    description: '表格当前仍为原值，本次未写入成功，可核实后补填。',
    category: 'busy',
  },
  LocalCommitTimeout: {
    title: '写入确认超时',
    description: '未能及时确认表格写入结果，请核对表格实际内容。',
    category: 'busy',
  },
  CloudSyncTimeout: {
    title: '云端同步超时',
    description: '腾讯文档云端同步响应超时，请核对表格实际内容。',
    category: 'busy',
  },
  ReloadVerifyFailed: {
    title: '刷新回读未确认',
    description: '刷新表格后未能确认写入结果，请对照表格核实。',
    category: 'busy',
  },
  WriteFailed: {
    title: '未能写入表格',
    description: '本次未能写入目标单元格，请核实后补填。',
    category: 'busy',
  },
  MissingWorkerResult: {
    title: '未收到写入结果',
    description: '未能收到表格写入回执，请核对表格实际内容。',
    category: 'busy',
  },
}

const SEVERITY_ORDER: Record<IssueSeverity, number> = {
  blocking: 0,
  decision: 1,
  readonly: 2,
}

const CONFIG_ROUTE_CODES = new Set([
  'AccessDenied',
  'DocumentUnconfigured',
  'InvalidDocumentUrl',
  'NoBusinesses',
  'PositionUnconfigured',
  'PositionInvalid',
  'DateColumnNotFound',
  'RoundTripMismatch',
])

const OPEN_DOCUMENT_PERMISSION_CODES = new Set([
  'CellProtected',
  'PermissionDenied',
  'PermissionUnverified',
])

export function resolveIssueCopy(code?: string | null, fallbackMessage?: string | null): IssueCopy {
  const normalized = code?.trim()
  if (normalized && KNOWN_ERROR_COPY[normalized]) {
    return KNOWN_ERROR_COPY[normalized]
  }
  const cleanDetail = fallbackMessage?.trim()
  if (normalized) {
    return {
      title: `核对遇到未预期问题（${normalized}）`,
      description: cleanDetail
        ? `请稍后重试或前往配置检查（${cleanDetail}，错误码：${normalized}）。`
        : `请稍后重试或前往配置检查相关设置（错误码：${normalized}）。`,
      category: 'unknown',
    }
  }
  return {
    title: '核对遇到未预期问题',
    description: cleanDetail
      ? `请稍后重试或前往配置检查（${cleanDetail}，错误码：UnknownError）。`
      : '请稍后重试或前往配置检查相关设置（错误码：UnknownError）。',
    category: 'unknown',
  }
}

export function describeSourceStatus(
  status?: SourceValueStatus | string | null,
  fallbackMessage?: string | null,
): { label: string; suggestion: string; isMissing: boolean; isFailure: boolean } {
  switch (status) {
    case 'missing':
      return {
        label: '来源无数据',
        suggestion: '请先前往对应业务模块补充当日记录，再重新核对。',
        isMissing: true,
        isFailure: false,
      }
    case 'needs_rebind':
      return {
        label: '来源需重新绑定',
        suggestion: fallbackMessage?.trim() || '数据表或字段已变更，无法自动恢复，请重新绑定数据来源。',
        isMissing: false,
        isFailure: true,
      }
    case 'error':
      return {
        label: '数据读取失败',
        suggestion: fallbackMessage?.trim() || '请检查数据库连接或数据表权限后重新核对。',
        isMissing: false,
        isFailure: true,
      }
    default:
      return {
        label: '数据正常',
        suggestion: '',
        isMissing: false,
        isFailure: false,
      }
  }
}

export function extractSheetNameFromMessage(message?: string | null): string | null {
  if (!message) return null
  const match = message.match(/「([^」]+)」/)
  return match?.[1]?.trim() || null
}

export function extractMonthFromSheetOrDate(sheetName?: string | null, targetDate?: string | null): string | null {
  if (sheetName) {
    const sheetMonthMatch = sheetName.match(/(\d{1,2})\s*月/)
    if (sheetMonthMatch?.[1]) {
      return String(Number(sheetMonthMatch[1]))
    }
  }
  if (targetDate) {
    const dateMatch = targetDate.match(/^\d{4}-(\d{2})-\d{2}$/)
    if (dateMatch?.[1]) {
      return String(Number(dateMatch[1]))
    }
  }
  return null
}

export function formatSheetNotFoundReason(message?: string | null, targetDate?: string | null): {
  reason: string
  sheetName: string | null
} {
  const sheetName = extractSheetNameFromMessage(message)
  if (message && message.includes('存在多个名为')) {
    return {
      reason: '共享表里存在多个同名工作表，请先整理',
      sheetName,
    }
  }
  const month = extractMonthFromSheetOrDate(sheetName, targetDate)
  return {
    reason: month ? `共享表里还没有 ${month} 月的工作表，请先新建` : '共享表里还没有对应月份的工作表，请先新建',
    sheetName,
  }
}

const TECHNICAL_JARGON_PATTERN =
  /\b(LOCAL_COMMIT|PRE_INPUT|CLOUD_SYNC|RELOAD_VERIFY|WriteStateUncertain|AbortedAfterUncertainWrite|LocalCommitMismatch|LocalCommitTimeout|CloudSyncTimeout|ReloadVerifyFailed|rawErrorCode|rawErrorMessage)\b/i

export function sanitizeUserFacingMessage(
  message?: string | null,
  code?: string | null,
  fallback = '该项未能确认写入，请对照表格核实或补填。',
): string {
  const trimmed = message?.trim()
  if (trimmed && !TECHNICAL_JARGON_PATTERN.test(trimmed)) {
    return trimmed
  }
  const normalizedCode = code?.trim()
  if (normalizedCode && KNOWN_ERROR_COPY[normalizedCode]) {
    return KNOWN_ERROR_COPY[normalizedCode].description
  }
  return fallback
}

function buildTechnicalDetail(code?: string | null, message?: string | null, extra?: string | null): string | undefined {
  const parts = [
    code?.trim() ? `错误码：${code.trim()}` : '',
    extra?.trim() ?? '',
    message?.trim() ? `原始信息：${message.trim()}` : '',
  ].filter(Boolean)
  return parts.length > 0 ? parts.join('；') : undefined
}

export function formatNumericDisplay(valueText?: string | null, rawNumber?: number | null): string {
  if (typeof rawNumber === 'number' && Number.isFinite(rawNumber)) {
    return rawNumber.toFixed(2)
  }
  if (valueText !== undefined && valueText !== null && valueText.trim() !== '') {
    const parsed = Number(valueText.trim())
    if (Number.isFinite(parsed)) {
      return parsed.toFixed(2)
    }
    return valueText.trim()
  }
  return '—'
}

function buildNavigateParams(
  targetDate: string | null,
  extra: Omit<NavigateInDocumentOptions, 'date' | 'source'>,
): NavigateInDocumentOptions {
  return {
    ...(targetDate ? { date: targetDate } : {}),
    ...extra,
    source: 'group-submission',
  }
}

function resolveMissingDataEntry(
  item: GroupSubmissionPlanItem,
  targetDate: string | null,
): {
  kind: 'cutting' | 'weld' | 'material-profile' | 'material-plate' | 'material-unknown' | 'other'
  reason: string
  action: WorkbenchIssueAction
} {
  const name = item.businessName ?? ''
  const moduleKey = item.sourceModuleKey

  if (moduleKey !== undefined) {
    const normalizedKey = moduleKey?.trim() ?? ''
    if (!normalizedKey) {
      return {
        kind: 'other',
        reason: '当日暂无可填报数据，请先补充业务记录后再核对',
        action: { kind: 'configure', label: '去配置' },
      }
    }
    if (normalizedKey === 'production-message-cutting' || normalizedKey === 'production-message-tower-daily') {
      return {
        kind: 'cutting',
        reason: '生产消息里没有这一天的下料记录，请补充后再核对',
        action: {
          kind: 'navigate',
          label: '去生产消息录入',
          routeTag: 'production-message',
          params: buildNavigateParams(targetDate, { metric: name || '下料' }),
        },
      }
    }
    if (normalizedKey === 'daily-weld-simulation') {
      return {
        kind: 'weld',
        reason: '每日焊接里没有这一天的焊接记录，请补充后再核对',
        action: {
          kind: 'navigate',
          label: '去每日焊接',
          routeTag: 'daily-weld',
          params: buildNavigateParams(targetDate, {
            ...(targetDate ? { month: targetDate.slice(0, 7) } : {}),
            metric: name || '焊接',
          }),
        },
      }
    }
    if (normalizedKey === 'notion_fill') {
      const materialKind = name.includes('型材')
        ? 'material-profile'
        : name.includes('板材')
          ? 'material-plate'
          : 'material-unknown'
      return {
        kind: materialKind,
        reason: '原材料入库里没有这一天的记录，夜间取数可能没有成功',
        action: {
          kind: 'navigate',
          label: '去原材料入库检查',
          routeTag: 'daily-report:notion_fill',
          params: buildNavigateParams(targetDate, {
            taskType: 'notion_fill',
            metric: name || '原材料入库',
          }),
        },
      }
    }
    return {
      kind: 'other',
      reason: '当日暂无可填报数据，请先补充业务记录后再核对',
      action: { kind: 'configure', label: '去配置' },
    }
  }

  if (name.includes('下料')) {
    return {
      kind: 'cutting',
      reason: '生产消息里没有这一天的下料记录，请补充后再核对',
      action: {
        kind: 'navigate',
        label: '去生产消息录入',
        routeTag: 'production-message',
        params: buildNavigateParams(targetDate, { metric: '下料' }),
      },
    }
  }
  if (name.includes('焊接')) {
    return {
      kind: 'weld',
      reason: '每日焊接里没有这一天的焊接记录，请补充后再核对',
      action: {
        kind: 'navigate',
        label: '去每日焊接',
        routeTag: 'daily-weld',
        params: buildNavigateParams(targetDate, {
          ...(targetDate ? { month: targetDate.slice(0, 7) } : {}),
          metric: '焊接',
        }),
      },
    }
  }
  if (name.includes('型材')) {
    return {
      kind: 'material-profile',
      reason: '原材料入库里没有这一天的记录，夜间取数可能没有成功',
      action: {
        kind: 'navigate',
        label: '去原材料入库检查',
        routeTag: 'daily-report:notion_fill',
        params: buildNavigateParams(targetDate, { taskType: 'notion_fill', metric: name || '型材' }),
      },
    }
  }
  if (name.includes('板材')) {
    return {
      kind: 'material-plate',
      reason: '原材料入库里没有这一天的记录，夜间取数可能没有成功',
      action: {
        kind: 'navigate',
        label: '去原材料入库检查',
        routeTag: 'daily-report:notion_fill',
        params: buildNavigateParams(targetDate, { taskType: 'notion_fill', metric: name || '板材' }),
      },
    }
  }
  return {
    kind: 'other',
    reason: '当日暂无可填报数据，请先补充业务记录后再核对',
    action: { kind: 'configure', label: '去配置' },
  }
}

function isDocumentLevelPermissionBlock(item: GroupSubmissionPlanItem): boolean {
  const code = item.reason?.code?.trim() ?? ''
  const permReason = item.permission?.reason?.trim() ?? ''
  if (code === 'AccessDenied' || code === 'DocumentReadOnly') return true
  if (permReason === 'document-access-denied' || permReason === 'document-read-only') return true
  if (item.permission?.status === 'unavailable') return true
  return false
}

export function buildWorkbenchIssues(
  items: readonly GroupSubmissionPlanItem[],
  options?: { targetDate?: string | null },
): BuiltWorkbenchIssues {
  const actionRequired: WorkbenchIssueItem[] = []
  const autoSkipped: WorkbenchAutoSkippedItem[] = []
  const normalItems: WorkbenchNormalItem[] = []

  const missingMaterialItems: { item: GroupSubmissionPlanItem; kind: 'material-profile' | 'material-plate' | 'material-unknown' }[] = []
  const targetDate = options?.targetDate ?? null

  for (const item of items) {
    const code = item.reason?.code?.trim() ?? ''
    const rawMsg = item.reason?.message?.trim() ?? item.sourceValue?.message?.trim() ?? item.permission?.message?.trim() ?? ''

    if (code === 'TargetCellHasFormula' || item.existing?.hasFormula === true) {
      autoSkipped.push({
        key: `formula:${item.businessId}`,
        title: item.businessName,
        reason: '目标单元格是公式，不能覆盖，已自动跳过',
        tag: '已跳过',
        technicalDetail: buildTechnicalDetail(code || 'TargetCellHasFormula', rawMsg),
      })
      continue
    }

    if (item.status === 'ready_to_write' || item.status === 'already_same') {
      normalItems.push({
        key: `normal:${item.businessId}`,
        businessId: item.businessId,
        title: item.businessName,
        valueText: formatNumericDisplay(item.sourceValue?.text, item.sourceValue?.rawNumber),
        unit: item.sourceValue?.unit?.trim() || '吨',
        alreadySame: item.status === 'already_same',
      })
      continue
    }

    if (item.status === 'missing_data' || code === 'MissingData' || item.sourceValue?.status === 'missing') {
      const missingMeta = resolveMissingDataEntry(item, targetDate)
      if (
        missingMeta.kind === 'material-profile' ||
        missingMeta.kind === 'material-plate' ||
        missingMeta.kind === 'material-unknown'
      ) {
        missingMaterialItems.push({ item, kind: missingMeta.kind })
        continue
      }
      actionRequired.push({
        key: `missing:${item.businessId}`,
        title: item.businessName,
        reason: missingMeta.reason,
        severity: 'blocking',
        category: 'missing_data',
        action: missingMeta.action,
        technicalDetail: buildTechnicalDetail(code || 'MissingData', rawMsg),
      })
      continue
    }

    if (code === 'SheetNotFound' || code === 'SheetMissing') {
      const { reason, sheetName } = formatSheetNotFoundReason(rawMsg, targetDate)
      actionRequired.push({
        key: `sheet:${item.businessId}`,
        title: item.businessName,
        reason,
        severity: 'blocking',
        category: 'position',
        action: { kind: 'open-document', label: '打开文档' },
        technicalDetail: buildTechnicalDetail(
          code,
          rawMsg,
          sheetName ? `缺失工作表：「${sheetName}」` : undefined,
        ),
      })
      continue
    }

    if (code === 'DataSourceNeedsRebind' || item.sourceValue?.status === 'needs_rebind') {
      actionRequired.push({
        key: `rebind:${item.businessId}`,
        title: item.businessName,
        reason: '数据表或字段已变更，无法自动恢复，请重新绑定数据来源',
        severity: 'blocking',
        category: 'data_error',
        autoRecoverable: false,
        action: { kind: 'open-settings', item: 'teable', label: '去设置检查' },
        technicalDetail: buildTechnicalDetail(code || 'DataSourceNeedsRebind', rawMsg),
      })
      continue
    }

    if (code === 'DataFetchFailed' || item.sourceValue?.status === 'error') {
      actionRequired.push({
        key: `dbfail:${item.businessId}`,
        title: item.businessName,
        reason: '读取业务数据失败，请检查数据库连接与来源配置',
        severity: 'blocking',
        category: 'data_error',
        action: { kind: 'open-settings', item: 'teable', label: '去设置检查' },
        technicalDetail: buildTechnicalDetail(code || 'DataFetchFailed', rawMsg),
      })
      continue
    }

    if (isDocumentLevelPermissionBlock(item) || CONFIG_ROUTE_CODES.has(code)) {
      const copy = resolveIssueCopy(code, rawMsg)
      actionRequired.push({
        key: `config:${item.businessId}`,
        title: item.businessName,
        reason: copy.description,
        severity: 'blocking',
        category: 'config',
        action: { kind: 'configure', label: '去配置' },
        technicalDetail: buildTechnicalDetail(code, rawMsg),
      })
      continue
    }

    if (
      OPEN_DOCUMENT_PERMISSION_CODES.has(code) ||
      item.permission?.status === 'protected' ||
      item.permission?.status === 'readonly' ||
      item.permission?.status === 'PermissionUnverified'
    ) {
      const permCode = code || (item.permission?.status === 'protected' ? 'CellProtected' : 'PermissionUnverified')
      const copy = resolveIssueCopy(permCode, rawMsg)
      let reason = copy.description
      if (item.existing?.isEmpty === true) {
        reason = '目标单元格已锁定且未填入数据，请打开文档确认或联系管理员解除保护'
      } else if (item.existing && !item.existing.isEmpty && item.sourceValue?.status === 'ok') {
        const existingText = item.existing.displayText?.trim() || item.existing.rawValue?.trim() || '已有内容'
        const incomingText = item.sourceValue.text?.trim() || (
          typeof item.sourceValue.rawNumber === 'number' ? String(item.sourceValue.rawNumber) : '新数值'
        )
        reason = `文档里已有 ${existingText}（已锁定），本次是 ${incomingText}，如需修改请联系管理员解除保护`
      }
      actionRequired.push({
        key: `perm:${item.businessId}`,
        businessId: item.businessId,
        title: item.businessName,
        reason,
        severity: 'blocking',
        category: 'permission',
        action: { kind: 'open-document', label: '打开文档' },
        technicalDetail: buildTechnicalDetail(permCode, rawMsg),
      })
      continue
    }

    if (item.status === 'conflict' || code === 'ValueConflict') {
      const existingText = item.existing?.displayText?.trim() || item.existing?.rawValue?.trim() || '已有内容'
      const incomingText = item.sourceValue?.text?.trim() || (
        typeof item.sourceValue?.rawNumber === 'number' ? String(item.sourceValue.rawNumber) : '新数值'
      )
      const isPolicySkip = item.action === 'skip_conflict'
      actionRequired.push({
        key: `conflict:${item.businessId}`,
        businessId: item.businessId,
        title: item.businessName,
        reason: `文档里已有 ${existingText}，本次是 ${incomingText}`,
        severity: isPolicySkip ? 'readonly' : 'decision',
        category: 'conflict',
        action: isPolicySkip
          ? { kind: 'readonly-tag', label: '已按规则跳过' }
          : { kind: 'conflict-decision', businessId: item.businessId },
        technicalDetail: buildTechnicalDetail(code || 'ValueConflict', rawMsg),
      })
      continue
    }

    const fallbackCopy = resolveIssueCopy(code, rawMsg)
    actionRequired.push({
      key: `other:${item.businessId}`,
      title: item.businessName,
      reason: fallbackCopy.category === 'unknown'
        ? '该项核对遇到异常，请查看技术详情或前往配置检查'
        : fallbackCopy.description,
      severity: 'blocking',
      category: fallbackCopy.category,
      action: { kind: 'configure', label: '去配置' },
      technicalDetail: buildTechnicalDetail(code, rawMsg),
    })
  }

  if (missingMaterialItems.length > 0) {
    const hasProfile = missingMaterialItems.some(entry => entry.kind === 'material-profile')
    const hasPlate = missingMaterialItems.some(entry => entry.kind === 'material-plate')
    if ((hasProfile && hasPlate) || missingMaterialItems.length > 1) {
      const details = missingMaterialItems
        .map(entry => `${entry.item.businessName}（${entry.item.reason?.code || 'MissingData'}）`)
        .join('、')
      const mergedMetric = hasProfile && hasPlate
        ? '型材、板材'
        : missingMaterialItems.map(entry => entry.item.businessName).filter(Boolean).join('、') || '原材料入库'
      actionRequired.push({
        key: 'missing:material-merged',
        title: hasProfile && hasPlate ? '型材入库量、板材入库量' : mergedMetric,
        reason: '原材料入库里没有这一天的记录，夜间取数可能没有成功',
        severity: 'blocking',
        category: 'missing_data',
        action: {
          kind: 'navigate',
          label: '去原材料入库检查',
          routeTag: 'daily-report:notion_fill',
          params: buildNavigateParams(targetDate, {
            taskType: 'notion_fill',
            metric: mergedMetric,
          }),
        },
        technicalDetail: `同源缺数合并：${details}`,
      })
    } else {
      for (const { item } of missingMaterialItems) {
        actionRequired.push({
          key: `missing:${item.businessId}`,
          title: item.businessName,
          reason: '原材料入库里没有这一天的记录，夜间取数可能没有成功',
          severity: 'blocking',
          category: 'missing_data',
          action: {
            kind: 'navigate',
            label: '去原材料入库检查',
            routeTag: 'daily-report:notion_fill',
            params: buildNavigateParams(targetDate, {
              taskType: 'notion_fill',
              metric: item.businessName || '原材料入库',
            }),
          },
          technicalDetail: buildTechnicalDetail(item.reason?.code || 'MissingData', item.reason?.message),
        })
      }
    }
  }

  actionRequired.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])

  return {
    actionRequired,
    autoSkipped,
    normalItems,
  }
}

export function buildRunIssueItems(
  run: GroupSubmissionRunRecord,
  options?: { includeMissingData?: boolean; allowConflictDecision?: boolean },
): WorkbenchIssueItem[] {
  const issues: WorkbenchIssueItem[] = []
  for (const item of run.items ?? []) {
    if (item.status === 'uncertain') {
      issues.push({
        key: `run-uncertain:${item.businessId}`,
        businessId: item.businessId,
        title: item.businessName,
        reason: sanitizeUserFacingMessage(item.errorMessage, item.errorCode || 'WriteStateUncertain', '同步状态未知，请到文档里确认。'),
        severity: 'blocking',
        category: 'busy',
        action: { kind: 'open-document', label: '打开文档核对' },
        technicalDetail: buildTechnicalDetail(item.errorCode || 'WriteStateUncertain', item.errorMessage, item.writeStage ? `阶段：${item.writeStage}` : undefined),
      })
      continue
    }

    if (item.status === 'conflict_pending' && options?.allowConflictDecision) {
      const existingText = item.existingBefore?.displayText?.trim() || item.existingBefore?.rawValue?.trim() || '已有内容'
      const nextText = item.valueText?.trim() || (item.numericValue != null ? String(item.numericValue) : '新值')
      issues.push({
        key: `run-conflict:${item.businessId}`,
        businessId: item.businessId,
        title: item.businessName,
        reason: `表格里已有 ${existingText}，本次数据为 ${nextText}`,
        severity: 'decision',
        category: 'conflict',
        action: { kind: 'conflict-decision', businessId: item.businessId },
        technicalDetail: buildTechnicalDetail(item.errorCode || 'ValueConflict', item.errorMessage),
      })
      continue
    }

    if (item.status === 'missing_data' && options?.includeMissingData) {
      issues.push({
        key: `run-missing:${item.businessId}`,
        businessId: item.businessId,
        title: item.businessName,
        reason: sanitizeUserFacingMessage(item.errorMessage, item.errorCode || 'MissingData', '数据来源暂未录完，补齐后会自动重试'),
        severity: 'blocking',
        category: 'missing_data',
        action: { kind: 'configure', label: '查看配置' },
        technicalDetail: buildTechnicalDetail(item.errorCode || 'MissingData', item.errorMessage),
      })
      continue
    }

    if (item.status === 'failed' || item.status === 'blocked' || item.status === 'conflict_pending') {
      issues.push({
        key: `run-failed:${item.businessId}`,
        businessId: item.businessId,
        title: item.businessName,
        reason: sanitizeUserFacingMessage(item.errorMessage, item.errorCode || 'WriteFailed', '该项未能写入，请打开文档确认或补填。'),
        severity: 'blocking',
        category: 'unknown',
        action: { kind: 'open-document', label: '打开文档' },
        technicalDetail: buildTechnicalDetail(item.errorCode || 'WriteFailed', item.errorMessage, item.writeStage ? `阶段：${item.writeStage}` : undefined),
      })
    }
  }
  issues.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
  return issues
}
