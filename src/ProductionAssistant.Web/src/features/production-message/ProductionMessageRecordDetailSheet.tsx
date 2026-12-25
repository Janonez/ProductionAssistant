import { useState } from 'react'
import { AlertTriangle, Copy, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '../../components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../components/ui/alert-dialog'
import { Button } from '../../components/ui/button'
import { handleFloatingOpenAutoFocus } from '../../components/ui/focus'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '../../components/ui/sheet'
import { renderRecordSyncStatusBadge } from './ProductionMessageRecordsView'
import type { ProductionLogRecord } from './types'

export interface ProductionMessageRecordDetailSheetProps {
  record: ProductionLogRecord | null
  open: boolean
  onOpenChange: (open: boolean) => void
  syncing: boolean
  onRetrySync: (record: ProductionLogRecord, confirmUncertain?: boolean) => Promise<void>
  onBackfillToEntry: (record: ProductionLogRecord) => void
}

function formatCreatedAtSeconds(isoString: string): string {
  if (!isoString) return '—'
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return '—'
  const yyyy = date.getFullYear()
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`
}

function resolveSyncButtonLabel(status: ProductionLogRecord['syncStatus'], syncing: boolean): string {
  if (syncing || status === '同步中') return '同步中…'
  if (status === '同步失败') return '重试帆软同步'
  if (status === '状态未知') return '重新同步至内网'
  if (status === '已同步') return '再次同步'
  return '同步至内网'
}

function resolveEmptySyncNoteText(status: ProductionLogRecord['syncStatus']): string {
  if (status === null || status === undefined) return '历史记录无同步说明'
  if (status === '未同步') return '尚未同步至内网日报'
  if (status === '状态未知') return '上次同步结果未知，请到内网核对'
  return '—'
}

export function ProductionMessageRecordDetailSheet({
  record,
  open,
  onOpenChange,
  syncing,
  onRetrySync,
  onBackfillToEntry,
}: ProductionMessageRecordDetailSheetProps) {
  const [confirmUncertainOpen, setConfirmUncertainOpen] = useState(false)

  async function handleCopyRawMessage() {
    if (!record?.rawMessage) return
    try {
      await navigator.clipboard?.writeText(record.rawMessage)
    } catch {
      // Ignore clipboard permission errors in non-secure test contexts.
    }
    toast.success('已复制原始消息')
  }

  function handleSyncClick() {
    if (!record || syncing) return
    if (record.syncStatus === '状态未知') {
      setConfirmUncertainOpen(true)
      return
    }
    void onRetrySync(record, false)
  }

  const isPrimarySync =
    record?.syncStatus === '未同步' ||
    record?.syncStatus === null ||
    record?.syncStatus === '同步失败'

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          belowTitleBar
          aria-label="记录详情"
          className="flex h-[calc(100svh-44px)] w-[min(460px,100%)] max-w-none flex-col gap-0 p-0 sm:max-w-[460px]"
        >
          {record && (
            <>
              <SheetHeader className="shrink-0 border-b border-border px-5 py-4 pr-11">
                <SheetTitle className="text-base font-semibold">记录详情</SheetTitle>
                <SheetDescription className="text-xs tabular-nums">
                  {record.date || '未标注日期'} · {record.biz || '下料'}
                </SheetDescription>
              </SheetHeader>

              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-4">
                <section className="space-y-2">
                  <div className="flex min-h-7 items-center justify-between">
                    <h3 className="text-xs font-semibold text-muted-foreground">原始消息</h3>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={!record.rawMessage}
                      onClick={() => void handleCopyRawMessage()}
                      className="h-7 gap-1 px-2 text-xs"
                    >
                      <Copy className="size-3.5" aria-hidden="true" />
                      复制
                    </Button>
                  </div>
                  <div className="rounded-xl border border-border bg-surface-group px-3.5 py-2.5 text-sm">
                    {record.rawMessage ? (
                      <p className="break-words whitespace-pre-wrap text-foreground">
                        {record.rawMessage}
                      </p>
                    ) : (
                      <p className="text-muted-foreground">无原始消息（手动录入或历史记录）</p>
                    )}
                  </div>
                </section>

                <section className="space-y-2">
                  <h3 className="flex min-h-7 items-center text-xs font-semibold text-muted-foreground">
                    结构化数据
                  </h3>
                  <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface-group text-sm">
                    <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                      <span className="shrink-0 text-muted-foreground">日期</span>
                      <span className="text-right text-foreground tabular-nums">
                        {record.date || '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                      <span className="shrink-0 text-muted-foreground">业务</span>
                      <span className="text-right text-foreground">{record.biz || '下料'}</span>
                    </div>
                    <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                      <span className="shrink-0 text-muted-foreground">排班</span>
                      <span className="text-right text-foreground">{record.shift || '—'}</span>
                    </div>
                    <div className="flex items-start justify-between gap-4 px-3.5 py-2.5">
                      <span className="shrink-0 text-muted-foreground">项目</span>
                      <span className="text-right break-words text-foreground">
                        {record.proj || '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                      <span className="shrink-0 text-muted-foreground">数量</span>
                      <span className="text-right text-foreground tabular-nums">{record.n} 张</span>
                    </div>
                    <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                      <span className="shrink-0 text-muted-foreground">下料重量</span>
                      <span className="text-right text-foreground tabular-nums">
                        {record.w.toFixed(2)} 吨
                      </span>
                    </div>
                  </div>
                </section>

                <section className="space-y-2">
                  <h3 className="flex min-h-7 items-center text-xs font-semibold text-muted-foreground">
                    写入与内网同步回执
                  </h3>
                  <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface-group text-sm">
                    <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                      <span className="inline-flex items-center gap-1.5 text-foreground">
                        <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />
                        <span>已写入数据库</span>
                      </span>
                      <span className="text-right text-xs text-muted-foreground tabular-nums">
                        {formatCreatedAtSeconds(record.createdTime)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                      <span className="shrink-0 text-muted-foreground">记录编号</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {record.recordId}
                      </span>
                    </div>
                    <div className="space-y-1.5 px-3.5 py-2.5">
                      <div className="flex items-center justify-between gap-4">
                        <span className="shrink-0 text-muted-foreground">内网同步</span>
                        {renderRecordSyncStatusBadge(record.syncStatus, syncing)}
                      </div>
                      <p className="text-xs break-words whitespace-pre-wrap text-muted-foreground">
                        {record.syncNote || resolveEmptySyncNoteText(record.syncStatus)}
                      </p>
                    </div>
                  </div>

                  {record.syncStatus === '状态未知' && !syncing && (
                    <Alert className="border-warning/30 bg-warning/10">
                      <AlertTriangle className="size-4 text-warn-text" aria-hidden="true" />
                      <AlertDescription className="text-xs text-warn-text">
                        请先到内网核对当前日期的填报结果，确认后再决定是否重新同步。
                      </AlertDescription>
                    </Alert>
                  )}
                </section>
              </div>

              <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-background px-5 py-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onBackfillToEntry(record)}
                >
                  回填到录入区
                </Button>
                <Button
                  type="button"
                  variant={isPrimarySync ? 'default' : 'outline'}
                  size="sm"
                  disabled={syncing}
                  onClick={handleSyncClick}
                >
                  {syncing && <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />}
                  {resolveSyncButtonLabel(record.syncStatus, syncing)}
                </Button>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      <AlertDialog open={confirmUncertainOpen} onOpenChange={setConfirmUncertainOpen}>
        <AlertDialogContent
          tabIndex={-1}
          className="outline-none"
          onOpenAutoFocus={(event) => handleFloatingOpenAutoFocus(event)}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>确认重新同步至内网？</AlertDialogTitle>
            <AlertDialogDescription>
              该记录上次同步结果未知，请先在内网核对后再操作；继续将基于当前记录重新比对并覆写差异单元格。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmUncertainOpen(false)
                if (record) {
                  void onRetrySync(record, true)
                }
              }}
            >
              确认同步
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
