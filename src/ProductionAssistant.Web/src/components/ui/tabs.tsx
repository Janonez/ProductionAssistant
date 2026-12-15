// Adapted from satnaing/shadcn-admin @ e16c87f213a5ba5e45964e9b67c792105ec74d26.
// Copyright (c) 2024 Sat Naing. MIT; see docs/third-party/shadcn-admin-LICENSE.txt.
import * as React from 'react'
import * as TabsPrimitive from '@radix-ui/react-tabs'
import { cn } from '../layout/utils'

function Tabs({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return <TabsPrimitive.Root data-slot='tabs' className={cn('flex flex-col gap-2', className)} {...props} />
}

function TabsList({ className, children, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  const listRef = React.useRef<HTMLDivElement>(null)
  const [thumb, setThumb] = React.useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  })

  const measure = React.useCallback(() => {
    const list = listRef.current
    if (!list) return
    const active = list.querySelector<HTMLElement>('[data-slot="tabs-trigger"][data-state="active"]')
    if (!active || active.offsetWidth <= 0) {
      setThumb(previous => (previous.ready ? { ...previous, ready: false } : previous))
      return
    }
    const left = active.offsetLeft
    const width = active.offsetWidth
    setThumb(previous =>
      previous.left === left && previous.width === width && previous.ready
        ? previous
        : { left, width, ready: true }
    )
  }, [])

  React.useLayoutEffect(() => {
    measure()
    const list = listRef.current
    if (!list) return
    const observer = new MutationObserver(measure)
    observer.observe(list, { attributes: true, subtree: true, attributeFilter: ['data-state'], childList: true })
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    resizeObserver?.observe(list)
    return () => {
      observer.disconnect()
      resizeObserver?.disconnect()
    }
  }, [measure, children])

  return (
    <TabsPrimitive.List
      ref={listRef}
      data-slot='tabs-list'
      className={cn(
        'pa-seg-list relative inline-flex w-fit items-center justify-center text-muted-foreground',
        className
      )}
      {...props}
    >
      {thumb.ready && (
        <span
          aria-hidden='true'
          data-slot='tabs-thumb'
          className='pa-seg-thumb pointer-events-none absolute top-0.5 bottom-0.5 left-0'
          style={{
            width: `${thumb.width}px`,
            transform: `translateX(${thumb.left}px)`,
          }}
        />
      )}
      {children}
    </TabsPrimitive.List>
  )
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot='tabs-trigger'
      className={cn(
        'pa-seg-trigger relative z-10 inline-flex flex-1 items-center justify-center gap-1.5 border border-transparent px-2.5 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 data-[state=active]:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-4',
        className
      )}
      {...props}
    />
  )
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content data-slot='tabs-content' className={cn('flex-1 outline-none', className)} {...props} />
}

export { Tabs, TabsList, TabsTrigger, TabsContent }
