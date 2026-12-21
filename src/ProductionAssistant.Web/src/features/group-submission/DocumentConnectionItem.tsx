import { AlertTriangle, ExternalLink, FileText, MoreHorizontal, XCircle } from 'lucide-react'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Item, ItemMedia, ItemContent, ItemTitle, ItemActions } from '../../components/ui/item'
import { Spinner } from '../../components/ui/spinner'
import { Tooltip, TooltipTrigger, TooltipContent } from '../../components/ui/tooltip'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '../../components/ui/dropdown-menu'

export type TencentSessionStatus = {
  state: 'closed' | 'login-required' | 'authenticated' | 'access-denied' | 'loading' | 'unverified' | 'unavailable' | 'profile-busy'
  browserOpen: boolean
  authentication: 'unknown' | 'required' | 'authenticated'
  documentAccess: 'unknown' | 'allowed' | 'denied'
  editPermission: 'unknown' | 'read-only' | 'editable'
  verifiedAt: string | null
  message: string
  code?: string | null
  recoveryHint?: string | null
  sessionGeneration?: number
  sessionScope?: string | null
  targetDocumentUrl?: string | null
  configRevision?: number | null
  authenticationSource?: 'server' | null
  authenticationObservedAt?: string | null
  authenticationReason?: string | null
  authenticationStale?: boolean
  authenticationPreviouslyConfirmed?: boolean
  documentIdentity?: string | null
  documentType?: string
  documentName?: string | null
  documentCheckedAt?: string | null
  interaction?: 'none' | 'qr' | 'manual'
  loginState?: 'starting-browser' | 'getting-qr' | 'consent' | 'waiting' | 'scanned' | 'confirming' | 'expired' | 'rejected' | 'authenticated' | 'failed' | 'timeout' | 'cancelled'
  loginOperationId?: string | null
  loginWaitUntil?: string | null
  qrImage?: string | null
  pageGeneration?: number
}

// Account, document permission and target eligibility remain separate facts.
export type DocumentSessionEvidence = Omit<TencentSessionStatus, 'editPermission'> & {
  editPermission: 'unknown' | 'read-only' | 'editable'
  documentName?: string | null
  authenticationSource?: 'server' | null
}

export type ConnectionStatus = 'unconfigured' | 'loadingSummary' | 'summaryUnavailable' | 'notConnected' | 'checking' | 'connected' | 'notLoggedIn' | 'invalidLink' | 'readOnly' | 'accessDenied'
export type DocumentConnectionState = { state: ConnectionStatus; documentName?: string; checkedAt?: string; reason?: string }
export type ConnectionAction = 'connect' | 'readSummary' | 'check' | 'open' | 'replace'
const states: Record<ConnectionStatus, { label?: string; action?: ConnectionAction; button?: string; variant?: 'outline' | 'success' | 'warning' | 'destructive'; className?: string }> = {
  unconfigured: { action: 'connect', button: '连接' },
  loadingSummary: { label: '读取连接状态…', variant: 'outline', className: 'text-muted-foreground' },
  summaryUnavailable: { label: '连接状态读取失败', action: 'readSummary', button: '重新读取', variant: 'outline', className: 'text-muted-foreground' },
  notConnected: { label: '未连接', action: 'check', button: '连接', variant: 'outline' },
  checking: { label: '检测中…', variant: 'outline' },
  connected: { label: '已连接', action: 'open', button: '打开文档', variant: 'success' },
  notLoggedIn: { label: '需要重新登录', variant: 'warning' },
  invalidLink: { label: '不是表格链接', action: 'replace', button: '更换文档', variant: 'destructive' },
  readOnly: { label: '只读', action: 'open', button: '打开文档', variant: 'destructive' },
  accessDenied: { label: '无编辑权限', action: 'check', button: '重新检测', variant: 'destructive' },
}

export function documentLink(value: string) {
  const target = value.trim()
  try {
    const url = new URL(target)
    return url.protocol === 'https:' && ['docs.qq.com', 'doc.weixin.qq.com'].includes(url.hostname)
      && !url.username && !url.password && !url.port && /^\/sheets?\/[^/\s]+\/?$/.test(url.pathname) && !/\s/.test(target) ? url.href : undefined
  } catch { return undefined }
}

function confirmationAge(checkedAt?: string) {
  const time = Date.parse(checkedAt ?? '')
  if (!Number.isFinite(time)) return undefined
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000))
  const label = minutes < 1 ? '刚刚确认' : minutes < 60 ? `${minutes} 分钟前确认` : minutes < 1440
    ? `${Math.floor(minutes / 60)} 小时前确认` : `${Math.floor(minutes / 1440)} 天前确认`
  return { label, stale: minutes >= 1440, absolute: new Date(time).toLocaleString('zh-CN') }
}

export function DocumentConnectionItem({ connection, url, draft, editing, busy, checking, locked, onDraft, onAction, onCancel, onCopy }: {
  connection: DocumentConnectionState; url: string; draft: string; editing: boolean; busy: boolean; checking?: boolean; locked?: boolean
  onDraft: (value: string) => void; onAction: (action: ConnectionAction) => void; onCancel: () => void; onCopy: () => void
}) {
  const view = states[connection.state]
  const age = connection.state === 'connected' ? confirmationAge(connection.checkedAt) : undefined
  const isChecking = checking || connection.state === 'checking'
  const isWarning = view.variant === 'warning'
  const isDestructive = view.variant === 'destructive'
  const isConnectedOk = connection.state === 'connected' && !age?.stale
  const isConnectedStale = connection.state === 'connected' && Boolean(age?.stale)
  const displayLabel = isConnectedStale ? '需重新核对' : view.label

  const statusBadge = view.label && (
    isWarning ? (
      <span
        data-slot="badge"
        data-variant="warning"
        className="inline-flex w-fit shrink-0 items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400"
        role="status"
        aria-live="polite"
      >
        {isChecking ? <Spinner aria-label="正在检测文档连接" /> : <AlertTriangle aria-hidden="true" className="size-3 shrink-0" />}
        {view.label}
      </span>
    ) : isDestructive ? (
      <span
        data-slot="badge"
        data-variant="destructive"
        className="inline-flex w-fit shrink-0 items-center gap-1 rounded-full bg-red-500/12 px-2 py-0.5 text-xs font-medium text-red-700 dark:text-red-400"
        role="status"
        aria-live="polite"
      >
        {isChecking ? <Spinner aria-label="正在检测文档连接" /> : <XCircle aria-hidden="true" className="size-3 shrink-0" />}
        {view.label}
      </span>
    ) : (
      <span
        data-slot="badge"
        data-variant={isConnectedOk ? 'success' : isConnectedStale ? 'warning' : 'outline'}
        className="inline-flex max-w-full items-center gap-1.5 rounded-sm text-xs text-neutral-600 outline-none focus-visible:shadow-[var(--hig-focus-ring)] dark:text-neutral-400"
        role="status"
        aria-live="polite"
        tabIndex={age ? 0 : undefined}
      >
        {isChecking ? (
          <Spinner aria-label="正在检测文档连接" />
        ) : (
          <span
            aria-hidden="true"
            className={
              isConnectedOk
                ? 'size-1.5 shrink-0 rounded-full bg-emerald-500'
                : isConnectedStale
                  ? 'size-1.5 shrink-0 rounded-full bg-amber-500'
                  : 'size-1.5 shrink-0 rounded-full bg-neutral-400 dark:bg-neutral-500'
            }
          />
        )}
        <span className="truncate">{displayLabel}{age && <span> · {age.label}</span>}</span>
      </span>
    )
  )
  const name = connection.documentName?.trim() || '腾讯文档'
  return <Item variant="outline" size="sm" className={editing ? 'h-14 min-w-0 flex-nowrap items-center gap-3 rounded-xl border-border bg-surface-group py-0 has-[input:focus-visible]:border-[var(--hig-focus-border-input)] has-[input:focus-visible]:shadow-[var(--hig-focus-ring-input)]' : 'min-h-14 min-w-0 flex-nowrap items-center gap-3 rounded-xl border-border bg-surface-group py-3'} data-connection-state={connection.state} aria-label="文档连接" aria-busy={busy || connection.state === 'loadingSummary'}>
    <ItemMedia><FileText className="size-5 text-muted-foreground" aria-hidden="true" /></ItemMedia>
    <ItemContent className={editing ? 'min-w-0 flex-row items-center gap-2' : 'min-w-0 flex-col items-start gap-0.5'}>
      {editing ? <Input id="submission-document-url" aria-label="文档链接" type="text" inputMode="url" autoComplete="off" autoFocus={!!url} value={draft} placeholder="粘贴腾讯文档链接" disabled={busy || locked} onChange={event => onDraft(event.target.value)} className="h-9 min-w-0 rounded-none border-0 bg-transparent px-0 shadow-none focus-visible:border-transparent focus-visible:shadow-none dark:bg-transparent" />
        : <><Tooltip><TooltipTrigger asChild><ItemTitle tabIndex={0} aria-label="文档名称" className="block max-w-full min-w-0 truncate text-[13.5px] font-medium text-foreground">{name}</ItemTitle></TooltipTrigger><TooltipContent side="bottom" className="max-w-sm break-all">{url}</TooltipContent></Tooltip>
          {age ? <Tooltip>
            <TooltipTrigger asChild>{statusBadge}</TooltipTrigger>
            <TooltipContent className="tabular-nums">{age.absolute}</TooltipContent>
          </Tooltip> : statusBadge}
          {checking && connection.state !== 'checking' && <span className="sr-only" aria-live="polite">检测中…</span>}</>}
    </ItemContent>
    <ItemActions className="shrink-0 gap-1.5">
      {editing ? <><Button type="submit" size="sm" disabled={busy || locked || !draft.trim()}>连接</Button>{url && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>取消</Button>}</>
        : <>{view.action && <Button type="button" size="sm" variant="outline" className="h-7 rounded-md border-black/10 bg-white px-2.5 text-xs font-medium text-foreground shadow-[0_1px_1px_rgba(0,0,0,0.04)] outline-none hover:bg-neutral-50 focus-visible:shadow-[var(--hig-focus-ring)] active:scale-[0.99] dark:border-white/10 dark:bg-neutral-800 dark:hover:bg-neutral-700/80" disabled={busy || (locked && view.action === 'replace')} onClick={() => onAction(view.action!)}>{view.button}{view.action === 'open' && <ExternalLink className="size-3.5" aria-hidden="true" />}</Button>}
          <DropdownMenu modal={false}><DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon" className="h-7 w-7 rounded-md text-neutral-600 outline-none hover:bg-black/[0.05] hover:text-neutral-900 focus-visible:shadow-[var(--hig-focus-ring)] active:scale-[0.98] dark:text-neutral-400 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100" aria-label="文档更多操作" disabled={busy}><MoreHorizontal className="size-4" aria-hidden="true" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => onAction('check')}>重新检测</DropdownMenuItem><DropdownMenuItem disabled={locked} onSelect={() => onAction('replace')}>更换文档</DropdownMenuItem><DropdownMenuItem onSelect={onCopy}>复制链接</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu></>}
    </ItemActions>
  </Item>
}
