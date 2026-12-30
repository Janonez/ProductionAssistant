import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  GLOBAL_CONNECTION_MODULES,
  MODULE_DECLARED_CONNECTIONS,
  resetGlobalConnectionsStore,
  useGlobalConnections,
  type SettingsStateSnapshot,
} from './useGlobalConnections'
import { openSettingsRoute, navigateInDocument } from '../../routes/navigation'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../bridge/index', () => ({ invoke }))

const settingsPayload: SettingsStateSnapshot = {
  notion: {
    provider: 'Teable',
    serverUrl: 'https://app.teable.cn',
    configured: true,
    rootPageId: '',
    dataSourceCount: 4,
    lastSyncedAt: '2026-12-10 09:00',
    sources: [],
  },
  notification: {
    enabled: true,
    channelName: '生产管理群',
    appId: 'cli_test',
    hasAppSecret: true,
    receiveId: 'oc_test',
    receiveIdType: 'chat_id',
    connected: true,
    status: '连接正常',
    checkedAt: '2026-12-10 09:00',
    rules: [],
  },
  version: '1.8.1',
}

let container: HTMLDivElement
let root: Root

function Probe({ ids }: { ids?: ('tencent' | 'intranet' | 'teable')[] }) {
  const { connections, loading } = useGlobalConnections({ ids })
  return (
    <div data-loading={String(loading)}>
      <span data-id="tencent">{connections.tencent.status}:{connections.tencent.summary}</span>
      <span data-id="intranet">{connections.intranet.status}:{connections.intranet.summary}</span>
      <span data-id="teable">{connections.teable.status}:{connections.teable.summary}</span>
    </div>
  )
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  resetGlobalConnectionsStore()
  window.history.replaceState(null, '', '?route=production-message')
  invoke.mockReset().mockImplementation(async (operation: string) => {
    if (operation === 'settings.open') return settingsPayload
    if (operation === 'settings.tencentSessionStatus') {
      return { state: 'authenticated', browserOpen: true, authentication: 'authenticated', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: '2026-12-10 09:10', message: '已登录' }
    }
    if (operation === 'report.getState') {
      return { reportUrl: 'https://fr.internal.local', authenticated: true, credentialsConfigured: true }
    }
    return {}
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  resetGlobalConnectionsStore()
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useGlobalConnections', () => {
  it('derives GLOBAL_CONNECTION_MODULES from MODULE_DECLARED_CONNECTIONS', () => {
    expect(MODULE_DECLARED_CONNECTIONS['group-submission']).toBeUndefined()
    expect(MODULE_DECLARED_CONNECTIONS['daily-report:tencent_sheet_fill']).toEqual(['tencent', 'teable'])
    expect(GLOBAL_CONNECTION_MODULES.tencent.map(m => m.routeTag)).toEqual(['daily-report:tencent_sheet_fill'])
    expect(GLOBAL_CONNECTION_MODULES.intranet.map(m => m.routeTag)).toEqual(['production-message', 'report-center'])
    expect(GLOBAL_CONNECTION_MODULES.teable.map(m => m.routeTag)).toContain('daily-report:tencent_sheet_fill')
    expect(GLOBAL_CONNECTION_MODULES.teable.map(m => m.routeTag)).toContain('database-viewer')
  })

  it('uses settings.tencentSessionStatus, polls every 30s only when visible, refreshes on focus and return from settings', async () => {
    await act(async () => root.render(<Probe />))
    expect(container.querySelector('[data-id="tencent"]')?.textContent).toBe('ready:已登录 · 2026-12-10 09:10')
    expect(container.querySelector('[data-id="intranet"]')?.textContent).toBe('ready:已连接')
    expect(container.querySelector('[data-id="teable"]')?.textContent).toBe('ready:已连接 · 2026-12-10 09:00')
    expect(invoke.mock.calls.some(([op]) => op.startsWith('tencentSheet.session'))).toBe(false)
    expect(invoke).toHaveBeenCalledWith('settings.tencentSessionStatus', {}, 15000)

    const initialCalls = invoke.mock.calls.length

    // Hidden document skips polling tick
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
    expect(invoke.mock.calls.length).toBe(initialCalls)

    // Visible document triggers 30s polling
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
    expect(invoke.mock.calls.length).toBe(initialCalls + 3)

    // Window focus triggers refresh
    const afterPoll = invoke.mock.calls.length
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(invoke.mock.calls.length).toBe(afterPoll + 3)

    // Navigating into settings and back triggers immediate refresh on exit
    await act(async () => { openSettingsRoute({ item: 'tencent' }) })
    const beforeExit = invoke.mock.calls.length
    await act(async () => { navigateInDocument('production-message') })
    expect(invoke.mock.calls.length).toBe(beforeExit + 3)
  })

  it('scopes polling to requested connection ids', async () => {
    await act(async () => root.render(<Probe ids={['teable']} />))
    const ops = invoke.mock.calls.map(([op]) => op)
    expect(ops).toEqual(['settings.open'])
  })

  it('maps unavailable tencent status to error state', async () => {
    invoke.mockImplementation(async (operation: string) => {
      if (operation === 'settings.tencentSessionStatus') {
        return { state: 'unavailable', browserOpen: false, authentication: 'unknown', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '服务连接超时' }
      }
      if (operation === 'settings.open') return settingsPayload
      if (operation === 'report.getState') return {}
      return {}
    })

    await act(async () => root.render(<Probe />))
    expect(container.querySelector('[data-id="tencent"]')?.textContent).toBe('error:连接失败')
  })

  it('marks intranet as unconfigured when reportUrl is set without credentials', async () => {
    invoke.mockImplementation(async (operation: string) => {
      if (operation === 'settings.open') return settingsPayload
      if (operation === 'settings.tencentSessionStatus') {
        return { state: 'closed', browserOpen: false, authentication: 'unknown', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '' }
      }
      if (operation === 'report.getState') {
        return { reportUrl: 'https://fr.internal.local', authenticated: false, credentialsConfigured: false }
      }
      return {}
    })

    await act(async () => root.render(<Probe />))
    expect(container.querySelector('[data-id="intranet"]')?.textContent).toBe('unconfigured:未配置账号密码')
  })

  it('fetches missing intranet state when a full-scope consumer mounts after a scoped consumer', async () => {
    invoke.mockImplementation(async (operation: string) => {
      if (operation === 'settings.open') return settingsPayload
      if (operation === 'settings.tencentSessionStatus') {
        return { state: 'closed', browserOpen: false, authentication: 'unknown', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '' }
      }
      if (operation === 'report.getState') {
        return { reportUrl: 'https://fr.internal.local', authenticated: true, credentialsConfigured: true }
      }
      return {}
    })

    function ScopedProbe() {
      useGlobalConnections({ ids: ['tencent', 'teable'] })
      return null
    }

    await act(async () => root.render(<>
      <ScopedProbe />
    </>))
    expect(invoke).not.toHaveBeenCalledWith('report.getState')

    await act(async () => root.render(<>
      <ScopedProbe />
      <Probe />
    </>))
    expect(invoke).toHaveBeenCalledWith('report.getState')
    expect(container.querySelector('[data-id="intranet"]')?.textContent).toBe('ready:已连接')
  })

  it('surfaces error status when report.getState or settings.open rejects instead of falling back to unconfigured', async () => {
    invoke.mockImplementation(async (operation: string) => {
      if (operation === 'settings.open') throw new Error('settings failed')
      if (operation === 'report.getState') throw new Error('report failed')
      if (operation === 'settings.tencentSessionStatus') {
        return { state: 'closed', browserOpen: false, authentication: 'unknown', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '' }
      }
      return {}
    })

    await act(async () => root.render(<Probe />))
    expect(container.querySelector('[data-id="teable"]')?.textContent).toBe('error:连接失败')
    expect(container.querySelector('[data-id="intranet"]')?.textContent).toBe('error:连接失败')
  })

  it('fetches newly added ids when a consumer dynamically expands its subscribed ids', async () => {
    invoke.mockImplementation(async (operation: string) => {
      if (operation === 'settings.tencentSessionStatus') {
        return { state: 'closed', browserOpen: false, authentication: 'unknown', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '' }
      }
      if (operation === 'report.getState') {
        return { reportUrl: 'https://fr.internal.local', authenticated: true, credentialsConfigured: true }
      }
      return settingsPayload
    })

    function DynamicProbe({ ids }: { ids: ('tencent' | 'intranet' | 'teable')[] }) {
      const { connections } = useGlobalConnections({ ids })
      return <span data-id="intranet">{connections.intranet.status}:{connections.intranet.summary}</span>
    }

    await act(async () => root.render(<DynamicProbe ids={['tencent']} />))
    expect(invoke).not.toHaveBeenCalledWith('report.getState')

    await act(async () => root.render(<DynamicProbe ids={['tencent', 'intranet']} />))
    expect(invoke).toHaveBeenCalledWith('report.getState')
    expect(container.querySelector('[data-id="intranet"]')?.textContent).toBe('ready:已连接')
  })
})
