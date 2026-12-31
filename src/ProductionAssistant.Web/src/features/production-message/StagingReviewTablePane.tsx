import { useMemo, useRef, useState } from 'react'
import { AlertTriangle, Ban, Loader2, Plus, RotateCcw, Copy, Trash2, ArrowDownRight } from 'lucide-react'
import { cn } from '../../components/layout/utils'
import { Button } from '../../components/ui/button'
import { Checkbox } from '../../components/ui/checkbox'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '../../components/ui/context-menu'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select'
import { Skeleton } from '../../components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs'
import { resolveAliasRawCandidate } from './lexicon-helpers'
import { ProjectComboboxCell } from './ProjectComboboxCell'
import type { WorkbenchFilterMode } from './RawMessageEditorPane'
import {
  SHIFT_OPTIONS,
  type EditableFieldKey,
  type ProductionMsgConfig,
  type ProjectOption,
  type StagingRow,
} from './types'
import { EDITABLE_FIELD_KEYS, getRowDiagnostics, isRowReady } from './validation'

export interface StagingReviewTablePaneProps {
  rows: StagingRow[]
  projects: ProjectOption[]
  projectsLoading: boolean
  projectsPending?: boolean
  projectLoadError?: string
  projectLinkIssue?: string | null
  config: ProductionMsgConfig
  filterMode: WorkbenchFilterMode
  onFilterModeChange: (mode: WorkbenchFilterMode) => void
  focusedRowId: string | null
  focusedField: EditableFieldKey | null
  hoveredRowId: string | null
  onFocusCell: (rowId: string | null, field: EditableFieldKey | null) => void
  onHoverRow: (rowId: string | null) => void
  onUpdateField: (rowId: string, key: EditableFieldKey, value: string, extra?: Partial<StagingRow>) => void
  onSelectProject?: (
    rowId: string,
    project: ProjectOption,
    options?: { rememberAlias: boolean; rawQuery?: string },
  ) => void
  onAddStopword?: (rawText: string) => void
  onToggleSelectRow: (rowId: string, selected: boolean) => void
  onToggleSelectAll: (selected: boolean) => void
  onAddManualRow: () => StagingRow
  onReparseRow: (rowId: string) => void
  onCopyRowSource: (row: StagingRow) => void
  onDeleteRow: (rowId: string) => void
  onOpenConfig: () => void
  onRetryProjects?: () => void
  onSubmitReadyRows: (readyRows: StagingRow[]) => void
  submitting?: boolean
}

const SHIFT_SET = new Set<string>(SHIFT_OPTIONS)
const VISIBLE_FIELD_KEYS: readonly EditableFieldKey[] = ['date', 'proj', 'n', 'w', 'shift']

export function StagingReviewTablePane({
  rows,
  projects,
  projectsLoading,
  projectsPending,
  projectLoadError,
  projectLinkIssue,
  config,
  filterMode,
  onFilterModeChange,
  focusedRowId,
  hoveredRowId,
  onFocusCell,
  onHoverRow,
  onUpdateField,
  onSelectProject,
  onAddStopword,
  onToggleSelectRow,
  onToggleSelectAll,
  onAddManualRow,
  onReparseRow,
  onCopyRowSource,
  onDeleteRow,
  onOpenConfig,
  onRetryProjects,
  onSubmitReadyRows,
  submitting = false,
}: StagingReviewTablePaneProps) {
  const [multiSelect, setMultiSelect] = useState(false)
  const [tableHovered, setTableHovered] = useState(false)
  const tableContainerRef = useRef<HTMLDivElement | null>(null)
  const errorCursorRef = useRef(-1)

  const isProjectsPending = projectsPending ?? projectsLoading

  const rowDiagnostics = useMemo(() => {
    const map = new Map<string, Partial<Record<EditableFieldKey, string>>>()
    const options = { projectsPending: isProjectsPending }
    for (const row of rows) {
      map.set(row.id, getRowDiagnostics(row, projects, options))
    }
    return map
  }, [rows, projects, isProjectsPending])

  const readyCount = useMemo(
    () => rows.filter((row) => isRowReady(row, projects, { projectsPending: isProjectsPending })).length,
    [rows, projects, isProjectsPending],
  )
  const errorCount = rows.length - readyCount

  const visibleRows = useMemo(() => {
    if (filterMode === 'all') return rows
    const options = { projectsPending: isProjectsPending }
    if (filterMode === 'error') return rows.filter((row) => !isRowReady(row, projects, options))
    return rows.filter((row) => isRowReady(row, projects, options))
  }, [rows, filterMode, projects, isProjectsPending])

  const selectedRows = useMemo(() => rows.filter((row) => row.selected), [rows])
  const hasAnySelected = selectedRows.length > 0
  const allVisibleSelected =
    visibleRows.length > 0 && visibleRows.every((row) => row.selected)

  const readyRowsToSubmit = useMemo(() => {
    const pool = hasAnySelected ? selectedRows : rows
    return pool.filter((row) => isRowReady(row, projects, { projectsPending: isProjectsPending }))
  }, [hasAnySelected, selectedRows, rows, projects, isProjectsPending])

  const totalWeight = useMemo(
    () =>
      readyRowsToSubmit.reduce((sum, row) => {
        const val = Number(row.w)
        return sum + (Number.isFinite(val) ? val : 0)
      }, 0),
    [readyRowsToSubmit],
  )

  const focusedRowIndex = useMemo(
    () => rows.findIndex((row) => row.id === focusedRowId),
    [rows, focusedRowId],
  )
  const focusedErrors = focusedRowId ? rowDiagnostics.get(focusedRowId) : undefined
  const focusedErrorMessages = useMemo(
    () =>
      focusedErrors
        ? EDITABLE_FIELD_KEYS.map((key) => focusedErrors[key]).filter(
            (msg): msg is string => Boolean(msg),
          )
        : [],
    [focusedErrors],
  )

  const errorCells = useMemo(() => {
    const list: Array<{ rowId: string; field: EditableFieldKey }> = []
    for (const row of visibleRows) {
      const diag = rowDiagnostics.get(row.id)
      if (!diag) continue
      for (const field of VISIBLE_FIELD_KEYS) {
        if (diag[field]) {
          list.push({ rowId: row.id, field })
        }
      }
    }
    return list
  }, [visibleRows, rowDiagnostics])

  function focusCellElement(rowId: string, field: EditableFieldKey) {
    onFocusCell(rowId, field)
    window.requestAnimationFrame(() => {
      const el = tableContainerRef.current?.querySelector<HTMLElement>(
        `[data-cell-key="${rowId}:${field}"]`,
      )
      el?.focus()
    })
  }

  function handleNextError() {
    if (errorCells.length === 0) return
    errorCursorRef.current = (errorCursorRef.current + 1) % errorCells.length
    const target = errorCells[errorCursorRef.current]
    focusCellElement(target.rowId, target.field)
  }

  function handleAddRow() {
    const created = onAddManualRow()
    focusCellElement(created.id, 'date')
  }

  function handleSubmit() {
    if (isProjectsPending || readyRowsToSubmit.length === 0 || submitting) return
    onSubmitReadyRows(readyRowsToSubmit)
  }

  const showSelectColumnControl = multiSelect || hasAnySelected

  return (
    <section
      aria-label="结构化核对表"
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault()
          handleSubmit()
        }
      }}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface-group"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
        <Tabs
          value={filterMode}
          onValueChange={(value) => onFilterModeChange(value as WorkbenchFilterMode)}
        >
          <TabsList className="h-[30px]" aria-label="核对行状态筛选">
            <TabsTrigger value="all" className="h-[26px] px-2.5 text-xs tabular-nums">
              全部 {rows.length}
            </TabsTrigger>
            <TabsTrigger value="error" className="h-[26px] px-2.5 text-xs tabular-nums">
              异常{' '}
              <span className={cn(errorCount > 0 && 'font-semibold text-warn-text')}>
                {errorCount}
              </span>
            </TabsTrigger>
            <TabsTrigger value="ready" className="h-[26px] px-2.5 text-xs tabular-nums">
              就绪 {readyCount}
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2.5 text-xs"
            disabled={errorCells.length === 0}
            onClick={handleNextError}
          >
            <ArrowDownRight className="size-3.5" aria-hidden="true" />
            <span>下一处异常</span>
          </Button>
          <Button
            type="button"
            variant={multiSelect ? 'secondary' : 'outline'}
            size="sm"
            className="h-7 px-2.5 text-xs"
            aria-pressed={multiSelect}
            onClick={() => setMultiSelect((prev) => !prev)}
          >
            多选
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2.5 text-xs"
            onClick={handleAddRow}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <span>添加行</span>
          </Button>
        </div>
      </div>

      {projectLoadError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-3.5 py-2 text-xs text-danger-text"
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{projectLoadError}</span>
          </span>
          {onRetryProjects && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 shrink-0 px-2 text-xs"
              onClick={onRetryProjects}
            >
              重试
            </Button>
          )}
        </div>
      ) : (
        !projectLinkIssue ? null : (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/30 bg-warning/12 px-3.5 py-2 text-xs text-warn-text"
          >
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{projectLinkIssue}</span>
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 shrink-0 px-2 text-xs"
              onClick={onOpenConfig}
            >
              前往配置
            </Button>
          </div>
        )
      )}

      <div
        ref={tableContainerRef}
        onMouseEnter={() => setTableHovered(true)}
        onMouseLeave={() => {
          setTableHovered(false)
          onHoverRow(null)
        }}
        className="min-h-0 flex-1 overflow-auto overscroll-contain bg-background"
      >
        <table className="w-full min-w-[580px] table-fixed border-collapse text-[13px]">
          <colgroup>
            <col className="w-[6%]" />
            <col className="w-[18%]" />
            <col className="w-[42%]" />
            <col className="w-[10%]" />
            <col className="w-[12%]" />
            <col className="w-[12%]" />
          </colgroup>
          <thead className="sticky top-0 z-10 border-b border-border bg-surface-group text-xs text-muted-foreground">
            <tr className="h-8">
              <th className="px-2 text-center font-medium">
                {showSelectColumnControl || tableHovered ? (
                  <div className="flex items-center justify-center">
                    <Checkbox
                      aria-label="全选可见行"
                      checked={allVisibleSelected}
                      disabled={visibleRows.length === 0}
                      onCheckedChange={(checked) => onToggleSelectAll(checked === true)}
                    />
                  </div>
                ) : (
                  <span>#</span>
                )}
              </th>
              <th className="px-2 text-left font-medium whitespace-nowrap">日期</th>
              <th className="px-2 text-left font-medium whitespace-nowrap">项目</th>
              <th className="px-2 text-right font-medium whitespace-nowrap">张数</th>
              <th className="px-2 text-right font-medium whitespace-nowrap">重量(吨)</th>
              <th className="px-2 text-left font-medium whitespace-nowrap">排班</th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-12 text-center text-xs text-muted-foreground">
                  {rows.length === 0
                    ? '在左侧粘贴或输入生产消息后，解析结果将实时显示在这里'
                    : '当前筛选条件下没有匹配记录'}
                </td>
              </tr>
            ) : (
              visibleRows.map((row, idx) => {
                const diag = rowDiagnostics.get(row.id) ?? {}
                const showCheckbox =
                  showSelectColumnControl || hoveredRowId === row.id
                const isFocusedRow = focusedRowId === row.id
                const shiftValue = SHIFT_SET.has(row.shift) ? row.shift : ''
                const rawQuery = resolveAliasRawCandidate(row) ?? undefined
                const ignorableResiduals =
                  onAddStopword && row.residualSpans
                    ? row.residualSpans
                        .filter((span) => !(row.matchConfidence === 'auto' && row.rawQueries?.proj === span.raw))
                        .slice(0, 3)
                    : []

                return (
                  <ContextMenu key={row.id}>
                    <ContextMenuTrigger asChild>
                      <tr
                        data-row-id={row.id}
                        onMouseEnter={() => onHoverRow(row.id)}
                        className={cn(
                          'h-[40px] border-b border-border/80 transition-colors hover:bg-surface-hover',
                          isFocusedRow && 'bg-primary/5',
                          row.selected && 'bg-primary/8',
                        )}
                      >
                        <td className="px-2 text-center">
                          {showCheckbox ? (
                            <div className="flex items-center justify-center">
                              <Checkbox
                                aria-label={`选择第 ${idx + 1} 行`}
                                checked={row.selected}
                                onCheckedChange={(checked) =>
                                  onToggleSelectRow(row.id, checked === true)
                                }
                              />
                            </div>
                          ) : (
                            <span className="text-muted-foreground tabular-nums">
                              {String(idx + 1).padStart(2, '0')}
                            </span>
                          )}
                        </td>

                        <td className="px-1">
                          <input
                            type="text"
                            aria-label="日期"
                            data-cell-key={`${row.id}:date`}
                            value={row.date}
                            placeholder="YYYY-MM-DD"
                            aria-invalid={Boolean(diag.date) || undefined}
                            title={diag.date}
                            onFocus={() => onFocusCell(row.id, 'date')}
                            onChange={(event) =>
                              onUpdateField(row.id, 'date', event.target.value)
                            }
                            className={cn(
                              'h-7 w-full rounded-md border bg-transparent px-1.5 text-[13px] tabular-nums outline-none transition-[border-color,box-shadow] focus-visible:border-[var(--hig-focus-border-input)] focus-visible:bg-input focus-visible:shadow-[var(--hig-focus-ring-input)]',
                              diag.date
                                ? 'border-warning/60 bg-warning/12 text-warn-text'
                                : 'border-transparent hover:border-border',
                            )}
                          />
                        </td>

                        <td className="min-w-0 max-w-0 overflow-hidden px-1">
                          <ProjectComboboxCell
                            rowId={row.id}
                            value={row.proj}
                            projId={row.projId}
                            projects={projects}
                            candidateProjectIds={row.candidateProjectIds}
                            matchConfidence={row.matchConfidence}
                            matchedBy={row.matchedBy?.proj}
                            rawQuery={rawQuery}
                            skipAliasMemory={row.skipAliasMemory}
                            error={diag.proj}
                            onFocusCell={() => onFocusCell(row.id, 'proj')}
                            onSelectProject={(project, options) => {
                              if (onSelectProject) {
                                onSelectProject(row.id, project, options)
                              } else {
                                onUpdateField(row.id, 'proj', project.name, {
                                  projId: project.id,
                                  matchConfidence: 'manual',
                                  candidateProjectIds: undefined,
                                })
                              }
                            }}
                          />
                        </td>

                        <td className="px-1">
                          <input
                            type="text"
                            inputMode="numeric"
                            aria-label="张数"
                            data-cell-key={`${row.id}:n`}
                            value={row.n}
                            placeholder="0"
                            aria-invalid={Boolean(diag.n) || undefined}
                            title={diag.n}
                            onFocus={() => onFocusCell(row.id, 'n')}
                            onChange={(event) =>
                              onUpdateField(row.id, 'n', event.target.value)
                            }
                            className={cn(
                              'h-7 w-full rounded-md border bg-transparent px-1.5 text-right text-[13px] tabular-nums outline-none transition-[border-color,box-shadow] focus-visible:border-[var(--hig-focus-border-input)] focus-visible:bg-input focus-visible:shadow-[var(--hig-focus-ring-input)]',
                              diag.n
                                ? 'border-warning/60 bg-warning/12 text-warn-text'
                                : 'border-transparent hover:border-border',
                            )}
                          />
                        </td>

                        <td className="px-1">
                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label="重量"
                            data-cell-key={`${row.id}:w`}
                            value={row.w}
                            placeholder="0.00"
                            aria-invalid={Boolean(diag.w) || undefined}
                            title={diag.w}
                            onFocus={() => onFocusCell(row.id, 'w')}
                            onChange={(event) =>
                              onUpdateField(row.id, 'w', event.target.value)
                            }
                            className={cn(
                              'h-7 w-full rounded-md border bg-transparent px-1.5 text-right text-[13px] tabular-nums outline-none transition-[border-color,box-shadow] focus-visible:border-[var(--hig-focus-border-input)] focus-visible:bg-input focus-visible:shadow-[var(--hig-focus-ring-input)]',
                              diag.w
                                ? 'border-warning/60 bg-warning/12 text-warn-text'
                                : 'border-transparent hover:border-border',
                            )}
                          />
                        </td>

                        <td className="px-1">
                          <Select
                            value={shiftValue}
                            onValueChange={(value) => onUpdateField(row.id, 'shift', value)}
                          >
                            <SelectTrigger
                              size="sm"
                              aria-label="排班"
                              aria-invalid={Boolean(diag.shift) || undefined}
                              title={diag.shift}
                              data-cell-key={`${row.id}:shift`}
                              onFocus={() => onFocusCell(row.id, 'shift')}
                              className={cn(
                                'h-7 w-full gap-1 rounded-md px-2 text-[13px] shadow-none data-[size=sm]:h-7',
                                diag.shift
                                  ? 'border-warning/60 bg-warning/12 text-warn-text'
                                  : 'border-transparent bg-transparent hover:border-border hover:bg-input',
                              )}
                            >
                              <SelectValue placeholder="排班" />
                            </SelectTrigger>
                            <SelectContent position="popper">
                              {SHIFT_OPTIONS.map((option) => (
                                <SelectItem key={option} value={option} className="text-[13px]">
                                  {option}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </td>
                      </tr>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <ContextMenuItem
                        disabled={row.manual}
                        onSelect={() => onReparseRow(row.id)}
                      >
                        <RotateCcw className="size-3.5" aria-hidden="true" />
                        <span>重新解析此行</span>
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={!row.src}
                        onSelect={() => onCopyRowSource(row)}
                      >
                        <Copy className="size-3.5" aria-hidden="true" />
                        <span>复制原始消息</span>
                      </ContextMenuItem>
                      {ignorableResiduals.length > 0 && (
                        <>
                          <ContextMenuSeparator />
                          {ignorableResiduals.map((span) => (
                            <ContextMenuItem
                              key={`${span.s}-${span.e}-${span.raw}`}
                              onSelect={() => onAddStopword?.(span.raw)}
                            >
                              <Ban className="size-3.5" aria-hidden="true" />
                              <span>将「{span.raw}」设为忽略词</span>
                            </ContextMenuItem>
                          ))}
                        </>
                      )}
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        variant="destructive"
                        onSelect={() => onDeleteRow(row.id)}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        <span>删除此行</span>
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      {focusedErrorMessages.length > 0 && (
        <div
          role="status"
          aria-label="当前行校验提示"
          className="flex items-center gap-2 border-t border-warning/30 bg-warning/12 px-3.5 py-1.5 text-xs text-warn-text tabular-nums"
        >
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">
            第 {String(Math.max(1, focusedRowIndex + 1)).padStart(2, '0')} 行：
            {focusedErrorMessages.join(' · ')}
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface-group px-3.5 py-2.5">
        <div className="min-w-0 flex-1 text-xs text-muted-foreground tabular-nums">
          {projectsLoading ? (
            <Skeleton className="h-4 w-48" aria-label="正在加载项目主表" />
          ) : (
            <span>
              共 <strong className="font-semibold text-foreground">{readyRowsToSubmit.length}</strong> 条就绪 · 合计{' '}
              <strong className="font-semibold text-foreground">{totalWeight.toFixed(2)}</strong> 吨
              {errorCount > 0 && (
                <span className="ml-2 text-warn-text">
                  （另有 {errorCount} 条异常将保留在暂存区）
                </span>
              )}
            </span>
          )}
        </div>
        <Button
          type="button"
          size="sm"
          className="h-8 px-3.5 text-xs"
          disabled={isProjectsPending || readyRowsToSubmit.length === 0 || submitting}
          onClick={handleSubmit}
        >
          {submitting && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
          <span>
            {submitting
              ? '正在写入…'
              : config.autoSyncFineReport
                ? `写入并同步 ${readyRowsToSubmit.length} 条`
                : `仅写入 ${readyRowsToSubmit.length} 条`}
          </span>
        </Button>
      </div>
    </section>
  )
}
