import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useLocalData } from '../../app/LocalData'
import { invoke } from '../../bridge/index'
import { PageShell } from '../../components/layout/PageShell'
import { usePageActive } from '../../components/layout/HeaderActionsContext'
import { Button } from '../../components/ui/button'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../../components/ui/tabs'
import { navigateInDocument, openSettingsRoute, type NavigateInDocumentOptions, type SettingsDeepLinkItem } from '../../routes/navigation'
import { ROUTES } from '../../routes/routeTable'
import { useGlobalConnections } from '../settings/useGlobalConnections'
import { SubmissionWorkbench } from './SubmissionWorkbench'
import { SubmissionSettings } from './SubmissionSettings'
import { SubmissionHistory } from './SubmissionHistory'
import { VerifyAndBackfillDialog } from './VerifyAndBackfillDialog'
import { useSubmissionConfiguration } from './useSubmissionConfiguration'
import type { BackfillContext } from './state'
import {
  checkNextMonthWeldReminder,
  invalidateWeldMonthReminderCache,
  type WeldMonthReminderData,
} from './weld-month-reminder'
import type {
  GroupSubmissionAuthorizeConflictResult,
  GroupSubmissionPrepareRunResult,
  GroupSubmissionRunRecord,
  SubmissionJob,
} from './types'

const BUSY_ERROR_CODES = new Set(['OperationBusy', 'ProfileBusy', 'PlanExecuting', 'RecorderBusy'])

type BusyRetryState = {
  code: string
  message?: string
  retryAction: 'prepare' | 'execute'
  retryBusinessIds?: string[]
}

function getErrorCode(failure: unknown): string | undefined {
  if (failure && typeof failure === 'object' && 'code' in failure) {
    const code = (failure as { code?: unknown }).code
    return typeof code === 'string' && code.trim() ? code.trim() : undefined
  }
  return undefined
}

export function GroupSubmissionPage({ openSettings }: { openSettings?: () => void } = {}) {
  const local = useLocalData()
  const [cachedList] = useState(() => local.peek<{ tasks: { id: string; name: string; taskType: string }[] }>('automation.list'))
  const cachedDocuments = cachedList?.tasks?.filter(task => task.taskType === 'tencent_sheet_fill')
  const [tab, setTab] = useState('submission')
  const [settingsOpened, setSettingsOpened] = useState(false)
  const [historyOpened, setHistoryOpened] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyRefreshNonce, setHistoryRefreshNonce] = useState(0)
  const [documents, setDocuments] = useState<{ id: string; name: string }[]>(cachedDocuments ?? [])
  const [selectedId, setSelectedId] = useState<string | undefined>(cachedDocuments ? cachedDocuments[0]?.id ?? '' : undefined)
  const [job, setJob] = useState<SubmissionJob | undefined>(() => selectedId ? local.peek<SubmissionJob>('tencentSheet.get', { id: selectedId }) : undefined)
  const [loadingJob, setLoadingJob] = useState(false)
  const [listError, setListError] = useState('')
  const [jobError, setJobError] = useState('')
  const [listReload, setListReload] = useState(0)
  const [jobReload, setJobReload] = useState(0)

  const [plan, setPlan] = useState<GroupSubmissionPrepareRunResult | null>(null)
  const [activeRun, setActiveRun] = useState<GroupSubmissionRunRecord | null>(null)
  const [manualDate, setManualDate] = useState<string | null>(null)
  const [conflictDecisions, setConflictDecisions] = useState<Record<string, 'skip' | 'overwrite'>>({})
  const [authorizingConflictId, setAuthorizingConflictId] = useState<string | null>(null)
  const [busyError, setBusyError] = useState<BusyRetryState | null>(null)
  const [writeFailureMessage, setWriteFailureMessage] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [writing, setWriting] = useState(false)
  const [openingDocument, setOpeningDocument] = useState(false)
  const [backfillTarget, setBackfillTarget] = useState<BackfillContext | null>(null)
  const [recentRuns, setRecentRuns] = useState<GroupSubmissionRunRecord[]>(
    () => selectedId
      ? local.peek<{ runs: GroupSubmissionRunRecord[] }>('groupSubmission.getRuns', { documentId: selectedId })?.runs ?? []
      : [],
  )
  const [runsLoaded, setRunsLoaded] = useState(
    () => !selectedId || !!local.peek<{ runs: GroupSubmissionRunRecord[] }>('groupSubmission.getRuns', { documentId: selectedId }),
  )
  const prepareInFlight = useRef(false)
  const executeInFlight = useRef(false)
  const openInFlight = useRef(false)
  const pageActive = usePageActive()
  const [weldMonthReminder, setWeldMonthReminder] = useState<WeldMonthReminderData | null>(null)
  const navigatedToDailyWeldRef = useRef(false)
  const wasPageActiveRef = useRef(pageActive)
  const lastCheckedDateRef = useRef('')
  const reminderRequestIdRef = useRef(0)

  const { connections } = useGlobalConnections({ ids: ['tencent', 'teable'] })
  const tencentConnection = connections.tencent
  const teableConnection = connections.teable
  const configurationState = useSubmissionConfiguration(selectedId || undefined, job?.configRevision ?? 0)
  const { configuration } = configurationState

  void documents

  useEffect(() => {
    let active = true
    setListError('')
    local.read<{ tasks: { id: string; name: string; taskType: string }[] }>('automation.list', undefined, listReload > 0).then(result => {
      if (!Array.isArray(result.tasks)) throw new Error('文档连接列表响应无效。')
      if (!active) return
      const values = result.tasks.filter(task => task.taskType === 'tencent_sheet_fill')
      setDocuments(values)
      setSelectedId(values[0]?.id ?? '')
    }).catch(failure => {
      if (active) setListError(failure instanceof Error ? failure.message : String(failure))
    })
    return () => { active = false }
  }, [listReload])

  useEffect(() => {
    let active = true
    setJob(current => current?.id === selectedId ? current : undefined)
    setJobError('')
    setPlan(null)
    setActiveRun(null)
    setConflictDecisions({})
    setBusyError(null)
    setWriteFailureMessage(null)
    if (!selectedId) {
      setLoadingJob(false)
      return
    }
    setLoadingJob(!local.peek('tencentSheet.get', { id: selectedId }))
    local.read<SubmissionJob>('tencentSheet.get', { id: selectedId }, jobReload > 0).then(value => {
      if (!active) return
      if (value?.id !== selectedId || typeof value.config?.documentUrl !== 'string') {
        throw new Error('文档配置响应无效，请重新读取。')
      }
      setJob(value)
      setDocuments(current =>
        current.some(document => document.id === value.id)
          ? current
          : [...current, { id: value.id, name: value.name ?? '文档连接' }],
      )
    }).catch(failure => {
      if (active) setJobError(failure instanceof Error ? failure.message : String(failure))
    }).finally(() => {
      if (active) setLoadingJob(false)
    })
    return () => { active = false }
  }, [selectedId, jobReload])

  useEffect(() => {
    let active = true
    if (!selectedId) {
      setRecentRuns([])
      setRunsLoaded(true)
      return
    }
    const cached = local.peek<{ runs: GroupSubmissionRunRecord[] }>('groupSubmission.getRuns', { documentId: selectedId })
    if (cached?.runs) {
      setRecentRuns(cached.runs)
      setRunsLoaded(true)
    } else {
      setRunsLoaded(false)
    }
    local.read<{ runs: GroupSubmissionRunRecord[] }>('groupSubmission.getRuns', { documentId: selectedId }).then(result => {
      if (active && Array.isArray(result.runs)) {
        setRecentRuns(result.runs)
      }
    }).catch(() => {
      // Overview treats history fetch failure non-destructively; dedicated History tab surfaces errors.
    }).finally(() => {
      if (active) setRunsLoaded(true)
    })
    return () => { active = false }
  }, [selectedId, local, historyRefreshNonce])

  const refreshWeldMonthReminder = useCallback(async (force = false) => {
    const requestId = ++reminderRequestIdRef.current
    const now = new Date()
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    if (lastCheckedDateRef.current && lastCheckedDateRef.current !== todayKey) {
      invalidateWeldMonthReminderCache()
    }
    lastCheckedDateRef.current = todayKey
    if (force) {
      invalidateWeldMonthReminderCache()
    }
    const next = await checkNextMonthWeldReminder({ now, force })
    if (reminderRequestIdRef.current === requestId) {
      setWeldMonthReminder(next)
    }
  }, [])

  useEffect(() => {
    const wasActive = wasPageActiveRef.current
    wasPageActiveRef.current = pageActive
    if (!pageActive) return

    const now = new Date()
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const dateChanged = Boolean(lastCheckedDateRef.current && lastCheckedDateRef.current !== todayKey)
    const returningFromDailyWeld = !wasActive && navigatedToDailyWeldRef.current

    if (returningFromDailyWeld) {
      navigatedToDailyWeldRef.current = false
      void refreshWeldMonthReminder(true)
      return
    }

    if (!lastCheckedDateRef.current || dateChanged) {
      void refreshWeldMonthReminder(dateChanged)
    }
  }, [pageActive, refreshWeldMonthReminder])

  const ruleDate = job?.businessDate?.trim() || undefined
  const displayDate = manualDate ?? ruleDate
  const isManualDate = Boolean(manualDate && ruleDate && manualDate !== ruleDate)

  const refreshRuns = useCallback(async () => {
    if (!selectedId) return
    try {
      const result = await local.read<{ runs: GroupSubmissionRunRecord[] }>(
        'groupSubmission.getRuns',
        { documentId: selectedId },
        true,
      )
      if (Array.isArray(result.runs)) {
        setRecentRuns(result.runs)
      }
      setHistoryRefreshNonce(n => n + 1)
    } catch {
      // Overview treats history refresh failure non-destructively.
    }
  }, [selectedId, local])

  const handleDateChange = useCallback((nextDate: string) => {
    const trimmed = nextDate.trim()
    if (!trimmed) return
    setManualDate(ruleDate && trimmed === ruleDate ? null : trimmed)
    setPlan(null)
    setActiveRun(null)
    setConflictDecisions({})
    setBusyError(null)
    setWriteFailureMessage(null)
  }, [ruleDate])

  const handleResetDate = useCallback(() => {
    setManualDate(null)
    setPlan(null)
    setActiveRun(null)
    setConflictDecisions({})
    setBusyError(null)
    setWriteFailureMessage(null)
  }, [])

  const handlePrepareRun = useCallback(async (businessIds?: string[]) => {
    if (!selectedId || prepareInFlight.current || executeInFlight.current) return
    void refreshWeldMonthReminder(true)
    prepareInFlight.current = true
    setPreparing(true)
    setActiveRun(null)
    setWriteFailureMessage(null)
    setBusyError(null)
    setConflictDecisions({})
    try {
      const result = await invoke<GroupSubmissionPrepareRunResult>(
        'groupSubmission.prepareRun',
        {
          documentId: selectedId,
          trigger: 'manual',
          ...(displayDate ? { targetDate: displayDate } : {}),
          ...(businessIds && businessIds.length > 0 ? { businessIds } : {}),
        },
        60000,
      )
      const blockCode = result.blockingError?.code?.trim()
      if (blockCode && BUSY_ERROR_CODES.has(blockCode)) {
        setPlan(null)
        setBusyError({
          code: blockCode,
          message: result.blockingError?.message,
          retryAction: 'prepare',
          retryBusinessIds: businessIds,
        })
        return
      }
      setPlan(result)
    } catch (failure) {
      const code = getErrorCode(failure)
      if (code && BUSY_ERROR_CODES.has(code)) {
        setBusyError({
          code,
          message: failure instanceof Error ? failure.message : undefined,
          retryAction: 'prepare',
          retryBusinessIds: businessIds,
        })
        return
      }
      toast.error(failure instanceof Error ? failure.message : '核对失败，请重试。')
    } finally {
      prepareInFlight.current = false
      setPreparing(false)
    }
  }, [selectedId, displayDate, refreshWeldMonthReminder])

  const handleConflictDecisionChange = useCallback(async (businessId: string, decision: 'skip' | 'overwrite') => {
    if (prepareInFlight.current || executeInFlight.current) return
    if (!plan?.planToken) {
      setConflictDecisions(current => ({ ...current, [businessId]: decision }))
      return
    }
    const previous = conflictDecisions[businessId] ?? 'skip'
    setConflictDecisions(current => ({ ...current, [businessId]: decision }))
    setAuthorizingConflictId(businessId)
    try {
      const result = await invoke<GroupSubmissionAuthorizeConflictResult>(
        'groupSubmission.authorizeConflict',
        {
          planToken: plan.planToken,
          businessId,
          decision,
        },
        30000,
      )
      if (result?.conflictDecisions) {
        const normalized: Record<string, 'skip' | 'overwrite'> = {}
        for (const [key, value] of Object.entries(result.conflictDecisions)) {
          if (value === 'overwrite' || value === 'skip') {
            normalized[key] = value
          }
        }
        setConflictDecisions(normalized)
      }
    } catch (failure) {
      setConflictDecisions(current => ({ ...current, [businessId]: previous }))
      const code = getErrorCode(failure)
      if (code === 'PlanExpired' || code === 'PlanStale') {
        setPlan(null)
        setConflictDecisions({})
        toast.error(failure instanceof Error ? failure.message : '核对结果已过期，请重新核对。')
        return
      }
      toast.error(failure instanceof Error ? failure.message : '更新冲突处理决定失败，请重试。')
    } finally {
      setAuthorizingConflictId(current => current === businessId ? null : current)
    }
  }, [plan?.planToken, conflictDecisions])

  const handleExecuteRun = useCallback(async () => {
    if (!plan?.planToken || prepareInFlight.current || executeInFlight.current) return
    executeInFlight.current = true
    setWriting(true)
    setBusyError(null)
    setWriteFailureMessage(null)

    const fullDecisions: Record<string, 'skip' | 'overwrite'> = {}
    for (const item of plan.items) {
      if (item.status === 'conflict' && item.action === 'ask_overwrite') {
        fullDecisions[item.businessId] = conflictDecisions[item.businessId] ?? 'skip'
      }
    }

    try {
      const run = await invoke<GroupSubmissionRunRecord>(
        'groupSubmission.executeRun',
        {
          planToken: plan.planToken,
          conflictDecisions: fullDecisions,
        },
        120000,
      )
      await refreshRuns()
      const blockCode = run.blockingError?.code?.trim()
      if (blockCode && BUSY_ERROR_CODES.has(blockCode)) {
        setPlan(null)
        setConflictDecisions({})
        setBusyError({
          code: blockCode,
          message: run.blockingError?.message,
          retryAction: 'prepare',
        })
        return
      }
      setPlan(null)
      setConflictDecisions({})
      if (run.status === 'completed' || run.status === 'succeeded') {
        setActiveRun(null)
      } else {
        setActiveRun(run)
      }
    } catch (failure) {
      const code = getErrorCode(failure)
      if (code && BUSY_ERROR_CODES.has(code)) {
        setBusyError({
          code,
          message: failure instanceof Error ? failure.message : undefined,
          retryAction: 'execute',
        })
        return
      }
      if (code === 'PlanExpired' || code === 'PlanStale') {
        setPlan(null)
        setConflictDecisions({})
        toast.error(failure instanceof Error ? failure.message : '核对结果已过期，请重新核对。')
        return
      }
      setPlan(null)
      setConflictDecisions({})
      setWriteFailureMessage(failure instanceof Error ? failure.message : '写入失败，请重试。')
    } finally {
      executeInFlight.current = false
      setWriting(false)
    }
  }, [plan, conflictDecisions, refreshRuns])

  const handleAuthorizeRunConflicts = useCallback(async (runId: string, decisions: Record<string, 'overwrite' | 'skip'>) => {
    if (!runId || prepareInFlight.current || executeInFlight.current) return
    executeInFlight.current = true
    setWriting(true)
    setBusyError(null)
    setWriteFailureMessage(null)
    try {
      const result = await invoke<GroupSubmissionAuthorizeConflictResult>(
        'groupSubmission.authorizeConflict',
        { runId, decisions },
        120000,
      )
      await refreshRuns()
      setConflictDecisions({})
      if (result.run) {
        if (result.run.status === 'completed' || result.run.status === 'succeeded') {
          setActiveRun(null)
        } else {
          setActiveRun(result.run)
        }
      }
    } catch (failure) {
      const code = getErrorCode(failure)
      if (code && BUSY_ERROR_CODES.has(code)) {
        setBusyError({
          code,
          message: failure instanceof Error ? failure.message : undefined,
          retryAction: 'prepare',
        })
        return
      }
      setWriteFailureMessage(failure instanceof Error ? failure.message : '授权写入失败，请重试。')
    } finally {
      executeInFlight.current = false
      setWriting(false)
    }
  }, [refreshRuns])

  useEffect(() => {
    if (!busyError) return
    const timer = window.setTimeout(() => {
      if (busyError.retryAction === 'execute' && plan?.planToken) {
        void handleExecuteRun()
      } else {
        void handlePrepareRun(busyError.retryBusinessIds)
      }
    }, 2500)
    return () => window.clearTimeout(timer)
  }, [busyError, plan?.planToken, handleExecuteRun, handlePrepareRun])

  const handleOpenDocument = useCallback(async () => {
    const targetUrl = plan?.document?.documentUrl?.trim() || job?.config?.documentUrl?.trim()
    if (!selectedId || !targetUrl || openInFlight.current) return
    openInFlight.current = true
    setOpeningDocument(true)
    try {
      await invoke(
        'tencentSheet.sessionOpen',
        {
          id: selectedId,
          documentUrl: targetUrl,
          configRevision: job?.configRevision ?? 0,
        },
        60000,
      )
    } catch {
      toast.error('打开文档失败，请重试')
    } finally {
      openInFlight.current = false
      setOpeningDocument(false)
    }
  }, [selectedId, plan?.document?.documentUrl, job?.config?.documentUrl, job?.configRevision])

  const handleOpenSettings = useCallback((item: SettingsDeepLinkItem) => {
    openSettingsRoute({ item })
  }, [])

  const handleNavigateModule = useCallback((routeTag: string, params?: NavigateInDocumentOptions) => {
    if (routeTag === ROUTES.dailyWeld) {
      navigatedToDailyWeldRef.current = true
    }
    navigateInDocument(routeTag, params)
  }, [])

  const ready = selectedId !== undefined && !listError && !loadingJob && !jobError && (!selectedId || job?.id === selectedId)
  useEffect(() => {
    if (ready && configuration && !settingsOpened) {
      setSettingsOpened(true)
    }
  }, [ready, configuration, settingsOpened])
  const listReady = selectedId !== undefined && !listError
  const configurationError = listError
    ? <Alert variant="destructive"><AlertDescription>{listError}<Button variant="outline" onClick={() => setListReload(value => value + 1)}>重新读取连接列表</Button></AlertDescription></Alert>
    : jobError ? <Alert variant="destructive"><AlertDescription>{jobError}<Button variant="outline" onClick={() => setJobReload(value => value + 1)}>重新读取文档配置</Button></AlertDescription></Alert> : undefined

  return (
    <PageShell data-shadcn-surface="" containerClassName="pa-settings-container space-y-0">
      <section aria-label="集团填报工作台" className="min-w-0">
        <h1 className="pa-settings-page-title mb-3 text-foreground">集团填报</h1>
        <Tabs
          value={tab}
          onValueChange={value => {
            if (value === 'settings') setSettingsOpened(true)
            if (value === 'history') setHistoryOpened(true)
            setTab(value)
          }}
          className="gap-5"
        >
          <TabsList aria-label="集团填报">
            <TabsTrigger value="submission">概览</TabsTrigger>
            <TabsTrigger value="history">记录</TabsTrigger>
            <TabsTrigger value="settings">配置</TabsTrigger>
          </TabsList>
          <TabsContent value="submission" forceMount hidden={tab !== 'submission'}>
            <SubmissionWorkbench
              key={job?.id ?? 'new'}
              documentId={selectedId || undefined}
              documentName={plan?.document?.documentName ?? job?.name}
              documentUrl={plan?.document?.documentUrl ?? job?.config?.documentUrl}
              businessDate={plan?.targetDate ?? displayDate}
              defaultBusinessDate={ruleDate}
              isManualDate={isManualDate}
              configurationRevision={configuration?.revision}
              readiness={configuration?.readiness}
              rules={configuration?.rules}
              plan={plan}
              activeRun={activeRun}
              runs={recentRuns}
              preparing={preparing}
              writing={writing}
              openingDocument={openingDocument}
              loading={(!ready || !runsLoaded) && !configurationError}
              busyError={busyError}
              writeFailureMessage={writeFailureMessage}
              conflictDecisions={conflictDecisions}
              authorizingConflictId={authorizingConflictId}
              error={configurationError}
              tencentConnectionStatus={tencentConnection?.status}
              teableConnectionStatus={teableConnection?.status}
              weldMonthReminder={weldMonthReminder}
              onPrepareRun={() => { void handlePrepareRun() }}
              onExecuteRun={() => { void handleExecuteRun() }}
              onAuthorizeRunConflicts={(runId, decisions) => { void handleAuthorizeRunConflicts(runId, decisions) }}
              onOpenBackfill={backfill => { setBackfillTarget(backfill) }}
              onRetryUnwritten={businessIds => { void handlePrepareRun(businessIds) }}
              onDateChange={handleDateChange}
              onResetDate={handleResetDate}
              onConflictDecisionChange={(businessId, decision) => { void handleConflictDecisionChange(businessId, decision) }}
              onOpenDocument={handleOpenDocument}
              onOpenHistory={() => { setHistoryOpened(true); setTab('history') }}
              onConfigure={() => { setSettingsOpened(true); setTab('settings') }}
              onOpenSettings={handleOpenSettings}
              onNavigateModule={handleNavigateModule}
            />
          </TabsContent>
          <TabsContent value="history" forceMount hidden={tab !== 'history'}>
            {listError ? configurationError : listReady && historyOpened && (
              <SubmissionHistory
                key={selectedId || 'new'}
                id={selectedId || undefined}
                refreshNonce={historyRefreshNonce}
                onLoadingChange={setHistoryLoading}
                onOpenBackfill={backfill => { setBackfillTarget(backfill) }}
              />
            )}
          </TabsContent>
          <TabsContent value="settings" forceMount hidden={tab !== 'settings'}>
            {settingsOpened && (
              <SubmissionSettings
                configurationLoading={!ready && !job}
                configurationError={configurationError}
                configurationState={configurationState}
                job={job}
                onSaved={value => { local.set('tencentSheet.get', value, { id: value.id }); setJob(value) }}
                onCreated={setSelectedId}
                openSettings={openSettings}
              />
            )}
          </TabsContent>
        </Tabs>
      </section>
      <VerifyAndBackfillDialog
        open={!!backfillTarget}
        onOpenChange={open => { if (!open) setBackfillTarget(null) }}
        documentId={selectedId || undefined}
        targetDate={backfillTarget?.targetDate ?? displayDate ?? ''}
        hasDocumentUrl={Boolean(plan?.document?.documentUrl?.trim() || job?.config?.documentUrl?.trim())}
        candidateBusinessIds={backfillTarget?.businessIds ?? []}
        uncertainBusinessIds={backfillTarget?.uncertainBusinessIds ?? []}
        notWrittenBusinessIds={backfillTarget?.notWrittenBusinessIds ?? []}
        onOpenDocument={handleOpenDocument}
        onCompleted={run => {
          void refreshRuns()
          setPlan(null)
          setConflictDecisions({})
          if (run.status === 'completed' || run.status === 'succeeded') {
            setActiveRun(null)
          } else {
            setActiveRun(run)
          }
        }}
      />
    </PageShell>
  )
}
