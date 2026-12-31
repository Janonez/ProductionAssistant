import type { ProductionMessageLexicon } from './lexicon-types'
import {
  mapNormSpanToRaw,
  normalizeAliasKey,
  normalizeWithOffsetMap,
  type OffsetMapping,
} from './normalization'
import {
  SHIFT_OPTIONS,
  type EditableFieldKey,
  type FieldMatchSource,
  type FieldSpan,
  type ProjectOption,
  type ResidualSpan,
  type ShiftValue,
} from './types'

export const CHAT_HEADER_REGEX = /^\s*.+?\s+\d{1,2}[\/-]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?\s*$/

export function isChatHeaderLine(line: string): boolean {
  return CHAT_HEADER_REGEX.test(line)
}

export interface ExtractedPayloadLine {
  lineIdx: number
  hdrIdx: number
  text: string
  inheritedDate?: string
}

function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function isValidGregorianDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const candidate = new Date(Date.UTC(year, month - 1, day))
  return (
    candidate.getUTCFullYear() === year &&
    candidate.getUTCMonth() === month - 1 &&
    candidate.getUTCDate() === day
  )
}

export function inferYearForMonthDay(month: number, day: number, now: Date = new Date()): string {
  if (!Number.isInteger(month) || !Number.isInteger(day)) return ''
  const baseYear = now.getFullYear()
  const nowUtcMs = Date.UTC(baseYear, now.getMonth(), now.getDate())

  let bestYear: number | null = null
  let bestDiff = Number.POSITIVE_INFINITY

  for (const year of [baseYear - 1, baseYear, baseYear + 1]) {
    if (!isValidGregorianDate(year, month, day)) continue
    const candidateMs = Date.UTC(year, month - 1, day)
    const diffDays = Math.abs(candidateMs - nowUtcMs) / 86_400_000
    if (diffDays < bestDiff) {
      bestDiff = diffDays
      bestYear = year
    }
  }

  return bestYear === null ? '' : formatIsoDate(bestYear, month, day)
}

const DATE_UNIT_GUARD_RE = /^\s*(?:吨|t(?![a-z0-9])|kg(?![a-z0-9])|公斤|张|件|套|块)/
const EXPLICIT_YEAR_DATE_RE = /(?:^|[^\d])(\d{4})[.\-\/年](\d{1,2})[.\-\/月](\d{1,2})日?(?!\d)/g
const MONTH_DAY_DATE_RE = /(?:^|[^\d])(\d{1,2})(?:\.(\d{1,2})|月(\d{1,2})日?)(?!\d)/g

interface DateAnchorMatch {
  date: string
  normStart: number
  normEnd: number
}

function findDateAnchor(normText: string, now: Date): DateAnchorMatch | null {
  EXPLICIT_YEAR_DATE_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = EXPLICIT_YEAR_DATE_RE.exec(normText)) !== null) {
    const y = Number(match[1])
    const m = Number(match[2])
    const d = Number(match[3])
    if (isValidGregorianDate(y, m, d)) {
      const normStart = match.index + match[0].indexOf(match[1])
      const normEnd = match.index + match[0].length
      return { date: formatIsoDate(y, m, d), normStart, normEnd }
    }
  }

  MONTH_DAY_DATE_RE.lastIndex = 0
  while ((match = MONTH_DAY_DATE_RE.exec(normText)) !== null) {
    const isDotFormat = match[2] !== undefined
    const normStart = match.index + match[0].indexOf(match[1])
    const normEnd = match.index + match[0].length
    const trailing = normText.slice(normEnd)

    if (isDotFormat) {
      if (trailing.startsWith('.')) continue
      if (DATE_UNIT_GUARD_RE.test(trailing)) continue
    }

    const m = Number(match[1])
    const d = Number(match[2] ?? match[3])
    const inferred = inferYearForMonthDay(m, d, now)
    if (inferred) {
      return { date: inferred, normStart, normEnd }
    }
  }

  return null
}

const PURE_DATE_HEADER_NOISE_RE = /(?:下料日报|生产日报|下料情况|下料|日报|情况|记录|生产|计划|今日|今天|[\p{P}\p{S}\s])+/gu

function tryExtractPureDateHeader(line: string, now: Date): string | null {
  const trimmedStart = line.trimStart()
  if (!trimmedStart) return null
  const { normText } = normalizeWithOffsetMap(trimmedStart)
  const anchor = findDateAnchor(normText, now)
  if (!anchor) return null

  const remainder = (normText.slice(0, anchor.normStart) + normText.slice(anchor.normEnd))
    .replace(PURE_DATE_HEADER_NOISE_RE, '')
    .trim()
  return remainder.length === 0 ? anchor.date : null
}

export function extractPayloadLines(
  text: string,
  options: { stripChatHeader: boolean; now?: Date },
): ExtractedPayloadLine[] {
  const now = options.now ?? new Date()
  const lines = text.split(/\r?\n/)
  const result: ExtractedPayloadLine[] = []
  let pendingHdrIdx = -1
  let currentInheritedDate: string | undefined

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue

    if (options.stripChatHeader && isChatHeaderLine(line)) {
      pendingHdrIdx = i
      continue
    }

    const pureDate = tryExtractPureDateHeader(line, now)
    if (pureDate) {
      currentInheritedDate = pureDate
      pendingHdrIdx = -1
      continue
    }

    const item: ExtractedPayloadLine = {
      lineIdx: i,
      hdrIdx: options.stripChatHeader ? pendingHdrIdx : -1,
      text: line,
    }
    if (currentInheritedDate) {
      item.inheritedDate = currentInheritedDate
    }
    result.push(item)
    pendingHdrIdx = -1
  }

  return result
}

export interface ParseCuttingLineOptions {
  lexicon?: ProductionMessageLexicon
  projects?: ProjectOption[]
  inheritedDate?: string
}

export interface ParsedCuttingLine {
  date: string
  biz: string
  shift: ShiftValue | ''
  proj: string
  n: string
  w: string
  spans: Partial<Record<EditableFieldKey, FieldSpan>>
  rawQueries?: Partial<Record<EditableFieldKey, string>>
  matchedBy?: Partial<Record<EditableFieldKey, FieldMatchSource>>
  matchedAliasId?: Partial<Record<EditableFieldKey, string>>
  residualSpans?: ResidualSpan[]
}

export interface CuttingParseRule {
  name: string
  apply: (trimmedStart: string, now: Date, options?: ParseCuttingLineOptions) => ParsedCuttingLine | null
}

const ASCII_ALNUM_RE = /^[a-z0-9]$/
const HANZI_CHAR_RE = /^[\u4e00-\u9fff]$/
const SINGLE_HANZI_TERM_RE = /^[\u4e00-\u9fff]$/
const PUNCT_OR_SPACE_RE = /^[\s\p{P}\p{S}]$/u
const PURE_NUMBER_RE = /^\d+(?:\.\d+)?$/
const TRIM_PUNCT_EDGE_RE = /^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu

const BUILTIN_STOPWORDS: readonly string[] = [
  '计划切割',
  '计划',
  '切割',
  '排班',
  '完成',
  '共计',
  '合计',
  '累计',
  '钢板',
  '板材',
  '型材',
  '情况',
  '日报',
  '今日',
  '今天',
  '项目部',
  '项目',
  '工程',
  '产线',
  '车间',
  '共',
  '约',
  '重',
  '计',
  '的',
  '了',
  '于',
  '在',
  '为',
  '是',
]

interface LexiconScanItem {
  term: string
  field: 'biz' | 'shift' | 'proj'
  targetValue: string
  source: 'exact' | 'alias'
  aliasId?: string
  allowShiftWuBeforePaiban?: boolean
}

const SUFFIX_BOUNDARY_STOPWORDS = new Set<string>(['项目部', '项目', '工程'])

function isBoundaryChar(ch: string | undefined, isClaimed: boolean): boolean {
  if (ch === undefined || isClaimed) return true
  return PUNCT_OR_SPACE_RE.test(ch)
}

function hasValidTermBoundaries(
  normText: string,
  claimed: readonly boolean[],
  start: number,
  end: number,
  term: string,
  allowShiftWuBeforePaiban: boolean,
): boolean {
  const left = start > 0 ? normText[start - 1] : undefined
  const right = end < normText.length ? normText[end] : undefined
  const first = term[0]
  const last = term[term.length - 1]

  if (ASCII_ALNUM_RE.test(first) && left !== undefined && ASCII_ALNUM_RE.test(left)) {
    return false
  }
  if (ASCII_ALNUM_RE.test(last) && right !== undefined && ASCII_ALNUM_RE.test(right)) {
    return false
  }

  if (SINGLE_HANZI_TERM_RE.test(term)) {
    if (allowShiftWuBeforePaiban) {
      const leftOk = left === undefined || claimed[start - 1] || !HANZI_CHAR_RE.test(left)
      const rightIsPaiban = normText.startsWith('排班', end)
      const rightOk =
        right === undefined || claimed[end] || !HANZI_CHAR_RE.test(right) || rightIsPaiban
      return leftOk && rightOk
    }

    const leftOk = isBoundaryChar(left, start > 0 ? claimed[start - 1] : false)
    const rightOk = isBoundaryChar(right, end < normText.length ? claimed[end] : false)
    return leftOk && rightOk
  }

  return true
}

function buildScanItems(options?: ParseCuttingLineOptions): LexiconScanItem[] {
  const items: LexiconScanItem[] = []
  const shiftSet = new Set<string>(SHIFT_OPTIONS)
  const validProjectIds = options?.projects ? new Set(options.projects.map((p) => p.id)) : null

  if (options?.projects) {
    for (const proj of options.projects) {
      const normName = normalizeWithOffsetMap(proj.name.trim()).normText
      if (normName) {
        items.push({
          term: normName,
          field: 'proj',
          targetValue: proj.name,
          source: 'exact',
        })
      }
      if (proj.workOrder?.trim()) {
        const normWo = normalizeWithOffsetMap(proj.workOrder.trim()).normText
        if (normWo) {
          items.push({
            term: normWo,
            field: 'proj',
            targetValue: proj.workOrder,
            source: 'exact',
          })
        }
      }
    }
  }

  if (options?.lexicon?.aliases) {
    for (const alias of options.lexicon.aliases) {
      if (alias.scope === 'project') {
        if (validProjectIds && !validProjectIds.has(alias.targetId)) continue
      } else if (alias.scope === 'shift') {
        if (!shiftSet.has(alias.targetId)) continue
      } else if (alias.scope === 'biz') {
        if (!alias.targetId.trim()) continue
      } else {
        continue
      }

      const candidateTerms = new Set<string>()
      const normSample = normalizeWithOffsetMap(alias.rawSample.trim()).normText
      if (normSample) candidateTerms.add(normSample)
      const normKey = normalizeWithOffsetMap(alias.normalizedKey.trim()).normText
      if (normKey) candidateTerms.add(normKey)

      for (const term of candidateTerms) {
        items.push({
          term,
          field: alias.scope === 'project' ? 'proj' : alias.scope,
          targetValue: alias.targetId,
          source: 'alias',
          aliasId: alias.id,
        })
      }
    }
  }

  items.push({ term: '下料', field: 'biz', targetValue: '下料', source: 'exact' })
  items.push({ term: '双班', field: 'shift', targetValue: '双班', source: 'exact' })
  items.push({ term: '单班', field: 'shift', targetValue: '单班', source: 'exact' })
  items.push({
    term: '无',
    field: 'shift',
    targetValue: '无',
    source: 'exact',
    allowShiftWuBeforePaiban: true,
  })

  items.sort((a, b) => {
    if (b.term.length !== a.term.length) return b.term.length - a.term.length
    if (a.source !== b.source) return a.source === 'exact' ? -1 : 1
    if (a.field !== b.field) return a.field === 'proj' ? -1 : 1
    return 0
  })

  return items
}

function isRangeUnclaimed(claimed: readonly boolean[], start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    if (claimed[i]) return false
  }
  return true
}

function claimRange(claimed: boolean[], start: number, end: number): void {
  for (let i = start; i < end; i += 1) {
    claimed[i] = true
  }
}

function formatWeightFromKg(kgValue: number): string {
  const tons = kgValue / 1000
  return Number(tons.toFixed(3)).toString()
}

function trimNormSubrange(
  normText: string,
  normToRaw: readonly OffsetMapping[],
  rawTrimmed: string,
  start: number,
  end: number,
): ResidualSpan | null {
  let s = start
  let e = end
  while (s < e && PUNCT_OR_SPACE_RE.test(normText[s])) s += 1
  while (e > s && PUNCT_OR_SPACE_RE.test(normText[e - 1])) e -= 1
  if (s >= e) return null

  const normSlice = normText.slice(s, e)
  if (PURE_NUMBER_RE.test(normSlice)) return null

  const rawSpan = mapNormSpanToRaw(normToRaw, s, e)
  const raw = rawTrimmed.slice(rawSpan.s, rawSpan.e).replace(TRIM_PUNCT_EDGE_RE, '')
  if (!raw || PURE_NUMBER_RE.test(raw)) return null

  const normalizedKey = normalizeAliasKey(raw, { stripProjectSuffix: true })
  if (!normalizedKey) return null

  return {
    s: rawSpan.s,
    e: rawSpan.e,
    raw,
    normalizedKey,
  }
}

const DEFAULT_CUTTING_RULE: CuttingParseRule = {
  name: 'span-progressive-cutting',
  apply(
    trimmedStart: string,
    now: Date,
    options?: ParseCuttingLineOptions,
  ): ParsedCuttingLine {
    const { normText, normToRaw } = normalizeWithOffsetMap(trimmedStart)
    const claimed = new Array<boolean>(normText.length).fill(false)

    const spans: Partial<Record<EditableFieldKey, FieldSpan>> = {}
    const rawQueries: Partial<Record<EditableFieldKey, string>> = {}
    const matchedBy: Partial<Record<EditableFieldKey, FieldMatchSource>> = {}
    const matchedAliasId: Partial<Record<EditableFieldKey, string>> = {}

    let date = ''
    let biz = ''
    let shift: ShiftValue | '' = ''
    let proj = ''
    let n = ''
    let w = ''

    const rawSlice = (s: number, e: number): string => {
      const span = mapNormSpanToRaw(normToRaw, s, e)
      return trimmedStart.slice(span.s, span.e)
    }

    // Stage 1: Strong-format structural anchors (date + explicit key-value hints)
    const dateAnchor = findDateAnchor(normText, now)
    if (dateAnchor) {
      date = dateAnchor.date
      spans.date = mapNormSpanToRaw(normToRaw, dateAnchor.normStart, dateAnchor.normEnd)
      rawQueries.date = rawSlice(dateAnchor.normStart, dateAnchor.normEnd)
      matchedBy.date = 'exact'
      claimRange(claimed, dateAnchor.normStart, dateAnchor.normEnd)
    } else if (options?.inheritedDate) {
      date = options.inheritedDate
      matchedBy.date = 'inherited'
    }

    const explicitProjHints: Array<{ start: number; end: number }> = []
    const projHintRe = /(?:项目(?:名称|号)?)\s*:\s*([^\s,.;，。；]+)/g
    let hintMatch: RegExpExecArray | null
    while ((hintMatch = projHintRe.exec(normText)) !== null) {
      const val = hintMatch[1]
      const valStart = hintMatch.index + hintMatch[0].lastIndexOf(val)
      const valEnd = valStart + val.length
      if (isRangeUnclaimed(claimed, valStart, valEnd)) {
        explicitProjHints.push({ start: valStart, end: valEnd })
      }
    }

    // Stage 2: Longest-Match-First lexicon scan
    const scanItems = buildScanItems(options)
    for (const item of scanItems) {
      const len = item.term.length
      if (len === 0) continue

      let fromIndex = 0
      while (fromIndex <= normText.length - len) {
        const idx = normText.indexOf(item.term, fromIndex)
        if (idx < 0) break
        fromIndex = idx + 1

        const end = idx + len
        if (!isRangeUnclaimed(claimed, idx, end)) continue
        if (
          !hasValidTermBoundaries(
            normText,
            claimed,
            idx,
            end,
            item.term,
            Boolean(item.allowShiftWuBeforePaiban),
          )
        ) {
          continue
        }

        if (item.field === 'biz' && !biz) {
          biz = item.targetValue
          spans.biz = mapNormSpanToRaw(normToRaw, idx, end)
          rawQueries.biz = rawSlice(idx, end)
          matchedBy.biz = item.source
          if (item.aliasId) matchedAliasId.biz = item.aliasId
          claimRange(claimed, idx, end)
        } else if (item.field === 'shift' && !shift) {
          shift = item.targetValue as ShiftValue
          spans.shift = mapNormSpanToRaw(normToRaw, idx, end)
          rawQueries.shift = rawSlice(idx, end)
          matchedBy.shift = item.source
          if (item.aliasId) matchedAliasId.shift = item.aliasId
          claimRange(claimed, idx, end)
        } else if (item.field === 'proj' && !proj) {
          const slice = rawSlice(idx, end)
          proj = slice
          spans.proj = mapNormSpanToRaw(normToRaw, idx, end)
          rawQueries.proj = slice
          matchedBy.proj = item.source
          if (item.aliasId) matchedAliasId.proj = item.aliasId
          claimRange(claimed, idx, end)
        }
      }
    }

    // Stage 3: Quantity & weight anchor extraction with equipment/ASCII boundary guards
    const countRe = /(\d+)\s*张/g
    let countMatch: RegExpExecArray | null
    while ((countMatch = countRe.exec(normText)) !== null) {
      const mStart = countMatch.index
      const mEnd = mStart + countMatch[0].length
      if (!isRangeUnclaimed(claimed, mStart, mEnd)) continue
      const left = mStart > 0 ? normText[mStart - 1] : undefined
      if (left !== undefined && (left === '.' || /\d/.test(left))) continue

      const numEnd = mStart + countMatch[1].length
      n = countMatch[1]
      spans.n = mapNormSpanToRaw(normToRaw, mStart, numEnd)
      rawQueries.n = rawSlice(mStart, mEnd)
      matchedBy.n = 'exact'
      claimRange(claimed, mStart, mEnd)
      break
    }

    const weightRe = /(\d+(?:\.\d+)?)\s*(吨|kg|公斤|t)/g
    const equipmentGuardRe = /^[龙门吊起行车桥机塔船梁腿]/
    let weightMatch: RegExpExecArray | null
    while ((weightMatch = weightRe.exec(normText)) !== null) {
      const mStart = weightMatch.index
      const mEnd = mStart + weightMatch[0].length
      if (!isRangeUnclaimed(claimed, mStart, mEnd)) continue

      const left = mStart > 0 ? normText[mStart - 1] : undefined
      if (left !== undefined && (left === '.' || ASCII_ALNUM_RE.test(left))) continue

      const unit = weightMatch[2]
      const right = mEnd < normText.length ? normText[mEnd] : undefined
      if ((unit === 't' || unit === 'kg') && right !== undefined && ASCII_ALNUM_RE.test(right)) {
        continue
      }

      const trailingTrimmed = normText.slice(mEnd).trimStart()
      if (equipmentGuardRe.test(trailingTrimmed)) {
        continue
      }

      const numStr = weightMatch[1]
      const numEnd = mStart + numStr.length
      if (unit === 'kg' || unit === '公斤') {
        const numeric = Number(numStr)
        if (!Number.isFinite(numeric)) continue
        w = formatWeightFromKg(numeric)
      } else {
        w = numStr
      }

      spans.w = mapNormSpanToRaw(normToRaw, mStart, numEnd)
      rawQueries.w = rawSlice(mStart, mEnd)
      matchedBy.w = 'exact'
      claimRange(claimed, mStart, mEnd)
      break
    }

    // Stage 4: Noise & stopword stripping
    const stopwordTerms: string[] = [...BUILTIN_STOPWORDS]
    if (options?.lexicon?.stopwords) {
      for (const sw of options.lexicon.stopwords) {
        const normSw = normalizeWithOffsetMap(sw.rawSample.trim()).normText
        if (normSw) stopwordTerms.push(normSw)
        const normKey = normalizeWithOffsetMap(sw.normalizedKey.trim()).normText
        if (normKey && normKey !== normSw) stopwordTerms.push(normKey)
      }
    }
    stopwordTerms.sort((a, b) => b.length - a.length)

    for (const term of stopwordTerms) {
      const len = term.length
      if (len === 0) continue
      let fromIndex = 0
      while (fromIndex <= normText.length - len) {
        const idx = normText.indexOf(term, fromIndex)
        if (idx < 0) break
        fromIndex = idx + 1
        const end = idx + len
        if (!isRangeUnclaimed(claimed, idx, end)) continue
        if (!hasValidTermBoundaries(normText, claimed, idx, end, term, false)) continue
        if (SUFFIX_BOUNDARY_STOPWORDS.has(term)) {
          const left = idx > 0 ? normText[idx - 1] : undefined
          if (!isBoundaryChar(left, idx > 0 ? claimed[idx - 1] : false)) continue
        }
        claimRange(claimed, idx, end)
      }
    }

    for (let i = 0; i < normText.length; i += 1) {
      if (!claimed[i] && PUNCT_OR_SPACE_RE.test(normText[i])) {
        claimed[i] = true
      }
    }

    // Stage 5: Structural fallback & residual extraction
    if (!proj) {
      for (const hint of explicitProjHints) {
        if (!isRangeUnclaimed(claimed, hint.start, hint.end)) continue
        const slice = rawSlice(hint.start, hint.end).replace(TRIM_PUNCT_EDGE_RE, '')
        if (slice) {
          proj = slice
          spans.proj = mapNormSpanToRaw(normToRaw, hint.start, hint.end)
          rawQueries.proj = slice
          claimRange(claimed, hint.start, hint.end)
          break
        }
      }
    }

    if (!proj) {
      const legacyProjMatch = /切割\s*([^，,。；;\s]+?)\s*项目/.exec(normText)
      if (legacyProjMatch) {
        const val = legacyProjMatch[1]
        const valStart = legacyProjMatch.index + legacyProjMatch[0].indexOf(val)
        const valEnd = valStart + val.length
        if (isRangeUnclaimed(claimed, valStart, valEnd)) {
          const slice = rawSlice(valStart, valEnd).trim()
          if (slice) {
            proj = slice
            spans.proj = mapNormSpanToRaw(normToRaw, valStart, valEnd)
            rawQueries.proj = slice
            claimRange(claimed, valStart, valEnd)
          }
        }
      }
    }

    const residualSpans: ResidualSpan[] = []
    let cursor = 0
    while (cursor < normText.length) {
      if (claimed[cursor]) {
        cursor += 1
        continue
      }
      const start = cursor
      while (cursor < normText.length && !claimed[cursor]) {
        cursor += 1
      }
      const residual = trimNormSubrange(normText, normToRaw, trimmedStart, start, cursor)
      if (residual) {
        residualSpans.push(residual)
      }
    }

    if (!proj && residualSpans.length === 1) {
      const sole = residualSpans[0]
      proj = sole.raw
      spans.proj = { s: sole.s, e: sole.e }
      rawQueries.proj = sole.raw
    }

    return {
      date,
      biz,
      shift,
      proj,
      n,
      w,
      spans,
      rawQueries,
      matchedBy,
      matchedAliasId,
      residualSpans,
    }
  },
}

export const CUTTING_PARSE_RULES: CuttingParseRule[] = [DEFAULT_CUTTING_RULE]

export function parseCuttingLine(
  line: string,
  now: Date = new Date(),
  options?: ParseCuttingLineOptions,
): ParsedCuttingLine {
  const trimmedStart = line.trimStart()
  for (const rule of CUTTING_PARSE_RULES) {
    const parsed = rule.apply(trimmedStart, now, options)
    if (parsed) return parsed
  }
  return { date: '', biz: '', shift: '', proj: '', n: '', w: '', spans: {} }
}
