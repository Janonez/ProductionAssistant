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
  product?: string
  status?: string
}

export type MatchConfidence = 'auto' | 'ambiguous' | 'unmatched' | 'manual'

export type FieldMatchSource = 'exact' | 'alias' | 'fuzzy_auto' | 'manual' | 'inherited'

export interface ResidualSpan {
  s: number
  e: number
  raw: string
  normalizedKey: string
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
  matchConfidence?: MatchConfidence
  candidateProjectIds?: string[]
  n: string
  w: string
  dirtyFields: Partial<Record<EditableFieldKey, boolean>>
  spans: Partial<Record<EditableFieldKey, FieldSpan>>
  rawQueries?: Partial<Record<EditableFieldKey, string>>
  matchedBy?: Partial<Record<EditableFieldKey, FieldMatchSource>>
  matchedAliasId?: Partial<Record<EditableFieldKey, string>>
  residualSpans?: ResidualSpan[]
  skipAliasMemory?: boolean
}

export interface ProductionLogRecord {
  recordId: string
  primaryTitle?: string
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
  configVersion?: number
}

export interface ProjectMasterFieldMapping {
  projectNameField?: string
  workOrderField?: string
  customerField?: string
}

export interface ProductionTableOption {
  tableId: string
  name: string
  baseId: string
  baseName: string
  path: string
}

export interface ProductionBindingsState {
  configured: boolean
  catalogStatus?: 'live' | 'stale' | 'unconfigured'
  catalogError?: string
  cutting: { bound: boolean; tableId?: string; name: string; path: string }
  towerDaily?: { bound: boolean; tableId?: string; name: string; path: string }
  projectMaster?: {
    bound: boolean
    tableId: string
    name: string
    baseId?: string
    baseName?: string
  }
  projectMasterTableId?: string
  projectMasterTableName?: string
  projectFieldMappings?: Record<string, string>
  tables?: ProductionTableOption[]
  usesBusinessSections: boolean
  businessSections: string[]
  sources: Array<{ id: string; name: string; path: string; businessSection: string }>
  selected: Record<string, string>
}

export interface SaveProductionBindingsPayload {
  cutting?: string
  towerDaily?: string
  projectMasterTableId?: string
  projectMasterTableName?: string
  projectFieldMappings?: Record<string, string>
}

export type SchemaBindingState =
  | 'cache_stale'
  | 'unbound'
  | 'visibility_or_base_limited'
  | 'missing_columns'
  | 'ready'

export type SchemaColumnCheckStatus = 'ready' | 'missing' | 'type_mismatch' | 'options_missing'

export interface SchemaColumnStatus {
  name: string
  column: string
  group?: 'business' | 'metadata' | 'project'
  status: SchemaColumnCheckStatus
  present: boolean
  expectedType: string
  actualType?: string | null
  missingOptions?: string[]
  detail: string
  message?: string
  role?: string
  fieldId?: string | null
  fieldName?: string | null
}

export interface ProjectMasterResolvedFields {
  projectName?: string
  workOrder?: string
  customer?: string
  product?: string
  status?: string
}

export interface DerivedProjectRoleRef {
  fieldId: string
  fieldName: string
}

export interface DerivedProjectTableInfo {
  tableId: string
  tableName: string
  baseId: string
  baseName: string
  linkFieldId: string
  linkFieldName: string
  resolvedRoles: Record<string, DerivedProjectRoleRef>
}

export interface IntranetSyncRuleField {
  cell: string
  label: string
  source: string
  format?: string | null
  onEmpty: string
}

export interface IntranetSyncRuleSummary {
  enabled: boolean
  displayName: string
  reportPath: string[]
  offsetDays: number
  skipIfUnchanged: boolean
  fields: IntranetSyncRuleField[]
  configPath: string
  validationError?: string | null
}

export interface ProductionSchemaCheckResult {
  state: SchemaBindingState
  bindingState?: SchemaBindingState
  message: string
  cuttingColumns: SchemaColumnStatus[]
  projectColumns: SchemaColumnStatus[]
  resolvedProjectFields?: ProjectMasterResolvedFields
  derivedProjectTable?: DerivedProjectTableInfo | null
  syncRuleSummary?: IntranetSyncRuleSummary | null
  projects?: ProjectOption[] | null
  projectsUpdatedAt?: string | null
  projectLoadError?: string | null
  intranetConfigExists: boolean
  intranetConfigSummary?: string
  intranetConfigError?: string
}

export interface OpenSyncConfigResult {
  ok: boolean
  path: string
}

export type ConflictFieldKey = 'proj' | 'shift' | 'n' | 'w'
export type ConflictResolutionChoice = 'keep_existing' | 'use_incoming'

export interface ProductionWriteFieldConflict {
  field: ConflictFieldKey
  label: string
  existingValue: string
  existingDisplay: string
  incomingValue: string
  incomingDisplay: string
}

export interface WriteProductionRowInput {
  rowId: string
  date: string
  biz: string
  shift: string
  projId: string
  proj: string
  n: number
  w: number
  rawMessage: string | null
  manual: boolean
  conflictResolutions?: Partial<Record<ConflictFieldKey, ConflictResolutionChoice>>
}

export interface WriteProductionRowsPayload {
  mode: 'cutting_v2'
  autoSync: boolean
  rows: WriteProductionRowInput[]
}

export interface WriteProductionRowItemResult {
  rowId: string
  ok: boolean
  recordId: string | null
  date: string
  error: string | null
  action?: 'created' | 'updated' | null
  status?: 'ok' | 'conflict' | 'error' | null
  errorCode?: string | null
  existingRecordId?: string | null
  conflicts?: ProductionWriteFieldConflict[] | null
  autoFillFields?: string[] | null
  filledFields?: string[] | null
  overwrittenFields?: string[] | null
}

export interface WriteProductionRowsResult {
  mode: string
  succeededCount: number
  failedCount: number
  conflictCount?: number
  items: WriteProductionRowItemResult[]
}

export interface SyncIntranetRowsPayload {
  recordIds?: string[]
  recordId?: string
  confirmUncertain?: boolean
  isAutoRelay?: boolean
}

export interface SyncIntranetRowItemResult {
  recordId: string
  ok: boolean
  syncStatus: string
  syncNote: string
  errorCode: string | null
  confirmationRequired: boolean
  shortCircuited: boolean
}

export interface SyncIntranetRowsResult {
  total: number
  syncedCount: number
  failedCount: number
  uncertainCount: number
  shortCircuited: boolean
  shortCircuitCode: string | null
  items: SyncIntranetRowItemResult[]
}

export interface ListProductionRecordsResult {
  records: ProductionLogRecord[]
  fetchedAt: string
}
