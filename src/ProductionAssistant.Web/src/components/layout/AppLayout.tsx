// Adapted from AuthenticatedLayout in satnaing/shadcn-admin @ e16c87f.
// Copyright (c) 2024 Sat Naing. MIT; see docs/third-party/shadcn-admin-LICENSE.txt.
import { useState, type ReactNode } from 'react'
import { navigationKey, navigationModule, type AutomationTaskFilter, type RouteLayout } from '../../routes/routeTable'
import { SidebarInset, SidebarProvider } from '../ui/sidebar'
import { Breadcrumb, BreadcrumbList, BreadcrumbItem, BreadcrumbPage, BreadcrumbSeparator } from '../ui/breadcrumb'
import { Header } from './AppHeader'
import { HeaderActionsProvider } from './HeaderActionsContext'
import { OperationSidebar } from './OperationSidebar'
import { PageContainer } from './PageContainer'
import { useTheme } from './ThemeProvider'
export function hasElectronTitleBar(location: Pick<Location, 'protocol' | 'hostname'>) {
  return location.protocol === 'pa:' && location.hostname === 'app'
}
export function AppLayout({ route, taskType = '', layout, navigate, openSettings, children }: { route: string; taskType?: AutomationTaskFilter | null; layout: RouteLayout; navigate: (route: string) => void; openSettings: () => void; children: ReactNode }) {
  const { resolvedTheme } = useTheme()
  const [headerActionsSlot, setHeaderActionsSlot] = useState<HTMLDivElement | null>(null)
  // Electron reserves its own native title-bar area; browser previews reserve none.
  const electron = hasElectronTitleBar(window.location)
  const module = taskType === null ? undefined : navigationModule(route, taskType)
  const title = taskType === null ? '无效任务分类' : module?.name ?? '未知页面'
  return <SidebarProvider className={`desktop-shell pa-shell-theme h-svh min-h-0 overflow-hidden ${resolvedTheme === 'dark' ? 'dark' : ''}`} data-electron={electron}>
    {electron && <div className="pa-electron-titlebar" aria-hidden="true">生产助手</div>}
    <OperationSidebar active={taskType === null ? '' : module ? navigationKey(module) : route} navigate={navigate} openSettings={openSettings} />
    <SidebarInset className="@container/content min-h-0 min-w-0 overflow-hidden">
      <Header className="shrink-0" data-shadcn-surface="" aria-label="页面工具栏">
        <Breadcrumb aria-label="页面路径" className="min-w-0 overflow-hidden">
          <BreadcrumbList className="flex-nowrap">
            {module?.category && <>
              <BreadcrumbItem className="min-w-0"><span className="truncate">{module.category}</span></BreadcrumbItem>
              <BreadcrumbSeparator className="shrink-0" />
            </>}
            <BreadcrumbItem className="min-w-0"><BreadcrumbPage className="truncate" data-current-page-title="">{title}</BreadcrumbPage></BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        <div ref={setHeaderActionsSlot} data-slot="header-actions" className="ms-auto flex shrink-0 items-center gap-2" />
      </Header>
      <div className="pa-page-scroll min-h-0 flex-1 overflow-auto">
        <HeaderActionsProvider slot={headerActionsSlot}>
          <PageContainer fluid className={layout === 'shell' ? 'min-w-0 p-0' : 'min-w-0'}>{children}</PageContainer>
        </HeaderActionsProvider>
      </div>
    </SidebarInset>
  </SidebarProvider>
}
