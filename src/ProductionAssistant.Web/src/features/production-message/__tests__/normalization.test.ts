import { describe, expect, it } from 'vitest'
import {
  mapNormSpanToRaw,
  normalizeAliasKey,
  normalizeWithOffsetMap,
} from '../normalization'

describe('production-message normalization & offset mapping', () => {
  it('normalizes full-width characters, uppercase ASCII, and collapses consecutive whitespace with exact offset map', () => {
    const rawTrimmed = '１２.３０　　下料   （Ｑ３５５ｔ）   １８.５ｔ'
    const { normText, normToRaw } = normalizeWithOffsetMap(rawTrimmed)

    expect(normText).toBe('12.30 下料 (q355t) 18.5t')
    expect(normToRaw).toHaveLength(normText.length)

    const dateStart = normText.indexOf('12.30')
    const dateSpan = mapNormSpanToRaw(normToRaw, dateStart, dateStart + '12.30'.length)
    expect(rawTrimmed.slice(dateSpan.s, dateSpan.e)).toBe('１２.３０')

    const projStart = normText.indexOf('q355t')
    const projSpan = mapNormSpanToRaw(normToRaw, projStart, projStart + 'q355t'.length)
    expect(rawTrimmed.slice(projSpan.s, projSpan.e)).toBe('Ｑ３５５ｔ')

    const weightStart = normText.indexOf('18.5')
    const weightSpan = mapNormSpanToRaw(normToRaw, weightStart, weightStart + '18.5'.length)
    expect(rawTrimmed.slice(weightSpan.s, weightSpan.e)).toBe('１８.５')
  })

  it('handles astral UTF-16 code points without breaking offset alignment', () => {
    const rawTrimmed = '📌 12.18 下料 2张'
    const { normText, normToRaw } = normalizeWithOffsetMap(rawTrimmed)

    expect(normToRaw).toHaveLength(normText.length)
    const idx = normText.indexOf('12.18')
    const span = mapNormSpanToRaw(normToRaw, idx, idx + 5)
    expect(rawTrimmed.slice(span.s, span.e)).toBe('12.18')
  })

  it('normalizes alias keys with optional project suffix stripping and empty fallback', () => {
    expect(normalizeAliasKey('  （新疆-新业）项目部 ', { stripProjectSuffix: true })).toBe('新疆新业')
    expect(normalizeAliasKey('A_1 / 工程', { stripProjectSuffix: true })).toBe('a1')
    expect(normalizeAliasKey('项目', { stripProjectSuffix: true })).toBe('项目')
    expect(normalizeAliasKey('A-1_B', { stripProjectSuffix: false })).toBe('a1b')
  })
})
