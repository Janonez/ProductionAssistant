export type BusinessDataOption = {
  value: string
  label: string
  sourceId?: string
  fieldId?: string
  connectionId?: string | null
  providerType?: string | null
  namespaceId?: string | null
  namespaceName?: string | null
  tableName?: string | null
  fieldName?: string | null
  dateFieldId?: string | null
  dateFieldName?: string | null
  fieldType?: string | null
  aggregation?: string | null
  viewId?: string | null
  viewName?: string | null
}
export type SubmissionCatalogField = {
  fieldId: string
  displayName: string
  fieldType: string
  isNumeric: boolean
  isDate: boolean
}
export type SubmissionCatalogView = {
  viewId: string
  displayName: string
}
export type SubmissionCatalogTable = {
  tableId: string
  tableName: string
  namespaceId: string
  namespaceName: string
  fields: SubmissionCatalogField[]
  dateFields: SubmissionCatalogField[]
  views: SubmissionCatalogView[]
}
export type BusinessDataSourceStatus = 'valid' | 'needs_rebind' | 'unverified'
export type PositionSample = { date: string; cell: string }
export type CellIdentity = {
  version: 1
  sheet: { template: string; sample: string }
  axis: 'columns' | 'rows'
  date: { format: string; span: number; offset: number }
  crossLabels: string[]
  pathLabels: string[]
  evidence: { date: string; address: string; sheet: string }
}
export type IdentityPosition = {
  status: 'configured'
  mode: 'identity'
  identity: CellIdentity
  summary?: string
}
export type FixedPosition = {
  status: 'configured'
  mode: 'fixed'
  sheet: string
  first: PositionSample
  second: PositionSample
  direction: 'right' | 'down'
  step: number
  preview: PositionSample[]
  summary?: string
  range?: string
}
export type ConfiguredPosition = IdentityPosition | FixedPosition
export type InvalidPosition = {
  status: 'invalid'
  mode?: 'identity' | 'fixed'
  identity?: CellIdentity
  summary?: string
  sheet?: string
  first?: PositionSample
  second?: PositionSample
  direction?: 'right' | 'down'
  step?: number
  preview?: PositionSample[]
  range?: string
}
export type BusinessPosition = { status: 'unconfigured' } | ConfiguredPosition | InvalidPosition
export type BusinessConfigValue = {
  name: string
  dataSource?: BusinessDataOption
  position: BusinessPosition
  dataSourceStatus?: BusinessDataSourceStatus | null
  dataSourceMessage?: string | null
}
export type BusinessListItem = BusinessConfigValue & { id: string }
export type ExecutionRules = {
  automatic: boolean
  businessDateMode: 'yesterday' | 'today'
  time: string
  weekdays: number[]
  missingData: 'wait' | 'skip'
  retryMinutes: number
  retryUntil: string
  conflictPolicy: 'ask' | 'skip'
}
export type SubmissionConfiguration = {
  revision: number
  businesses: BusinessListItem[]
  rules: ExecutionRules
  hasBusiness: boolean
  nextRunAt: string | null
  dataOptions: BusinessDataOption[]
  catalogStatus?: 'ready' | 'unconfigured' | 'error'
  catalogError?: string | null
  connectionName?: string | null
  catalogTables?: SubmissionCatalogTable[]
}
export type BusinessPositionUpdate = { id: string; position: ConfiguredPosition }
export type ConfigurationChange =
  | { rules: ExecutionRules }
  | { business: BusinessListItem }
  | { businesses: BusinessListItem[] }
  | { businessPositions: BusinessPositionUpdate[] }
  | { deleteBusinessId: string }
  | { deleteBusinessIds: string[] }
export type ConfigurationSaveResult = { configuration?: SubmissionConfiguration; error?: string; fieldErrors?: Record<string, string>; conflict?: boolean }
export type SaveConfiguration = (change: ConfigurationChange) => Promise<ConfigurationSaveResult>

export type RecordingStepInput = { businessId: string; name: string }
export type RecordingPreviewDateReason = 'explicit' | 'next-month' | 'nearest-available' | 'today'
export type RecordingPreviewItem = {
  businessId: string
  sheet?: string
  address?: string
  color?: string
  matchedDays?: number
  totalDaysInMonth?: number
  firstDate?: string
  lastDate?: string
  firstAddress?: string
  lastAddress?: string
  spacingText?: string
  missingDates?: string[]
  crossMonthVerified?: boolean
  error?: { code: string; message: string }
}
export type RecordingPreviewResult = {
  date: string
  dateReason: RecordingPreviewDateReason
  sheet: string | null
  items: RecordingPreviewItem[]
}
export type RecordingItemSnapshot = {
  businessId: string
  name: string
  skipped: boolean
  position: ConfiguredPosition | null
}
export type RecordingBannerSnapshot = {
  capturing: boolean
  status: string
  stepText: string
  echoText: string
  showPrev: boolean
  canPrev?: boolean
  showSkip: boolean
  canSkip?: boolean
  cancelLabel?: string
}
export type RecordingEvent =
  | { seq: number; type: 'step'; index: number; businessId: string }
  | { seq: number; type: 'captured'; businessId: string; position: ConfiguredPosition; summary: string }
  | { seq: number; type: 'fallback'; businessId: string; reason: string }
  | { seq: number; type: 'finished' }
  | { seq: number; type: 'cancelled'; reason?: string }
  | { seq: number; type: 'error'; code: string; message: string }
export type RecordingSessionSnapshot = {
  sessionId: string
  state: 'recording' | 'finished' | 'cancelled' | 'error'
  stepIndex: number
  totalSteps: number
  currentBusinessId: string | null
  stepMode: 'waiting' | 'fallback' | 'captured' | 'finished'
  activeSheetName: string | null
  banner: RecordingBannerSnapshot
  items: RecordingItemSnapshot[]
  preview: RecordingPreviewResult | null
  errorCode: string | null
  errorMessage: string | null
  eventSeq: number
  events: RecordingEvent[]
}
export type RecordingControlAction = 'prev' | 'skip' | 'retry'
export interface SubmissionPositionAdapter {
  startRecording: (steps: RecordingStepInput[], options?: { referenceDate?: string }) => Promise<RecordingSessionSnapshot>
  pollRecording: (sessionId: string, sinceEventSeq: number) => Promise<RecordingSessionSnapshot>
  sendAction: (sessionId: string, action: RecordingControlAction, sinceEventSeq: number) => Promise<RecordingSessionSnapshot>
  cancelRecording: (sessionId?: string) => Promise<{ cancelled: boolean }>
  previewPositions: (items: { businessId: string; name?: string; position: BusinessPosition }[], options?: { date?: string; highlight?: boolean }) => Promise<RecordingPreviewResult>
  clearPreview: () => Promise<{ cleared: boolean }>
}

export function defaultBusinessName(option: { label: string; value?: string }) {
  const parts = option.label.split(' · ').map(part => part.trim()).filter(Boolean)
  return parts.length > 1 ? parts[parts.length - 1] : option.label.trim()
}

export function formatSourceBrief(source?: BusinessDataOption): string {
  if (!source) return ''
  const tableName = source.tableName?.trim() ?? ''
  const fieldName = source.fieldName?.trim() ?? ''
  if (tableName && fieldName) return `${tableName} · ${fieldName}`
  if (fieldName) return fieldName
  return source.label?.trim() ?? ''
}

function shortSheetName(raw?: string | null): string {
  const text = raw?.trim() ?? ''
  if (!text) return ''
  return text.replace(/[（(]\s*(?:\d{2,4}年|\{yy\}年|\{yyyy\}年)[^）)]*[）)]\s*$/, '').trim() || text
}

function extractAxisAnchor(address?: string | null, axis?: 'columns' | 'rows'): string {
  const match = /^([A-Z]{1,3})(\d+)$/i.exec(address?.trim() ?? '')
  if (!match) return ''
  if (axis === 'rows') return `${match[1].toUpperCase()}列`
  return `第${match[2]}行`
}

export function formatPositionBadge(position: BusinessPosition): {
  label: string
  title?: string
  variant: 'secondary' | 'outline'
  tone?: 'located' | 'fixed' | 'destructive' | 'muted'
} {
  if (position.status === 'unconfigured') {
    return { label: '待录制位置', variant: 'outline', tone: 'muted' }
  }
  if (position.status === 'invalid') {
    return { label: '需重新录制', variant: 'secondary', tone: 'destructive' }
  }
  if (position.mode === 'fixed') {
    const sheet = shortSheetName(position.sheet)
    const anchor = extractAxisAnchor(position.first.cell, position.direction === 'right' ? 'columns' : 'rows')
    const label = sheet ? `固定间隔 · ${sheet}${anchor ? ' ' + anchor : ''}` : '固定间隔'
    return {
      label,
      title: `固定间隔定位：${position.sheet}`,
      variant: 'secondary',
      tone: 'fixed',
    }
  }
  const sheet = shortSheetName(position.identity.sheet.sample || position.identity.evidence.sheet)
  const anchor = extractAxisAnchor(position.identity.evidence.address, position.identity.axis)
  const label = sheet && anchor
    ? `${sheet} · ${anchor}`
    : sheet
      ? `已定位 · ${sheet}`
      : anchor
        ? `已定位 · ${anchor}`
        : '已定位'
  const pathText = position.identity.pathLabels.length ? ` · ${position.identity.pathLabels.join(' / ')}` : ''
  return {
    label,
    title: `填报位置：${position.identity.evidence.sheet}${pathText}`,
    variant: 'secondary',
    tone: 'located',
  }
}

export function positionSummaryText(position: BusinessPosition) {
  if (position.status === 'unconfigured') return '待录制位置'
  if (position.status === 'invalid') return '位置已失效，请重新录制'
  if (position.mode === 'fixed') return '按固定间隔定位（表格结构变化后需重录）'
  if (position.summary?.trim()) return position.summary.trim()
  const basePath = position.identity.pathLabels.join(' · ')
  return position.identity.crossLabels.length > 0
    ? `${basePath} · ${position.identity.crossLabels.join(' / ')}`
    : basePath
}

export function formatMonthDay(iso: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!match) return iso
  return `${Number(match[2])}月${Number(match[3])}日`
}

export function formatMissingDatesSummary(missingDates?: readonly string[]) {
  if (!Array.isArray(missingDates) || missingDates.length === 0) return ''
  if (missingDates.length <= 4) {
    return `未识别 ${missingDates.map(formatMonthDay).join('、')}`
  }
  return `未识别 ${formatMonthDay(missingDates[0])}–${formatMonthDay(missingDates[missingDates.length - 1])} 等 ${missingDates.length} 天`
}

export function formatMatchedDaysText(
  item: Pick<
    RecordingPreviewItem,
    'matchedDays' | 'totalDaysInMonth' | 'firstDate' | 'lastDate' | 'firstAddress' | 'lastAddress' | 'spacingText' | 'missingDates'
  > | undefined,
  mode?: 'identity' | 'fixed',
) {
  if (item?.matchedDays && item.firstDate && item.lastDate) {
    const dateRange = `${formatMonthDay(item.firstDate)} – ${formatMonthDay(item.lastDate)}`
    const missing = formatMissingDatesSummary(item.missingDates)
    const total = item.totalDaysInMonth && item.totalDaysInMonth >= item.matchedDays ? item.totalDaysInMonth : null
    const countPart = total
      ? `（${item.matchedDays}/${total} 天${missing ? `，${missing}` : ''}）`
      : `（${item.matchedDays} 天${missing ? `，${missing}` : ''}）`

    if (item.firstAddress && item.lastAddress) {
      const parts = [`${item.firstAddress} → ${item.lastAddress}`]
      if (item.spacingText) parts.push(item.spacingText)
      parts.push(`${dateRange}${countPart}`)
      if (mode === 'fixed') parts.push('表格结构变化后需重录')
      return parts.join(' · ')
    }

    return mode === 'fixed'
      ? `已推算 ${item.matchedDays} 个填报日（${dateRange}）· 表格结构变化后需重录`
      : `已识别 ${item.matchedDays} 个填报日（${dateRange}）`
  }
  if (mode === 'fixed') return '按固定间隔推算 · 表格结构变化后需重录'
  return '已识别填报位置'
}

export function previewBannerText(preview: RecordingPreviewResult) {
  const sheetLabel = preview.sheet ? `「${preview.sheet}」` : '目标工作表'
  if (preview.dateReason === 'next-month') {
    return `已在${sheetLabel}高亮下月填报范围，顺带验证跨月换表。`
  }
  if (preview.dateReason === 'nearest-available') {
    return `今日不在当前表内，已在${sheetLabel}高亮最近可用月份的填报范围。`
  }
  return `已在${sheetLabel}高亮本月填报范围，请核对文档中的彩色标注。`
}
