import { invoke } from '../../bridge/index'
import type {
  OpenSyncConfigResult,
  ProductionBindingsState,
  ProductionSchemaCheckResult,
  ProjectMasterResolvedFields,
  ProjectOption,
  SaveProductionBindingsPayload,
} from './types'

interface DataQueryRecordRow {
  recordId?: string
  id?: string
  fields?: Record<string, unknown>
  [key: string]: unknown
}

interface DataQueryResponse {
  succeeded?: boolean
  message?: string
  records?: DataQueryRecordRow[]
  sampleRecords?: Array<{
    recordId?: string
    fields?: Record<string, unknown>
  }>
}

function readCellText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = readCellText(item)
      if (text) return text
    }
    return ''
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return readCellText(obj.title ?? obj.name ?? obj.label ?? obj.value)
  }
  return ''
}

export async function getBindings(): Promise<ProductionBindingsState> {
  return invoke<ProductionBindingsState>('production.getBindings')
}

export async function saveBindings(payload: SaveProductionBindingsPayload): Promise<{ saved: boolean }> {
  return invoke<{ saved: boolean }>('production.saveBindings', payload, 120000)
}

export async function checkSchema(): Promise<ProductionSchemaCheckResult> {
  return invoke<ProductionSchemaCheckResult>('production.checkSchema', {}, 30000)
}

export async function openSyncConfig(): Promise<OpenSyncConfigResult> {
  return invoke<OpenSyncConfigResult>('intranet.openSyncConfig', {})
}

export async function refreshDataSources(): Promise<unknown> {
  return invoke('settings.refreshDataSources', {}, 60000)
}

export async function fetchProjectMasterOptions(
  tableId: string,
  fieldMapping?: ProjectMasterResolvedFields,
): Promise<ProjectOption[]> {
  if (!tableId) return []
  const result = await invoke<DataQueryResponse>('data.queryTable', {
    tableId,
    includeSampleRecords: true,
    detailLimit: 500,
  }, 30000)

  if (result?.succeeded === false) {
    throw new Error(result.message || '读取项目主表失败。')
  }

  const nameKey = fieldMapping?.projectName || '项目'
  const workOrderKey = fieldMapping?.workOrder || '工作令'
  const customerKey = fieldMapping?.customer || '用户'

  const options: ProjectOption[] = []
  const seenIds = new Set<string>()

  if (Array.isArray(result?.records) && result.records.length > 0) {
    for (let i = 0; i < result.records.length; i += 1) {
      const row = result.records[i]
      const fields = (row.fields && typeof row.fields === 'object' ? row.fields : row) as Record<string, unknown>
      const name = readCellText(fields[nameKey] ?? fields['项目'] ?? fields['项目名称'])
      if (!name) continue
      const id = readCellText(row.recordId ?? row.id ?? fields.__recordId ?? fields._recordId) || `${tableId}:${i}:${name}`
      if (seenIds.has(id)) continue
      seenIds.add(id)
      const workOrder = readCellText(fields[workOrderKey] ?? fields['工作令'])
      const customer = readCellText(fields[customerKey] ?? fields['用户'] ?? fields['客户'])
      options.push({
        id,
        name,
        ...(workOrder ? { workOrder } : {}),
        ...(customer ? { customer } : {}),
      })
    }
    return options
  }

  if (Array.isArray(result?.sampleRecords)) {
    for (const sample of result.sampleRecords) {
      const fields = sample.fields ?? {}
      const name = readCellText(fields[nameKey] ?? fields['项目'] ?? fields['项目名称'])
      if (!name) continue
      const id = sample.recordId || `${tableId}:${name}`
      if (seenIds.has(id)) continue
      seenIds.add(id)
      const workOrder = readCellText(fields[workOrderKey] ?? fields['工作令'])
      const customer = readCellText(fields[customerKey] ?? fields['用户'] ?? fields['客户'])
      options.push({
        id,
        name,
        ...(workOrder ? { workOrder } : {}),
        ...(customer ? { customer } : {}),
      })
    }
  }

  return options
}
