export interface BridgeRequest<T = unknown> { id: string; operation: string; payload?: T; timeoutMs?: number }
export interface BridgeResponse<T = unknown> { id: string; ok?: boolean; type?: 'progress'; data?: T; error?: string; errorCode?: string; retryable?: boolean; state?: string }

export type ServiceState = { state: 'NotStarted' | 'Starting' | 'Initializing' | 'Ready' | 'Failed' | 'Stopping' | 'Stopped'; startupId?: string; phase?: string; errorCode?: string }
export type FeishuWsStatus = 'unconfigured' | 'connecting' | 'connected' | 'disconnected'
export type FeishuWsState = { status: FeishuWsStatus; message?: string; detail?: string; updatedAt?: string }
export type FeishuCaptureStatus = 'waiting' | 'captured' | 'timeout' | 'cancelled' | 'error'
export type FeishuCaptureEvent = { status: FeishuCaptureStatus; receiveId?: string; receiveIdType?: 'chat_id' | 'open_id'; message?: string }
const serviceListeners = new Set<() => void>()
const feishuWsListeners = new Set<() => void>()
const feishuCaptureListeners = new Set<(event: FeishuCaptureEvent) => void>()
let serviceState: ServiceState = { state: 'NotStarted' }
let feishuWsState: FeishuWsState = { status: 'unconfigured', message: '未配置' }
const browserReady: ServiceState = { state: 'Ready' }
const host = () => (window as typeof window & { paHost?: Host }).paHost
export const getServiceState = () => host() ? serviceState : browserReady
export const subscribeServiceState = (listener: () => void) => { serviceListeners.add(listener); return () => { serviceListeners.delete(listener) } }
export const requestServiceState = () => host()?.postMessage({ type: 'app.serviceState' })
export const getFeishuWsState = () => feishuWsState
export const subscribeFeishuWsState = (listener: () => void) => { feishuWsListeners.add(listener); return () => { feishuWsListeners.delete(listener) } }
export const requestFeishuWsState = () => host()?.postMessage({ type: 'app.feishuWsState' })
export const startFeishuReceiveIdCapture = () => host()?.postMessage({ type: 'app.feishuCaptureStart' })
export const cancelFeishuReceiveIdCapture = () => host()?.postMessage({ type: 'app.feishuCaptureCancel' })
export const subscribeFeishuCapture = (listener: (event: FeishuCaptureEvent) => void) => { feishuCaptureListeners.add(listener); return () => { feishuCaptureListeners.delete(listener) } }
export const restartApplication = () => host()?.postMessage({ type: 'app.restart' })

type Pending = { resolve: (value: unknown) => void; reject: (reason: Error) => void; timer: number; progress?: (value: unknown) => void }
type Host = { postMessage(value: unknown): void; addEventListener(name: string, handler: (event: { data: unknown }) => void): void }

const pending = new Map<string, Pending>()
let nextId = 0
export const hasHost = () => Boolean(host())

// Electron shell preference only; never send this message to the Sidecar.
export function notifyTheme(theme: 'light' | 'dark' | 'system') {
  host()?.postMessage({ type: 'app.theme', theme })
}

export function receive(response: BridgeResponse) {
  const event = response as unknown as { type?: string; data?: ServiceState | FeishuWsState | FeishuCaptureEvent }
  if (event.type === 'service.state') {
    const data = event.data as ServiceState | undefined
    if (data && ['NotStarted', 'Starting', 'Initializing', 'Ready', 'Failed', 'Stopping', 'Stopped'].includes(data.state)) {
      serviceState = data
      serviceListeners.forEach(listener => listener())
    }
    return
  }
  if (event.type === 'feishu.wsState') {
    const data = event.data as FeishuWsState | undefined
    if (data && ['unconfigured', 'connecting', 'connected', 'disconnected'].includes(data.status)) {
      feishuWsState = data
      feishuWsListeners.forEach(listener => listener())
    }
    return
  }
  if (event.type === 'feishu.captureEvent') {
    const data = event.data as FeishuCaptureEvent | undefined
    if (data && ['waiting', 'captured', 'timeout', 'cancelled', 'error'].includes(data.status)) {
      feishuCaptureListeners.forEach(listener => listener(data))
    }
    return
  }
  const request = pending.get(response.id)
  if (!request) return
  if (response.type === 'progress') { request.progress?.(response.data); return }
  window.clearTimeout(request.timer)
  pending.delete(response.id)
  response.ok ? request.resolve(response.data) : request.reject(Object.assign(new Error(response.error || '操作失败'), { code: response.errorCode, retryable: response.retryable, state: response.state }))
}

host()?.addEventListener('message', event => receive(event.data as BridgeResponse))

// 传输层只负责发送 app.ready；同一文档加载代次的幂等（按 loadId 令牌去重）由 bridge/index.ts 适配层保证。
export function notifyReady(route: string, loadId: string) {
  const buildId = document.querySelector<HTMLMetaElement>('meta[name="metis-build-id"]')?.content
  host()?.postMessage({ type: 'app.ready', route, loadId,
    ...(buildId ? { buildId } : {}),
    moduleEntryMs: Math.round(performance.getEntriesByName('module-entry')[0]?.startTime || 0),
    readyMs: Math.round(performance.now()) })
}

export function invoke<T>(operation: string, payload?: unknown, timeoutMs = 30000, onProgress?: (value: unknown) => void): Promise<T> {
  const desktop = host()
  if (!desktop) return Promise.reject(new Error('当前页面未连接到桌面宿主'))
  const id = `${Date.now()}-${++nextId}`
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id)
      reject(new Error('操作超时，执行结果尚未确认，请先核对状态。'))
    }, timeoutMs)
    pending.set(id, { resolve: value => resolve(value as T), reject, timer, progress: onProgress })
    desktop.postMessage({ id, operation, payload, timeoutMs } satisfies BridgeRequest)
  })
}

export function cancelPending(reason = '操作已取消') {
  for (const request of pending.values()) {
    window.clearTimeout(request.timer)
    request.reject(new Error(reason))
  }
  pending.clear()
}
