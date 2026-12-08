import { useState } from 'react'
import { Calendar as CalendarIcon } from 'lucide-react'
import { zhCN } from 'date-fns/locale/zh-CN'
import { Button } from '../../components/ui/button'
import { Calendar } from '../../components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover'
import { cn } from '../../components/layout/utils'
import { formatLocalDate, parseLocalDate } from './api'

export type DateRangeValue = {
  startDate?: string
  endDate?: string
}

function addDays(base: Date, days: number): Date {
  const next = new Date(base.getFullYear(), base.getMonth(), base.getDate())
  next.setDate(next.getDate() + days)
  return next
}

function formatTriggerLabel(value: DateRangeValue): string {
  if (!value.startDate && !value.endDate) return '不限日期'
  const start = value.startDate || value.endDate
  const end = value.endDate || value.startDate
  if (!start) return '不限日期'
  return start === end ? start : `${start} 至 ${end}`
}

export function TableDateRangePicker({
  value,
  onChange,
  disabled = false,
  allowClear = true,
  id,
}: {
  value: DateRangeValue
  onChange: (next: DateRangeValue) => void
  disabled?: boolean
  allowClear?: boolean
  id?: string
}) {
  const [open, setOpen] = useState(false)
  const [pickPhase, setPickPhase] = useState<'fresh' | 'pickingEnd'>('fresh')

  const fromDate = parseLocalDate(value.startDate)
  const toDate = parseLocalDate(value.endDate ?? value.startDate)
  const selectedRange = fromDate ? { from: fromDate, to: toDate ?? fromDate } : undefined

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen)
    if (nextOpen) setPickPhase('fresh')
  }

  function handleDayClick(day: Date) {
    const clicked = formatLocalDate(day)
    if (pickPhase === 'pickingEnd' && value.startDate) {
      if (clicked === value.startDate) {
        onChange({ startDate: clicked, endDate: clicked })
        setPickPhase('fresh')
        setOpen(false)
        return
      }
      const [startDate, endDate] = clicked < value.startDate ? [clicked, value.startDate] : [value.startDate, clicked]
      onChange({ startDate, endDate })
      setPickPhase('fresh')
      return
    }

    onChange({ startDate: clicked, endDate: clicked })
    setPickPhase('pickingEnd')
  }

  function applyPreset(next: DateRangeValue) {
    onChange(next)
    setPickPhase('fresh')
    setOpen(false)
  }

  const today = new Date()
  const todayStr = formatLocalDate(today)
  const yesterdayStr = formatLocalDate(addDays(today, -1))
  const last7Start = formatLocalDate(addDays(today, -6))
  const monthStart = formatLocalDate(new Date(today.getFullYear(), today.getMonth(), 1))

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          aria-label="选择查询日期"
          className={cn(
            'min-w-[200px] justify-start text-left font-normal',
            !value.startDate && 'text-muted-foreground',
          )}
        >
          <CalendarIcon className="size-4 text-muted-foreground" />
          <span className="tabular-nums">{formatTriggerLabel(value)}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <div className="flex flex-wrap items-center gap-1 border-b p-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => applyPreset({ startDate: todayStr, endDate: todayStr })}>
            今天
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => applyPreset({ startDate: yesterdayStr, endDate: yesterdayStr })}>
            昨天
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => applyPreset({ startDate: last7Start, endDate: todayStr })}>
            近 7 天
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => applyPreset({ startDate: monthStart, endDate: todayStr })}>
            本月
          </Button>
          {allowClear && (
            <Button type="button" variant="ghost" size="sm" onClick={() => applyPreset({})}>
              不限日期
            </Button>
          )}
        </div>
        <Calendar
          mode="range"
          locale={zhCN}
          selected={selectedRange}
          defaultMonth={fromDate ?? today}
          onDayClick={handleDayClick}
        />
        <div className="flex items-center justify-between border-t px-3 py-2 text-xs text-muted-foreground">
          <span>{pickPhase === 'pickingEnd' ? '再点一天选范围，或点完成' : '点选单日，再点一天选范围'}</span>
          <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => setOpen(false)}>
            完成
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
