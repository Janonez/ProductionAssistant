import * as DefaultLark from '@larksuiteoapi/node-sdk';

const SAFE_RETRY_ACTIONS = new Set(['group_submission_retry']);

function normalizeState(status, message = '', detail = '') {
  return {
    status,
    message,
    detail,
    updatedAt: new Date().toISOString(),
  };
}

function toast(type, content) {
  return { toast: { type, content } };
}

function redactSecret(text, appSecret) {
  if (!text) return '';
  const str = String(text);
  return appSecret ? str.replaceAll(appSecret, '***') : str;
}

export function createFeishuWsManager({
  invokeSidecar,
  onStateChange = () => {},
  onCaptureEvent = () => {},
  captureTimeoutMs = 60_000,
  stopDrainTimeoutMs = 5_000,
  log = () => {},
  sdk = DefaultLark,
} = {}) {
  let state = normalizeState('unconfigured', '未配置飞书长连接');
  let activeClient = null;
  let activeKey = '';
  let syncQueue = Promise.resolve();
  let stopped = false;
  let captureMode = false;
  let captureTimer = null;
  const inFlightCardTasks = new Set();

  function setState(status, message, detail = '') {
    state = normalizeState(status, message, detail);
    try {
      onStateChange(state);
    } catch {
      // Ignore renderer broadcast errors during shutdown.
    }
    return state;
  }

  function getState() {
    return state;
  }

  function emitCapture(evt) {
    try {
      onCaptureEvent(evt);
    } catch {
      // Ignore renderer broadcast errors during shutdown.
    }
  }

  function clearCaptureTimer() {
    if (captureTimer) {
      clearTimeout(captureTimer);
      captureTimer = null;
    }
  }

  function cancelReceiveIdCapture(silent = false) {
    const wasCapturing = captureMode;
    captureMode = false;
    clearCaptureTimer();
    if (wasCapturing && !silent) {
      log('feishu-capture-cancelled');
      emitCapture({ status: 'cancelled' });
    }
  }

  function startReceiveIdCapture() {
    if (stopped || state.status !== 'connected') {
      emitCapture({
        status: 'error',
        message: '请先保存 App ID 和 App Secret 并等待长连接在线。',
      });
      return false;
    }

    clearCaptureTimer();
    captureMode = true;
    captureTimer = setTimeout(() => {
      if (!captureMode) return;
      captureMode = false;
      captureTimer = null;
      log('feishu-capture-timeout');
      emitCapture({ status: 'timeout', message: '等待消息超时，请重试。' });
    }, captureTimeoutMs);
    captureTimer.unref?.();

    log('feishu-capture-started');
    emitCapture({ status: 'waiting' });
    return true;
  }

  async function stopActiveClient() {
    cancelReceiveIdCapture(true);
    const previous = activeClient;
    activeClient = null;
    activeKey = '';
    if (!previous) return;
    try {
      if (typeof previous.close === 'function') {
        await previous.close();
      } else if (typeof previous.stop === 'function') {
        await previous.stop();
      }
    } catch {
      // Best-effort shutdown of previous WSClient instance.
    }
  }

  async function handleCardAction(event) {
    if (stopped) {
      return toast('warning', '软件正在退出，请稍后再试');
    }

    const value = event?.action?.value;
    const action = typeof value?.action === 'string' ? value.action.trim() : '';

    // 安全红线：仅放行白名单安全重试动作，严禁执行冲突覆盖、补数据或扫码登录。
    if (!SAFE_RETRY_ACTIONS.has(action)) {
      log('feishu-card-action-rejected', { action: action || '<empty>' });
      return toast('warning', '请回到桌面端处理');
    }

    const targetDate = typeof value?.targetDate === 'string' ? value.targetDate.trim() : '';
    const documentId = typeof value?.documentId === 'string' ? value.documentId.trim() : '';
    const businessIds = Array.isArray(value?.businessIds)
      ? value.businessIds.filter(id => typeof id === 'string' && id.trim().length > 0)
      : undefined;

    if (!targetDate) {
      log('feishu-card-action-invalid', { reason: 'missing-target-date' });
      return toast('warning', '请回到桌面端处理');
    }

    log('feishu-card-retry-accepted', { targetDate, hasDocumentId: Boolean(documentId) });

    // 异步通过 Sidecar 单次安全重试入口执行：只读对账转正 + 仅补填安全空格，绝不重放 uncertain 或调用 authorizeConflict。
    let taskPromise;
    taskPromise = (async () => {
      try {
        await invokeSidecar(
          'groupSubmission.executeRun',
          {
            mode: 'feishu_safe_retry',
            ...(documentId ? { documentId } : {}),
            targetDate,
            ...(businessIds && businessIds.length > 0 ? { businessIds } : {}),
          },
          120_000,
        );
        log('feishu-card-retry-completed', { targetDate });
      } catch (error) {
        log('feishu-card-retry-failed', {
          targetDate,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        inFlightCardTasks.delete(taskPromise);
      }
    })();
    inFlightCardTasks.add(taskPromise);

    return toast('info', '已收到重试请求，正在安全执行…');
  }

  function handleMessageReceive(event) {
    if (!captureMode) return;
    if (event?.sender?.sender_type === 'app') return;

    const chatType = event?.message?.chat_type;
    let receiveId = '';
    let receiveIdType = '';

    if (chatType === 'p2p') {
      receiveId = typeof event?.sender?.sender_id?.open_id === 'string'
        ? event.sender.sender_id.open_id.trim()
        : '';
      receiveIdType = 'open_id';
    } else if (chatType === 'group') {
      receiveId = typeof event?.message?.chat_id === 'string'
        ? event.message.chat_id.trim()
        : '';
      receiveIdType = 'chat_id';
    } else {
      return;
    }

    if (!receiveId) return;

    captureMode = false;
    clearCaptureTimer();
    log('feishu-capture-succeeded', { receiveIdType });
    emitCapture({ status: 'captured', receiveId, receiveIdType });
  }

  async function applyCredentials(credentials) {
    if (stopped) return state;

    const enabled = Boolean(credentials?.enabled);
    const appId = typeof credentials?.appId === 'string' ? credentials.appId.trim() : '';
    const appSecret = typeof credentials?.appSecret === 'string' ? credentials.appSecret.trim() : '';

    if (!enabled || !appId || !appSecret) {
      await stopActiveClient();
      return setState('unconfigured', enabled ? '未配置飞书应用凭据' : '通知渠道已关闭');
    }

    const nextKey = `${appId}\0${appSecret}`;
    if (activeClient && activeKey === nextKey && state.status === 'connected') {
      return state;
    }

    await stopActiveClient();
    setState('connecting', '正在连接飞书长连接…');

    try {
      const dispatcher = new sdk.EventDispatcher({}).register({
        'card.action.trigger': async event => handleCardAction(event),
        'im.message.receive_v1': async event => {
          handleMessageReceive(event);
        },
      });

      const wsClient = new sdk.WSClient({
        appId,
        appSecret,
        loggerLevel: sdk.LoggerLevel?.error ?? 4,
      });

      activeClient = wsClient;
      activeKey = nextKey;

      await wsClient.start({ eventDispatcher: dispatcher });

      if (activeClient !== wsClient || stopped) {
        try {
          if (typeof wsClient.close === 'function') await wsClient.close();
        } catch {}
        return state;
      }

      log('feishu-ws-connected', { appId });
      return setState('connected', '长连接在线');
    } catch (error) {
      await stopActiveClient();
      const detail = redactSecret(error instanceof Error ? error.stack || error.message : String(error), appSecret);
      log('feishu-ws-disconnected', { appId, error: redactSecret(error?.message || String(error), appSecret) });
      return setState('disconnected', '长连接已断开，请检查应用凭据与网络连通性。', detail);
    }
  }

  function syncCredentials(credentials) {
    syncQueue = syncQueue
      .catch(() => {})
      .then(() => applyCredentials(credentials));
    return syncQueue;
  }

  async function stop() {
    stopped = true;
    await stopActiveClient();
    if (inFlightCardTasks.size > 0) {
      let timer;
      await Promise.race([
        Promise.allSettled([...inFlightCardTasks]),
        new Promise(resolve => {
          timer = setTimeout(resolve, stopDrainTimeoutMs);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    return setState('unconfigured', '长连接已停止');
  }

  return {
    getState,
    syncCredentials,
    handleCardAction,
    handleMessageReceive,
    startReceiveIdCapture,
    cancelReceiveIdCapture,
    stop,
  };
}
