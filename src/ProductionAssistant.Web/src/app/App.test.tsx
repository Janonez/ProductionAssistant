import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearDailyFieldCache } from '../features/daily-report/dailyFieldCache'
import { App as StaticApp } from './App'
import type { Draft } from '../lib/types'
import * as operationAvailability from './operationAvailability'

const { invoke, notifyReady } = vi.hoisted(() => ({ invoke: vi.fn(), notifyReady: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), restartApplication: vi.fn() }))
vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: unknown }) => children,
  motion: {
    div: ({ children, initial: _initial, animate: _animate, exit: _exit, transition: _transition, ...props }: React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>) => <div {...props}>{children}</div>,
    section: ({ children, initial: _initial, animate: _animate, ...props }: React.HTMLAttributes<HTMLElement> & Record<string, unknown>) => <section {...props}>{children}</section>,
    button: 'button'
  },
  useReducedMotion: () => false
}))

const draft: Draft = {
  index: 1, originalText: '8.13下料2吨', parserVersion: 'test', kind: 'MaterialCutting',
  businessDate: '2026-08-13', typeDisplay: '下料日报数据库', fields: { weight: '2吨' },
  previewFields: [
    { key: 'weight', label: '重量', value: '2' },
    { key: 'raw_message', label: '原始消息', value: '8.13下料2吨' },
    { key: 'unit', label: '单位', value: '' },
  ], statusText: '待检查', warningText: '', canWrite: true
}
const readyFields = [{ key: 'weight', name: '重量', propertyType: 'number', parsedValue: '2吨', databaseValue: '', status: 'new', message: '' }]
const settingsState = {
  notion: { configured: true, rootPageId: 'root', dataSourceCount: 2, lastSyncedAt: '2026-08-28 14:10', sources: [] },
  notification: { enabled: true, channelName: '生产管理群', webhookConfigured: true, secretConfigured: true, connected: true, status: '连接正常', checkedAt: '2026-08-28 14:00', rules: [] },
  version: '1.5.3',
}

describe('connected production message workflow', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot> | undefined
  beforeEach(async () => {
    clearDailyFieldCache();
    localStorage.clear();
    history.replaceState({}, '', '?route=production-message')
    container = document.createElement('div')
    document.body.append(container)
    invoke.mockReset().mockImplementation((operation: string) => {
      if (operation === 'app.getOverview') return Promise.resolve({})
      if (operation === 'production.getBindings') return Promise.resolve({ configured: true, cutting: { bound: false, name: '', path: '' }, towerDaily: { bound: false, name: '', path: '' }, towerMonthly: { bound: false, name: '', path: '' }, towerYearly: { bound: false, name: '', path: '' }, sources: [], selected: { towerDaily: 'daily', towerMonthly: 'monthly', towerYearly: 'yearly' } })
      if (operation === 'production.parse') return Promise.resolve([draft])
      if (operation === 'production.check') return Promise.resolve({ succeeded: true, message: '可以写入', items: [{ index: 1, businessDate: '2026-08-13', status: 'ready', message: '', fields: readyFields }], requiredMonths: [] })
      return Promise.resolve({})
    })
    root = createRoot(container)
    await act(async () => { root!.render(<StaticApp />) })
  })
  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount())
      root = undefined
    }
    vi.useRealTimers()
    container.remove()
  })

  it('keeps field edits local and only rechecks after the target date changes', async () => {
    expect(container.querySelector('[data-sidebar="content"] button[aria-current="page"]')?.textContent).toBe('生产消息')
    expect(container.querySelectorAll('.desktop-shell > .desktop-shell-navigation .sidebar')).toHaveLength(1)
    expect(container.querySelector('[aria-current="page"]')?.textContent).toContain('生产消息')
    expect(container.querySelector('[data-slot=card]')).toBeTruthy()
    const textarea = container.querySelector('textarea')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '8.13下料2吨'); textarea.dispatchEvent(new Event('input', { bubbles: true })) })
    const button = (label: string) => [...container.querySelectorAll('button')].find(item => item.textContent?.includes(label)) as HTMLButtonElement
    await act(async () => { button('解析消息').click(); await Promise.resolve() })
    expect(invoke.mock.calls.filter(([operation]) => operation === 'production.parse')).toHaveLength(1)
    expect(invoke.mock.calls.filter(([operation]) => operation === 'production.check')).toHaveLength(1)
    expect(container.querySelector('.field-table')?.textContent).toContain('重量')
    expect(container.querySelector('.field-table')?.textContent).not.toContain('原始消息')
    expect(container.querySelector('.field-table')?.textContent).not.toContain('单位')
    expect((container.querySelector('.identity-section .field-input') as HTMLInputElement).value).toBe('下料日报数据库')
    expect((button('确认入库') as HTMLButtonElement).disabled).toBe(false)
    expect(button('检查已有数据')).toBeUndefined()
    const fieldInput = container.querySelector('.field-editor input') as HTMLInputElement
    await act(async () => { fieldInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); fieldInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); await Promise.resolve() })
    expect(invoke.mock.calls.filter(([operation]) => operation === 'production.check')).toHaveLength(1)
    await act(async () => {
      fieldInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(fieldInput, '3')
      fieldInput.dispatchEvent(new Event('input', { bubbles: true }))
      fieldInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      await Promise.resolve()
    })
    expect(invoke.mock.calls.filter(([operation]) => operation === 'production.check')).toHaveLength(1)
    expect(container.querySelector('.pill-new')?.textContent).toBe('新增')
    await act(async () => { (container.querySelector('.identity-section .date-picker-trigger') as HTMLButtonElement).click() })
    const nextDate = [...document.querySelectorAll('[data-slot="calendar"] button[data-day]')].find(item => item.textContent === '14') as HTMLButtonElement
    await act(async () => { nextDate.click() })
    await act(async () => { await Promise.resolve() })
    expect(invoke.mock.calls.filter(([operation]) => operation === 'production.check')).toHaveLength(2)
    expect((button('确认入库') as HTMLButtonElement).disabled).toBe(false)
  })

  it('groups a batch by each draft date and edits only the selected date', async () => {
    const secondDraft: Draft = {
      ...draft,
      index: 2,
      originalText: '8.14下料3吨',
      businessDate: '2026-08-14',
      fields: { weight: '3吨' },
      previewFields: [{ key: 'weight', label: '重量', value: '3吨' }],
    }
    invoke.mockImplementation((operation: string) => {
      if (operation === 'production.getBindings') return Promise.resolve({ configured: true, sources: [], selected: {} })
      if (operation === 'production.parse') return Promise.resolve([draft, secondDraft])
      if (operation === 'production.check') return Promise.resolve({
        succeeded: true,
        message: '可以写入',
        requiredMonths: [],
        items: [
          { index: 1, businessDate: '2026-08-13', status: 'ready', message: '', fields: readyFields },
          { index: 2, businessDate: '2026-08-14', status: 'ready', message: '', fields: [{ ...readyFields[0], parsedValue: '3吨' }] },
        ],
      })
      return Promise.resolve({})
    })
    const textarea = container.querySelector('textarea')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '两天消息'); textarea.dispatchEvent(new Event('input', { bubbles: true })) })
    const parse = [...container.querySelectorAll('button')].find(item => item.textContent?.includes('解析消息')) as HTMLButtonElement
    await act(async () => { parse.click(); await Promise.resolve() })

    const groups = [...container.querySelectorAll<HTMLElement>('.date-group')]
    expect(groups).toHaveLength(2)
    expect(groups.map(group => group.dataset.businessDate)).toEqual(['2026-08-13', '2026-08-14'])
    expect(groups.map(group => group.querySelector('.date-picker-trigger')?.textContent)).toEqual(['2026/08/13', '2026/08/14'])
    expect(groups.map(group => group.querySelector('.field-editor input')?.getAttribute('value'))).toEqual(['2', '3'])
    expect(groups.every(group => group.querySelector('.field-name')?.textContent === '重量')).toBe(true)

    await act(async () => { (groups[1].querySelector('.date-picker-trigger') as HTMLButtonElement).click() })
    const nextDate = [...document.querySelectorAll('[data-slot="calendar"] button[data-day]')].find(item => item.textContent === '15') as HTMLButtonElement
    await act(async () => { nextDate.click(); await Promise.resolve() })
    const checkCalls = invoke.mock.calls.filter(([operation]) => operation === 'production.check')
    expect(checkCalls.at(-1)?.[1].drafts.map((item: Draft) => item.businessDate)).toEqual(['2026-08-13', '2026-08-15'])
  })

  it('keeps Notion field rows stable and resolves an edited missing field locally', async () => {
    const towerDraft: Draft = {
      ...draft,
      kind: 'TowerLineDaily',
      typeDisplay: '塔筒产线日报库',
      fields: { sheet_in_stock: '0吨', profile_in_stock: '0吨', cutting: '0吨', welding: '36.4吨', daily_output: '1套' },
      previewFields: [
        { key: 'sheet_in_stock', label: '板材（吨）', value: '0吨' },
        { key: 'profile_in_stock', label: '型材（吨）', value: '0吨' },
        { key: 'cutting', label: '下料（吨）', value: '0吨' },
        { key: 'welding', label: '焊接（吨）', value: '36.4吨' },
        { key: 'daily_output', label: '产出（套）', value: '1套' },
        { key: 'output_sections', label: '产出（节）', value: '' },
      ],
    }
    const initialFields = [
      { key: 'sheet_in_stock', name: '板材（吨）', propertyType: 'number', parsedValue: '0吨', databaseValue: '', status: 'new', message: '' },
      { key: 'profile_in_stock', name: '型材（吨）', propertyType: 'number', parsedValue: '0吨', databaseValue: '', status: 'new', message: '' },
      { key: 'cutting', name: '下料（吨）', propertyType: 'number', parsedValue: '0吨', databaseValue: '', status: 'new', message: '' },
      { key: 'welding', name: '焊接（吨）', propertyType: 'number', parsedValue: '36.4吨', databaseValue: '', status: 'new', message: '' },
      { key: 'daily_output', name: '产出（套）', propertyType: 'number', parsedValue: '1套', databaseValue: '', status: 'new', message: '' },
      { key: 'output_sections', name: '产出（节）', propertyType: 'number', parsedValue: '', databaseValue: '8', status: 'exception', message: '消息中未解析到产出（节）的值' },
    ]
    let finishCheck!: (value: unknown) => void
    invoke.mockImplementation((operation: string) => {
      if (operation === 'production.getBindings') return Promise.resolve({ configured: true, sources: [], selected: {} })
      if (operation === 'production.parse') return Promise.resolve([towerDraft])
      if (operation === 'production.check') return new Promise(resolve => { finishCheck = resolve })
      return Promise.resolve({})
    })
    const textarea = container.querySelector('textarea')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '塔筒日报缺少节数'); textarea.dispatchEvent(new Event('input', { bubbles: true })) })
    const parse = [...container.querySelectorAll('button')].find(item => item.textContent?.includes('解析消息')) as HTMLButtonElement
    await act(async () => { parse.click(); await Promise.resolve() })
    const sectionRow = [...container.querySelectorAll('.field-row')].find(row => row.querySelector('.field-name')?.textContent === '产出（节）') as HTMLDivElement
    const sectionInput = sectionRow.querySelector('input') as HTMLInputElement
    expect(container.querySelectorAll('.field-row')).toHaveLength(6)
    expect(sectionRow.querySelector('.input-unit-wrap span')?.textContent).toBe('节')
    expect(sectionRow.querySelector('.database-value')?.textContent).toBe('—')
    await act(async () => { finishCheck({ succeeded: false, message: '存在异常', items: [{ index: 1, businessDate: '2026-08-13', status: 'error', message: '', fields: initialFields }], requiredMonths: [] }) })
    expect(sectionRow.querySelector('.database-value')?.textContent).toBe('8')
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(sectionInput, '12'); sectionInput.dispatchEvent(new Event('input', { bubbles: true })) })
    await act(async () => { sectionInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await Promise.resolve() })
    expect(container.querySelectorAll('.field-row')).toHaveLength(6)
    expect(container.textContent).not.toContain('待检查')
    expect(invoke.mock.calls.filter(([operation]) => operation === 'production.check')).toHaveLength(1)
    expect(container.querySelectorAll('.field-row')).toHaveLength(6)
    expect(sectionRow.querySelector('.pill-confirm')?.textContent).toBe('待确认')
    expect(container.querySelector('.conflict-panel')?.textContent).toContain('原值8')
    expect(container.querySelector('.conflict-panel')?.textContent).toContain('新值12节')
  })

  it('renders live Notion field names, editable values, units, and four field states', async () => {
    invoke.mockImplementation((operation: string) => {
      if (operation === 'production.getBindings') return Promise.resolve({ configured: true, sources: [], selected: {} })
      if (operation === 'production.parse') return Promise.resolve([draft])
      if (operation === 'production.check') return Promise.resolve({
        succeeded: false,
        message: '存在待确认或异常字段',
        requiredMonths: [],
        items: [{ index: 1, businessDate: '2026-08-13', status: 'existing', message: '', fields: [
          { key: 'weight', name: '日模拟产量/吨', propertyType: 'number', parsedValue: '2吨', databaseValue: '', status: 'new', message: '' },
          { key: 'same', name: '班次', propertyType: 'select', parsedValue: '白班', databaseValue: '白班', status: 'same', message: '' },
          { key: 'confirm', name: '项目', propertyType: 'rich_text', parsedValue: 'A', databaseValue: 'B', status: 'confirm', message: '与数据库现值不同' },
          { key: 'bad', name: '异常字段', propertyType: 'number', parsedValue: 'abc', databaseValue: '', status: 'exception', message: '数值格式无效' },
        ] }],
      })
      return Promise.resolve({})
    })
    const textarea = container.querySelector('textarea')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '8.13下料2吨'); textarea.dispatchEvent(new Event('input', { bubbles: true })) })
    const parse = [...container.querySelectorAll('button')].find(item => item.textContent?.includes('解析消息')) as HTMLButtonElement
    await act(async () => { parse.click(); await Promise.resolve() })
    expect(container.querySelectorAll('.match-status')).toHaveLength(1)
    expect(container.querySelector('.review-pane > .pm-notice')).toBeNull()
    expect(container.querySelector('.field-name')?.textContent).toBe('日模拟产量/吨')
    const value = container.querySelector('.field-editor input') as HTMLInputElement
    expect(value.value).toBe('2')
    expect(container.querySelector('.input-unit-wrap span')?.textContent).toBe('吨')
    expect(container.querySelector('.pill-new')?.textContent).toBe('新增')
    expect(container.querySelector('.pill-same')?.textContent).toBe('一致')
    expect(container.querySelector('.pill-confirm')?.textContent).toBe('待确认')
    expect(container.querySelector('.pill-exception')?.textContent).toBe('异常')
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(value, '3'); value.dispatchEvent(new Event('input', { bubbles: true })) })
    expect(value.value).toBe('3')
  })

  it('derives the top status from the field pills instead of a conflicting record status', async () => {
    invoke.mockImplementation((operation: string) => {
      if (operation === 'production.getBindings') return Promise.resolve({ configured: true, sources: [], selected: {} })
      if (operation === 'production.parse') return Promise.resolve([draft])
      if (operation === 'production.check') return Promise.resolve({
        succeeded: true,
        message: '可以写入',
        requiredMonths: [],
        items: [{ index: 1, businessDate: '2026-08-13', status: 'ready', message: '', fields: [
          { key: 'piece_count', name: '张数', propertyType: 'number', parsedValue: '2张', databaseValue: '2', status: 'same', message: '' },
          { key: 'weight', name: '日模拟产量/吨', propertyType: 'number', parsedValue: '18吨', databaseValue: '18', status: 'same', message: '' },
        ] }],
      })
      return Promise.resolve({})
    })
    const textarea = container.querySelector('textarea')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '8.13下料2张18吨'); textarea.dispatchEvent(new Event('input', { bubbles: true })) })
    const parse = [...container.querySelectorAll('button')].find(item => item.textContent?.includes('解析消息')) as HTMLButtonElement
    await act(async () => { parse.click(); await Promise.resolve() })
    const matchStatus = container.querySelector('.match-status')
    expect(matchStatus?.textContent).toContain('已找到对应记录，数据一致')
    expect(matchStatus?.textContent).not.toContain('将新建')
    expect(matchStatus?.classList.contains('match-status-neutral')).toBe(true)
    expect(matchStatus?.classList.contains('match-status-error')).toBe(false)
    expect(matchStatus?.querySelector('.match-check')).toBeTruthy()
    expect(container.querySelector('.review-summary')?.textContent).toContain('新增0')
    expect(container.querySelector('.review-summary')?.textContent).toContain('一致2')
  })

  it('keeps parse and check feedback inside their workflow steps', async () => {
    let finishCheck!: (value: unknown) => void
    invoke.mockImplementation((operation: string) => {
      if (operation === 'app.getOverview') return Promise.resolve({})
      if (operation === 'production.getBindings') return Promise.resolve({ configured: true, cutting: { bound: false, name: '', path: '' }, towerDaily: { bound: false, name: '', path: '' }, towerMonthly: { bound: false, name: '', path: '' }, towerYearly: { bound: false, name: '', path: '' }, sources: [], selected: {} })
      if (operation === 'production.parse') return Promise.resolve([draft])
      if (operation === 'production.check') return new Promise(resolve => { finishCheck = resolve })
      return Promise.resolve({})
    })
    const textarea = container.querySelector('textarea')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '8.13下料2吨'); textarea.dispatchEvent(new Event('input', { bubbles: true })) })
    const button = (label: string) => [...container.querySelectorAll('button')].find(item => item.textContent?.includes(label)) as HTMLButtonElement
    await act(async () => { button('解析消息').click(); await Promise.resolve() })
    expect(container.textContent).toContain('解析结果')
    expect(container.querySelector('.match-status')?.textContent).toContain('正在检查已有数据')
    const progress = container.querySelector('[data-slot="badge"][role="status"][aria-label="生产消息入库进度"]')
    expect(progress?.textContent).toBe('第 2 步 · 解析确认')
    expect(button('重新解析').disabled).toBe(true)
    expect((container.querySelector('.message-textarea') as HTMLTextAreaElement).disabled).toBe(true)
    expect((container.querySelector('.identity-section .date-picker-trigger') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { finishCheck({ succeeded: true, message: '可以正常写入', items: [{ index: 1, businessDate: '2026-08-13', status: 'ready', message: '可以正常写入', fields: readyFields }], requiredMonths: [] }) })
    expect(container.querySelector('.review-pane .pm-notice')).toBeNull()
    expect(container.querySelector('.match-status')?.textContent).toContain('未找到对应记录，将新建')
    expect(container.querySelector('.match-status')?.classList.contains('match-status-neutral')).toBe(false)
    expect(container.querySelector('.match-status .match-check')).toBeTruthy()
  })

  it('requires an explicit overwrite choice before writing an existing record', async () => {
    invoke.mockImplementation((operation: string) => {
      if (operation === 'app.getOverview') return Promise.resolve({})
      if (operation === 'production.getBindings') return Promise.resolve({ configured: true, cutting: { bound: false, name: '', path: '' }, towerDaily: { bound: false, name: '', path: '' }, towerMonthly: { bound: false, name: '', path: '' }, towerYearly: { bound: false, name: '', path: '' }, sources: [], selected: {} })
      if (operation === 'production.parse') return Promise.resolve([draft])
      if (operation === 'production.check') return Promise.resolve({ succeeded: true, message: '已找到已有记录', items: [{ index: 1, businessDate: '2026-08-13', status: 'existing', message: '已有记录', fields: [{ key: 'weight', name: '重量', propertyType: 'number', parsedValue: '2吨', databaseValue: '1', status: 'confirm', message: '与数据库现值不同' }] }], requiredMonths: [] })
      if (operation === 'production.write') return Promise.resolve({ succeeded: true, message: '写入完成', items: [{ index: 1, businessDate: '2026-08-13', status: 'updated', message: '已更新' }], requiredMonths: [] })
      return Promise.resolve({})
    })
    const textarea = container.querySelector('textarea')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '8.13下料2吨'); textarea.dispatchEvent(new Event('input', { bubbles: true })) })
    const button = (label: string) => [...container.querySelectorAll('button')].find(item => item.textContent?.includes(label)) as HTMLButtonElement
    await act(async () => { button('解析消息').click(); await Promise.resolve() })
    expect(button('确认入库').disabled).toBe(true)
    expect(container.querySelector('.conflict-panel')?.textContent).toContain('原值1')
    expect(container.querySelector('.conflict-panel')?.textContent).toContain('新值2吨')
    expect(container.querySelector('.field-table .conflict-panel')).toBeNull()
    expect(container.querySelector('.conflict-section .conflict-panel')).toBeTruthy()
    const overwrite = [...container.querySelectorAll<HTMLButtonElement>('.conflict-options [role="radio"]')][1]
    await act(async () => { overwrite.click() })
    expect(button('确认入库').disabled).toBe(false)
    await act(async () => { button('确认入库').click(); await Promise.resolve() })
    expect(invoke).toHaveBeenCalledWith('production.write', expect.objectContaining({ overwriteExisting: false, fieldChoices: { '1:weight': 'use' } }), 120000)
    expect(container.textContent).toContain('入库完成')
    const progress = container.querySelector('[data-slot="badge"][role="status"][aria-label="生产消息入库进度"]')
    expect(progress?.textContent).toBe('第 3 步 · 完成')
    const binding = button('数据库绑定')
    expect(binding.disabled).toBe(false)
    await act(async () => { binding.click() })
    expect(document.querySelector('[role="dialog"][aria-labelledby="binding-title"]')).toBeTruthy()
    expect(container.querySelector('.complete-icon svg')).toBeTruthy()
  })

  it('allows a server check to validate a draft after a missing batch date is filled', async () => {
    const missingDate = { ...draft, businessDate: '', canWrite: false, statusText: '待补日期', warningText: '批量消息中的每一段都需要业务日期。' }
    invoke.mockImplementation((operation: string) => {
      if (operation === 'app.getOverview') return Promise.resolve({})
      if (operation === 'production.getBindings') return Promise.resolve({ configured: true, cutting: { bound: false, name: '', path: '' }, towerDaily: { bound: false, name: '', path: '' }, towerMonthly: { bound: false, name: '', path: '' }, towerYearly: { bound: false, name: '', path: '' }, sources: [], selected: {} })
      if (operation === 'production.parse') return Promise.resolve([missingDate])
      if (operation === 'production.check') return Promise.resolve({ succeeded: true, message: '可以写入', items: [{ index: 1, businessDate: '2026-08-14', status: 'ready', message: '', fields: readyFields }], requiredMonths: [] })
      return Promise.resolve({})
    })
    const textarea = container.querySelector('textarea')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '无日期批量消息'); textarea.dispatchEvent(new Event('input', { bubbles: true })) })
    const button = (label: string) => [...container.querySelectorAll('button')].find(item => item.textContent?.includes(label)) as HTMLButtonElement
    await act(async () => { button('解析消息').click(); await Promise.resolve() })
    await act(async () => { (container.querySelector('.identity-section .date-picker-trigger') as HTMLButtonElement).click() })
    const day = [...document.querySelectorAll('[data-slot="calendar"] button[data-day]')].find(item => item.textContent === '14') as HTMLButtonElement
    await act(async () => { day.click() })
    await act(async () => { await Promise.resolve() })
    expect(button('确认入库').disabled).toBe(false)
  })

  it('uses the local calendar day for the default date', async () => {
    const getFullYear = vi.spyOn(Date.prototype, 'getFullYear').mockReturnValue(2026)
    const getMonth = vi.spyOn(Date.prototype, 'getMonth').mockReturnValue(7)
    const getDate = vi.spyOn(Date.prototype, 'getDate').mockReturnValue(24)
    const extra = document.createElement('div')
    document.body.append(extra)
    const { default: ProductionMessagePage } = await import('../features/production-message/ProductionMessagePage')
    const root = createRoot(extra)
    await act(async () => { root.render(<ProductionMessagePage />) })
    const textarea = extra.querySelector('textarea')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '8.24下料2吨'); textarea.dispatchEvent(new Event('input', { bubbles: true })) })
    const parseButton = [...extra.querySelectorAll('button')].find(item => item.textContent?.includes('解析消息')) as HTMLButtonElement
    await act(async () => { parseButton.click(); await Promise.resolve() })
    expect(invoke).toHaveBeenCalledWith('production.parse', expect.objectContaining({ defaultDate: '2026-08-24' }))
    await act(async () => root.unmount())
    extra.remove()
    getFullYear.mockRestore()
    getMonth.mockRestore()
    getDate.mockRestore()
  })
})

describe('production message Demo UI', () => {
  beforeEach(() => { HTMLElement.prototype.scrollIntoView ??= vi.fn() })
  afterEach(() => { vi.restoreAllMocks() })

  it('reads and saves a database binding when the operation is available', async () => {
    vi.spyOn(operationAvailability, 'isOperationAvailable').mockReturnValue(true)
    history.replaceState({}, '', '?route=production-message')
    const container = document.createElement('div')
    document.body.append(container)
    invoke.mockReset().mockImplementation((operation: string) => operation === 'production.getBindings'
      ? Promise.resolve({ configured: true, cutting: { bound: false, name: '', path: '' }, towerDaily: { bound: false, name: '', path: '' }, usesBusinessSections: true, businessSections: ['下料数据库', '塔筒产线数据库'], sources: [{ id: 'cutting', name: '下料数据库', path: '数据库/下料数据库/下料数据库', businessSection: '下料数据库' }, { id: 'tower', name: '塔筒产线数据库', path: '数据库/塔筒产线数据库/塔筒产线数据库', businessSection: '塔筒产线数据库' }], selected: {} })
      : Promise.resolve({}))
    const { App } = await import('./App')
    const root = createRoot(container)

    await act(async () => { root.render(<App />) })
    await act(async () => { await vi.dynamicImportSettled() })

    expect(container.querySelectorAll('.desktop-shell > .desktop-shell-navigation .sidebar')).toHaveLength(1)
    const route = container.querySelector('[data-page-route="production-message"]')
    expect(container.querySelector('[data-sidebar="content"] button[aria-current="page"]')?.textContent).toBe('生产消息')
    expect(route?.matches('.pa-legacy-content')).toBe(false)
    expect(route?.querySelector('.pa-legacy-content')).toBeNull()
    expect(route?.querySelector('[data-slot=card] [data-slot=separator]')).toBeTruthy()
    const progress = container.querySelector('[data-slot="badge"][role="status"][aria-label="生产消息入库进度"]')
    expect(progress?.textContent).toBe('第 1 步 · 录入消息')
    const templateConfig = [...container.querySelectorAll('main button')].find(button => button.textContent === '数据库绑定') as HTMLButtonElement
    expect(templateConfig.getAttribute('aria-haspopup')).toBe('dialog')
    expect(templateConfig.disabled).toBe(false)
    expect(container.querySelector<HTMLTextAreaElement>('textarea[data-slot="textarea"][aria-label="原始消息"]')?.value).toBe('')
    expect(invoke).toHaveBeenCalledWith('production.getBindings')

    await act(async () => { templateConfig.click() })
    async function choose(label: string, value: string) {
      const trigger = document.querySelector<HTMLButtonElement>(`[role="dialog"] [role="combobox"][aria-label="${label}"]`)!
      await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
      await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent === value)!.click() })
    }
    await choose('下料业务板块', '下料数据库')
    await choose('塔筒业务板块', '塔筒产线数据库')
    await choose('下料主数据库', '下料数据库')
    await choose('塔筒产线主数据库', '塔筒产线数据库')
    const save = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === '保存绑定')!
    expect(save.disabled).toBe(false)
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('当前版本暂不支持在此保存绑定')
    await act(async () => { save.click(); await Promise.resolve() })
    expect(invoke).toHaveBeenCalledWith('production.saveBindings', { cutting: 'cutting', towerDaily: 'tower' }, 120000)

    await act(async () => { root.unmount() })
    container.remove()
  })

  it('allows choosing databases but blocks saving when the operation is unavailable', async () => {
    history.replaceState({}, '', '?route=production-message')
    const container = document.createElement('div')
    document.body.append(container)
    invoke.mockReset().mockImplementation((operation: string) => operation === 'production.getBindings'
      ? Promise.resolve({ configured: true, cutting: { bound: false, name: '', path: '' }, towerDaily: { bound: false, name: '', path: '' }, usesBusinessSections: false, businessSections: [], sources: [{ id: 'local', name: '本地生产表', path: '本地生产表', businessSection: '' }], selected: {} })
      : Promise.resolve({}))
    const { App } = await import('./App')
    const root = createRoot(container)
    await act(async () => { root.render(<App />) })
    await act(async () => { await vi.dynamicImportSettled() })
    await act(async () => { [...container.querySelectorAll<HTMLButtonElement>('main button')].find(button => button.textContent === '数据库绑定')!.click() })

    expect(document.querySelectorAll('.pm-binding-dialog [data-slot="select-trigger"]')).toHaveLength(2)
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('下料业务板块')
    const cutting = document.querySelector<HTMLButtonElement>('[role="dialog"] [aria-label="下料主数据库"]')!
    await act(async () => { cutting.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(document.body.textContent).toContain('本地生产表')
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    const tower = document.querySelector<HTMLButtonElement>('[role="dialog"] [aria-label="塔筒产线主数据库"]')!
    await act(async () => { tower.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent === '本地生产表')!.click() })
    expect(tower.textContent).toContain('本地生产表')
    const save = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === '保存绑定')!
    expect(save.disabled).toBe(true)
    const hint = document.querySelector('#binding-save-unavailable')
    expect(hint?.textContent).toBe('当前版本暂不支持在此保存绑定')
    expect(save.getAttribute('aria-describedby')).toBe(hint?.id)
    await act(async () => { save.click() })
    expect(invoke.mock.calls.some(([operation]) => operation === 'production.saveBindings')).toBe(false)

    await act(async () => root.unmount())
    container.remove()
  })
})

describe('shared operation sidebar', () => {
  afterEach(() => {
    vi.resetModules()
    vi.doMock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), restartApplication: vi.fn() }))
  })

  it('renders daily weld as a React route with the shared sidebar selected', async () => {
    const invoke = vi.fn()
    const notifyReady = vi.fn()
    vi.resetModules()
    vi.doMock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), restartApplication: vi.fn() }))

    history.replaceState({}, '', '?route=daily-weld&loadId=weld')
    const container = document.createElement('div')
    document.body.append(container)
    invoke.mockReset().mockResolvedValue({})
    notifyReady.mockReset()
    const { App } = await import('./App')
    const root = createRoot(container)

    await act(async () => { root.render(<App />) })
    await act(async () => { await vi.dynamicImportSettled() })

    const weldRoute = container.querySelector('[data-page-route="daily-weld"]')
    expect(container.querySelector('[data-sidebar="content"] button[aria-current="page"]')?.textContent).toBe('每日焊接')
    expect(weldRoute?.querySelector('h2')?.textContent).toBe('计划信息')
    expect(weldRoute?.matches('.pa-legacy-content')).toBe(false)
    expect(weldRoute?.querySelector('.production-message-demo')).toBeNull()
    expect(weldRoute?.parentElement?.classList.contains('p-0')).toBe(true)
    expect(container.querySelector('[aria-current="page"]')?.textContent).toContain('每日焊接')

    await act(async () => { root.unmount() })
    container.remove()
  })

  it('reports daily weld readiness with the host route and loadId token', async () => {
    const invoke = vi.fn()
    const notifyReady = vi.fn()
    vi.resetModules()
    vi.doMock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), restartApplication: vi.fn() }))

    history.replaceState({}, '', '?route=daily-weld&loadId=weld')
    const container = document.createElement('div')
    document.body.append(container)
    invoke.mockReset().mockResolvedValue({})
    notifyReady.mockReset()
    const { App } = await import('./App')
    const root = createRoot(container)

    await act(async () => { root.render(<App />) })
    await act(async () => { await vi.dynamicImportSettled() })

    expect(notifyReady).toHaveBeenLastCalledWith('daily-weld', 'weld')

    await act(async () => { root.unmount() })
    container.remove()
  })

  it('opens settings over the current route and completes the settings workflow', async () => {
    const invoke = vi.fn()
    const notifyReady = vi.fn()
    vi.resetModules()
    vi.doMock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), restartApplication: vi.fn() }))

    history.replaceState({}, '', '?route=navigation:production-message&loadId=settings-modal')
    const container = document.createElement('div')
    document.body.append(container)
    let finishRefresh!: (value: unknown) => void
    invoke.mockReset().mockImplementation((operation: string) => {
      if (operation === 'settings.open') return Promise.resolve(settingsState)
      if (operation === 'settings.refreshDataSources') return new Promise(resolve => { finishRefresh = resolve })
      return Promise.resolve({})
    })
    const { App } = await import('./App')
    const root = createRoot(container)
    await act(async () => { root.render(<App />) })
    await act(async () => { await vi.dynamicImportSettled() })

    const settings = [...container.querySelectorAll('button')]
      .find(button => button.textContent?.trim() === '设置') as HTMLButtonElement
    await act(async () => { settings.click(); await Promise.resolve() })
    await act(async () => { await vi.dynamicImportSettled() })

    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
    expect(document.querySelector('.settings-page-header h1')?.textContent).toBe('连接')
    expect((document.querySelector('.settings-input[type="password"]') as HTMLInputElement).value).not.toBe('')
    expect(container.querySelector('[aria-current="page"]')?.textContent).toContain('生产消息')
    expect(invoke).toHaveBeenCalledWith('settings.open')

    const tab = (label: string) => [...document.querySelectorAll('.settings-nav-item')]
      .find(button => button.textContent?.trim() === label) as HTMLButtonElement
    await act(async () => { tab('通知').click() })
    expect([...document.querySelectorAll<HTMLInputElement>('.settings-input[type="password"]')].map(input => input.value))
      .toEqual(expect.arrayContaining([expect.not.stringMatching(/^$/), expect.not.stringMatching(/^$/)]))

    await act(async () => { tab('数据与缓存').click() })
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('模块绑定')
    vi.useFakeTimers()
    const refresh = [...document.querySelectorAll('[role="dialog"] button')]
      .find(button => button.textContent?.trim() === '刷新') as HTMLButtonElement
    await act(async () => { refresh.click() })
    expect(document.querySelector('.settings-spinner')).toBeTruthy()
    await act(async () => { finishRefresh({ state: settingsState, message: '数据源已刷新。' }); await Promise.resolve() })
    expect(document.querySelector('.settings-message')?.textContent).toBe('数据源已刷新。')
    await act(async () => { vi.advanceTimersByTime(3000) })
    expect(document.querySelector('.settings-message')).toBeNull()
    vi.useRealTimers()

    const close = document.querySelector('[aria-label="关闭设置"]') as HTMLButtonElement
    await act(async () => { close.click(); await Promise.resolve() })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await act(async () => { root.unmount() })
    container.remove()
  })

  it('keeps the legacy settings host contract without settings navigation', async () => {
    const invoke = vi.fn()
    const notifyReady = vi.fn()
    vi.resetModules()
    vi.doMock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), restartApplication: vi.fn() }))

    history.replaceState({}, '', '?route=navigation:production-message&loadId=settings-modal')
    const container = document.createElement('div')
    document.body.append(container)
    let finishRefresh!: (value: unknown) => void
    invoke.mockReset().mockImplementation((operation: string) => {
      if (operation === 'settings.open') return Promise.resolve(settingsState)
      if (operation === 'settings.refreshDataSources') return new Promise(resolve => { finishRefresh = resolve })
      return Promise.resolve({})
    })
    const { App } = await import('./App')
    const root = createRoot(container)
    await act(async () => { root.render(<App />) })
    await act(async () => { await vi.dynamicImportSettled() })

    const settings = [...container.querySelectorAll('button')]
      .find(button => button.textContent?.trim() === '设置') as HTMLButtonElement
    await act(async () => { settings.click(); await Promise.resolve() })
    await act(async () => { await vi.dynamicImportSettled() })

    expect(invoke).not.toHaveBeenCalledWith('app.navigateNative', { tag: 'settings' })

    const tab = (label: string) => [...document.querySelectorAll('.settings-nav-item')]
      .find(button => button.textContent?.trim() === label) as HTMLButtonElement
    await act(async () => { tab('通知').click() })

    await act(async () => { tab('数据与缓存').click() })
    vi.useFakeTimers()
    const refresh = [...document.querySelectorAll('[role="dialog"] button')]
      .find(button => button.textContent?.trim() === '刷新') as HTMLButtonElement
    await act(async () => { refresh.click() })
    await act(async () => { finishRefresh({ state: settingsState, message: '数据源已刷新。' }); await Promise.resolve() })
    await act(async () => { vi.advanceTimersByTime(3000) })
    vi.useRealTimers()

    const close = document.querySelector('[aria-label="关闭设置"]') as HTMLButtonElement
    await act(async () => { close.click(); await Promise.resolve() })
    expect(invoke).not.toHaveBeenCalledWith('settings.close')

    await act(async () => { root.unmount() })
    container.remove()
  })

  it('[nav-switch] keeps the settings host contract across two open-close cycles', async () => {
    // 关闭设置不再通知宿主；settings.open 保留，仍派发 production-settings-updated，settings.close 不得再被调用。
    const invoke = vi.fn()
    const notifyReady = vi.fn()
    vi.resetModules()
    vi.doMock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), restartApplication: vi.fn() }))

    const order: string[] = []
    invoke.mockImplementation((operation: string) => {
      return Promise.resolve(operation === 'settings.open' ? settingsState : {})
    })
    const route = 'navigation:production-message'
    const loadId = 'first'
    const search = `?route=${encodeURIComponent(route)}&loadId=${encodeURIComponent(loadId)}`
    history.replaceState({}, '', search)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const updated = () => { order.push('production-settings-updated') }
    window.addEventListener('production-settings-updated', updated)

    try {
      const { App } = await import('./App')
      await act(async () => { root.render(<App />) })
      const settings = [...container.querySelectorAll<HTMLButtonElement>('.sidebar button')]
        .find(button => button.textContent?.trim() === '设置')!

      for (let cycle = 0; cycle < 2; cycle++) {
        await act(async () => { settings.click() })
        expect(window.location.search).toBe(search)
        expect(notifyReady.mock.calls.map(([readyRoute]) => readyRoute)).toEqual(['production-message'])
        await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="关闭设置"]')!.click() })
      }

      const settingsCalls = invoke.mock.calls.filter(([operation]) => operation === 'settings.open' || operation === 'settings.close')
      expect(settingsCalls).toEqual([
        ['settings.open'],
      ])
      expect(order).toEqual([
        'production-settings-updated',
        'production-settings-updated',
      ])
      expect(invoke.mock.calls.filter(([operation]) => operation === 'app.navigateNative')).toEqual([])
    } finally {
      window.removeEventListener('production-settings-updated', updated)
      await act(async () => {
        try { root.unmount() } finally { container.remove() }
      })
    }
  })
})

describe('automation task creation', () => {
  it('creates a daily report only after the type-specific wizard is confirmed', async () => {
    history.replaceState({}, '', '?route=daily-report')
    const container = document.createElement('div')
    document.body.append(container)
    let created = false
    invoke.mockReset().mockImplementation((operation: string) => {
      if (operation === 'automation.list') return Promise.resolve({ tasks: created ? [{ taskType: 'daily_report', taskTypeName: '日报推送', id: 'new-daily', name: '日报任务', schedule: '17:30', isEnabled: false, schedulingAvailable: true, status: 'pending-test', schedulerMessage: '', connectionStatus: '全局通知正常', lastRun: '暂无运行记录' }] : [] })
      if (operation === 'daily.create') { created = true; return Promise.resolve({ id: 'new-daily' }) }
      if (operation === 'daily.get') return Promise.resolve({ id: 'new-daily', name: '日报任务', sendTime: '17:30', isEnabled: false, validated: false, draftTemplate: '', draftTemplateDocument: '', notificationConfigured: true, notificationConnected: true, notificationStatus: '全局通知正常', businessSections: [], sources: [], fields: [], runs: [] })
      return Promise.resolve({})
    })
    const { App } = await import('./App')
    const root = createRoot(container)
    await act(async () => { root.render(<App />) })
    await act(async () => { await vi.dynamicImportSettled() })

    const newTask = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('新建任务'))!
    await act(async () => { newTask.click() })
    expect(document.body.textContent).toContain('先选择任务类型')
    expect(document.body.textContent).toContain('日报推送')
    expect(document.body.textContent).toContain('Teable 自动填报')

    const daily = [...document.querySelectorAll<HTMLButtonElement>('.automation-create-types button')].find(button => button.textContent?.includes('日报推送'))!
    await act(async () => { daily.click() })
    expect(document.body.textContent).toContain('2 基本信息')
    expect(invoke.mock.calls.some(([operation]) => operation === 'daily.create')).toBe(false)
    const next = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '下一步')!
    await act(async () => { next.click() })
    expect(document.body.textContent).toContain('日报必要配置')
    const create = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('创建任务'))!
    await act(async () => { create.click(); await Promise.resolve(); await Promise.resolve() })

    expect(invoke).toHaveBeenCalledWith('daily.create', { name: '日报任务', sendTime: '17:30' })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelector('iframe')).toBeNull()
    expect(container.querySelector('[aria-label="任务设置"]')).toBeTruthy()
    await act(async () => root.unmount())
    container.remove()
  })

  it('keeps NotionFill credentials inside its own creation UI', async () => {
    history.replaceState({}, '', '?route=daily-report')
    const container = document.createElement('div')
    document.body.append(container)
    let created = false
    invoke.mockReset().mockImplementation((operation: string) => {
      if (operation === 'automation.list') return Promise.resolve({ tasks: created ? [{ taskType: 'notion_fill', taskTypeName: 'Teable 自动填报', id: 'new-fill', name: '原材料入库自动填报', schedule: '每天 00:00 · 前一天', isEnabled: false, schedulingAvailable: true, status: 'pending-test', schedulerMessage: '', connectionStatus: '93系统 + Teable', lastRun: '暂无运行记录' }] : [] })
      if (operation === 'notionFill.create') { created = true; return Promise.resolve({ id: 'new-fill' }) }
      if (operation === 'notionFill.get') return Promise.resolve({ id: 'new-fill', name: '原材料入库自动填报', baseUrl: 'https://internal.example.test', sourcePageUrl: 'https://internal.example.test/inbound/summary.php', username: 'tester', passwordConfigured: true, notionConfigured: true, targetDataSourceName: '原材料入库数据库', validated: false, isEnabled: false, schedulingAvailable: true, schedule: '每天 00:00 · 填报前一天', schedulerInstalled: false, schedulerMessage: '', runs: [] })
      return Promise.resolve({})
    })
    const { App } = await import('./App')
    const root = createRoot(container)
    await act(async () => { root.render(<App />) })
    await act(async () => { await vi.dynamicImportSettled() })

    await act(async () => { ([...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('新建任务'))!).click() })
    await act(async () => { ([...document.querySelectorAll<HTMLButtonElement>('.automation-create-types button')].find(button => button.textContent?.includes('Teable 自动填报'))!).click() })
    await act(async () => { ([...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '下一步')!).click() })
    expect(document.body.textContent).toContain('凭据只归当前自动填报任务所有')
    expect(document.body.textContent).toContain('按日期查重，仅新增')

    const inputs = document.querySelectorAll<HTMLInputElement>('.automation-create-step input')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inputs[0], 'https://internal.example.test/inbound/summary.php')
      inputs[0].dispatchEvent(new Event('input', { bubbles: true }))
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inputs[1], 'tester')
      inputs[1].dispatchEvent(new Event('input', { bubbles: true }))
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inputs[2], 'secret')
      inputs[2].dispatchEvent(new Event('input', { bubbles: true }))
    })
    const create = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('创建任务'))!
    await act(async () => { create.click(); await Promise.resolve(); await Promise.resolve() })

    expect(invoke).toHaveBeenCalledWith('notionFill.create', { name: '原材料入库自动填报', sourcePageUrl: 'https://internal.example.test/inbound/summary.php', username: 'tester', password: 'secret' })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelector('iframe')).toBeNull()
    expect(container.textContent).toContain('入库数据')
    await act(async () => root.unmount())
    container.remove()
  })
})

describe('daily report message surface', () => {
  it('mounts the pure React editor without an iframe or the old field picker', async () => {
    history.replaceState({}, '', '?route=daily-report');
    const container=document.createElement('div');document.body.append(container);
    invoke.mockImplementation((operation:string)=>Promise.resolve(operation==='automation.list'?{tasks:[{id:'job-1',taskType:'daily_report',taskTypeName:'日报推送',name:'塔筒日报',schedule:'17:30',status:'ready'}]}:operation==='daily.get'?{id:'job-1',name:'塔筒日报',sendTime:'17:30',fields:[],sources:[],draftTemplate:'原有模板',draftTemplateDocument:'',notificationConfigured:true}:{}));
    const {App}=await import('./App');const root=createRoot(container);
    await act(async()=>{root.render(<App />)});
    await act(async () => { await vi.dynamicImportSettled() });
    await act(async()=>{container.querySelector<HTMLElement>('.automation-task-name')!.click()});
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('输入 / 插入数据');
    expect(container.textContent).toContain('塔筒日报');
    expect(container.querySelector('.field-drill-list')).toBeNull();
    await act(async()=>root.unmount());container.remove();
  });
});

describe('Notion fill workflow', () => {
  it('routes directly to the pure React workbench without an iframe or the old detail tabs', async () => {
    history.replaceState({}, '', '?route=daily-report')
    const container = document.createElement('div')
    document.body.append(container)
    invoke.mockReset().mockImplementation((operation: string) => {
      if (operation === 'automation.list') return Promise.resolve({ tasks: [{ taskType: 'notion_fill', taskTypeName: 'Teable 自动填报', id: 'fill-1', name: '原材料入库自动填报', schedule: '每天 00:00 · 前一天', isEnabled: false, schedulingAvailable: true, status: 'pending-test', schedulerMessage: '', connectionStatus: '93系统 + Teable', lastRun: '暂无运行记录' }] })
      if (operation === 'notionFill.get') return Promise.resolve({ id: 'fill-1', name: '原材料入库自动填报', sourcePageUrl: 'https://internal.example.test/inbound/summary.php', username: 'tester', passwordConfigured: true, notionConfigured: true, targetDataSourceName: '原材料入库数据库', validated: false, isEnabled: false, schedulingAvailable: true, schedule: '每天 00:00 · 填报前一天', schedulerInstalled: false, schedulerMessage: '', runs: [] })
      return Promise.resolve({})
    })
    const { App } = await import('./App')
    const root = createRoot(container)
    await act(async () => { root.render(<App />) })
    await act(async () => { await vi.dynamicImportSettled() })
    await act(async () => { (container.querySelector('.automation-task-name') as HTMLElement).click() })
    expect(container.querySelector('iframe')).toBeNull()
    expect(container.textContent).toContain('入库数据')
    expect(container.textContent).toContain('写入预览')
    expect(container.textContent).toContain('生成预览')
    expect(container.querySelector('[role="tablist"]')).toBeNull()
    expect(invoke.mock.calls.some(call => call[0] === 'notionFill.test')).toBe(false)
    await act(async () => root.unmount())
    container.remove()
  })
})
