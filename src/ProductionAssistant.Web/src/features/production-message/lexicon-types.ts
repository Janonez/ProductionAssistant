export type LexiconScope = 'project' | 'shift' | 'biz'

export interface AliasEntry {
  id: string
  scope: LexiconScope
  contextId?: string
  normalizedKey: string
  rawSample: string
  targetId: string
  targetLabelSnapshot: string
  hitCount: number
  createdAt: string
  updatedAt: string
  lastHitAt?: string
}

export interface StopwordEntry {
  id: string
  normalizedKey: string
  rawSample: string
  createdAt: string
}

export interface ProductionMessageLexicon {
  schemaVersion: 1
  updatedAt: string
  aliases: AliasEntry[]
  stopwords: StopwordEntry[]
}

export function createEmptyLexicon(updatedAt = ''): ProductionMessageLexicon {
  return {
    schemaVersion: 1,
    updatedAt,
    aliases: [],
    stopwords: [],
  }
}
