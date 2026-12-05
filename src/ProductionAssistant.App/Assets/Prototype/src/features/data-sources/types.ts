export type ProviderCapabilities = {
  supportsStableFieldId: boolean
  supportsViews: boolean
  supportsServerAggregation: boolean
  supportsWrite: boolean
  maxPageSize: number
}

export type DataConnectionItem = {
  connectionId: string
  displayName: string
  providerType: string
  endpoint: string
  configured: boolean
  capabilities: ProviderCapabilities | null
}

export type DataConnectionListResult = {
  connections: DataConnectionItem[]
}

export type DataConnectionTestResult = {
  succeeded: boolean
  message: string
  namespaceCount: number
}

export type DataFieldSchema = {
  fieldId: string
  displayName: string
  normalizedType: string
  rawType: string
  isNumeric: boolean
  isDate: boolean
  isPrimary: boolean
  foreignTableId?: string | null
}

export type DataViewSchema = {
  viewId: string
  displayName: string
  viewType: string
}

export type DataTableSchema = {
  tableId: string
  displayName: string
  namespaceId: string
  fields: DataFieldSchema[]
  views: DataViewSchema[]
}

export type DataNamespaceSchema = {
  namespaceId: string
  displayName: string
  tables: DataTableSchema[]
}

export type VisibleTableEntry = {
  tableId: string
  tableName: string
  namespaceId: string
  namespaceName: string
}

export type DataTableVisibilityMode = 'all' | 'selected'

export type DataTableVisibility = {
  mode: DataTableVisibilityMode
  visibleTableIds: string[]
  missingTables: VisibleTableEntry[]
}

export type DataCatalog = {
  connectionId: string
  providerType: string
  fetchedAtUtc: string
  namespaces: DataNamespaceSchema[]
  visibility: DataTableVisibility
}

export type SaveVisibleTablesResult = {
  connectionId: string
  mode: DataTableVisibilityMode
  visibleTableIds: string[]
  message: string
}

export type DataQueryMetadata = {
  executionPath: string
  businessDate?: string | null
  timeZone: string
  elapsedMilliseconds: number
  requestCount: number
}

export type DataSampleRecord = {
  recordId: string
  dateText?: string | null
  numericValue?: number | null
  fields: Record<string, unknown>
}

export type DataQueryResult = {
  succeeded: boolean
  status: string
  message: string
  value: number | null
  rowCount: number
  unit?: string | null
  decimalPlaces?: number | null
  sampleRecords?: DataSampleRecord[] | null
  metadata: DataQueryMetadata
  columns?: DataFieldSchema[] | null
  records?: Record<string, unknown>[] | null
  truncated?: boolean
}

export type QuickLookupMode = 'keyword' | 'date'

export type QuickLookupTableGroup = {
  tableId: string
  tableName: string
  namespaceName: string
  dateFieldName?: string | null
  rowCount: number
  truncated: boolean
  columns: DataFieldSchema[]
  records: Record<string, unknown>[]
}

export type QuickLookupWarning = {
  tableId: string
  tableName: string
  message: string
}

export type QuickLookupResult = {
  mode: QuickLookupMode
  connectionId: string
  scannedTableCount: number
  matchedTableCount: number
  matchedRecordCount: number
  elapsedMilliseconds: number
  groups: QuickLookupTableGroup[]
  warnings: QuickLookupWarning[]
}
