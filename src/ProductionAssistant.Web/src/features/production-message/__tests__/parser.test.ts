import { describe, expect, it } from 'vitest'
import { createEmptyLexicon, type ProductionMessageLexicon } from '../lexicon-types'
import {
  extractPayloadLines,
  inferYearForMonthDay,
  isChatHeaderLine,
  parseCuttingLine,
} from '../parser'

describe('production-message parser', () => {
  it('parses single cutting line with exact spans relative to trimmedStart (including leading spaces)', () => {
    const raw = '   12.18下料今日双班，计划切割新疆新业气化炉项目钢板2张16.5吨'
    const trimmed = raw.trimStart()
    const parsed = parseCuttingLine(raw, new Date(2026, 11, 20))

    expect(parsed.date).toBe('2026-12-18')
    expect(parsed.biz).toBe('下料')
    expect(parsed.shift).toBe('双班')
    expect(parsed.proj).toBe('新疆新业气化炉')
    expect(parsed.n).toBe('2')
    expect(parsed.w).toBe('16.5')

    expect(trimmed.slice(parsed.spans.date!.s, parsed.spans.date!.e)).toBe('12.18')
    expect(trimmed.slice(parsed.spans.biz!.s, parsed.spans.biz!.e)).toBe('下料')
    expect(trimmed.slice(parsed.spans.shift!.s, parsed.spans.shift!.e)).toBe('双班')
    expect(trimmed.slice(parsed.spans.proj!.s, parsed.spans.proj!.e)).toBe('新疆新业气化炉')
    expect(trimmed.slice(parsed.spans.n!.s, parsed.spans.n!.e)).toBe('2')
    expect(trimmed.slice(parsed.spans.w!.s, parsed.spans.w!.e)).toBe('16.5')
  })

  it('rejects unsupported shift values like 白班 or 夜班 (keeps shift empty)', () => {
    const parsed = parseCuttingLine('12.18下料今日白班，计划切割新疆新业项目钢板2张16吨', new Date(2026, 11, 20))
    expect(parsed.shift).toBe('')
    expect(parsed.spans.shift).toBeUndefined()
  })

  it('supports all three valid shift enum values: 双班 / 单班 / 无', () => {
    expect(parseCuttingLine('12.18下料双班切割A项目1张2吨', new Date(2026, 11, 20)).shift).toBe('双班')
    expect(parseCuttingLine('12.18下料单班切割A项目1张2吨', new Date(2026, 11, 20)).shift).toBe('单班')
    expect(parseCuttingLine('12.18下料无排班切割A项目1张2吨', new Date(2026, 11, 20)).shift).toBe('无')
  })

  it('strips chat headers and blank lines when stripChatHeader is true, and keeps them when false', () => {
    const text = [
      '李雅楠 12/18 17:04:11',
      '12.18下料今日双班，计划切割A项目钢板2张16吨',
      '',
      '张三 12/19 08:30:00',
      '12.19下料今日单班，计划切割B项目钢板3张24吨',
    ].join('\n')

    expect(isChatHeaderLine('李雅楠 12/18 17:04:11')).toBe(true)
    expect(isChatHeaderLine('12.18下料今日双班')).toBe(false)

    const stripped = extractPayloadLines(text, { stripChatHeader: true })
    expect(stripped).toHaveLength(2)
    expect(stripped[0]).toEqual({
      lineIdx: 1,
      hdrIdx: 0,
      text: '12.18下料今日双班，计划切割A项目钢板2张16吨',
    })
    expect(stripped[1]).toEqual({
      lineIdx: 4,
      hdrIdx: 3,
      text: '12.19下料今日单班，计划切割B项目钢板3张24吨',
    })

    const unstripped = extractPayloadLines(text, { stripChatHeader: false })
    expect(unstripped).toHaveLength(4)
    expect(unstripped.every(item => item.hdrIdx === -1)).toBe(true)
    expect(unstripped[0].text).toBe('李雅楠 12/18 17:04:11')
  })

  it('infers nearest year across year boundary and handles leap year 2.29', () => {
    expect(inferYearForMonthDay(1, 2, new Date(2026, 11, 31))).toBe('2027-01-02')
    expect(inferYearForMonthDay(12, 30, new Date(2027, 0, 2))).toBe('2026-12-30')
    expect(inferYearForMonthDay(2, 29, new Date(2024, 2, 1))).toBe('2024-02-29')
    expect(inferYearForMonthDay(2, 29, new Date(2025, 1, 28))).toBe('2024-02-29')
    expect(inferYearForMonthDay(2, 30, new Date(2026, 1, 20))).toBe('')
  })

  it('aligns spans to raw trimmed text with full-width digits/units and multiple spaces', () => {
    const raw = '   １２.３０　　下料   双班   （某新项目）   ２张   １８.５ｔ'
    const trimmed = raw.trimStart()
    const parsed = parseCuttingLine(raw, new Date(2026, 11, 31))

    expect(parsed.date).toBe('2026-12-30')
    expect(parsed.biz).toBe('下料')
    expect(parsed.shift).toBe('双班')
    expect(parsed.proj).toBe('某新项目')
    expect(parsed.n).toBe('2')
    expect(parsed.w).toBe('18.5')

    expect(trimmed.slice(parsed.spans.date!.s, parsed.spans.date!.e)).toBe('１２.３０')
    expect(trimmed.slice(parsed.spans.biz!.s, parsed.spans.biz!.e)).toBe('下料')
    expect(trimmed.slice(parsed.spans.shift!.s, parsed.spans.shift!.e)).toBe('双班')
    expect(trimmed.slice(parsed.spans.proj!.s, parsed.spans.proj!.e)).toBe('某新项目')
    expect(trimmed.slice(parsed.spans.n!.s, parsed.spans.n!.e)).toBe('２')
    expect(trimmed.slice(parsed.spans.w!.s, parsed.spans.w!.e)).toBe('１８.５')
  })

  it('parses identical business fields across 3 arbitrary word orders without hardcoded project names', () => {
    const anchor = new Date(2026, 11, 31)
    const variants = [
      '12.28下料今日双班，计划切割东海风电钢板3张15.2吨',
      '3张15.2t 双班 下料（东海风电） 12月28日',
      '东海风电，15.2吨，3张，双班下料，2026-12-28',
    ]

    for (const line of variants) {
      const parsed = parseCuttingLine(line, anchor)
      expect(parsed.date).toBe('2026-12-28')
      expect(parsed.biz).toBe('下料')
      expect(parsed.shift).toBe('双班')
      expect(parsed.proj).toBe('东海风电')
      expect(parsed.n).toBe('3')
      expect(parsed.w).toBe('15.2')
    }
  })

  it('enforces boundary guards for dates, equipment specs, ASCII identifiers, and kg-to-ton conversion', () => {
    const anchor = new Date(2026, 11, 31)

    const dotWeight = parseCuttingLine('12.30t 下料双班 新项目 2张 12.29', anchor)
    expect(dotWeight.date).toBe('2026-12-29')
    expect(dotWeight.w).toBe('12.30')

    const dotTonWeight = parseCuttingLine('12.30吨 下料双班 新项目 2张', anchor)
    expect(dotTonWeight.date).toBe('')
    expect(dotTonWeight.w).toBe('12.30')

    const craneSpec = parseCuttingLine('12.28 下料双班 30吨龙门吊 50t门机 新项目 4张 18500kg', anchor)
    expect(craneSpec.w).toBe('18.5')

    const halfTon = parseCuttingLine('12.28 下料双班 新项目 1张 500公斤', anchor)
    expect(halfTon.w).toBe('0.5')

    const lexiconWithAscii: ProductionMessageLexicon = {
      ...createEmptyLexicon('2026-12-31T00:00:00Z'),
      aliases: [
        {
          id: 'alias-t',
          scope: 'project',
          normalizedKey: 't',
          rawSample: 't',
          targetId: 'recT',
          targetLabelSnapshot: 'T项目',
          hitCount: 0,
          createdAt: '2026-12-31T00:00:00Z',
          updatedAt: '2026-12-31T00:00:00Z',
        },
      ],
    }
    const q355 = parseCuttingLine('12.28 下料双班 Q355t钢板 新项目 2张 5吨', anchor, {
      lexicon: lexiconWithAscii,
    })
    expect(q355.proj).not.toBe('t')
    expect(q355.matchedAliasId?.proj).toBeUndefined()
  })

  it('extracts sole residual as proj, refuses guessing on 2+ residuals, and strips custom stopwords', () => {
    const anchor = new Date(2026, 11, 31)

    const singleResidual = parseCuttingLine('12.28 下料双班 未知简称甲 2张 6吨', anchor)
    expect(singleResidual.proj).toBe('未知简称甲')
    expect(singleResidual.rawQueries?.proj).toBe('未知简称甲')
    expect(singleResidual.residualSpans).toHaveLength(1)

    const multiResidual = parseCuttingLine('12.28 下料双班 加急件 未知简称甲 2张 6吨', anchor)
    expect(multiResidual.proj).toBe('')
    expect(multiResidual.residualSpans?.map((r) => r.raw)).toEqual(['加急件', '未知简称甲'])

    const lexiconWithStopword: ProductionMessageLexicon = {
      ...createEmptyLexicon('2026-12-31T00:00:00Z'),
      stopwords: [
        {
          id: 'sw-1',
          normalizedKey: '加急件',
          rawSample: '加急件',
          createdAt: '2026-12-31T00:00:00Z',
        },
      ],
    }
    const afterStopword = parseCuttingLine('12.28 下料双班 加急件 未知简称甲 2张 6吨', anchor, {
      lexicon: lexiconWithStopword,
    })
    expect(afterStopword.proj).toBe('未知简称甲')
    expect(afterStopword.rawQueries?.proj).toBe('未知简称甲')
    expect(afterStopword.residualSpans?.map((r) => r.raw)).toEqual(['未知简称甲'])
  })

  it('maps shift aliases from lexicon while still rejecting unaliased invalid shifts', () => {
    const anchor = new Date(2026, 11, 31)
    const lexicon: ProductionMessageLexicon = {
      ...createEmptyLexicon('2026-12-31T00:00:00Z'),
      aliases: [
        {
          id: 'alias-shift-1',
          scope: 'shift',
          normalizedKey: '两班',
          rawSample: '两班',
          targetId: '双班',
          targetLabelSnapshot: '双班',
          hitCount: 1,
          createdAt: '2026-12-31T00:00:00Z',
          updatedAt: '2026-12-31T00:00:00Z',
        },
      ],
    }

    const aliased = parseCuttingLine('12.28 下料两班 未知项目 2张 6吨', anchor, { lexicon })
    expect(aliased.shift).toBe('双班')
    expect(aliased.matchedBy?.shift).toBe('alias')
    expect(aliased.matchedAliasId?.shift).toBe('alias-shift-1')

    const invalid = parseCuttingLine('12.28 下料三班 未知项目 2张 6吨', anchor, { lexicon })
    expect(invalid.shift).toBe('')
  })

  it('inherits pure-date header line downwards and prefers explicit inline dates', () => {
    const anchor = new Date(2026, 11, 31)
    const text = [
      '2026-12-30 下料情况：',
      '下料双班 甲项目 2张 8吨',
      '12.31 下料单班 乙项目 3张 12吨',
    ].join('\n')

    const lines = extractPayloadLines(text, { stripChatHeader: true, now: anchor })
    expect(lines).toHaveLength(2)
    expect(lines[0].inheritedDate).toBe('2026-12-30')
    expect(lines[1].inheritedDate).toBe('2026-12-30')

    const first = parseCuttingLine(lines[0].text, anchor, { inheritedDate: lines[0].inheritedDate })
    expect(first.date).toBe('2026-12-30')
    expect(first.matchedBy?.date).toBe('inherited')
    expect(first.spans.date).toBeUndefined()

    const second = parseCuttingLine(lines[1].text, anchor, { inheritedDate: lines[1].inheritedDate })
    expect(second.date).toBe('2026-12-31')
    expect(second.matchedBy?.date).toBe('exact')
  })
})
