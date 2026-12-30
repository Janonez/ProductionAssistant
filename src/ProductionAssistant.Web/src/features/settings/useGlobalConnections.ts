import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useLocalData, type LocalData } from '../../app/LocalData'
import { invoke } from '../../bridge/index'
import { subscribeRoute } from '../../routes/navigation'
import {
  MODULE_CONNECTIONS,
  SIDEBAR_MODULES,
  navigationKey,
  type GlobalConnectionId,
} from '../../routes/routeTable'
import type { ReportCenterState } from '../../lib/types'
import type { TencentSessionStatus } from '../group-submission/DocumentConnectionItem'

export type { GlobalConnectionId }

export type GlobalConnectionStatus = 'loading' | 'unconfigured' | 'checking' | 'ready' | 'expired' | 'error'

export type GlobalConnectionModuleRef = {
  id: string
  label: string
  routeTag: string
}

export type GlobalConnectionError = {
  summary: string
  detail?: string
}

export type GlobalConnectionInfo = {
  id: GlobalConnectionId
  name: string
  endpoint: string
  status: GlobalConnectionStatus
  summary: string
  detail?: string
  verifiedAt?: string
  latencyMs?: number | null
  modules: GlobalConnectionModuleRef[]
}

export type SettingsStateSnapshot = {
  notion: {
    provider?: 'Notion' | 'Teable'
    serverUrl?: string
    configured: boolean
    rootPageId: string
    dataSourceCount: number
    lastSyncedAt: string
    sources: { id: string; name: string; path: string }[]
  }
  notification: {
    enabled: boolean
    appId: string
    hasAppSecret: boolean
    receiveId: string
    receiveIdType: 'chat_id' | 'open_id'
    channelName: string
    connected: boolean | null
    status: string
    checkedAt: string
    rules: { eventType: string; name: string; enabled: boolean; level: string }[]
  }
  version: string
}

function buildConnectionModules(id: GlobalConnectionId): GlobalConnectionModuleRef[] {
  return SIDEBAR_MODULES.flatMap(module => {
    const key = navigationKey(module)
    const declared = MODULE_CONNECTIONS[key]
    if (!declared?.includes(id)) return []
    return [{
      id: key,
      label: module.name,
      routeTag: key,
    }]
  })
}

export const GLOBAL_CONNECTION_MODULES: Record<GlobalConnectionId, GlobalConnectionModuleRef[]> = {
  tencent: buildConnectionModules('tencent'),
  intranet: buildConnectionModules('intranet'),
  teable: buildConnectionModules('teable'),
}

export const MODULE_DECLARED_CONNECTIONS = MODULE_CONNECTIONS

export function resolveTencentConnectionState(
  session: Partial<TencentSessionStatus> | null | undefined,
  checking = false,
  error?: GlobalConnectionError | null,
  loading = false,
): Pick<GlobalConnectionInfo, 'status' | 'summary' | 'detail' | 'verifiedAt'> {
  if (checking) return { status: 'checking', summary: '正在检测连接…' }
  if (error) return { status: 'error', summary: '连接失败', detail: error.detail || error.summary }
  if (!session) {
    if (loading) return { status: 'loading', summary: '正在读取配置…' }
    return { status: 'unconfigured', summary: '未配置' }
  }
  if (session.authentication === 'authenticated') {
    const timeText = session.verifiedAt || session.authenticationObservedAt || ''
    return {
      status: 'ready',
      summary: timeText ? `已登录 · ${timeText}` : '已登录',
      verifiedAt: timeText,
    }
  }
  if (session.authentication === 'required') {
    if (session.authenticationPreviouslyConfirmed) {
      return {
        status: 'expired',
        summary: '登录已过期，请重新扫码',
        detail: session.message || '会话已过期，请重新扫码登录。',
      }
    }
    return { status: 'unconfigured', summary: '未配置', detail: session.message }
  }
  if (session.state === 'unavailable') {
    return {
      status: 'error',
      summary: '连接失败',
      detail: session.message || '无法读取腾讯文档会话状态，请重试。',
    }
  }
  return { status: 'unconfigured', summary: '未配置' }
}

export function resolveTeableConnectionState(
  settings: SettingsStateSnapshot | null | undefined,
  checking = false,
  error?: GlobalConnectionError | null,
  latencyMs?: number | null,
  loading = false,
): Pick<GlobalConnectionInfo, 'status' | 'summary' | 'detail' | 'endpoint' | 'latencyMs'> {
  const endpoint = settings?.notion?.serverUrl?.trim() || ''
  if (checking) return { status: 'checking', summary: '正在检测连接…', endpoint, latencyMs }
  if (error) return { status: 'error', summary: '连接失败', detail: error.detail || error.summary, endpoint, latencyMs }
  if (!settings?.notion) {
    if (loading) return { status: 'loading', summary: '正在读取配置…', endpoint, latencyMs: null }
    return { status: 'unconfigured', summary: '未配置', endpoint, latencyMs: null }
  }
  if (!settings.notion.configured) {
    return { status: 'unconfigured', summary: '未配置', endpoint, latencyMs: null }
  }
  const parts = ['已连接']
  if (typeof latencyMs === 'number' && Number.isFinite(latencyMs)) {
    parts.push(`${Math.max(0, Math.round(latencyMs))} ms`)
  } else if (settings.notion.lastSyncedAt) {
    parts.push(settings.notion.lastSyncedAt)
  }
  return {
    status: 'ready',
    summary: parts.join(' · '),
    endpoint,
    latencyMs,
  }
}

export function resolveIntranetConnectionState(
  report: Partial<ReportCenterState> | null | undefined,
  checking = false,
  error?: GlobalConnectionError | null,
  loading = false,
): Pick<GlobalConnectionInfo, 'status' | 'summary' | 'detail' | 'endpoint'> {
  const endpoint = report?.reportUrl?.trim() || ''
  if (checking) return { status: 'checking', summary: '正在检测连接…', endpoint }
  if (error) return { status: 'error', summary: '连接失败', detail: error.detail || error.summary, endpoint }
  if (!report && loading) return { status: 'loading', summary: '正在读取配置…', endpoint }
  if (!endpoint) return { status: 'unconfigured', summary: '未配置', endpoint }
  if (report?.authenticated) {
    return { status: 'ready', summary: '已连接', endpoint }
  }
  if (report?.credentialsConfigured) {
    return { status: 'expired', summary: '会话未登录或已过期，请重新验证', endpoint }
  }
  return { status: 'unconfigured', summary: '未配置账号密码', endpoint }
}

// ---------------------------------------------------------------------------
// Shared store: the Settings page accordion rows and every module-side
// GlobalConnectionRefs read the same snapshot through useGlobalConnections().
// ---------------------------------------------------------------------------
type StoreSnapshot = {
  settingsState: SettingsStateSnapshot | null
  tencentSession: TencentSessionStatus | null
  reportState: Partial<ReportCenterState> | null
  loaded: Partial<Record<GlobalConnectionId, boolean>>
  loading: boolean
  checking: Partial<Record<GlobalConnectionId, boolean>>
  errors: Partial<Record<GlobalConnectionId, GlobalConnectionError | null>>
  teableLatencyMs: number | null
}

const ALL_CONNECTION_IDS: readonly GlobalConnectionId[] = ['tencent', 'intranet', 'teable']

const initialSnapshot = (): StoreSnapshot => ({
  settingsState: null,
  tencentSession: null,
  reportState: null,
  loaded: {},
  loading: true,
  checking: {},
  errors: {},
  teableLatencyMs: null,
})

const POLL_INTERVAL_MS = 30000
let snapshot: StoreSnapshot = initialSnapshot()
const listeners = new Set<() => void>()
const activeScopes = new Set<readonly GlobalConnectionId[]>()
const inFlightIds = new Set<GlobalConnectionId>()
let activeLocalData: LocalData | null = null
let stopPolling: (() => void) | undefined

function patch(next: Partial<StoreSnapshot>) {
  snapshot = { ...snapshot, ...next }
  for (const listener of [...listeners]) listener()
}

function activeConnectionIds(): Set<GlobalConnectionId> {
  if (activeScopes.size === 0) return new Set(ALL_CONNECTION_IDS)
  const merged = new Set<GlobalConnectionId>()
  for (const ids of activeScopes) {
    for (const id of ids) merged.add(id)
  }
  return merged
}

export async function refreshGlobalConnections(options?: {
  force?: boolean
  ids?: readonly GlobalConnectionId[]
  local?: LocalData | null
}): Promise<void> {
  const force = options?.force ?? true
  const local = options?.local ?? activeLocalData
  const targetIds = options?.ids ? new Set(options.ids) : activeConnectionIds()
  for (const id of targetIds) inFlightIds.add(id)

  const readSettings = () =>
    local && local.peek('settings.open') !== undefined && !force
      ? local.read<SettingsStateSnapshot>('settings.open', undefined, false)
      : local
        ? local.read<SettingsStateSnapshot>('settings.open', undefined, force)
        : Promise.resolve().then(() => invoke<SettingsStateSnapshot>('settings.open'))

  const readReport = () =>
    local && local.peek('report.getState') !== undefined && !force
      ? local.read<ReportCenterState>('report.getState', undefined, false)
      : local
        ? local.read<ReportCenterState>('report.getState', undefined, force)
        : Promise.resolve().then(() => invoke<ReportCenterState>('report.getState'))

  try {
    const [settingsRes, tencentRes, reportRes] = await Promise.allSettled([
      targetIds.has('teable') ? readSettings() : Promise.resolve(null),
      targetIds.has('tencent')
        ? Promise.resolve().then(() => invoke<TencentSessionStatus>('settings.tencentSessionStatus', {}, 15000))
        : Promise.resolve(null),
      targetIds.has('intranet') ? readReport() : Promise.resolve(null),
    ])

    const nextErrors = { ...snapshot.errors }
    if (targetIds.has('teable')) {
      nextErrors.teable = settingsRes.status === 'rejected'
        ? { summary: '连接失败', detail: settingsRes.reason instanceof Error ? settingsRes.reason.message : String(settingsRes.reason) }
        : null
    }
    if (targetIds.has('intranet')) {
      nextErrors.intranet = reportRes.status === 'rejected'
        ? { summary: '连接失败', detail: reportRes.reason instanceof Error ? reportRes.reason.message : String(reportRes.reason) }
        : null
    }
    if (targetIds.has('tencent')) {
      if (tencentRes.status === 'rejected') {
        nextErrors.tencent = {
          summary: '连接失败',
          detail: tencentRes.reason instanceof Error ? tencentRes.reason.message : String(tencentRes.reason),
        }
      } else if (tencentRes.value && typeof tencentRes.value.state === 'string') {
        nextErrors.tencent = tencentRes.value.state === 'unavailable'
          ? { summary: '连接失败', detail: tencentRes.value.message }
          : null
      }
    }

    const nextLoaded = { ...snapshot.loaded }
    for (const id of targetIds) nextLoaded[id] = true

    patch({
      ...(settingsRes.status === 'fulfilled' && settingsRes.value?.notion && settingsRes.value.notification ? { settingsState: settingsRes.value } : {}),
      ...(tencentRes.status === 'fulfilled' && tencentRes.value && typeof tencentRes.value.state === 'string' ? { tencentSession: tencentRes.value } : {}),
      ...(reportRes.status === 'fulfilled' && reportRes.value && typeof reportRes.value === 'object' ? { reportState: reportRes.value } : {}),
      loaded: nextLoaded,
      errors: nextErrors,
      loading: false,
    })
  } finally {
    for (const id of targetIds) inFlightIds.delete(id)
  }
}

function startPolling() {
  let previousRoute = new URLSearchParams(window.location.search).get('route') ?? ''
  const refreshIfVisible = () => { if (!document.hidden) void refreshGlobalConnections({ force: true }) }
  const timer = window.setInterval(refreshIfVisible, POLL_INTERVAL_MS)
  const unsubscribeRoute = subscribeRoute(() => {
    const nextRoute = new URLSearchParams(window.location.search).get('route') ?? ''
    const returnedFromSettings = previousRoute === 'settings' && nextRoute !== 'settings'
    previousRoute = nextRoute
    // Returning from the Settings page must show the latest state immediately.
    if (returnedFromSettings) void refreshGlobalConnections({ force: true })
  })
  window.addEventListener('focus', refreshIfVisible)
  return () => {
    window.clearInterval(timer)
    window.removeEventListener('focus', refreshIfVisible)
    unsubscribeRoute()
  }
}

function subscribeStore(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const noopSubscribe = () => () => {}
const getSnapshot = () => snapshot

/** Test helper: drop cached state and stop background polling. */
export function resetGlobalConnectionsStore() {
  stopPolling?.()
  stopPolling = undefined
  listeners.clear()
  activeScopes.clear()
  inFlightIds.clear()
  activeLocalData = null
  snapshot = initialSnapshot()
}

export function useGlobalConnections(options?: { enabled?: boolean; ids?: readonly GlobalConnectionId[] }) {
  const enabled = options?.enabled ?? true
  const local = useLocalData()
  const scopeIds = options?.ids ?? ALL_CONNECTION_IDS
  const idsKey = scopeIds.join(',')
  const scopeRef = useRef<readonly GlobalConnectionId[]>(scopeIds)
  scopeRef.current = scopeIds

  const state = useSyncExternalStore(enabled ? subscribeStore : noopSubscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    if (!enabled) return
    const scope = scopeRef.current
    const isFirstSubscriber = !stopPolling
    activeLocalData = local
    activeScopes.add(scope)
    if (isFirstSubscriber) stopPolling = startPolling()

    const missingIds = (isFirstSubscriber
      ? scope
      : scope.filter(id => !snapshot.loaded[id]))
      .filter(id => !inFlightIds.has(id))
    if (missingIds.length > 0) {
      void refreshGlobalConnections({ force: false, ids: missingIds, local })
    }
    return () => {
      activeScopes.delete(scope)
      if (activeScopes.size === 0) {
        stopPolling?.()
        stopPolling = undefined
        activeLocalData = null
      }
    }
  }, [enabled, idsKey, local])

  const connections: Record<GlobalConnectionId, GlobalConnectionInfo> = {
    tencent: {
      id: 'tencent',
      name: '腾讯文档',
      endpoint: 'https://docs.qq.com/',
      ...resolveTencentConnectionState(state.tencentSession, !!state.checking.tencent, state.errors.tencent, !state.loaded.tencent),
      modules: GLOBAL_CONNECTION_MODULES.tencent,
    },
    intranet: {
      id: 'intranet',
      name: '内网系统 / 帆软',
      ...resolveIntranetConnectionState(state.reportState, !!state.checking.intranet, state.errors.intranet, !state.loaded.intranet),
      modules: GLOBAL_CONNECTION_MODULES.intranet,
    },
    teable: {
      id: 'teable',
      name: 'Teable 数据库',
      ...resolveTeableConnectionState(
        state.settingsState,
        !!state.checking.teable,
        state.errors.teable,
        state.teableLatencyMs,
        !state.loaded.teable,
      ),
      modules: GLOBAL_CONNECTION_MODULES.teable,
    },
  }

  return {
    loading: state.loading,
    settingsState: state.settingsState,
    tencentSession: state.tencentSession,
    reportState: state.reportState,
    errors: state.errors,
    teableLatencyMs: state.teableLatencyMs,
    connections,
    refresh: (ids?: readonly GlobalConnectionId[]) => refreshGlobalConnections({ force: true, ids, local }),
    setSettingsState: (value: SettingsStateSnapshot | null) =>
      patch({ settingsState: value, ...(value ? { loaded: { ...snapshot.loaded, teable: true } } : {}) }),
    setTencentSession: (value: TencentSessionStatus | null) =>
      patch({ tencentSession: value, ...(value ? { loaded: { ...snapshot.loaded, tencent: true } } : {}) }),
    setReportState: (value: Partial<ReportCenterState> | null) =>
      patch({ reportState: value, ...(value ? { loaded: { ...snapshot.loaded, intranet: true } } : {}) }),
    setChecking: (id: GlobalConnectionId, value: boolean) => patch({ checking: { ...snapshot.checking, [id]: value } }),
    setConnectionError: (id: GlobalConnectionId, error: GlobalConnectionError | null) =>
      patch({ errors: { ...snapshot.errors, [id]: error } }),
    setTeableLatencyMs: (latencyMs: number | null) => patch({ teableLatencyMs: latencyMs }),
    saveAndAuthenticateIntranet: async (input: {
      reportUrl: string
      username: string
      password?: string
      clearPassword?: boolean
    }): Promise<ReportCenterState> => {
      const payload: Record<string, unknown> = {
        connectionOnly: true,
        reportUrl: input.reportUrl,
        username: input.username,
      }
      if (input.password !== undefined) payload.password = input.password
      if (input.clearPassword) payload.clearPassword = true
      const saved = await invoke<ReportCenterState>('report.saveConfig', payload)
      patch({ reportState: saved })
      local?.set('report.getState', saved)
      await invoke('report.authenticate', undefined, 10 * 60 * 1000)
      const latest = local
        ? await local.read<ReportCenterState>('report.getState', undefined, true)
        : await invoke<ReportCenterState>('report.getState')
      patch({ reportState: latest })
      local?.set('report.getState', latest)
      return latest
    },
    clearIntranetSession: async (options?: { clearCredentials?: boolean }): Promise<ReportCenterState> => {
      const next = await invoke<ReportCenterState>('report.saveConfig', {
        clearSession: true,
        ...(options?.clearCredentials ? { clearCredentials: true } : {}),
      })
      patch({ reportState: next })
      local?.set('report.getState', next)
      return next
    },
  }
}
