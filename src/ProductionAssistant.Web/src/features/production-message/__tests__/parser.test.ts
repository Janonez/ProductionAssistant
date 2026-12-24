import { describe, expect, it } from 'vitest'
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
})
