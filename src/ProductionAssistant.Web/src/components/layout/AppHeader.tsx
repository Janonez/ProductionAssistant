// Adapted from satnaing/shadcn-admin @ e16c87f213a5ba5e45964e9b67c792105ec74d26.
// Copyright (c) 2024 Sat Naing. MIT; see docs/third-party/shadcn-admin-LICENSE.txt.
import { Command } from 'lucide-react'
import { cn } from './utils'
import { SidebarTrigger, useSidebar } from '../ui/sidebar'

type HeaderProps = React.HTMLAttributes<HTMLElement> & {
  ref?: React.Ref<HTMLElement>
}

export function Header({ className, children, ...props }: HeaderProps) {
  const { state, isMobile } = useSidebar()
  const collapsed = !isMobile && state === 'collapsed'

  return (
    <header
      className={cn(
        'pa-unified-header fixed inset-x-0 top-0 z-40 h-11 border-b border-border/80 bg-background text-foreground',
        className
      )}
      {...props}
    >
      <div className="pa-unified-header-row flex h-full w-full items-center">
        <div
          data-slot="header-sidebar-brand"
          className={cn(
            'relative z-10 flex h-11 shrink-0 items-center border-r border-border/80 bg-sidebar text-sidebar-foreground transition-[width] duration-200 ease-linear',
            collapsed
              ? 'w-auto gap-1 px-2 md:w-(--sidebar-width-icon) md:justify-center md:px-0'
              : 'w-auto gap-2 px-3 md:w-(--sidebar-width) md:justify-between md:px-4'
          )}
        >
          <span
            data-slot="app-logo"
            aria-hidden="true"
            className={cn(
              'size-6 shrink-0 items-center justify-center rounded-md bg-sidebar-primary text-sidebar-primary-foreground',
              collapsed ? 'hidden' : 'flex'
            )}
          >
            <Command className="size-3.5" />
          </span>
          <SidebarTrigger variant="ghost" className="size-7 max-md:scale-110" />
        </div>
        <div
          data-slot="header-content-bar"
          className="flex h-full min-w-0 flex-1 items-center bg-background text-foreground"
        >
          <div className="mx-auto flex h-full w-full min-w-0 max-w-7xl items-center gap-3 px-4 sm:px-6">
            {children}
          </div>
        </div>
      </div>
    </header>
  )
}
