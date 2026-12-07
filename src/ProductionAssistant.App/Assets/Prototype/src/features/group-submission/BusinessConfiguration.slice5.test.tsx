import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BusinessConfiguration } from './BusinessConfiguration'
import { SubmissionSettings } from './SubmissionSettings'
import { createIdentityFixture, createPositionTestAdapter } from './submission-settings.mock'
import { configurationFixture } from './submission-configuration.test-fixture'
import type {
  BusinessDataOption,
  BusinessListItem,
  ConfigurationChange,
  SubmissionCatalogTable,
  SubmissionConfiguration,
  SubmissionPositionAdapter,
} from './business-configuration.types'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../bridge/index', () => ({ invoke }))

const dynamicOptions: BusinessDataOption[] = [
  {
    value: 'tblMat/fldPlate',
    label: '原材料入库记录 · 板材',
    sourceId: 'tblMat',
    fieldId: 'fldPlate',
    connectionId: 'teable-default',
    providerType: 'teable',
    namespaceId: 'bseProd',
    namespaceName: '生产管理',
    tableName: '原材料入库记录',
    fieldName: '板材',
    dateFieldId: 'fldDate',
    dateFieldName: '日期',
    fieldType: 'number',
    aggregation: 'SUM',
  },
  {
    value: 'tblMat/fldSection',
    label: '原材料入库记录 · 型材',
    sourceId: 'tblMat',
    fieldId: 'fldSection',
    connectionId: 'teable-default',
    providerType: 'teable',
    namespaceId: 'bseProd',
    namespaceName: '生产管理',
    tableName: '原材料入库记录',
    fieldName: '型材',
    dateFieldId: 'fldDate',
    dateFieldName: '日期',
    fieldType: 'number',
    aggregation: 'SUM',
  },
  {
    value: 'tblWeld/fldWeld',
    label: '焊接产量记录 · 焊接（吨）',
    sourceId: 'tblWeld',
    fieldId: 'fldWeld',
    connectionId: 'teable-default',
    providerType: 'teable',
    namespaceId: 'bseProd',
    namespaceName: '生产管理',
    tableName: '焊接产量记录',
    fieldName: '焊接（吨）',
    dateFieldId: 'fldWeldDate',
    dateFieldName: '日期',
    fieldType: 'number',
    aggregation: 'SUM',
  },
]

const dynamicCatalogTables: SubmissionCatalogTable[] = [
  {
    tableId: 'tblMat',
    tableName: '原材料入库记录',
    namespaceId: 'bseProd',
    namespaceName: '生产管理',
    fields: [
      { fieldId: 'fldPlate', displayName: '板材', fieldType: 'number', isNumeric: true, isDate: false },
      { fieldId: 'fldSection', displayName: '型材', fieldType: 'number', isNumeric: true, isDate: false },
    ],
    dateFields: [
      { fieldId: 'fldDate', displayName: '日期', fieldType: 'date', isNumeric: false, isDate: true },
    ],
    views: [],
  },
  {
    tableId: 'tblWeld',
    tableName: '焊接产量记录',
    namespaceId: 'bseProd',
    namespaceName: '生产管理',
    fields: [
      { fieldId: 'fldWeld', displayName: '焊接（吨）', fieldType: 'number', isNumeric: true, isDate: false },
    ],
    dateFields: [
      { fieldId: 'fldWeldDate', displayName: '日期', fieldType: 'date', isNumeric: false, isDate: true },
    ],
    views: [
      { viewId: 'viwYear', displayName: '本年截止今日' },
    ],
  },
]

let container: HTMLDivElement
let root: Root
let adapter: SubmissionPositionAdapter

const dialog = () => document.querySelector<HTMLElement>('[data-slot=dialog-content]')!
const alertDialog = () => document.querySelector<HTMLElement>('[role=alertdialog]')!
const button = (text: string, parent: ParentNode = document) =>
  [...parent.querySelectorAll<HTMLButtonElement>('button')].find(el => el.textContent?.trim() === text)!
const click = async (element: HTMLElement) => act(async () => { element.focus(); element.click() })
const settle = async () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const changeInput = async (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Element.prototype.scrollIntoView = vi.fn()
  adapter = createPositionTestAdapter()
  invoke.mockReset()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  await settle()
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('supports cascading table -> field selection across multiple tables in BatchAddBusinessDialog', async () => {
  const save = vi.fn(async (change: ConfigurationChange) => ({
    configuration: {
      ...configurationFixture(),
      businesses: 'businesses' in change ? change.businesses : [],
      dataOptions: dynamicOptions,
      catalogTables: dynamicCatalogTables,
    },
  }))

  await act(async () => root.render(
    <BusinessConfiguration
      items={[]}
      dataOptions={dynamicOptions}
      catalogTables={dynamicCatalogTables}
      catalogStatus="ready"
      connectionName="Teable"
      adapter={adapter}
      connected
      canPick
      save={save}
      refresh={async () => undefined}
    />,
  ))

  await click(button('添加业务', container))
  await settle()

  // 当前表为 原材料入库记录，仅显示纯字段名（不揉进表名），且不再展示统计方式或日期列选择器
  const groupText = dialog().querySelector('[aria-label="当前表可选字段"]')?.textContent ?? ''
  expect(groupText).toContain('板材')
  expect(groupText).toContain('型材')
  expect(groupText).not.toContain('原材料入库记录 · 板材')
  expect(groupText).not.toContain('焊接（吨）')
  expect(dialog().textContent).not.toContain('统计方式')
  expect(dialog().textContent).not.toContain('日期列：')

  // 勾选 板材
  const checkboxes = [...dialog().querySelectorAll<HTMLButtonElement>('[data-slot=checkbox]')]
  await click(checkboxes[0])
  await settle()
  expect(dialog().querySelector<HTMLInputElement>('input[aria-label="板材 业务名称"]')?.value).toBe('板材')

  // 切换数据表为 焊接产量记录，并勾选 焊接（吨），已选跨表项保留
  await click(dialog().querySelector<HTMLButtonElement>('#batch-data-table')!)
  await settle()
  const weldTblOption = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(el =>
    el.textContent?.includes('焊接产量记录'),
  )!
  await click(weldTblOption)
  await settle()

  const weldGroupText = dialog().querySelector('[aria-label="当前表可选字段"]')?.textContent ?? ''
  expect(weldGroupText).toContain('焊接（吨）')
  expect(weldGroupText).not.toContain('板材')

  const weldCheckbox = dialog().querySelector<HTMLButtonElement>('[data-slot=checkbox]')!
  await click(weldCheckbox)
  await settle()

  const summaryBar = dialog().querySelector('[aria-label="已选业务汇总"]')?.textContent ?? ''
  expect(summaryBar).toContain('已选 2 项')
  expect(summaryBar).toContain('原材料入库记录 / 板材')
  expect(summaryBar).toContain('焊接产量记录 / 焊接（吨）')

  await click(button('仅添加', dialog()))
  await settle()

  expect(save).toHaveBeenCalledWith({
    businesses: [
      expect.objectContaining({
        name: '板材',
        dataSource: expect.objectContaining({ sourceId: 'tblMat', fieldId: 'fldPlate', aggregation: 'SUM' }),
      }),
      expect.objectContaining({
        name: '焊接（吨）',
        dataSource: expect.objectContaining({ sourceId: 'tblWeld', fieldId: 'fldWeld', aggregation: 'SUM' }),
      }),
    ],
  })
})

it('renders cascading table -> field selection without raw IDs and supports broken-source rebind flow', async () => {
  const openSettings = vi.fn()
  const brokenBusiness: BusinessListItem = {
    id: 'b-broken',
    name: '板材入库量',
    dataSource: {
      value: 'tblMat/fldDeleted',
      label: '原材料入库记录 · 旧板材',
      sourceId: 'tblMat',
      fieldId: 'fldDeleted',
      tableName: '原材料入库记录',
      fieldName: '旧板材',
      aggregation: 'SUM',
    },
    dataSourceStatus: 'needs_rebind',
    dataSourceMessage: '表「原材料入库记录」的原字段「旧板材」已删除，请重新选择数据来源。',
    position: createIdentityFixture('板材入库量', 'F9'),
  }

  function Harness() {
    const [items, setItems] = useState<BusinessListItem[]>([brokenBusiness])
    async function save(change: ConfigurationChange) {
      if ('business' in change) {
        const updated: BusinessListItem = {
          ...change.business,
          dataSourceStatus: 'valid',
          dataSourceMessage: null,
        }
        const next = items.map(i => (i.id === updated.id ? updated : i))
        setItems(next)
        return { configuration: { ...configurationFixture(), businesses: next, dataOptions: dynamicOptions, catalogTables: dynamicCatalogTables } }
      }
      return { configuration: { ...configurationFixture(), businesses: items, dataOptions: dynamicOptions, catalogTables: dynamicCatalogTables } }
    }
    return <BusinessConfiguration
      items={items}
      dataOptions={dynamicOptions}
      catalogTables={dynamicCatalogTables}
      catalogStatus="ready"
      connectionName="Teable"
      openSettings={openSettings}
      adapter={adapter}
      connected
      canPick
      save={save}
      refresh={async () => undefined}
    />
  }

  await act(async () => root.render(<Harness />))
  expect(container.textContent).toContain('待重绑')
  expect(container.textContent).not.toMatch(/tblMat|fldDeleted|fldPlate/)

  await click(button('重绑来源', container))
  await settle()

  expect(dialog().textContent).toContain('表「原材料入库记录」的原字段「旧板材」已删除，请重新选择数据来源。')

  // 打开数据表下拉：只显示纯表名，不显示原始 ID
  const tableTrigger = dialog().querySelector<HTMLButtonElement>('#business-data-table')!
  await click(tableTrigger)
  await settle()
  const tableListboxText = document.querySelector('[role=listbox]')?.textContent ?? ''
  expect(tableListboxText).toContain('原材料入库记录')
  expect(tableListboxText).toContain('焊接产量记录')
  expect(tableListboxText).not.toMatch(/tblMat|tblWeld|fldPlate|fldWeld/)
  const matOption = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(el =>
    el.textContent?.includes('原材料入库记录'),
  )!
  await click(matOption)
  await settle()

  // 打开数据字段下拉：只显示当前表字段（纯字段名）
  const fieldTrigger = dialog().querySelector<HTMLButtonElement>('#business-data-field')!
  await click(fieldTrigger)
  await settle()
  const fieldListboxText = document.querySelector('[role=listbox]')?.textContent ?? ''
  expect(fieldListboxText).toContain('板材')
  expect(fieldListboxText).toContain('型材')
  expect(fieldListboxText).not.toContain('焊接（吨）')
  expect(fieldListboxText).not.toMatch(/tblMat|fldPlate|fldSection/)

  const plateOption = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(el =>
    !el.hasAttribute('data-disabled') && el.textContent?.includes('板材'),
  )!
  await click(plateOption)
  await settle()

  expect(dialog().querySelector('#business-aggregation')).toBeNull()
  expect(dialog().querySelector('#business-date-field')).toBeNull()
  expect(dialog().querySelector('#business-view')).toBeNull()
  expect(dialog().textContent).not.toContain('统计方式')
  expect(dialog().textContent).not.toContain('限定视图')
  expect(dialog().textContent).not.toContain('日期列 · SUM')

  const summaryEl = dialog().querySelector('[aria-label="数据来源摘要"]')!
  expect(summaryEl.textContent).toContain('原材料入库记录')
  expect(summaryEl.textContent).toContain('板材')
  expect(summaryEl.textContent).toContain('今天')
  expect(summaryEl.textContent).toContain('昨天')

  await click(button('保存', dialog()))
  await settle()

  expect(dialog()).toBeNull()
  expect(container.textContent).not.toContain('待重绑')
  expect(button('重绑来源', container)).toBeUndefined()
})

it('supports in-dialog test-fetch with table/field/view/aggregation for ok, empty, needs_rebind, and error states', async () => {
  const healthy: BusinessListItem = {
    id: 'b-weld',
    name: '焊接量',
    dataSource: {
      ...dynamicOptions[2],
      viewId: 'viwYear',
      viewName: '本年截止今日',
    },
    dataSourceStatus: 'valid',
    position: createIdentityFixture('焊接量', 'F9'),
  }

  await act(async () => root.render(
    <BusinessConfiguration
      items={[healthy]}
      dataOptions={dynamicOptions}
      catalogTables={dynamicCatalogTables}
      catalogStatus="ready"
      connectionName="Teable"
      adapter={adapter}
      connected
      canPick
      save={async () => ({ configuration: configurationFixture() })}
      refresh={async () => undefined}
    />,
  ))

  const trigger = container.querySelector<HTMLButtonElement>('[data-slot=dropdown-menu-trigger]')!
  await act(async () => {
    trigger.focus()
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })
  await settle()
  await click([...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(el => el.textContent === '编辑')!)
  await settle()

  // 1. 正常命中 + 今天预设一键查询 + 折叠样本明细（自动带上主日期列与默认 SUM，不再传 viewId）
  invoke.mockResolvedValueOnce({
    succeeded: true,
    status: 'ok',
    message: '查询成功。',
    value: 99,
    rowCount: 1,
    sampleRecords: [
      { recordId: 'r1', dateText: '2026-12-04', numericValue: 99, fields: {} },
    ],
    metadata: { executionPath: 'server_aggregation', businessDate: '2026-12-04', timeZone: 'Asia/Shanghai', elapsedMilliseconds: 50, requestCount: 3 },
  })
  await click(button('今天', dialog()))
  await settle()

  expect(invoke).toHaveBeenCalledWith('data.queryTable', expect.objectContaining({
    connectionId: 'teable-default',
    tableId: 'tblWeld',
    valueFieldId: 'fldWeld',
    dateFieldId: 'fldWeldDate',
    aggregation: 'SUM',
    includeSampleRecords: true,
    sampleLimit: 20,
  }), 60000)
  expect(invoke.mock.calls[0]?.[1]).not.toHaveProperty('viewId')
  expect(dialog().textContent).toContain('99')
  expect(dialog().textContent).toContain('命中 1 条')
  await click(button('查看命中记录（前 1 条）', dialog()))
  await settle()
  expect(dialog().querySelector('[aria-label="命中记录明细"]')?.textContent).toContain('2026-12-04')

  // 2. 空记录态：不显示假 0
  invoke.mockResolvedValueOnce({
    succeeded: true,
    status: 'empty',
    message: '当日无匹配记录。',
    value: null,
    rowCount: 0,
    sampleRecords: [],
    metadata: { executionPath: 'server_aggregation', businessDate: '2099-01-01', timeZone: 'Asia/Shanghai', elapsedMilliseconds: 20, requestCount: 1 },
  })
  await click(button('测试取数', dialog()))
  await settle()
  expect(dialog().textContent).toContain('当日无匹配记录')
  expect(dialog().textContent).not.toContain('汇总结果：0')

  // 3. L3 needs_rebind 态
  invoke.mockResolvedValueOnce({
    succeeded: false,
    status: 'needs_rebind',
    message: '表「焊接产量记录」的绑定字段已删除，请重新选择数据来源。',
    value: null,
    rowCount: 0,
    metadata: { executionPath: 'server_aggregation', businessDate: '2026-12-04', timeZone: 'Asia/Shanghai', elapsedMilliseconds: 25, requestCount: 2 },
  })
  await click(button('测试取数', dialog()))
  await settle()
  expect(dialog().textContent).toContain('绑定字段已删除')

  // 4. 异常脱敏错误态
  invoke.mockRejectedValueOnce(new Error('Teable 请求超时，请稍后重试。'))
  await click(button('测试取数', dialog()))
  await settle()
  expect(dialog().textContent).toContain('Teable 请求超时')
})

it('protects unsaved edits before jumping to global connection settings', async () => {
  const openSettings = vi.fn()
  const save = vi.fn(async (change: ConfigurationChange) => ({
    configuration: {
      ...configurationFixture(),
      businesses: 'business' in change ? [change.business] : [],
      dataOptions: dynamicOptions,
      catalogTables: dynamicCatalogTables,
    },
  }))
  const item: BusinessListItem = {
    id: 'b-1',
    name: '板材入库量',
    dataSource: dynamicOptions[0],
    dataSourceStatus: 'valid',
    position: createIdentityFixture('板材入库量', 'F9'),
  }

  await act(async () => root.render(
    <BusinessConfiguration
      items={[item]}
      dataOptions={dynamicOptions}
      catalogTables={dynamicCatalogTables}
      catalogStatus="ready"
      openSettings={openSettings}
      adapter={adapter}
      connected
      canPick
      save={save}
      refresh={async () => undefined}
    />,
  ))

  const openEdit = async () => {
    const trigger = container.querySelector<HTMLButtonElement>('[data-slot=dropdown-menu-trigger]')!
    await act(async () => {
      trigger.focus()
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    await settle()
    await click([...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(el => el.textContent === '编辑')!)
    await settle()
  }

  // 未修改时直接跳转
  await openEdit()
  await click(button('前往连接设置', dialog()))
  await settle()
  expect(openSettings).toHaveBeenCalledTimes(1)
  expect(dialog()).toBeNull()

  // 有未保存修改时弹窗确认（并支持先保存再跳转）
  await openEdit()
  await changeInput(dialog().querySelector<HTMLInputElement>('#business-name')!, '修改后名称')
  await click(button('前往连接设置', dialog()))
  await settle()

  expect(openSettings).toHaveBeenCalledTimes(1)
  expect(alertDialog().textContent).toContain('有未保存的修改')
  await click(button('保存并前往设置', alertDialog()))
  await settle()

  expect(save).toHaveBeenCalledWith({
    business: expect.objectContaining({ id: 'b-1', name: '修改后名称' }),
  })
  expect(openSettings).toHaveBeenCalledTimes(2)
})

it('shows catalog error alert and auto-refreshes when global settings close', async () => {
  let currentConfig: SubmissionConfiguration = {
    ...configurationFixture(),
    catalogStatus: 'error',
    catalogError: 'Teable 连接超时，请检查实例地址或网络。',
  }

  invoke.mockImplementation(async (operation: string) => {
    if (operation === 'groupSubmission.getConfiguration') return structuredClone(currentConfig)
    if (operation === 'tencentSheet.getConnectionSummary') return { state: 'NotConnected', configRevision: 0 }
    if (operation === 'groupSubmission.getRuns') return { runs: [] }
    if (operation === 'tencentSheet.runs') return { runs: [] }
    return { state: 'closed', browserOpen: false, authentication: 'unknown', documentAccess: 'unknown' }
  })

  const openSettings = vi.fn()
  const job = { id: 'one', configRevision: 0, name: '文档', config: { documentUrl: 'https://docs.qq.com/sheet/one' } }
  await act(async () => root.render(<SubmissionSettings job={job} onSaved={vi.fn()} onCreated={vi.fn()} openSettings={openSettings} />))
  await settle()

  expect(container.textContent).toContain('Teable 连接超时，请检查实例地址或网络。')
  expect(button('前往连接设置', container)).not.toBeUndefined()

  currentConfig = {
    ...configurationFixture(),
    catalogStatus: 'ready',
    catalogError: null,
    dataOptions: dynamicOptions,
    catalogTables: dynamicCatalogTables,
  }
  await act(async () => {
    window.dispatchEvent(new Event('production-settings-updated'))
  })
  await settle()

  expect(container.textContent).not.toContain('Teable 连接超时')
})
