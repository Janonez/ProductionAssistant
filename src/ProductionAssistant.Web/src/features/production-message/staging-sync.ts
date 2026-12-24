import { resolveProjectCandidates } from './entity-resolution'
import { extractPayloadLines, parseCuttingLine } from './parser'
import type { EditableFieldKey, MatchConfidence, ProjectOption, StagingRow } from './types'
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

export function reconcileStagingRows(
  text: string,
  prevRows: StagingRow[],
  options: {
    stripChatHeader: boolean
    now?: Date
    projectMap?: Map<string, ProjectOption>
    projects?: ProjectOption[]
  },
): StagingRow[] {
  const now = options.now ?? new Date()
  const projectList = options.projects ?? (options.projectMap ? [...options.projectMap.values()] : [])
  const extracted = extractPayloadLines(text, { stripChatHeader: options.stripChatHeader })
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
    const parsed = parseCuttingLine(item.text, now)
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

    let proj = rawProj
    let projId: string | undefined
    let matchConfidence: MatchConfidence | undefined
    let candidateProjectIds: string[] | undefined

    if (prev && dirtyFields.proj) {
      projId = resolveProjectId(rawProj, projectList, prev.projId)
      matchConfidence = projId ? 'manual' : 'unmatched'
    } else {
      const resolution = resolveProjectCandidates(rawProj, projectList)
      if (resolution.status === 'auto' && resolution.matched) {
        proj = resolution.matched.name
        projId = resolution.matched.id
        matchConfidence = 'auto'
      } else if (resolution.status === 'ambiguous') {
        proj = parsed.proj
        matchConfidence = 'ambiguous'
        candidateProjectIds = resolution.candidates.map((c) => c.id)
      } else {
        proj = parsed.proj
        matchConfidence = 'unmatched'
      }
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
    const resolution = resolveProjectCandidates(row.proj, projects)
    if (resolution.status === 'auto' && resolution.matched) {
      return {
        ...row,
        proj: resolution.matched.name,
        projId: resolution.matched.id,
        matchConfidence: 'auto',
        candidateProjectIds: undefined,
      }
    }
    if (resolution.status === 'ambiguous') {
      return {
        ...row,
        projId: undefined,
        matchConfidence: 'ambiguous',
        candidateProjectIds: resolution.candidates.map((c) => c.id),
      }
    }
    return {
      ...row,
      projId: undefined,
      matchConfidence: 'unmatched',
      candidateProjectIds: undefined,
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
