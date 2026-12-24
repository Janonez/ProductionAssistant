import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { AlertTriangle, FolderOpen, RefreshCw, X } from 'lucide-react'
import { toast } from 'sonner'
import { isOperationAvailable } from '../../app/operationAvailability'
import { SectionHeader } from '../../components/layout/SectionHeader'
import { cn } from '../../components/layout/utils'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Button } from '../../components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../components/ui/dialog'
import { Label } from '../../components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select'
import { Spinner } from '../../components/ui/spinner'
import { Switch } from '../../components/ui/switch'
import { openSettingsRoute } from '../../routes/navigation'
import { GlobalConnectionRefs } from '../settings/GlobalConnectionRefs'
import {
  checkSchema,
  fetchProjectMasterOptions,
  openSyncConfig,
  refreshDataSources,
  saveBindings,
} from './api'
import { loadProductionMsgConfig, saveProductionMsgConfig } from './draft-storage'
import type {
  ProductionBindingsState,
  ProductionMsgConfig,
  ProductionSchemaCheckResult,
  ProjectOption,
  SchemaColumnStatus,
} from './types'

const NONE_OPTION = '__none__'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatShortTime(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${month}/${day} ${hours}:${minutes}`
}

function TableBindingSelect({
  label,
  value,
  options,
  placeholder,
  disabled,
  allowEmpty,
  emptyLabel,
  onChange,
}: {
  label: string
  value: string
  options: Array<{ value: string; label: string }>
  placeholder: string
  disabled?: boolean
  allowEmpty?: boolean
  emptyLabel?: string
  onChange: (value: string) => void
}) {
  const id = useId()
  const selectValue = allowEmpty ? (value || NONE_OPTION) : value
  return (
    <div className="flex min-h-12 items-center justify-between gap-4 px-4 py-2.5">
      <Label htmlFor={id} className="shrink-0 text-sm font-medium text-foreground">
        {label}
      </Label>
      <Select
        value={selectValue}
        onValueChange={(next) => onChange(allowEmpty && next === NONE_OPTION ? '' : next)}
        disabled={disabled}
      >
        <SelectTrigger id={id} aria-label={label} className="w-[260px] max-w-full bg-input">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent position="popper" className="min-w-(--radix-select-trigger-width)">
          {allowEmpty && <SelectItem value={NONE_OPTION}>{emptyLabel ?? placeholder}</SelectItem>}
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function SchemaColumnRow({
  item,
  showDivider,
}: {
  item: SchemaColumnStatus
  showDivider: boolean
}) {
  const ready = item.status === 'ready'
  const label = item.name || item.column
  return (
    <div>
      {showDivider && <div aria-hidden="true" className="mx-4 h-px bg-border" />}
      <div className="flex min-h-10 items-center justify-between gap-3 px-4 py-2">
        <span className="min-w-0 truncate text-sm text-foreground">{label}</span>
        {ready ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
            <span>就绪</span>
          </span>
        ) : (
          <span className="inline-flex max-w-[300px] shrink-0 items-center gap-1 rounded-md border border-warning/30 bg-warning/15 px-2 py-0.5 text-xs text-warn-text">
            <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{item.detail || item.message || '列结构异常'}</span>
          </span>
        )}
      </div>
    </div>
  )
}

export interface ProductionMessageConfigDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  bindings?: ProductionBindingsState
  serviceReady?: boolean
  onBindingsUpdated: () => Promise<void>
  onConfigChanged?: (config: ProductionMsgConfig) => void
  onProjectsRefreshed?: (projects: ProjectOption[]) => void
}

export function ProductionMessageConfigDialog({
  open,
  onOpenChange,
  bindings,
  serviceReady = true,
  onBindingsUpdated,
  onConfigChanged,
  onProjectsRefreshed,
}: ProductionMessageConfigDialogProps) {
  const canSave = isOperationAvailable('production.saveBindings')
  const [cuttingId, setCuttingId] = useState('')
  const [projectMasterId, setProjectMasterId] = useState('')
  const [savingBindings, setSavingBindings] = useState(false)
  const [refreshingCatalog, setRefreshingCatalog] = useState(false)
  const [checkingSchema, setCheckingSchema] = useState(false)
  const [schemaExpanded, setSchemaExpanded] = useState(false)
  const [schemaResult, setSchemaResult] = useState<ProductionSchemaCheckResult>()
  const [bindingError, setBindingError] = useState('')
  const [refreshingProjects, setRefreshingProjects] = useState(false)
  const [projectCount, setProjectCount] = useState(0)
  const [projectRefreshedAt, setProjectRefreshedAt] = useState('')
  const [openingConfig, setOpeningConfig] = useState(false)
  const [config, setConfig] = useState<ProductionMsgConfig>(() => loadProductionMsgConfig())
  const [savedFlash, setSavedFlash] = useState(false)
  const flashTimerRef = useRef<number | null>(null)

  useEffect(() => {
    if (!open) return
    setConfig(loadProductionMsgConfig())
    setCuttingId(bindings?.selected?.cutting || bindings?.cutting?.tableId || '')
    setProjectMasterId(bindings?.projectMasterTableId || bindings?.selected?.projectMaster || '')
    setBindingError('')
  }, [open, bindings])

  useEffect(() => () => {
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current)
    }
  }, [])

  function triggerSavedFlash() {
    setSavedFlash(true)
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current)
    }
    flashTimerRef.current = window.setTimeout(() => {
      setSavedFlash(false)
      flashTimerRef.current = null
    }, 1500)
  }

  const tableOptions = useMemo(() => {
    if (bindings?.tables && bindings.tables.length > 0) {
      return bindings.tables.map((t) => ({
        value: t.tableId,
        label: t.baseName ? `${t.name}（${t.baseName}）` : t.name,
        rawName: t.name,
      }))
    }
    return (bindings?.sources ?? []).map((s) => ({
      value: s.id,
      label: s.businessSection ? `${s.name}（${s.businessSection}）` : s.name,
      rawName: s.name,
    }))
  }, [bindings])

  const effectiveBindingState = useMemo(() => {
    if (!bindings?.configured || bindings.catalogStatus === 'stale') return 'cache_stale'
    if (schemaResult?.state) return schemaResult.state
    if (!cuttingId || !projectMasterId) return 'unbound'
    return 'ready'
  }, [bindings, schemaResult, cuttingId, projectMasterId])

  async function handleSaveBindings() {
    if (!serviceReady || !canSave || savingBindings) return
    setSavingBindings(true)
    setBindingError('')
    try {
      const selectedProject = tableOptions.find((o) => o.value === projectMasterId)
      await saveBindings({
        cutting: cuttingId,
        projectMasterTableId: projectMasterId,
        projectMasterTableName: selectedProject?.rawName ?? '',
      })
      await onBindingsUpdated()
      toast.success('数据表绑定已保存')
      triggerSavedFlash()
      if (cuttingId && projectMasterId) {
        const schema = await checkSchema()
        setSchemaResult(schema)
      }
    } catch (cause) {
      const message = errorText(cause)
      setBindingError(message)
      toast.error(`保存绑定失败：${message}`)
    } finally {
      setSavingBindings(false)
    }
  }

  async function handleRefreshDataSources() {
    if (!serviceReady || refreshingCatalog) return
    setRefreshingCatalog(true)
    setBindingError('')
    try {
      await refreshDataSources()
      await onBindingsUpdated()
      toast.success('Teable 数据源目录已刷新')
    } catch (cause) {
      const message = errorText(cause)
      setBindingError(message)
      toast.error(`刷新数据源失败：${message}`)
    } finally {
      setRefreshingCatalog(false)
    }
  }

  async function handleToggleCheckSchema() {
    if (schemaExpanded) {
      setSchemaExpanded(false)
      return
    }
    setSchemaExpanded(true)
    if (!serviceReady || checkingSchema) return
    setCheckingSchema(true)
    setBindingError('')
    try {
      const result = await checkSchema()
      setSchemaResult(result)
    } catch (cause) {
      const message = errorText(cause)
      setBindingError(message)
      toast.error(`核对列结构失败：${message}`)
    } finally {
      setCheckingSchema(false)
    }
  }

  async function handleRefreshProjects() {
    if (!serviceReady || !projectMasterId || refreshingProjects) return
    setRefreshingProjects(true)
    setBindingError('')
    try {
      const items = await fetchProjectMasterOptions(projectMasterId, schemaResult?.resolvedProjectFields)
      setProjectCount(items.length)
      setProjectRefreshedAt(formatShortTime(new Date()))
      onProjectsRefreshed?.(items)
      toast.success(`已刷新 ${items.length} 条项目数据`)
    } catch (cause) {
      const message = errorText(cause)
      setBindingError(message)
      toast.error(`刷新项目表失败：${message}`)
    } finally {
      setRefreshingProjects(false)
    }
  }

  function handleToggleConfig(key: keyof ProductionMsgConfig, value: boolean) {
    const next = { ...config, [key]: value }
    setConfig(next)
    saveProductionMsgConfig(next)
    onConfigChanged?.(next)
    triggerSavedFlash()
  }

  async function handleOpenSyncConfig() {
    if (!serviceReady || openingConfig) return
    setOpeningConfig(true)
    try {
      const result = await openSyncConfig()
      if (result.ok) {
        toast.success('已在资源管理器中定位同步规则文件')
      }
    } catch (cause) {
      toast.error(`打开规则文件失败：${errorText(cause)}`)
    } finally {
      setOpeningConfig(false)
    }
  }

  const allSchemaColumns = useMemo(() => {
    if (!schemaResult) return []
    return [...(schemaResult.cuttingColumns ?? []), ...(schemaResult.projectColumns ?? [])]
  }, [schemaResult])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-modal="true"
        aria-labelledby="pm-config-title"
        showCloseButton={false}
        className="pm-config-dialog flex max-h-[min(680px,calc(100svh-2rem))] w-[min(560px,calc(100vw-2rem))] flex-col gap-0 overflow-hidden rounded-xl border border-border bg-background p-0 shadow-lg sm:max-w-[560px]"
      >
        <div className="flex h-[50px] shrink-0 items-center justify-between border-b border-border px-5">
          <div className="flex items-center gap-2.5">
            <DialogTitle id="pm-config-title" className="text-base font-semibold text-foreground">
              生产消息配置
            </DialogTitle>
            <DialogDescription className="sr-only">
              配置生产消息数据写入绑定、同步与解析行为及引用的全局连接
            </DialogDescription>
            {savedFlash && (
              <span
                role="status"
                aria-live="polite"
                className="text-xs font-medium text-muted-foreground transition-opacity motion-reduce:transition-none"
              >
                已保存
              </span>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="关闭配置"
            className="size-7 rounded-md text-muted-foreground hover:text-foreground"
            onClick={() => onOpenChange(false)}
          >
            <X className="size-4" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-5 py-4">
          <section aria-label="数据写入与校验">
            <SectionHeader as="h3" title="数据写入与校验" />
            <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
              <TableBindingSelect
                label="目标数据表（下料）"
                value={cuttingId}
                placeholder="请选择下料记录表"
                allowEmpty
                emptyLabel="暂不绑定下料表"
                options={tableOptions}
                onChange={setCuttingId}
              />
              <div aria-hidden="true" className="mx-4 h-px bg-border" />
              <TableBindingSelect
                label="项目主表"
                value={projectMasterId}
                placeholder="请选择项目主表"
                allowEmpty
                emptyLabel="暂不绑定项目主表"
                options={tableOptions}
                onChange={setProjectMasterId}
              />

              <div aria-hidden="true" className="mx-4 h-px bg-border" />
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <div className="min-w-0 flex-1 text-xs">
                  {effectiveBindingState === 'cache_stale' ? (
                    <span className="inline-flex items-center gap-1.5 text-warn-text">
                      <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>{bindings?.catalogError || schemaResult?.message || '尚未读取到最新 Teable 目录，请刷新数据源。'}</span>
                    </span>
                  ) : effectiveBindingState === 'visibility_or_base_limited' ? (
                    <span className="inline-flex items-center gap-1.5 text-warn-text">
                      <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>{schemaResult?.message || '所选表不可访问或不在同一数据空间。'}</span>
                    </span>
                  ) : effectiveBindingState === 'unbound' ? (
                    <span className="text-muted-foreground">请选择同数据空间下的下料表与项目主表后保存绑定。</span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
                      <span>已配置绑定</span>
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {effectiveBindingState === 'cache_stale' && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!serviceReady || refreshingCatalog}
                      onClick={handleRefreshDataSources}
                    >
                      {refreshingCatalog ? <Spinner className="mr-1.5 size-3.5" /> : <RefreshCw className="mr-1.5 size-3.5" />}
                      <span>刷新数据源</span>
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    aria-describedby={canSave ? undefined : 'binding-save-unavailable'}
                    disabled={!canSave || !serviceReady || savingBindings || !cuttingId}
                    onClick={handleSaveBindings}
                  >
                    {savingBindings && <Spinner className="mr-1.5 size-3.5" />}
                    <span>保存绑定</span>
                  </Button>
                </div>
              </div>

              {!canSave && (
                <div id="binding-save-unavailable" className="px-4 pb-2.5 text-xs text-muted-foreground">
                  当前版本暂不支持在此保存绑定
                </div>
              )}

              <div aria-hidden="true" className="mx-4 h-px bg-border" />
              <div className="flex min-h-12 items-center justify-between gap-4 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">核对列结构</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    校验下料表 10 列（含单选选项）与项目主表 3 角色列
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!serviceReady || checkingSchema}
                  onClick={handleToggleCheckSchema}
                >
                  {checkingSchema && <Spinner className="mr-1.5 size-3.5" />}
                  <span>{schemaExpanded ? '收起核对' : '核对列结构'}</span>
                </Button>
              </div>

              {schemaExpanded && (
                <div>
                  <div aria-hidden="true" className="mx-4 h-px bg-border" />
                  {checkingSchema ? (
                    <div className="flex items-center gap-2 px-4 py-3 text-xs text-muted-foreground" role="status">
                      <Spinner className="size-3.5" />
                      <span>正在核对数据表列结构…</span>
                    </div>
                  ) : allSchemaColumns.length > 0 ? (
                    <div className="py-1" role="list" aria-label="列结构核对结果">
                      {allSchemaColumns.map((col, idx) => (
                        <SchemaColumnRow
                          key={`${col.group ?? 'col'}:${col.role ?? col.name ?? col.column}:${idx}`}
                          item={col}
                          showDivider={idx > 0}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="px-4 py-3 text-xs text-muted-foreground">
                      {schemaResult?.message || '暂无可核对的列结构，请先完成表绑定。'}
                    </div>
                  )}
                </div>
              )}

              <div aria-hidden="true" className="mx-4 h-px bg-border" />
              <div className="flex min-h-12 items-center justify-between gap-4 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">项目主表缓存</div>
                  <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                    已缓存 {projectCount} 条{projectRefreshedAt ? ` · 上次刷新 ${projectRefreshedAt}` : ''}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!serviceReady || !projectMasterId || refreshingProjects}
                  onClick={handleRefreshProjects}
                >
                  {refreshingProjects ? <Spinner className="mr-1.5 size-3.5" /> : <RefreshCw className="mr-1.5 size-3.5" />}
                  <span>刷新项目表</span>
                </Button>
              </div>
            </div>

            {bindingError && (
              <Alert variant="destructive" className="mt-3" role="alert">
                <AlertDescription>{bindingError}</AlertDescription>
              </Alert>
            )}
          </section>

          <section aria-label="同步与解析行为">
            <SectionHeader as="h3" title="同步与解析行为" />
            <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
              <div className="flex min-h-12 items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">写入后自动同步内网</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    开启后在写入数据库的同时自动同步至内网日报；关闭时仅写入数据库
                  </div>
                </div>
                <Switch
                  aria-label="写入后自动同步内网"
                  checked={config.autoSyncFineReport}
                  onCheckedChange={(checked) => handleToggleConfig('autoSyncFineReport', checked)}
                />
              </div>

              <div aria-hidden="true" className="mx-4 h-px bg-border" />
              <div className="flex min-h-12 items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">内网同步规则</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    适用范围：{schemaResult?.intranetConfigSummary || '滨海公司 · 下料'} · 规则配置文件
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!serviceReady || openingConfig}
                  onClick={handleOpenSyncConfig}
                >
                  {openingConfig ? <Spinner className="mr-1.5 size-3.5" /> : <FolderOpen className="mr-1.5 size-3.5" />}
                  <span>打开文件</span>
                </Button>
              </div>

              <div aria-hidden="true" className="mx-4 h-px bg-border" />
              <div className="flex min-h-12 items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">自动剥离聊天记录头</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    粘贴多条企微/微信聊天记录时，自动忽略发件人时间头与空行
                  </div>
                </div>
                <Switch
                  aria-label="自动剥离聊天记录头"
                  checked={config.stripChatHeader}
                  onCheckedChange={(checked) => handleToggleConfig('stripChatHeader', checked)}
                />
              </div>
            </div>
          </section>

          <GlobalConnectionRefs
            connectionIds={['teable', 'intranet']}
            onOpenSettings={(item) => {
              onOpenChange(false)
              openSettingsRoute({ item })
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  )
}
