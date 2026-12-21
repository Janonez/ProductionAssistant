import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Copy, LoaderCircle } from 'lucide-react'
import {
  cancelFeishuReceiveIdCapture,
  getFeishuWsState,
  invoke,
  requestFeishuWsState,
  startFeishuReceiveIdCapture,
  subscribeFeishuCapture,
  subscribeFeishuWsState,
  type FeishuCaptureEvent,
  type FeishuWsState,
} from '../../bridge/index'
import { useLocalData } from '../../app/LocalData'
import { PageShell } from '../../components/layout/PageShell'
import { useTheme } from '../../components/layout/ThemeProvider'
import { cn } from '../../components/layout/utils'
import { Button } from '../../components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog'
import { Input } from '../../components/ui/input'
import { Switch } from '../../components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs'
import { clearDailyFieldCache } from '../daily-report/dailyFieldCache'
import { testDataConnection } from '../data-sources/api'
import { TencentLoginDialog } from '../group-submission/TencentLoginDialog'
import type { TencentSessionStatus } from '../group-submission/DocumentConnectionItem'
import { navigateInDocument, openSettingsRoute, type SettingsDeepLinkItem } from '../../routes/navigation'
import type { ReportCenterState } from '../../lib/types'
import { ConnectionStatusDot, statusTextClass } from './GlobalConnectionRefs'
import {
  GLOBAL_CONNECTION_MODULES,
  useGlobalConnections,
  type GlobalConnectionId,
  type SettingsStateSnapshot,
} from './useGlobalConnections'

const MASKED_CREDENTIAL = '••••••••••••'
const TENCENT_PORTAL_URL = 'https://docs.qq.com/'

type SettingsResult = { state: SettingsStateSnapshot; message: string }
type InlineError = { summary: string; detail?: string }

function cleanEndpointInput(value: string): string {
  return value.trim().replace(/\/+$/, '')
}

function parseDeepLinkItem(search: string): Exclude<SettingsDeepLinkItem, 'dingtalk'> | '' {
  const value = new URLSearchParams(search).get('open')
  if (value === 'dingtalk') return 'feishu'
  if (
    value === 'tencent' ||
    value === 'intranet' ||
    value === 'teable' ||
    value === 'feishu' ||
    value === 'rules'
  ) {
    return value
  }
  return ''
}

function levelLabel(level: string): string {
  if (level === 'warning') return '警告'
  if (level === 'info') return '信息'
  return '错误'
}

function InlineErrorBanner({ error }: { error: InlineError }) {
  return (
    <div
      role="alert"
      className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-danger-text"
    >
      <p className="m-0 font-medium">{error.summary}</p>
      {error.detail && (
        <details className="mt-1.5">
          <summary className="cursor-pointer text-muted-foreground select-none">查看技术详情</summary>
          <pre className="mt-1 overflow-x-auto font-mono text-xs whitespace-pre-wrap text-text-code">
            {error.detail}
          </pre>
        </details>
      )}
    </div>
  )
}

function ModuleReferenceTags({
  modules,
}: {
  modules: { id: string; label: string; routeTag: string }[]
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {modules.map(mod => (
        <Button
          key={mod.id}
          type="button"
          variant="outline"
          size="sm"
          className="h-7 rounded-md border-border-strong bg-surface-control px-2 text-xs font-medium text-text-secondary"
          onClick={() => navigateInDocument(mod.routeTag)}
        >
          {mod.label}
        </Button>
      ))}
    </div>
  )
}

export function SettingsPage({ search = window.location.search }: { search?: string } = {}) {
  const local = useLocalData()
  const { theme, setTheme } = useTheme()
  const {
    settingsState,
    setSettingsState,
    setTencentSession,
    reportState,
    connections,
    refresh,
    setChecking,
    setConnectionError,
    setTeableLatencyMs,
    saveAndAuthenticateIntranet,
    clearIntranetSession,
  } = useGlobalConnections()

  type SettingsDialogId = 'tencent' | 'intranet' | 'teable' | 'feishu' | 'diagnostics'
  const initialDeepLink = parseDeepLinkItem(search)
  const [activeDialog, setActiveDialog] = useState<SettingsDialogId | null>(
    initialDeepLink && initialDeepLink !== 'rules' ? initialDeepLink : null,
  )
  const isRulesSubPage = parseDeepLinkItem(search) === 'rules'
  const [busyOp, setBusyOp] = useState('')
  const [statusMessage, setStatusMessage] = useState('')

  // 腾讯文档扫码状态
  const [tencentLoginOpen, setTencentLoginOpen] = useState(false)
  const [tencentWaiting, setTencentWaiting] = useState(false)
  const [tencentError, setTencentError] = useState<InlineError | null>(null)

  // 内网 / 帆软草稿
  const [intranetUrl, setIntranetUrl] = useState('')
  const [intranetUrlDirty, setIntranetUrlDirty] = useState(false)
  const [intranetUsername, setIntranetUsername] = useState('')
  const [intranetUsernameDirty, setIntranetUsernameDirty] = useState(false)
  const [intranetPassword, setIntranetPassword] = useState('')
  const [intranetPasswordChanged, setIntranetPasswordChanged] = useState(false)
  const [intranetError, setIntranetError] = useState<InlineError | null>(null)

  // Teable 草稿
  const [teableUrl, setTeableUrl] = useState('')
  const [teableToken, setTeableToken] = useState('')
  const [teableTokenChanged, setTeableTokenChanged] = useState(false)
  const [teableRootPageId, setTeableRootPageId] = useState('')
  const [teableUrlDirty, setTeableUrlDirty] = useState(false)
  const [teableTestFeedback, setTeableTestFeedback] = useState<{ ok: boolean; message: string } | null>(null)
  const [teableError, setTeableError] = useState<InlineError | null>(null)

  // 飞书通知草稿
  const [feishuEnabled, setFeishuEnabled] = useState(false)
  const [feishuAppId, setFeishuAppId] = useState('')
  const [feishuAppSecret, setFeishuAppSecret] = useState('')
  const [feishuReceiveId, setFeishuReceiveId] = useState('')
  const [feishuReceiveIdType, setFeishuReceiveIdType] = useState<'chat_id' | 'open_id'>('chat_id')
  const [feishuChannelName, setFeishuChannelName] = useState('生产管理群')
  const [feishuAppIdDirty, setFeishuAppIdDirty] = useState(false)
  const [feishuAppSecretChanged, setFeishuAppSecretChanged] = useState(false)
  const [feishuReceiveIdDirty, setFeishuReceiveIdDirty] = useState(false)
  const [feishuReceiveTypeDirty, setFeishuReceiveTypeDirty] = useState(false)
  const [feishuChannelDirty, setFeishuChannelDirty] = useState(false)
  const [feishuError, setFeishuError] = useState<InlineError | null>(null)
  const [feishuWs, setFeishuWs] = useState<FeishuWsState>(() => getFeishuWsState?.() ?? { status: 'unconfigured' })
  const [feishuCapturing, setFeishuCapturing] = useState(false)
  const [feishuCaptureNotice, setFeishuCaptureNotice] = useState('')
  const [rules, setRules] = useState<SettingsStateSnapshot['notification']['rules']>([])

  const intranetInputRef = useRef<HTMLInputElement | null>(null)
  const teableInputRef = useRef<HTMLInputElement | null>(null)
  const ruleSaveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const prevErrorStateRef = useRef<Partial<Record<GlobalConnectionId, boolean>>>({})
  const prevFeishuDisconnectedRef = useRef(false)

  // 深链参数同步对应 Dialog 打开态
  useEffect(() => {
    const target = parseDeepLinkItem(search)
    if (!target || target === 'rules') return
    setActiveDialog(target)
  }, [search])

  // 外部连接状态变为 error 时自动打开对应弹窗
  useEffect(() => {
    const ids: GlobalConnectionId[] = ['tencent', 'intranet', 'teable']
    for (const id of ids) {
      const isError = connections[id].status === 'error'
      if (isError && !prevErrorStateRef.current[id]) {
        setActiveDialog(id)
        if (id === 'tencent' && !tencentError && connections.tencent.detail) {
          setTencentError({ summary: '连接腾讯文档失败，请检查登录或重试。', detail: connections.tencent.detail })
        }
      }
      prevErrorStateRef.current[id] = isError
    }
  }, [connections, tencentError])

  // 订阅飞书长连接实时四态
  useEffect(() => {
    const sync = () => setFeishuWs(getFeishuWsState?.() ?? { status: 'unconfigured' })
    sync()
    const unsubscribe = subscribeFeishuWsState?.(sync)
    requestFeishuWsState?.()
    return () => {
      unsubscribe?.()
    }
  }, [])

  // 订阅飞书接收目标 ID 自动捕获事件
  useEffect(() => {
    const unsubscribe = subscribeFeishuCapture?.((evt: FeishuCaptureEvent) => {
      if (evt.status === 'waiting') {
        setFeishuCapturing(true)
        setFeishuCaptureNotice('请在飞书给机器人发一条消息…')
        return
      }
      if (evt.status === 'captured' && evt.receiveId) {
        setFeishuCapturing(false)
        setFeishuReceiveIdType(evt.receiveIdType === 'open_id' ? 'open_id' : 'chat_id')
        setFeishuReceiveId(evt.receiveId)
        setFeishuReceiveTypeDirty(true)
        setFeishuReceiveIdDirty(true)
        setFeishuCaptureNotice('')
        setStatusMessage('已自动获取接收目标 ID，请点击「保存设置」。')
        return
      }
      if (evt.status === 'timeout') {
        setFeishuCapturing(false)
        setFeishuCaptureNotice(evt.message || '等待消息超时，请重试。')
        return
      }
      if (evt.status === 'cancelled') {
        setFeishuCapturing(false)
        setFeishuCaptureNotice('')
        return
      }
      if (evt.status === 'error') {
        setFeishuCapturing(false)
        setFeishuCaptureNotice(evt.message || '当前无法启动自动获取。')
      }
    })
    return () => {
      unsubscribe?.()
    }
  }, [])

  // 关闭弹窗、离开页面或长连接断开时自动取消捕获
  useEffect(() => {
    if (!feishuCapturing) return
    if (activeDialog !== 'feishu' || feishuWs.status !== 'connected') {
      setFeishuCapturing(false)
      setFeishuCaptureNotice('')
      cancelFeishuReceiveIdCapture?.()
    }
  }, [feishuCapturing, activeDialog, feishuWs.status])

  useEffect(() => () => {
    cancelFeishuReceiveIdCapture?.()
  }, [])

  // 长连接断开时自动打开飞书弹窗
  useEffect(() => {
    const isDisconnected = feishuWs.status === 'disconnected'
    if (isDisconnected && !prevFeishuDisconnectedRef.current) {
      setActiveDialog('feishu')
    }
    prevFeishuDisconnectedRef.current = isDisconnected
  }, [feishuWs.status])

  // 初次加载或后台刷新后同步未编辑字段
  useEffect(() => {
    if (!settingsState) return
    if (!teableUrlDirty) setTeableUrl(settingsState.notion.serverUrl ?? '')
    if (!teableUrlDirty) setTeableRootPageId(settingsState.notion.rootPageId ?? '')
    setFeishuEnabled(settingsState.notification.enabled)
    if (!feishuAppIdDirty) setFeishuAppId(settingsState.notification.appId ?? '')
    if (!feishuReceiveIdDirty) setFeishuReceiveId(settingsState.notification.receiveId ?? '')
    if (!feishuReceiveTypeDirty) setFeishuReceiveIdType(settingsState.notification.receiveIdType === 'open_id' ? 'open_id' : 'chat_id')
    if (!feishuChannelDirty) setFeishuChannelName(settingsState.notification.channelName || '生产管理群')
    setRules(settingsState.notification.rules)
  }, [settingsState, teableUrlDirty, feishuAppIdDirty, feishuReceiveIdDirty, feishuReceiveTypeDirty, feishuChannelDirty])

  useEffect(() => {
    if (!reportState) return
    if (!intranetUrlDirty) setIntranetUrl(reportState.reportUrl ?? '')
    if (!intranetUsernameDirty) setIntranetUsername(reportState.username ?? '')
  }, [reportState, intranetUrlDirty, intranetUsernameDirty])

  const intranetHasPassword = Boolean(
    reportState?.hasPassword ?? reportState?.passwordConfigured ?? reportState?.credentialsConfigured,
  )
  const intranetDraftDirty = intranetUrlDirty || intranetUsernameDirty || intranetPasswordChanged
  const teableDraftDirty = teableUrlDirty || teableTokenChanged
  const feishuDraftDirty =
    feishuAppIdDirty ||
    feishuAppSecretChanged ||
    feishuReceiveIdDirty ||
    feishuReceiveTypeDirty ||
    feishuChannelDirty

  const applySettingsResult = useCallback(
    (result: SettingsResult, clearCache = false) => {
      if (clearCache) clearDailyFieldCache(true)
      setSettingsState(result.state)
      local.clear()
      local.set('settings.open', result.state)
      setStatusMessage(result.message)
      window.dispatchEvent(new Event('production-settings-updated'))
    },
    [local, setSettingsState],
  )

  const openConfigureDialog = (id: 'intranet' | 'teable', inputRef: React.RefObject<HTMLInputElement | null>) => {
    setActiveDialog(id)
    window.setTimeout(() => {
      inputRef.current?.focus()
    }, 0)
  }

  // --- 腾讯文档操作 ---
  const handleVerifyTencent = async () => {
    if (busyOp) return
    setBusyOp('settings.tencentSessionVerify')
    setChecking('tencent', true)
    setTencentError(null)
    setConnectionError('tencent', null)
    try {
      const status = await invoke<TencentSessionStatus>(
        'settings.tencentSessionVerify',
        { documentUrl: TENCENT_PORTAL_URL },
        60000,
      )
      setTencentSession(status)
      if (status.state === 'unavailable') {
        const err = { summary: '检测腾讯文档登录状态失败，请重试。', detail: status.message }
        setTencentError(err)
        setConnectionError('tencent', err)
        setActiveDialog('tencent')
      } else {
        setStatusMessage(status.message || '腾讯文档会话状态已更新。')
      }
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : '无法检测腾讯文档登录状态，请检查本地服务。'
      const err = { summary: '无法检测腾讯文档登录状态，请检查本地服务。', detail: msg }
      setTencentError(err)
      setConnectionError('tencent', err)
      setActiveDialog('tencent')
    } finally {
      setChecking('tencent', false)
      setBusyOp('')
    }
  }

  const handleClearTencent = async () => {
    if (busyOp) return
    setBusyOp('settings.tencentSessionClear')
    setTencentError(null)
    setConnectionError('tencent', null)
    try {
      const status = await invoke<TencentSessionStatus>(
        'settings.tencentSessionClear',
        { documentUrl: TENCENT_PORTAL_URL, confirmClear: true },
        60000,
      )
      setTencentSession(status)
      setStatusMessage('已清除腾讯文档登录态。')
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : '清除登录态失败，请重试。'
      const err = { summary: '清除腾讯文档登录态失败，请重试。', detail: msg }
      setTencentError(err)
      setConnectionError('tencent', err)
      setActiveDialog('tencent')
    } finally {
      setBusyOp('')
    }
  }

  const handleBeginTencentLogin = () => {
    setTencentError(null)
    setConnectionError('tencent', null)
    setTencentWaiting(true)
    setTencentLoginOpen(true)
  }

  const handleCancelTencentLogin = async () => {
    setTencentLoginOpen(false)
    setTencentWaiting(false)
    try {
      const status = await invoke<TencentSessionStatus>(
        'settings.tencentSessionLoginCancel',
        { documentUrl: TENCENT_PORTAL_URL },
        15000,
      )
      setTencentSession(status)
    } catch {
      // Cancel rollback should never leave UI stuck.
    }
  }

  const handleTencentVerified = useCallback(
    (snapshot: TencentSessionStatus) => {
      setTencentLoginOpen(false)
      setTencentWaiting(false)
      setTencentSession(snapshot)
      setTencentError(null)
      setConnectionError('tencent', null)
      void refresh(['tencent'])
    },
    [refresh, setConnectionError, setTencentSession],
  )

  // --- 内网系统 / 帆软 ---
  const handleSaveIntranet = async () => {
    if (busyOp) return
    const cleanedUrl = cleanEndpointInput(intranetUrl)
    const cleanedUsername = intranetUsername.trim()
    setIntranetUrl(cleanedUrl)
    setIntranetUsername(cleanedUsername)
    if (intranetPasswordChanged && !intranetPassword) {
      const err = { summary: '请输入有效的内网登录密码后重试。', detail: '已修改密码但当前输入为空。' }
      setIntranetError(err)
      setConnectionError('intranet', err)
      setActiveDialog('intranet')
      return
    }
    setBusyOp('report.saveConfig')
    setChecking('intranet', true)
    setIntranetError(null)
    setConnectionError('intranet', null)
    try {
      await saveAndAuthenticateIntranet({
        reportUrl: cleanedUrl,
        username: cleanedUsername,
        ...(intranetPasswordChanged ? { password: intranetPassword } : {}),
      })
      setIntranetUrlDirty(false)
      setIntranetUsernameDirty(false)
      setIntranetPassword('')
      setIntranetPasswordChanged(false)
      setStatusMessage('内网系统连接已保存并验证通过。')
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : '无法连接或验证内网系统，请核对地址与账号密码后重试。'
      const err = { summary: '无法连接或验证内网系统，请核对地址与账号密码后重试。', detail: msg }
      setIntranetError(err)
      setConnectionError('intranet', err)
      setActiveDialog('intranet')
    } finally {
      setChecking('intranet', false)
      setBusyOp('')
    }
  }

  const handleClearIntranet = async () => {
    if (busyOp) return
    setBusyOp('report.saveConfig')
    setIntranetError(null)
    setConnectionError('intranet', null)
    try {
      await clearIntranetSession()
      setStatusMessage('已清除内网系统会话状态。')
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : '清除内网会话失败，请重试。'
      const err = { summary: '清除内网会话失败，请重试。', detail: msg }
      setIntranetError(err)
      setConnectionError('intranet', err)
      setActiveDialog('intranet')
    } finally {
      setBusyOp('')
    }
  }

  // --- Teable 数据库 ---
  const handleTestTeable = async () => {
    if (busyOp) return
    const cleanedUrl = cleanEndpointInput(teableUrl)
    setTeableUrl(cleanedUrl)
    if (teableTokenChanged && !teableToken.trim()) {
      const err = { summary: '请输入有效的 Teable API 令牌后重试。', detail: '已修改 API 令牌但当前输入为空。' }
      setTeableTestFeedback(null)
      setTeableError(err)
      setConnectionError('teable', err)
      setActiveDialog('teable')
      return
    }
    setBusyOp('data.testConnection')
    setChecking('teable', true)
    setTeableTestFeedback(null)
    setTeableError(null)
    setConnectionError('teable', null)
    const started = performance.now()
    try {
      const res = await testDataConnection({
        serverUrl: cleanedUrl,
        token: teableTokenChanged ? teableToken : '',
        tokenChanged: teableTokenChanged,
      })
      const elapsedMs = Math.max(1, Math.round(performance.now() - started))
      setTeableTestFeedback({ ok: res.succeeded, message: res.message })
      if (res.succeeded) {
        setTeableLatencyMs(elapsedMs)
      } else {
        const err = { summary: '连接 Teable 失败，请核对实例地址与 API 令牌。', detail: res.message }
        setTeableError(err)
        setConnectionError('teable', err)
        setActiveDialog('teable')
      }
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : '连接测试失败，请重试。'
      const err = { summary: '连接测试失败，请检查网络与服务状态。', detail: msg }
      setTeableError(err)
      setConnectionError('teable', err)
      setActiveDialog('teable')
    } finally {
      setChecking('teable', false)
      setBusyOp('')
    }
  }

  const handleSaveTeable = async (operation: 'settings.saveConnection' | 'settings.refreshDataSources') => {
    if (busyOp) return
    const cleanedUrl = cleanEndpointInput(teableUrl)
    setTeableUrl(cleanedUrl)
    setBusyOp(operation)
    setChecking('teable', true)
    setTeableTestFeedback(null)
    setTeableError(null)
    setConnectionError('teable', null)
    const started = performance.now()
    try {
      const result = await invoke<SettingsResult>(
        operation,
        {
          serverUrl: cleanedUrl,
          token: teableTokenChanged ? teableToken : '',
          rootPageId: teableRootPageId,
        },
        60000,
      )
      setTeableLatencyMs(Math.max(1, Math.round(performance.now() - started)))
      applySettingsResult(result, true)
      if (operation === 'settings.saveConnection') {
        setTeableToken('')
        setTeableTokenChanged(false)
        setTeableUrlDirty(false)
      }
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : '保存 Teable 连接失败，请重试。'
      const err = { summary: '无法保存 Teable 连接，请检查地址与令牌后重试。', detail: msg }
      setTeableError(err)
      setConnectionError('teable', err)
      setActiveDialog('teable')
    } finally {
      setChecking('teable', false)
      setBusyOp('')
    }
  }

  const handleClearTeable = async () => {
    if (busyOp) return
    setBusyOp('settings.saveConnection')
    setTeableError(null)
    setTeableTestFeedback(null)
    setConnectionError('teable', null)
    try {
      const result = await invoke<SettingsResult>(
        'settings.saveConnection',
        { clear: true },
        60000,
      )
      applySettingsResult(result, true)
      setTeableUrl('')
      setTeableToken('')
      setTeableTokenChanged(false)
      setTeableUrlDirty(false)
      setTeableLatencyMs(null)
      setStatusMessage('已清空 Teable 本地凭据。')
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : '清空凭据失败，请重试。'
      const err = { summary: '清空 Teable 凭据失败，请重试。', detail: msg }
      setTeableError(err)
      setConnectionError('teable', err)
      setActiveDialog('teable')
    } finally {
      setBusyOp('')
    }
  }

  // --- 飞书通知 ---
  const handleToggleNotificationEnabled = async (checked: boolean) => {
    setFeishuEnabled(checked)
    setFeishuError(null)
    try {
      const result = await invoke<SettingsResult>('settings.saveNotification', {
        enabled: checked,
        appId: feishuAppId,
        appSecret: '',
        receiveId: feishuReceiveId,
        receiveIdType: feishuReceiveIdType,
        channelName: feishuChannelName,
      })
      applySettingsResult(result)
    } catch (reason) {
      setFeishuEnabled(!checked)
      const msg = reason instanceof Error ? reason.message : '保存通知开关失败，请重试。'
      setFeishuError({ summary: '保存通知总开关失败，请重试。', detail: msg })
    }
  }

  const handleSaveFeishu = async (operation: 'settings.saveNotification' | 'settings.testNotification') => {
    if (busyOp) return
    const cleanedAppId = feishuAppId.trim()
    const cleanedReceiveId = feishuReceiveId.trim()
    setFeishuAppId(cleanedAppId)
    setFeishuReceiveId(cleanedReceiveId)
    setBusyOp(operation)
    setFeishuError(null)
    try {
      const result = await invoke<SettingsResult>(
        operation,
        {
          enabled: feishuEnabled,
          appId: cleanedAppId,
          appSecret: feishuAppSecretChanged ? feishuAppSecret : '',
          receiveId: cleanedReceiveId,
          receiveIdType: feishuReceiveIdType,
          channelName: feishuChannelName,
        },
        60000,
      )
      applySettingsResult(result)
      setFeishuAppSecret('')
      setFeishuAppSecretChanged(false)
      setFeishuAppIdDirty(false)
      setFeishuReceiveIdDirty(false)
      setFeishuReceiveTypeDirty(false)
      setFeishuChannelDirty(false)
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : '通知操作失败，请重试。'
      setFeishuError({ summary: '保存或测试飞书机器人失败，请核对应用凭据与接收目标 ID。', detail: msg })
      setActiveDialog('feishu')
    } finally {
      setBusyOp('')
    }
  }

  const handleToggleRule = (eventType: string, checked: boolean) => {
    setRules(current => {
      const nextRules = current.map(item => (item.eventType === eventType ? { ...item, enabled: checked } : item))
      ruleSaveQueueRef.current = ruleSaveQueueRef.current
        .catch(() => {})
        .then(async () => {
          try {
            const result = await invoke<SettingsResult>('settings.saveNotificationRules', { rules: nextRules })
            applySettingsResult(result)
          } catch (reason) {
            setRules(prev => prev.map(item => (item.eventType === eventType ? { ...item, enabled: !checked } : item)))
            setStatusMessage(reason instanceof Error ? reason.message : '保存通知规则失败，请重试。')
          }
        })
      return nextRules
    })
  }

  const provider = settingsState?.notion.provider ?? 'Teable'
  const enabledRulesCount = rules.filter(r => r.enabled).length
  const notification = settingsState?.notification
  const feishuConnStatus =
    feishuWs.status === 'connected'
      ? 'ready'
      : feishuWs.status === 'connecting'
        ? 'checking'
        : feishuWs.status === 'disconnected'
          ? 'error'
          : 'unconfigured'
  const feishuConnLabel =
    feishuWs.status === 'connected'
      ? '长连接在线'
      : feishuWs.status === 'connecting'
        ? '正在连接…'
        : feishuWs.status === 'disconnected'
          ? '长连接已断开'
          : '未配置'
  const feishuInlineError: InlineError | null =
    feishuError ??
    (feishuWs.status === 'disconnected'
      ? {
          summary: feishuWs.message || '飞书长连接已断开，请检查应用凭据与网络状态。',
          detail: feishuWs.detail,
        }
      : null)
  const tencentChecking = connections.tencent.status === 'checking'
  const intranetChecking = connections.intranet.status === 'checking'
  const teableChecking = connections.teable.status === 'checking'

  if (isRulesSubPage) {
    return (
      <PageShell
        aria-label="设置"
        data-shadcn-surface=""
        containerClassName="pa-settings-container space-y-0"
      >
        <div className="mb-5 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1 rounded-md px-2 text-xs font-medium text-neutral-600 outline-none hover:bg-black/[0.04] hover:text-neutral-900 focus-visible:shadow-[var(--hig-focus-ring)] dark:text-neutral-300 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              onClick={() => openSettingsRoute()}
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              设置
            </Button>
            <h1 className="pa-settings-page-title mb-0 pl-0 text-foreground">通知规则</h1>
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">
            已启用 {enabledRulesCount} / {rules.length} 条
          </span>
        </div>

        <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
          {rules.map((rule, idx) => (
            <div key={rule.eventType}>
              {idx > 0 && <div aria-hidden="true" className="mx-4 h-px bg-black/[0.06] dark:bg-white/[0.08]" />}
              <div className="flex min-h-14 items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <div className="pa-settings-row-title text-foreground">{rule.name}</div>
                  <div className="pa-settings-row-desc text-muted-foreground">
                    飞书 · {levelLabel(rule.level)}
                  </div>
                </div>
                <Switch
                  checked={rule.enabled}
                  aria-label={`通知规则：${rule.name}`}
                  onCheckedChange={checked => handleToggleRule(rule.eventType, checked)}
                />
              </div>
            </div>
          ))}
        </div>

        {statusMessage && (
          <p role="status" aria-live="polite" className="mt-4 pl-1 text-xs text-muted-foreground">
            {statusMessage}
          </p>
        )}
      </PageShell>
    )
  }

  return (
    <PageShell
      aria-label="设置"
      data-shadcn-surface=""
      containerClassName="pa-settings-container space-y-0"
    >
      <h1 className="pa-settings-page-title mb-5 text-foreground">设置</h1>

      <div className="space-y-6">
        {/* 分组一：外部连接 */}
        <section aria-label="外部连接">
          <h2 className="pa-settings-group-title text-foreground">外部连接</h2>
          <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
            {/* 1. 腾讯文档 */}
            <div
              role="button"
              tabIndex={0}
              data-settings-item="tencent"
              onClick={() => setActiveDialog('tencent')}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  setActiveDialog('tencent')
                }
              }}
              className="flex min-h-14 cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors outline-none hover:bg-surface-hover focus-visible:shadow-[var(--hig-focus-ring-inset)]"
            >
              <div className="min-w-0">
                <div className="pa-settings-row-title text-foreground">腾讯文档</div>
                <div className="pa-settings-row-desc mt-0.5 flex flex-wrap items-center gap-1.5">
                  <ConnectionStatusDot status={connections.tencent.status} />
                  <span className={cn(statusTextClass(connections.tencent.status), 'tabular-nums')}>
                    {tencentWaiting ? '等待扫码登录…' : connections.tencent.summary}
                  </span>
                  {connections.tencent.verifiedAt && (
                    <>
                      <span aria-hidden="true" className="text-muted-foreground">·</span>
                      <span className="text-muted-foreground tabular-nums">{connections.tencent.verifiedAt}</span>
                    </>
                  )}
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={tencentChecking}
                className="h-7 shrink-0 rounded-md border-border-strong bg-surface-control px-2.5 text-xs font-medium"
                onClick={event => {
                  event.stopPropagation()
                  setActiveDialog('tencent')
                }}
              >
                详情…
              </Button>
            </div>

            <div aria-hidden="true" className="mx-4 h-px bg-black/[0.06] dark:bg-white/[0.08]" />

            {/* 2. 内网系统 / 帆软 */}
            <div
              role="button"
              tabIndex={0}
              data-settings-item="intranet"
              onClick={() => setActiveDialog('intranet')}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  setActiveDialog('intranet')
                }
              }}
              className="flex min-h-14 cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors outline-none hover:bg-surface-hover focus-visible:shadow-[var(--hig-focus-ring-inset)]"
            >
              <div className="min-w-0">
                <div className="pa-settings-row-title text-foreground">内网系统 / 帆软</div>
                <div className="pa-settings-row-desc mt-0.5 flex flex-wrap items-center gap-1.5">
                  <ConnectionStatusDot status={connections.intranet.status} />
                  <span className={statusTextClass(connections.intranet.status)}>
                    {connections.intranet.summary}
                  </span>
                  {connections.intranet.endpoint && (
                    <>
                      <span aria-hidden="true" className="text-muted-foreground">·</span>
                      <span className="truncate text-muted-foreground">{connections.intranet.endpoint}</span>
                    </>
                  )}
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={intranetChecking}
                className="h-7 shrink-0 rounded-md border-border-strong bg-surface-control px-2.5 text-xs font-medium"
                onClick={event => {
                  event.stopPropagation()
                  if (connections.intranet.status === 'unconfigured') {
                    openConfigureDialog('intranet', intranetInputRef)
                  } else {
                    setActiveDialog('intranet')
                  }
                }}
              >
                {connections.intranet.status === 'unconfigured' ? '去配置' : '详情…'}
              </Button>
            </div>

            <div aria-hidden="true" className="mx-4 h-px bg-black/[0.06] dark:bg-white/[0.08]" />

            {/* 3. Teable 数据库 */}
            <div
              role="button"
              tabIndex={0}
              data-settings-item="teable"
              onClick={() => setActiveDialog('teable')}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  setActiveDialog('teable')
                }
              }}
              className="flex min-h-14 cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors outline-none hover:bg-surface-hover focus-visible:shadow-[var(--hig-focus-ring-inset)]"
            >
              <div className="min-w-0">
                <div className="pa-settings-row-title text-foreground">{provider} 数据库</div>
                <div className="pa-settings-row-desc mt-0.5 flex flex-wrap items-center gap-1.5">
                  <ConnectionStatusDot status={connections.teable.status} />
                  <span className={cn(statusTextClass(connections.teable.status), 'tabular-nums')}>
                    {connections.teable.summary}
                  </span>
                  {connections.teable.endpoint && (
                    <>
                      <span aria-hidden="true" className="text-muted-foreground">·</span>
                      <span className="truncate text-muted-foreground">{connections.teable.endpoint}</span>
                    </>
                  )}
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={teableChecking}
                className="h-7 shrink-0 rounded-md border-border-strong bg-surface-control px-2.5 text-xs font-medium"
                onClick={event => {
                  event.stopPropagation()
                  if (connections.teable.status === 'unconfigured') {
                    openConfigureDialog('teable', teableInputRef)
                  } else {
                    setActiveDialog('teable')
                  }
                }}
              >
                {connections.teable.status === 'unconfigured' ? '去配置' : '详情…'}
              </Button>
            </div>
          </div>
        </section>

        {/* 分组二：通知 */}
        <section aria-label="通知">
          <h2 className="pa-settings-group-title text-foreground">通知</h2>
          <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
            {/* 常驻行：启用通知 */}
            <div className="flex min-h-14 items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <div className="pa-settings-row-title text-foreground">启用通知</div>
                <div className="pa-settings-row-desc text-muted-foreground">
                  关闭后所有业务模块都不会向外发送通知
                </div>
              </div>
              <Switch
                checked={feishuEnabled}
                aria-label="启用通知"
                onCheckedChange={checked => void handleToggleNotificationEnabled(checked)}
              />
            </div>

            <div aria-hidden="true" className="mx-4 h-px bg-black/[0.06] dark:bg-white/[0.08]" />

            {/* 飞书机器人 */}
            <div
              role="button"
              tabIndex={0}
              data-settings-item="feishu"
              onClick={() => setActiveDialog('feishu')}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  setActiveDialog('feishu')
                }
              }}
              className="flex min-h-14 cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors outline-none hover:bg-surface-hover focus-visible:shadow-[var(--hig-focus-ring-inset)]"
            >
              <div className="min-w-0">
                <div className="pa-settings-row-title text-foreground">飞书机器人</div>
                <div className="pa-settings-row-desc mt-0.5 flex flex-wrap items-center gap-1.5 text-muted-foreground">
                  <ConnectionStatusDot status={feishuConnStatus} />
                  <span className={statusTextClass(feishuConnStatus)}>{feishuConnLabel}</span>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 shrink-0 rounded-md border-border-strong bg-surface-control px-2.5 text-xs font-medium"
                onClick={event => {
                  event.stopPropagation()
                  setActiveDialog('feishu')
                }}
              >
                配置…
              </Button>
            </div>

            <div aria-hidden="true" className="mx-4 h-px bg-black/[0.06] dark:bg-white/[0.08]" />

            {/* 通知规则（二级子页） */}
            <button
              type="button"
              data-settings-item="rules"
              onClick={() => openSettingsRoute({ item: 'rules' })}
              className="flex min-h-14 w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors outline-none hover:bg-surface-hover focus-visible:shadow-[var(--hig-focus-ring-inset)]"
            >
              <div className="min-w-0">
                <div className="pa-settings-row-title text-foreground">通知规则</div>
                <div className="pa-settings-row-desc mt-0.5 text-muted-foreground tabular-nums">
                  已启用 {enabledRulesCount} / {rules.length} 条
                </div>
              </div>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </button>
          </div>
        </section>

      {/* 分组三：外观 */}
      <section aria-label="外观">
        <h2 className="pa-settings-group-title text-foreground">外观</h2>
        <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
          <div className="flex min-h-14 items-center justify-between gap-4 px-4 py-3">
            <div className="pa-settings-row-title text-foreground">外观主题</div>
            <Tabs
              value={theme}
              onValueChange={value => {
                if (value === 'light' || value === 'dark' || value === 'system') {
                  setTheme(value)
                }
              }}
            >
              <TabsList aria-label="外观主题选择">
                <TabsTrigger value="light">浅色</TabsTrigger>
                <TabsTrigger value="dark">深色</TabsTrigger>
                <TabsTrigger value="system">跟随系统</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </div>
      </section>

      {/* 分组四：关于 */}
      <section aria-label="关于">
        <h2 className="pa-settings-group-title text-foreground">关于</h2>
        <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
          <div className="flex min-h-12 items-center justify-between gap-4 px-4 py-3">
            <span className="pa-settings-row-title text-foreground">版本</span>
            <span className="text-xs text-text-secondary tabular-nums">
              {settingsState?.version || '—'}
            </span>
          </div>
          <div aria-hidden="true" className="mx-4 h-px bg-black/[0.06] dark:bg-white/[0.08]" />
          <div
            role="button"
            tabIndex={0}
            data-settings-item="diagnostics"
            onClick={() => setActiveDialog('diagnostics')}
            onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                setActiveDialog('diagnostics')
              }
            }}
            className="flex min-h-12 cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors outline-none hover:bg-surface-hover focus-visible:shadow-[var(--hig-focus-ring-inset)]"
          >
            <span className="pa-settings-row-title text-foreground">诊断信息</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 rounded-md border-border-strong bg-surface-control px-2.5 text-xs font-medium"
              onClick={event => {
                event.stopPropagation()
                setActiveDialog('diagnostics')
              }}
            >
              查看…
            </Button>
          </div>
        </div>
      </section>
      </div>

      {statusMessage && (
        <p role="status" aria-live="polite" className="mt-4 pl-1 text-xs text-muted-foreground">
          {statusMessage}
        </p>
      )}

      {/* 腾讯文档连接弹窗 */}
      <Dialog open={activeDialog === 'tencent'} onOpenChange={open => { if (!open) setActiveDialog(null) }}>
        <DialogContent className="rounded-xl sm:max-w-[480px]">
          <DialogHeader>
            <div className="flex items-center gap-2.5 pr-6">
              <DialogTitle>腾讯文档连接</DialogTitle>
              <span className="inline-flex items-center gap-1.5 text-xs">
                <ConnectionStatusDot status={connections.tencent.status} />
                <span className={statusTextClass(connections.tencent.status)}>
                  {tencentWaiting ? '等待扫码登录…' : connections.tencent.summary}
                </span>
              </span>
            </div>
            <DialogDescription className="sr-only">管理腾讯文档登录会话与权限检测</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div className="overflow-hidden rounded-xl border border-border bg-surface-group">
              <div className="flex items-center justify-between gap-4 px-4 py-2.5">
                <span className="text-muted-foreground">平台地址</span>
                <span className="text-foreground">{TENCENT_PORTAL_URL}</span>
              </div>
              <div aria-hidden="true" className="mx-4 h-px bg-black/[0.06] dark:bg-white/[0.08]" />
              <div className="flex items-center justify-between gap-4 px-4 py-2.5">
                <span className="text-muted-foreground">上次验证时间</span>
                <span className="text-foreground tabular-nums">{connections.tencent.verifiedAt || '尚未验证'}</span>
              </div>
              <div aria-hidden="true" className="mx-4 h-px bg-black/[0.06] dark:bg-white/[0.08]" />
              <div className="flex items-center justify-between gap-4 px-4 py-2.5">
                <span className="text-muted-foreground">引用模块</span>
                <ModuleReferenceTags modules={GLOBAL_CONNECTION_MODULES.tencent} />
              </div>
            </div>
            {tencentError && <InlineErrorBanner error={tencentError} />}
          </div>
          <DialogFooter className="flex-wrap items-center justify-between gap-2 sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!!busyOp || tencentChecking}
              className="h-7 px-2.5 text-xs text-danger-text hover:text-danger-text"
              onClick={() => void handleClearTencent()}
            >
              清除登录态
            </Button>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!!busyOp || tencentChecking}
                className="h-7 border-border-strong bg-surface-control px-3 text-xs"
                onClick={() => void handleVerifyTencent()}
              >
                {busyOp === 'settings.tencentSessionVerify' && (
                  <LoaderCircle className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />
                )}
                <span>检测状态</span>
              </Button>
              {tencentWaiting ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 border-border-strong bg-surface-control px-3 text-xs"
                  onClick={() => void handleCancelTencentLogin()}
                >
                  取消
                </Button>
              ) : (
                <Button
                  type="button"
                  variant={connections.tencent.status === 'ready' ? 'outline' : 'default'}
                  size="sm"
                  disabled={!!busyOp || tencentChecking}
                  className={cn(
                    'h-7 px-3 text-xs',
                    connections.tencent.status === 'ready' && 'border-border-strong bg-surface-control',
                  )}
                  onClick={handleBeginTencentLogin}
                >
                  {connections.tencent.status === 'ready' ? '重新扫码登录' : '扫码登录'}
                </Button>
              )}
              <Button type="button" variant="ghost" size="sm" className="h-7 px-2.5 text-xs" onClick={() => setActiveDialog(null)}>
                关闭
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 内网系统 / 帆软连接弹窗 */}
      <Dialog open={activeDialog === 'intranet'} onOpenChange={open => { if (!open) setActiveDialog(null) }}>
        <DialogContent className="rounded-xl sm:max-w-[480px]">
          <DialogHeader>
            <div className="flex items-center gap-2.5 pr-6">
              <DialogTitle>内网系统 / 帆软</DialogTitle>
              <span className="inline-flex items-center gap-1.5 text-xs">
                <ConnectionStatusDot status={connections.intranet.status} />
                <span className={statusTextClass(connections.intranet.status)}>{connections.intranet.summary}</span>
              </span>
            </div>
            <DialogDescription className="sr-only">配置内网系统与帆软报表登录凭据</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <label className="block space-y-1.5">
              <span className="block font-medium text-foreground">内网基地址</span>
              <Input
                ref={intranetInputRef}
                aria-label="内网基地址"
                value={intranetUrl}
                placeholder="https://report.internal.local"
                className="pa-settings-control border-border-strong bg-input font-mono text-xs"
                onChange={e => {
                  setIntranetUrlDirty(true)
                  setIntranetUrl(e.target.value)
                }}
                onBlur={e => setIntranetUrl(cleanEndpointInput(e.target.value))}
                onPaste={e => {
                  const pasted = e.clipboardData.getData('text')
                  if (pasted) {
                    e.preventDefault()
                    setIntranetUrlDirty(true)
                    setIntranetUrl(cleanEndpointInput(pasted))
                  }
                }}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="block font-medium text-foreground">账号</span>
              <Input
                aria-label="账号"
                autoComplete="off"
                value={intranetUsername}
                placeholder="请输入内网登录账号"
                className="pa-settings-control border-border-strong bg-input text-xs"
                onChange={e => {
                  setIntranetUsernameDirty(true)
                  setIntranetUsername(e.target.value)
                }}
                onBlur={e => setIntranetUsername(e.target.value.trim())}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="block font-medium text-foreground">密码</span>
              <span className="block text-muted-foreground">使用 Windows 当前用户加密保存</span>
              <Input
                aria-label="密码"
                type="password"
                autoComplete="off"
                placeholder="请输入内网登录密码"
                className="pa-settings-control border-border-strong bg-input text-xs"
                value={
                  intranetPasswordChanged
                    ? intranetPassword
                    : intranetHasPassword
                      ? MASKED_CREDENTIAL
                      : ''
                }
                onFocus={e => {
                  if (!intranetPasswordChanged && intranetHasPassword) {
                    e.currentTarget.select()
                  }
                }}
                onChange={e => {
                  setIntranetPasswordChanged(true)
                  setIntranetPassword(e.target.value)
                }}
              />
            </label>
            <div className="flex items-center justify-between gap-4 pt-1">
              <span className="text-muted-foreground">引用模块</span>
              <ModuleReferenceTags modules={GLOBAL_CONNECTION_MODULES.intranet} />
            </div>
            {intranetError && <InlineErrorBanner error={intranetError} />}
          </div>
          <DialogFooter className="flex-wrap items-center justify-between gap-2 sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!!busyOp || intranetChecking}
              className="h-7 px-2.5 text-xs text-danger-text hover:text-danger-text"
              onClick={() => void handleClearIntranet()}
            >
              清除会话
            </Button>
            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" size="sm" className="h-7 px-2.5 text-xs" onClick={() => setActiveDialog(null)}>
                关闭
              </Button>
              <Button
                type="button"
                variant={intranetDraftDirty ? 'default' : 'outline'}
                size="sm"
                disabled={!!busyOp || intranetChecking}
                className={cn(
                  'h-7 px-3 text-xs',
                  !intranetDraftDirty && 'border-border-strong bg-surface-control',
                )}
                onClick={() => void handleSaveIntranet()}
              >
                {busyOp === 'report.saveConfig' && (
                  <LoaderCircle className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />
                )}
                <span>测试并保存</span>
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Teable 数据库连接弹窗 */}
      <Dialog open={activeDialog === 'teable'} onOpenChange={open => { if (!open) setActiveDialog(null) }}>
        <DialogContent className="rounded-xl sm:max-w-[500px]">
          <DialogHeader>
            <div className="flex items-center gap-2.5 pr-6">
              <DialogTitle>{provider} 数据库</DialogTitle>
              <span className="inline-flex items-center gap-1.5 text-xs tabular-nums">
                <ConnectionStatusDot status={connections.teable.status} />
                <span className={statusTextClass(connections.teable.status)}>{connections.teable.summary}</span>
              </span>
            </div>
            <DialogDescription className="sr-only">配置数据库连接与同步数据源目录</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            {provider === 'Teable' ? (
              <label className="block space-y-1.5">
                <span className="block font-medium text-foreground">实例地址</span>
                <span className="block text-muted-foreground">本机实例允许 HTTP，远程实例使用 HTTPS</span>
                <Input
                  ref={teableInputRef}
                  aria-label="实例地址"
                  value={teableUrl}
                  placeholder="https://app.teable.cn"
                  className="pa-settings-control border-border-strong bg-input font-mono text-xs"
                  onChange={e => {
                    setTeableUrlDirty(true)
                    setTeableUrl(e.target.value)
                  }}
                  onBlur={e => setTeableUrl(cleanEndpointInput(e.target.value))}
                  onPaste={e => {
                    const pasted = e.clipboardData.getData('text')
                    if (pasted) {
                      e.preventDefault()
                      setTeableUrlDirty(true)
                      setTeableUrl(cleanEndpointInput(pasted))
                    }
                  }}
                />
              </label>
            ) : (
              <label className="block space-y-1.5">
                <span className="block font-medium text-foreground">根页面 ID</span>
                <Input
                  ref={teableInputRef}
                  aria-label="根页面 ID"
                  value={teableRootPageId}
                  className="pa-settings-control border-border-strong bg-input font-mono text-xs"
                  onChange={e => {
                    setTeableUrlDirty(true)
                    setTeableRootPageId(e.target.value)
                  }}
                />
              </label>
            )}
            <label className="block space-y-1.5">
              <span className="block font-medium text-foreground">API 令牌</span>
              <span className="block text-muted-foreground">使用 Windows 当前用户加密后保存在本机</span>
              <Input
                aria-label="API 令牌"
                type="password"
                autoComplete="off"
                placeholder={`输入 ${provider} API Token`}
                className="pa-settings-control border-border-strong bg-input text-xs"
                value={
                  teableTokenChanged
                    ? teableToken
                    : settingsState?.notion.configured
                      ? MASKED_CREDENTIAL
                      : ''
                }
                onFocus={e => {
                  if (!teableTokenChanged && settingsState?.notion.configured) {
                    e.currentTarget.select()
                  }
                }}
                onChange={e => {
                  setTeableTokenChanged(true)
                  setTeableToken(e.target.value)
                }}
              />
            </label>
            <div className="flex items-center justify-between gap-4 pt-1">
              <span className="text-muted-foreground">数据源缓存</span>
              <span className="text-text-secondary tabular-nums">
                {settingsState ? `${settingsState.notion.dataSourceCount} 个` : '—'} ·{' '}
                {settingsState?.notion.lastSyncedAt || '尚未同步'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-muted-foreground">引用模块</span>
              <ModuleReferenceTags modules={GLOBAL_CONNECTION_MODULES.teable} />
            </div>
            {teableTestFeedback && (
              <p role="status" className={cn('m-0 text-xs', teableTestFeedback.ok ? 'text-ok-text' : 'text-danger-text')}>
                {teableTestFeedback.message}
              </p>
            )}
            {teableError && <InlineErrorBanner error={teableError} />}
          </div>
          <DialogFooter className="flex-wrap items-center justify-between gap-2 sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!!busyOp || teableChecking}
              className="h-7 px-2.5 text-xs text-danger-text hover:text-danger-text"
              onClick={() => void handleClearTeable()}
            >
              清空凭据
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!!busyOp || teableChecking}
                className="h-7 border-border-strong bg-surface-control px-3 text-xs"
                onClick={() => void handleTestTeable()}
              >
                测试连接
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!!busyOp || teableChecking}
                className="h-7 border-border-strong bg-surface-control px-3 text-xs"
                onClick={() => void handleSaveTeable('settings.refreshDataSources')}
              >
                刷新数据源
              </Button>
              <Button
                type="button"
                variant={teableDraftDirty ? 'default' : 'outline'}
                size="sm"
                disabled={!teableDraftDirty || !!busyOp || teableChecking}
                className={cn(
                  'h-7 px-3 text-xs',
                  !teableDraftDirty && 'border-border-strong bg-surface-control',
                )}
                onClick={() => void handleSaveTeable('settings.saveConnection')}
              >
                保存并连接
              </Button>
              <Button type="button" variant="ghost" size="sm" className="h-7 px-2.5 text-xs" onClick={() => setActiveDialog(null)}>
                关闭
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 飞书机器人配置弹窗 */}
      <Dialog open={activeDialog === 'feishu'} onOpenChange={open => { if (!open) setActiveDialog(null) }}>
        <DialogContent className="rounded-xl sm:max-w-[500px]">
          <DialogHeader>
            <div className="flex items-center gap-2.5 pr-6">
              <DialogTitle>飞书机器人</DialogTitle>
              <span className="inline-flex items-center gap-1.5 text-xs">
                <ConnectionStatusDot status={feishuConnStatus} />
                <span className={statusTextClass(feishuConnStatus)}>{feishuConnLabel}</span>
              </span>
            </div>
            <DialogDescription className="sr-only">配置飞书企业自建应用与通知接收目标</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <label className="block space-y-1.5">
              <span className="block font-medium text-foreground">App ID</span>
              <Input
                aria-label="App ID"
                autoComplete="off"
                placeholder="cli_..."
                className="pa-settings-control border-border-strong bg-input font-mono text-xs"
                value={feishuAppId}
                onChange={e => {
                  setFeishuAppIdDirty(true)
                  setFeishuAppId(e.target.value)
                }}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="block font-medium text-foreground">App Secret</span>
              <span className="block text-muted-foreground">使用 Windows 当前用户加密保存</span>
              <Input
                aria-label="App Secret"
                type="password"
                autoComplete="off"
                placeholder="请输入飞书应用 App Secret"
                className="pa-settings-control border-border-strong bg-input text-xs"
                value={
                  feishuAppSecretChanged
                    ? feishuAppSecret
                    : notification?.hasAppSecret
                      ? MASKED_CREDENTIAL
                      : ''
                }
                onFocus={e => {
                  if (!feishuAppSecretChanged && notification?.hasAppSecret) {
                    e.currentTarget.select()
                  }
                }}
                onChange={e => {
                  setFeishuAppSecretChanged(true)
                  setFeishuAppSecret(e.target.value)
                }}
              />
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <span className="block font-medium text-foreground">接收目标类型</span>
                <Tabs
                  value={feishuReceiveIdType}
                  onValueChange={value => {
                    if (value === 'chat_id' || value === 'open_id') {
                      setFeishuReceiveTypeDirty(true)
                      setFeishuReceiveIdType(value)
                    }
                  }}
                >
                  <TabsList aria-label="接收目标类型">
                    <TabsTrigger value="chat_id">群聊</TabsTrigger>
                    <TabsTrigger value="open_id">个人</TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>
              <label className="block space-y-1.5 sm:col-span-2">
                <span className="block font-medium text-foreground">接收目标 ID</span>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    aria-label="接收目标 ID"
                    autoComplete="off"
                    placeholder={feishuReceiveIdType === 'open_id' ? 'ou_...' : 'oc_...'}
                    className="pa-settings-control min-w-0 flex-1 border-border-strong bg-input font-mono text-xs"
                    value={feishuReceiveId}
                    onChange={e => {
                      setFeishuReceiveIdDirty(true)
                      setFeishuReceiveId(e.target.value)
                    }}
                  />
                  {feishuCapturing ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="pa-settings-control border-border-strong bg-surface-control px-3 text-xs"
                      onClick={() => {
                        setFeishuCapturing(false)
                        setFeishuCaptureNotice('')
                        cancelFeishuReceiveIdCapture?.()
                      }}
                    >
                      取消
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={feishuWs.status !== 'connected' || !!busyOp}
                      className="pa-settings-control border-border-strong bg-surface-control px-3 text-xs"
                      onClick={() => {
                        setFeishuCapturing(true)
                        setFeishuCaptureNotice('请在飞书给机器人发一条消息…')
                        startFeishuReceiveIdCapture?.()
                      }}
                    >
                      发消息自动获取
                    </Button>
                  )}
                </div>
                {feishuCapturing ? (
                  <p className="m-0 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    <span>{feishuCaptureNotice || '请在飞书给机器人发一条消息…'}</span>
                  </p>
                ) : feishuWs.status !== 'connected' ? (
                  <p className="m-0 text-xs text-muted-foreground">
                    请先保存 App ID 和 App Secret 并等待长连接在线后再自动获取
                  </p>
                ) : feishuCaptureNotice ? (
                  <p className="m-0 text-xs text-muted-foreground">{feishuCaptureNotice}</p>
                ) : null}
              </label>
            </div>
            <label className="block space-y-1.5">
              <span className="block font-medium text-foreground">默认备注名</span>
              <Input
                aria-label="默认备注名"
                placeholder="生产管理群"
                className="pa-settings-control border-border-strong bg-input text-xs"
                value={feishuChannelName}
                onChange={e => {
                  setFeishuChannelDirty(true)
                  setFeishuChannelName(e.target.value)
                }}
              />
            </label>
            <p className="m-0 text-xs text-muted-foreground">
              电脑关机时发不出告警；软件未打开时，飞书卡片内的重试按钮无响应。
            </p>
            {notification?.status && (
              <p className="m-0 text-xs text-muted-foreground tabular-nums">
                {notification.status}
                {notification.checkedAt ? ` · ${notification.checkedAt}` : ''}
              </p>
            )}
            {feishuInlineError && <InlineErrorBanner error={feishuInlineError} />}
          </div>
          <DialogFooter className="flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!!busyOp}
              className="h-7 border-border-strong bg-surface-control px-3 text-xs"
              onClick={() => void handleSaveFeishu('settings.testNotification')}
            >
              发送测试
            </Button>
            <Button
              type="button"
              variant={feishuDraftDirty ? 'default' : 'outline'}
              size="sm"
              disabled={!feishuDraftDirty || !!busyOp}
              className={cn(
                'h-7 px-3 text-xs',
                !feishuDraftDirty && 'border-border-strong bg-surface-control',
              )}
              onClick={() => void handleSaveFeishu('settings.saveNotification')}
            >
              保存设置
            </Button>
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2.5 text-xs" onClick={() => setActiveDialog(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 诊断信息弹窗 */}
      <Dialog open={activeDialog === 'diagnostics'} onOpenChange={open => { if (!open) setActiveDialog(null) }}>
        <DialogContent className="rounded-xl sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle>诊断信息</DialogTitle>
            <DialogDescription className="sr-only">查看当前运行环境与本地凭据保护信息</DialogDescription>
          </DialogHeader>
          <div className="overflow-hidden rounded-xl border border-border bg-surface-group text-xs">
            {[
              { label: '应用版本', value: settingsState?.version || '—', tabular: true },
              { label: '运行容器', value: 'Electron + .NET Sidecar', tabular: false },
              { label: '用户界面', value: 'React + TypeScript', tabular: false },
              { label: '本地数据保护', value: 'Windows 当前用户加密', tabular: false },
            ].map((row, idx) => (
              <div key={row.label}>
                {idx > 0 && <div aria-hidden="true" className="mx-4 h-px bg-black/[0.06] dark:bg-white/[0.08]" />}
                <div className="flex items-center justify-between gap-4 px-4 py-2.5">
                  <span className="text-muted-foreground">{row.label}</span>
                  <span className={cn('text-foreground', row.tabular && 'tabular-nums')}>{row.value}</span>
                </div>
              </div>
            ))}
          </div>
          <DialogFooter className="flex-wrap items-center justify-between gap-2 sm:justify-between">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 border-border-strong bg-surface-control px-3 text-xs"
              onClick={() => {
                const text = [
                  `应用版本: ${settingsState?.version || '—'}`,
                  '运行容器: Electron + .NET Sidecar',
                  '用户界面: React + TypeScript',
                  '本地数据保护: Windows 当前用户加密',
                ].join('\n')
                void navigator.clipboard?.writeText(text)
                  .then(() => setStatusMessage('已复制诊断信息。'))
                  .catch(() => setStatusMessage('复制诊断信息失败。'))
              }}
            >
              <Copy className="size-3.5" aria-hidden="true" />
              复制诊断信息
            </Button>
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2.5 text-xs" onClick={() => setActiveDialog(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TencentLoginDialog
        open={tencentLoginOpen}
        documentUrl={TENCENT_PORTAL_URL}
        onOpenChange={nextOpen => {
          if (!nextOpen && tencentLoginOpen) {
            void handleCancelTencentLogin()
          }
        }}
        onVerified={handleTencentVerified}
      />
    </PageShell>
  )
}
