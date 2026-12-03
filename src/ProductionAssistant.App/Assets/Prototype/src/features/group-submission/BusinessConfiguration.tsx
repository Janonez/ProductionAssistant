import { Fragment, useRef, useState } from 'react'
import { MoreHorizontal, Plus } from 'lucide-react'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../../components/ui/alert-dialog'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card } from '../../components/ui/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../components/ui/dropdown-menu'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemSeparator, ItemTitle } from '../../components/ui/item'
import { BusinessConfigDialog } from './BusinessConfigDialog'
import { PositionPreviewDialog, PositionRecorderDialog } from './BusinessPositionField'
import {
  positionSummaryText,
  type BusinessDataOption,
  type BusinessListItem,
  type ConfigurationSaveResult,
  type RecordingStepInput,
  type SaveConfiguration,
  type SubmissionConfiguration,
  type SubmissionPositionAdapter,
} from './business-configuration.types'

function badgeFor(item: BusinessListItem) {
  if (item.position.status === 'unconfigured') return { label: '待录制位置', variant: 'secondary' as const }
  if (item.position.status === 'invalid') return { label: '需重新录制', variant: 'secondary' as const }
  if (item.position.mode === 'fixed') return { label: '固定间隔', variant: 'secondary' as const }
  return null
}

function rowDescription(item: BusinessListItem) {
  const sourceLabel = item.dataSource?.label?.trim()
  const posText = positionSummaryText(item.position)
  return sourceLabel ? `${sourceLabel} · ${posText}` : posText
}

export function BusinessConfiguration({ items, dataOptions, adapter, save, refresh, canPick = false, connected = canPick }: {
  items: readonly BusinessListItem[]
  dataOptions: readonly BusinessDataOption[]
  adapter: SubmissionPositionAdapter
  save: SaveConfiguration
  refresh: () => Promise<SubmissionConfiguration | undefined>
  canPick?: boolean
  connected?: boolean
}) {
  const [editor, setEditor] = useState<{ business?: BusinessListItem } | null>(null)
  const [recorderSteps, setRecorderSteps] = useState<RecordingStepInput[] | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [removal, setRemoval] = useState<BusinessListItem | null>(null)
  const [removalError, setRemovalError] = useState<ConfigurationSaveResult>()
  const [removing, setRemoving] = useState(false)
  const newButton = useRef<HTMLButtonElement>(null), returnFocus = useRef<HTMLElement | null>(null), openingDialog = useRef(false)

  const configuredCount = items.filter(item => item.position.status === 'configured').length
  const needsRecording = items.filter(item => item.position.status !== 'configured')

  async function remove() {
    if (!removal || removing) return
    setRemoving(true)
    setRemovalError(undefined)
    const result = await save({ deleteBusinessId: removal.id })
    if (result.configuration) setRemoval(null)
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
    setPreviewOpen(false)
    setRecorderSteps(targets.map(item => ({ businessId: item.id, name: item.name })))
  }

  function openPreview(target: HTMLElement) {
    if (!canPick || configuredCount === 0) return
    returnFocus.current = target
    setPreviewOpen(true)
  }

  return <section aria-labelledby="business-configuration-title" className="min-w-0 space-y-3">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <h2 id="business-configuration-title" className="text-base font-semibold">业务配置</h2>
        {items.length > 0 && <span className="text-sm text-muted-foreground">{configuredCount}/{items.length} 已定位</span>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {items.length > 0 && needsRecording.length > 0 && (
          <Button size="sm" disabled={!canPick} onClick={event => openRecorder(needsRecording, event.currentTarget)}>录制填写位置</Button>
        )}
        {items.length > 0 && needsRecording.length === 0 && (
          <Button size="sm" variant="outline" disabled={!canPick} onClick={event => openPreview(event.currentTarget)}>预览位置</Button>
        )}
        <Button ref={newButton} size="sm" variant={items.length ? 'outline' : 'default'} disabled={!connected} onClick={event => openAdd(event.currentTarget)}>
          <Plus aria-hidden="true" />添加业务
        </Button>
      </div>
    </header>

    {items.length > 0 && !canPick && (
      <Alert><AlertDescription>请先完成网页配置并登录</AlertDescription></Alert>
    )}

    {items.length ? (
      <Card className="gap-0 overflow-hidden py-0 shadow-none">
        <ItemGroup aria-label="业务列表">
          {items.map((item, index) => {
            const badge = badgeFor(item)
            const needsRecord = item.position.status !== 'configured'
            return <Fragment key={item.id}>
              {index > 0 && <ItemSeparator />}
              <Item size="sm" role="listitem" className="min-h-14 rounded-none border-0">
                <ItemContent className="min-w-0">
                  <ItemTitle>
                    <span className="min-w-0 truncate">{item.name}</span>
                    {badge && <Badge variant={badge.variant}>{badge.label}</Badge>}
                  </ItemTitle>
                  <ItemDescription className="line-clamp-none text-xs">{rowDescription(item)}</ItemDescription>
                </ItemContent>
                <ItemActions className="shrink-0">
                  {needsRecord && (
                    <Button type="button" size="sm" variant="outline" disabled={!canPick} onClick={event => openRecorder([item], event.currentTarget)}>
                      录制
                    </Button>
                  )}
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        aria-label={'更多操作：' + item.name}
                        onFocus={event => { returnFocus.current = event.currentTarget }}
                        onPointerDown={event => { returnFocus.current = event.currentTarget }}
                      >
                        <MoreHorizontal aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" onCloseAutoFocus={event => { if (openingDialog.current) event.preventDefault() }}>
                      <DropdownMenuItem disabled={!canPick} onSelect={() => { openingDialog.current = true; openRecorder([item]) }}>重新录制位置</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => { openingDialog.current = true; setEditor({ business: item }) }}>编辑</DropdownMenuItem>
                      <DropdownMenuItem variant="destructive" onSelect={() => { openingDialog.current = true; setRemovalError(undefined); setRemoval(item) }}>删除</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </ItemActions>
              </Item>
            </Fragment>
          })}
        </ItemGroup>
      </Card>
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

    {previewOpen && (
      <PositionPreviewDialog
        items={items}
        adapter={adapter}
        onReRecord={business => openRecorder([business])}
        onClose={() => setPreviewOpen(false)}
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
  </section>
}
