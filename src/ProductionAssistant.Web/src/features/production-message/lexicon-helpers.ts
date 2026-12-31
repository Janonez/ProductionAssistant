import type { AliasEntry, ProductionMessageLexicon, StopwordEntry } from './lexicon-types'
import { normalizeAliasKey } from './normalization'
import { SHIFT_OPTIONS, type ProjectOption, type ShiftValue, type StagingRow } from './types'

function createId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

export function resolveAliasRawCandidate(row: StagingRow): string | null {
  const fromQuery = row.rawQueries?.proj?.trim()
  if (fromQuery) return fromQuery
  if (row.residualSpans && row.residualSpans.length === 1) {
    const sole = row.residualSpans[0].raw.trim()
    if (sole) return sole
  }
  return null
}

export function shouldOfferAliasMemory(
  rawCandidate: string | null | undefined,
  targetProject: ProjectOption,
): boolean {
  if (!rawCandidate) return false
  const candidateKey = normalizeAliasKey(rawCandidate, { stripProjectSuffix: true })
  if (!candidateKey) return false

  const nameStripped = normalizeAliasKey(targetProject.name, { stripProjectSuffix: true })
  const nameRaw = normalizeAliasKey(targetProject.name, { stripProjectSuffix: false })
  if (candidateKey === nameStripped || candidateKey === nameRaw) {
    return false
  }

  if (targetProject.workOrder) {
    const woKey = normalizeAliasKey(targetProject.workOrder, { stripProjectSuffix: false })
    if (woKey && candidateKey === woKey) {
      return false
    }
  }

  return true
}

export function upsertProjectAlias(
  lexicon: ProductionMessageLexicon,
  rawSample: string,
  targetProject: ProjectOption,
  nowIso: string = new Date().toISOString(),
): { lexicon: ProductionMessageLexicon; entry: AliasEntry } {
  const normalizedKey = normalizeAliasKey(rawSample, { stripProjectSuffix: true })
  const existingIdx = lexicon.aliases.findIndex(
    (a) => a.scope === 'project' && !(a.contextId ?? '').trim() && a.normalizedKey === normalizedKey,
  )

  let entry: AliasEntry
  const nextAliases = [...lexicon.aliases]

  if (existingIdx >= 0) {
    const prev = nextAliases[existingIdx]
    const sameTarget = prev.targetId === targetProject.id
    entry = {
      ...prev,
      rawSample: rawSample.trim(),
      targetId: targetProject.id,
      targetLabelSnapshot: targetProject.name,
      hitCount: sameTarget ? prev.hitCount : 0,
      updatedAt: nowIso,
      lastHitAt: sameTarget ? prev.lastHitAt : undefined,
    }
    nextAliases[existingIdx] = entry
  } else {
    entry = {
      id: createId('alias'),
      scope: 'project',
      normalizedKey,
      rawSample: rawSample.trim(),
      targetId: targetProject.id,
      targetLabelSnapshot: targetProject.name,
      hitCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    }
    nextAliases.push(entry)
  }

  return {
    lexicon: {
      ...lexicon,
      updatedAt: nowIso,
      aliases: nextAliases,
    },
    entry,
  }
}

export function upsertStopword(
  lexicon: ProductionMessageLexicon,
  rawSample: string,
  nowIso: string = new Date().toISOString(),
): { lexicon: ProductionMessageLexicon; entry: StopwordEntry } {
  const normalizedKey = normalizeAliasKey(rawSample, { stripProjectSuffix: false })
  const existingIdx = lexicon.stopwords.findIndex((s) => s.normalizedKey === normalizedKey)
  const nextStopwords = [...lexicon.stopwords]

  let entry: StopwordEntry
  if (existingIdx >= 0) {
    entry = {
      ...nextStopwords[existingIdx],
      rawSample: rawSample.trim(),
    }
    nextStopwords[existingIdx] = entry
  } else {
    entry = {
      id: createId('sw'),
      normalizedKey,
      rawSample: rawSample.trim(),
      createdAt: nowIso,
    }
    nextStopwords.push(entry)
  }

  return {
    lexicon: {
      ...lexicon,
      updatedAt: nowIso,
      stopwords: nextStopwords,
    },
    entry,
  }
}

export function recordAliasHits(
  lexicon: ProductionMessageLexicon,
  hitAliasIds: string[],
  nowIso: string = new Date().toISOString(),
): { lexicon: ProductionMessageLexicon; changed: boolean } {
  if (hitAliasIds.length === 0 || lexicon.aliases.length === 0) {
    return { lexicon, changed: false }
  }

  const counts = new Map<string, number>()
  for (const id of hitAliasIds) {
    if (!id) continue
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  if (counts.size === 0) {
    return { lexicon, changed: false }
  }

  let changed = false
  const nextAliases = lexicon.aliases.map((alias) => {
    const delta = counts.get(alias.id)
    if (!delta) return alias
    changed = true
    return {
      ...alias,
      hitCount: (alias.hitCount ?? 0) + delta,
      lastHitAt: nowIso,
      updatedAt: nowIso,
    }
  })

  if (!changed) {
    return { lexicon, changed: false }
  }

  return {
    lexicon: {
      ...lexicon,
      updatedAt: nowIso,
      aliases: nextAliases,
    },
    changed: true,
  }
}

const SHIFT_OPTION_SET = new Set<string>(SHIFT_OPTIONS)

export function upsertShiftAlias(
  lexicon: ProductionMessageLexicon,
  rawSample: string,
  targetShift: ShiftValue,
  nowIso: string = new Date().toISOString(),
): { lexicon: ProductionMessageLexicon; entry: AliasEntry } {
  if (!SHIFT_OPTION_SET.has(targetShift)) {
    throw new Error(`非法排班目标「${targetShift}」，仅支持双班、单班或无。`)
  }
  const normalizedKey = normalizeAliasKey(rawSample, { stripProjectSuffix: false })
  if (!normalizedKey) {
    throw new Error('排班简称不能为空。')
  }

  const existingIdx = lexicon.aliases.findIndex(
    (a) => a.scope === 'shift' && !(a.contextId ?? '').trim() && a.normalizedKey === normalizedKey,
  )
  const nextAliases = [...lexicon.aliases]
  let entry: AliasEntry

  if (existingIdx >= 0) {
    const prev = nextAliases[existingIdx]
    const sameTarget = prev.targetId === targetShift
    entry = {
      ...prev,
      rawSample: rawSample.trim(),
      targetId: targetShift,
      targetLabelSnapshot: targetShift,
      hitCount: sameTarget ? prev.hitCount : 0,
      updatedAt: nowIso,
      lastHitAt: sameTarget ? prev.lastHitAt : undefined,
    }
    nextAliases[existingIdx] = entry
  } else {
    entry = {
      id: createId('alias'),
      scope: 'shift',
      normalizedKey,
      rawSample: rawSample.trim(),
      targetId: targetShift,
      targetLabelSnapshot: targetShift,
      hitCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    }
    nextAliases.push(entry)
  }

  return {
    lexicon: {
      ...lexicon,
      updatedAt: nowIso,
      aliases: nextAliases,
    },
    entry,
  }
}

export function updateAliasTarget(
  lexicon: ProductionMessageLexicon,
  aliasId: string,
  nextTargetId: string,
  nextTargetLabel: string,
  nowIso: string = new Date().toISOString(),
): ProductionMessageLexicon {
  const nextAliases = lexicon.aliases.map((alias) => {
    if (alias.id !== aliasId) return alias
    const targetChanged = alias.targetId !== nextTargetId
    return {
      ...alias,
      targetId: nextTargetId,
      targetLabelSnapshot: nextTargetLabel,
      hitCount: targetChanged ? 0 : alias.hitCount,
      lastHitAt: targetChanged ? undefined : alias.lastHitAt,
      updatedAt: nowIso,
    }
  })

  return {
    ...lexicon,
    updatedAt: nowIso,
    aliases: nextAliases,
  }
}

export function removeAliasEntry(
  lexicon: ProductionMessageLexicon,
  aliasId: string,
  nowIso: string = new Date().toISOString(),
): ProductionMessageLexicon {
  return {
    ...lexicon,
    updatedAt: nowIso,
    aliases: lexicon.aliases.filter((alias) => alias.id !== aliasId),
  }
}

export function removeStopwordEntry(
  lexicon: ProductionMessageLexicon,
  stopwordId: string,
  nowIso: string = new Date().toISOString(),
): ProductionMessageLexicon {
  return {
    ...lexicon,
    updatedAt: nowIso,
    stopwords: lexicon.stopwords.filter((sw) => sw.id !== stopwordId),
  }
}
