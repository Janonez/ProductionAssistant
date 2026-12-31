import { useMemo, useState } from 'react'
import { AlertTriangle, Check, ChevronsUpDown } from 'lucide-react'
import { cn } from '../../components/layout/utils'
import { Button } from '../../components/ui/button'
import { Checkbox } from '../../components/ui/checkbox'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '../../components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip'
import { shouldOfferAliasMemory } from './lexicon-helpers'
import type { FieldMatchSource, MatchConfidence, ProjectOption } from './types'

export interface ProjectComboboxCellProps {
  rowId: string
  value: string
  projId?: string
  projects: ProjectOption[]
  candidateProjectIds?: string[]
  matchConfidence?: MatchConfidence
  matchedBy?: FieldMatchSource
  rawQuery?: string
  skipAliasMemory?: boolean
  error?: string
  disabled?: boolean
  onFocusCell: () => void
  onSelectProject: (
    project: ProjectOption,
    options?: { rememberAlias: boolean; rawQuery?: string },
  ) => void
}

function formatProjectMeta(project: ProjectOption): string {
  return [project.workOrder, project.customer, project.product, project.status]
    .filter(Boolean)
    .join(' · ')
}

export function ProjectComboboxCell({
  rowId,
  value,
  projId,
  projects,
  candidateProjectIds,
  matchConfidence,
  matchedBy,
  rawQuery,
  skipAliasMemory,
  error,
  disabled = false,
  onFocusCell,
  onSelectProject,
}: ProjectComboboxCellProps) {
  const [open, setOpen] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const [rememberAlias, setRememberAlias] = useState(!skipAliasMemory)
  const hasError = Boolean(error)

  const trimmedRawQuery = rawQuery?.trim() ?? ''
  const showMemoryFooter = useMemo(
    () =>
      Boolean(trimmedRawQuery) &&
      projects.some((p) => shouldOfferAliasMemory(trimmedRawQuery, p)),
    [trimmedRawQuery, projects],
  )

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      setRememberAlias(!skipAliasMemory)
    }
    setOpen(nextOpen)
  }

  const selectedProject = useMemo(() => {
    if (projId) {
      const byId = projects.find((p) => p.id === projId)
      if (byId) return byId
    }
    const normalized = value.trim()
    if (!normalized) return undefined
    return projects.find((p) => p.name.trim() === normalized)
  }, [projId, projects, value])

  const { recommendedProjects, remainingProjects } = useMemo(() => {
    if (!candidateProjectIds || candidateProjectIds.length === 0) {
      return { recommendedProjects: [] as ProjectOption[], remainingProjects: projects }
    }
    const byId = new Map(projects.map((p) => [p.id, p]))
    const rec: ProjectOption[] = []
    const recIds = new Set<string>()
    for (const id of candidateProjectIds) {
      const item = byId.get(id)
      if (item && !recIds.has(id)) {
        rec.push(item)
        recIds.add(id)
      }
    }
    const rest = projects.filter((p) => !recIds.has(p.id))
    return { recommendedProjects: rec, remainingProjects: rest }
  }, [candidateProjectIds, projects])

  const tooltipText = useMemo(() => {
    if (selectedProject) {
      const meta = formatProjectMeta(selectedProject)
      return meta ? `${selectedProject.name}\n${meta}` : selectedProject.name
    }
    if (error) return value ? `${value} · ${error}` : error
    return value || '选择项目'
  }, [selectedProject, error, value])

  const renderItem = (project: ProjectOption) => {
    const selected = projId ? projId === project.id : value.trim() === project.name.trim()
    const keywords = [
      project.name,
      project.workOrder ?? '',
      project.customer ?? '',
      project.product ?? '',
      project.status ?? '',
    ].filter(Boolean)
    const meta = formatProjectMeta(project)

    return (
      <CommandItem
        key={project.id}
        value={project.name}
        keywords={keywords}
        onSelect={() => {
          const canRemember =
            rememberAlias && shouldOfferAliasMemory(trimmedRawQuery, project)
          onSelectProject(project, {
            rememberAlias: canRemember,
            rawQuery: trimmedRawQuery || undefined,
          })
          setOpen(false)
        }}
        className="flex items-center justify-between gap-2 text-[13px]"
      >
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium text-foreground">{project.name}</div>
          {meta && (
            <div className="truncate text-xs text-muted-foreground tabular-nums">
              {meta}
            </div>
          )}
        </div>
        <Check
          className={cn('size-3.5 shrink-0', selected ? 'opacity-100 text-primary' : 'opacity-0')}
          aria-hidden="true"
        />
      </CommandItem>
    )
  }

  const checkboxId = `remember-alias-${rowId}`

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <Tooltip open={open ? false : tooltipOpen} onOpenChange={setTooltipOpen}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              role="combobox"
              aria-expanded={open}
              aria-label="项目"
              aria-invalid={hasError || undefined}
              data-cell-key={`${rowId}:proj`}
              data-match-confidence={matchConfidence}
              disabled={disabled}
              onFocus={onFocusCell}
              className={cn(
                'h-7 w-full min-w-0 max-w-full justify-between gap-1 overflow-hidden rounded-md px-2 text-[13px] font-normal shadow-none',
                hasError
                  ? 'border-warning/60 bg-warning/12 text-warn-text hover:bg-warning/18'
                  : 'border-transparent bg-transparent hover:border-border hover:bg-input',
              )}
            >
              <span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-left">
                {hasError && <AlertTriangle className="size-3 shrink-0 text-warn-text" aria-hidden="true" />}
                <span className={cn('min-w-0 flex-1 truncate', !value && 'text-muted-foreground')}>
                  {value || '选择项目'}
                </span>
              </span>
              {matchConfidence === 'auto' && matchedBy === 'alias' && (
                <span
                  data-alias-badge="true"
                  title={trimmedRawQuery ? `由历史简称「${trimmedRawQuery}」自动匹配` : '由历史简称自动匹配'}
                  className="shrink-0 rounded bg-primary/10 px-1 py-0.5 text-[10px] leading-none text-primary"
                >
                  记忆
                </span>
              )}
              <ChevronsUpDown className="size-3 shrink-0 opacity-50" aria-hidden="true" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-[360px] whitespace-pre-line">
          {tooltipText}
        </TooltipContent>
      </Tooltip>
      <PopoverContent align="start" className="w-[320px] p-0">
        <Command>
          <CommandInput placeholder="搜索项目名、工作令、用户或产品…" className="h-8 text-[13px]" />
          <CommandList>
            <CommandEmpty>
              {projects.length === 0 ? '暂无项目数据，请先在配置中刷新项目表' : '未找到匹配项目'}
            </CommandEmpty>
            {recommendedProjects.length > 0 && (
              <CommandGroup heading="推荐匹配">
                {recommendedProjects.map(renderItem)}
              </CommandGroup>
            )}
            <CommandGroup heading={recommendedProjects.length > 0 ? '全部项目' : undefined}>
              {remainingProjects.map(renderItem)}
            </CommandGroup>
          </CommandList>
        </Command>
        {showMemoryFooter && (
          <div className="flex items-center gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
            <Checkbox
              id={checkboxId}
              checked={rememberAlias}
              onCheckedChange={(checked) => setRememberAlias(checked === true)}
            />
            <label htmlFor={checkboxId} className="min-w-0 flex-1 cursor-pointer truncate select-none">
              记住简称「{trimmedRawQuery}」的映射
            </label>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
