import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkNextMonthWeldReminder,
  evaluateMonthWeldCompletion,
  invalidateWeldMonthReminderCache,
  shouldCheckNextMonthWeld,
} from './weld-month-reminder'

const WELD_COLUMNS = [
  {
    fieldId: 'fldDate',
    displayName: '日期',
    normalizedType: 'date',
    rawType: 'date',
    isNumeric: false,
    isDate: true,
    isPrimary: false,
  },
  {
    fieldId: 'fldWeld',
    displayName: '焊接（吨）',
    normalizedType: 'number',
    rawType: 'number',
    isNumeric: true,
    isDate: false,
    isPrimary: false,
  },
]

function buildMonthRecords(
  year: number,
  month: number,
  days: number,
  valueAtDay: (day: number) => unknown = () => 12,
  asIsoTimestamp = false,
) {
  const monthStr = String(month).padStart(2, '0')
  return Array.from({ length: days }, (_, index) => {
    const day = index + 1
    const dateStr = `${year}-${monthStr}-${String(day).padStart(2, '0')}`
    return {
      fldDate: asIsoTimestamp ? `${dateStr}T00:00:00.000Z` : dateStr,
      fldWeld: valueAtDay(day),
    }
  })
}

describe('weld-month-reminder', () => {
  beforeEach(() => {
    invalidateWeldMonthReminderCache()
  })

  it('returns null before the 28th of the month and does not invoke backend', async () => {
    const before28 = new Date(2026, 11, 27, 23, 59, 59)
    expect(shouldCheckNextMonthWeld(before28)).toBeNull()

    const invokeFn = vi.fn()
    const result = await checkNextMonthWeldReminder({ now: before28, invokeFn })
    expect(result).toBeNull()
    expect(invokeFn).not.toHaveBeenCalled()
  })

  it('triggers on the 28th at 00:00 and handles year rollover in December', async () => {
    const dec28 = new Date(2026, 11, 28, 0, 0, 0)
    const windowInfo = shouldCheckNextMonthWeld(dec28)
    expect(windowInfo).not.toBeNull()
    expect(windowInfo?.targetMonth).toBe('2027-01')
    expect(windowInfo?.monthNumber).toBe(1)
    expect(windowInfo?.startDate).toBe('2027-01-01')
    expect(windowInfo?.endDate).toBe('2027-01-31')
    expect(windowInfo?.expectedDates).toHaveLength(31)

    const invokeFn = vi.fn(async (operation: string) => {
      if (operation === 'weld.getState') {
        return {
          configured: true,
          binding: { bound: true, name: '焊接产量记录', path: '生产数据 / 焊接产量记录' },
          selected: 'table-weld-daily',
        }
      }
      if (operation === 'data.queryTable') {
        return {
          succeeded: true,
          status: 'ok',
          message: '查询成功。',
          value: null,
          rowCount: 0,
          metadata: { executionPath: 'detail_records', timeZone: 'Asia/Shanghai', elapsedMilliseconds: 1, requestCount: 1 },
          columns: WELD_COLUMNS,
          records: [],
        }
      }
      throw new Error(`Unexpected operation: ${operation}`)
    })

    const result = await checkNextMonthWeldReminder({ now: dec28, invokeFn })
    expect(result).toEqual({
      targetMonth: '2027-01',
      monthNumber: 1,
      expectedDays: 31,
      completedDays: 0,
      missingDays: 31,
    })
    expect(invokeFn).toHaveBeenCalledWith('weld.getState')
    expect(invokeFn).toHaveBeenCalledWith('data.queryTable', { tableId: 'table-weld-daily', limit: 1 })
    expect(invokeFn).toHaveBeenCalledWith('data.queryTable', {
      tableId: 'table-weld-daily',
      dateFieldId: 'fldDate',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      limit: 100,
    })
  })

  it('enforces exact day counts for common February (28 days) and leap February (29 days)', () => {
    const commonFebWindow = shouldCheckNextMonthWeld(new Date(2026, 0, 28, 9, 0, 0))
    expect(commonFebWindow?.targetMonth).toBe('2026-02')
    expect(commonFebWindow?.expectedDates).toHaveLength(28)

    const commonPartial = evaluateMonthWeldCompletion(
      buildMonthRecords(2026, 2, 27),
      '2026-02',
      { dateKey: 'fldDate', quantityKey: 'fldWeld' },
    )
    expect(commonPartial.isComplete).toBe(false)
    expect(commonPartial.missingDates).toEqual(['2026-02-28'])

    const commonFull = evaluateMonthWeldCompletion(
      buildMonthRecords(2026, 2, 28),
      '2026-02',
      { dateKey: 'fldDate', quantityKey: 'fldWeld' },
    )
    expect(commonFull.isComplete).toBe(true)

    const leapFebWindow = shouldCheckNextMonthWeld(new Date(2024, 0, 28, 9, 0, 0))
    expect(leapFebWindow?.targetMonth).toBe('2024-02')
    expect(leapFebWindow?.expectedDates).toHaveLength(29)

    const leapPartial = evaluateMonthWeldCompletion(
      buildMonthRecords(2024, 2, 28),
      '2024-02',
      { dateKey: 'fldDate', quantityKey: 'fldWeld' },
    )
    expect(leapPartial.isComplete).toBe(false)
    expect(leapPartial.missingDates).toEqual(['2024-02-29'])

    const leapFull = evaluateMonthWeldCompletion(
      buildMonthRecords(2024, 2, 29),
      '2024-02',
      { dateKey: 'fldDate', quantityKey: 'fldWeld' },
    )
    expect(leapFull.isComplete).toBe(true)
  })

  it('treats partial decomposition as incomplete and explicit 0 as complete', () => {
    const partial = evaluateMonthWeldCompletion(
      buildMonthRecords(2027, 1, 20),
      '2027-01',
      { dateKey: 'fldDate', quantityKey: 'fldWeld' },
    )
    expect(partial.isComplete).toBe(false)
    expect(partial.completedDays).toBe(20)
    expect(partial.missingDates).toHaveLength(11)

    const completeWithZeros = evaluateMonthWeldCompletion(
      buildMonthRecords(2027, 1, 31, day => (day % 7 === 0 ? 0 : 15), true),
      '2027-01',
      { dateKey: 'fldDate', quantityKey: 'fldWeld' },
    )
    expect(completeWithZeros.isComplete).toBe(true)
    expect(completeWithZeros.completedDays).toBe(31)
    expect(completeWithZeros.missingDates).toEqual([])

    const withEmptyValue = evaluateMonthWeldCompletion(
      buildMonthRecords(2027, 1, 31, day => (day === 15 ? null : 10)),
      '2027-01',
      { dateKey: 'fldDate', quantityKey: 'fldWeld' },
    )
    expect(withEmptyValue.isComplete).toBe(false)
    expect(withEmptyValue.missingDates).toEqual(['2027-01-15'])
  })

  it('degrades silently when weld table is unbound or Teable query fails', async () => {
    const dec28 = new Date(2026, 11, 28, 10, 0, 0)

    const unboundInvoke = vi.fn(async () => ({
      configured: true,
      binding: { bound: false, name: '', path: '' },
      selected: '',
    }))
    expect(await checkNextMonthWeldReminder({ now: dec28, invokeFn: unboundInvoke })).toBeNull()

    const failingInvoke = vi.fn(async (operation: string) => {
      if (operation === 'weld.getState') {
        return { configured: true, binding: { bound: true, name: '焊接', path: '' }, selected: 'table-1' }
      }
      throw new Error('Teable timeout')
    })
    expect(await checkNextMonthWeldReminder({ now: dec28, invokeFn: failingInvoke })).toBeNull()
  })

  it('caches results within 5-minute TTL and re-queries after invalidation', async () => {
    const baseTime = new Date(2026, 11, 28, 10, 0, 0)
    let records = buildMonthRecords(2027, 1, 20)

    const invokeFn = vi.fn(async (operation: string, payload?: unknown) => {
      if (operation === 'weld.getState') {
        return { configured: true, binding: { bound: true, name: '焊接', path: '' }, selected: 'table-1' }
      }
      if (operation === 'data.queryTable') {
        const req = payload as { limit?: number }
        return {
          succeeded: true,
          status: 'ok',
          message: '查询成功。',
          value: null,
          rowCount: req.limit === 1 ? 1 : records.length,
          metadata: { executionPath: 'detail_records', timeZone: 'Asia/Shanghai', elapsedMilliseconds: 1, requestCount: 1 },
          columns: WELD_COLUMNS,
          records: req.limit === 1 ? records.slice(0, 1) : records,
        }
      }
      throw new Error(`Unexpected: ${operation}`)
    })

    const first = await checkNextMonthWeldReminder({ now: baseTime, invokeFn })
    expect(first?.missingDays).toBe(11)
    expect(invokeFn).toHaveBeenCalledTimes(3)

    const withinTtl = new Date(baseTime.getTime() + 4 * 60 * 1000)
    const second = await checkNextMonthWeldReminder({ now: withinTtl, invokeFn })
    expect(second?.missingDays).toBe(11)
    expect(invokeFn).toHaveBeenCalledTimes(3)

    records = buildMonthRecords(2027, 1, 31, day => (day === 31 ? 0 : 10))
    invalidateWeldMonthReminderCache()
    const afterInvalidate = await checkNextMonthWeldReminder({ now: withinTtl, invokeFn })
    expect(afterInvalidate).toBeNull()
    expect(invokeFn).toHaveBeenCalledTimes(6)
  })
})
