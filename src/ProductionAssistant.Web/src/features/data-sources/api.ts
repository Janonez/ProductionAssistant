import { invoke } from '../../bridge/index'
import type {
  DataCatalog,
  DataConnectionListResult,
  DataConnectionTestResult,
  DataQueryResult,
  DataTableVisibilityMode,
  QuickLookupMode,
  QuickLookupResult,
  SaveVisibleTablesResult,
  VisibleTableEntry,
} from './types'

export function formatLocalDate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function parseLocalDate(value?: string | null): Date | undefined {
  if (!value) return undefined
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!match) return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const parsed = new Date(year, month - 1, day)
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return undefined
  }
  return parsed
}

export function getRelativeDateString(offsetDays: number): string {
  const target = new Date()
  target.setDate(target.getDate() + offsetDays)
  return formatLocalDate(target)
}

export function getTodayDateString(): string {
  return getRelativeDateString(0)
}

export function fieldTypeLabel(normalizedType: string): string {
  switch (normalizedType) {
    case 'date':
      return '日期'
    case 'number':
      return '数字'
    case 'text':
      return '文本'
    case 'boolean':
      return '复选'
    case 'select':
      return '选项'
    case 'relation':
      return '关联'
    case 'formula':
      return '公式'
    case 'rollup':
      return '汇总'
    default:
      return '其他'
  }
}

export function listDataConnections(): Promise<DataConnectionListResult> {
  return invoke<DataConnectionListResult>('data.listConnections')
}

export function testDataConnection(payload: {
  connectionId?: string
  providerType?: string
  serverUrl?: string
  endpoint?: string
  token?: string
  tokenChanged?: boolean
}): Promise<DataConnectionTestResult> {
  return invoke<DataConnectionTestResult>('data.testConnection', payload, 60000)
}

export function openDataConnection(connectionId = 'teable-default'): Promise<{ opened: boolean }> {
  return invoke<{ opened: boolean }>('data.openConnection', { connectionId }, 15000)
}

export function getDataCatalog(connectionId = 'teable-default'): Promise<DataCatalog> {
  return invoke<DataCatalog>('data.getCatalog', { connectionId }, 60000)
}

export function saveVisibleTables(payload: {
  connectionId?: string
  mode: DataTableVisibilityMode
  tables: VisibleTableEntry[]
}): Promise<SaveVisibleTablesResult> {
  return invoke<SaveVisibleTablesResult>('data.saveVisibleTables', payload, 60000)
}

export function queryDataTable(payload: {
  connectionId?: string
  tableId: string
  valueFieldId?: string
  viewId?: string
  dateFieldId?: string
  startDate?: string
  endDate?: string
  aggregation?: string
  includeSampleRecords?: boolean
  sampleLimit?: number
  limit?: number
  search?: string
}): Promise<DataQueryResult> {
  return invoke<DataQueryResult>('data.queryTable', payload, 60000)
}

export function quickLookupData(payload: {
  connectionId?: string
  mode: QuickLookupMode
  keyword?: string
  startDate?: string
  endDate?: string
  tableId?: string
  dateFieldId?: string
  perTableLimit?: number
}): Promise<QuickLookupResult> {
  return invoke<QuickLookupResult>('data.quickLookup', payload, 60000)
}
