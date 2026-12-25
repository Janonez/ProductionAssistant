import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearDailyFieldCache } from '../features/daily-report/dailyFieldCache'
import { App as StaticApp } from './App'
import * as operationAvailability from './operationAvailability'

const { invoke, notifyReady } = vi.hoisted(() => ({ invoke: vi.fn(), notifyReady: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), getFeishuWsState: (() => { const state = { status: 'unconfigured' as const }; return () => state })(), subscribeFeishuWsState: () => () => {}, requestFeishuWsState: vi.fn(), startFeishuReceiveIdCapture: vi.fn(), cancelFeishuReceiveIdCapture: vi.fn(), subscribeFeishuCapture: () => () => {}, restartApplication: vi.fn() }))
vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: unknown }) => children,
  motion: {
    div: ({ children, initial: _initial, animate: _animate, exit: _exit, transition: _transition, ...props }: React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>) => <div {...props}>{children}</div>,
    section: ({ children, initial: _initial, animate: _animate, ...props }: React.HTMLAttributes<HTMLElement> & Record<string, unknown>) => <section {...props}>{children}</section>,
    button: 'button'
  },
  useReducedMotion: () => false
}))

const settingsState = {
  notion: { configured: true, rootPageId: 'root', dataSourceCount: 2, lastSyncedAt: '2026-08-28 14:10', sources: [] },
  notification: { enabled: true, appId: 'cli_test', hasAppSecret: true, receiveId: 'oc_test', receiveIdType: 'chat_id', channelName: '生产管理群', connected: true, status: '连接正常', checkedAt: '2026-08-28 14:00', rules: [] },
  version: '1.5.3',
}

describe('connected production message workflow', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot> | undefined
  beforeEach(async () => {
    vi.useFakeTimers()
    clearDailyFieldCache()
    localStorage.clear()
    history.replaceState({}, '', '?route=production-message')
    container = document.createElement('div')
    document.body.append(container)
    invoke.mockReset().mockImplementation((operation: string) => {
      if (operation === 'app.getOverview') return Promise.resolve({})
      if (operation === 'production.getBindings') {
        return Promise.resolve({
          configured: true,
          catalogStatus: 'live',
          cutting: { bound: true, tableId: 'tblCut', name: '下料产量记录', path: '生产管理/下料产量记录' },
          projectMaster: { bound: true, tableId: 'tblProj', name: '项目', baseId: 'bse1', baseName: '生产管理' },
          projectMasterTableId: 'tblProj',
          projectMasterTableName: '项目',
          sources: [],
          selected: { cutting: 'tblCut', projectMaster: 'tblProj' },
        })
      }
      if (operation === 'production.checkSchema') {
        return Promise.resolve({
          state: 'ready',
          message: 'ok',
          derivedProjectTable: {
            tableId: 'tblProj',
            tableName: '项目',
            baseId: 'bse1',
            baseName: '生产管理',
            linkFieldId: 'fldLinkProj',
            linkFieldName: '项目',
            resolvedRoles: {},
          },
          cuttingColumns: [],
          projectColumns: [],
          projects: [
            { id: 'recProj1', name: '新疆新业气化炉', workOrder: 'WO-001', customer: '新疆新业', product: '气化炉', status: '生产' },
            { id: 'recProj2', name: '青岛海湾合成气', workOrder: 'WO-002', customer: '青岛海湾', product: '合成气', status: '生产' },
          ],
          projectsUpdatedAt: '2026-12-24T08:00:00.000Z',
          projectLoadError: null,
          intranetConfigExists: true,
        })
      }
      return Promise.resolve({})
    })
    root = createRoot(container)
    await act(async () => { root!.render(<StaticApp />) })
    await act(async () => { await Promise.resolve() })
  })
  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount())
      root = undefined
    }
    vi.useRealTimers()
    container.remove()
  })

  it('parses pasted messages live in the 3:7 workbench, protects dirty fields, and submits via cutting_v2 write', async () => {
    expect(container.querySelector('[data-sidebar="content"] button[aria-current="page"]')?.textContent).toBe('生产消息')
    expect(container.querySelectorAll('.desktop-shell > .desktop-shell-navigation .sidebar')).toHaveLength(1)
    expect(container.querySelector('[aria-label="原始消息录入区"]')).toBeTruthy()
    expect(container.querySelector('[aria-label="结构化核对表"]')).toBeTruthy()

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="原始消息"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        textarea,
        '12.18下料今日双班，计划切割新疆新业气化炉项目钢板2张16吨',
      )
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(260)
    })

    expect(container.querySelectorAll('tbody tr[data-row-id]')).toHaveLength(1)
    expect(container.textContent).toContain('就绪 1')
    expect(container.querySelector<HTMLInputElement>('input[aria-label="张数"]')?.value).toBe('2')
    expect(container.querySelector<HTMLInputElement>('input[aria-label="重量"]')?.value).toBe('16')

    const weightInput = container.querySelector<HTMLInputElement>('input[aria-label="重量"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(weightInput, '18.5')
      weightInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(weightInput.value).toBe('18.5')

    const submitButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find(item =>
      item.textContent?.includes('写入并同步 1 条'),
    )!
    expect(submitButton.disabled).toBe(false)
    await act(async () => {
      submitButton.click()
      await Promise.resolve()
    })
    const writeCall = invoke.mock.calls.find(([operation]) => operation === 'production.write')
    expect(writeCall).toBeTruthy()
    expect(writeCall?.[1]).toMatchObject({
      mode: 'cutting_v2',
      autoSync: true,
      rows: [expect.objectContaining({ w: 18.5 })],
    })
  })
})

describe('production message Demo UI', () => {
  beforeEach(() => { localStorage.clear(); HTMLElement.prototype.scrollIntoView ??= vi.fn() })
  afterEach(() => { vi.restoreAllMocks() })

  it('reads and saves a database binding when the operation is available', async () => {
    vi.spyOn(operationAvailability, 'isOperationAvailable').mockReturnValue(true)
    history.replaceState({}, '', '?route=production-message')
    const container = document.createElement('div')
    document.body.append(container)
    invoke.mockReset().mockImplementation((operation: string) => operation === 'production.getBindings'
      ? Promise.resolve({
        configured: true,
        catalogStatus: 'live',
        cutting: { bound: false, name: '', path: '' },
        towerDaily: { bound: false, name: '', path: '' },
        projectMaster: { bound: false, tableId: '', name: '' },
        tables: [
          { tableId: 'cutting', name: '下料数据库', baseId: 'bse1', baseName: '生产管理', path: '生产管理/下料数据库' },
          { tableId: 'proj', name: '项目', baseId: 'bse1', baseName: '生产管理', path: '生产管理/项目' },
        ],
        usesBusinessSections: false,
        businessSections: [],
        sources: [],
        selected: {},
      })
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
    expect(route?.querySelector('[aria-label="原始消息录入区"]')).toBeTruthy()
    expect(route?.querySelector('[aria-label="结构化核对表"]')).toBeTruthy()
    const configButton = container.querySelector<HTMLButtonElement>('button[aria-label="配置"]')!
    expect(configButton.getAttribute('aria-haspopup')).toBe('dialog')
    expect(configButton.disabled).toBe(false)
    expect(container.querySelector<HTMLTextAreaElement>('textarea[data-slot="textarea"][aria-label="原始消息"]')?.value).toBe('')
    expect(invoke).toHaveBeenCalledWith('production.getBindings')

    await act(async () => { configButton.click() })
    async function choose(label: string, value: string) {
      const trigger = document.querySelector<HTMLButtonElement>(`[role="dialog"] [role="combobox"][aria-label="${label}"]`)!
      await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
      await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent?.startsWith(value))!.click() })
    }
    await choose('目标数据表（下料）', '下料数据库')
    const save = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === '保存绑定')!
    expect(save.disabled).toBe(false)
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('当前版本暂不支持在此保存绑定')
    await act(async () => { save.click(); await Promise.resolve() })
    expect(invoke).toHaveBeenCalledWith('production.saveBindings', {
      cutting: 'cutting',
    }, 120000)

    await act(async () => { root.unmount() })
    container.remove()
  })

  it('allows choosing databases but blocks saving when the operation is unavailable', async () => {
    vi.spyOn(operationAvailability, 'isOperationAvailable').mockReturnValue(false)
    history.replaceState({}, '', '?route=production-message')
    const container = document.createElement('div')
    document.body.append(container)
    invoke.mockReset().mockImplementation((operation: string) => operation === 'production.getBindings'
      ? Promise.resolve({
        configured: true,
        catalogStatus: 'live',
        cutting: { bound: false, name: '', path: '' },
        towerDaily: { bound: false, name: '', path: '' },
        usesBusinessSections: false,
        businessSections: [],
        sources: [{ id: 'local', name: '本地生产表', path: '本地生产表', businessSection: '' }],
        selected: {},
      })
      : Promise.resolve({}))
    const { App } = await import('./App')
    const root = createRoot(container)
    await act(async () => { root.render(<App />) })
    await act(async () => { await vi.dynamicImportSettled() })
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="配置"]')!.click() })

    expect(document.querySelectorAll('.pm-config-dialog [data-slot="select-trigger"]')).toHaveLength(1)
    const cutting = document.querySelector<HTMLButtonElement>('[role="dialog"] [aria-label="目标数据表（下料）"]')!
    await act(async () => { cutting.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(document.body.textContent).toContain('本地生产表')
    await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent === '本地生产表')!.click() })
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
    vi.doMock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), getFeishuWsState: (() => { const state = { status: 'unconfigured' as const }; return () => state })(), subscribeFeishuWsState: () => () => {}, requestFeishuWsState: vi.fn(), startFeishuReceiveIdCapture: vi.fn(), cancelFeishuReceiveIdCapture: vi.fn(), subscribeFeishuCapture: () => () => {}, restartApplication: vi.fn() }))
  })

  it('renders daily weld as a React route with the shared sidebar selected', async () => {
    const invoke = vi.fn()
    const notifyReady = vi.fn()
    vi.resetModules()
    vi.doMock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), getFeishuWsState: (() => { const state = { status: 'unconfigured' as const }; return () => state })(), subscribeFeishuWsState: () => () => {}, requestFeishuWsState: vi.fn(), startFeishuReceiveIdCapture: vi.fn(), cancelFeishuReceiveIdCapture: vi.fn(), subscribeFeishuCapture: () => () => {}, restartApplication: vi.fn() }))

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
    vi.doMock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), getFeishuWsState: (() => { const state = { status: 'unconfigured' as const }; return () => state })(), subscribeFeishuWsState: () => () => {}, requestFeishuWsState: vi.fn(), startFeishuReceiveIdCapture: vi.fn(), cancelFeishuReceiveIdCapture: vi.fn(), subscribeFeishuCapture: () => () => {}, restartApplication: vi.fn() }))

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

  it('opens the settings first-level page from the sidebar footer without a dialog', async () => {
    const invoke = vi.fn()
    const notifyReady = vi.fn()
    vi.resetModules()
    vi.doMock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), getFeishuWsState: (() => { const state = { status: 'unconfigured' as const }; return () => state })(), subscribeFeishuWsState: () => () => {}, requestFeishuWsState: vi.fn(), startFeishuReceiveIdCapture: vi.fn(), cancelFeishuReceiveIdCapture: vi.fn(), subscribeFeishuCapture: () => () => {}, restartApplication: vi.fn() }))

    history.replaceState({}, '', '?route=navigation:production-message&loadId=settings-page')
    const container = document.createElement('div')
    document.body.append(container)
    invoke.mockReset().mockImplementation((operation: string) => {
      if (operation === 'settings.open') return Promise.resolve(settingsState)
      return Promise.resolve({})
    })
    const { App } = await import('./App')
    const root = createRoot(container)
    await act(async () => { root.render(<App />) })
    await act(async () => { await vi.dynamicImportSettled() })

    const settings = container.querySelector<HTMLButtonElement>('.sidebar-bottom button[aria-label="设置"]')!
    await act(async () => { settings.click(); await Promise.resolve() })
    await act(async () => { await vi.dynamicImportSettled() })

    const params = new URLSearchParams(window.location.search)
    expect(params.get('route')).toBe('settings')
    expect(params.get('loadId')).toBe('settings-page')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelector('[data-page-route="settings"] h1')?.textContent).toBe('设置')
    expect(container.querySelector('.sidebar-bottom button[aria-label="设置"]')?.getAttribute('data-active')).toBe('true')
    expect(container.querySelector('[data-sidebar="content"] [aria-current="page"]')).toBeNull()
    expect(invoke).toHaveBeenCalledWith('settings.open')
    expect(invoke.mock.calls.some(([operation]) => operation === 'app.navigateNative' || operation === 'settings.close')).toBe(false)

    await act(async () => { root.unmount() })
    container.remove()
  })

  it('[nav-switch] navigates to settings and back through the shell history without host navigation', async () => {
    const invoke = vi.fn()
    const notifyReady = vi.fn()
    vi.resetModules()
    vi.doMock('../bridge/index', () => ({ invoke, notifyReady, notifyTheme: vi.fn(), getServiceState: (() => { const state = { state: 'Ready' as const }; return () => state })(), subscribeServiceState: () => () => {}, requestServiceState: vi.fn(), getFeishuWsState: (() => { const state = { status: 'unconfigured' as const }; return () => state })(), subscribeFeishuWsState: () => () => {}, requestFeishuWsState: vi.fn(), startFeishuReceiveIdCapture: vi.fn(), cancelFeishuReceiveIdCapture: vi.fn(), subscribeFeishuCapture: () => () => {}, restartApplication: vi.fn() }))
    invoke.mockImplementation((operation: string) => Promise.resolve(operation === 'settings.open' ? settingsState : {}))
    history.replaceState({}, '', '?route=navigation:production-message&loadId=first')
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      const { App } = await import('./App')
      await act(async () => { root.render(<App />) })
      const settings = container.querySelector<HTMLButtonElement>('.sidebar-bottom button[aria-label="设置"]')!
      const back = () => container.querySelector<HTMLButtonElement>('[data-slot="history-back"]')!
      const forward = () => container.querySelector<HTMLButtonElement>('[data-slot="history-forward"]')!
      expect(back().disabled).toBe(true)
      await act(async () => { settings.click() })
      expect(new URLSearchParams(window.location.search).get('route')).toBe('settings')
      // Clicking the already-current page does not add history entries.
      await act(async () => { settings.click() })
      expect(back().disabled).toBe(false)
      await act(async () => { back().click(); await vi.dynamicImportSettled() })
      expect(new URLSearchParams(window.location.search).get('route')).toBe('production-message')
      expect(back().disabled).toBe(true)
      expect(forward().disabled).toBe(false)
      await act(async () => { forward().click(); await vi.dynamicImportSettled() })
      expect(new URLSearchParams(window.location.search).get('route')).toBe('settings')
      expect(new URLSearchParams(window.location.search).get('loadId')).toBe('first')
      expect(invoke.mock.calls.filter(([operation]) => operation === 'app.navigateNative')).toEqual([])
    } finally {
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
