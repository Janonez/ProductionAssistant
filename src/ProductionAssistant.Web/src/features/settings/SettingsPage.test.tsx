import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThemeProvider } from '../../components/layout/ThemeProvider'
import { ThemeSwitch } from '../../components/layout/ThemeSwitch'
import { SettingsPage } from './SettingsPage'
import { resetGlobalConnectionsStore, type SettingsStateSnapshot } from './useGlobalConnections'

import type { FeishuCaptureEvent, FeishuWsState } from '../../bridge/index'

const {
  invoke,
  notifyTheme,
  getFeishuWsState,
  subscribeFeishuWsState,
  requestFeishuWsState,
  startFeishuReceiveIdCapture,
  cancelFeishuReceiveIdCapture,
  subscribeFeishuCapture,
  wsListeners,
  setMockFeishuWsState,
  emitMockFeishuCapture,
} = vi.hoisted(() => {
  let wsState: FeishuWsState = { status: 'connected', message: '长连接在线' }
  const listeners = new Set<() => void>()
  const captureListeners = new Set<(evt: FeishuCaptureEvent) => void>()
  return {
    invoke: vi.fn(),
    notifyTheme: vi.fn(),
    getFeishuWsState: vi.fn(() => wsState),
    subscribeFeishuWsState: vi.fn((listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }),
    requestFeishuWsState: vi.fn(),
    startFeishuReceiveIdCapture: vi.fn(),
    cancelFeishuReceiveIdCapture: vi.fn(),
    subscribeFeishuCapture: vi.fn((listener: (evt: FeishuCaptureEvent) => void) => {
      captureListeners.add(listener)
      return () => captureListeners.delete(listener)
    }),
    wsListeners: listeners,
    setMockFeishuWsState: (next: FeishuWsState) => {
      wsState = next
      for (const listener of [...listeners]) listener()
    },
    emitMockFeishuCapture: (evt: FeishuCaptureEvent) => {
      for (const listener of [...captureListeners]) listener(evt)
    },
  }
})

vi.mock('../../bridge/index', () => ({
  invoke,
  notifyTheme,
  getFeishuWsState,
  subscribeFeishuWsState,
  requestFeishuWsState,
  startFeishuReceiveIdCapture,
  cancelFeishuReceiveIdCapture,
  subscribeFeishuCapture,
}))

const baseSettings = (): SettingsStateSnapshot => ({
  notion: {
    provider: 'Teable',
    serverUrl: 'https://app.teable.cn',
    configured: true,
    rootPageId: '',
    dataSourceCount: 3,
    lastSyncedAt: '2026-12-10 08:30',
    sources: [],
  },
  notification: {
    enabled: true,
    appId: 'cli_test_app',
    hasAppSecret: true,
    receiveId: 'oc_test_chat',
    receiveIdType: 'chat_id',
    channelName: '生产管理群',
    connected: true,
    status: '连接正常',
    checkedAt: '2026-12-10 08:35',
    rules: [
      { eventType: 'GROUP_SUBMISSION_MISSED_RUN', name: '集团填报未按时运行', enabled: true, level: 'warning' },
      { eventType: 'GROUP_SUBMISSION_FETCH_FAILED', name: '集团填报取数失败', enabled: true, level: 'error' },
      { eventType: 'GROUP_SUBMISSION_PARTIAL', name: '集团填报部分完成', enabled: true, level: 'warning' },
      { eventType: 'GROUP_SUBMISSION_UNCERTAIN', name: '集团填报结果不确定', enabled: true, level: 'warning' },
      { eventType: 'WECHAT_DOC_LOGIN_REQUIRED', name: '需要重新登录', enabled: true, level: 'error' },
      { eventType: 'WELD_MONTH_NOT_DECOMPOSED', name: '焊接数据未分解', enabled: true, level: 'warning' },
      { eventType: 'TASK_SUCCEEDED', name: '任务执行成功', enabled: false, level: 'info' },
    ],
  },
  version: '1.8.1',
})

let container: HTMLDivElement
let root: Root
let currentSettings: SettingsStateSnapshot

const button = (text: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find(el => el.textContent?.trim() === text)!

const setInput = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const mount = async (search = '?route=settings') => {
  window.history.replaceState(null, '', search)
  await act(async () => {
    root.render(
      <ThemeProvider>
        <ThemeSwitch />
        <SettingsPage search={search} />
      </ThemeProvider>,
    )
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  localStorage.clear()
  resetGlobalConnectionsStore()
  wsListeners.clear()
  startFeishuReceiveIdCapture.mockReset()
  cancelFeishuReceiveIdCapture.mockReset()
  setMockFeishuWsState({ status: 'connected', message: '长连接在线' })
  currentSettings = baseSettings()
  Element.prototype.scrollIntoView = vi.fn()
  invoke.mockReset().mockImplementation(async (operation: string, payload?: Record<string, unknown>) => {
    if (operation === 'settings.open') return structuredClone(currentSettings)
    if (operation === 'settings.tencentSessionStatus') {
      return { state: 'closed', browserOpen: false, authentication: 'unknown', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '' }
    }
    if (operation === 'report.getState') {
      return { reportUrl: 'https://fr.internal.local', username: 'alice', authenticated: true, credentialsConfigured: true, hasPassword: true, passwordConfigured: true }
    }
    if (operation === 'data.testConnection') {
      return { succeeded: true, message: 'Teable 连接测试成功', namespaceCount: 2 }
    }
    if (operation === 'settings.saveConnection') {
      if (payload?.clear) {
        currentSettings = { ...currentSettings, notion: { ...currentSettings.notion, serverUrl: '', configured: false, dataSourceCount: 0, lastSyncedAt: '' } }
        return { state: structuredClone(currentSettings), message: '已清空 Teable 本地凭据。' }
      }
      currentSettings = { ...currentSettings, notion: { ...currentSettings.notion, serverUrl: String(payload?.serverUrl ?? ''), configured: true } }
      return { state: structuredClone(currentSettings), message: '连接已保存' }
    }
    if (operation === 'settings.saveNotification') {
      currentSettings = {
        ...currentSettings,
        notification: {
          ...currentSettings.notification,
          enabled: Boolean(payload?.enabled),
          channelName: String(payload?.channelName || '生产管理群'),
        },
      }
      return { state: structuredClone(currentSettings), message: '通知设置已保存' }
    }
    if (operation === 'settings.saveNotificationRules') {
      currentSettings = {
        ...currentSettings,
        notification: { ...currentSettings.notification, rules: (payload?.rules as SettingsStateSnapshot['notification']['rules']) ?? [] },
      }
      return { state: structuredClone(currentSettings), message: '通知规则已保存' }
    }
    if (operation === 'report.saveConfig') {
      if (payload?.clearSession) return { reportUrl: 'https://fr.internal.local', username: 'alice', authenticated: false, credentialsConfigured: true, hasPassword: true, passwordConfigured: true }
      return {
        reportUrl: String(payload?.reportUrl ?? ''),
        username: String(payload?.username ?? 'alice'),
        authenticated: false,
        credentialsConfigured: true,
        hasPassword: true,
        passwordConfigured: true,
      }
    }
    if (operation === 'report.authenticate') {
      return { authenticated: true }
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('SettingsPage', () => {
  it('enforces whole-page single-open accordion exclusivity and retains drafts across collapse', async () => {
    await mount('?route=settings&open=teable')
    const teableItem = container.querySelector<HTMLElement>('[data-settings-item="teable"]')!
    const feishuItem = container.querySelector<HTMLElement>('[data-settings-item="feishu"]')!
    expect(teableItem.getAttribute('data-state')).toBe('open')
    expect(feishuItem.getAttribute('data-state')).toBe('closed')
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    expect(document.activeElement).toBe(teableItem.querySelector('[data-slot="accordion-trigger"]'))

    // Edit Teable draft URL & check Primary button state
    const urlInput = container.querySelector<HTMLInputElement>('input[aria-label="实例地址"]')!
    const saveTeableBtn = button('保存并连接', container)
    expect(saveTeableBtn.disabled).toBe(true)
    await setInput(urlInput, 'https://draft.teable.cn///')
    await act(async () => { urlInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    expect(urlInput.value).toBe('https://draft.teable.cn')
    expect(saveTeableBtn.disabled).toBe(false)

    // Expanding Feishu automatically collapses Teable while preserving the Teable draft
    await act(async () => { feishuItem.querySelector<HTMLButtonElement>('[data-slot="accordion-trigger"]')!.click() })
    expect(feishuItem.getAttribute('data-state')).toBe('open')
    expect(teableItem.getAttribute('data-state')).toBe('closed')

    await act(async () => { teableItem.querySelector<HTMLButtonElement>('[data-slot="accordion-trigger"]')!.click() })
    expect(teableItem.getAttribute('data-state')).toBe('open')
    expect(container.querySelector<HTMLInputElement>('input[aria-label="实例地址"]')!.value).toBe('https://draft.teable.cn')
  })

  it('masks credentials without plaintext backfill, supports test-before-save, and clears credentials', async () => {
    await mount('?route=settings&open=teable')
    const tokenInput = container.querySelector<HTMLInputElement>('input[aria-label="API 令牌"]')!
    expect(tokenInput.value).toBe('••••••••••••')
    const selectSpy = vi.spyOn(tokenInput, 'select')
    await act(async () => { tokenInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
    expect(selectSpy).toHaveBeenCalled()

    // Test connection sends draft URL and empty token when mask is untouched
    const urlInput = container.querySelector<HTMLInputElement>('input[aria-label="实例地址"]')!
    await setInput(urlInput, 'https://next.teable.cn')
    await act(async () => { button('测试连接', container).click() })
    expect(invoke).toHaveBeenCalledWith('data.testConnection', { serverUrl: 'https://next.teable.cn', token: '', tokenChanged: false }, 60000)
    expect(container.textContent).toContain('Teable 连接测试成功')

    // Save connection sends draft URL and empty token
    await act(async () => { button('保存并连接', container).click() })
    expect(invoke).toHaveBeenCalledWith('settings.saveConnection', { serverUrl: 'https://next.teable.cn', token: '', rootPageId: '' }, 60000)

    // Clear credentials calls clear: true
    await act(async () => { button('清空凭据', container).click() })
    expect(invoke).toHaveBeenCalledWith('settings.saveConnection', { clear: true }, 60000)
    expect(urlInput.value).toBe('')
  })

  it('auto-expands on connection failure with collapsed technical details', async () => {
    invoke.mockImplementation(async (operation: string) => {
      if (operation === 'settings.open') return structuredClone(currentSettings)
      if (operation === 'settings.tencentSessionStatus') {
        return { state: 'closed', browserOpen: false, authentication: 'unknown', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '' }
      }
      if (operation === 'report.getState') return { reportUrl: 'https://fr.internal.local', authenticated: false, credentialsConfigured: true }
      if (operation === 'data.testConnection') return { succeeded: false, message: 'HTTP 401 Unauthorized', namespaceCount: 0 }
      return {}
    })

    await mount('?route=settings&open=teable')
    await act(async () => { button('测试连接', container).click() })

    const teableItem = container.querySelector<HTMLElement>('[data-settings-item="teable"]')!
    expect(teableItem.getAttribute('data-state')).toBe('open')
    const alert = teableItem.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('连接 Teable 失败')
    const details = alert.querySelector('details')!
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')?.textContent).toBe('查看技术详情')
    expect(details.textContent).toContain('HTTP 401 Unauthorized')
  })

  it('saves notification rules immediately on Switch toggle with no bottom save button', async () => {
    await mount('?route=settings&open=rules')
    const rulesItem = container.querySelector<HTMLElement>('[data-settings-item="rules"]')!
    expect(rulesItem.textContent).toContain('已启用 6 / 7 条')
    expect(rulesItem.textContent).toContain('集团填报未按时运行')
    expect(rulesItem.textContent).toContain('集团填报取数失败')
    expect(rulesItem.textContent).toContain('集团填报部分完成')
    expect(rulesItem.textContent).toContain('集团填报结果不确定')
    expect(rulesItem.textContent).toContain('需要重新登录')
    expect(rulesItem.textContent).toContain('焊接数据未分解')
    expect(rulesItem.textContent).not.toContain('钉钉')
    expect([...rulesItem.querySelectorAll('button')].some(b => b.textContent?.includes('保存'))).toBe(false)

    const targetSwitch = rulesItem.querySelector<HTMLButtonElement>('[role="switch"][aria-label="通知规则：任务执行成功"]')!
    await act(async () => { targetSwitch.click() })
    expect(invoke).toHaveBeenCalledWith('settings.saveNotificationRules', {
      rules: expect.arrayContaining([
        expect.objectContaining({ eventType: 'TASK_SUCCEEDED', enabled: true }),
      ]),
    })
  })

  it('renders Feishu robot configuration, 4-state WS indicator, mask behavior, shutdown notice, and auto-expands on disconnect', async () => {
    await mount('?route=settings&open=feishu')
    const feishuItem = container.querySelector<HTMLElement>('[data-settings-item="feishu"]')!
    expect(container.textContent).not.toContain('钉钉')
    expect(feishuItem.textContent).toContain('飞书企业自建应用')
    expect(feishuItem.textContent).toContain('长连接在线')
    expect(feishuItem.textContent).toContain('电脑关机时发不出告警')

    const appSecretInput = feishuItem.querySelector<HTMLInputElement>('input[aria-label="App Secret"]')!
    expect(appSecretInput.value).toBe('••••••••••••')
    const selectSpy = vi.spyOn(appSecretInput, 'select')
    await act(async () => { appSecretInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
    expect(selectSpy).toHaveBeenCalled()

    // Modify App ID without touching masked App Secret -> saves empty appSecret so backend keeps DPAPI secret
    const appIdInput = feishuItem.querySelector<HTMLInputElement>('input[aria-label="App ID"]')!
    await setInput(appIdInput, 'cli_updated')
    await act(async () => { button('保存设置', feishuItem).click() })
    expect(invoke).toHaveBeenCalledWith(
      'settings.saveNotification',
      expect.objectContaining({
        appId: 'cli_updated',
        appSecret: '',
      }),
      60000,
    )

    // Test connecting / unconfigured / disconnected transitions
    await act(async () => { setMockFeishuWsState({ status: 'connecting', message: '正在连接…' }) })
    expect(feishuItem.textContent).toContain('正在连接…')

    await act(async () => { setMockFeishuWsState({ status: 'unconfigured', message: '未配置' }) })
    expect(feishuItem.textContent).toContain('未配置')

    // Collapse first, then transition to disconnected -> must auto-expand and show inline error
    await act(async () => { feishuItem.querySelector<HTMLButtonElement>('[data-slot="accordion-trigger"]')!.click() })
    expect(feishuItem.getAttribute('data-state')).toBe('closed')
    await act(async () => {
      setMockFeishuWsState({ status: 'disconnected', message: '长连接已断开：鉴权失败', detail: 'code=99991663' })
    })
    expect(feishuItem.getAttribute('data-state')).toBe('open')
    expect(feishuItem.textContent).toContain('长连接已断开')
    const alert = feishuItem.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('长连接已断开：鉴权失败')
    expect(alert.querySelector('details')?.textContent).toContain('code=99991663')
  })

  it('supports auto-capturing Feishu receiveId via incoming message with offline guard, cancel, timeout, and collapse reset', async () => {
    setMockFeishuWsState({ status: 'unconfigured', message: '未配置' })
    await mount('?route=settings&open=feishu')
    const feishuItem = container.querySelector<HTMLElement>('[data-settings-item="feishu"]')!

    // 1. Offline / unconfigured: button disabled with hint
    const disabledBtn = button('发消息自动获取', feishuItem)
    expect(disabledBtn.disabled).toBe(true)
    expect(feishuItem.textContent).toContain('请先保存 App ID 和 App Secret 并等待长连接在线后再自动获取')

    // 2. Online: click starts waiting state, capture fills receiveId & type and enables primary Save button
    await act(async () => { setMockFeishuWsState({ status: 'connected', message: '长连接在线' }) })
    const captureBtn = button('发消息自动获取', feishuItem)
    expect(captureBtn.disabled).toBe(false)
    await act(async () => { captureBtn.click() })
    expect(startFeishuReceiveIdCapture).toHaveBeenCalledTimes(1)
    expect(feishuItem.textContent).toContain('请在飞书给机器人发一条消息…')
    expect(button('取消', feishuItem)).toBeDefined()

    await act(async () => {
      emitMockFeishuCapture({ status: 'captured', receiveId: 'ou_captured_99', receiveIdType: 'open_id' })
    })
    const receiveIdInput = feishuItem.querySelector<HTMLInputElement>('input[aria-label="接收目标 ID"]')!
    expect(receiveIdInput.value).toBe('ou_captured_99')
    const saveBtn = button('保存设置', feishuItem)
    expect(saveBtn.disabled).toBe(false)
    expect(saveBtn.className).not.toContain('bg-surface-control')

    // 3. Cancel resets waiting state
    await act(async () => { button('发消息自动获取', feishuItem).click() })
    await act(async () => { button('取消', feishuItem).click() })
    expect(cancelFeishuReceiveIdCapture).toHaveBeenCalled()
    expect(feishuItem.textContent).not.toContain('请在飞书给机器人发一条消息…')

    // 4. Timeout resets waiting state
    await act(async () => { button('发消息自动获取', feishuItem).click() })
    await act(async () => { emitMockFeishuCapture({ status: 'timeout', message: '等待消息超时，请重试。' }) })
    expect(feishuItem.textContent).toContain('等待消息超时，请重试。')
    expect(button('发消息自动获取', feishuItem)).toBeDefined()

    // 5. Collapsing accordion while waiting cancels capture
    await act(async () => { button('发消息自动获取', feishuItem).click() })
    const cancelCountBeforeCollapse = cancelFeishuReceiveIdCapture.mock.calls.length
    await act(async () => { feishuItem.querySelector<HTMLButtonElement>('[data-slot="accordion-trigger"]')!.click() })
    expect(cancelFeishuReceiveIdCapture.mock.calls.length).toBeGreaterThan(cancelCountBeforeCollapse)
  })

  it('handles Tencent QR login inline waiting and cancel rollback using settings.tencentSession* operations', async () => {
    await mount('?route=settings&open=tencent')
    expect(invoke).toHaveBeenCalledWith('settings.tencentSessionStatus', {}, 15000)

    await act(async () => { button('重新扫码登录', container).click() })
    expect(container.textContent).toContain('等待扫码登录…')
    expect(invoke).toHaveBeenCalledWith('settings.tencentSessionLoginBegin', expect.objectContaining({ documentUrl: 'https://docs.qq.com/' }), 35000)
    expect(invoke.mock.calls.some(([op]) => /^tencentSheet\.session(Status|Verify|Clear|LoginBegin|LoginStatus|LoginCancel)\b/.test(op))).toBe(false)

    // Cancel rolls back inline waiting state without leaving dialog stuck
    await act(async () => { button('取消', container).click() })
    expect(invoke).toHaveBeenCalledWith('settings.tencentSessionLoginCancel', { documentUrl: 'https://docs.qq.com/' }, 15000)
    expect(container.textContent).not.toContain('等待扫码登录…')
  })

  it('syncs Appearance segmented Tabs bidirectionally with ThemeSwitch and renders About rows', async () => {
    await mount('?route=settings')
    const darkTab = [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find(el => el.textContent === '深色')!
    await act(async () => {
      darkTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      darkTab.click()
    })
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    const aboutSection = container.querySelector('section[aria-label="关于"]')!
    expect(aboutSection.textContent).toContain('1.8.1')
    expect(aboutSection.textContent).toContain('Electron + .NET Sidecar')
    expect(aboutSection.textContent).toContain('React + TypeScript')
    expect(aboutSection.textContent).toContain('Windows 当前用户加密')
  })

  it('manages intranet credentials with masked password, focus-select, draft retention, and auth error details', async () => {
    await mount('?route=settings&open=intranet')
    const intranetItem = container.querySelector<HTMLElement>('[data-settings-item="intranet"]')!
    const urlInput = intranetItem.querySelector<HTMLInputElement>('input[aria-label="内网基地址"]')!
    const userInput = intranetItem.querySelector<HTMLInputElement>('input[aria-label="账号"]')!
    const passInput = intranetItem.querySelector<HTMLInputElement>('input[aria-label="密码"]')!
    const saveBtn = button('测试并保存', intranetItem)

    expect(urlInput.value).toBe('https://fr.internal.local')
    expect(userInput.value).toBe('alice')
    expect(passInput.value).toBe('••••••••••••')
    expect(intranetItem.textContent).toContain('使用 Windows 当前用户加密保存')
    expect(intranetItem.textContent).toContain('会话状态')
    expect(saveBtn.className).toContain('bg-surface-control')

    const selectSpy = vi.spyOn(passInput, 'select')
    await act(async () => { passInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
    expect(selectSpy).toHaveBeenCalled()

    // Modify only URL and username (keep masked password untouched) -> dirty activates primary style, draft survives collapse
    await setInput(urlInput, 'https://fr.next.local///')
    await act(async () => { urlInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    expect(urlInput.value).toBe('https://fr.next.local')
    await setInput(userInput, 'bob')
    expect(saveBtn.className).not.toContain('bg-surface-control')

    const teableItem = container.querySelector<HTMLElement>('[data-settings-item="teable"]')!
    await act(async () => { teableItem.querySelector<HTMLButtonElement>('[data-slot="accordion-trigger"]')!.click() })
    expect(intranetItem.getAttribute('data-state')).toBe('closed')
    await act(async () => { intranetItem.querySelector<HTMLButtonElement>('[data-slot="accordion-trigger"]')!.click() })
    expect(container.querySelector<HTMLInputElement>('input[aria-label="内网基地址"]')!.value).toBe('https://fr.next.local')
    expect(container.querySelector<HTMLInputElement>('input[aria-label="账号"]')!.value).toBe('bob')

    await act(async () => { saveBtn.click() })
    expect(invoke).toHaveBeenCalledWith('report.saveConfig', {
      connectionOnly: true,
      reportUrl: 'https://fr.next.local',
      username: 'bob',
    })
    const saveCall = invoke.mock.calls.find(([op]) => op === 'report.saveConfig')!
    expect(saveCall[1]).not.toHaveProperty('password')
    expect(invoke).toHaveBeenCalledWith('report.authenticate', undefined, 600000)

    // Modify password -> submits new password; authenticate failure shows inline error with collapsed details
    invoke.mockImplementation(async (operation: string, payload?: Record<string, unknown>) => {
      if (operation === 'settings.open') return structuredClone(currentSettings)
      if (operation === 'settings.tencentSessionStatus') {
        return { state: 'closed', browserOpen: false, authentication: 'unknown', documentAccess: 'unknown', editPermission: 'unknown', verifiedAt: null, message: '' }
      }
      if (operation === 'report.getState') {
        return { reportUrl: 'https://fr.next.local', username: 'bob', authenticated: false, credentialsConfigured: true, hasPassword: true }
      }
      if (operation === 'report.saveConfig') {
        return { reportUrl: String(payload?.reportUrl ?? ''), username: String(payload?.username ?? ''), authenticated: false, credentialsConfigured: true, hasPassword: true }
      }
      if (operation === 'report.authenticate') {
        throw new Error('HTTP 401 Invalid credentials')
      }
      return {}
    })

    await setInput(
      container.querySelector<HTMLInputElement>('[data-settings-item="intranet"] input[aria-label="密码"]')!,
      'NewSecret!2026',
    )
    await act(async () => {
      button('测试并保存', container.querySelector<HTMLElement>('[data-settings-item="intranet"]')!).click()
    })
    expect(invoke).toHaveBeenCalledWith('report.saveConfig', {
      connectionOnly: true,
      reportUrl: 'https://fr.internal.local',
      username: 'alice',
      password: 'NewSecret!2026',
    })
    const alert = intranetItem.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('无法连接或验证内网系统')
    const details = alert.querySelector('details')!
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')?.textContent).toBe('查看技术详情')
    expect(details.textContent).toContain('HTTP 401 Invalid credentials')
  })

  it('shows neutral loading state and hides unconfigured/去配置 until report.getState and settings.open resolve', async () => {
    let resolveSettings!: (value: SettingsStateSnapshot) => void
    let resolveReport!: (value: Record<string, unknown>) => void

    invoke.mockImplementation((operation: string) => {
      if (operation === 'settings.open') {
        return new Promise<SettingsStateSnapshot>(resolve => {
          resolveSettings = resolve
        })
      }
      if (operation === 'report.getState') {
        return new Promise<Record<string, unknown>>(resolve => {
          resolveReport = resolve
        })
      }
      if (operation === 'settings.tencentSessionStatus') {
        return Promise.resolve({
          state: 'closed',
          browserOpen: false,
          authentication: 'unknown',
          documentAccess: 'unknown',
          editPermission: 'unknown',
          verifiedAt: null,
          message: '',
        })
      }
      return Promise.resolve({})
    })

    await mount()

    const intranetRow = container.querySelector<HTMLElement>('[data-settings-item="intranet"]')!
    const teableRow = container.querySelector<HTMLElement>('[data-settings-item="teable"]')!
    expect(intranetRow.textContent).toContain('正在读取配置…')
    expect(teableRow.textContent).toContain('正在读取配置…')
    expect(intranetRow.textContent).not.toContain('未配置')
    expect(teableRow.textContent).not.toContain('未配置')
    expect(button('去配置', intranetRow)).toBeUndefined()
    expect(button('去配置', teableRow)).toBeUndefined()

    await act(async () => {
      resolveSettings(structuredClone(currentSettings))
      resolveReport({
        reportUrl: 'https://fr.internal.local',
        username: 'alice',
        authenticated: true,
        credentialsConfigured: true,
        hasPassword: true,
        passwordConfigured: true,
      })
    })

    expect(intranetRow.textContent).toContain('https://fr.internal.local')
    expect(intranetRow.textContent).toContain('已连接')
    expect(intranetRow.textContent).not.toContain('正在读取配置…')
    expect(teableRow.textContent).toContain('https://app.teable.cn')
    expect(teableRow.textContent).toContain('已连接')
  })
})
