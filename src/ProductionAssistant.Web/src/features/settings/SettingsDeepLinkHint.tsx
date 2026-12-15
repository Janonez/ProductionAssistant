import { ArrowUpRight } from 'lucide-react'
import { Button } from '../../components/ui/button'
import { openSettingsRoute, type SettingsDeepLinkItem } from '../../routes/navigation'

/** One quiet line (no Alert block) that explains why an action is unavailable and links to the Settings item. */
export function SettingsDeepLinkHint({
  message,
  item,
  onOpenSettings,
}: {
  message: string
  item: SettingsDeepLinkItem
  onOpenSettings?: (item: SettingsDeepLinkItem) => void
}) {
  const handleOpen = () => {
    if (onOpenSettings) onOpenSettings(item)
    else openSettingsRoute({ item })
  }

  return (
    <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-warn-text" data-settings-hint={item}>
      <span>{message}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="pa-settings-control border-border-strong bg-surface-control px-2.5 text-xs font-medium text-foreground"
        onClick={handleOpen}
      >
        <span>在设置中管理</span>
        <ArrowUpRight className="ml-1 size-3.5" aria-hidden="true" />
      </Button>
    </p>
  )
}
