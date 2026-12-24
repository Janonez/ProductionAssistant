import type { EditableFieldKey, FieldSpan, ShiftValue } from './types'
import { SHIFT_OPTIONS } from './types'

export const CHAT_HEADER_REGEX = /^\s*.+?\s+\d{1,2}[\/-]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?\s*$/

export function isChatHeaderLine(line: string): boolean {
  return CHAT_HEADER_REGEX.test(line)
}

export interface ExtractedPayloadLine {
  lineIdx: number
  hdrIdx: number
  text: string
}

export function extractPayloadLines(
  text: string,
  options: { stripChatHeader: boolean },
): ExtractedPayloadLine[] {
  const lines = text.split(/\r?\n/)
  const result: ExtractedPayloadLine[] = []
  let pendingHdrIdx = -1

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue

    if (options.stripChatHeader && isChatHeaderLine(line)) {
      pendingHdrIdx = i
      continue
    }

    result.push({
      lineIdx: i,
      hdrIdx: options.stripChatHeader ? pendingHdrIdx : -1,
      text: line,
    })
    pendingHdrIdx = -1
  }

  return result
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

export interface ParsedCuttingLine {
  date: string
  biz: string
  shift: ShiftValue | ''
  proj: string
  n: string
  w: string
  spans: Partial<Record<EditableFieldKey, FieldSpan>>
}

export interface CuttingParseRule {
  name: string
  apply: (trimmedStart: string, now: Date) => ParsedCuttingLine | null
}

function findGroupSpan(
  source: string,
  regex: RegExp,
  groupIndex = 1,
): { value: string; match: RegExpExecArray; span: FieldSpan } | null {
  const match = regex.exec(source)
  if (!match) return null
  const value = match[groupIndex]
  if (value === undefined) return null
  const fullStart = match.index
  const relOffset = match[0].indexOf(value)
  const start = fullStart + (relOffset >= 0 ? relOffset : 0)
  return {
    value,
    match,
    span: { s: start, e: start + value.length },
  }
}

const DEFAULT_CUTTING_RULE: CuttingParseRule = {
  name: 'standard-cutting',
  apply(trimmedStart: string, now: Date): ParsedCuttingLine {
    const spans: Partial<Record<EditableFieldKey, FieldSpan>> = {}

    let date = ''
    const explicitYearDate = /(?:^|[^\d])(\d{4})[.\-\/年](\d{1,2})[.\-\/月](\d{1,2})日?(?!\d)/.exec(trimmedStart)
    if (explicitYearDate) {
      const y = Number(explicitYearDate[1])
      const m = Number(explicitYearDate[2])
      const d = Number(explicitYearDate[3])
      if (isValidGregorianDate(y, m, d)) {
        date = formatIsoDate(y, m, d)
        const s = explicitYearDate.index + explicitYearDate[0].indexOf(explicitYearDate[1])
        const e = explicitYearDate.index + explicitYearDate[0].length
        spans.date = { s, e }
      }
    } else {
      const mdMatch = /(?:^|[^\d])(\d{1,2})(?:\.(\d{1,2})|月(\d{1,2})日?)(?!\d)/.exec(trimmedStart)
      if (mdMatch) {
        const m = Number(mdMatch[1])
        const d = Number(mdMatch[2] ?? mdMatch[3])
        const inferred = inferYearForMonthDay(m, d, now)
        if (inferred) {
          date = inferred
          const s = mdMatch.index + mdMatch[0].indexOf(mdMatch[1])
          const e = mdMatch.index + mdMatch[0].length
          spans.date = { s, e }
        }
      }
    }

    let biz = ''
    const bizHit = findGroupSpan(trimmedStart, /(下料)/, 1)
    if (bizHit) {
      biz = bizHit.value
      spans.biz = bizHit.span
    }

    let shift: ShiftValue | '' = ''
    const shiftHit = findGroupSpan(trimmedStart, /(双班|单班|无)/, 1)
    if (shiftHit && (SHIFT_OPTIONS as readonly string[]).includes(shiftHit.value)) {
      shift = shiftHit.value as ShiftValue
      spans.shift = shiftHit.span
    }

    let proj = ''
    const projHit = findGroupSpan(trimmedStart, /切割\s*([^，,。\s]+?)\s*项目/, 1)
    if (projHit) {
      proj = projHit.value.trim()
      spans.proj = projHit.span
    }

    let n = ''
    const nHit = findGroupSpan(trimmedStart, /(\d+)\s*张/, 1)
    if (nHit) {
      n = nHit.value
      spans.n = nHit.span
    }

    let w = ''
    const wHit = findGroupSpan(trimmedStart, /(\d+(?:\.\d+)?)\s*吨/, 1)
    if (wHit) {
      w = wHit.value
      spans.w = wHit.span
    }

    return { date, biz, shift, proj, n, w, spans }
  },
}

export const CUTTING_PARSE_RULES: CuttingParseRule[] = [DEFAULT_CUTTING_RULE]

export function parseCuttingLine(line: string, now: Date = new Date()): ParsedCuttingLine {
  const trimmedStart = line.trimStart()
  for (const rule of CUTTING_PARSE_RULES) {
    const parsed = rule.apply(trimmedStart, now)
    if (parsed) return parsed
  }
  return { date: '', biz: '', shift: '', proj: '', n: '', w: '', spans: {} }
}
