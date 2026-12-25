import { useMemo, useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  ChevronRight,
  FileText,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Skeleton } from '../../components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip'
import { cn } from '../../components/layout/utils'
import type { ProductionLogRecord } from './types'

export type RecordsTimeFilter = 'all' | 'month' | '7d'
export type RecordsStatusFilter = 'all' | 'abnormal'

export interface ProductionMessageRecordsViewProps {
  records: ProductionLogRecord[]
  loading: boolean
  error: string
  syncingRecordIds: ReadonlySet<string>
  selectedRecordId: string | null
  onSelectRecord: (record: ProductionLogRecord) => void
  onRefresh: () => void
  onGoToEntry?: () => void
}

function getLocalTodayKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function getSevenDaysAgoKey(): string {
  const d = new Date()
  d.setDate(d.getDate() - 6)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function formatMonthGroupLabel(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(dateStr.trim())
  if (!match) return '未标注日期'
  return `${match[1]}年${Number(match[2])}月`
}

export function isAbnormalSyncStatus(status: ProductionLogRecord['syncStatus']): boolean {
  return status === '同步失败' || status === '状态未知'
}

export function renderRecordSyncStatusBadge(
  status: ProductionLogRecord['syncStatus'],
  isSyncing: boolean,
) {
  if (isSyncing || status === '同步中') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
        <span>同步中</span>
      </span>
    )
  }

  if (status === '已同步') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />
        <span>已同步</span>
      </span>
    )
  }

  if (status === '未同步') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/45" aria-hidden="true" />
        <span>未同步</span>
      </span>
    )
  }

  if (status === null || status === undefined) {
    return <span className="text-xs text-muted-foreground">历史记录</span>
  }

  if (status === '同步失败') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-destructive/12 px-2 py-0.5 text-xs font-medium text-danger-text">
        <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
        <span>同步失败</span>
      </span>
    )
  }

  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warn-text">
      <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
      <span>状态未知</span>
    </span>
  )
}

export function ProductionMessageRecordsView({
  records,
  loading,
  error,
  syncingRecordIds,
  selectedRecordId,
  onSelectRecord,
  onRefresh,
  onGoToEntry,
}: ProductionMessageRecordsViewProps) {
  const [timeFilter, setTimeFilter] = useState<RecordsTimeFilter>('all')
  const [statusFilter, setStatusFilter] = useState<RecordsStatusFilter>('all')
  const [keyword, setKeyword] = useState('')

  const timeFilteredRecords = useMemo(() => {
    if (timeFilter === 'all') return records
    const todayKey = getLocalTodayKey()
    const currentMonthPrefix = todayKey.slice(0, 7)
    const sevenDaysAgoKey = getSevenDaysAgoKey()

    return records.filter((record) => {
      const date = record.date.trim()
      if (!date) return false
      if (timeFilter === 'month') {
        return date.startsWith(currentMonthPrefix)
      }
      return date >= sevenDaysAgoKey && date <= todayKey
    })
  }, [records, timeFilter])

  const abnormalCount = useMemo(
    () =>
      timeFilteredRecords.reduce(
        (count, record) => (isAbnormalSyncStatus(record.syncStatus) ? count + 1 : count),
        0,
      ),
    [timeFilteredRecords],
  )

  const filteredRecords = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    return timeFilteredRecords.filter((record) => {
      if (statusFilter === 'abnormal' && !isAbnormalSyncStatus(record.syncStatus)) {
        return false
      }
      if (!q) return true
      const haystack = [
        record.primaryTitle ?? '',
        record.proj,
        record.date,
        record.shift,
        record.rawMessage ?? '',
        record.syncNote ?? '',
      ]
        .join('\n')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [timeFilteredRecords, statusFilter, keyword])

  const groupedMonths = useMemo(() => {
    const groups: Array<{
      label: string
      items: ProductionLogRecord[]
      totalWeight: number
    }> = []
    const indexMap = new Map<string, number>()

    for (const record of filteredRecords) {
      const label = formatMonthGroupLabel(record.date)
      const existingIdx = indexMap.get(label)
      if (existingIdx === undefined) {
        indexMap.set(label, groups.length)
        groups.push({
          label,
          items: [record],
          totalWeight: Number.isFinite(record.w) ? record.w : 0,
        })
      } else {
        const group = groups[existingIdx]
        group.items.push(record)
        group.totalWeight += Number.isFinite(record.w) ? record.w : 0
      }
    }

    return groups
  }, [filteredRecords])

  if (loading && records.length === 0 && !error) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="records-skeleton">
        <div className="flex shrink-0 items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Skeleton className="h-8 w-44 rounded-md" />
            <Skeleton className="h-8 w-36 rounded-md" />
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="h-8 w-52 rounded-md" />
            <Skeleton className="size-8 rounded-md" />
          </div>
        </div>
        <div className="flex-1 overflow-hidden rounded-xl border border-border bg-surface-group p-3">
          <div className="space-y-2.5">
            <Skeleton className="h-8 w-full rounded-md" />
            <Skeleton className="h-10 w-full rounded-md" />
            <Skeleton className="h-10 w-full rounded-md" />
            <Skeleton className="h-10 w-full rounded-md" />
            <Skeleton className="h-10 w-full rounded-md" />
            <Skeleton className="h-10 w-full rounded-md" />
          </div>
        </div>
      </div>
    )
  }

  if (error && records.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center rounded-xl border border-border bg-surface-group p-6">
        <div className="w-full max-w-md space-y-3 text-center">
          <Alert variant="destructive" role="alert" className="text-left">
            <AlertCircle className="size-4" aria-hidden="true" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
          <Button type="button" variant="outline" size="sm" onClick={onRefresh}>
            重试加载
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {error && (
        <Alert variant="destructive" role="alert" className="shrink-0">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>{error}</span>
            <Button type="button" variant="outline" size="sm" className="h-7 shrink-0" onClick={onRefresh}>
              重试加载
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Tabs
            value={timeFilter}
            onValueChange={(value) => setTimeFilter(value as RecordsTimeFilter)}
          >
            <TabsList className="h-8" aria-label="时间范围筛选">
              <TabsTrigger value="all" className="h-7 px-2.5 text-xs">
                全部时间
              </TabsTrigger>
              <TabsTrigger value="month" className="h-7 px-2.5 text-xs">
                本月
              </TabsTrigger>
              <TabsTrigger value="7d" className="h-7 px-2.5 text-xs">
                近7天
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <Tabs
            value={statusFilter}
            onValueChange={(value) => setStatusFilter(value as RecordsStatusFilter)}
          >
            <TabsList className="h-8" aria-label="同步状态筛选">
              <TabsTrigger value="all" className="h-7 px-2.5 text-xs">
                全部状态
              </TabsTrigger>
              <TabsTrigger value="abnormal" className="h-7 px-2.5 text-xs tabular-nums">
                异常 {abnormalCount}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative w-56">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜索项目、日期或说明…"
              aria-label="搜索生产记录"
              className="h-8 border-border bg-input pr-7 pl-8 text-xs"
            />
            {keyword && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setKeyword('')}
                className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:shadow-[var(--hig-focus-ring)]"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="刷新记录"
            disabled={loading}
            onClick={onRefresh}
            className="size-8 shrink-0"
          >
            <RefreshCw className={cn('size-4', loading && 'animate-spin')} aria-hidden="true" />
          </Button>
        </div>
      </div>

      {filteredRecords.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-border bg-surface-group px-6 py-12 text-center">
          <div className="flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <FileText className="size-5" aria-hidden="true" />
          </div>
          <p className="text-sm text-muted-foreground">
            {records.length === 0
              ? '暂无已提交的生产记录'
              : '没有符合当前筛选条件的记录'}
          </p>
          {records.length === 0 && onGoToEntry && (
            <Button type="button" variant="outline" size="sm" onClick={onGoToEntry}>
              前往录入
            </Button>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto overscroll-contain rounded-xl border border-border bg-surface-group">
          <table className="w-full min-w-[820px] table-fixed border-collapse text-sm">
            <colgroup>
              <col className="w-[17%]" />
              <col className="w-[33%]" />
              <col className="w-[10%]" />
              <col className="w-[13%]" />
              <col className="w-[10%]" />
              <col className="w-[14%]" />
              <col className="w-[3%]" />
            </colgroup>
            <thead className="sticky top-0 z-10 border-b border-border bg-surface-control text-xs font-medium text-muted-foreground">
              <tr>
                <th className="h-9 px-3 text-left font-medium whitespace-nowrap">记录</th>
                <th className="h-9 px-2 text-left font-medium whitespace-nowrap">项目</th>
                <th className="h-9 px-2 text-right font-medium whitespace-nowrap">张数</th>
                <th className="h-9 px-2 text-right font-medium whitespace-nowrap">重量(吨)</th>
                <th className="h-9 pr-2 pl-5 text-left font-medium whitespace-nowrap">排班</th>
                <th className="h-9 px-2 text-left font-medium whitespace-nowrap">同步状态</th>
                <th className="h-9 pr-2 text-right font-medium">
                  <span className="sr-only">详情</span>
                </th>
              </tr>
            </thead>
            {groupedMonths.map((group) => (
              <tbody key={group.label}>
                <tr className="h-8 border-b border-border bg-muted/45 text-xs">
                  <td colSpan={7} className="px-3 py-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground">{group.label}</span>
                      <span className="text-muted-foreground tabular-nums">
                        {group.items.length} 条 · 合计 {group.totalWeight.toFixed(2)} 吨
                      </span>
                    </div>
                  </td>
                </tr>
                {group.items.map((record) => {
                  const isSelected = selectedRecordId === record.recordId
                  const isSyncing = syncingRecordIds.has(record.recordId)
                  const projectLabel = record.proj.trim()
                  const primaryLabel = (record.primaryTitle || record.date || '').trim()

                  return (
                    <tr
                      key={record.recordId}
                      tabIndex={0}
                      aria-label={`查看 ${primaryLabel || '未标注日期'} ${projectLabel || '未指定项目'} 详情`}
                      onClick={() => onSelectRecord(record)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          onSelectRecord(record)
                        }
                      }}
                      className={cn(
                        'h-10 cursor-pointer border-b border-border/70 outline-none transition-colors last:border-b-0 hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:shadow-[var(--hig-focus-ring-inset)]',
                        isSelected && 'bg-primary/8',
                      )}
                    >
                      <td className="px-3 py-2 whitespace-nowrap text-foreground tabular-nums">
                        {primaryLabel || '—'}
                      </td>
                      <td className="min-w-0 px-2 py-2">
                        {projectLabel ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <div className="w-full truncate text-foreground">
                                {projectLabel}
                              </div>
                            </TooltipTrigger>
                            <TooltipContent side="bottom" align="start">
                              {projectLabel}
                            </TooltipContent>
                          </Tooltip>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right whitespace-nowrap text-foreground tabular-nums">
                        {record.n}
                      </td>
                      <td className="px-2 py-2 text-right whitespace-nowrap text-foreground tabular-nums">
                        {record.w.toFixed(2)}
                      </td>
                      <td className="py-2 pr-2 pl-5 whitespace-nowrap text-muted-foreground">
                        {record.shift || '—'}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap">
                        {renderRecordSyncStatusBadge(record.syncStatus, isSyncing)}
                      </td>
                      <td className="py-2 pr-2 text-right">
                        <ChevronRight className="inline-block size-4 text-muted-foreground" aria-hidden="true" />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </div>
  )
}
