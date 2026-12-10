import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AutomationTaskSummary } from '../../lib/types'
import { App } from '../../app/App'
import { AutomationPage } from './AutomationPage'
import type { AutomationTaskFilter } from '../../routes/routeTable'
import { settleModuleImports } from '../../test-utils/settle-module-imports'

const { invoke, notifyReady } = vi.hoisted(() => ({ invoke: vi.fn(), notifyReady: vi.fn() }))
vi.mock('../../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), restartApplication: vi.fn() }))

let container: HTMLDivElement, root: Root, tasks: AutomationTaskSummary[]
const closed = { state: 'closed', browserOpen: false, authentication: 'unknown', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '浏览器已关闭' }
const summary = (taskType: string, id: string, name: string): AutomationTaskSummary => ({
  taskType, id, name, taskTypeName: taskType, schedule: '手动', isEnabled: false,
  schedulingAvailable: true, status: 'ready', schedulerMessage: '', connectionStatus: '', lastRun: '暂无运行记录',
})
const current = () => container.querySelector('[data-page-route]') ?? container
const names = () => [...current().querySelectorAll('.automation-task-name')].map(button => button.textContent)
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === name)!
const mountApp = async () => {
  await act(async () => root.render(<App />))
  await settleModuleImports()
}
const navigate = async (name: string) => {
  await act(async () => {
    container.querySelector<HTMLButtonElement>(`.sidebar-nav button[aria-label="${name}"]`)!.click()
  })
  await settleModuleImports()
}
const input = async (selector: string, value: string) => act(async () => {
  const element = document.querySelector<HTMLInputElement>(selector)!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  history.replaceState({}, '', '?route=daily-report&loadId=category-test')
  tasks = [summary('daily_report', 'daily', '集团填报（仅任务名称）'), summary('notion_fill', 'inbound', '原材料任务'), summary('tencent_sheet_fill', 'tencent', '自定义填报任务')]
  invoke.mockReset().mockImplementation(async (operation: string, payload: any) => {
    if (operation === 'automation.list') return { tasks: structuredClone(tasks), availableTaskTypes: ['daily_report', 'notion_fill', 'tencent_sheet_fill'] }
    if (operation === 'automation.setEnabled') {
      tasks.find(task => task.id === payload.id && task.taskType === payload.taskType)!.isEnabled = payload.enabled
      return { enabled: payload.enabled }
    }
    if (operation === 'tencentSheet.create') {
      tasks.push(summary('tencent_sheet_fill', 'created', '新建填报任务'))
      return { id: 'created' }
    }
    if (operation === 'tencentSheet.get') return { id: payload.id, config: { documentUrl: 'https://docs.qq.com/sheet/fixture', fields: [], rules: {} } }
    if (operation === 'settings.tencentSessionStatus') return closed
    throw new Error(`Unexpected operation in category test: ${operation}`)
  })
  notifyReady.mockReset()
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })

it.each([
  ['daily_report', '生产日报', ['集团填报（仅任务名称）']],
  ['notion_fill', '原材料入库', ['原材料任务']],
  ['tencent_sheet_fill', '集团填报', ['自定义填报任务']],
  ['', '任务清单', ['集团填报（仅任务名称）', '原材料任务', '自定义填报任务']],
] satisfies [AutomationTaskFilter, string, string[]][] )('filters %s using the actual taskType, independently of task names', async (taskType, _title, expected) => {
  await act(async () => root.render(<AutomationPage taskType={taskType} />))
  expect([...container.querySelectorAll('button')].some(button => button.textContent?.includes('新建任务'))).toBe(true)
  expect(names()).toEqual(expected)
})

it('switches categories through the real sidebar and restores the URL-selected category after remount', async () => {
  await mountApp()
  for (const [name, taskType, expected] of [
    ['集团填报', 'tencent_sheet_fill', []],
    ['生产日报', 'daily_report', ['集团填报（仅任务名称）']],
    ['原材料入库', 'notion_fill', ['原材料任务']],
    ['任务清单', '', ['集团填报（仅任务名称）', '原材料任务', '自定义填报任务']],
  ] as const) {
    await navigate(name)
    const query = new URLSearchParams(location.search)
    expect(query.get('route')).toBe('daily-report')
    expect(query.get('taskType') ?? '').toBe(taskType)
    expect(query.get('loadId')).toBe('category-test')
    expect(container.querySelector('[data-current-page-title]')?.textContent).toBe(name)
    expect(container.querySelector('[aria-current=page]')?.textContent).toBe(name)
    await vi.waitFor(() => expect(names()).toEqual(expected))
    if (taskType === 'tencent_sheet_fill') {
      expect(container.querySelector('[aria-label="集团填报工作台"]')).not.toBeNull()
      expect(container.querySelectorAll('[role=tab]')).toHaveLength(3)
      expect(current().querySelector('.automation-list-page')).toBeNull()
      expect(container.querySelector('[data-page-route]')?.classList.contains('pa-legacy-content')).toBe(false)
    }
  }
  await navigate('集团填报')
  const query = location.search
  await act(async () => root.unmount())
  root = createRoot(container)
  await mountApp()
  expect(location.search).toBe(query)
  expect(container.querySelector('[data-current-page-title]')?.textContent).toBe('集团填报')
  expect(names()).toEqual([])
  expect(container.querySelector('[aria-label="集团填报工作台"]')).not.toBeNull()
  expect(notifyReady).toHaveBeenLastCalledWith('daily-report', 'category-test')
  expect(invoke.mock.calls.some(([operation]) => operation === 'app.navigateNative')).toBe(false)
  expect([...container.querySelectorAll('.sidebar-nav button')].map(button => button.textContent)).not.toEqual(expect.arrayContaining(['工作台', '项目台账', '项目计划', '风险管控', '内网同步']))
}, 15000)

it('shows a category-specific empty state and creates a daily report task through its wizard', async () => {
  tasks = tasks.filter(task => task.taskType !== 'daily_report')
  invoke.mockImplementation(async (operation: string) => {
    if (operation === 'automation.list') return { tasks: structuredClone(tasks), availableTaskTypes: ['daily_report', 'notion_fill'] }
    if (operation === 'daily.create') {
      tasks.push(summary('daily_report', 'created-daily', '新建日报任务'))
      return { id: 'created-daily' }
    }
    if (operation === 'daily.get') return { id: 'created-daily', name: '新建日报任务', sendTime: '17:30', isEnabled: false, validated: false, draftTemplate: '', draftTemplateDocument: '', notificationConfigured: true, notificationConnected: true, notificationStatus: '全局通知正常', businessSections: [], sources: [], fields: [], runs: [] }
    return {}
  })
  await act(async () => root.render(<AutomationPage taskType="daily_report" />))
  expect(container.textContent).toContain('暂无生产日报任务')
  expect(names()).toEqual([])
  await act(async () => button('新建任务').click())
  expect(document.querySelector('.automation-create-types')).toBeNull()
  await act(async () => button('下一步').click())
  await act(async () => button('创建任务').click())
  expect(invoke).toHaveBeenCalledWith('daily.create', { name: '日报任务', sendTime: '17:30' })
})

it('keeps enable and disable addressed to the selected task type and prevents repeated actions while busy', async () => {
  await act(async () => root.render(<AutomationPage taskType="daily_report" />))
  const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"]')!
  await act(async () => toggle().click())
  expect(invoke).toHaveBeenCalledWith('automation.setEnabled', { taskType: 'daily_report', id: 'daily', enabled: true }, 60000)
  expect(toggle().getAttribute('aria-checked')).toBe('true')
  let finish!: (value: unknown) => void
  invoke.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await act(async () => toggle().click())
  expect(toggle().disabled).toBe(true)
  const calls = invoke.mock.calls.length
  await act(async () => toggle().click())
  expect(invoke.mock.calls).toHaveLength(calls)
  tasks[0].isEnabled = false
  await act(async () => finish({ enabled: false }))
  expect(invoke).toHaveBeenCalledWith('automation.setEnabled', { taskType: 'daily_report', id: 'daily', enabled: false }, 60000)
  expect(toggle().getAttribute('aria-checked')).toBe('false')
})

it.each(['unknown', 'DAILY_REPORT', ' daily_report '])('rejects an invalid URL category %s without querying or displaying other tasks', async value => {
  history.replaceState({}, '', `?route=daily-report&taskType=${encodeURIComponent(value)}&loadId=invalid-filter`)
  await mountApp()
  expect(container.querySelector('[role=alert]')?.textContent).toContain('任务分类无效')
  expect(container.querySelector('[data-current-page-title]')?.textContent).toBe('无效任务分类')
  expect(names()).toEqual([])
  const navigation = container.querySelector('[role=navigation][aria-label="业务模块"]')!
  expect(navigation).not.toBeNull()
  expect(navigation.querySelector('[aria-current=page]')).toBeNull()
  expect(invoke.mock.calls.some(([operation]) => operation === 'automation.list')).toBe(false)
  await navigate('集团填报')
  expect(current().querySelector('[role=alert]')).toBeNull()
  expect(names()).toEqual([])
  expect(container.querySelector('[aria-label="集团填报工作台"]')).not.toBeNull()
  expect(new URLSearchParams(location.search).get('taskType')).toBe('tencent_sheet_fill')
  expect(new URLSearchParams(location.search).get('loadId')).toBe('invalid-filter')
})

it('rejects ambiguous repeated category parameters', async () => {
  history.replaceState({}, '', '?route=daily-report&taskType=daily_report&taskType=notion_fill')
  await mountApp()
  expect(container.querySelector('[role=alert]')?.textContent).toContain('任务分类无效')
  expect(names()).toEqual([])
  expect(invoke.mock.calls.some(([operation]) => operation === 'automation.list')).toBe(false)
})

it.each(['?route=daily-report', '?route=daily-report&taskType='])('keeps the unfiltered task list for %s', async query => {
  history.replaceState({}, '', query)
  await mountApp()
  expect(container.querySelector('[data-current-page-title]')?.textContent).toBe('任务清单')
  await vi.waitFor(() => expect(names()).toEqual(['集团填报（仅任务名称）', '原材料任务', '自定义填报任务']))
})
