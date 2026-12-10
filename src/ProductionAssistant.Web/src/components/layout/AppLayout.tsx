// Adapted from AuthenticatedLayout in satnaing/shadcn-admin @ e16c87f.
// Copyright (c) 2024 Sat Naing. MIT; see docs/third-party/shadcn-admin-LICENSE.txt.
import { useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { navigationKey, navigationModule, type AutomationTaskFilter, type RouteLayout } from '../../routes/routeTable'
import { Button } from '../ui/button'
import { SidebarInset, SidebarProvider } from '../ui/sidebar'
import { Header } from './AppHeader'
import { HeaderActionsProvider } from './HeaderActionsContext'
import { OperationSidebar } from './OperationSidebar'
import { PageContainer } from './PageContainer'
import { useTheme } from './ThemeProvider'
export function hasElectronTitleBar(location: Pick<Location, 'protocol' | 'hostname'>) {
  return location.protocol === 'pa:' && location.hostname === 'app'
}
export function AppLayout({
  route,
  taskType = '',
  layout,
  navigate,
  openSettings,
  canGoBack = false,
  canGoForward = false,
  onBack,
  onForward,
  children,
}: {
  route: string
  taskType?: AutomationTaskFilter | null
  layout: RouteLayout
  navigate: (route: string) => void
  openSettings: () => void
  canGoBack?: boolean
  canGoForward?: boolean
  onBack?: () => void
  onForward?: () => void
  children: ReactNode
}) {
  const { resolvedTheme } = useTheme()
  const [headerActionsSlot, setHeaderActionsSlot] = useState<HTMLDivElement | null>(null)
  // Electron reserves its own native title-bar area; browser previews reserve none.
  const electron = hasElectronTitleBar(window.location)
  const module = taskType === null ? undefined : navigationModule(route, taskType)
  return <SidebarProvider className={`desktop-shell pa-shell-theme h-svh min-h-0 overflow-hidden ${resolvedTheme === 'dark' ? 'dark' : ''}`} data-electron={electron}>
    <Header data-shadcn-surface="" aria-label="页面工具栏">
      <div data-slot="history-nav" className="flex shrink-0 items-center gap-1" role="group" aria-label="页面历史导航">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="后退"
          data-slot="history-back"
          disabled={!canGoBack}
          onClick={onBack}
          className="size-7 rounded-md text-foreground disabled:opacity-35"
        >
          <ChevronLeft className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="前进"
          data-slot="history-forward"
          disabled={!canGoForward}
          onClick={onForward}
          className="size-7 rounded-md text-foreground disabled:opacity-35"
        >
          <ChevronRight className="size-4" />
        </Button>
      </div>
      <div className="min-w-6 flex-1" aria-hidden="true" />
      <div ref={setHeaderActionsSlot} data-slot="header-actions" className="flex shrink-0 items-center gap-2" />
    </Header>
    <OperationSidebar active={taskType === null ? '' : module ? navigationKey(module) : route} navigate={navigate} openSettings={openSettings} />
    <SidebarInset className="@container/content min-h-0! h-auto! min-w-0 flex-1 overflow-hidden bg-background">
      <div className="pa-page-scroll min-h-0 flex-1 overflow-y-auto">
        <HeaderActionsProvider slot={headerActionsSlot}>
          <PageContainer fluid className={layout === 'shell' ? 'min-w-0 p-0' : 'min-w-0'}>{children}</PageContainer>
        </HeaderActionsProvider>
      </div>
    </SidebarInset>
  </SidebarProvider>
}
