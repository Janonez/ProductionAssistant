import { useEffect, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card'
import { cn } from '../../components/layout/utils'
import type { DataFieldSchema } from '../data-sources/types'

export function isRecordValueEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true
  if (typeof value === 'string') return value.trim() === ''
  return false
}

export function formatRecordValue(value: unknown): string {
  if (isRecordValueEmpty(value)) return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—'
  if (typeof value === 'string') return value
  return String(value)
}

export async function copyPlainText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback below when Clipboard API rejects in restricted focus contexts.
  }

  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.append(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    textarea.remove()
    return ok
  } catch {
    return false
  }
}

function pickRecordTitle(columns: DataFieldSchema[], record: Record<string, unknown>, index: number): string {
  const primary = columns.find(col => col.isPrimary)
  if (primary && !isRecordValueEmpty(record[primary.fieldId])) {
    return formatRecordValue(record[primary.fieldId])
  }

  for (const col of columns) {
    if (!isRecordValueEmpty(record[col.fieldId])) {
      return formatRecordValue(record[col.fieldId])
    }
  }

  return `第 ${index + 1} 条记录`
}

export function buildRecordKeyValueLines(
  columns: DataFieldSchema[],
  record: Record<string, unknown>,
  includeEmpty: boolean,
): string {
  const targetColumns = includeEmpty
    ? columns
    : columns.filter(col => !isRecordValueEmpty(record[col.fieldId]))
  const effectiveColumns = targetColumns.length > 0 ? targetColumns : columns

  return effectiveColumns
    .map(col => `${col.displayName}：${formatRecordValue(record[col.fieldId])}`)
    .join('\n')
}

function isLongFieldValue(column: DataFieldSchema, displayValue: string, empty: boolean): boolean {
  return !empty && (column.rawType === 'longText' || displayValue.includes('\n') || displayValue.length >= 48)
}

export function RecordLookupCard({
  tableName,
  namespaceName,
  columns,
  record,
  index,
  globalShowEmpty,
}: {
  tableName: string
  namespaceName: string
  columns: DataFieldSchema[]
  record: Record<string, unknown>
  index: number
  globalShowEmpty: boolean
}) {
  const [expandedEmpty, setExpandedEmpty] = useState(false)
  const [copiedKey, setCopiedKey] = useState('')

  useEffect(() => {
    if (!copiedKey) return
    const timer = window.setTimeout(() => setCopiedKey(''), 1800)
    return () => window.clearTimeout(timer)
  }, [copiedKey])

  const showEmpty = globalShowEmpty || expandedEmpty
  const nonEmptyColumns = columns.filter(col => !isRecordValueEmpty(record[col.fieldId]))
  const emptyCount = columns.length - nonEmptyColumns.length
  const visibleColumns = showEmpty
    ? columns
    : (nonEmptyColumns.length > 0 ? nonEmptyColumns : columns)

  const title = pickRecordTitle(columns, record, index)

  async function handleCopyAll() {
    const payload = buildRecordKeyValueLines(columns, record, showEmpty)
    if (!payload) return
    const ok = await copyPlainText(payload)
    if (ok) {
      setCopiedKey('__all__')
      toast.success('已复制整条记录')
    } else {
      toast.error('复制失败，请手动选中复制')
    }
  }

  async function handleCopyField(column: DataFieldSchema, rawValue: unknown) {
    if (isRecordValueEmpty(rawValue)) return
    const formatted = formatRecordValue(rawValue)
    const ok = await copyPlainText(formatted)
    if (ok) {
      setCopiedKey(column.fieldId)
      toast.success(`已复制「${column.displayName}」`)
    } else {
      toast.error('复制失败，请手动选中复制')
    }
  }

  return (
    <Card className="gap-0 overflow-hidden py-0 shadow-xs">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-border/80 px-5 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CardTitle className="truncate text-[15px] font-semibold leading-snug tabular-nums">{title}</CardTitle>
          <Badge variant="secondary" className="font-normal">{tableName}</Badge>
          {namespaceName && (
            <span className="text-xs text-muted-foreground">{namespaceName}</span>
          )}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => void handleCopyAll()}
          aria-label={`复制整条记录：${title}`}
        >
          {copiedKey === '__all__'
            ? <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            : <Copy className="size-3.5" />}
          <span>{copiedKey === '__all__' ? '已复制' : '复制整条'}</span>
        </Button>
      </CardHeader>
      <CardContent className="px-5 py-4">
        <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
          {visibleColumns.map(col => {
            const rawValue = record[col.fieldId]
            const empty = isRecordValueEmpty(rawValue)
            const displayValue = formatRecordValue(rawValue)
            const isCopied = copiedKey === col.fieldId
            const isLong = isLongFieldValue(col, displayValue, empty)

            return (
              <button
                key={col.fieldId}
                type="button"
                disabled={empty}
                onClick={() => void handleCopyField(col, rawValue)}
                aria-label={empty ? `${col.displayName}：空值` : `复制字段 ${col.displayName}：${displayValue}`}
                className={cn(
                  'group -mx-2 flex min-w-0 flex-col items-start gap-0.5 rounded-lg px-2 py-1.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
                  isLong && 'sm:col-span-2 lg:col-span-3',
                  empty
                    ? 'cursor-default opacity-60'
                    : 'cursor-pointer bg-transparent hover:bg-muted/80 focus-visible:bg-muted/80',
                )}
              >
                <span className="flex w-full items-center justify-between gap-2 text-xs leading-4 text-muted-foreground">
                  <span className="truncate">{col.displayName}</span>
                  {!empty && (
                    isCopied
                      ? <Check className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                      : <Copy className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />
                  )}
                </span>
                <span className={cn('w-full break-words text-sm leading-5 font-medium text-foreground tabular-nums', empty && 'font-normal text-muted-foreground')}>
                  {displayValue}
                </span>
              </button>
            )
          })}
        </div>

        {!globalShowEmpty && emptyCount > 0 && (
          <div className="mt-3 flex items-center justify-end border-t border-border/60 pt-2.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setExpandedEmpty(current => !current)}
            >
              {expandedEmpty ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
              <span>{expandedEmpty ? `收起 ${emptyCount} 个空字段` : `展开其余 ${emptyCount} 个空字段`}</span>
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
