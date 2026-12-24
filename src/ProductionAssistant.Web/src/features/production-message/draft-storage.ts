import type { ProductionMsgConfig, StagingRow } from './types'

export const PRODUCTION_MSG_CONFIG_KEY = 'pa.production-message.config.v1'
export const PRODUCTION_MSG_DRAFT_KEY = 'pa.production-message.draft.v1'

export const DEFAULT_PRODUCTION_MSG_CONFIG: ProductionMsgConfig = {
  autoSyncFineReport: false,
  stripChatHeader: true,
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export interface StoredProductionDraft {
  text: string
  rows: StagingRow[]
  updatedAt: string
}

function resolveStorage(storage?: StorageLike): StorageLike | null {
  if (storage) return storage
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

export function loadProductionMsgConfig(storage?: StorageLike): ProductionMsgConfig {
  const target = resolveStorage(storage)
  if (!target) return { ...DEFAULT_PRODUCTION_MSG_CONFIG }
  try {
    const raw = target.getItem(PRODUCTION_MSG_CONFIG_KEY)
    if (!raw) return { ...DEFAULT_PRODUCTION_MSG_CONFIG }
    const parsed = JSON.parse(raw) as Partial<ProductionMsgConfig> | null
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PRODUCTION_MSG_CONFIG }
    return {
      autoSyncFineReport:
        typeof parsed.autoSyncFineReport === 'boolean'
          ? parsed.autoSyncFineReport
          : DEFAULT_PRODUCTION_MSG_CONFIG.autoSyncFineReport,
      stripChatHeader:
        typeof parsed.stripChatHeader === 'boolean'
          ? parsed.stripChatHeader
          : DEFAULT_PRODUCTION_MSG_CONFIG.stripChatHeader,
    }
  } catch {
    return { ...DEFAULT_PRODUCTION_MSG_CONFIG }
  }
}

export function saveProductionMsgConfig(config: ProductionMsgConfig, storage?: StorageLike): void {
  const target = resolveStorage(storage)
  if (!target) return
  try {
    target.setItem(PRODUCTION_MSG_CONFIG_KEY, JSON.stringify(config))
  } catch {
    // Ignore storage quota / security errors.
  }
}

export function loadProductionDraft(storage?: StorageLike): StoredProductionDraft | null {
  const target = resolveStorage(storage)
  if (!target) return null
  try {
    const raw = target.getItem(PRODUCTION_MSG_DRAFT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoredProductionDraft> | null
    if (!parsed || typeof parsed !== 'object' || typeof parsed.text !== 'string' || !Array.isArray(parsed.rows)) {
      return null
    }
    return {
      text: parsed.text,
      rows: parsed.rows,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    }
  } catch {
    return null
  }
}

export function saveProductionDraft(draft: StoredProductionDraft, storage?: StorageLike): void {
  const target = resolveStorage(storage)
  if (!target) return
  try {
    target.setItem(PRODUCTION_MSG_DRAFT_KEY, JSON.stringify(draft))
  } catch {
    // Ignore storage quota / security errors.
  }
}

export function clearProductionDraft(storage?: StorageLike): void {
  const target = resolveStorage(storage)
  if (!target) return
  try {
    target.removeItem(PRODUCTION_MSG_DRAFT_KEY)
  } catch {
    // Ignore storage errors.
  }
}
