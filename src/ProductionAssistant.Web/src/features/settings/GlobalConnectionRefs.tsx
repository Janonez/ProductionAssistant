import { ArrowUpRight, LoaderCircle } from 'lucide-react'
import { Button } from '../../components/ui/button'
import { SectionHeader } from '../../components/layout/SectionHeader'
import { cn } from '../../components/layout/utils'
import { openSettingsRoute } from '../../routes/navigation'
import {
  useGlobalConnections,
  type GlobalConnectionId,
  type GlobalConnectionInfo,
  type GlobalConnectionStatus,
} from './useGlobalConnections'

export function ConnectionStatusDot({ status }: { status: GlobalConnectionStatus }) {
  if (status === 'checking') {
    return (
      <LoaderCircle
        aria-hidden="true"
        className="size-3 shrink-0 animate-spin text-primary motion-reduce:animate-none"
      />
    )
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        'size-2 shrink-0 rounded-full',
        status === 'ready'
          ? 'bg-success'
          : status === 'expired'
            ? 'bg-warning'
            : status === 'error'
              ? 'bg-destructive'
              : 'bg-muted-foreground/50',
      )}
    />
  )
}

export function statusTextClass(status: GlobalConnectionStatus): string {
  if (status === 'expired') return 'text-warn-text'
  if (status === 'error') return 'text-danger-text'
  return 'text-muted-foreground'
}

export function GlobalConnectionRefs({
  connectionIds,
  connectionsOverride,
  onOpenSettings,
}: {
  connectionIds: GlobalConnectionId[]
  connectionsOverride?: Partial<Record<GlobalConnectionId, GlobalConnectionInfo>>
  onOpenSettings?: (item: GlobalConnectionId) => void
}) {
  const { connections } = useGlobalConnections({ enabled: !connectionsOverride, ids: connectionIds })

  if (connectionIds.length === 0) return null

  const items = connectionIds.map(id => connectionsOverride?.[id] ?? connections[id])

  const handleManage = (id: GlobalConnectionId) => {
    if (onOpenSettings) onOpenSettings(id)
    else openSettingsRoute({ item: id })
  }

  return (
    <section aria-label="引用的全局连接">
      <SectionHeader as="h3" title="引用的全局连接" />
      <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
        {items.map((item, index) => (
          <div key={item.id} className="relative">
            {index > 0 && (
              <div
                aria-hidden="true"
                className="mx-4 h-px bg-border"
              />
            )}
            <div className="flex min-h-12 items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="pa-settings-row-title text-foreground">{item.name}</div>
                <div className="pa-settings-row-desc mt-0.5 flex items-center gap-1.5">
                  <ConnectionStatusDot status={item.status} />
                  <span className={statusTextClass(item.status)}>{item.summary}</span>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="pa-settings-control shrink-0 border-border-strong bg-surface-control px-2.5 text-xs font-medium text-foreground"
                onClick={() => handleManage(item.id)}
              >
                <span>在设置中管理</span>
                <ArrowUpRight className="ml-1 size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
