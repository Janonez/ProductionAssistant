import { useEffect, useRef, useState } from 'react'
import { Clock } from 'lucide-react'
import { cn } from '../layout/utils'
import { Button } from './button'
import { Popover, PopoverContent, PopoverTrigger } from './popover'

const HOURS = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, '0'))
const MINUTES = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, '0'))
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

function parseTimeParts(value: string): [string, string] {
  const match = TIME_RE.exec(value.trim())
  if (match) return [match[1], match[2]]
  return ['09', '00']
}

export type TimePickerProps = {
  id?: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  ariaLabel?: string
  ariaInvalid?: boolean
  ariaDescribedBy?: string
  className?: string
}

export function TimePicker({
  id,
  value,
  onChange,
  disabled = false,
  ariaLabel,
  ariaInvalid = false,
  ariaDescribedBy,
  className,
}: TimePickerProps) {
  const [open, setOpen] = useState(false)
  const [selectedHour, selectedMinute] = parseTimeParts(value)
  const displayValue = TIME_RE.test(value.trim()) ? value.trim() : `${selectedHour}:${selectedMinute}`

  const hourRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const minuteRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  useEffect(() => {
    if (!open) return
    hourRefs.current[selectedHour]?.scrollIntoView?.({ block: 'nearest' })
    minuteRefs.current[selectedMinute]?.scrollIntoView?.({ block: 'nearest' })
  }, [open, selectedHour, selectedMinute])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          aria-label={ariaLabel}
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedBy}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={cn(
            'pa-settings-control w-28 justify-between border-border-strong bg-white px-2.5 text-xs font-normal text-foreground shadow-none tabular-nums hover:bg-neutral-50 active:bg-neutral-100 focus-visible:border-[var(--hig-focus-border-input)] focus-visible:shadow-[var(--hig-focus-ring-input)] dark:bg-neutral-900 dark:hover:bg-neutral-800 dark:active:bg-neutral-800',
            className,
          )}
        >
          <span>{displayValue}</span>
          <Clock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={4}
        className="w-44 overflow-hidden rounded-lg border border-border bg-popover p-2 text-popover-foreground shadow-md"
      >
        <div className="grid grid-cols-2 gap-1.5">
          <div
            role="listbox"
            aria-label="选择小时"
            className="max-h-56 space-y-0.5 overflow-y-auto pr-0.5"
          >
            {HOURS.map(hour => {
              const selected = hour === selectedHour
              return (
                <button
                  key={hour}
                  ref={el => { hourRefs.current[hour] = el }}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-hour={hour}
                  onClick={() => onChange(`${hour}:${selectedMinute}`)}
                  className={cn(
                    'flex h-7 w-full items-center justify-center rounded-md text-xs tabular-nums transition-colors outline-none focus-visible:shadow-[var(--hig-focus-ring)]',
                    selected
                      ? 'bg-primary font-medium text-primary-foreground'
                      : 'text-foreground hover:bg-surface-hover',
                  )}
                >
                  {hour}
                </button>
              )
            })}
          </div>
          <div
            role="listbox"
            aria-label="选择分钟"
            className="max-h-56 space-y-0.5 overflow-y-auto pl-0.5"
          >
            {MINUTES.map(minute => {
              const selected = minute === selectedMinute
              return (
                <button
                  key={minute}
                  ref={el => { minuteRefs.current[minute] = el }}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-minute={minute}
                  onClick={() => onChange(`${selectedHour}:${minute}`)}
                  className={cn(
                    'flex h-7 w-full items-center justify-center rounded-md text-xs tabular-nums transition-colors outline-none focus-visible:shadow-[var(--hig-focus-ring)]',
                    selected
                      ? 'bg-primary font-medium text-primary-foreground'
                      : 'text-foreground hover:bg-surface-hover',
                  )}
                >
                  {minute}
                </button>
              )
            })}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
