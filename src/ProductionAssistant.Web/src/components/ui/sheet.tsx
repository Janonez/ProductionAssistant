// Adapted from satnaing/shadcn-admin @ e16c87f213a5ba5e45964e9b67c792105ec74d26.
// Copyright (c) 2024 Sat Naing. MIT; see docs/third-party/shadcn-admin-LICENSE.txt.
import { PortalSurface } from '../layout/PortalSurface'
import * as React from 'react'
import * as SheetPrimitive from '@radix-ui/react-dialog'
import { XIcon } from 'lucide-react'
import { cn } from '../layout/utils'
import { handleFloatingOpenAutoFocus } from './focus'

function Sheet({ ...props }: React.ComponentProps<typeof SheetPrimitive.Root>) {
  return <SheetPrimitive.Root data-slot='sheet' {...props} />
}

function SheetTrigger({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot='sheet-trigger' {...props} />
}

function SheetClose({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot='sheet-close' {...props} />
}

function SheetPortal({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot='sheet-portal' {...props} />
}

function SheetOverlay({
  className,
  belowTitleBar = false,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Overlay> & {
  belowTitleBar?: boolean
}) {
  return (
    <SheetPrimitive.Overlay
      data-slot='sheet-overlay'
      data-below-titlebar={belowTitleBar ? 'true' : undefined}
      className={cn(
        'fixed z-50 bg-black/15 dark:bg-black/30 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0',
        belowTitleBar ? 'top-11 right-0 bottom-0 left-0' : 'inset-0',
        className
      )}
      {...props}
    />
  )
}

function SheetContent({
  className,
  children,
  side = 'right',
  belowTitleBar = false,
  onOpenAutoFocus,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  side?: 'top' | 'right' | 'bottom' | 'left'
  belowTitleBar?: boolean
}) {
  return (
    <SheetPortal>
      <PortalSurface>
      <SheetOverlay belowTitleBar={belowTitleBar} />
      <SheetPrimitive.Content
        data-slot='sheet-content'
        data-below-titlebar={belowTitleBar ? 'true' : undefined}
        tabIndex={-1}
        onOpenAutoFocus={event => handleFloatingOpenAutoFocus(event, onOpenAutoFocus)}
        className={cn(
          'fixed z-50 flex flex-col gap-4 bg-background shadow-[-8px_0_24px_rgba(0,0,0,0.08)] dark:shadow-[-8px_0_28px_rgba(0,0,0,0.35)] outline-none transition ease-in-out data-[state=closed]:animate-out data-[state=closed]:duration-300 data-[state=open]:animate-in data-[state=open]:duration-500',
          side === 'right' &&
            (belowTitleBar
              ? 'top-11 bottom-0 inset-e-0 w-3/4 border-s data-[state=closed]:slide-out-to-end data-[state=open]:slide-in-from-end sm:max-w-md'
              : 'inset-y-0 inset-e-0 h-full w-3/4 border-s data-[state=closed]:slide-out-to-end data-[state=open]:slide-in-from-end sm:max-w-sm'),
          side === 'left' &&
            (belowTitleBar
              ? 'top-11 bottom-0 inset-s-0 w-3/4 border-e data-[state=closed]:slide-out-to-start data-[state=open]:slide-in-from-start sm:max-w-sm'
              : 'inset-y-0 inset-s-0 h-full w-3/4 border-e data-[state=closed]:slide-out-to-start data-[state=open]:slide-in-from-start sm:max-w-sm'),
          side === 'top' &&
            (belowTitleBar
              ? 'inset-x-0 top-11 h-auto border-b data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top'
              : 'inset-x-0 top-0 h-auto border-b data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top'),
          side === 'bottom' &&
            'inset-x-0 bottom-0 h-auto border-t data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom',
          className
        )}
        {...props}
      >
        {children}
        <SheetPrimitive.Close className='absolute inset-e-4 top-4 rounded-xs opacity-70 transition-opacity outline-none hover:opacity-100 focus-visible:shadow-[var(--hig-focus-ring)] disabled:pointer-events-none data-[state=open]:bg-secondary'>
          <XIcon className='size-4' />
          <span className='sr-only'>关闭</span>
        </SheetPrimitive.Close>
      </SheetPrimitive.Content>
    </PortalSurface>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot='sheet-header'
      className={cn('flex flex-col gap-1.5 p-4', className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot='sheet-footer'
      className={cn('mt-auto flex flex-col gap-2 p-4', className)}
      {...props}
    />
  )
}

function SheetTitle({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      data-slot='sheet-title'
      className={cn('font-semibold text-foreground', className)}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      data-slot='sheet-description'
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
