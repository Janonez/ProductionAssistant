import { Fragment, useMemo, useRef, useState, type FormEvent } from 'react'
import { Alert, AlertDescription } from '../../components/ui/alert'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Checkbox } from '../../components/ui/checkbox'
import { Input } from '../../components/ui/input'
import { Field, FieldContent, FieldError, FieldGroup, FieldLabel } from '../../components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '../../components/ui/dialog'
import {
  defaultBusinessName,
  type BusinessDataOption,
  type BusinessListItem,
  type ConfigurationSaveResult,
  type SubmissionConfiguration,
} from './business-configuration.types'

function matchesOption(item: BusinessListItem, option: BusinessDataOption) {
  if (option.sourceId && option.fieldId && item.dataSource?.sourceId && item.dataSource?.fieldId) {
    return item.dataSource.sourceId === option.sourceId && item.dataSource.fieldId === option.fieldId
  }
  return item.dataSource?.value === option.value
}

export function BusinessConfigDialog({
  business,
  existingItems,
  dataOptions,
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
      refresh={refresh}
      onSave={onSave}
      onCancel={onCancel}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  }
  return <BatchAddBusinessDialog
    existingItems={existingItems}
    dataOptions={dataOptions}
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
  canPick,
  refresh,
  onAddMany,
  onAddedAndRecord,
  onCancel,
  onCloseAutoFocus,
}: {
  existingItems: readonly BusinessListItem[]
  dataOptions: readonly BusinessDataOption[]
  canPick: boolean
  refresh: () => Promise<SubmissionConfiguration | undefined>
  onAddMany: (businesses: BusinessListItem[]) => Promise<ConfigurationSaveResult>
  onAddedAndRecord: (businesses: BusinessListItem[]) => void
  onCancel: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [names, setNames] = useState<Record<string, string>>({})
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [failure, setFailure] = useState<ConfigurationSaveResult>()
  const [saving, setSaving] = useState<'save' | 'record' | null>(null)
  const generatedIds = useRef<Record<string, string>>({})

  const addedValues = useMemo(
    () => new Set(dataOptions.filter(opt => existingItems.some(item => matchesOption(item, opt))).map(opt => opt.value)),
    [dataOptions, existingItems],
  )
  const selectedOptions = useMemo(
    () => dataOptions.filter(opt => selected[opt.value] && !addedValues.has(opt.value)),
    [dataOptions, selected, addedValues],
  )

  function idFor(optionValue: string) {
    return (generatedIds.current[optionValue] ??= crypto.randomUUID())
  }

  function toggle(option: BusinessDataOption, checked: boolean) {
    if (saving || addedValues.has(option.value)) return
    setSelected(current => ({ ...current, [option.value]: checked }))
    if (checked) {
      setNames(current => current[option.value] !== undefined ? current : { ...current, [option.value]: defaultBusinessName(option) })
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
      const trimmed = (names[option.value] ?? defaultBusinessName(option)).trim()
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
      additions.push({
        id: idFor(option.value),
        name: trimmed,
        dataSource: option,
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
      className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto sm:max-w-[520px]"
      showCloseButton={!saving}
      onEscapeKeyDown={event => { if (saving) event.preventDefault() }}
      onInteractOutside={event => { if (saving) event.preventDefault() }}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <DialogHeader className="pr-6">
        <DialogTitle>添加业务</DialogTitle>
        <DialogDescription>勾选需要填报的数据来源，添加后可一次性录制所有填写位置。</DialogDescription>
      </DialogHeader>
      {failure?.error && <Alert variant="destructive"><AlertDescription>{failure.error}
        {failure.conflict && <Button variant="outline" size="sm" onClick={async () => { if (await refresh()) setFailure(undefined) }}>刷新配置</Button>}
      </AlertDescription></Alert>}
      {dataOptions.length === 0 ? (
        <p role="status" className="rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">暂无可填报数据</p>
      ) : (
        <div className="max-h-[50dvh] divide-y overflow-y-auto rounded-md border" role="group" aria-label="可选数据来源">
          {dataOptions.map((option, index) => {
            const alreadyAdded = addedValues.has(option.value)
            const checked = !alreadyAdded && Boolean(selected[option.value])
            const checkId = `batch-source-${index}`
            const nameId = `batch-name-${index}`
            const errorId = `batch-error-${index}`
            const rowError = rowErrors[option.value]
            return <Fragment key={option.value}>
              <div className="space-y-2 px-3 py-2.5">
                <div className="flex items-center justify-between gap-3">
                  <label htmlFor={checkId} className={alreadyAdded ? 'flex min-w-0 flex-1 items-center gap-2.5 text-sm text-muted-foreground' : 'flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-sm'}>
                    <Checkbox
                      id={checkId}
                      checked={alreadyAdded || checked}
                      disabled={alreadyAdded || !!saving}
                      onCheckedChange={value => toggle(option, value === true)}
                    />
                    <span className="min-w-0 truncate font-medium">{option.label}</span>
                  </label>
                  {alreadyAdded && <Badge variant="secondary" className="shrink-0">已添加</Badge>}
                </div>
                {checked && <div className="pl-6">
                  <Input
                    id={nameId}
                    aria-label={`${option.label} 业务名称`}
                    aria-invalid={!!rowError}
                    aria-describedby={rowError ? errorId : undefined}
                    value={names[option.value] ?? ''}
                    disabled={!!saving}
                    placeholder="请输入业务名称"
                    onChange={event => changeName(option.value, event.target.value)}
                  />
                  {rowError && <FieldError id={errorId} className="mt-1">{rowError}</FieldError>}
                </div>}
              </div>
            </Fragment>
          })}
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
  refresh,
  onSave,
  onCancel,
  onCloseAutoFocus,
}: {
  business: BusinessListItem
  existingItems: readonly BusinessListItem[]
  dataOptions: readonly BusinessDataOption[]
  refresh: () => Promise<SubmissionConfiguration | undefined>
  onSave: (business: BusinessListItem) => Promise<ConfigurationSaveResult>
  onCancel: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const [source, setSource] = useState(business.dataSource?.value ?? '')
  const [name, setName] = useState(business.name)
  const [failure, setFailure] = useState<ConfigurationSaveResult>()
  const [saving, setSaving] = useState(false)
  const otherNames = existingItems.filter(item => item.id !== business.id).map(item => item.name)
  const sourceOption = dataOptions.find(option => option.value === source)
  const fields = failure?.fieldErrors ?? {}

  function clearField(key: string) {
    setFailure(previous => previous?.conflict ? previous : previous && { ...previous, error: undefined, fieldErrors: { ...previous.fieldErrors, [key]: '' } })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (saving || failure?.conflict) return
    const fieldErrors: Record<string, string> = {}
    if (!sourceOption) fieldErrors['business.dataSource'] = '请选择数据来源'
    if (!name.trim()) fieldErrors['business.name'] = '请输入业务名称'
    else if (otherNames.some(other => other.toLowerCase() === name.trim().toLowerCase())) fieldErrors['business.name'] = '业务名称已存在'
    if (Object.keys(fieldErrors).length) { setFailure({ ...failure, fieldErrors }); return }

    setSaving(true)
    setFailure(undefined)
    const result = await onSave({ id: business.id, name: name.trim(), dataSource: sourceOption!, position: business.position })
    if (result.configuration) onCancel()
    else {
      setFailure(result)
      setSaving(false)
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !saving) onCancel() }}>
    <DialogContent
      className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto sm:max-w-[420px]"
      showCloseButton={!saving}
      onEscapeKeyDown={event => { if (saving) event.preventDefault() }}
      onInteractOutside={event => { if (saving) event.preventDefault() }}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <DialogHeader className="pr-6">
        <DialogTitle>编辑业务</DialogTitle>
        <DialogDescription>修改业务名称或对应的数据来源，位置设置可在列表中重新录制。</DialogDescription>
      </DialogHeader>
      {failure?.error && <Alert variant="destructive"><AlertDescription>{failure.error}
        {failure.conflict && <Button variant="outline" size="sm" onClick={async () => { if (await refresh()) setFailure(undefined) }}>刷新配置</Button>}
      </AlertDescription></Alert>}
      <form onSubmit={submit} className="space-y-6" noValidate>
        <FieldGroup className="gap-5">
          <Field data-invalid={!!fields['business.dataSource']}>
            <FieldLabel htmlFor="business-data-source">数据来源（必填）</FieldLabel>
            <FieldContent>
              <Select required value={source} onValueChange={value => { setSource(value); clearField('business.dataSource') }}>
                <SelectTrigger id="business-data-source" className="w-full" aria-invalid={!!fields['business.dataSource']} aria-describedby={fields['business.dataSource'] ? 'business-source-error' : undefined}>
                  <SelectValue placeholder="请选择需要填报的数据" />
                </SelectTrigger>
                <SelectContent position="popper">
                  {business.dataSource && !dataOptions.some(option => option.value === business.dataSource?.value) && (
                    <SelectItem disabled value={business.dataSource.value}>{business.dataSource.label}（不可用）</SelectItem>
                  )}
                  {dataOptions.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                  {dataOptions.length === 0 && <p role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">暂无可填报数据</p>}
                </SelectContent>
              </Select>
              <FieldError id="business-source-error">{fields['business.dataSource']}</FieldError>
            </FieldContent>
          </Field>
          <Field data-invalid={!!fields['business.name']}>
            <FieldLabel htmlFor="business-name">业务名称</FieldLabel>
            <Input
              id="business-name"
              value={name}
              aria-invalid={!!fields['business.name']}
              aria-describedby={fields['business.name'] ? 'business-name-error' : undefined}
              onChange={event => { setName(event.target.value); clearField('business.name') }}
            />
            <FieldError id="business-name-error">{fields['business.name']}</FieldError>
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>取消</Button>
          <Button type="submit" disabled={saving || !sourceOption || !!failure?.conflict}>{saving ? '保存中…' : '保存'}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
