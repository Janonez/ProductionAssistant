import { Fragment, useEffect, useRef, useState } from 'react'
import { Check, RotateCcw } from 'lucide-react'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card } from '../../components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemSeparator, ItemTitle } from '../../components/ui/item'
import { Spinner } from '../../components/ui/spinner'
import {
  positionSummaryText,
  previewBannerText,
  type BusinessListItem,
  type BusinessPositionUpdate,
  type ConfigurationSaveResult,
  type ConfiguredPosition,
  type RecordingControlAction,
  type RecordingPreviewResult,
  type RecordingSessionSnapshot,
  type RecordingStepInput,
  type SubmissionConfiguration,
  type SubmissionPositionAdapter,
} from './business-configuration.types'

type DialogPhase = 'starting' | 'recording' | 'preview' | 'error'

function mergeDraftPositions(
  previous: Record<string, ConfiguredPosition>,
  snapshot: RecordingSessionSnapshot,
) {
  const next = { ...previous }
  for (const item of snapshot.items) {
    if (item.position) {
      next[item.businessId] = item.position
    } else if (!item.skipped) {
      delete next[item.businessId]
    }
  }
  return next
}

export function PositionRecorderDialog({
  steps,
  adapter,
  onSavePositions,
  onRefreshConfig,
  onClose,
  onCloseAutoFocus,
}: {
  steps: RecordingStepInput[]
  adapter: SubmissionPositionAdapter
  onSavePositions: (updates: BusinessPositionUpdate[]) => Promise<ConfigurationSaveResult>
  onRefreshConfig: () => Promise<SubmissionConfiguration | undefined>
  onClose: () => void
  onCloseAutoFocus?: (event: Event) => void
}) {
  const [phase, setPhase] = useState<DialogPhase>('starting')
  const [session, setSession] = useState<RecordingSessionSnapshot | null>(null)
  const [draftPositions, setDraftPositions] = useState<Record<string, ConfiguredPosition>>({})
  const [preview, setPreview] = useState<RecordingPreviewResult | null>(null)
  const [reRecordingStep, setReRecordingStep] = useState<RecordingStepInput | null>(null)
  const [errorMessage, setErrorMessage] = useState('')
  const [acting, setActing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveFailure, setSaveFailure] = useState<ConfigurationSaveResult>()

  const mounted = useRef(true)
  const activeRun = useRef(0)
  const activeSessionId = useRef<string | null>(null)
  const pollTimer = useRef<number | null>(null)
  const draftPositionsRef = useRef<Record<string, ConfiguredPosition>>({})
  const reRecordingRef = useRef<RecordingStepInput | null>(null)
  draftPositionsRef.current = draftPositions
  reRecordingRef.current = reRecordingStep

  function clearPoll() {
    if (pollTimer.current !== null) {
      window.clearTimeout(pollTimer.current)
      pollTimer.current = null
    }
  }

  async function refreshCombinedPreview(positions: Record<string, ConfiguredPosition>, fallbackPreview: RecordingPreviewResult | null) {
    const items = steps
      .map(step => positions[step.businessId] ? { businessId: step.businessId, name: step.name, position: positions[step.businessId] } : null)
      .filter((item): item is { businessId: string; name: string; position: ConfiguredPosition } => item !== null)
    if (items.length === 0) {
      setPreview(null)
      try { await adapter.clearPreview() } catch {}
      return
    }
    try {
      const nextPreview = await adapter.previewPositions(items, { highlight: true })
      if (mounted.current) setPreview(nextPreview)
    } catch {
      if (mounted.current) setPreview(fallbackPreview)
    }
  }

  async function beginSession(targetSteps: RecordingStepInput[], singleRetry: RecordingStepInput | null) {
    clearPoll()
    const runId = ++activeRun.current
    activeSessionId.current = null
    setReRecordingStep(singleRetry)
    reRecordingRef.current = singleRetry
    setPhase('starting')
    setErrorMessage('')
    setSaveFailure(undefined)
    try {
      const started = await adapter.startRecording(targetSteps)
      if (!mounted.current || runId !== activeRun.current) {
        if (started.sessionId) void adapter.cancelRecording(started.sessionId).catch(() => {})
        return
      }
      activeSessionId.current = started.sessionId
      handleSnapshot(started, runId)
    } catch (error) {
      if (!mounted.current || runId !== activeRun.current) return
      setErrorMessage(error instanceof Error ? error.message : '无法开始录制填写位置，请重试。')
      setPhase('error')
    }
  }

  function handleSnapshot(next: RecordingSessionSnapshot, runId: number) {
    if (!mounted.current || runId !== activeRun.current) return
    setSession(next)
    if (next.state === 'recording') {
      setPhase('recording')
      scheduleNextPoll(next.sessionId, next.eventSeq, runId)
      return
    }

    clearPoll()
    activeSessionId.current = null

    if (next.state === 'finished') {
      const wasReRecording = reRecordingRef.current !== null
      const merged = mergeDraftPositions(draftPositionsRef.current, next)
      setDraftPositions(merged)
      draftPositionsRef.current = merged
      setReRecordingStep(null)
      reRecordingRef.current = null
      setPhase('preview')
      if (wasReRecording || Object.keys(merged).length > next.items.filter(i => i.position).length) {
        void refreshCombinedPreview(merged, next.preview)
      } else {
        setPreview(next.preview)
      }
      return
    }

    if (next.state === 'cancelled') {
      if (reRecordingRef.current) {
        setReRecordingStep(null)
        reRecordingRef.current = null
        setPhase('preview')
        void refreshCombinedPreview(draftPositionsRef.current, preview)
        return
      }
      setErrorMessage('录制已取消。')
      setPhase('error')
      return
    }

    setErrorMessage(next.errorMessage || '录制过程中发生异常，请重试。')
    setPhase('error')
  }

  function scheduleNextPoll(sessionId: string, sinceEventSeq: number, runId: number) {
    clearPoll()
    pollTimer.current = window.setTimeout(async () => {
      if (!mounted.current || runId !== activeRun.current || activeSessionId.current !== sessionId) return
      try {
        const next = await adapter.pollRecording(sessionId, sinceEventSeq)
        handleSnapshot(next, runId)
      } catch (error) {
        if (!mounted.current || runId !== activeRun.current || activeSessionId.current !== sessionId) return
        clearPoll()
        activeSessionId.current = null
        setErrorMessage(error instanceof Error ? error.message : '读取录制状态失败，请重试。')
        setPhase('error')
      }
    }, 250)
  }

  useEffect(() => {
    mounted.current = true
    void beginSession(steps, null)
    return () => {
      mounted.current = false
      clearPoll()
      const sid = activeSessionId.current
      activeSessionId.current = null
      if (sid) void adapter.cancelRecording(sid).catch(() => {})
      void adapter.clearPreview().catch(() => {})
    }
  }, [])

  async function sendControl(action: RecordingControlAction) {
    if (!session || acting || session.state !== 'recording') return
    const runId = activeRun.current
    clearPoll()
    setActing(true)
    try {
      const next = await adapter.sendAction(session.sessionId, action, session.eventSeq)
      handleSnapshot(next, runId)
    } catch (error) {
      if (mounted.current && runId === activeRun.current) {
        setErrorMessage(error instanceof Error ? error.message : '操作失败，请重试。')
        setPhase('error')
      }
    } finally {
      if (mounted.current) setActing(false)
    }
  }

  async function cancelOrClose() {
    if (saving) return
    clearPoll()
    const sid = activeSessionId.current
    activeSessionId.current = null
    if (sid) {
      try { await adapter.cancelRecording(sid) } catch {}
    }
    if (reRecordingStep && phase !== 'preview') {
      setReRecordingStep(null)
      reRecordingRef.current = null
      setPhase('preview')
      await refreshCombinedPreview(draftPositionsRef.current, preview)
      return
    }
    try { await adapter.clearPreview() } catch {}
    onClose()
  }

  async function confirmSave() {
    if (saving || saveFailure?.conflict) return
    const updates: BusinessPositionUpdate[] = steps
      .map(step => draftPositions[step.businessId] ? { id: step.businessId, position: draftPositions[step.businessId] } : null)
      .filter((item): item is BusinessPositionUpdate => item !== null)
    if (updates.length === 0) return

    setSaving(true)
    setSaveFailure(undefined)
    const result = await onSavePositions(updates)
    if (result.configuration) {
      try { await adapter.clearPreview() } catch {}
      onClose()
      return
    }
    setSaveFailure(result)
    setSaving(false)
  }

  const capturedCount = steps.filter(step => Boolean(draftPositions[step.businessId])).length
  const busyRecording = phase === 'starting' || phase === 'recording'
  const previewById = new Map((preview?.items ?? []).map(item => [item.businessId, item]))

  return <Dialog open onOpenChange={open => { if (!open && !saving) void cancelOrClose() }}>
    <DialogContent
      className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto sm:max-w-[540px]"
      showCloseButton={!saving}
      onEscapeKeyDown={event => {
        event.preventDefault()
        if (!saving) void cancelOrClose()
      }}
      onInteractOutside={event => { if (busyRecording || saving) event.preventDefault() }}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <DialogHeader className="pr-6">
        <DialogTitle>
          {phase === 'preview' ? '核对填报位置' : reRecordingStep ? `重新录制：${reRecordingStep.name}` : '录制填写位置'}
        </DialogTitle>
        <DialogDescription>
          {phase === 'preview'
            ? '请核对文档中高亮的单元格与识别结果，确认无误后保存。'
            : '请直接在已打开的腾讯文档表格里点击对应业务的数据格，程序会自动推进下一步。'}
        </DialogDescription>
      </DialogHeader>

      {phase === 'starting' && (
        <div className="flex items-center gap-3 rounded-md border px-4 py-6 text-sm" role="status">
          <Spinner />
          <span>正在打开文档并准备录制提示条…</span>
        </div>
      )}

      {phase === 'recording' && session && (
        <div className="space-y-4">
          <Alert>
            <AlertDescription className="space-y-1">
              <div className="font-medium">{session.banner.stepText}</div>
              {session.banner.echoText && <div className="text-xs text-muted-foreground">{session.banner.echoText}</div>}
            </AlertDescription>
          </Alert>
          <Card className="gap-0 overflow-hidden py-0 shadow-none">
            <ItemGroup aria-label="录制步骤进度">
              {session.items.map((item, index) => {
                const isCurrent = session.currentBusinessId === item.businessId
                const itemStatus = item.position
                  ? '已识别'
                  : item.skipped
                    ? '已跳过'
                    : isCurrent && session.stepMode === 'fallback'
                      ? '请再点明天格子'
                      : isCurrent
                        ? '等待点击'
                        : '待录制'
                return <Fragment key={item.businessId}>
                  {index > 0 && <ItemSeparator />}
                  <Item size="sm" role="listitem" className="min-h-12 rounded-none border-0">
                    <ItemContent className="min-w-0">
                      <ItemTitle>
                        <span className="truncate">{item.name}</span>
                        <Badge variant={item.position ? 'outline' : 'secondary'}>
                          {item.position && <Check aria-hidden="true" />}
                          {itemStatus}
                        </Badge>
                      </ItemTitle>
                      {item.position && (
                        <ItemDescription className="text-xs">{positionSummaryText(item.position)}</ItemDescription>
                      )}
                    </ItemContent>
                  </Item>
                </Fragment>
              })}
            </ItemGroup>
          </Card>
        </div>
      )}

      {phase === 'preview' && (
        <div className="space-y-4">
          {preview && <Alert><AlertDescription>{previewBannerText(preview)}</AlertDescription></Alert>}
          {saveFailure?.error && (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>{saveFailure.error}</span>
                {saveFailure.conflict && (
                  <Button variant="outline" size="sm" onClick={async () => { if (await onRefreshConfig()) setSaveFailure(undefined) }}>
                    刷新配置
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}
          <Card className="gap-0 overflow-hidden py-0 shadow-none">
            <ItemGroup aria-label="录制结果预览">
              {steps.map((step, index) => {
                const pos = draftPositions[step.businessId]
                const previewItem = previewById.get(step.businessId)
                return <Fragment key={step.businessId}>
                  {index > 0 && <ItemSeparator />}
                  <Item size="sm" role="listitem" className="min-h-14 rounded-none border-0">
                    <ItemContent className="min-w-0">
                      <ItemTitle>
                        <span className="truncate">{step.name}</span>
                        {pos?.mode === 'fixed' && <Badge variant="secondary">固定间隔</Badge>}
                        {!pos && <Badge variant="secondary">未录制</Badge>}
                      </ItemTitle>
                      <ItemDescription className="line-clamp-none text-xs">
                        {!pos
                          ? '已跳过此业务，如需填报请重新录制。'
                          : previewItem?.error
                            ? <span className="text-destructive">{previewItem.error.message}</span>
                            : <>
                              <span>{positionSummaryText(pos)}</span>
                              {previewItem?.address && (
                                <span className="ml-2 text-muted-foreground">
                                  {previewItem.sheet ? `${previewItem.sheet} · ` : ''}{previewItem.address}
                                </span>
                              )}
                            </>}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions className="shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={saving}
                        onClick={() => void beginSession([step], step)}
                      >
                        <RotateCcw aria-hidden="true" />重新录制
                      </Button>
                    </ItemActions>
                  </Item>
                </Fragment>
              })}
            </ItemGroup>
          </Card>
          {capturedCount === 0 && (
            <Alert><AlertDescription>尚未录制任何有效位置，请点击单行「重新录制」或取消。</AlertDescription></Alert>
          )}
        </div>
      )}

      {phase === 'error' && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage || '录制未完成，请重试。'}</AlertDescription>
        </Alert>
      )}

      <DialogFooter className="gap-2">
        {phase === 'recording' && session && <>
          {session.banner.showPrev && (
            <Button type="button" variant="outline" disabled={!session.banner.canPrev || acting} onClick={() => void sendControl('prev')}>
              上一步
            </Button>
          )}
          {session.banner.showSkip && (
            <Button type="button" variant="outline" disabled={!session.banner.canSkip || acting} onClick={() => void sendControl('skip')}>
              跳过
            </Button>
          )}
          <Button type="button" variant="ghost" disabled={acting} onClick={() => void cancelOrClose()}>
            {reRecordingStep ? '返回预览' : '取消录制'}
          </Button>
        </>}
        {phase === 'starting' && (
          <Button type="button" variant="outline" onClick={() => void cancelOrClose()}>取消</Button>
        )}
        {phase === 'error' && <>
          <Button type="button" variant="outline" onClick={() => void cancelOrClose()}>{reRecordingStep ? '返回预览' : '关闭'}</Button>
          <Button type="button" onClick={() => void beginSession(reRecordingStep ? [reRecordingStep] : steps, reRecordingStep)}>
            重新开始
          </Button>
        </>}
        {phase === 'preview' && <>
          <Button type="button" variant="outline" disabled={saving} onClick={() => void cancelOrClose()}>取消</Button>
          <Button type="button" disabled={saving || capturedCount === 0 || !!saveFailure?.conflict} onClick={() => void confirmSave()}>
            {saving ? '保存中…' : '确认保存'}
          </Button>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

export function PositionPreviewDialog({
  items,
  adapter,
  onReRecord,
  onClose,
  onCloseAutoFocus,
}: {
  items: readonly BusinessListItem[]
  adapter: SubmissionPositionAdapter
  onReRecord: (business: BusinessListItem) => void
  onClose: () => void
  onCloseAutoFocus?: (event: Event) => void
}) {
  const [loading, setLoading] = useState(true)
  const [result, setResult] = useState<RecordingPreviewResult | null>(null)
  const [error, setError] = useState('')
  const [reloadSeq, setReloadSeq] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    const previewInputs = items
      .filter(item => item.position.status === 'configured')
      .map(item => ({ businessId: item.id, name: item.name, position: item.position }))
    if (previewInputs.length === 0) {
      setLoading(false)
      setError('当前没有可预览的已定位业务。')
      return
    }
    adapter.previewPositions(previewInputs, { highlight: true })
      .then(data => { if (active) { setResult(data); setLoading(false) } })
      .catch(err => { if (active) { setError(err instanceof Error ? err.message : '预览位置失败，请重试。'); setLoading(false) } })
    return () => { active = false }
  }, [adapter, items, reloadSeq])

  useEffect(() => () => { void adapter.clearPreview().catch(() => {}) }, [adapter])

  const previewById = new Map((result?.items ?? []).map(item => [item.businessId, item]))

  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto sm:max-w-[540px]" onCloseAutoFocus={onCloseAutoFocus}>
      <DialogHeader className="pr-6">
        <DialogTitle>预览填报位置</DialogTitle>
        <DialogDescription>以下展示各业务在目标文档中的当前定位结果。</DialogDescription>
      </DialogHeader>
      {loading && (
        <div className="flex items-center gap-3 rounded-md border px-4 py-6 text-sm" role="status">
          <Spinner />
          <span>正在文档中高亮预览填写位置…</span>
        </div>
      )}
      {!loading && error && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{error}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => setReloadSeq(v => v + 1)}>重试</Button>
          </AlertDescription>
        </Alert>
      )}
      {!loading && result && (
        <div className="space-y-4">
          <Alert><AlertDescription>{previewBannerText(result)}</AlertDescription></Alert>
          <Card className="gap-0 overflow-hidden py-0 shadow-none">
            <ItemGroup aria-label="位置预览结果">
              {items.filter(item => item.position.status === 'configured').map((item, index) => {
                const entry = previewById.get(item.id)
                return <Fragment key={item.id}>
                  {index > 0 && <ItemSeparator />}
                  <Item size="sm" role="listitem" className="min-h-14 rounded-none border-0">
                    <ItemContent className="min-w-0">
                      <ItemTitle>
                        <span className="truncate">{item.name}</span>
                        {item.position.status === 'configured' && item.position.mode === 'fixed' && <Badge variant="secondary">固定间隔</Badge>}
                      </ItemTitle>
                      <ItemDescription className="line-clamp-none text-xs">
                        {entry?.error
                          ? <span className="text-destructive">{entry.error.message}</span>
                          : <>
                            <span>{positionSummaryText(item.position)}</span>
                            {entry?.address && (
                              <span className="ml-2 text-muted-foreground">
                                {entry.sheet ? `${entry.sheet} · ` : ''}{entry.address}
                              </span>
                            )}
                          </>}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions className="shrink-0">
                      <Button type="button" size="sm" variant="outline" onClick={() => onReRecord(item)}>
                        <RotateCcw aria-hidden="true" />重新录制
                      </Button>
                    </ItemActions>
                  </Item>
                </Fragment>
              })}
            </ItemGroup>
          </Card>
        </div>
      )}
      <DialogFooter>
        <Button type="button" onClick={onClose}>关闭</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
