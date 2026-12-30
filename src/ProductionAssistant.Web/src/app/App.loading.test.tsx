import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { settleModuleImports } from '../test-utils/settle-module-imports'
import { App } from './App'

const { invoke, notifyReady, service } = vi.hoisted(() => ({ invoke: vi.fn(), notifyReady: vi.fn(), service: { state: 'Ready' } }))
vi.mock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: () => service, subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), getFeishuWsState: (() => { const state = { status: 'unconfigured' as const }; return () => state })(), subscribeFeishuWsState: () => () => {}, requestFeishuWsState: vi.fn(), startFeishuReceiveIdCapture: vi.fn(), cancelFeishuReceiveIdCapture: vi.fn(), subscribeFeishuCapture: () => () => {}, restartApplication: vi.fn() }))

it.each([
  { name: 'shows unconnected when Sidecar has no summary', state: 'NotConnected', label: '未连接', view: 'notConnected' },
  { name: 'restores Sidecar confirmation and its age without checking', state: 'Connected', label: '已连接 · 3 小时前确认', view: 'connected' },
])('$name and retains settings and history across tabs and routes', async ({ state, label, view }) => {
  service.state = 'Ready'
  invoke.mockClear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const job = { id: 'loading-fixture', businessDate: '2026-11-18', configRevision: 1, config: { documentUrl: 'https://docs.qq.com/sheet/loading-fixture', fields: [] } }
  const confirmedAt = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
  const summary = { state, configRevision: job.configRevision, confirmedAt: state === 'Connected' ? confirmedAt : null }
  let finishSummary!: (value: typeof summary) => void
  invoke.mockImplementation(async (operation: string) => {
    if (operation === 'automation.list') return { tasks: [{ id: job.id, name: '文档', taskType: 'tencent_sheet_fill' }] }
    if (operation === 'tencentSheet.get') return job
    if (operation === 'groupSubmission.getRuns') return {
      runs: [{
        runId: 'run',
        planToken: 'plan',
        configurationRevision: 1,
        documentId: job.id,
        documentRevision: 1,
        targetDate: '2026-11-17',
        businessDateMode: 'yesterday',
        conflictPolicy: 'ask',
        trigger: 'manual',
        status: 'uncertain',
        startedAt: '2026-11-18T09:00:00+08:00',
        finishedAt: '2026-11-18T09:00:05+08:00',
        blockingError: null,
        summary: { total: 0, attempted: 0, completed: 0, alreadySame: 0, conflictPending: 0, conflictSkipped: 0, missingData: 0, blocked: 0, failed: 0, uncertain: 1 },
        diagnostics: { closedPreviewWindow: false },
        items: [],
      }],
    }
    if (operation === 'tencentSheet.runs') return { runs: [] }
    if (operation === 'tencentSheet.getConnectionSummary') return new Promise(resolve => { finishSummary = resolve })
    if (operation === 'production.getBindings') return { selected: {}, sources: [], cutting: {}, towerDaily: {}, towerMonthly: {}, towerYearly: {} }
    if (operation === 'settings.open') return { notion: { configured: false, sources: [] }, notification: { rules: [] }, version: 'test' }
    return {}
  })
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  const search = '?route=daily-report&taskType=tencent_sheet_fill&loadId=loading-test'
  history.replaceState({}, '', search)
  const clickTab = (label: string) => act(async () => { const tab = [...container.querySelectorAll<HTMLButtonElement>('[role=tab]')].find(tab => tab.textContent === label)!; tab.focus(); tab.click() })
  const calls = (operation: string) => invoke.mock.calls.filter(([name]) => name === operation).length
  const navigate = (query: string) => act(async () => { history.pushState({}, '', query); window.dispatchEvent(new PopStateEvent('popstate')) })
  try {
    await act(async () => root.render(<App />))
    await settleModuleImports()
    await clickTab('配置')
    const settings = container.querySelector('[aria-label="集团填报设置"]')!
    expect(settings).not.toBeNull()
    const connection = settings.querySelector('[aria-label="文档连接"]')!
    expect(connection.getAttribute('aria-busy')).toBe('true')
    expect(connection.getAttribute('data-connection-state')).toBe('loadingSummary')
    expect(connection.querySelector('[data-slot=badge]')?.textContent?.trim()).toBe('读取连接状态…')
    expect(connection.textContent).not.toMatch(/未连接|已连接|检测中/)
    expect(calls('tencentSheet.getConnectionSummary')).toBe(1)

    await act(async () => finishSummary(summary))
    expect(connection.getAttribute('data-connection-state')).toBe(view)
    expect(connection.querySelector('[data-slot=badge]')?.textContent?.trim()).toBe(label)
    expect(connection.textContent).not.toContain('检测中')
    if (state === 'NotConnected') expect([...connection.querySelectorAll('button')].some(button => button.textContent === '连接')).toBe(true)
    await clickTab('记录')
    const table = container.querySelector('[aria-label="集团填报历史"]')!
    expect(table.textContent).toContain('结果待确认')
    await clickTab('配置'); await clickTab('记录'); await clickTab('配置')
    expect(container.querySelector('[aria-label="集团填报历史"]')).toBe(table)
    expect(container.querySelector('[aria-label="文档连接"]')).toBe(connection)
    await navigate('?route=production-message')
    expect(container.querySelector('[data-page-route="production-message"] textarea[aria-label="原始消息"]')).not.toBeNull()
    await navigate(search)
    expect(container.querySelector('[aria-label="集团填报设置"]')).toBe(settings)
    expect(container.querySelector('[aria-label="文档连接"]')).toBe(connection)
    expect(container.querySelectorAll('.skeleton-block, [data-slot=skeleton]')).toHaveLength(0)
    expect(invoke.mock.calls.some(([operation]) => operation.startsWith('tencentSheet.session') || /^settings\.tencentSession(Verify|Clear|Login)/.test(operation))).toBe(false)
    for (const operation of ['automation.list', 'tencentSheet.get', 'groupSubmission.getRuns', 'tencentSheet.getConnectionSummary', 'settings.open'])
      expect(calls(operation), operation).toBe(1)
  } finally { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() }
})

it('reports renderer readiness while local service initialization still gates business reads', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  service.state = 'Initializing'; invoke.mockClear(); notifyReady.mockClear()
  history.replaceState({}, '', '?route=production-message&loadId=service-pending')
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<App />))
    await settleModuleImports()
    expect(notifyReady).toHaveBeenCalledWith('production-message', 'service-pending')
    expect(invoke).not.toHaveBeenCalled()
    expect(container.querySelector('[data-sidebar="content"] button[aria-current="page"]')?.textContent).toBe('生产消息')
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')?.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="配置"]')?.disabled).toBe(true)
    expect(container.textContent).not.toContain('正在初始化本地服务')
    expect(container.querySelector('.skeleton-block, [data-slot=skeleton]')).toBeNull()
  } finally { await act(async () => root.unmount()); container.remove(); service.state = 'Ready'; vi.unstubAllGlobals() }
})

it('renders fixed content on the first commit for every sidebar destination while data is pending', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  service.state = 'Ready'
  notifyReady.mockClear()
  invoke.mockReset().mockImplementation(() => new Promise(() => {}))
  const oldUrl = location.href
  history.replaceState({}, '', '?loadId=static-routes')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const destinations = [
    ['每日焊接', 'daily-weld', 'h2', '计划信息'],
    ['数据查询', 'database-viewer', 'input[aria-label="查询关键词"]', null],
    ['挂网计划', 'plan-pdf', 'label[for="plan-folder"]', '月度目录'],
    ['生产会资料', 'production-meeting', 'h2', '源文件'],
    ['机加工统计', 'report-center', 'h2', '统计范围'],
    ['生产日报', 'daily-report', '[aria-label="任务列表"]', null],
    ['原材料入库', 'daily-report', '[aria-label="任务列表"]', null],
    ['集团填报', 'daily-report', '[aria-label="集团填报工作台"]', null],
    ['任务清单', 'daily-report', '[aria-label="任务列表"]', null],
    ['生产消息', 'production-message', 'h2', '原始消息'],
  ] as const
  try {
    act(() => root.render(<App />))
    expect(notifyReady).toHaveBeenCalledWith('production-message', 'static-routes')
    expect(container.querySelector('[data-sidebar="content"] button[aria-current="page"]')?.textContent).toBe('生产消息')
    expect(container.querySelector('[data-page-route="production-message"] h2')?.textContent).toBe('原始消息')
    for (const [label, name, selector, expectedText] of destinations) {
      const link = container.querySelector<HTMLButtonElement>(`.sidebar-nav button[aria-label="${label}"]`)!
      await act(async () => { link.click(); await vi.dynamicImportSettled() })
      const route = container.querySelector(`[data-page-route="${name}"]:not([hidden])`)!
      expect(container.querySelector('[data-sidebar="content"] button[aria-current="page"]')?.textContent, label).toBe(label)
      const marker = route?.querySelector(selector)
      expect(marker, label).not.toBeNull()
      if (expectedText !== null) expect(marker?.textContent, label).toBe(expectedText)
      expect(route.querySelector('[aria-label="正在加载页面"]'), label).toBeNull()
      if (label !== '集团填报') {
        expect(route.querySelector('[data-slot="skeleton"]'), label).toBeNull()
      }
      expect(notifyReady).toHaveBeenLastCalledWith(name, 'static-routes')
    }
    expect(notifyReady.mock.calls.filter(([name]) => name === 'daily-weld')).toEqual([['daily-weld', 'static-routes']])
  } finally {
    await act(async () => root.unmount())
    container.remove()
    history.replaceState({}, '', oldUrl)
    vi.unstubAllGlobals()
  }
}, 15000)
