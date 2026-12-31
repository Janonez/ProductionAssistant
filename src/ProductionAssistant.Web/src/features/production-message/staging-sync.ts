import { resolveProjectCandidates } from './entity-resolution'
import type { ProductionMessageLexicon } from './lexicon-types'
import { extractPayloadLines, parseCuttingLine } from './parser'
import type {
  EditableFieldKey,
  FieldMatchSource,
  MatchConfidence,
  ProjectOption,
  StagingRow,
} from './types'
import { EDITABLE_FIELD_KEYS, resolveProjectId } from './validation'

let rowSequence = 0

function nextRowId(): string {
  rowSequence += 1
  return `pm-row-${Date.now()}-${rowSequence}`
}

function lcsLength(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (m === 0 || n === 0) return 0
  const dp = new Uint16Array(n + 1)
  for (let i = 1; i <= m; i++) {
    let prevDiag = 0
    for (let j = 1; j <= n; j++) {
      const temp = dp[j]
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prevDiag + 1
      } else if (dp[j - 1] > dp[j]) {
        dp[j] = dp[j - 1]
      }
      prevDiag = temp
    }
  }
  return dp[n]
}

function computeLineSimilarity(a: string, b: string): number {
  const normA = a.trim()
  const normB = b.trim()
  if (!normA && !normB) return 1
  if (!normA || !normB) return 0
  if (normA === normB) return 1
  const maxLen = Math.max(normA.length, normB.length)
  return lcsLength(normA, normB) / maxLen
}

const SIMILARITY_THRESHOLD = 0.55

function resolveRowProjectWithMemoryGuard(
  rawProj: string,
  projects: ProjectOption[],
  lexicon: ProductionMessageLexicon | undefined,
  skipAliasMemory: boolean | undefined,
  fallbackProjText: string,
): {
  proj: string
  projId?: string
  matchConfidence: MatchConfidence
  candidateProjectIds?: string[]
  matchedBy?: FieldMatchSource
  matchedAliasId?: string
} {
  const resolution = resolveProjectCandidates(rawProj, projects, lexicon)
  if (skipAliasMemory && resolution.status === 'auto' && resolution.matchedBy === 'alias') {
    return {
      proj: fallbackProjText,
      projId: undefined,
      matchConfidence: 'unmatched',
      candidateProjectIds: undefined,
      matchedBy: undefined,
      matchedAliasId: undefined,
    }
  }
  if (resolution.status === 'auto' && resolution.matched) {
    return {
      proj: resolution.matched.name,
      projId: resolution.matched.id,
      matchConfidence: 'auto',
      candidateProjectIds: undefined,
      matchedBy: resolution.matchedBy,
      matchedAliasId: resolution.matchedAliasId,
    }
  }
  if (resolution.status === 'ambiguous') {
    return {
      proj: fallbackProjText,
      projId: undefined,
      matchConfidence: 'ambiguous',
      candidateProjectIds: resolution.candidates.map((c) => c.id),
      matchedBy: undefined,
      matchedAliasId: undefined,
    }
  }
  return {
    proj: fallbackProjText,
    projId: undefined,
    matchConfidence: 'unmatched',
    candidateProjectIds: undefined,
    matchedBy: undefined,
    matchedAliasId: undefined,
  }
}

export function reconcileStagingRows(
  text: string,
  prevRows: StagingRow[],
  options: {
    stripChatHeader: boolean
    now?: Date
    projectMap?: Map<string, ProjectOption>
    projects?: ProjectOption[]
    lexicon?: ProductionMessageLexicon
  },
): StagingRow[] {
  const now = options.now ?? new Date()
  const projectList = options.projects ?? (options.projectMap ? [...options.projectMap.values()] : [])
  const extracted = extractPayloadLines(text, { stripChatHeader: options.stripChatHeader, now })
  const prevManual = prevRows.filter(r => r.manual)
  const prevParsed = prevRows.filter(r => !r.manual)

  const matchedPrevForExtracted = new Array<StagingRow | undefined>(extracted.length)
  const usedPrevIndices = new Set<number>()

  // Phase 1: exact src match (FIFO order)
  const buckets = new Map<string, number[]>()
  for (let i = 0; i < prevParsed.length; i++) {
    const key = prevParsed[i].src.trim()
    const list = buckets.get(key)
    if (list) list.push(i)
    else buckets.set(key, [i])
  }

  for (let i = 0; i < extracted.length; i++) {
    const key = extracted[i].text.trim()
    const list = buckets.get(key)
    if (list && list.length > 0) {
      const prevIdx = list.shift()!
      usedPrevIndices.add(prevIdx)
      matchedPrevForExtracted[i] = prevParsed[prevIdx]
    }
  }

  // Phase 2: LCS-similarity best match among remaining unmatched rows
  const candidates: Array<{ extIdx: number; prevIdx: number; score: number }> = []
  for (let extIdx = 0; extIdx < extracted.length; extIdx++) {
    if (matchedPrevForExtracted[extIdx]) continue
    for (let prevIdx = 0; prevIdx < prevParsed.length; prevIdx++) {
      if (usedPrevIndices.has(prevIdx)) continue
      const score = computeLineSimilarity(extracted[extIdx].text, prevParsed[prevIdx].src)
      if (score >= SIMILARITY_THRESHOLD) {
        candidates.push({ extIdx, prevIdx, score })
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score)
  const usedExtIndices = new Set<number>()
  for (const cand of candidates) {
    if (usedExtIndices.has(cand.extIdx) || usedPrevIndices.has(cand.prevIdx)) continue
    usedExtIndices.add(cand.extIdx)
    usedPrevIndices.add(cand.prevIdx)
    matchedPrevForExtracted[cand.extIdx] = prevParsed[cand.prevIdx]
  }

  const nextParsed: StagingRow[] = extracted.map((item, idx) => {
    const parsed = parseCuttingLine(item.text, now, {
      lexicon: options.lexicon,
      projects: projectList,
      inheritedDate: item.inheritedDate,
    })
    const prev = matchedPrevForExtracted[idx]
    const dirtyFields: Partial<Record<EditableFieldKey, boolean>> = prev ? { ...prev.dirtyFields } : {}

    const pickValue = (key: EditableFieldKey, parsedVal: string): string => {
      if (prev && dirtyFields[key]) {
        return prev[key]
      }
      return parsedVal
    }

    const date = pickValue('date', parsed.date)
    const biz = pickValue('biz', parsed.biz)
    const shift = pickValue('shift', parsed.shift)
    const rawProj = pickValue('proj', parsed.proj)
    const n = pickValue('n', parsed.n)
    const w = pickValue('w', parsed.w)

    const matchedBy: Partial<Record<EditableFieldKey, FieldMatchSource>> = { ...parsed.matchedBy }
    const matchedAliasId: Partial<Record<EditableFieldKey, string>> = { ...parsed.matchedAliasId }

    for (const key of ['date', 'biz', 'shift', 'n', 'w'] as const) {
      if (prev && dirtyFields[key]) {
        if (prev.matchedBy?.[key]) matchedBy[key] = prev.matchedBy[key]
        else delete matchedBy[key]
        if (prev.matchedAliasId?.[key]) matchedAliasId[key] = prev.matchedAliasId[key]
        else delete matchedAliasId[key]
      }
    }

    let proj = rawProj
    let projId: string | undefined
    let matchConfidence: MatchConfidence | undefined
    let candidateProjectIds: string[] | undefined

    if (prev && dirtyFields.proj) {
      projId = resolveProjectId(rawProj, projectList, prev.projId)
      matchConfidence = projId ? 'manual' : 'unmatched'
      matchedBy.proj = 'manual'
      delete matchedAliasId.proj
    } else {
      const resolved = resolveRowProjectWithMemoryGuard(
        rawProj,
        projectList,
        options.lexicon,
        prev?.skipAliasMemory,
        parsed.proj,
      )
      proj = resolved.proj
      projId = resolved.projId
      matchConfidence = resolved.matchConfidence
      candidateProjectIds = resolved.candidateProjectIds
      if (resolved.matchedBy) matchedBy.proj = resolved.matchedBy
      else delete matchedBy.proj
      if (resolved.matchedAliasId) matchedAliasId.proj = resolved.matchedAliasId
      else delete matchedAliasId.proj
    }

    return {
      id: prev ? prev.id : nextRowId(),
      src: item.text.trim(),
      lineIdx: item.lineIdx,
      hdrIdx: item.hdrIdx >= 0 ? item.hdrIdx : undefined,
      manual: false,
      selected: prev ? prev.selected : false,
      date,
      biz,
      shift,
      proj,
      projId,
      matchConfidence,
      candidateProjectIds,
      n,
      w,
      dirtyFields,
      spans: parsed.spans,
      rawQueries: parsed.rawQueries,
      matchedBy,
      matchedAliasId,
      residualSpans: parsed.residualSpans,
      skipAliasMemory: prev?.skipAliasMemory,
    }
  })

  const updatedManual: StagingRow[] = prevManual.map((row) => {
    const resolvedId = resolveProjectId(row.proj, projectList, row.projId)
    return {
      ...row,
      projId: resolvedId,
      matchConfidence: resolvedId ? 'manual' : row.matchConfidence,
    }
  })

  return [...nextParsed, ...updatedManual]
}

export function applyProjectResolutionToRows(
  rows: StagingRow[],
  projects: ProjectOption[],
  lexicon?: ProductionMessageLexicon,
): StagingRow[] {
  return rows.map((row) => {
    if (row.manual || row.dirtyFields.proj) {
      const resolvedId = resolveProjectId(row.proj, projects, row.projId)
      return {
        ...row,
        projId: resolvedId,
        matchConfidence: resolvedId ? 'manual' : row.matchConfidence,
      }
    }
    const query = row.rawQueries?.proj || row.proj
    const resolved = resolveRowProjectWithMemoryGuard(
      query,
      projects,
      lexicon,
      row.skipAliasMemory,
      query,
    )
    const nextMatchedBy = { ...row.matchedBy }
    const nextMatchedAliasId = { ...row.matchedAliasId }
    if (resolved.matchedBy) nextMatchedBy.proj = resolved.matchedBy
    else delete nextMatchedBy.proj
    if (resolved.matchedAliasId) nextMatchedAliasId.proj = resolved.matchedAliasId
    else delete nextMatchedAliasId.proj

    return {
      ...row,
      proj: resolved.proj,
      projId: resolved.projId,
      matchConfidence: resolved.matchConfidence,
      candidateProjectIds: resolved.candidateProjectIds,
      matchedBy: nextMatchedBy,
      matchedAliasId: nextMatchedAliasId,
    }
  })
}

export function applyLexiconChangeToRows(
  rows: StagingRow[],
  projects: ProjectOption[],
  lexicon: ProductionMessageLexicon,
  now: Date = new Date(),
): StagingRow[] {
  return rows.map((row) => {
    if (row.manual) {
      const resolvedId = resolveProjectId(row.proj, projects, row.projId)
      return {
        ...row,
        projId: resolvedId,
        matchConfidence: resolvedId ? 'manual' : row.matchConfidence,
      }
    }

    if (!row.src) {
      return row
    }

    const inheritedDate = row.matchedBy?.date === 'inherited' ? row.date : undefined
    const parsed = parseCuttingLine(row.src, now, {
      lexicon,
      projects,
      inheritedDate,
    })

    const matchedBy: Partial<Record<EditableFieldKey, FieldMatchSource>> = { ...parsed.matchedBy }
    const matchedAliasId: Partial<Record<EditableFieldKey, string>> = { ...parsed.matchedAliasId }

    const pick = (key: 'date' | 'biz' | 'shift' | 'n' | 'w'): string => {
      if (row.dirtyFields[key]) {
        if (row.matchedBy?.[key]) matchedBy[key] = row.matchedBy[key]
        else delete matchedBy[key]
        if (row.matchedAliasId?.[key]) matchedAliasId[key] = row.matchedAliasId[key]
        else delete matchedAliasId[key]
        return row[key]
      }
      return parsed[key]
    }

    const date = pick('date')
    const biz = pick('biz')
    const shift = pick('shift')
    const n = pick('n')
    const w = pick('w')

    let proj = row.proj
    let projId = row.projId
    let matchConfidence = row.matchConfidence
    let candidateProjectIds = row.candidateProjectIds

    if (row.dirtyFields.proj) {
      projId = resolveProjectId(row.proj, projects, row.projId)
      matchConfidence = projId ? 'manual' : 'unmatched'
      matchedBy.proj = 'manual'
      delete matchedAliasId.proj
    } else {
      const resolved = resolveRowProjectWithMemoryGuard(
        parsed.proj,
        projects,
        lexicon,
        row.skipAliasMemory,
        parsed.proj,
      )
      proj = resolved.proj
      projId = resolved.projId
      matchConfidence = resolved.matchConfidence
      candidateProjectIds = resolved.candidateProjectIds
      if (resolved.matchedBy) matchedBy.proj = resolved.matchedBy
      else delete matchedBy.proj
      if (resolved.matchedAliasId) matchedAliasId.proj = resolved.matchedAliasId
      else delete matchedAliasId.proj
    }

    return {
      ...row,
      date,
      biz,
      shift,
      proj,
      projId,
      matchConfidence,
      candidateProjectIds,
      n,
      w,
      spans: parsed.spans,
      rawQueries: parsed.rawQueries,
      matchedBy,
      matchedAliasId,
      residualSpans: parsed.residualSpans,
    }
  })
}

export function resetDirtyField(row: StagingRow, key: EditableFieldKey, parsedValue: string): StagingRow {
  const nextDirty = { ...row.dirtyFields }
  delete nextDirty[key]
  return {
    ...row,
    [key]: parsedValue,
    dirtyFields: nextDirty,
  }
}

export function markDirtyField(row: StagingRow, key: EditableFieldKey, value: string): StagingRow {
  const nextDirty = { ...row.dirtyFields, [key]: true }
  return {
    ...row,
    [key]: value,
    dirtyFields: nextDirty,
  }
}

export function removeRowsFromText(text: string, rowsToRemove: StagingRow[]): string {
  if (!text || rowsToRemove.length === 0) return text
  const lines = text.split(/\r?\n/)
  const toDelete = new Set<number>()

  const lineRows = rowsToRemove
    .filter((r): r is StagingRow & { lineIdx: number } => typeof r.lineIdx === 'number' && r.lineIdx >= 0)
    .sort((a, b) => b.lineIdx - a.lineIdx)

  for (const row of lineRows) {
    if (row.lineIdx < lines.length) {
      toDelete.add(row.lineIdx)
    }
    if (typeof row.hdrIdx === 'number' && row.hdrIdx >= 0 && row.hdrIdx < lines.length) {
      toDelete.add(row.hdrIdx)
    }
    const nextIdx = row.lineIdx + 1
    if (nextIdx < lines.length && lines[nextIdx].trim() === '') {
      toDelete.add(nextIdx)
    }
  }

  const remaining = lines.filter((_, idx) => !toDelete.has(idx))
  while (remaining.length > 0 && remaining[0].trim() === '') remaining.shift()
  while (remaining.length > 0 && remaining[remaining.length - 1].trim() === '') remaining.pop()
  return remaining.join('\n')
}

export { EDITABLE_FIELD_KEYS }
