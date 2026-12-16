import { resolveHostRoute } from './index'
import {
  isRouteKey,
  SIDEBAR_MODULES,
  navigationKey,
  type CrossModuleNavigationParams,
} from './routeTable'

const routeListeners = new Set<() => void>()
let navigationSequence = 0

export function subscribeRoute(listener: () => void): () => void {
  routeListeners.add(listener)
  return () => { routeListeners.delete(listener) }
}

export function notifyRouteChanged(): void {
  for (const listener of routeListeners) listener()
}

export type SettingsDeepLinkItem = 'tencent' | 'intranet' | 'teable' | 'feishu' | 'dingtalk' | 'rules'
export type NavigateInDocumentOptions = Omit<CrossModuleNavigationParams, 'navToken'> & {
  navToken?: string
}

const CROSS_MODULE_PARAM_KEYS = ['date', 'month', 'metric', 'source', 'navToken'] as const

function clearCrossModuleParams(params: URLSearchParams): void {
  for (const key of CROSS_MODULE_PARAM_KEYS) {
    params.delete(key)
  }
}

// 文档内导航只改 URL 的参数并通知订阅者，不经宿主。
export function navigateInDocument(tag: string, options?: NavigateInDocumentOptions): boolean {
  const params = new URLSearchParams(window.location.search)
  const module = SIDEBAR_MODULES.find(item => navigationKey(item) === tag)
  const route = module?.route ?? tag
  if (!isRouteKey(route)) return false
  const taskType = options?.taskType ?? module?.taskType ?? ''
  const hasPayload = Boolean(
    options &&
    (options.date || options.month || options.metric || options.source || options.navToken || options.taskType),
  )

  if (
    !hasPayload &&
    resolveHostRoute(window.location.search).route === route &&
    (params.get('taskType') ?? '') === taskType &&
    !params.has('open') &&
    CROSS_MODULE_PARAM_KEYS.every(key => !params.has(key))
  ) {
    return false
  }

  params.set('route', route)
  if (taskType) params.set('taskType', taskType)
  else params.delete('taskType')
  params.delete('open')

  clearCrossModuleParams(params)
  if (hasPayload && options) {
    if (options.date) params.set('date', options.date)
    if (options.month) params.set('month', options.month)
    if (options.metric) params.set('metric', options.metric)
    if (options.source) params.set('source', options.source)
    const token = options.navToken?.trim() || String(++navigationSequence)
    params.set('navToken', token)
  }

  window.history.replaceState(null, '', '?' + params.toString())
  notifyRouteChanged()
  return true
}

export function openSettingsRoute(options?: { item?: SettingsDeepLinkItem }): boolean {
  const params = new URLSearchParams(window.location.search)
  const nextOpen = options?.item ?? ''
  const sameRoute = params.get('route') === 'settings'
  const sameOpen = (params.get('open') ?? '') === nextOpen
  if (sameRoute && sameOpen && !params.has('taskType') && CROSS_MODULE_PARAM_KEYS.every(key => !params.has(key))) {
    return false
  }
  params.set('route', 'settings')
  params.delete('taskType')
  clearCrossModuleParams(params)
  if (nextOpen) params.set('open', nextOpen)
  else params.delete('open')
  window.history.replaceState(null, '', '?' + params.toString())
  notifyRouteChanged()
  return true
}

export const openSettings = openSettingsRoute
