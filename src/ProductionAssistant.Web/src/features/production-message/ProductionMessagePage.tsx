import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Settings } from 'lucide-react'
import { toast } from 'sonner'
import { useLocalData } from '../../app/LocalData'
import { useActiveRouteParams, usePageActive } from '../../components/layout/HeaderActionsContext'
import { PageShell } from '../../components/layout/PageShell'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Button } from '../../components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs'
import { SettingsDeepLinkHint } from '../settings/SettingsDeepLinkHint'
import {
  checkSchema,
  listProductionRecords,
  loadProductionSchemaAndProjects,
  syncIntranetRows,
  writeProductionRows,
} from './api'
import {
  loadProductionDraft,
  loadProductionMsgConfig,
  saveProductionDraft,
} from './draft-storage'
import { resolveProjectCandidates } from './entity-resolution'
import { parseCuttingLine } from './parser'
import { ProductionMessageConfigDialog } from './ProductionMessageConfigDialog'
import {
  ProductionMessageConflictDialog,
  type ConflictRowEntry,
} from './ProductionMessageConflictDialog'
import { ProductionMessageRecordDetailSheet } from './ProductionMessageRecordDetailSheet'
import { ProductionMessageRecordsView } from './ProductionMessageRecordsView'
import { RawMessageEditorPane, type WorkbenchFilterMode } from './RawMessageEditorPane'
import { StagingReviewTablePane } from './StagingReviewTablePane'
import {
  applyProjectResolutionToRows,
  markDirtyField,
  reconcileStagingRows,
  removeRowsFromText,
} from './staging-sync'
import type {
  ConflictFieldKey,
  ConflictResolutionChoice,
  EditableFieldKey,
  ProductionBindingsState,
  ProductionLogRecord,
  ProductionMsgConfig,
  ProductionSchemaCheckResult,
  ProjectOption,
  StagingRow,
} from './types'
import { resolveProjectId } from './validation'

function localDate(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatBackfillMessage(record: ProductionLogRecord): string {
  const raw = record.rawMessage?.trim()
  if (raw) return raw

  const dateMatch = /^\d{4}-(\d{2})-(\d{2})$/.exec(record.date.trim())
  const datePart = dateMatch
    ? `${Number(dateMatch[1])}.${Number(dateMatch[2])}`
    : (record.date.trim() || '今日')
  const shiftPart = record.shift.trim() ? `今日${record.shift.trim()}` : '今日'
  const projPart = record.proj.trim() || '未指定'
  const weightText = Number.isInteger(record.w) ? String(record.w) : String(Number(record.w.toFixed(2)))
  return `${datePart}下料${shiftPart}，计划切割${projPart}项目钢板${record.n}张${weightText}吨`
}

export interface ProductionMessagePageProps {
  serviceReady?: boolean
  onSubmitReadyRows?: (readyRows: StagingRow[]) => void | Promise<void>
}

export default function ProductionMessagePage({
  serviceReady = true,
  onSubmitReadyRows,
}: ProductionMessagePageProps = {}) {
  const local = useLocalData()
  const pageActive = usePageActive()
  const routeParams = useActiveRouteParams()

  const [activeTab, setActiveTab] = useState<'entry' | 'records'>('entry')
  const [configOpen, setConfigOpen] = useState(false)
  const [config, setConfig] = useState<ProductionMsgConfig>(() => loadProductionMsgConfig())

  const [bindings, setBindings] = useState<ProductionBindingsState>()
  const [bindingError, setBindingError] = useState('')
  const [schemaResult, setSchemaResult] = useState<ProductionSchemaCheckResult>()
  const [schemaStatus, setSchemaStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [projects, setProjects] = useState<ProjectOption[]>([])
  const [projectsUpdatedAt, setProjectsUpdatedAt] = useState('')
  const [projectLoadError, setProjectLoadError] = useState('')
  const [projectsLoading, setProjectsLoading] = useState(false)

  const initialDraftRef = useRef(loadProductionDraft())
  const [rawText, setRawText] = useState(() => initialDraftRef.current?.text ?? '')
  const [rows, setRows] = useState<StagingRow[]>(() => initialDraftRef.current?.rows ?? [])
  const [draftSavedAt, setDraftSavedAt] = useState(() => initialDraftRef.current?.updatedAt ?? '')

  const [filterMode, setFilterMode] = useState<WorkbenchFilterMode>('all')
  const [focusedRowId, setFocusedRowId] = useState<string | null>(null)
  const [focusedField, setFocusedField] = useState<EditableFieldKey | null>(null)
  const [hoveredRowId, setHoveredRowId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [conflictEntries, setConflictEntries] = useState<ConflictRowEntry[]>([])
  const [resolvingConflicts, setResolvingConflicts] = useState(false)

  const [records, setRecords] = useState<ProductionLogRecord[]>([])
  const [recordsLoading, setRecordsLoading] = useState(false)
  const [recordsError, setRecordsError] = useState('')
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null)
  const [syncingRecordIds, setSyncingRecordIds] = useState<Set<string>>(() => new Set())
  const recordsLoadedOnceRef = useRef(false)
  const recordsStaleRef = useRef(false)

  const [targetDate, setTargetDate] = useState('')
  const [targetMetric, setTargetMetric] = useState('')
  const lastConsumedNavRef = useRef('')

  const rawTextRef = useRef(rawText)
  rawTextRef.current = rawText
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const parseTimerRef = useRef<number | null>(null)
  const manualSeqRef = useRef(0)

  const projectMap = useMemo(
    () => new Map(projects.map((project) => [project.name.trim(), project])),
    [projects],
  )
  const projectMapRef = useRef(projectMap)
  projectMapRef.current = projectMap

  const projectsRef = useRef(projects)
  projectsRef.current = projects

  const refreshSchemaAndProjects = useCallback(async (includeProjects = true) => {
    if (!serviceReady) return
    setSchemaStatus('loading')
    setProjectsLoading(true)
    try {
      const result = includeProjects
        ? await loadProductionSchemaAndProjects()
        : await checkSchema({ includeProjects: false })
      setSchemaResult(result)
      setSchemaStatus('ready')
      if (result.projectLoadError) {
        setProjectLoadError(result.projectLoadError)
      } else {
        setProjectLoadError('')
      }
      if (Array.isArray(result.projects)) {
        const nextProjects = result.projects
        setProjects(nextProjects)
        setProjectsUpdatedAt(result.projectsUpdatedAt || new Date().toISOString())
        setRows((current) => applyProjectResolutionToRows(current, nextProjects))
      }
    } catch (cause) {
      setSchemaStatus('error')
      setProjectLoadError(errorText(cause))
    } finally {
      setProjectsLoading(false)
    }
  }, [serviceReady])

  const refreshBindings = useCallback(async (force = false) => {
    if (!serviceReady) return
    try {
      const value = await local.read<ProductionBindingsState>('production.getBindings', undefined, force)
      setBindings(value)
      setBindingError('')
    } catch (cause) {
      setBindingError(errorText(cause))
    }
  }, [local, serviceReady])

  const refreshRecords = useCallback(async () => {
    if (!serviceReady) return
    setRecordsLoading(true)
    setRecordsError('')
    try {
      const result = await listProductionRecords()
      setRecords(Array.isArray(result.records) ? result.records : [])
      recordsLoadedOnceRef.current = true
      recordsStaleRef.current = false
    } catch (cause) {
      setRecordsError(errorText(cause))
    } finally {
      setRecordsLoading(false)
    }
  }, [serviceReady])

  useEffect(() => {
    if (!serviceReady || activeTab !== 'records') return
    if (!recordsLoadedOnceRef.current || recordsStaleRef.current) {
      void refreshRecords()
    }
  }, [serviceReady, activeTab, refreshRecords])

  useEffect(() => {
    if (!serviceReady) return
    let active = true
    local
      .read<ProductionBindingsState>('production.getBindings')
      .then((value) => {
        if (!active) return
        setBindings(value)
      })
      .catch((cause) => {
        if (active) setBindingError(errorText(cause))
      })
    return () => {
      active = false
    }
  }, [local, serviceReady])

  useEffect(() => {
    if (!serviceReady || !bindings) return
    void refreshSchemaAndProjects(Boolean(bindings.cutting?.bound))
  }, [serviceReady, bindings, refreshSchemaAndProjects])

  // C1.1c keep-alive parameter handoff: never overwrite uncommitted draft.
  useEffect(() => {
    if (!pageActive || !routeParams.date) return
    const navKey = routeParams.navToken || routeParams.date
    if (lastConsumedNavRef.current === navKey) return
    lastConsumedNavRef.current = navKey
    setActiveTab('entry')
    setTargetDate(routeParams.date)
    setTargetMetric(routeParams.metric || '')
  }, [pageActive, routeParams.date, routeParams.metric, routeParams.navToken])

  // Persist uncommitted draft locally on change.
  useEffect(() => {
    const updatedAt = new Date().toISOString()
    saveProductionDraft({ text: rawText, rows, updatedAt })
    setDraftSavedAt(rawText || rows.length > 0 ? updatedAt : '')
  }, [rawText, rows])

  useEffect(() => () => {
    if (parseTimerRef.current !== null) {
      window.clearTimeout(parseTimerRef.current)
    }
  }, [])

  const runReconcile = useCallback(
    (nextText: string, stripChatHeader: boolean) => {
      setRows((prevRows) =>
        reconcileStagingRows(nextText, prevRows, {
          stripChatHeader,
          projects: projectsRef.current,
        }),
      )
    },
    [],
  )

  function handleTextChange(nextText: string, isComposing: boolean) {
    setRawText(nextText)
    if (parseTimerRef.current !== null) {
      window.clearTimeout(parseTimerRef.current)
      parseTimerRef.current = null
    }
    if (isComposing) return
    parseTimerRef.current = window.setTimeout(() => {
      parseTimerRef.current = null
      runReconcile(nextText, config.stripChatHeader)
    }, 250)
  }

  function handleCompositionCommit(nextText: string) {
    if (parseTimerRef.current !== null) {
      window.clearTimeout(parseTimerRef.current)
      parseTimerRef.current = null
    }
    setRawText(nextText)
    runReconcile(nextText, config.stripChatHeader)
  }

  function handleClearText() {
    if (parseTimerRef.current !== null) {
      window.clearTimeout(parseTimerRef.current)
      parseTimerRef.current = null
    }
    const snapshot = { text: rawTextRef.current, rows: rowsRef.current }
    setRawText('')
    setRows((prev) => prev.filter((row) => row.manual))
    setFocusedRowId(null)
    setFocusedField(null)

    toast('已清空原始消息', {
      duration: 4500,
      action: {
        label: '撤销',
        onClick: () => {
          setRawText(snapshot.text)
          setRows(snapshot.rows)
        },
      },
    })
  }

  function handleConfigChanged(nextConfig: ProductionMsgConfig) {
    setConfig(nextConfig)
    if (nextConfig.stripChatHeader !== config.stripChatHeader) {
      runReconcile(rawTextRef.current, nextConfig.stripChatHeader)
    }
  }

  function handleProjectsRefreshed(items: ProjectOption[]) {
    setProjects(items)
    setRows((current) =>
      current.map((row) => ({
        ...row,
        projId: resolveProjectId(row.proj, items),
      })),
    )
  }

  function handleUpdateField(
    rowId: string,
    key: EditableFieldKey,
    value: string,
    extra?: Partial<StagingRow>,
  ) {
    setRows((current) =>
      current.map((row) => {
        if (row.id !== rowId) return row
        const updated = markDirtyField(row, key, value)
        const nextProjId =
          extra && 'projId' in extra
            ? extra.projId
            : key === 'proj'
              ? resolveProjectId(value, projects)
              : updated.projId
        return {
          ...updated,
          ...extra,
          projId: nextProjId,
        }
      }),
    )
  }

  function handleToggleSelectRow(rowId: string, selected: boolean) {
    setRows((current) =>
      current.map((row) => (row.id === rowId ? { ...row, selected } : row)),
    )
  }

  function handleToggleSelectAll(selected: boolean) {
    setRows((current) =>
      current.map((row) => ({ ...row, selected })),
    )
  }

  function handleAddManualRow(): StagingRow {
    manualSeqRef.current += 1
    const created: StagingRow = {
      id: `pm-manual-${Date.now()}-${manualSeqRef.current}`,
      src: '',
      manual: true,
      selected: false,
      date: targetDate || localDate(),
      biz: '下料',
      shift: '双班',
      proj: '',
      n: '',
      w: '',
      dirtyFields: {},
      spans: {},
    }
    setRows((current) => [...current, created])
    return created
  }

  function handleReparseRow(rowId: string) {
    setRows((current) =>
      current.map((row) => {
        if (row.id !== rowId || row.manual) return row
        const parsed = parseCuttingLine(row.src)
        const resolution = resolveProjectCandidates(parsed.proj, projects)
        const resolvedProj = resolution.status === 'auto' && resolution.matched
          ? resolution.matched.name
          : parsed.proj
        const resolvedProjId = resolution.status === 'auto' && resolution.matched
          ? resolution.matched.id
          : undefined
        const candidateProjectIds = resolution.status === 'ambiguous'
          ? resolution.candidates.map((c) => c.id)
          : undefined
        return {
          ...row,
          date: parsed.date,
          biz: parsed.biz,
          shift: parsed.shift,
          proj: resolvedProj,
          projId: resolvedProjId,
          matchConfidence: resolution.status,
          candidateProjectIds,
          n: parsed.n,
          w: parsed.w,
          dirtyFields: {},
          spans: parsed.spans,
        }
      }),
    )
  }

  async function handleCopyRowSource(row: StagingRow) {
    if (!row.src) return
    try {
      await navigator.clipboard?.writeText(row.src)
    } catch {
      // Ignore clipboard permission errors in non-secure test contexts.
    }
    toast.success('已复制原始消息')
  }

  function handleDeleteRow(rowId: string) {
    const snapshot = { text: rawTextRef.current, rows: rowsRef.current }
    const target = snapshot.rows.find((row) => row.id === rowId)
    if (!target) return

    const remainingRows = snapshot.rows.filter((row) => row.id !== rowId)
    const nextText = target.manual
      ? snapshot.text
      : removeRowsFromText(snapshot.text, [target])

    setRawText(nextText)
    setRows(
      target.manual
        ? remainingRows
        : reconcileStagingRows(nextText, remainingRows, {
            stripChatHeader: config.stripChatHeader,
            projects: projectsRef.current,
          }),
    )

    if (focusedRowId === rowId) {
      setFocusedRowId(null)
      setFocusedField(null)
    }

    toast('已删除该行', {
      duration: 4500,
      action: {
        label: '撤销',
        onClick: () => {
          setRawText(snapshot.text)
          setRows(snapshot.rows)
        },
      },
    })
  }

  async function submitRowsToTeable(
    targetRows: StagingRow[],
    resolutionsByRowId?: Record<string, Partial<Record<ConflictFieldKey, ConflictResolutionChoice>>>,
  ): Promise<boolean> {
    const payload = {
      mode: 'cutting_v2' as const,
      autoSync: config.autoSyncFineReport,
      rows: targetRows.map((row) => ({
        rowId: row.id,
        date: row.date.trim(),
        biz: row.biz.trim() || '下料',
        shift: row.shift.trim(),
        projId: (row.projId ?? '').trim(),
        proj: row.proj.trim(),
        n: Number.parseInt(row.n.trim(), 10),
        w: Number.parseFloat(row.w.trim()),
        rawMessage: row.manual ? null : row.src,
        manual: row.manual,
        conflictResolutions: resolutionsByRowId?.[row.id],
      })),
    }

    const writeResult = await writeProductionRows(payload)
    const items = Array.isArray(writeResult.items) ? writeResult.items : []
    const succeededItems = items.filter((item) => item.ok && item.recordId)
    const conflictItems = items.filter((item) => !item.ok && item.status === 'conflict')
    const failedItems = items.filter((item) => !item.ok && item.status !== 'conflict')

    let latestRows = targetRows
    if (succeededItems.length > 0) {
      const succeededRowIds = new Set(succeededItems.map((item) => item.rowId))
      const succeededNonManual = targetRows.filter(
        (row) => succeededRowIds.has(row.id) && !row.manual,
      )
      const nextText = removeRowsFromText(rawTextRef.current, succeededNonManual)
      const remainingRows = rowsRef.current.filter(
        (row) => !succeededRowIds.has(row.id),
      )
      const nextRows = reconcileStagingRows(nextText, remainingRows, {
        stripChatHeader: config.stripChatHeader,
        projects: projectsRef.current,
      })

      latestRows = nextRows
      setRawText(nextText)
      setRows(nextRows)
      if (focusedRowId && succeededRowIds.has(focusedRowId)) {
        setFocusedRowId(null)
        setFocusedField(null)
      }
    }

    const goToRecordsAction = {
      label: '查看记录 ›',
      onClick: () => {
        setActiveTab('records')
        if (recordsLoadedOnceRef.current) {
          void refreshRecords()
        }
      },
    }

    if (succeededItems.length > 0) {
      recordsStaleRef.current = true
      const createdCount = succeededItems.filter((item) => item.action !== 'updated').length
      const updatedCount = succeededItems.filter((item) => item.action === 'updated').length
      const summaryText =
        createdCount > 0 && updatedCount > 0
          ? `已新增 ${createdCount} 条、更新 ${updatedCount} 条记录`
          : updatedCount > 0
            ? `已更新 ${updatedCount} 条记录`
            : `已写入 ${createdCount} 条记录`

      if (failedItems.length > 0) {
        toast.warning(
          `${summaryText}，另有 ${failedItems.length} 条写入失败并保留在暂存区`,
          { action: goToRecordsAction },
        )
      } else if (!config.autoSyncFineReport) {
        toast.success(summaryText, { action: goToRecordsAction })
      }
    } else if (failedItems.length > 0 && conflictItems.length === 0) {
      toast.error(failedItems[0]?.error || '写入数据库失败，请核对后重试')
    }

    if (conflictItems.length > 0) {
      const rowMap = new Map(latestRows.map((r) => [r.id, r]))
      const entries = conflictItems
        .map((res) => {
          const row = rowMap.get(res.rowId)
          return row ? { row, result: res } : null
        })
        .filter((entry): entry is ConflictRowEntry => Boolean(entry))
      setConflictEntries(entries)
    } else if (resolutionsByRowId) {
      setConflictEntries([])
    }

    if (config.autoSyncFineReport && succeededItems.length > 0) {
      const recordIds = succeededItems
        .map((item) => item.recordId)
        .filter((id): id is string => Boolean(id))

      if (recordIds.length > 0) {
        toast(`已写入 ${succeededItems.length} 条，正在后台同步至内网…`)
        void syncIntranetRows({ recordIds, isAutoRelay: true })
          .then((syncResult) => {
            recordsStaleRef.current = true
            if (activeTab === 'records') {
              void refreshRecords()
            }
            if (syncResult.failedCount === 0 && syncResult.uncertainCount === 0) {
              toast.success(`已同步 ${syncResult.syncedCount} 条至内网`, {
                action: goToRecordsAction,
              })
              return
            }
            if (syncResult.shortCircuited && syncResult.shortCircuitCode === 'SessionExpired') {
              toast.error('内网会话已过期，请前往设置重新登录', {
                action: goToRecordsAction,
              })
              return
            }
            if (syncResult.shortCircuited && syncResult.shortCircuitCode === 'NetworkUnreachable') {
              toast.error('无法连接内网系统，请检查网络后在记录页重试', {
                action: goToRecordsAction,
              })
              return
            }
            if (syncResult.failedCount > 0 && syncResult.uncertainCount > 0) {
              toast.error(
                `${syncResult.failedCount} 条同步失败，${syncResult.uncertainCount} 条结果未知，请到内网核对`,
                { action: goToRecordsAction },
              )
              return
            }
            if (syncResult.failedCount > 0) {
              toast.error(`${syncResult.failedCount} 条同步失败，请在记录页查看说明`, {
                action: goToRecordsAction,
              })
              return
            }
            toast.warning(`${syncResult.uncertainCount} 条结果未知，请到内网核对`, {
              action: goToRecordsAction,
            })
          })
          .catch((cause) => {
            recordsStaleRef.current = true
            if (activeTab === 'records') {
              void refreshRecords()
            }
            const message = errorText(cause)
            if (message.includes('OperationBusy') || message.includes('正在进行')) {
              toast.error('内网同步任务正在进行，请稍后在记录页重试', {
                action: goToRecordsAction,
              })
            } else {
              toast.error(message || '内网同步失败，请在记录页重试', {
                action: goToRecordsAction,
              })
            }
          })
      }
    }

    return conflictItems.length === 0
  }

  async function handleSubmitReadyRows(readyRows: StagingRow[]) {
    if (readyRows.length === 0 || submitting) return
    setSubmitting(true)
    try {
      if (onSubmitReadyRows) {
        await onSubmitReadyRows(readyRows)
        return
      }
      await submitRowsToTeable(readyRows)
    } catch (cause) {
      const message = errorText(cause)
      if (message.includes('OperationBusy') || message.includes('正在进行')) {
        toast.error('正在处理上一次写入，请稍候再试')
      } else {
        toast.error(message || '写入数据库失败，请稍后重试')
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function handleConfirmConflicts(
    resolutionsByRowId: Record<string, Partial<Record<ConflictFieldKey, ConflictResolutionChoice>>>,
  ) {
    if (conflictEntries.length === 0 || resolvingConflicts) return
    setResolvingConflicts(true)
    try {
      const conflictRows = conflictEntries.map((entry) => entry.row)
      await submitRowsToTeable(conflictRows, resolutionsByRowId)
    } catch (cause) {
      const message = errorText(cause)
      if (message.includes('OperationBusy') || message.includes('正在进行')) {
        toast.error('正在处理上一次写入，请稍候再试')
      } else {
        toast.error(message || '更新数据库失败，请稍后重试')
      }
    } finally {
      setResolvingConflicts(false)
    }
  }

  async function handleRetryRecordSync(record: ProductionLogRecord, confirmUncertain = false) {
    if (syncingRecordIds.has(record.recordId)) return
    setSyncingRecordIds((prev) => {
      const next = new Set(prev)
      next.add(record.recordId)
      return next
    })

    try {
      const result = await syncIntranetRows({
        recordId: record.recordId,
        confirmUncertain,
      })
      const item = result.items?.[0]
      if (item?.ok || item?.syncStatus === '已同步') {
        toast.success('已同步至内网')
      } else if (item?.syncStatus === '状态未知') {
        toast.warning(item.syncNote || '结果未知，请到内网核对')
      } else if (result.shortCircuitCode === 'SessionExpired') {
        toast.error('内网会话已过期，请前往设置重新登录')
      } else if (result.shortCircuitCode === 'NetworkUnreachable') {
        toast.error('无法连接内网系统，请检查网络后重试')
      } else {
        toast.error(item?.syncNote || '同步失败，请查看同步说明')
      }
      await refreshRecords()
    } catch (cause) {
      const message = errorText(cause)
      if (message.includes('OperationBusy') || message.includes('正在进行')) {
        toast.error('内网同步任务正在进行，请稍候再试')
      } else {
        toast.error(message || '内网同步失败，请稍后重试')
      }
    } finally {
      setSyncingRecordIds((prev) => {
        const next = new Set(prev)
        next.delete(record.recordId)
        return next
      })
    }
  }

  function handleBackfillToEntry(record: ProductionLogRecord) {
    const snippet = formatBackfillMessage(record)
    const currentText = rawTextRef.current.trimEnd()
    const nextText = currentText ? `${currentText}\n${snippet}` : snippet
    if (parseTimerRef.current !== null) {
      window.clearTimeout(parseTimerRef.current)
      parseTimerRef.current = null
    }
    setRawText(nextText)
    runReconcile(nextText, config.stripChatHeader)
    setSelectedRecordId(null)
    setActiveTab('entry')
    toast.success('已回填至录入区')
  }

  const selectedRecord = useMemo(
    () => records.find((item) => item.recordId === selectedRecordId) ?? null,
    [records, selectedRecordId],
  )

  const projectLinkIssue = useMemo(() => {
    if (
      !bindings ||
      schemaStatus === 'idle' ||
      schemaStatus === 'loading' ||
      schemaStatus === 'error' ||
      bindings.configured === false ||
      !bindings.cutting?.bound
    ) {
      return null
    }
    if (schemaResult?.derivedProjectTable?.tableId) {
      return null
    }
    return (
      schemaResult?.message ||
      '下料表缺少指向项目表的「项目」关联列，请前往配置核对表结构。'
    )
  }, [bindings, schemaStatus, schemaResult])

  return (
    <PageShell variant="workspace" data-shadcn-surface="">
      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as 'entry' | 'records')}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <header className="flex shrink-0 items-center justify-between gap-4 pb-4">
          <h1 className="pl-1 text-xl font-semibold tracking-tight text-foreground">生产消息</h1>
          <div className="flex shrink-0 items-center gap-2">
            <TabsList className="h-[30px]" aria-label="生产消息视图切换">
              <TabsTrigger value="entry" className="h-[26px] px-3 text-xs">
                录入
              </TabsTrigger>
              <TabsTrigger value="records" className="h-[26px] px-3 text-xs">
                记录
              </TabsTrigger>
            </TabsList>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="配置"
              aria-haspopup="dialog"
              disabled={!serviceReady}
              className="size-[30px] shrink-0"
              onClick={() => setConfigOpen(true)}
            >
              <Settings className="size-4" />
            </Button>
          </div>
        </header>

        <TabsContent value="entry" className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
          {bindings?.configured === false && !bindingError && (
            <SettingsDeepLinkHint
              item="teable"
              message="尚未配置 Teable 数据库连接，请先在设置中完成配置。"
            />
          )}
          {(bindingError || (bindings && bindings.configured !== false && bindings.cutting && !bindings.cutting.bound)) && (
            <Alert variant={bindingError ? 'destructive' : 'default'} className="shrink-0" role="alert">
              <AlertDescription>
                {bindingError || '请点击右上角「配置」选择下料目标数据表。'}
              </AlertDescription>
            </Alert>
          )}

          <div className="flex min-h-0 flex-1 flex-col gap-3.5 min-[920px]:flex-row">
            <RawMessageEditorPane
              text={rawText}
              onTextChange={handleTextChange}
              onCompositionCommit={handleCompositionCommit}
              rows={rows}
              stripChatHeader={config.stripChatHeader}
              filterMode={filterMode}
              projects={projects}
              focusedRowId={focusedRowId}
              focusedField={focusedField}
              hoveredRowId={hoveredRowId}
              targetDate={targetDate}
              targetMetric={targetMetric}
              onClearTargetDate={() => {
                setTargetDate('')
                setTargetMetric('')
              }}
              onClearText={handleClearText}
              draftSavedAt={draftSavedAt}
              disabled={!serviceReady}
            />

            <StagingReviewTablePane
              rows={rows}
              projects={projects}
              projectsLoading={projectsLoading}
              projectLoadError={projectLoadError}
              projectLinkIssue={projectLinkIssue}
              config={config}
              filterMode={filterMode}
              onFilterModeChange={setFilterMode}
              focusedRowId={focusedRowId}
              focusedField={focusedField}
              hoveredRowId={hoveredRowId}
              onFocusCell={(rowId, field) => {
                setFocusedRowId(rowId)
                setFocusedField(field)
              }}
              onHoverRow={setHoveredRowId}
              onUpdateField={handleUpdateField}
              onToggleSelectRow={handleToggleSelectRow}
              onToggleSelectAll={handleToggleSelectAll}
              onAddManualRow={handleAddManualRow}
              onReparseRow={handleReparseRow}
              onCopyRowSource={handleCopyRowSource}
              onDeleteRow={handleDeleteRow}
              onOpenConfig={() => setConfigOpen(true)}
              onRetryProjects={() => refreshSchemaAndProjects(true)}
              onSubmitReadyRows={handleSubmitReadyRows}
              submitting={submitting}
            />
          </div>
        </TabsContent>

        <TabsContent value="records" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ProductionMessageRecordsView
            records={records}
            loading={recordsLoading}
            error={recordsError}
            syncingRecordIds={syncingRecordIds}
            selectedRecordId={selectedRecordId}
            onSelectRecord={(record) => setSelectedRecordId(record.recordId)}
            onRefresh={() => void refreshRecords()}
            onGoToEntry={() => setActiveTab('entry')}
          />
        </TabsContent>
      </Tabs>

      <ProductionMessageRecordDetailSheet
        record={selectedRecord}
        open={selectedRecord !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedRecordId(null)
        }}
        syncing={selectedRecord ? syncingRecordIds.has(selectedRecord.recordId) : false}
        onRetrySync={handleRetryRecordSync}
        onBackfillToEntry={handleBackfillToEntry}
      />

      <ProductionMessageConfigDialog
        open={configOpen}
        onOpenChange={setConfigOpen}
        bindings={bindings}
        schemaResult={schemaResult}
        projects={projects}
        projectsUpdatedAt={projectsUpdatedAt}
        projectLoadError={projectLoadError}
        projectsLoading={projectsLoading}
        serviceReady={serviceReady}
        onBindingsUpdated={() => refreshBindings(true)}
        onRefreshSchemaAndProjects={() => refreshSchemaAndProjects(Boolean(bindings?.cutting?.bound))}
        onConfigChanged={handleConfigChanged}
      />

      <ProductionMessageConflictDialog
        open={conflictEntries.length > 0}
        items={conflictEntries}
        submitting={resolvingConflicts}
        onCancel={() => setConflictEntries([])}
        onConfirm={handleConfirmConflicts}
      />
    </PageShell>
  )
}
