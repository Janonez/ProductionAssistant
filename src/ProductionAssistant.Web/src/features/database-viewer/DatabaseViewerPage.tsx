import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowUpRight, Calendar as CalendarIcon, Database, ExternalLink, RefreshCw, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { PageShell } from '../../components/layout/PageShell'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card, CardContent } from '../../components/ui/card'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../../components/ui/empty'
import { Input } from '../../components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs'
import { TableDateRangePicker, type DateRangeValue } from '../data-sources/TableDateRangePicker'
import {
  getDataCatalog,
  getRelativeDateString,
  getTodayDateString,
  listDataConnections,
  openDataConnection,
  quickLookupData,
} from '../data-sources/api'
import type {
  DataCatalog,
  DataTableSchema,
  QuickLookupMode,
  QuickLookupResult,
} from '../data-sources/types'
import { RecordLookupCard } from './RecordLookupCard'

const DEFAULT_CONNECTION_ID = 'teable-default'
const ALL_TABLES_VALUE = '__all__'
const RECENT_QUERIES_KEY = 'pa.data-lookup.recent.v1'
const MAX_RECENT_QUERIES = 6

type RecentQueryItem = {
  id: string
  mode: QuickLookupMode
  keyword?: string
  startDate?: string
  endDate?: string
  tableId: string
  label: string
}

type CatalogTableOption = {
  namespaceName: string
  table: DataTableSchema
  hasDateField: boolean
}

function readRecentQueries(): RecentQueryItem[] {
  try {
    const raw = localStorage.getItem(RECENT_QUERIES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.slice(0, MAX_RECENT_QUERIES) : []
  } catch {
    return []
  }
}

function writeRecentQueries(items: RecentQueryItem[]) {
  try {
    localStorage.setItem(RECENT_QUERIES_KEY, JSON.stringify(items.slice(0, MAX_RECENT_QUERIES)))
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

function buildRecentLabel(
  mode: QuickLookupMode,
  tableLabel: string | undefined,
  keyword?: string,
  startDate?: string,
  endDate?: string,
): string {
  const scopeSuffix = tableLabel ? ` · ${tableLabel}` : ''
  if (mode === 'keyword') {
    return `${keyword ?? ''}${scopeSuffix}`
  }
  const dateText = startDate && endDate && startDate !== endDate
    ? `${startDate} 至 ${endDate}`
    : (startDate || endDate || '')
  return `${dateText}${scopeSuffix}`
}

export function DatabaseViewerPage({ openSettings }: { openSettings?: () => void }) {
  const [mode, setMode] = useState<QuickLookupMode>('keyword')
  const [keyword, setKeyword] = useState('')
  const [keywordTableId, setKeywordTableId] = useState(ALL_TABLES_VALUE)
  const [dateRange, setDateRange] = useState<DateRangeValue>(() => {
    const today = getTodayDateString()
    return { startDate: today, endDate: today }
  })
  const [dateTableId, setDateTableId] = useState(ALL_TABLES_VALUE)

  const [catalog, setCatalog] = useState<DataCatalog | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogError, setCatalogError] = useState('')
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [connectionEndpoint, setConnectionEndpoint] = useState('')

  const [querying, setQuerying] = useState(false)
  const [openingExternal, setOpeningExternal] = useState(false)
  const [queryError, setQueryError] = useState('')
  const [result, setResult] = useState<QuickLookupResult | null>(null)
  const [globalShowEmpty, setGlobalShowEmpty] = useState(false)
  const [recentQueries, setRecentQueries] = useState<RecentQueryItem[]>(readRecentQueries)

  const latestLookupSeq = useRef(0)

  const tableOptions = useMemo<CatalogTableOption[]>(() => {
    if (!Array.isArray(catalog?.namespaces)) return []
    return catalog.namespaces.flatMap(ns =>
      (ns.tables ?? []).map(table => ({
        namespaceName: ns.displayName,
        table,
        hasDateField: (table.fields ?? []).some(field => field.isDate),
      })),
    )
  }, [catalog])

  const dateTableOptions = useMemo(
    () => tableOptions.filter(item => item.hasDateField),
    [tableOptions],
  )

  const tableNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of tableOptions) {
      map.set(item.table.tableId, item.table.displayName)
    }
    return map
  }, [tableOptions])

  async function refreshCatalogState() {
    setCatalogLoading(true)
    setCatalogError('')
    try {
      const [connOutcome, catalogOutcome] = await Promise.allSettled([
        listDataConnections(),
        getDataCatalog(DEFAULT_CONNECTION_ID),
      ])

      let isConfigured = true
      if (connOutcome.status === 'fulfilled') {
        const list = connOutcome.value?.connections ?? []
        const defaultConn = list.find(item => item.connectionId === DEFAULT_CONNECTION_ID) ?? list[0]
        if (defaultConn) {
          isConfigured = defaultConn.configured
          setConnectionEndpoint(defaultConn.endpoint || '')
        }
      }
      setConfigured(isConfigured)

      if (!isConfigured) {
        setCatalog(null)
        setCatalogError('')
        return
      }

      if (catalogOutcome.status === 'fulfilled') {
        if (Array.isArray(catalogOutcome.value?.namespaces)) {
          setCatalog(catalogOutcome.value)
        }
      } else {
        setCatalogError(
          catalogOutcome.reason instanceof Error
            ? catalogOutcome.reason.message
            : '读取数据表目录失败，可尝试直接查询或刷新重试。',
        )
      }
    } finally {
      setCatalogLoading(false)
    }
  }

  useEffect(() => {
    void refreshCatalogState()
    const handleSettingsUpdated = () => {
      void refreshCatalogState()
    }
    window.addEventListener('production-settings-updated', handleSettingsUpdated)
    return () => window.removeEventListener('production-settings-updated', handleSettingsUpdated)
  }, [])

  function recordRecentQuery(entry: Omit<RecentQueryItem, 'id'>) {
    const id = `${entry.mode}:${entry.tableId}:${entry.keyword ?? ''}:${entry.startDate ?? ''}:${entry.endDate ?? ''}`
    const next = [{ ...entry, id }, ...recentQueries.filter(item => item.id !== id)].slice(0, MAX_RECENT_QUERIES)
    setRecentQueries(next)
    writeRecentQueries(next)
  }

  async function executeLookup(params: {
    mode: QuickLookupMode
    keyword?: string
    startDate?: string
    endDate?: string
    tableId?: string
  }) {
    const targetMode = params.mode
    const trimmedKeyword = (params.keyword ?? '').trim()
    const resolvedTableId = params.tableId && params.tableId !== ALL_TABLES_VALUE ? params.tableId : ''

    if (targetMode === 'keyword' && !trimmedKeyword) {
      setQueryError('请输入要查询的关键词（如项目名、编号、物料等）。')
      return
    }
    if (targetMode === 'date' && !params.startDate && !params.endDate) {
      setQueryError('请选择要查询的日期。')
      return
    }

    const requestSeq = ++latestLookupSeq.current
    setQuerying(true)
    setQueryError('')

    try {
      const response = await quickLookupData({
        connectionId: DEFAULT_CONNECTION_ID,
        mode: targetMode,
        keyword: targetMode === 'keyword' ? trimmedKeyword : undefined,
        startDate: targetMode === 'date' ? (params.startDate || params.endDate) : undefined,
        endDate: targetMode === 'date' ? (params.endDate || params.startDate) : undefined,
        tableId: resolvedTableId || undefined,
      })

      if (requestSeq !== latestLookupSeq.current) return
      setResult(response)

      const label = buildRecentLabel(
        targetMode,
        resolvedTableId ? tableNameById.get(resolvedTableId) : undefined,
        trimmedKeyword,
        params.startDate,
        params.endDate,
      )
      recordRecentQuery({
        mode: targetMode,
        keyword: targetMode === 'keyword' ? trimmedKeyword : undefined,
        startDate: targetMode === 'date' ? (params.startDate || params.endDate) : undefined,
        endDate: targetMode === 'date' ? (params.endDate || params.startDate) : undefined,
        tableId: resolvedTableId || ALL_TABLES_VALUE,
        label,
      })
    } catch (reason) {
      if (requestSeq !== latestLookupSeq.current) return
      setQueryError(reason instanceof Error ? reason.message : '数据查询失败，请稍后重试。')
    } finally {
      if (requestSeq === latestLookupSeq.current) {
        setQuerying(false)
      }
    }
  }

  function handleQuickDatePreset(offsetDays: number) {
    const targetDate = getRelativeDateString(offsetDays)
    const nextRange = { startDate: targetDate, endDate: targetDate }
    setMode('date')
    setDateRange(nextRange)
    void executeLookup({
      mode: 'date',
      startDate: targetDate,
      endDate: targetDate,
      tableId: dateTableId,
    })
  }

  function handleRecentClick(item: RecentQueryItem) {
    setMode(item.mode)
    if (item.mode === 'keyword') {
      setKeyword(item.keyword ?? '')
      setKeywordTableId(item.tableId || ALL_TABLES_VALUE)
      void executeLookup({
        mode: 'keyword',
        keyword: item.keyword ?? '',
        tableId: item.tableId,
      })
      return
    }

    const nextRange = { startDate: item.startDate, endDate: item.endDate ?? item.startDate }
    setDateRange(nextRange)
    setDateTableId(item.tableId || ALL_TABLES_VALUE)
    void executeLookup({
      mode: 'date',
      startDate: nextRange.startDate,
      endDate: nextRange.endDate,
      tableId: item.tableId,
    })
  }

  const teableExternalUrl = /^https?:\/\//i.test(connectionEndpoint) ? connectionEndpoint : ''

  async function handleOpenTeable() {
    if (!teableExternalUrl || openingExternal) return
    setOpeningExternal(true)
    try {
      await openDataConnection(DEFAULT_CONNECTION_ID)
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '无法在浏览器中打开 Teable。'
      toast.error(message)
      setQueryError(message)
    } finally {
      setOpeningExternal(false)
    }
  }

  return (
    <PageShell data-page="database-viewer" data-shadcn-surface="">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {tableOptions.length > 0 && (
          <Badge variant="secondary" className="font-normal tabular-nums">已接入 {tableOptions.length} 张表</Badge>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={catalogLoading}
          onClick={() => void refreshCatalogState()}
        >
          <RefreshCw className={catalogLoading ? 'size-4 animate-spin' : 'size-4'} />
          <span>{catalogLoading ? '刷新中…' : '刷新目录'}</span>
        </Button>
        {teableExternalUrl && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={openingExternal}
            onClick={() => void handleOpenTeable()}
          >
            <ExternalLink className="size-4" />
            <span>{openingExternal ? '正在打开…' : '打开 Teable'}</span>
          </Button>
        )}
      </div>

      {configured === false ? (
        <Card className="shadow-xs">
          <CardContent className="p-6">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Database />
                </EmptyMedia>
                <EmptyTitle>尚未配置数据源连接</EmptyTitle>
                <EmptyDescription>请先在「设置 → 连接」中配置 Teable 实例地址和 API 令牌，保存后即可快速查询任意表信息。</EmptyDescription>
              </EmptyHeader>
              {openSettings && (
                <EmptyContent>
                  <Button type="button" variant="outline" className="pa-settings-control border-border-strong bg-surface-control" onClick={openSettings}>
                    <span>在设置中管理</span>
                    <ArrowUpRight className="ml-1 size-3.5" aria-hidden="true" />
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card className="py-5 shadow-xs">
            <CardContent className="space-y-4 px-5">
              <Tabs value={mode} onValueChange={value => { if (value === 'keyword' || value === 'date') setMode(value) }}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <TabsList>
                    <TabsTrigger value="keyword">
                      <Search className="size-4" />
                      <span>按关键词查</span>
                    </TabsTrigger>
                    <TabsTrigger value="date">
                      <CalendarIcon className="size-4" />
                      <span>按日期查</span>
                    </TabsTrigger>
                  </TabsList>
                </div>

                <TabsContent value="keyword" className="pt-2">
                  <form
                    className="flex flex-col gap-3 sm:flex-row sm:items-center"
                    onSubmit={event => {
                      event.preventDefault()
                      void executeLookup({ mode: 'keyword', keyword, tableId: keywordTableId })
                    }}
                  >
                    <div className="relative min-w-0 flex-1">
                      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        aria-label="查询关键词"
                        className="pl-9 pr-8"
                        placeholder="输入项目名、编号、物料或关键字，按回车查询…"
                        value={keyword}
                        onChange={event => setKeyword(event.target.value)}
                      />
                      {keyword && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="清空关键词"
                          className="absolute right-1.5 top-1/2 size-6 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                          onClick={() => setKeyword('')}
                        >
                          <X className="size-3.5" />
                        </Button>
                      )}
                    </div>

                    <Select
                      value={keywordTableId}
                      onValueChange={next => {
                        if (!next || next === keywordTableId) return
                        setKeywordTableId(next)
                      }}
                    >
                      <SelectTrigger aria-label="关键词查询范围" className="w-full sm:w-[220px]">
                        <SelectValue placeholder="全部数据表" />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        <SelectItem value={ALL_TABLES_VALUE}>全部数据表</SelectItem>
                        {tableOptions.map(item => (
                          <SelectItem key={item.table.tableId} value={item.table.tableId}>
                            {item.table.displayName}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <Button type="submit" disabled={querying || !keyword.trim()}>
                      <Search className="size-4" />
                      <span>{querying ? '查询中…' : '查询'}</span>
                    </Button>
                  </form>
                </TabsContent>

                <TabsContent value="date" className="pt-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-1.5">
                      <Button type="button" variant="outline" size="sm" disabled={querying} onClick={() => handleQuickDatePreset(0)}>
                        今天
                      </Button>
                      <Button type="button" variant="outline" size="sm" disabled={querying} onClick={() => handleQuickDatePreset(-1)}>
                        昨天
                      </Button>
                    </div>

                    <TableDateRangePicker
                      value={dateRange}
                      onChange={setDateRange}
                      disabled={querying}
                      allowClear={false}
                    />

                    <Select
                      value={dateTableId}
                      onValueChange={next => {
                        if (!next || next === dateTableId) return
                        setDateTableId(next)
                      }}
                    >
                      <SelectTrigger aria-label="按日期查询范围" className="w-full sm:w-[220px]">
                        <SelectValue placeholder="全部含日期的表" />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        <SelectItem value={ALL_TABLES_VALUE}>全部含日期的表</SelectItem>
                        {dateTableOptions.map(item => (
                          <SelectItem key={item.table.tableId} value={item.table.tableId}>
                            {item.table.displayName}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <Button
                      type="button"
                      disabled={querying || (!dateRange.startDate && !dateRange.endDate)}
                      onClick={() =>
                        void executeLookup({
                          mode: 'date',
                          startDate: dateRange.startDate,
                          endDate: dateRange.endDate,
                          tableId: dateTableId,
                        })
                      }
                    >
                      <Search className="size-4" />
                      <span>{querying ? '查询中…' : '查询'}</span>
                    </Button>
                  </div>
                </TabsContent>
              </Tabs>

              {recentQueries.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 border-t border-border/80 pt-3">
                  <span className="text-xs text-muted-foreground">最近查询：</span>
                  {recentQueries.map(item => (
                    <Button
                      key={item.id}
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-7 px-2.5 text-xs font-normal tabular-nums"
                      onClick={() => handleRecentClick(item)}
                    >
                      {item.label}
                    </Button>
                  ))}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs text-muted-foreground"
                    onClick={() => {
                      setRecentQueries([])
                      writeRecentQueries([])
                    }}
                  >
                    清空
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>

          {catalogError && (
            <Alert variant="destructive">
              <AlertCircle className="size-4" />
              <AlertTitle>目录读取提示</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>{catalogError}</span>
                {openSettings && (
                  <Button type="button" variant="outline" size="sm" className="pa-settings-control border-border-strong bg-surface-control text-xs" onClick={openSettings}>
                    <span>在设置中管理</span>
                    <ArrowUpRight className="ml-1 size-3.5" aria-hidden="true" />
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}

          {queryError && (
            <Alert variant="destructive">
              <AlertCircle className="size-4" />
              <AlertTitle>查询失败</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>{queryError}</span>
                {openSettings && (
                  <Button type="button" variant="outline" size="sm" className="pa-settings-control border-border-strong bg-surface-control text-xs" onClick={openSettings}>
                    <span>在设置中管理</span>
                    <ArrowUpRight className="ml-1 size-3.5" aria-hidden="true" />
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}

          {result && result.warnings.length > 0 && (
            <Alert>
              <AlertCircle className="size-4" />
              <AlertTitle>部分数据表未参与本次结果</AlertTitle>
              <AlertDescription>
                {result.warnings.map(w => `${w.tableName}（${w.message}）`).join('；')}
              </AlertDescription>
            </Alert>
          )}

          {result ? (
            result.groups.length === 0 ? (
              <Card className="shadow-xs">
                <CardContent className="p-6">
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <Search />
                      </EmptyMedia>
                      <EmptyTitle>未找到匹配的记录</EmptyTitle>
                      <EmptyDescription>
                        已扫描 {result.scannedTableCount} 张表（耗时 {result.elapsedMilliseconds} ms）。可换个关键词、调整日期或切换查询范围后再试。
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                </CardContent>
              </Card>
            ) : (
              <section className="space-y-4" aria-label="查询结果">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                  <span className="tabular-nums">
                    找到 <strong className="font-semibold text-foreground">{result.matchedRecordCount}</strong> 条记录
                    （来自 {result.matchedTableCount} 张表 · 扫描 {result.scannedTableCount} 张表 · {result.elapsedMilliseconds} ms）
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setGlobalShowEmpty(current => !current)}
                  >
                    {globalShowEmpty ? '隐藏空字段' : '显示空字段'}
                  </Button>
                </div>

                {result.groups.map(group => (
                  <div key={group.tableId} className="space-y-3">
                    {group.truncated && (
                      <p className="text-xs text-muted-foreground">
                        「{group.tableName}」匹配超过 {group.rowCount} 条，仅展示前 {group.rowCount} 条；可细化关键词或限定该表查看更精确结果。
                      </p>
                    )}
                    {group.records.map((record, recordIndex) => (
                      <RecordLookupCard
                        key={`${group.tableId}-${recordIndex}`}
                        tableName={group.tableName}
                        namespaceName={group.namespaceName}
                        columns={group.columns}
                        record={record}
                        index={recordIndex}
                        globalShowEmpty={globalShowEmpty}
                      />
                    ))}
                  </div>
                ))}
              </section>
            )
          ) : (
            !queryError && (
              <Card className="shadow-xs">
                <CardContent className="p-6">
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <Database />
                      </EmptyMedia>
                      <EmptyTitle>快速检索生产与项目信息</EmptyTitle>
                      <EmptyDescription>
                        输入项目名、编号或物料回车即可跨表速查；切到「按日期查」可一键查看今天或昨天的全部业务记录，点击字段或整条卡片即可复制。
                      </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent className="flex-row justify-center gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={() => handleQuickDatePreset(0)}>
                        查今天业务
                      </Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => handleQuickDatePreset(-1)}>
                        查昨天业务
                      </Button>
                    </EmptyContent>
                  </Empty>
                </CardContent>
              </Card>
            )
          )}
        </>
      )}
    </PageShell>
  )
}
