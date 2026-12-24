import { useState } from 'react'
import { AlertTriangle, Check, ChevronsUpDown } from 'lucide-react'
import { cn } from '../../components/layout/utils'
import { Button } from '../../components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '../../components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover'
import type { ProjectOption } from './types'

export interface ProjectComboboxCellProps {
  rowId: string
  value: string
  projId?: string
  projects: ProjectOption[]
  error?: string
  disabled?: boolean
  onFocusCell: () => void
  onSelectProject: (project: ProjectOption) => void
}

export function ProjectComboboxCell({
  rowId,
  value,
  projId,
  projects,
  error,
  disabled = false,
  onFocusCell,
  onSelectProject,
}: ProjectComboboxCellProps) {
  const [open, setOpen] = useState(false)
  const hasError = Boolean(error)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label="项目"
          aria-invalid={hasError || undefined}
          title={error || value || '选择项目'}
          data-cell-key={`${rowId}:proj`}
          disabled={disabled}
          onFocus={onFocusCell}
          className={cn(
            'h-7 w-full justify-between gap-1.5 rounded-md px-2 text-xs font-normal shadow-none',
            hasError
              ? 'border-warning/60 bg-warning/12 text-warn-text hover:bg-warning/18'
              : 'border-transparent bg-transparent hover:border-border hover:bg-input',
          )}
        >
          <span className="flex min-w-0 items-center gap-1 truncate">
            {hasError && <AlertTriangle className="size-3 shrink-0 text-warn-text" aria-hidden="true" />}
            <span className={cn('truncate', !value && 'text-muted-foreground')}>
              {value || '选择项目'}
            </span>
          </span>
          <ChevronsUpDown className="size-3 shrink-0 opacity-50" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[280px] p-0">
        <Command>
          <CommandInput placeholder="搜索项目名、工作令或客户…" className="h-8 text-xs" />
          <CommandList>
            <CommandEmpty>
              {projects.length === 0 ? '暂无项目数据，请先在配置中刷新项目表' : '未找到匹配项目'}
            </CommandEmpty>
            <CommandGroup>
              {projects.map((project) => {
                const selected = projId ? projId === project.id : value.trim() === project.name.trim()
                const keywords = [project.name, project.workOrder ?? '', project.customer ?? ''].filter(Boolean)
                return (
                  <CommandItem
                    key={project.id}
                    value={project.name}
                    keywords={keywords}
                    onSelect={() => {
                      onSelectProject(project)
                      setOpen(false)
                    }}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-foreground">{project.name}</div>
                      {(project.workOrder || project.customer) && (
                        <div className="truncate text-xs text-muted-foreground tabular-nums">
                          {[project.workOrder, project.customer].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </div>
                    <Check
                      className={cn('size-3.5 shrink-0', selected ? 'opacity-100 text-primary' : 'opacity-0')}
                      aria-hidden="true"
                    />
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
