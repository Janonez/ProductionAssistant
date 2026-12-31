'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, protocol, Tray } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parseEnvironment, parseDeploymentRoot, resolveSidecarPath, resolveDistRoot, resolveUserDataDir } = require('./lib/environment');
const { newLoadId, isCurrentLoad, buildDocumentUrl, classify } = require('./lib/router');
const { checkSender } = require('./lib/sender-check');
const { resolveFile } = require('./lib/file-resolver');
const { SidecarClient } = require('./lib/sidecar-client');
const { resolveRendererBuild, compareInstanceBuild } = require('./lib/renderer-build');
const { isBlockedRendererOperation } = require('./lib/preload-guard');

const PROTOCOL_HOST = 'app';
const INDEX_PATH = '/index.html';
const documentUrl = `pa://${PROTOCOL_HOST}${INDEX_PATH}`;

function hasBackgroundFlag(argv) {
  return Array.isArray(argv) && argv.some(arg => {
    if (typeof arg !== 'string') return false;
    const normalized = arg.trim().toLowerCase();
    return normalized === '--background' || normalized === '--hidden';
  });
}

function resolveTrayIcon(executable) {
  const candidates = [
    executable ? path.resolve(path.dirname(executable), 'Assets', 'production-assistant-logo.ico') : '',
    path.resolve(__dirname, '..', 'ProductionAssistant.Assets', 'production-assistant-logo.ico'),
    path.resolve(__dirname, '..', 'ProductionAssistant.Assets', 'production-assistant-logo.png'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return nativeImage.createFromPath(candidate);
    }
  }
  return nativeImage.createEmpty();
}

function formatFeishuWsStatus(state) {
  switch (state?.status) {
    case 'connected':
      return '已连接';
    case 'connecting':
      return '连接中';
    case 'disconnected':
      return '未连接';
    default:
      return '未配置';
  }
}

function resolveLoginItemArgs() {
  return process.defaultApp
    ? [path.resolve(__dirname), '--environment', 'Production', '--background']
    : ['--environment', 'Production', '--background'];
}

function start() {
  const startupId = randomUUID();
  let environment;
  let userData;
  let renderer;
  try {
    environment = parseEnvironment(process.argv, process.env);
    userData = resolveUserDataDir(process.env, environment);
    renderer = resolveRendererBuild(resolveDistRoot(__dirname, process.env, process.argv));
  } catch (error) {
    dialog.showErrorBox('启动失败', error.message);
    app.exit(2);
    return;
  }
  fs.mkdirSync(userData, { recursive: true });
  app.setPath('userData', userData);
  app.setPath('sessionData', userData);
  const identityFile = path.join(userData, 'instance-identity.json');
  if (!app.requestSingleInstanceLock({ buildId: renderer.buildId, startupId, pid: process.pid })) {
    app.quit();
    return;
  }
  fs.writeFileSync(identityFile, JSON.stringify({ identityVersion: 1, startupId, buildId: renderer.buildId, pid: process.pid }));
  protocol.registerSchemesAsPrivileged([
    { scheme: 'pa', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);

  const logDirectory = path.join(userData, 'logs');
  const logFile = path.join(logDirectory, 'desktop.log');
  fs.mkdirSync(logDirectory, { recursive: true });
  const now = () => Math.round(process.uptime() * 1000);
  let logBytes = 0;
  try { logBytes = fs.statSync(logFile).size; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  function log(event, details = {}) {
    if (logBytes > 5242880) {
      fs.rmSync(logFile + '.1', { force: true });
      fs.renameSync(logFile, logFile + '.1');
      logBytes = 0;
    }
    const line = JSON.stringify({ timestamp: new Date().toISOString(), t: now(), event, startupId, electronPid: process.pid, environment, ...details }) + '\n';
    fs.appendFileSync(logFile, line, 'utf8');
    logBytes += Buffer.byteLength(line, 'utf8');
  }
  const deploymentRoot = typeof parseDeploymentRoot === 'function' ? parseDeploymentRoot(process.argv, process.env) : null;
  log('app-start', { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node,
    environment, platform: process.platform, arch: process.arch, buildId: renderer.buildId,
    resourceSource: process.env.PRODUCTIONASSISTANT_DIST ? 'explicit-override' : (deploymentRoot ? 'deployment-publish' : 'source-build') });
  let lastLoopT = now();
  const lagTimer = setInterval(() => {
    const t = now();
    const lagMs = t - lastLoopT - 200;
    lastLoopT = t;
    if (lagMs > 500) log('main-loop-lag', { lagMs });
  }, 200);
  lagTimer.unref();

  let mainWindow = null;
  let tray = null;
  let client;
  let currentLoadId;
  let loadStartT = 0;
  let resourceStats = { count: 0, totalMs: 0, maxMs: 0 };
  let isQuitting = false;
  let quitting = false;
  let quitDrainConfirmed = false;
  let rendererVerified = false;
  let feishuWsManager = null;
  let feishuInitTimer = null;
  let feishuWsState = { status: 'unconfigured', message: '未配置飞书长连接', detail: '', updatedAt: new Date().toISOString() };
  let internalRequestSeq = 0;
  const earlyRequests = [];
  const internalRequests = new Map();
  const openDialogs = new Set();
  const forwarded = new Map();
  const drainWaiters = new Set();
  function hasActiveIntranetSync() {
    for (const entry of forwarded.values()) {
      if (entry.operation === 'intranet.syncRow') return true;
    }
    return false;
  }
  function notifyDrainWaiters() {
    if (hasActiveIntranetSync()) return;
    for (const resolve of drainWaiters) resolve();
    drainWaiters.clear();
  }
  function waitForIntranetSyncDrain(timeoutMs = 30000) {
    if (!hasActiveIntranetSync()) return Promise.resolve();
    return new Promise(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        drainWaiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      drainWaiters.add(done);
    });
  }
  const sendToRenderer = (channel, ...args) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(channel, ...args);
    }
  };
  const emitToRenderer = message => {
    sendToRenderer('bridge:response', message);
  };
  const reply = message => {
    if (message && typeof message.id === 'string' && internalRequests.has(message.id)) {
      if (message.type === 'progress') return;
      const pendingInternal = internalRequests.get(message.id);
      internalRequests.delete(message.id);
      clearTimeout(pendingInternal.timer);
      if (message.ok) pendingInternal.resolve(message.data);
      else pendingInternal.reject(new Error(message.error || '内部服务调用失败。'));
      return;
    }
    if (message.type !== 'progress' && typeof message.ok === 'boolean') {
      const request = forwarded.get(message.id);
      if (request) {
        forwarded.delete(message.id);
        notifyDrainWaiters();
        log('request-done', { requestId: message.id, operation: request.operation, elapsedMs: now() - request.startedT, ok: message.ok, errorCode: message.errorCode });
        if (message.ok && (request.operation === 'settings.saveNotification' || request.operation === 'settings.testNotification')) {
          void refreshFeishuWsConnection();
        }
      }
    }
    emitToRenderer(message);
  };
  function invokeSidecarInternal(operation, payload = undefined, timeoutMs = 30000) {
    if (!client) return Promise.reject(new Error('本地服务尚未就绪。'));
    const id = `main-${++internalRequestSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        internalRequests.delete(id);
        reject(new Error(`内部服务调用超时: ${operation}`));
      }, timeoutMs);
      internalRequests.set(id, { resolve, reject, timer });
      const sent = client.send({
        id,
        line: JSON.stringify({ id, operation, payload }),
        timeoutMs,
      });
      if (!sent && internalRequests.has(id)) {
        internalRequests.delete(id);
        clearTimeout(timer);
        reject(new Error('本地服务不可用。'));
      }
    });
  }
  async function ensureFeishuWsManager() {
    if (feishuWsManager) return feishuWsManager;
    const mod = await import('./feishu-ws-runtime.mjs');
    feishuWsManager = mod.createFeishuWsManager({
      invokeSidecar: invokeSidecarInternal,
      log: (evt, details) => log(evt, details),
      onStateChange: nextState => {
        feishuWsState = nextState;
        emitToRenderer({ type: 'feishu.wsState', data: nextState });
        updateTrayMenu();
      },
      onCaptureEvent: evt => {
        emitToRenderer({ type: 'feishu.captureEvent', data: evt });
      },
    });
    return feishuWsManager;
  }
  async function refreshFeishuWsConnection() {
    try {
      const credentials = await invokeSidecarInternal('settings.getFeishuRuntimeCredentials');
      const enabled = Boolean(credentials?.enabled);
      const appId = typeof credentials?.appId === 'string' ? credentials.appId.trim() : '';
      const appSecret = typeof credentials?.appSecret === 'string' ? credentials.appSecret.trim() : '';
      const shouldConnect = enabled && Boolean(appId) && Boolean(appSecret);
      if (!shouldConnect && !feishuWsManager) {
        feishuWsState = {
          status: 'unconfigured',
          message: enabled ? '未配置飞书应用凭据' : '通知渠道已关闭',
          detail: '',
          updatedAt: new Date().toISOString(),
        };
        emitToRenderer({ type: 'feishu.wsState', data: feishuWsState });
        updateTrayMenu();
        return;
      }
      const manager = await ensureFeishuWsManager();
      await manager.syncCredentials(credentials);
    } catch (error) {
      log('feishu-ws-sync-failed', { error: error instanceof Error ? error.message : String(error) });
    }
  }
  function summarizeResources() {
    log('resource-summary', { ...resourceStats });
  }
  function fileNameForLog(source) {
    try { return path.basename(new URL(source).pathname); }
    catch { return path.basename(String(source).split(/[?#]/, 1)[0]); }
  }
  function loadDocument(reason) {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
    currentLoadId = newLoadId();
    rendererVerified = false;
    const target = buildDocumentUrl(reason === 'initial' ? '' : mainWindow.webContents.getURL(), currentLoadId);
    loadStartT = now();
    resourceStats = { count: 0, totalMs: 0, maxMs: 0 };
    log('load-start', { reason });
    mainWindow.loadURL(target).catch(error => log('load-error', { error: error.name }));
  }
  function reload() {
    log('reload-requested');
    loadDocument('reload');
  }
  function guardNavigation(event) {
    let allowed = false;
    try {
      const url = new URL(event.url);
      allowed = url.protocol === 'pa:' && url.host === PROTOCOL_HOST && url.pathname === INDEX_PATH;
    } catch {}
    if (!allowed) {
      event.preventDefault();
      log('navigation-rejected');
    }
  }
  async function pick(request) {
    const { id, operation } = request;
    if (!mainWindow || mainWindow.isDestroyed()) {
      reply({ id, ok: false, error: '当前主窗口未打开。' });
      return;
    }
    if (openDialogs.has(operation)) {
      reply({ id, ok: false, error: '选择对话框已打开，请先完成。' });
      return;
    }
    openDialogs.add(operation);
    const started = now();
    try {
      const options = operation === 'plan.pickFolder'
        ? { title: '选择挂网计划目录', properties: ['openDirectory'] }
        : { title: '选择生产会资料 Excel', properties: ['openFile'], filters: [{ name: 'Excel 工作簿', extensions: ['xlsx', 'xlsm', 'xls'] }] };
      log('dialog-open', { operation });
      const result = await dialog.showOpenDialog(mainWindow, options);
      reply({ id, ok: true, data: { path: result.canceled ? null : result.filePaths[0] ?? null } });
      log('dialog-finished', { operation, elapsedMs: now() - started, canceled: result.canceled });
    } catch (error) {
      reply({ id, ok: false, error: '选择对话框失败。' });
      log('dialog-failed', { operation, error: error.name });
    } finally {
      openDialogs.delete(operation);
    }
  }

  let versionPromptOpen = false;
  function updateTrayMenu() {
    if (!tray || tray.isDestroyed()) return;
    const envLabel = environment === 'Production' ? '生产版' : '测试版';
    const wsLabel = `${envLabel} · 飞书长连接：${formatFeishuWsStatus(feishuWsState)}`;
    const loginItemArgs = resolveLoginItemArgs();
    const openAtLogin = environment === 'Production'
      ? Boolean(app.getLoginItemSettings?.({ args: loginItemArgs })?.openAtLogin)
      : false;
    const autoStartItem = environment === 'Production'
      ? {
          label: '开机后台静默启动',
          type: 'checkbox',
          checked: openAtLogin,
          click: item => {
            app.setLoginItemSettings?.({ openAtLogin: Boolean(item.checked), args: loginItemArgs });
            updateTrayMenu();
          },
        }
      : {
          label: '开机后台静默启动（仅生产版可用）',
          type: 'checkbox',
          checked: false,
          enabled: false,
        };
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开主界面', click: () => showOrCreateMainWindow() },
      { label: wsLabel, enabled: false },
      { type: 'separator' },
      autoStartItem,
      { type: 'separator' },
      {
        label: '彻底退出',
        click: () => {
          void requestGracefulQuit();
        },
      },
    ]));
  }
  function createTray(executable) {
    if (tray && !tray.isDestroyed()) return;
    tray = new Tray(resolveTrayIcon(executable));
    tray.setToolTip(environment === 'Production' ? 'Metis' : 'Metis (测试版)');
    tray.on('click', () => showOrCreateMainWindow());
    tray.on('double-click', () => showOrCreateMainWindow());
    updateTrayMenu();
  }
  // Transparent overlay lets the HIG canvas and modal backdrops show through;
  // only symbolColor tracks the active light/dark theme.
  const titleBarOverlayColors = () => ({
    color: '#00000000',
    symbolColor: nativeTheme.shouldUseDarkColors ? '#F5F5F7' : '#1D1D1F',
  });
  const windowBackgroundColor = () => (nativeTheme.shouldUseDarkColors ? '#121215' : '#F4F5F8');
  function createWindow() {
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
    const win = new BrowserWindow({
      width: 1400, height: 860, minWidth: 960, minHeight: 600, title: 'Metis',
      titleBarStyle: 'hidden',
      titleBarOverlay: { ...titleBarOverlayColors(), height: 44 },
      backgroundColor: windowBackgroundColor(),
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
        preload: path.join(__dirname, 'preload.js'),
      },
    });
    mainWindow = win;
    log('window-created');
    win.once('show', () => log('window-shown'));
    if (win.isVisible()) log('window-shown');
    win.on('unresponsive', () => log('window-unresponsive'));
    win.on('responsive', () => log('window-responsive'));
    const contents = win.webContents;
    const updateTitleBar = () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitleBarOverlay(titleBarOverlayColors());
    };
    nativeTheme.on('updated', updateTitleBar);
    contents.on('did-start-loading', () => log('did-start-loading'));
    contents.on('dom-ready', () => log('dom-ready'));
    contents.on('did-finish-load', () => {
      log('did-finish-load', { sinceLoadMs: now() - loadStartT });
      summarizeResources();
    });
    contents.on('unresponsive', () => log('webcontents-unresponsive'));
    contents.on('responsive', () => log('webcontents-responsive'));
    contents.on('console-message', details => {
      if (![2, 3, 'warning', 'error'].includes(details.level)) return;
      log('console-message', { level: details.level, message: '<已省略>',
        sourceId: fileNameForLog(details.sourceId), lineNumber: details.lineNumber });
    });
    contents.on('will-navigate', guardNavigation);
    contents.on('will-redirect', guardNavigation);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    contents.session.setPermissionCheckHandler(() => false);
    contents.on('did-fail-load', (_event, errorCode, _description, _url, isMainFrame) => log('did-fail-load', { errorCode, isMainFrame }));
    contents.on('render-process-gone', (_event, details) => log('render-process-gone', { reason: details.reason, exitCode: details.exitCode }));
    const onBridgeMessage = (event, message) => {
      if (!mainWindow || mainWindow.isDestroyed() || contents.isDestroyed()) return;
      const sender = checkSender(event, { webContents: contents, url: documentUrl });
      if (!sender.ok) { log('ipc-rejected', { reason: sender.reason }); return; }
      const request = classify(message);
      if (request.kind === 'invalid') {
        log('request-invalid', { reason: request.reason });
        if (request.id) reply({ id: request.id, ok: false, error: '无效的界面请求。' });
      } else if (request.kind === 'theme') {
        nativeTheme.themeSource = request.theme;
        updateTitleBar();
      } else if (request.kind === 'service-status') {
        reply({ type: 'service.state', data: client ? client.snapshot : { state: 'Starting', protocolVersion: 1, startupId, pid: null, phase: 'spawn' } });
      } else if (request.kind === 'feishu-ws-status') {
        emitToRenderer({ type: 'feishu.wsState', data: feishuWsState });
      } else if (request.kind === 'feishu-capture-start') {
        if (!feishuWsManager) {
          emitToRenderer({ type: 'feishu.captureEvent', data: { status: 'error', message: '请先保存 App ID 和 App Secret 并等待长连接在线。' } });
        } else {
          feishuWsManager.startReceiveIdCapture();
        }
      } else if (request.kind === 'feishu-capture-cancel') {
        feishuWsManager?.cancelReceiveIdCapture();
      } else if (request.kind === 'restart') {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        void dialog.showMessageBox(mainWindow, { type: 'question', title: '重新启动应用', message: '重新启动将关闭当前窗口，请先保存正在编辑的内容。',
          buttons: ['取消', '重新启动'], defaultId: 0, cancelId: 0 }).then(result => {
          if (result.response === 1) { isQuitting = true; app.relaunch(); app.quit(); }
        });
      } else if (request.kind === 'ready') {
        if (isCurrentLoad(request.loadId, currentLoadId)) {
          if (message.buildId !== renderer.buildId) {
            rendererVerified = false;
            log('renderer-build-mismatch');
            dialog.showErrorBox('界面资源版本不匹配', '当前界面未获得业务访问权限。请运行完整 verify.ps1 后重新启动应用。');
            return;
          }
          rendererVerified = true;
          log('react-ready', { moduleEntryMs: request.moduleEntryMs, readyMs: request.readyMs, sinceLoadMs: now() - loadStartT });
          summarizeResources();
        }
        else log('ready-ignored');
      } else if (request.kind === 'local') {
        void pick(request);
      } else {
        if (isBlockedRendererOperation(request.operation)) {
          log('ipc-blocked-operation', { operation: request.operation });
          reply({ id: request.id, ok: false, error: '受限操作禁止由渲染进程调用。', errorCode: 'OPERATION_FORBIDDEN' });
          return;
        }
        if (!rendererVerified) {
          reply({ id: request.id, ok: false, error: '界面资源版本尚未确认，请重新加载。', errorCode: 'RENDERER_NOT_VERIFIED', retryable: true });
          return;
        }
        const operation = /^[A-Za-z0-9.]+$/.test(message.operation) ? message.operation : '<已省略>';
        forwarded.set(request.id, { operation, startedT: now() });
        log('request-forward', { requestId: request.id, operation });
        if (!client) {
          earlyRequests.push(request);
          return;
        }
        if (!client.send(request) && forwarded.has(request.id)) reply({ id: request.id, ok: false, error: '本地服务不可用，请重新启动应用。', errorCode: 'SIDECAR_UNAVAILABLE', state: client.snapshot.state, retryable: false });
      }
    };
    ipcMain.on('bridge:message', onBridgeMessage);
    const viewMenu = [
      { label: '重新加载', accelerator: 'F5', click: reload },
      { label: '重新加载', accelerator: 'CmdOrCtrl+R', visible: false, acceleratorWorksWhenHidden: true, click: reload },
    ];
    if (environment !== 'Production') viewMenu.push({ label: '开发者工具', role: 'toggleDevTools', accelerator: 'CmdOrCtrl+Shift+I' });
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: '视图', submenu: viewMenu }]));
    win.setMenuBarVisibility(false);
    win.on('close', event => {
      if (!isQuitting) {
        event.preventDefault();
        win.hide();
        log('window-hidden');
      }
    });
    win.on('closed', () => {
      feishuWsManager?.cancelReceiveIdCapture?.(true);
      ipcMain.removeListener('bridge:message', onBridgeMessage);
      nativeTheme.removeListener('updated', updateTitleBar);
      if (mainWindow === win) {
        mainWindow = null;
        rendererVerified = false;
      }
    });
    loadDocument('initial');
    return win;
  }
  function showOrCreateMainWindow() {
    if (isQuitting) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      return;
    }
    createWindow();
  }
  app.on('second-instance', (_event, commandLine, _cwd, candidate) => {
    if (hasBackgroundFlag(commandLine)) {
      log('second-instance-background-ignored');
      return;
    }
    showOrCreateMainWindow();
    const comparison = compareInstanceBuild(renderer.buildId, candidate);
    log('second-instance', { comparison });
    if (comparison === 'different' && !versionPromptOpen && mainWindow && !mainWindow.isDestroyed()) {
      versionPromptOpen = true;
      void dialog.showMessageBox(mainWindow, { type: 'info', title: '检测到新构建',
        message: '当前窗口仍运行旧构建。保存工作并关闭当前应用后，请重新执行启动命令以加载新构建。',
        detail: `当前构建：${renderer.buildId}`, buttons: ['继续使用当前窗口', '关闭当前应用'], defaultId: 0, cancelId: 0,
      }).then(result => { if (result.response === 1) { isQuitting = true; app.quit(); } }).finally(() => { versionPromptOpen = false; });
    }
  });
  app.on('window-all-closed', () => {});
  app.on('child-process-gone', (_event, details) => log('child-process-gone', {
    type: details.type, reason: details.reason, exitCode: details.exitCode,
  }));
  async function requestGracefulQuit() {
    if (quitting) return;
    if (!hasActiveIntranetSync()) {
      quitDrainConfirmed = true;
      isQuitting = true;
      if (tray && !tray.isDestroyed()) {
        tray.destroy();
        tray = null;
      }
      app.quit();
      return;
    }

    const dialogOptions = {
      type: 'warning',
      title: '内网同步正在进行',
      message: '当前有生产消息正在同步至内网日报，建议等待当前单条完成回写后再退出。',
      buttons: ['等待完成并退出', '强制退出', '取消退出'],
      defaultId: 0,
      cancelId: 2,
    };
    const choice = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showMessageBox(mainWindow, dialogOptions)
      : await dialog.showMessageBox(dialogOptions);

    if (choice.response === 2) return;
    if (choice.response === 0) {
      log('quit-drain-wait-start');
      await waitForIntranetSyncDrain(30000);
      log('quit-drain-wait-end');
    }
    quitDrainConfirmed = true;
    isQuitting = true;
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
      tray = null;
    }
    app.quit();
  }

  app.on('before-quit', event => {
    if (quitting) return;
    if (!quitDrainConfirmed && hasActiveIntranetSync()) {
      event.preventDefault();
      void requestGracefulQuit();
      return;
    }
    quitting = true;
    isQuitting = true;
    if (feishuInitTimer) {
      clearTimeout(feishuInitTimer);
      feishuInitTimer = null;
    }
    event.preventDefault();
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
      tray = null;
    }
    Promise.resolve()
      .then(() => feishuWsManager?.stop?.())
      .catch(error => { log('feishu-ws-stop-failed', { error: error?.message || String(error) }); })
      .then(() => client?.shutdown())
      .then(() => {
      try {
        if (JSON.parse(fs.readFileSync(identityFile, 'utf8')).startupId === startupId) fs.unlinkSync(identityFile);
      } catch (error) { if (error.code !== 'ENOENT') log('instance-identity-cleanup-failed', { error: error.name }); }
      app.exit(0);
    }, error => {
      log('sidecar-shutdown-failed', { errorCode: error.code || 'SIDECAR_SHUTDOWN_FAILED' });
      app.exit(1);
    });
  });

  app.whenReady().then(() => {
    log('app-ready');
    try { log('gpu-status', { features: app.getGPUFeatureStatus() }); }
    catch (error) { log('gpu-status', { error: error.name }); }
    // Fixed for this process lifetime, including reloads and dynamic chunks.
    const distRoot = renderer.root;
    if (!fs.existsSync(distRoot) || !fs.statSync(distRoot).isDirectory()) {
      dialog.showErrorBox('前端资源缺失', '请先运行 verify.ps1 生成前端资源。');
      app.exit(4);
      return;
    }
    const executable = resolveSidecarPath(__dirname, process.env, process.argv);
    if (!fs.existsSync(executable) || !fs.statSync(executable).isFile()) {
      dialog.showErrorBox('能力进程缺失', '请先运行 verify.ps1 生成无窗口进程。');
      app.exit(3);
      return;
    }
    protocol.handle('pa', async request => {
      const startedT = now();
      const stats = resourceStats;
      let file = '';
      const respond = (status, body, type = 'text/plain; charset=utf-8') => new Response(
        request.method === 'HEAD' ? null : body,
        { status, headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' } },
      );
      try {
        const url = new URL(request.url);
        file = fileNameForLog(url.href);
        if (url.host !== PROTOCOL_HOST) return respond(403, 'Forbidden');
        if (!['GET', 'HEAD'].includes(request.method)) return respond(405, 'Method not allowed');
        const result = await resolveFile(distRoot, url.pathname);
        if (result.status !== 200) return respond(result.status, result.message);
        return respond(200, request.method === 'HEAD' ? null : await fs.promises.readFile(result.file), result.type);
      } catch (error) {
        log('resource-failed', { error: error.name });
        return respond(500, 'Internal error');
      } finally {
        const ms = now() - startedT;
        stats.count++;
        stats.totalMs += ms;
        stats.maxMs = Math.max(stats.maxMs, ms);
        if (ms > 200) log('resource-slow', { file, ms });
      }
    });
    createTray(executable);
    if (hasBackgroundFlag(process.argv)) {
      log('app-start-background');
    } else {
      createWindow();
    }
    const startSidecar = () => {
      if (isQuitting || client) return;
      client = new SidecarClient({
        executable, environment, env: { ...process.env, METIS_STARTUP_ID: startupId }, onMessage: reply,
        onState: state => {
          log(state.state === 'Ready' ? 'sidecar-ready' : 'sidecar-state', { state: state.state, phase: state.phase, sidecarPid: state.pid, errorCode: state.errorCode });
          reply({ type: 'service.state', data: state });
          if (state.state === 'Ready') {
            if (feishuInitTimer) clearTimeout(feishuInitTimer);
            feishuInitTimer = setTimeout(() => {
              feishuInitTimer = null;
              if (!isQuitting) void refreshFeishuWsConnection();
            }, 1500);
            feishuInitTimer.unref?.();
          }
        },
        onFirstOutput: () => log('sidecar-first-output'),
        onDiagnostic: diagnostic => {
          if (diagnostic.kind === 'mark') log('sidecar-mark', {
            phase: diagnostic.phase, operation: diagnostic.operation, durationMs: diagnostic.durationMs,
          });
          else if (diagnostic.kind === 'startup') log('sidecar-phase', { phase: diagnostic.phase, status: diagnostic.status, elapsedMs: diagnostic.elapsedMs });
          else log('sidecar-stderr-other', { length: diagnostic.length });
        },
        onExit: ({ code, signal, error }) => {
          forwarded.clear();
          log('sidecar-exit', { code, signal, error: error?.name });
        },
      });
      log('sidecar-spawn', { pid: client.child.pid ?? null });
      while (earlyRequests.length > 0) {
        const queued = earlyRequests.shift();
        if (!client.send(queued) && forwarded.has(queued.id)) {
          reply({ id: queued.id, ok: false, error: '本地服务不可用，请重新启动应用。', errorCode: 'SIDECAR_UNAVAILABLE', state: client.snapshot.state, retryable: false });
        }
      }
    };
    setImmediate(startSidecar);
  }).catch(error => {
    log('startup-failed', { error: error.name });
    dialog.showErrorBox('启动失败', '桌面外壳启动失败，请检查应用日志。');
    app.quit();
  });
}

start();
