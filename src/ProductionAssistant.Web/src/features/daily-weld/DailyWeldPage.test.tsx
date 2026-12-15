import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as operationAvailability from '../../app/operationAvailability'
import { DailyWeldPage } from './DailyWeldPage'

const invoke = vi.fn()
vi.mock('../../bridge/index', () => ({ invoke: (...args: unknown[]) => invoke(...args) }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement
let root: Root
let weldState: typeof state
let hasExistingData: boolean

const state = {
  configured: true,
  binding: { bound: true, name: '每日焊接量', path: '焊接数据库 / 每日焊接量' },
  usesBusinessSections: true,
  businessSections: ['焊接数据库'],
  sources: [{ id: 'day-source', name: '每日焊接量', path: '数据库 / 焊接数据库 / 每日焊接量', businessSection: '焊接数据库' }],
  selected: 'day-source',
}

function generatedRows(month: string, total: number) {
  const [year, monthNumber] = month.split('-').map(Number)
  const days = new Date(year, monthNumber, 0).getDate()
  return Array.from({ length: days }, (_, index) => ({
    date: `${month}-${String(index + 1).padStart(2, '0')}`,
    weekday: '周一', isWeekend: false, qty: index < total ? 1 : 0, note: '',
  }))
}

beforeEach(() => {
  weldState = state
  hasExistingData = false
  invoke.mockReset()
  invoke.mockImplementation((operation: string, payload?: { month?: string; total?: string }) => {
    if (operation === 'weld.getState') return Promise.resolve(weldState)
    if (operation === 'weld.generate') return Promise.resolve(generatedRows(payload!.month!, Number(payload!.total)))
    if (operation === 'weld.check') return Promise.resolve({
      succeeded: true, message: '检查完成。', hasExistingData,
      items: [{ date: `${payload!.month}-01T00:00:00`, status: hasExistingData ? 'existing' : 'missing', existingQuantity: hasExistingData ? 4 : null }],
    })
    if (operation === 'weld.write') return Promise.resolve({ succeeded: true, message: '已写入 Teable。' })
    if (operation === 'settings.open') return Promise.resolve({ serverUrl: 'https://teable.example', tokenMasked: '••••', hasSavedToken: true, dataSourceCount: 1, notificationEnabled: false, notificationChannels: [] })
    throw new Error(`Unexpected operation: ${operation}`)
  })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  vi.restoreAllMocks()
})

async function renderPage() {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => { root.render(<DailyWeldPage openSettings={() => undefined} />) })
}

function button(name: string, scope: ParentNode = container) {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === name)!
}

function dialog(role: 'dialog' | 'alertdialog', name: string) {
  return [...document.querySelectorAll<HTMLElement>(`[role="${role}"]`)].find(item =>
    document.getElementById(item.getAttribute('aria-labelledby') ?? '')?.textContent === name)
}

function progress() {
  return container.querySelector('[role="status"][aria-label="焊接计划拆分进度"]')?.textContent
}

async function enterTotalAndGenerate(value: string) {
  const total = container.querySelector('[aria-label="计划焊接总量"]') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(total, value)
    total.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('下一步：拆分预览').click())
}

function enableWriteForTest() {
  const availability = operationAvailability.isOperationAvailable
  vi.spyOn(operationAvailability, 'isOperationAvailable').mockImplementation(operation =>
    operation === 'weld.write' || availability(operation))
}

describe('daily weld workflow', () => {
  it('shows the planning phase and uses tonnes', async () => {
    await renderPage()
    const step1Card = container.querySelector('[data-slot="card"]')!
    expect(step1Card.className).toContain('shadow-xs')
    expect(step1Card.querySelector('[data-slot="card-header"]')?.className).toContain('border-border/80')
    expect(progress()).toBe('第 1 步 · 录入计划')
    const label = [...container.querySelectorAll('label')].find(item => item.textContent === '计划焊接总量')
    expect(label?.control?.getAttribute('aria-label')).toBe('计划焊接总量')
    expect(label?.control?.closest('[role="group"]')?.textContent).toBe('吨')
    expect(container.textContent).not.toContain('米')
    expect(invoke).toHaveBeenCalledWith('weld.getState')
  })

  it('keeps a single business database binding in the settings dialog and blocks saving', async () => {
    await renderPage()
    await act(async () => button('焊接设置').click())
    const settings = dialog('dialog', '焊接设置')!
    expect(settings.getAttribute('aria-modal')).toBe('true')
    expect(settings.textContent).toContain('焊接业务')
    expect(settings.textContent).toContain('业务板块')
    expect(settings.textContent).toContain('主写入数据库')
    expect(settings.textContent).toContain('汇总数据库由系统在写入时自动维护')
    expect(settings.querySelectorAll('[role="combobox"][aria-label="焊接业务主写入数据库"]')).toHaveLength(1)
    expect(settings.querySelectorAll('[role="combobox"][aria-label="焊接业务板块"]')).toHaveLength(1)
    const save = button('保存绑定', settings)
    expect(save.disabled).toBe(true)
    expect(settings.textContent).toContain('当前版本尚未开放保存绑定。')
    await act(async () => save.click())
    expect(invoke.mock.calls.some(call => call[0] === 'weld.saveBinding')).toBe(false)
  })

  it('hides the business level for a flat local database provider', async () => {
    weldState = {
      ...state,
      binding: { bound: false, name: '', path: '' },
      usesBusinessSections: false,
      businessSections: [],
      sources: [{ id: 'local', name: '本地焊接表', path: '本地焊接表', businessSection: '' }],
      selected: '',
    }
    await renderPage()
    await act(async () => button('焊接设置').click())
    const settings = dialog('dialog', '焊接设置')!
    expect(settings.querySelector('[role="combobox"][aria-label="焊接业务板块"]')).toBeNull()
    expect(settings.querySelector('[role="combobox"][aria-label="焊接业务主写入数据库"]')).toBeTruthy()
  })

  it('asks the host service to generate an editable monthly preview', async () => {
    await renderPage()
    const monthFields = [...container.querySelectorAll('[role="group"][aria-labelledby]')].find(group =>
      document.getElementById(group.getAttribute('aria-labelledby') ?? '')?.textContent === '计划月份')
    expect(monthFields).toBeDefined()
    expect(container.querySelector('fieldset, legend')).toBeNull()
    expect(monthFields?.closest('[data-shadcn-surface]')).not.toBeNull()
    const labels = [...(monthFields?.querySelectorAll('label') ?? [])]
    expect(labels.map(label => label.textContent)).toEqual(['年份', '月份'])
    expect(labels.map(label => label.control?.getAttribute('role'))).toEqual(['combobox', 'combobox'])
    await enterTotalAndGenerate('16')
    const now = new Date()
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    expect(invoke).toHaveBeenCalledWith('weld.generate', { month, total: '16' })
    expect(container.querySelector('[data-slot="table"]')?.closest('[data-shadcn-surface]')).not.toBeNull()
    expect(container.querySelector('[data-slot="table"]')?.className).toContain('tabular-nums')
    expect(container.querySelector('[data-slot="card"]')?.className).toContain('shadow-xs')
    expect(container.querySelector('[data-slot="card-header"]')?.className).toContain('border-border/80')
    expect(container.querySelectorAll('tbody tr')).toHaveLength(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate())
    expect(container.querySelector<HTMLInputElement>(`input[aria-label="${month}-01 计划量"]`)?.disabled).toBe(false)
    expect(container.textContent).toContain('拆分合计 16 吨')
    expect(progress()).toBe('第 2 步 · 拆分预览')
  })

  it.each([false, true])('shows the completed check with existing data = %s without writing', async existingData => {
    hasExistingData = existingData
    await renderPage()
    await enterTotalAndGenerate('16')
    await act(async () => button('检查数据库').click())
    const request = invoke.mock.calls.find(call => call[0] === 'weld.check')?.[1]
    expect(request.rows).toHaveLength(generatedRows(request.month, 16).length)
    expect(request.total).toBe('16')
    expect(request.rows[0]).toEqual({ date: `${request.month}-01`, qty: '1' })
    expect(container.textContent).toContain('检查完成')
    expect(container.textContent).toContain(existingData ? '目标月份已有产量。' : '目标月份暂无产量。')
    expect(container.textContent).toContain(existingData ? '4 吨' : '缺少记录')
    expect(container.textContent).toContain('当前版本尚未开放写入数据库。')
    const write = button('写入数据库')
    expect(write.disabled).toBe(true)
    await act(async () => write.click())
    expect(invoke.mock.calls.some(call => call[0] === 'weld.write')).toBe(false)
    expect(dialog('alertdialog', '确认覆盖已有产量')).toBeUndefined()
    expect(progress()).toBe('第 2 步 · 拆分预览')
    expect(container.textContent).not.toContain('入库完成')
  })

  it('writes the complete month only after a separate action when writing is enabled', async () => {
    enableWriteForTest()
    await renderPage()
    await enterTotalAndGenerate('16')
    expect(button('写入数据库').disabled).toBe(true)
    await act(async () => button('检查数据库').click())
    expect(invoke.mock.calls.some(call => call[0] === 'weld.write')).toBe(false)
    await act(async () => button('写入数据库').click())
    const operations = invoke.mock.calls.map(call => call[0])
    expect(operations).toEqual(['weld.getState', 'weld.generate', 'weld.check', 'weld.write'])
    expect(invoke.mock.calls[3][1]).toEqual({ ...invoke.mock.calls[2][1], overwriteExisting: false })
    expect(container.textContent).toContain('入库完成')
    expect(container.textContent).toContain('已写入 Teable。')
    expect(progress()).toBe('第 3 步 · 完成')
  })

  it('requires explicit confirmation and writes only once when overwriting an existing month', async () => {
    enableWriteForTest()
    hasExistingData = true
    await renderPage()
    await enterTotalAndGenerate('16')
    await act(async () => button('检查数据库').click())
    expect(dialog('alertdialog', '确认覆盖已有产量')).toBeUndefined()
    await act(async () => button('写入数据库').click())
    const overwrite = dialog('alertdialog', '确认覆盖已有产量')!
    expect(overwrite.textContent).toContain('确认覆盖已有产量')
    expect(invoke.mock.calls.some(call => call[0] === 'weld.write')).toBe(false)
    const confirm = button('确认覆盖并写入', overwrite)
    await act(async () => { confirm.click(); confirm.click() })
    const writes = invoke.mock.calls.filter(call => call[0] === 'weld.write')
    expect(writes).toHaveLength(1)
    expect(writes[0][1].overwriteExisting).toBe(true)
  })

  it('keeps overwrite failures visible in the dialog and permits retry', async () => {
    enableWriteForTest()
    hasExistingData = true
    const fallback = invoke.getMockImplementation()!
    invoke.mockImplementation((...args) => args[0] === 'weld.write' && invoke.mock.calls.filter(call => call[0] === 'weld.write').length === 1
      ? Promise.reject(new Error('测试库写入失败'))
      : fallback(...args))
    await renderPage()
    await enterTotalAndGenerate('16')
    await act(async () => button('检查数据库').click())
    await act(async () => button('写入数据库').click())
    const overwrite = dialog('alertdialog', '确认覆盖已有产量')!
    await act(async () => button('确认覆盖并写入', overwrite).click())
    expect(dialog('alertdialog', '确认覆盖已有产量')).toBe(overwrite)
    expect(overwrite.querySelector('[role="alert"]')?.textContent).toContain('测试库写入失败')
    await act(async () => button('确认覆盖并写入', overwrite).click())
    expect(dialog('alertdialog', '确认覆盖已有产量')).toBeUndefined()
    expect(invoke.mock.calls.filter(call => call[0] === 'weld.write')).toHaveLength(2)
    expect(progress()).toBe('第 3 步 · 完成')
  })
})
