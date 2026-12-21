import { Fragment, useEffect, useRef, useState } from 'react'
import { AlertTriangle, MoreHorizontal, Plus, RotateCcw, XCircle } from 'lucide-react'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../../components/ui/alert-dialog'
import { Button } from '../../components/ui/button'
import { Checkbox } from '../../components/ui/checkbox'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../components/ui/dropdown-menu'
import { Item, ItemActions, ItemContent, ItemGroup, ItemTitle } from '../../components/ui/item'
import { Spinner } from '../../components/ui/spinner'
import { BusinessConfigDialog } from './BusinessConfigDialog'
import { permissionDisplay, PositionRecorderDialog } from './BusinessPositionField'
import {
  formatCompactPositionMeta,
  formatPositionBadge,
  formatSourceBrief,
  toPositionVerification,
  type BusinessDataOption,
  type BusinessListItem,
  type BusinessPositionUpdate,
  type ConfigurationSaveResult,
  type ConfiguredPosition,
  type RecordingStepInput,
  type SaveConfiguration,
  type SubmissionCatalogTable,
  type SubmissionConfiguration,
  type SubmissionPositionAdapter,
} from './business-configuration.types'

export function BusinessConfiguration({
  items,
  dataOptions,
  catalogTables,
  catalogStatus = 'ready',
  catalogError,
  connectionName,
  openSettings,
  adapter,
  save,
  refresh,
  canPick = false,
  connected = canPick,
}: {
  items: readonly BusinessListItem[]
  dataOptions: readonly BusinessDataOption[]
  catalogTables?: readonly SubmissionCatalogTable[]
  catalogStatus?: 'ready' | 'unconfigured' | 'error'
  catalogError?: string | null
  connectionName?: string | null
  openSettings?: () => void
  adapter: SubmissionPositionAdapter
  save: SaveConfiguration
  refresh: () => Promise<SubmissionConfiguration | undefined>
  canPick?: boolean
  connected?: boolean
}) {
  const [editor, setEditor] = useState<{ business?: BusinessListItem } | null>(null)
  const [recorderSteps, setRecorderSteps] = useState<RecordingStepInput[] | null>(null)
  const [checking, setChecking] = useState(false)
  const [checkError, setCheckError] = useState('')
  const [saveConflict, setSaveConflict] = useState(false)
  const [removal, setRemoval] = useState<BusinessListItem | null>(null)
  const [removalError, setRemovalError] = useState<ConfigurationSaveResult>()
  const [removing, setRemoving] = useState(false)
  const [managing, setManaging] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [batchRemovalOpen, setBatchRemovalOpen] = useState(false)
  const [batchRemovalError, setBatchRemovalError] = useState<ConfigurationSaveResult>()
  const [batchRemoving, setBatchRemoving] = useState(false)
  const [refreshingCatalog, setRefreshingCatalog] = useState(false)
  const newButton = useRef<HTMLButtonElement>(null), returnFocus = useRef<HTMLElement | null>(null), openingDialog = useRef(false)
  const verifySeq = useRef(0)
  const hasRemotePreview = useRef(false)
  const mounted = useRef(true)
  const adapterRef = useRef(adapter)
  const prevAdapter = useRef(adapter)
  const prevCanPick = useRef(canPick)
  adapterRef.current = adapter

  const configuredCount = items.filter(item => item.position.status === 'configured').length
  const needsRecording = items.filter(item => item.position.status !== 'configured')
  const selectedSet = new Set(selectedIds.filter(id => items.some(item => item.id === id)))
  const selectedItems = items.filter(item => selectedSet.has(item.id))
  const allSelected = items.length > 0 && selectedItems.length === items.length
  const someSelected = selectedItems.length > 0 && selectedItems.length < items.length

  function clearErrorAndRemote() {
    verifySeq.current += 1
    setChecking(false)
    setCheckError('')
    setSaveConflict(false)
    if (hasRemotePreview.current) {
      hasRemotePreview.current = false
      void adapterRef.current.clearPreview().catch(() => {})
    }
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (hasRemotePreview.current) {
        hasRemotePreview.current = false
        void adapterRef.current.clearPreview().catch(() => {})
      }
    }
  }, [])

  useEffect(() => {
    if (prevAdapter.current !== adapter) {
      const prior = prevAdapter.current
      prevAdapter.current = adapter
      verifySeq.current += 1
      setChecking(false)
      setCheckError('')
      setSaveConflict(false)
      if (hasRemotePreview.current) {
        hasRemotePreview.current = false
        void prior.clearPreview().catch(() => {})
      }
    }
  }, [adapter])

  useEffect(() => {
    const droppedConnection = prevCanPick.current && !canPick
    prevCanPick.current = canPick
    if ((droppedConnection || configuredCount === 0) && (checkError || checking || hasRemotePreview.current)) {
      clearErrorAndRemote()
    }
  }, [canPick, configuredCount, checkError, checking])

  function toggleSelect(id: string, checked: boolean) {
    setSelectedIds(current => {
      const next = new Set(current.filter(existingId => items.some(item => item.id === existingId)))
      if (checked) next.add(id)
      else next.delete(id)
      return [...next]
    })
  }

  async function removeBatch() {
    if (selectedItems.length === 0 || batchRemoving) return
    setBatchRemoving(true)
    setBatchRemovalError(undefined)
    const result = await save({ deleteBusinessIds: selectedItems.map(item => item.id) })
    if (result.configuration) {
      setBatchRemovalOpen(false)
      setSelectedIds([])
      setCheckError('')
      setSaveConflict(false)
      if (result.configuration.businesses.length === 0) {
        setManaging(false)
      }
    } else {
      setBatchRemovalError(result)
    }
    setBatchRemoving(false)
  }

  async function refreshCatalog() {
    if (refreshingCatalog) return
    setRefreshingCatalog(true)
    try {
      await refresh()
    } finally {
      setRefreshingCatalog(false)
    }
  }

  async function remove() {
    if (!removal || removing) return
    setRemoving(true)
    setRemovalError(undefined)
    const result = await save({ deleteBusinessId: removal.id })
    if (result.configuration) {
      setRemoval(null)
      setCheckError('')
      setSaveConflict(false)
    }
    else setRemovalError(result)
    setRemoving(false)
  }

  function restoreFocus(event: Event) {
    event.preventDefault(); openingDialog.current = false
    if (returnFocus.current?.isConnected) returnFocus.current.focus()
    else newButton.current?.focus()
  }

  function openAdd(target: HTMLElement) {
    returnFocus.current = target
    setEditor({})
  }

  function openRecorder(targets: readonly { id: string; name: string }[], target?: HTMLElement) {
    if (!canPick || targets.length === 0) return
    if (target) returnFocus.current = target
    hasRemotePreview.current = false
    setCheckError('')
    setSaveConflict(false)
    setRecorderSteps(targets.map(item => ({ businessId: item.id, name: item.name })))
  }

  async function runVerification() {
    if (!canPick || configuredCount === 0 || checking) return
    const configuredItems = items.filter(
      (item): item is BusinessListItem & { position: ConfiguredPosition } => item.position.status === 'configured',
    )
    if (configuredItems.length === 0) return
    const previewInputs = configuredItems.map(item => ({
      businessId: item.id,
      name: item.name,
      position: item.position,
    }))
    const seq = ++verifySeq.current
    setChecking(true)
    setCheckError('')
    setSaveConflict(false)
    try {
      const data = await adapter.previewPositions(previewInputs, { highlight: true })
      if (!mounted.current || seq !== verifySeq.current) return
      hasRemotePreview.current = true
      const byId = new Map(data.items.map(entry => [entry.businessId, entry]))
      const checkedAt = new Date().toISOString()
      const updates: BusinessPositionUpdate[] = configuredItems.map(item => ({
        id: item.id,
        position: {
          ...item.position,
          verification: toPositionVerification(byId.get(item.id), data.sheet, checkedAt),
        },
      }))
      const saved = await save({ businessPositions: updates })
      if (!mounted.current || seq !== verifySeq.current) return
      if (!saved.configuration) {
        setSaveConflict(Boolean(saved.conflict))
        setCheckError(saved.error || '核对结果保存失败，请重试。')
      }
    } catch (err) {
      if (!mounted.current || seq !== verifySeq.current) return
      setCheckError(err instanceof Error ? err.message : '核对位置失败，请重试。')
    } finally {
      if (mounted.current && seq === verifySeq.current) {
        setChecking(false)
      }
    }
  }

  return <section aria-labelledby="business-configuration-title" className="min-w-0 space-y-2">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-baseline gap-2">
        <h2 id="business-configuration-title" className="pa-settings-group-title mb-0 text-foreground">业务</h2>
        {items.length > 0 && <span className="text-xs text-neutral-600 tabular-nums dark:text-neutral-400">{configuredCount} / {items.length} 已定位</span>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {managing && items.length > 0 ? (
          <Button type="button" size="sm" variant="ghost" className="h-7 rounded-md px-2.5 text-xs font-medium text-neutral-600 hover:bg-black/[0.04] hover:text-neutral-900 active:scale-[0.99] focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:outline-none dark:text-neutral-300 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100" onClick={() => { setManaging(false); setSelectedIds([]) }}>完成管理</Button>
        ) : (
          <>
            {items.length > 0 && needsRecording.length > 0 && (
              <Button type="button" size="sm" variant="ghost" className="h-7 rounded-md px-2.5 text-xs font-medium text-neutral-600 hover:bg-black/[0.04] hover:text-neutral-900 active:scale-[0.99] focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:outline-none dark:text-neutral-300 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100" disabled={!canPick} onClick={event => openRecorder(needsRecording, event.currentTarget)}>录制填写位置</Button>
            )}
            {configuredCount > 0 && (
              <Button type="button" size="sm" variant="ghost" className="h-7 rounded-md px-2.5 text-xs font-medium text-neutral-600 hover:bg-black/[0.04] hover:text-neutral-900 active:scale-[0.99] focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:outline-none dark:text-neutral-300 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100" disabled={!canPick || checking} onClick={() => void runVerification()}>
                {checking ? <><Spinner />核对中…</> : '核对位置'}
              </Button>
            )}
            {items.length > 0 && (
              <Button type="button" size="sm" variant="ghost" className="h-7 rounded-md px-2.5 text-xs font-medium text-neutral-600 hover:bg-black/[0.04] hover:text-neutral-900 active:scale-[0.99] focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:outline-none dark:text-neutral-300 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100" onClick={() => { setSelectedIds([]); setManaging(true) }}>批量管理</Button>
            )}
            {items.length > 0 && <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />}
            <Button ref={newButton} type="button" size="sm" variant="ghost" className="h-7 gap-1 rounded-md bg-blue-500/10 px-2.5 text-xs font-medium text-blue-600 hover:bg-blue-500/15 active:scale-[0.99] focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:outline-none dark:bg-blue-500/15 dark:text-blue-400 dark:hover:bg-blue-500/20" disabled={!connected} onClick={event => openAdd(event.currentTarget)}>
              <Plus className="size-3.5" aria-hidden="true" />添加业务
            </Button>
          </>
        )}
      </div>
    </header>

    {items.length > 0 && !canPick && (
      <Alert><AlertDescription>请先完成网页配置并登录</AlertDescription></Alert>
    )}

    {catalogStatus !== 'ready' && (
      <Alert variant={catalogStatus === 'error' ? 'destructive' : 'default'}>
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {catalogStatus === 'unconfigured'
              ? '尚未配置数据库连接，无法拉取最新数据表与字段。'
              : (catalogError || '读取数据表目录失败，请检查数据库连接或刷新重试。')}
          </span>
          <span className="flex items-center gap-2">
            <Button type="button" size="sm" variant="outline" disabled={refreshingCatalog} onClick={() => void refreshCatalog()}>
              {refreshingCatalog ? '刷新中…' : '刷新数据源'}
            </Button>
            {openSettings && (
              <Button type="button" size="sm" variant="outline" onClick={openSettings}>前往连接设置</Button>
            )}
          </span>
        </AlertDescription>
      </Alert>
    )}

    {checkError && (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>{checkError}</span>
          <span className="flex items-center gap-2">
            {saveConflict && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={async () => {
                  if (await refresh()) {
                    setCheckError('')
                    setSaveConflict(false)
                  }
                }}
              >
                刷新配置
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" disabled={!canPick || checking} onClick={() => void runVerification()}>
              重试
            </Button>
          </span>
        </AlertDescription>
      </Alert>
    )}

    {items.length ? (
      <div className="@container overflow-hidden rounded-xl border border-border bg-surface-group">
        {managing && (
          <div role="toolbar" aria-label="批量管理操作" className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-4 py-2">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <Checkbox
                aria-label="全选业务"
                checked={allSelected ? true : someSelected ? 'indeterminate' : false}
                onCheckedChange={value => setSelectedIds(value === true ? items.map(item => item.id) : [])}
              />
              <span>已选 {selectedItems.length}/{items.length} 项</span>
            </label>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canPick || selectedItems.length === 0}
                onClick={event => {
                  const targets = selectedItems
                  setManaging(false)
                  setSelectedIds([])
                  openRecorder(targets, event.currentTarget)
                }}
              >
                批量录制位置
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={selectedItems.length === 0}
                onClick={() => {
                  setBatchRemovalError(undefined)
                  setBatchRemovalOpen(true)
                }}
              >
                批量删除
              </Button>
            </div>
          </div>
        )}
        <ItemGroup aria-label="业务列表">
          {items.map((item, index) => {
            const posBadge = formatPositionBadge(item.position)
            const sourceBrief = formatSourceBrief(item.dataSource)
            const sourceNeedsRebind = item.dataSourceStatus === 'needs_rebind'
            const configuredPosition = item.position.status === 'configured' ? item.position : null
            const needsRecord = configuredPosition === null
            const verification = configuredPosition?.verification ?? undefined
            const permDisplay = verification?.status === 'ok' ? permissionDisplay(verification.permission) : null
            const needsReRecordAction = Boolean(
              configuredPosition && (
                verification?.status === 'error' ||
                (verification?.status === 'ok' && (verification.missingDates?.length ?? 0) > 0)
              ),
            )
            const isSelected = selectedSet.has(item.id)
            const rowStatus: { label: string; tone: 'success' | 'warning' | 'destructive' } | null = sourceNeedsRebind
              ? { label: '待重绑', tone: 'destructive' }
              : item.position.status === 'unconfigured'
                ? { label: '待录制位置', tone: 'warning' }
                : item.position.status === 'invalid'
                  ? { label: '需重新录制', tone: 'destructive' }
                  : configuredPosition && !verification
                    ? { label: '待核对', tone: 'warning' }
                    : configuredPosition && verification?.status === 'error'
                      ? { label: '定位异常', tone: 'destructive' }
                      : configuredPosition && verification?.status === 'ok'
                        ? permDisplay
                          ? {
                              label: permDisplay.badgeLabel,
                              tone: permDisplay.badgeVariant === 'success'
                                ? 'success'
                                : permDisplay.badgeVariant === 'destructive'
                                  ? 'destructive'
                                  : 'warning',
                            }
                          : { label: '已核对', tone: 'success' }
                        : null
            const compactMeta = configuredPosition && verification?.status === 'ok'
              ? (formatCompactPositionMeta(verification, configuredPosition.mode) || '已识别填报位置')
              : configuredPosition
                ? posBadge.label
                : ''
            const compactMetaTitle = configuredPosition && verification?.status !== 'ok' ? posBadge.title : undefined
            const errorText = configuredPosition && verification?.status === 'error'
              ? (verification.error?.message || '定位异常，请重新录制')
              : ''
            return <Fragment key={item.id}>
              {index > 0 && <div aria-hidden="true" className="mx-4 h-px bg-black/[0.06] dark:bg-white/[0.08]" />}
              <Item size="sm" role="listitem" className="min-h-14 flex-nowrap items-center gap-3 rounded-none border-0 px-4 py-3">
                {managing && (
                  <Checkbox
                    aria-label={'选择业务：' + item.name}
                    checked={isSelected}
                    onCheckedChange={value => toggleSelect(item.id, value === true)}
                  />
                )}
                <div className="flex min-w-0 flex-1 flex-col gap-1 @[560px]:flex-row @[560px]:items-center @[560px]:gap-4">
                  <ItemContent className="min-w-0 flex-1 gap-0.5">
                    <ItemTitle className="block min-w-0 truncate text-[13.5px] font-medium text-foreground">{item.name}</ItemTitle>
                    {(sourceBrief || permDisplay?.message || errorText) && (
                      <div data-slot="position-line" className="truncate text-xs text-neutral-600 dark:text-neutral-400">
                        {sourceBrief && <span>{sourceBrief}</span>}
                        {errorText && (
                          <span className="text-danger-text">{sourceBrief ? ' · ' : ''}{errorText}</span>
                        )}
                        {!errorText && permDisplay?.message && (
                          <span data-slot="position-permission-note" className={permDisplay.blocked ? 'text-destructive' : ''}>
                            {sourceBrief ? ' · ' : ''}{permDisplay.message}
                          </span>
                        )}
                      </div>
                    )}
                  </ItemContent>
                  {compactMeta && (
                    <div
                      data-slot="position-meta"
                      title={compactMetaTitle}
                      className="shrink-0 truncate text-xs text-neutral-600 tabular-nums dark:text-neutral-400 @[560px]:min-w-[180px] @[560px]:text-right"
                    >
                      {compactMeta}
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {rowStatus && (
                    <div className="flex min-w-[76px] shrink-0 items-center justify-end @[560px]:justify-start">
                      {rowStatus.tone === 'success' ? (
                        <span data-slot="badge" data-variant="success" className="inline-flex items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-400">
                          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
                          {rowStatus.label}
                        </span>
                      ) : rowStatus.tone === 'warning' ? (
                        <span data-slot="badge" data-variant="warning" className="inline-flex w-fit shrink-0 items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                          <AlertTriangle aria-hidden="true" className="size-3 shrink-0" />
                          {rowStatus.label}
                        </span>
                      ) : (
                        <span data-slot="badge" data-variant="destructive" className="inline-flex w-fit shrink-0 items-center gap-1 rounded-full bg-red-500/12 px-2 py-0.5 text-xs font-medium text-red-700 dark:text-red-400">
                          <XCircle aria-hidden="true" className="size-3 shrink-0" />
                          {rowStatus.label}
                        </span>
                      )}
                    </div>
                  )}
                  {!managing && (
                    <ItemActions className="shrink-0 gap-1.5">
                      {sourceNeedsRebind && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 rounded-md px-2.5 text-xs font-medium"
                          onClick={event => {
                            returnFocus.current = event.currentTarget
                            setEditor({ business: item })
                          }}
                        >
                          重绑来源
                        </Button>
                      )}
                      {needsRecord && (
                        <Button type="button" size="sm" variant="outline" className="h-7 rounded-md px-2.5 text-xs font-medium" disabled={!canPick} onClick={event => openRecorder([item], event.currentTarget)}>
                          录制
                        </Button>
                      )}
                      {!needsRecord && needsReRecordAction && (
                        <Button type="button" size="sm" variant="outline" className="h-7 rounded-md px-2.5 text-xs font-medium" disabled={!canPick} onClick={event => openRecorder([item], event.currentTarget)}>
                          <RotateCcw className="size-3.5" aria-hidden="true" />重新录制
                        </Button>
                      )}
                      <DropdownMenu modal={false}>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 rounded-md text-neutral-600 hover:bg-black/[0.05] hover:text-neutral-900 active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-blue-500/50 focus-visible:outline-none dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                            aria-label={`${item.name}更多操作`}
                            onFocus={event => { returnFocus.current = event.currentTarget }}
                            onPointerDown={event => { returnFocus.current = event.currentTarget }}
                          >
                            <MoreHorizontal className="size-4" aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" onCloseAutoFocus={event => { if (openingDialog.current) event.preventDefault() }}>
                          <DropdownMenuItem disabled={!canPick} onSelect={() => { openingDialog.current = true; openRecorder([item]) }}>重新录制位置</DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => { openingDialog.current = true; setEditor({ business: item }) }}>编辑</DropdownMenuItem>
                          <DropdownMenuItem variant="destructive" onSelect={() => { openingDialog.current = true; setRemovalError(undefined); setRemoval(item) }}>删除</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </ItemActions>
                  )}
                </div>
              </Item>
            </Fragment>
          })}
        </ItemGroup>
      </div>
    ) : connected ? (
      <button type="button" className="w-full rounded-md border border-dashed px-4 py-2 text-left text-sm hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring" onClick={event => openAdd(event.currentTarget)}>
        <span className="block font-medium">尚无业务</span>
        <span className="block text-muted-foreground">勾选需要填报的数据来源后，直接在文档里点击对应格子即可完成定位。</span>
      </button>
    ) : (
      <p className="rounded-md border border-dashed bg-muted/40 px-4 py-3 text-sm text-muted-foreground">连接文档后方可添加业务</p>
    )}

    {editor && (
      <BusinessConfigDialog
        business={editor.business}
        existingItems={items}
        dataOptions={dataOptions}
        catalogTables={catalogTables}
        catalogStatus={catalogStatus}
        catalogError={catalogError}
        connectionName={connectionName}
        openSettings={openSettings}
        canPick={canPick}
        refresh={refresh}
        onAddMany={businesses => save({ businesses })}
        onAddedAndRecord={created => {
          setEditor(null)
          if (canPick && created.length > 0) {
            setRecorderSteps(created.map(item => ({ businessId: item.id, name: item.name })))
          }
        }}
        onSave={business => save({ business })}
        onCancel={() => setEditor(null)}
        onCloseAutoFocus={restoreFocus}
      />
    )}

    {recorderSteps && (
      <PositionRecorderDialog
        steps={recorderSteps}
        adapter={adapter}
        onSavePositions={businessPositions => save({ businessPositions })}
        onRefreshConfig={refresh}
        onClose={() => setRecorderSteps(null)}
        onCloseAutoFocus={restoreFocus}
      />
    )}

    <AlertDialog open={!!removal} onOpenChange={open => { if (!open && !removing) setRemoval(null) }}>
      <AlertDialogContent onCloseAutoFocus={restoreFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>删除业务</AlertDialogTitle>
          <AlertDialogDescription>确定删除“{removal?.name}”吗？删除后无法恢复。</AlertDialogDescription>
        </AlertDialogHeader>
        {removalError && (
          <Alert variant="destructive">
            <AlertDescription>
              {removalError.fieldErrors?.deleteBusinessId ?? removalError.error ?? '删除失败。'}
              {removalError.conflict && <Button variant="outline" size="sm" onClick={async () => { if (await refresh()) setRemovalError(undefined) }}>刷新配置</Button>}
            </AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={removing}>取消</AlertDialogCancel>
          <Button variant="destructive" disabled={removing || removalError?.conflict} onClick={() => void remove()}>
            {removing ? '删除中…' : '删除业务'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <AlertDialog open={batchRemovalOpen} onOpenChange={open => { if (!open && !batchRemoving) setBatchRemovalOpen(false) }}>
      <AlertDialogContent onCloseAutoFocus={restoreFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>批量删除业务</AlertDialogTitle>
          <AlertDialogDescription>
            确定删除选中的 {selectedItems.length} 项业务（{selectedItems.slice(0, 3).map(item => `“${item.name}”`).join('、')}{selectedItems.length > 3 ? ' 等' : ''}）吗？删除后无法恢复。
          </AlertDialogDescription>
        </AlertDialogHeader>
        {batchRemovalError && (
          <Alert variant="destructive">
            <AlertDescription>
              {batchRemovalError.fieldErrors?.deleteBusinessIds ?? batchRemovalError.error ?? '批量删除失败。'}
              {batchRemovalError.conflict && (
                <Button variant="outline" size="sm" onClick={async () => { if (await refresh()) setBatchRemovalError(undefined) }}>刷新配置</Button>
              )}
            </AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={batchRemoving}>取消</AlertDialogCancel>
          <Button variant="destructive" disabled={batchRemoving || batchRemovalError?.conflict || selectedItems.length === 0} onClick={() => void removeBatch()}>
            {batchRemoving ? '删除中…' : '确认批量删除'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
}
