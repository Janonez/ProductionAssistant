import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { ChevronDown, RefreshCw, Settings2, X } from 'lucide-react'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../../components/ui/alert-dialog'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Checkbox } from '../../components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../components/ui/collapsible'
import { Input } from '../../components/ui/input'
import { Field, FieldContent, FieldError, FieldGroup, FieldLabel } from '../../components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '../../components/ui/dialog'
import { fieldTypeLabel, getRelativeDateString, getTodayDateString, queryDataTable } from '../data-sources/api'
import type { DataQueryResult } from '../data-sources/types'
import { BusinessDatePicker } from './BusinessDatePicker'
import {
  defaultBusinessName,
  type BusinessDataOption,
  type BusinessListItem,
  type ConfigurationSaveResult,
  type SubmissionCatalogTable,
  type SubmissionConfiguration,
} from './business-configuration.types'

function matchesOption(item: BusinessListItem, option: BusinessDataOption) {
  if (option.sourceId && option.fieldId && item.dataSource?.sourceId && item.dataSource?.fieldId) {
    return item.dataSource.sourceId === option.sourceId && item.dataSource.fieldId === option.fieldId
  }
  return item.dataSource?.value === option.value
}

function formatTableLabel(option: BusinessDataOption) {
  if (option.tableName?.trim()) return option.tableName.trim()
  const parts = option.label.split(' · ').map(part => part.trim()).filter(Boolean)
  return parts.length > 1 ? parts[0] : option.label.trim()
}

function formatMetricValue(value: number | null | undefined, decimalPlaces?: number | null) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  if (typeof decimalPlaces === 'number' && Number.isInteger(decimalPlaces) && decimalPlaces >= 0 && decimalPlaces <= 6) {
    return value.toFixed(decimalPlaces)
  }
  return String(value)
}

function resolveCatalogTables(
  catalogTables: readonly SubmissionCatalogTable[] | undefined,
  dataOptions: readonly BusinessDataOption[],
): SubmissionCatalogTable[] {
  if (catalogTables && catalogTables.length > 0) {
    return [...catalogTables]
  }
  const map = new Map<string, SubmissionCatalogTable>()
  for (const option of dataOptions) {
    const tableId = option.sourceId?.trim() || formatTableLabel(option)
    const tableName = formatTableLabel(option)
    const fieldId = option.fieldId?.trim() || option.value
    const fieldName = option.fieldName?.trim() || defaultBusinessName(option)
    let entry = map.get(tableId)
    if (!entry) {
      entry = {
        tableId,
        tableName,
        namespaceId: option.namespaceId ?? '',
        namespaceName: option.namespaceName ?? '',
        fields: [],
        dateFields: option.dateFieldId
          ? [{
              fieldId: option.dateFieldId,
              displayName: option.dateFieldName?.trim() || '日期',
              fieldType: 'date',
              isNumeric: false,
              isDate: true,
            }]
          : [],
        views: [],
      }
      map.set(tableId, entry)
    }
    if (!entry.fields.some(f => f.fieldId === fieldId)) {
      entry.fields.push({
        fieldId,
        displayName: fieldName,
        fieldType: option.fieldType || 'number',
        isNumeric: true,
        isDate: false,
      })
    }
  }
  return [...map.values()]
}

function findOptionForTableField(
  dataOptions: readonly BusinessDataOption[],
  tableId: string,
  fieldId: string,
  fallbackTableName?: string,
  fallbackFieldName?: string,
): BusinessDataOption | undefined {
  const exact = dataOptions.find(option =>
    (option.sourceId === tableId && option.fieldId === fieldId) ||
    option.value === `${tableId}/${fieldId}` ||
    (!option.sourceId && option.value === fieldId),
  )
  if (exact) return exact
  if (!tableId || !fieldId || !fallbackFieldName) return undefined
  return {
    value: `${tableId}/${fieldId}`,
    label: fallbackTableName ? `${fallbackTableName} · ${fallbackFieldName}` : fallbackFieldName,
    sourceId: tableId,
    fieldId,
    tableName: fallbackTableName,
    fieldName: fallbackFieldName,
    aggregation: 'SUM',
  }
}

export function BusinessConfigDialog({
  business,
  existingItems,
  dataOptions,
  catalogTables,
  catalogStatus = 'ready',
  catalogError,
  connectionName,
  openSettings,
  canPick,
  refresh,
  onAddMany,
  onAddedAndRecord,
  onSave,
  onCancel,
  onCloseAutoFocus,
}: {
  business?: BusinessListItem
  existingItems: readonly BusinessListItem[]
  dataOptions: readonly BusinessDataOption[]
  catalogTables?: readonly SubmissionCatalogTable[]
  catalogStatus?: 'ready' | 'unconfigured' | 'error'
  catalogError?: string | null
  connectionName?: string | null
  openSettings?: () => void
  canPick: boolean
  refresh: () => Promise<SubmissionConfiguration | undefined>
  onAddMany: (businesses: BusinessListItem[]) => Promise<ConfigurationSaveResult>
  onAddedAndRecord: (businesses: BusinessListItem[]) => void
  onSave: (business: BusinessListItem) => Promise<ConfigurationSaveResult>
  onCancel: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  if (business) {
    return <EditBusinessDialog
      business={business}
      existingItems={existingItems}
      dataOptions={dataOptions}
      catalogTables={catalogTables}
      catalogStatus={catalogStatus}
      catalogError={catalogError}
      connectionName={connectionName}
      openSettings={openSettings}
      refresh={refresh}
      onSave={onSave}
      onCancel={onCancel}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  }
  return <BatchAddBusinessDialog
    existingItems={existingItems}
    dataOptions={dataOptions}
    catalogTables={catalogTables}
    catalogStatus={catalogStatus}
    catalogError={catalogError}
    openSettings={openSettings}
    canPick={canPick}
    refresh={refresh}
    onAddMany={onAddMany}
    onAddedAndRecord={onAddedAndRecord}
    onCancel={onCancel}
    onCloseAutoFocus={onCloseAutoFocus}
  />
}

function BatchAddBusinessDialog({
  existingItems,
  dataOptions,
  catalogTables,
  catalogStatus,
  catalogError,
  openSettings,
  canPick,
  refresh,
  onAddMany,
  onAddedAndRecord,
  onCancel,
  onCloseAutoFocus,
}: {
  existingItems: readonly BusinessListItem[]
  dataOptions: readonly BusinessDataOption[]
  catalogTables?: readonly SubmissionCatalogTable[]
  catalogStatus: 'ready' | 'unconfigured' | 'error'
  catalogError?: string | null
  openSettings?: () => void
  canPick: boolean
  refresh: () => Promise<SubmissionConfiguration | undefined>
  onAddMany: (businesses: BusinessListItem[]) => Promise<ConfigurationSaveResult>
  onAddedAndRecord: (businesses: BusinessListItem[]) => void
  onCancel: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const tables = useMemo(() => resolveCatalogTables(catalogTables, dataOptions), [catalogTables, dataOptions])

  const addedValues = useMemo(
    () => new Set(dataOptions.filter(opt => existingItems.some(item => matchesOption(item, opt))).map(opt => opt.value)),
    [dataOptions, existingItems],
  )

  const [selectedTableId, setSelectedTableId] = useState<string>(() => {
    const firstWithPending = tables.find(tbl =>
      tbl.fields.some(f => {
        const opt = findOptionForTableField(dataOptions, tbl.tableId, f.fieldId, tbl.tableName, f.displayName)
        return opt && !addedValues.has(opt.value)
      }),
    )
    return (firstWithPending ?? tables[0])?.tableId ?? ''
  })

  useEffect(() => {
    if (tables.length === 0) {
      setSelectedTableId('')
      return
    }
    if (!tables.some(t => t.tableId === selectedTableId)) {
      setSelectedTableId(tables[0].tableId)
    }
  }, [tables, selectedTableId])

  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [names, setNames] = useState<Record<string, string>>({})
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [failure, setFailure] = useState<ConfigurationSaveResult>()
  const [saving, setSaving] = useState<'save' | 'record' | null>(null)
  const [refreshingCatalog, setRefreshingCatalog] = useState(false)
  const generatedIds = useRef<Record<string, string>>({})

  const activeTable = tables.find(t => t.tableId === selectedTableId) ?? tables[0]

  const selectedOptions = useMemo(
    () => dataOptions.filter(opt => selected[opt.value] && !addedValues.has(opt.value)),
    [dataOptions, selected, addedValues],
  )

  function idFor(optionValue: string) {
    return (generatedIds.current[optionValue] ??= crypto.randomUUID())
  }

  function toggle(option: BusinessDataOption, defaultName: string, checked: boolean) {
    if (saving || addedValues.has(option.value)) return
    setSelected(current => ({ ...current, [option.value]: checked }))
    if (checked) {
      setNames(current => current[option.value] !== undefined ? current : { ...current, [option.value]: defaultName })
    }
    setRowErrors(current => {
      if (!current[option.value]) return current
      const next = { ...current }
      delete next[option.value]
      return next
    })
    if (failure && !failure.conflict) setFailure(undefined)
  }

  function changeName(optionValue: string, value: string) {
    setNames(current => ({ ...current, [optionValue]: value }))
    setRowErrors(current => {
      if (!current[optionValue]) return current
      const next = { ...current }
      delete next[optionValue]
      return next
    })
    if (failure && !failure.conflict) setFailure(undefined)
  }

  async function submit(recordAfter: boolean) {
    if (saving || failure?.conflict || selectedOptions.length === 0) return
    const existingNames = new Set(existingItems.map(item => item.name.trim().toLowerCase()))
    const batchNames = new Map<string, string>()
    const nextErrors: Record<string, string> = {}
    const additions: BusinessListItem[] = []

    for (const option of selectedOptions) {
      const defaultFieldName = option.fieldName?.trim() || defaultBusinessName(option)
      const trimmed = (names[option.value] ?? defaultFieldName).trim()
      const key = trimmed.toLowerCase()
      if (!trimmed) {
        nextErrors[option.value] = '请输入业务名称'
        continue
      }
      if (existingNames.has(key)) {
        nextErrors[option.value] = '业务名称已存在'
        continue
      }
      const firstHolder = batchNames.get(key)
      if (firstHolder) {
        nextErrors[option.value] = '业务名称不能重复'
        if (!nextErrors[firstHolder]) nextErrors[firstHolder] = '业务名称不能重复'
        continue
      }
      batchNames.set(key, option.value)

      const table = tables.find(t => t.tableId === option.sourceId)
      const resolvedDateId = option.dateFieldId ?? table?.dateFields[0]?.fieldId ?? null
      const resolvedDateField = table?.dateFields.find(d => d.fieldId === resolvedDateId)

      additions.push({
        id: idFor(option.value),
        name: trimmed,
        dataSource: {
          ...option,
          aggregation: option.aggregation ?? 'SUM',
          dateFieldId: resolvedDateId,
          dateFieldName: resolvedDateField?.displayName ?? option.dateFieldName ?? null,
          viewId: null,
          viewName: null,
        },
        position: { status: 'unconfigured' },
      })
    }

    if (Object.keys(nextErrors).length > 0) {
      setRowErrors(nextErrors)
      return
    }

    setSaving(recordAfter ? 'record' : 'save')
    setFailure(undefined)
    const result = await onAddMany(additions)
    if (result.configuration) {
      if (recordAfter) onAddedAndRecord(additions)
      else onCancel()
      return
    }

    const backendErrors: Record<string, string> = {}
    if (result.fieldErrors) {
      for (const [fieldKey, message] of Object.entries(result.fieldErrors)) {
        const match = /^businesses\[(\d+)\]\./.exec(fieldKey)
        if (match) {
          const opt = selectedOptions[Number(match[1])]
          if (opt && message) backendErrors[opt.value] = message
        }
      }
    }
    if (Object.keys(backendErrors).length > 0) setRowErrors(backendErrors)
    setFailure(result)
    setSaving(null)
  }

  return <Dialog open onOpenChange={open => { if (!open && !saving) onCancel() }}>
    <DialogContent
      className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto sm:max-w-[540px]"
      showCloseButton={!saving}
      onEscapeKeyDown={event => { if (saving) event.preventDefault() }}
      onInteractOutside={event => { if (saving) event.preventDefault() }}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <DialogHeader className="pr-6">
        <DialogTitle>添加业务</DialogTitle>
        <DialogDescription>先选择数据表，再勾选该表下要填报的字段，可切换多张表批量添加。</DialogDescription>
      </DialogHeader>
      {failure?.error && <Alert variant="destructive"><AlertDescription>{failure.error}
        {failure.conflict && <Button variant="outline" size="sm" onClick={async () => { if (await refresh()) setFailure(undefined) }}>刷新配置</Button>}
      </AlertDescription></Alert>}

      {tables.length === 0 ? (
        <div role="status" className="space-y-3 rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          <p>
            {catalogStatus === 'unconfigured'
              ? '尚未配置数据库连接，请先前往连接设置配置实例地址与 API 令牌。'
              : catalogStatus === 'error'
                ? (catalogError || '读取数据表目录失败，请检查连接设置或刷新数据源。')
                : '暂无可填报数据'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={refreshingCatalog}
              onClick={async () => {
                setRefreshingCatalog(true)
                try { await refresh() } finally { setRefreshingCatalog(false) }
              }}
            >
              <RefreshCw className={refreshingCatalog ? 'size-4 animate-spin' : 'size-4'} />
              <span>{refreshingCatalog ? '刷新中…' : '刷新数据源'}</span>
            </Button>
            {openSettings && (
              <Button type="button" size="sm" variant="outline" onClick={() => { onCancel(); openSettings() }}>
                <Settings2 className="size-4" />
                <span>前往连接设置</span>
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <Field>
            <div className="flex items-center justify-between gap-2">
              <FieldLabel htmlFor="batch-data-table">数据表</FieldLabel>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                disabled={refreshingCatalog || !!saving}
                onClick={async () => {
                  setRefreshingCatalog(true)
                  try { await refresh() } finally { setRefreshingCatalog(false) }
                }}
              >
                <RefreshCw className={refreshingCatalog ? 'size-3.5 animate-spin' : 'size-3.5'} />
                <span>{refreshingCatalog ? '刷新中…' : '刷新目录'}</span>
              </Button>
            </div>
            <FieldContent>
              <Select value={activeTable?.tableId ?? ''} onValueChange={setSelectedTableId} disabled={!!saving}>
                <SelectTrigger id="batch-data-table" aria-label="选择数据表" className="w-full">
                  <SelectValue placeholder="请选择数据表" />
                </SelectTrigger>
                <SelectContent position="popper">
                  {tables.map(tbl => {
                    const checkedInTbl = tbl.fields.filter(f => {
                      const opt = findOptionForTableField(dataOptions, tbl.tableId, f.fieldId, tbl.tableName, f.displayName)
                      return opt && selected[opt.value] && !addedValues.has(opt.value)
                    }).length
                    return (
                      <SelectItem key={tbl.tableId} value={tbl.tableId}>
                        <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
                          <span className="truncate font-medium">{tbl.tableName}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {tbl.fields.length} 个字段{checkedInTbl > 0 ? ` · 已选 ${checkedInTbl}` : ''}
                          </span>
                        </span>
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
            </FieldContent>
          </Field>

          {activeTable && (
            <div className="space-y-2">
              <div className="text-xs text-muted-foreground">
                选择「{activeTable.tableName}」的字段
              </div>

              <div className="max-h-[38dvh] divide-y overflow-y-auto rounded-md border" role="group" aria-label="当前表可选字段">
                {activeTable.fields.map(field => {
                  const option = findOptionForTableField(
                    dataOptions,
                    activeTable.tableId,
                    field.fieldId,
                    activeTable.tableName,
                    field.displayName,
                  )
                  if (!option) return null
                  const optionIndex = dataOptions.indexOf(option)
                  const alreadyAdded = addedValues.has(option.value)
                  const checked = !alreadyAdded && Boolean(selected[option.value])
                  const checkId = `batch-source-${activeTable.tableId}-${optionIndex >= 0 ? optionIndex : field.fieldId}`
                  const nameId = `batch-name-${activeTable.tableId}-${optionIndex >= 0 ? optionIndex : field.fieldId}`
                  const errorId = `batch-error-${activeTable.tableId}-${optionIndex >= 0 ? optionIndex : field.fieldId}`
                  const rowError = rowErrors[option.value]

                  return <Fragment key={option.value}>
                    <div className="space-y-2 px-3 py-2.5">
                      <div className="flex items-center justify-between gap-3">
                        <label htmlFor={checkId} className={alreadyAdded ? 'flex min-w-0 flex-1 items-center gap-2.5 text-sm text-muted-foreground' : 'flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-sm'}>
                          <Checkbox
                            id={checkId}
                            checked={alreadyAdded || checked}
                            disabled={alreadyAdded || !!saving}
                            onCheckedChange={value => toggle(option, field.displayName, value === true)}
                          />
                          <span className="min-w-0 truncate font-medium">{field.displayName}</span>
                        </label>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Badge variant="outline" className="text-xs font-normal">{fieldTypeLabel(field.fieldType)}</Badge>
                          {alreadyAdded && <Badge variant="secondary">已添加</Badge>}
                        </div>
                      </div>
                      {checked && (
                        <div className="space-y-1 pl-6">
                          <Input
                            id={nameId}
                            aria-label={`${field.displayName} 业务名称`}
                            aria-invalid={!!rowError}
                            aria-describedby={rowError ? errorId : undefined}
                            value={names[option.value] ?? ''}
                            disabled={!!saving}
                            placeholder="请输入业务名称"
                            className="h-8 text-sm"
                            onChange={event => changeName(option.value, event.target.value)}
                          />
                          {rowError && <FieldError id={errorId}>{rowError}</FieldError>}
                        </div>
                      )}
                    </div>
                  </Fragment>
                })}
              </div>
            </div>
          )}

          {selectedOptions.length > 0 && (
            <div className="space-y-1.5 rounded-md border bg-muted/25 px-3 py-2" aria-label="已选业务汇总">
              <div className="text-xs text-muted-foreground">已选 {selectedOptions.length} 项：</div>
              <div className="flex flex-wrap gap-1.5">
                {selectedOptions.map(opt => {
                  const displayName = (names[opt.value] ?? opt.fieldName ?? defaultBusinessName(opt)).trim() || defaultBusinessName(opt)
                  const tblName = formatTableLabel(opt)
                  return (
                    <Badge key={opt.value} variant="secondary" className="gap-1 pr-1 font-normal">
                      <span className="max-w-44 truncate">{tblName} / {displayName}</span>
                      <button
                        type="button"
                        aria-label={`移除 ${displayName}`}
                        disabled={!!saving}
                        className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                        onClick={() => toggle(opt, displayName, false)}
                      >
                        <X className="size-3" />
                      </button>
                    </Badge>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}

      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" disabled={!!saving} onClick={onCancel}>取消</Button>
        {canPick ? <>
          <Button type="button" variant="outline" disabled={!!saving || selectedOptions.length === 0 || !!failure?.conflict} onClick={() => void submit(false)}>
            {saving === 'save' ? '添加中…' : '仅添加'}
          </Button>
          <Button type="button" disabled={!!saving || selectedOptions.length === 0 || !!failure?.conflict} onClick={() => void submit(true)}>
            {saving === 'record' ? '添加中…' : '添加并录制位置'}
          </Button>
        </> : (
          <Button type="button" disabled={!!saving || selectedOptions.length === 0 || !!failure?.conflict} onClick={() => void submit(false)}>
            {saving === 'save' ? '添加中…' : '仅添加'}
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

function EditBusinessDialog({
  business,
  existingItems,
  dataOptions,
  catalogTables,
  catalogStatus,
  catalogError,
  connectionName,
  openSettings,
  refresh,
  onSave,
  onCancel,
  onCloseAutoFocus,
}: {
  business: BusinessListItem
  existingItems: readonly BusinessListItem[]
  dataOptions: readonly BusinessDataOption[]
  catalogTables?: readonly SubmissionCatalogTable[]
  catalogStatus: 'ready' | 'unconfigured' | 'error'
  catalogError?: string | null
  connectionName?: string | null
  openSettings?: () => void
  refresh: () => Promise<SubmissionConfiguration | undefined>
  onSave: (business: BusinessListItem) => Promise<ConfigurationSaveResult>
  onCancel: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const tables = useMemo(() => resolveCatalogTables(catalogTables, dataOptions), [catalogTables, dataOptions])
  const matchedInitialOption = business.dataSource
    ? dataOptions.find(option => matchesOption(business, option))
    : undefined

  const initialTableId = matchedInitialOption?.sourceId ?? business.dataSource?.sourceId ?? tables[0]?.tableId ?? ''
  const initialFieldId = matchedInitialOption?.fieldId ?? business.dataSource?.fieldId ?? ''

  const [tableId, setTableId] = useState(initialTableId)
  const [fieldId, setFieldId] = useState(initialFieldId)
  const [name, setName] = useState(business.name)

  const [failure, setFailure] = useState<ConfigurationSaveResult>()
  const [saving, setSaving] = useState(false)
  const [testDate, setTestDate] = useState(() => getTodayDateString())
  const [testingFetch, setTestingFetch] = useState(false)
  const [testResult, setTestResult] = useState<DataQueryResult | null>(null)
  const [testError, setTestError] = useState('')
  const [samplesOpen, setSamplesOpen] = useState(false)
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false)
  const [refreshingCatalog, setRefreshingCatalog] = useState(false)

  const activeTable = tables.find(t => t.tableId === tableId)
  const tableFields = activeTable?.fields ?? []
  const activeField = tableFields.find(f => f.fieldId === fieldId)
  const baseOption = activeTable && activeField
    ? findOptionForTableField(dataOptions, activeTable.tableId, activeField.fieldId, activeTable.tableName, activeField.displayName)
    : undefined

  const primaryDateField = activeTable?.dateFields[0]
  const resolvedDateFieldId = primaryDateField?.fieldId ?? baseOption?.dateFieldId ?? null
  const resolvedDateFieldName = primaryDateField?.displayName ?? baseOption?.dateFieldName ?? null

  const sourceOption: BusinessDataOption | undefined = baseOption
    ? {
        ...baseOption,
        aggregation: 'SUM',
        dateFieldId: resolvedDateFieldId,
        dateFieldName: resolvedDateFieldName,
        viewId: null,
        viewName: null,
      }
    : undefined

  const otherNames = existingItems.filter(item => item.id !== business.id).map(item => item.name)
  const fields = failure?.fieldErrors ?? {}

  const hasBrokenStoredSource = Boolean(
    business.dataSource &&
    tableId === initialTableId &&
    fieldId === initialFieldId &&
    (business.dataSourceStatus === 'needs_rebind' || (catalogStatus === 'ready' && !matchedInitialOption)),
  )
  const isDirty =
    name.trim() !== business.name.trim() ||
    tableId !== initialTableId ||
    fieldId !== initialFieldId

  const nameDuplicate = otherNames.some(other => other.toLowerCase() === name.trim().toLowerCase())
  const canSubmit = Boolean(sourceOption && name.trim() && !nameDuplicate && !saving && !failure?.conflict)

  function clearField(key: string) {
    setFailure(previous => previous?.conflict ? previous : previous && { ...previous, error: undefined, fieldErrors: { ...previous.fieldErrors, [key]: '' } })
  }

  function handleTableChange(nextTableId: string) {
    setTableId(nextTableId)
    const nextTable = tables.find(t => t.tableId === nextTableId)
    setFieldId(nextTable?.fields.length === 1 ? nextTable.fields[0].fieldId : '')
    setTestResult(null)
    setTestError('')
    setSamplesOpen(false)
    clearField('business.dataSource')
  }

  function handleFieldChange(nextFieldId: string) {
    setFieldId(nextFieldId)
    setTestResult(null)
    setTestError('')
    setSamplesOpen(false)
    clearField('business.dataSource')
  }

  async function saveBusiness() {
    if (saving || failure?.conflict) return false
    const fieldErrors: Record<string, string> = {}
    if (!sourceOption) fieldErrors['business.dataSource'] = '请选择数据表和字段'
    if (!name.trim()) fieldErrors['business.name'] = '请输入业务名称'
    else if (nameDuplicate) fieldErrors['business.name'] = '业务名称已存在'
    if (Object.keys(fieldErrors).length) {
      setFailure({ ...failure, fieldErrors })
      return false
    }

    setSaving(true)
    setFailure(undefined)
    const result = await onSave({ id: business.id, name: name.trim(), dataSource: sourceOption!, position: business.position })
    if (result.configuration) {
      return true
    }
    setFailure(result)
    setSaving(false)
    return false
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (await saveBusiness()) {
      onCancel()
    }
  }

  async function runTestFetch(overrideDate?: string) {
    if (!sourceOption?.sourceId || !sourceOption?.fieldId || testingFetch) return
    const targetDate = overrideDate ?? testDate
    setTestingFetch(true)
    setTestError('')
    setTestResult(null)
    setSamplesOpen(false)
    try {
      const result = await queryDataTable({
        connectionId: sourceOption.connectionId ?? 'teable-default',
        tableId: sourceOption.sourceId,
        valueFieldId: sourceOption.fieldId,
        dateFieldId: sourceOption.dateFieldId ?? undefined,
        startDate: sourceOption.dateFieldId ? targetDate : undefined,
        endDate: sourceOption.dateFieldId ? targetDate : undefined,
        aggregation: 'SUM',
        includeSampleRecords: true,
        sampleLimit: 20,
      })
      setTestResult(result)
    } catch (reason) {
      setTestError(reason instanceof Error ? reason.message : '测试取数失败，请稍后重试。')
    } finally {
      setTestingFetch(false)
    }
  }

  function handleOpenSettingsClick() {
    if (!openSettings) return
    if (!isDirty) {
      onCancel()
      openSettings()
      return
    }
    setLeaveConfirmOpen(true)
  }

  async function handleRefreshCatalog() {
    if (refreshingCatalog) return
    setRefreshingCatalog(true)
    try {
      await refresh()
    } finally {
      setRefreshingCatalog(false)
    }
  }

  const samples = testResult?.sampleRecords ?? []

  return <>
    <Dialog open modal={!leaveConfirmOpen} onOpenChange={open => { if (!open && !saving && !leaveConfirmOpen) onCancel() }}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto sm:max-w-[540px]"
        showCloseButton={!saving}
        onEscapeKeyDown={event => { if (saving || leaveConfirmOpen) event.preventDefault() }}
        onInteractOutside={event => { if (saving || leaveConfirmOpen) event.preventDefault() }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="pr-6">
          <DialogTitle>编辑业务</DialogTitle>
          <DialogDescription>选择数据表与字段并核对取数结果，填报位置可在列表中录制或预览。</DialogDescription>
        </DialogHeader>
        {failure?.error && <Alert variant="destructive"><AlertDescription>{failure.error}
          {failure.conflict && <Button variant="outline" size="sm" onClick={async () => { if (await refresh()) setFailure(undefined) }}>刷新配置</Button>}
        </AlertDescription></Alert>}
        {hasBrokenStoredSource && (
          <Alert variant="destructive">
            <AlertDescription>{business.dataSourceMessage || '原数据来源已删除，请重新选择数据表与字段。'}</AlertDescription>
          </Alert>
        )}
        {catalogStatus !== 'ready' && !hasBrokenStoredSource && (
          <Alert variant={catalogStatus === 'error' ? 'destructive' : 'default'}>
            <AlertDescription>
              {catalogStatus === 'unconfigured'
                ? '尚未配置数据库连接，请前往连接设置完成配置。'
                : (catalogError || '读取数据表目录失败，可刷新目录或前往连接设置检查。')}
            </AlertDescription>
          </Alert>
        )}
        <form onSubmit={submit} className="space-y-4" noValidate>
          <FieldGroup className="gap-4 rounded-lg border border-border bg-surface-group p-3.5">
            <Field data-invalid={!!fields['business.dataSource'] && !activeTable}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel htmlFor="business-data-table">数据表（必填）</FieldLabel>
                <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs hover:bg-surface-hover" disabled={refreshingCatalog || saving} onClick={() => void handleRefreshCatalog()}>
                  <RefreshCw className={refreshingCatalog ? 'size-3.5 animate-spin' : 'size-3.5'} />
                  <span>{refreshingCatalog ? '刷新中…' : '刷新目录'}</span>
                </Button>
              </div>
              <FieldContent>
                <Select value={tableId} onValueChange={handleTableChange} disabled={saving}>
                  <SelectTrigger id="business-data-table" className="w-full border-border-strong bg-surface-control shadow-none" aria-label="数据表" aria-invalid={!!fields['business.dataSource'] && !activeTable}>
                    <SelectValue placeholder="请选择数据表" />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {business.dataSource?.sourceId && !tables.some(t => t.tableId === business.dataSource?.sourceId) && (
                      <SelectItem disabled value={business.dataSource.sourceId}>
                        <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                          <span className="truncate">{formatTableLabel(business.dataSource)}</span>
                          <span className="shrink-0 text-xs text-destructive">不可用</span>
                        </span>
                      </SelectItem>
                    )}
                    {tables.map(tbl => (
                      <SelectItem key={tbl.tableId} value={tbl.tableId}>
                        <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
                          <span className="truncate font-medium">{tbl.tableName}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">{tbl.fields.length} 个字段</span>
                        </span>
                      </SelectItem>
                    ))}
                    {tables.length === 0 && <p role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">暂无可用数据表</p>}
                  </SelectContent>
                </Select>
              </FieldContent>
            </Field>

            <Field data-invalid={!!fields['business.dataSource']}>
              <FieldLabel htmlFor="business-data-field">数据字段（必填）</FieldLabel>
              <FieldContent>
                <Select value={fieldId} onValueChange={handleFieldChange} disabled={saving || !tableId}>
                  <SelectTrigger
                    id="business-data-field"
                    className="w-full border-border-strong bg-surface-control shadow-none"
                    aria-label="数据字段"
                    aria-invalid={!!fields['business.dataSource']}
                    aria-describedby={fields['business.dataSource'] ? 'business-source-error' : undefined}
                  >
                    <SelectValue placeholder={tableId ? '请选择该表中的字段' : '请先选择数据表'} />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {business.dataSource?.fieldId && tableId === initialTableId && !tableFields.some(f => f.fieldId === business.dataSource?.fieldId) && (
                      <SelectItem disabled value={business.dataSource.fieldId}>
                        <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                          <span className="truncate">{business.dataSource.fieldName || defaultBusinessName(business.dataSource)}</span>
                          <span className="shrink-0 text-xs text-destructive">待重绑</span>
                        </span>
                      </SelectItem>
                    )}
                    {tableFields.map(f => (
                      <SelectItem key={f.fieldId} value={f.fieldId}>
                        <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
                          <span className="truncate font-medium">{f.displayName}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">{fieldTypeLabel(f.fieldType)}</span>
                        </span>
                      </SelectItem>
                    ))}
                    {tableFields.length === 0 && <p role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">当前数据表无可选数值字段</p>}
                  </SelectContent>
                </Select>
                <FieldError id="business-source-error">{fields['business.dataSource']}</FieldError>
              </FieldContent>
            </Field>

            {sourceOption && (
              <div className="space-y-3 rounded-lg border border-border bg-surface-group p-3.5 text-sm" aria-label="数据来源摘要">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate font-semibold">
                      {activeField?.displayName || sourceOption.fieldName || defaultBusinessName(sourceOption)}
                    </span>
                    <Badge variant="secondary">{activeTable?.tableName || formatTableLabel(sourceOption)}</Badge>
                    <span className="text-xs text-muted-foreground">
                      {activeTable?.namespaceName || connectionName || 'Teable'}
                    </span>
                  </div>
                  <Badge variant={catalogStatus === 'ready' ? 'outline' : 'secondary'}>
                    {catalogStatus === 'ready' ? '正常' : '待校验'}
                  </Badge>
                </div>

                {sourceOption.sourceId && sourceOption.fieldId && (
                  <div className="space-y-2.5 border-t pt-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {sourceOption.dateFieldId && (
                        <>
                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 border-border-strong bg-surface-control px-2.5 text-xs shadow-none hover:bg-surface-hover"
                              disabled={testingFetch}
                              onClick={() => {
                                const today = getRelativeDateString(0)
                                setTestDate(today)
                                void runTestFetch(today)
                              }}
                            >
                              今天
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 border-border-strong bg-surface-control px-2.5 text-xs shadow-none hover:bg-surface-hover"
                              disabled={testingFetch}
                              onClick={() => {
                                const yesterday = getRelativeDateString(-1)
                                setTestDate(yesterday)
                                void runTestFetch(yesterday)
                              }}
                            >
                              昨天
                            </Button>
                          </div>
                          <BusinessDatePicker
                            id="business-source-test-date"
                            label="测试取数日期"
                            value={testDate}
                            invalid={false}
                            disabled={testingFetch}
                            onChange={setTestDate}
                          />
                        </>
                      )}
                      <Button type="button" size="sm" variant="outline" className="h-8 border-border-strong bg-surface-control shadow-none hover:bg-surface-hover" disabled={testingFetch} onClick={() => void runTestFetch()}>
                        {testingFetch ? '取数中…' : '测试取数'}
                      </Button>
                    </div>

                    {testError && (
                      <Alert variant="destructive">
                        <AlertDescription>{testError}</AlertDescription>
                      </Alert>
                    )}

                    {testResult && !testResult.succeeded && (
                      <Alert variant="destructive">
                        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                          <span>{testResult.message}</span>
                          {testResult.status === 'needs_rebind' && (
                            <Button type="button" size="sm" variant="outline" disabled={refreshingCatalog} onClick={() => void handleRefreshCatalog()}>
                              刷新目录
                            </Button>
                          )}
                        </AlertDescription>
                      </Alert>
                    )}

                    {testResult && testResult.succeeded && (testResult.status === 'empty' || testResult.rowCount === 0) && (
                      <div role="status" className="rounded-lg border border-dashed bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
                        当日无匹配记录{testResult.metadata?.businessDate ? `（${testResult.metadata.businessDate}）` : ''}
                      </div>
                    )}

                    {testResult && testResult.succeeded && testResult.status !== 'empty' && testResult.rowCount > 0 && (
                      <div className="space-y-2">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <div className="flex flex-col gap-0.5 rounded-lg border border-border-strong bg-surface-control px-3 py-2">
                            <span className="truncate text-xs text-muted-foreground">
                              {activeField?.displayName || sourceOption.fieldName || defaultBusinessName(sourceOption)}
                            </span>
                            <span className="text-base font-semibold tabular-nums">
                              {formatMetricValue(testResult.value, testResult.decimalPlaces)}
                              {testResult.unit ? ` ${testResult.unit}` : ''}
                            </span>
                          </div>
                          <div className="flex flex-col gap-0.5 rounded-lg border border-border-strong bg-surface-control px-3 py-2">
                            <span className="text-xs text-muted-foreground">匹配记录</span>
                            <span className="text-sm font-medium tabular-nums">
                              命中 {testResult.rowCount} 条
                              {testResult.metadata?.businessDate ? ` · ${testResult.metadata.businessDate}` : ''}
                            </span>
                          </div>
                        </div>
                        {samples.length > 0 && (
                          <Collapsible open={samplesOpen} onOpenChange={setSamplesOpen}>
                            <CollapsibleTrigger asChild>
                              <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-xs text-muted-foreground">
                                <ChevronDown className={samplesOpen ? 'size-3.5 rotate-180 transition-transform' : 'size-3.5 transition-transform'} />
                                <span>查看命中记录（前 {samples.length} 条）</span>
                              </Button>
                            </CollapsibleTrigger>
                            <CollapsibleContent className="pt-1.5">
                              <ul className="max-h-36 space-y-1.5 overflow-y-auto" aria-label="命中记录明细">
                                {samples.map((record, index) => (
                                  <li key={record.recordId || index} className="flex items-center justify-between gap-3 rounded-md border bg-background px-2.5 py-1.5 text-xs">
                                    <span className="text-muted-foreground">{record.dateText || '—'}</span>
                                    <span className="font-medium tabular-nums">
                                      {record.numericValue === null || record.numericValue === undefined ? '—' : String(record.numericValue)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </CollapsibleContent>
                          </Collapsible>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <Field data-invalid={!!fields['business.name']}>
              <FieldLabel htmlFor="business-name">业务名称</FieldLabel>
              <Input
                id="business-name"
                value={name}
                className="border-border-strong bg-surface-control shadow-none"
                aria-invalid={!!fields['business.name']}
                aria-describedby={fields['business.name'] ? 'business-name-error' : undefined}
                onChange={event => { setName(event.target.value); clearField('business.name') }}
              />
              <FieldError id="business-name-error">{fields['business.name']}</FieldError>
            </Field>
          </FieldGroup>
          <DialogFooter className="gap-2 sm:justify-between">
            <div>
              {openSettings && (
                <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={handleOpenSettingsClick}>
                  <Settings2 className="size-4" />
                  <span>前往连接设置</span>
                </Button>
              )}
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="outline" className="border-border-strong bg-surface-control shadow-none hover:bg-surface-hover" disabled={saving} onClick={onCancel}>取消</Button>
              <Button type="submit" disabled={!canSubmit}>{saving ? '保存中…' : '保存'}</Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <AlertDialog open={leaveConfirmOpen} onOpenChange={setLeaveConfirmOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>有未保存的修改</AlertDialogTitle>
          <AlertDialogDescription>当前业务名称或数据来源尚未保存（已录制的填报位置不会丢失）。是否先保存再前往连接设置？</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2">
          <AlertDialogCancel disabled={saving}>继续编辑</AlertDialogCancel>
          <Button type="button" variant="outline" disabled={saving} onClick={() => {
            setLeaveConfirmOpen(false)
            onCancel()
            openSettings?.()
          }}>
            放弃并前往设置
          </Button>
          <Button type="button" disabled={!canSubmit} onClick={async () => {
            const ok = await saveBusiness()
            setLeaveConfirmOpen(false)
            if (ok) {
              onCancel()
              openSettings?.()
            }
          }}>
            {saving ? '保存中…' : '保存并前往设置'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}
