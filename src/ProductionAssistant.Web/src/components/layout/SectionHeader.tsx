import type { ReactNode } from 'react'
import { cn } from './utils'

export function SectionHeader({
  title,
  id,
  as: Heading = 'h2',
  meta,
  actions,
  className,
}: {
  title: ReactNode
  id?: string
  as?: 'h2' | 'h3'
  meta?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('mb-2 flex min-h-7 flex-wrap items-center justify-between gap-2', className)}>
      <div className="flex min-w-0 items-baseline gap-2">
        <Heading id={id} className="pa-settings-group-title mb-0 text-foreground">
          {title}
        </Heading>
        {meta}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-1.5">{actions}</div> : null}
    </div>
  )
}
