import type { FieldSpan } from './types'

export interface OffsetMapping {
  rawStart: number
  rawEnd: number
}

export interface NormalizedTextResult {
  rawTrimmed: string
  normText: string
  normToRaw: OffsetMapping[]
}

const ASCII_WHITESPACE_RE = /\s/

/**
 * Normalizes a `trimStart()`-aligned raw line with NFKC, ASCII lowercasing, and
 * whitespace collapsing while preserving a 1-to-1 UTF-16 offset map back to `rawTrimmed`.
 */
export function normalizeWithOffsetMap(rawTrimmed: string): NormalizedTextResult {
  const normChars: string[] = []
  const normToRaw: OffsetMapping[] = []

  for (let i = 0; i < rawTrimmed.length; ) {
    const cp = rawTrimmed.codePointAt(i)!
    const step = cp > 0xffff ? 2 : 1
    const rawSlice = rawTrimmed.slice(i, i + step)
    const normalized = rawSlice.normalize('NFKC').toLowerCase()

    for (let k = 0; k < normalized.length; k += 1) {
      const ch = normalized[k]
      if (ASCII_WHITESPACE_RE.test(ch)) {
        if (normChars.length > 0 && normChars[normChars.length - 1] === ' ') {
          normToRaw[normToRaw.length - 1].rawEnd = i + step
        } else {
          normChars.push(' ')
          normToRaw.push({ rawStart: i, rawEnd: i + step })
        }
      } else {
        normChars.push(ch)
        normToRaw.push({ rawStart: i, rawEnd: i + step })
      }
    }

    i += step
  }

  return {
    rawTrimmed,
    normText: normChars.join(''),
    normToRaw,
  }
}

/**
 * Maps a `[normStart, normEnd)` span in normalized text back to `[s, e)` in `rawTrimmed`.
 */
export function mapNormSpanToRaw(
  map: readonly OffsetMapping[],
  normStart: number,
  normEnd: number,
): FieldSpan {
  if (map.length === 0 || normStart >= normEnd) {
    return { s: 0, e: 0 }
  }
  const clampedStart = Math.max(0, Math.min(map.length - 1, normStart))
  const clampedEnd = Math.max(clampedStart + 1, Math.min(map.length, normEnd))
  return {
    s: map[clampedStart].rawStart,
    e: map[clampedEnd - 1].rawEnd,
  }
}

const NOISE_SEPARATORS_RE = /[\s\-_/·()[\]]+/g
const PROJECT_SUFFIX_RE = /(?:项目部|项目|工程)$/

/**
 * Produces a deterministic normalized key for alias / stopword lookup.
 */
export function normalizeAliasKey(
  raw: string,
  options?: { stripProjectSuffix?: boolean },
): string {
  const collapsed = raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(NOISE_SEPARATORS_RE, '')

  if (!collapsed) return ''
  if (!options?.stripProjectSuffix) return collapsed

  const stripped = collapsed.replace(PROJECT_SUFFIX_RE, '')
  return stripped.length > 0 ? stripped : collapsed
}
