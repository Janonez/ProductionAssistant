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
  log = () => {},
  sdk = DefaultLark,
} = {}) {
  let state = normalizeState('unconfigured', '未配置飞书长连接');
  let activeClient = null;
  let activeKey = '';
  let syncQueue = Promise.resolve();
  let stopped = false;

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

  async function stopActiveClient() {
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

    // 异步通过 Sidecar 安全执行：仅允许 prepareRun + 无冲突覆盖 executeRun，绝不调用 authorizeConflict。
    setTimeout(() => {
      void (async () => {
        try {
          const plan = await invokeSidecar('groupSubmission.prepareRun', {
            ...(documentId ? { documentId } : {}),
            targetDate,
            ...(businessIds && businessIds.length > 0 ? { businessIds } : {}),
            trigger: 'scheduled',
          });
          if (plan?.planToken) {
            await invokeSidecar('groupSubmission.executeRun', {
              planToken: plan.planToken,
              conflictDecisions: null,
            });
          }
          log('feishu-card-retry-completed', { targetDate });
        } catch (error) {
          log('feishu-card-retry-failed', {
            targetDate,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      })();
    }, 0);

    return toast('info', '已收到重试请求，正在安全执行…');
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
    return setState('unconfigured', '长连接已停止');
  }

  return {
    getState,
    syncCredentials,
    handleCardAction,
    stop,
  };
}
