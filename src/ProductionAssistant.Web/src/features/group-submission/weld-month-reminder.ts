import { invoke } from '../../bridge/index'
import type { WeldState } from '../../lib/types'
import type { DataFieldSchema, DataQueryResult } from '../data-sources/types'

export type NextMonthWeldWindow = {
  targetMonth: string
  monthNumber: number
  startDate: string
  endDate: string
  expectedDates: string[]
}

export type MonthWeldCompletionResult = {
  targetMonth: string
  isComplete: boolean
  expectedDays: number
  completedDays: number
  missingDates: string[]
}

export type WeldMonthReminderData = {
  targetMonth: string
  monthNumber: number
  expectedDays: number
  completedDays: number
  missingDays: number
}

const CACHE_TTL_MS = 5 * 60 * 1000
const ISO_MONTH_RE = /^(\d{4})-(\d{2})$/
const ISO_DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})/

type CacheEntry = {
  expiresAt: number
  data: WeldMonthReminderData | null
}

const reminderCache = new Map<string, CacheEntry>()

function buildExpectedDatesForMonth(year: number, monthNumber: number): string[] {
  const daysInMonth = new Date(year, monthNumber, 0).getDate()
  const monthPrefix = `${String(year).padStart(4, '0')}-${String(monthNumber).padStart(2, '0')}`
  const dates: string[] = []
  for (let day = 1; day <= daysInMonth; day++) {
    dates.push(`${monthPrefix}-${String(day).padStart(2, '0')}`)
  }
  return dates
}

export function shouldCheckNextMonthWeld(now: Date = new Date()): NextMonthWeldWindow | null {
  if (now.getDate() < 28) return null

  const currentYear = now.getFullYear()
  const currentMonthIndex = now.getMonth()
  const nextYear = currentMonthIndex === 11 ? currentYear + 1 : currentYear
  const nextMonthNumber = currentMonthIndex === 11 ? 1 : currentMonthIndex + 2
  const expectedDates = buildExpectedDatesForMonth(nextYear, nextMonthNumber)
  const targetMonth = `${String(nextYear).padStart(4, '0')}-${String(nextMonthNumber).padStart(2, '0')}`

  return {
    targetMonth,
    monthNumber: nextMonthNumber,
    startDate: expectedDates[0],
    endDate: expectedDates[expectedDates.length - 1],
    expectedDates,
  }
}

function normalizeDateText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const match = ISO_DATE_PREFIX_RE.exec(trimmed)
  return match ? match[1] : null
}

function isValidNumericValue(value: unknown): boolean {
  if (typeof value === 'number') {
    return Number.isFinite(value)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return false
    return Number.isFinite(Number(trimmed))
  }
  return false
}

function resolveRecordDate(record: Record<string, unknown>, dateKey?: string): string | null {
  if (dateKey) {
    return normalizeDateText(record[dateKey])
  }
  for (const key of ['date', '日期']) {
    if (key in record) {
      const normalized = normalizeDateText(record[key])
      if (normalized) return normalized
    }
  }
  for (const value of Object.values(record)) {
    const normalized = normalizeDateText(value)
    if (normalized) return normalized
  }
  return null
}

function resolveRecordQuantity(record: Record<string, unknown>, quantityKey?: string): unknown {
  if (quantityKey) {
    return record[quantityKey]
  }
  for (const key of ['qty', 'value', 'quantity', '焊接（吨）', '每日数据', '产量']) {
    if (key in record) {
      return record[key]
    }
  }
  return undefined
}

export function evaluateMonthWeldCompletion(
  records: readonly Record<string, unknown>[],
  targetMonth: string,
  fieldKeys?: { dateKey?: string; quantityKey?: string },
): MonthWeldCompletionResult {
  const match = ISO_MONTH_RE.exec(targetMonth.trim())
  if (!match) {
    return {
      targetMonth,
      isComplete: false,
      expectedDays: 0,
      completedDays: 0,
      missingDates: [],
    }
  }

  const year = Number(match[1])
  const monthNumber = Number(match[2])
  const expectedDates = buildExpectedDatesForMonth(year, monthNumber)
  const expectedSet = new Set(expectedDates)
  const completedDates = new Set<string>()

  for (const record of records) {
    if (!record || typeof record !== 'object') continue
    const dateText = resolveRecordDate(record, fieldKeys?.dateKey)
    if (!dateText || !expectedSet.has(dateText)) continue
    const rawValue = resolveRecordQuantity(record, fieldKeys?.quantityKey)
    if (isValidNumericValue(rawValue)) {
      completedDates.add(dateText)
    }
  }

  const missingDates = expectedDates.filter(date => !completedDates.has(date))
  return {
    targetMonth,
    isComplete: missingDates.length === 0,
    expectedDays: expectedDates.length,
    completedDays: expectedDates.length - missingDates.length,
    missingDates,
  }
}

function pickWeldFields(columns: readonly DataFieldSchema[]): {
  dateField?: DataFieldSchema
  quantityField?: DataFieldSchema
} {
  const dateField =
    columns.find(col => col.isDate && col.displayName.includes('日期')) ??
    columns.find(col => col.isDate)

  const isWritableNumeric = (col: DataFieldSchema) =>
    col.isNumeric && col.rawType !== 'autoNumber'

  const quantityField =
    columns.find(
      col =>
        isWritableNumeric(col) &&
        (col.displayName.includes('焊接') ||
          col.displayName.includes('每日数据') ||
          col.displayName.includes('产量')),
    ) ?? columns.find(isWritableNumeric)

  return { dateField, quantityField }
}

export function invalidateWeldMonthReminderCache(targetMonth?: string): void {
  if (targetMonth) {
    reminderCache.delete(targetMonth)
    return
  }
  reminderCache.clear()
}

export async function checkNextMonthWeldReminder(options?: {
  now?: Date
  force?: boolean
  invokeFn?: (operation: string, payload?: unknown) => Promise<unknown>
}): Promise<WeldMonthReminderData | null> {
  const now = options?.now ?? new Date()
  const windowInfo = shouldCheckNextMonthWeld(now)
  if (!windowInfo) return null

  if (!options?.force) {
    const cached = reminderCache.get(windowInfo.targetMonth)
    if (cached && now.getTime() < cached.expiresAt) {
      return cached.data
    }
  }

  const callInvoke = options?.invokeFn ?? invoke

  try {
    const weldState = (await callInvoke('weld.getState')) as WeldState
    const tableId = weldState?.selected?.trim()
    if (!weldState?.configured || !weldState.binding?.bound || !tableId) {
      return null
    }

    const schemaQuery = (await callInvoke('data.queryTable', {
      tableId,
      limit: 1,
    })) as DataQueryResult
    if (!schemaQuery?.succeeded || !Array.isArray(schemaQuery.columns)) {
      return null
    }

    const { dateField, quantityField } = pickWeldFields(schemaQuery.columns)
    if (!dateField || !quantityField) {
      return null
    }

    const recordsQuery = (await callInvoke('data.queryTable', {
      tableId,
      dateFieldId: dateField.fieldId,
      startDate: windowInfo.startDate,
      endDate: windowInfo.endDate,
      limit: 100,
    })) as DataQueryResult
    if (!recordsQuery?.succeeded) {
      return null
    }

    const records = Array.isArray(recordsQuery.records) ? recordsQuery.records : []
    const evaluation = evaluateMonthWeldCompletion(records, windowInfo.targetMonth, {
      dateKey: dateField.fieldId,
      quantityKey: quantityField.fieldId,
    })

    const result: WeldMonthReminderData | null = evaluation.isComplete
      ? null
      : {
          targetMonth: windowInfo.targetMonth,
          monthNumber: windowInfo.monthNumber,
          expectedDays: evaluation.expectedDays,
          completedDays: evaluation.completedDays,
          missingDays: evaluation.missingDates.length,
        }

    reminderCache.set(windowInfo.targetMonth, {
      expiresAt: now.getTime() + CACHE_TTL_MS,
      data: result,
    })

    return result
  } catch {
    return null
  }
}
