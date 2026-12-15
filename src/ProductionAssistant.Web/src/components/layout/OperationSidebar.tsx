// Adapted from AppSidebar/AppTitle in satnaing/shadcn-admin @ e16c87f.
// Copyright (c) 2024 Sat Naing. MIT; see docs/third-party/shadcn-admin-LICENSE.txt.
import { CalendarCheck, ChartNoAxesCombined, Database, FileOutput, Files, FileText, Inbox, ListChecks, PackagePlus, Send, Settings2 } from 'lucide-react'
import { SIDEBAR_MODULES, ROUTES, navigationKey } from '../../routes/routeTable'
import { Sidebar, SidebarContent, SidebarFooter, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarRail } from '../ui/sidebar'
import { NavGroup } from './NavGroup'
import { ThemeSwitch } from './ThemeSwitch'

export const modules = SIDEBAR_MODULES
const icons: Record<string, typeof Inbox> = {
  'production-message': Inbox,
  'daily-weld': CalendarCheck,
  'database-viewer': Database,
  'plan-pdf': FileOutput,
  'production-meeting': Files,
  'report-center': ChartNoAxesCombined,
  'daily-report:notion_fill': PackagePlus,
  'daily-report:daily_report': FileText,
  'daily-report:tencent_sheet_fill': Send,
  'daily-report': ListChecks,
}
const categories = [...new Set(modules.map(module => module.category))]

export function OperationSidebar({ active, navigate, openSettings }: {
  active: string; navigate: (tag: string) => void; openSettings: () => void
}) {
  return <Sidebar collapsible="icon" variant="sidebar" className="border-border/80" aria-label="应用导航">
    <SidebarContent id="business-navigation" className="sidebar-nav pt-2" role="navigation" aria-label="业务模块">
      {categories.map(category => <NavGroup key={category} title={category} active={active} navigate={navigate}
        items={modules.filter(module => module.category === category).map(module => {
          const key = navigationKey(module)
          return { ...module, route: key, icon: icons[key] }
        })} />)}
    </SidebarContent>
    <SidebarFooter className="sidebar-bottom">
      <SidebarMenu>
        <SidebarMenuItem className="flex items-center gap-1 group-data-[collapsible=icon]:flex-col">
          <SidebarMenuButton
            className="min-w-0 flex-1 group-data-[collapsible=icon]:flex-none"
            tooltip="设置"
            aria-label="设置"
            isActive={active === ROUTES.settings}
            onClick={openSettings}
          >
            <Settings2 aria-hidden="true" /><span>设置</span>
          </SidebarMenuButton>
          <ThemeSwitch />
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarFooter>
    <SidebarRail />
  </Sidebar>
}
