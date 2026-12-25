import { invoke } from '../../bridge/index'
import type {
  ListProductionRecordsResult,
  OpenSyncConfigResult,
  ProductionBindingsState,
  ProductionSchemaCheckResult,
  ProjectOption,
  SaveProductionBindingsPayload,
  SyncIntranetRowsPayload,
  SyncIntranetRowsResult,
  WriteProductionRowsPayload,
  WriteProductionRowsResult,
} from './types'

export async function getBindings(): Promise<ProductionBindingsState> {
  return invoke<ProductionBindingsState>('production.getBindings')
}

export async function saveBindings(payload: SaveProductionBindingsPayload): Promise<{ saved: boolean }> {
  return invoke<{ saved: boolean }>('production.saveBindings', payload, 120000)
}

export async function checkSchema(options?: { includeProjects?: boolean }): Promise<ProductionSchemaCheckResult> {
  return invoke<ProductionSchemaCheckResult>('production.checkSchema', options ?? {}, 60000)
}

export async function loadProductionSchemaAndProjects(): Promise<ProductionSchemaCheckResult> {
  return checkSchema({ includeProjects: true })
}

export async function openSyncConfig(): Promise<OpenSyncConfigResult> {
  return invoke<OpenSyncConfigResult>('intranet.openSyncConfig', {})
}

export async function refreshDataSources(): Promise<unknown> {
  return invoke('settings.refreshDataSources', {}, 60000)
}

export async function fetchProjectMasterOptions(): Promise<ProjectOption[]> {
  const result = await checkSchema({ includeProjects: true })
  if (result.projectLoadError) {
    throw new Error(result.projectLoadError)
  }
  return Array.isArray(result.projects) ? result.projects : []
}

export async function writeProductionRows(
  payload: WriteProductionRowsPayload,
): Promise<WriteProductionRowsResult> {
  return invoke<WriteProductionRowsResult>('production.write', payload, 120000)
}

export async function syncIntranetRows(
  payload: SyncIntranetRowsPayload,
): Promise<SyncIntranetRowsResult> {
  return invoke<SyncIntranetRowsResult>('intranet.syncRow', payload, 180000)
}

export async function listProductionRecords(options?: {
  limit?: number
}): Promise<ListProductionRecordsResult> {
  return invoke<ListProductionRecordsResult>('production.listRecords', options ?? {}, 60000)
}
