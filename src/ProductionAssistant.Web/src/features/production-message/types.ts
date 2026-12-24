export const SHIFT_OPTIONS = ['双班', '单班', '无'] as const
export type ShiftValue = (typeof SHIFT_OPTIONS)[number]

export const SYNC_STATUS_OPTIONS = ['未同步', '已同步', '同步失败', '状态未知'] as const
export type PersistedSyncStatus = (typeof SYNC_STATUS_OPTIONS)[number] | null
export type UiSyncStatus = PersistedSyncStatus | '同步中'

export type EditableFieldKey = 'date' | 'biz' | 'shift' | 'proj' | 'n' | 'w'

export interface FieldSpan {
  s: number
  e: number
}

export interface ProjectOption {
  id: string
  name: string
  workOrder?: string
  customer?: string
}

export interface StagingRow {
  id: string
  src: string
  lineIdx?: number
  hdrIdx?: number
  manual: boolean
  selected: boolean
  date: string
  biz: string
  shift: string
  proj: string
  projId?: string
  n: string
  w: string
  dirtyFields: Partial<Record<EditableFieldKey, boolean>>
  spans: Partial<Record<EditableFieldKey, FieldSpan>>
}

export interface ProductionLogRecord {
  recordId: string
  createdTime: string
  date: string
  biz: string
  shift: string
  proj: string
  n: number
  w: number
  rawMessage: string | null
  syncStatus: UiSyncStatus
  syncNote: string | null
}

export interface ProductionMsgConfig {
  autoSyncFineReport: boolean
  stripChatHeader: boolean
}

export interface ProjectMasterFieldMapping {
  projectNameField?: string
  workOrderField?: string
  customerField?: string
}

export type SchemaBindingState =
  | 'cache_stale'
  | 'unbound'
  | 'visibility_or_base_limited'
  | 'missing_columns'
  | 'ready'

export interface SchemaColumnStatus {
  column: string
  expectedType: string
  present: boolean
  actualType?: string
  missingOptions?: string[]
  message?: string
}

export interface ProductionSchemaCheckResult {
  state: SchemaBindingState
  message: string
  cuttingColumns: SchemaColumnStatus[]
  projectColumns: SchemaColumnStatus[]
  intranetConfigExists: boolean
  intranetConfigSummary?: string
}
