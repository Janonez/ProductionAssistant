import { invoke } from '../../bridge/index'
import { createEmptyLexicon, type ProductionMessageLexicon } from './lexicon-types'
import type {
  ListProductionRecordsResult,
  OpenSyncConfigResult,
  ProductionBindingsState,
  ProductionSchemaCheckResult,
  SaveProductionBindingsPayload,
  SyncIntranetRowsPayload,
  SyncIntranetRowsResult,
  WriteProductionRowsPayload,
  WriteProductionRowsResult,
} from './types'

export async function getBindings(options?: { liveCatalog?: boolean }): Promise<ProductionBindingsState> {
  return invoke<ProductionBindingsState>('production.getBindings', options)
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

function normalizeLexiconResponse(raw: unknown): ProductionMessageLexicon {
  const candidate =
    raw && typeof raw === 'object' && 'lexicon' in raw
      ? (raw as { lexicon?: unknown }).lexicon
      : raw
  if (!candidate || typeof candidate !== 'object') {
    return createEmptyLexicon()
  }
  const obj = candidate as Partial<ProductionMessageLexicon>
  return {
    schemaVersion: 1,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : '',
    aliases: Array.isArray(obj.aliases) ? obj.aliases : [],
    stopwords: Array.isArray(obj.stopwords) ? obj.stopwords : [],
  }
}

export async function getProductionLexicon(): Promise<ProductionMessageLexicon> {
  const result = await invoke<unknown>('production.lexicon.get', {})
  return normalizeLexiconResponse(result)
}

export async function saveProductionLexicon(
  lexicon: ProductionMessageLexicon,
): Promise<ProductionMessageLexicon> {
  const result = await invoke<unknown>('production.lexicon.save', { lexicon })
  return normalizeLexiconResponse(result)
}
