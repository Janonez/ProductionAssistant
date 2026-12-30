'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createHarness({
  environment = 'Development',
  argv = [],
  singleInstanceLock = true,
  defaultApp = true,
  openAtLoginInitial = false,
} = {}) {
  const ipcMain = new EventEmitter();
  const windows = [];
  const trays = [];
  const errors = [];
  const loginItemUpdates = [];
  let quitCalls = 0;
  let exitCalls = [];
  let openAtLogin = openAtLoginInitial;
  let sidecarInstance = null;
  let feishuStateCallback = null;

  const app = Object.assign(new EventEmitter(), {
    setPath() {},
    requestSingleInstanceLock: () => singleInstanceLock,
    whenReady: () => Promise.resolve(),
    getGPUFeatureStatus: () => ({}),
    quit() {
      quitCalls += 1;
      app.emit('before-quit', { preventDefault() {} });
    },
    exit(code) { exitCalls.push(code); },
    getLoginItemSettings: () => ({ openAtLogin }),
    setLoginItemSettings(settings) {
      loginItemUpdates.push(settings);
      openAtLogin = Boolean(settings.openAtLogin);
    },
  });

  const nativeTheme = Object.assign(new EventEmitter(), {
    themeSource: 'system',
    shouldUseDarkColors: false,
  });

  function createWindowMock() {
    const contents = Object.assign(new EventEmitter(), {
      destroyed: false,
      isDestroyed() { return this.destroyed; },
      mainFrame: { url: 'pa://app/index.html?loadId=current' },
      session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} },
      sent: [],
      send(channel, ...args) { this.sent.push({ channel, args }); },
      setWindowOpenHandler() {},
      getURL: () => 'pa://app/index.html?loadId=current',
    });
    const win = Object.assign(new EventEmitter(), {
      destroyed: false,
      visible: true,
      minimized: false,
      shownCount: 0,
      hiddenCount: 0,
      focusedCount: 0,
      restoredCount: 0,
      isDestroyed() { return this.destroyed; },
      isVisible() { return this.visible; },
      isMinimized() { return this.minimized; },
      restore() { this.minimized = false; this.restoredCount += 1; },
      show() { this.visible = true; this.shownCount += 1; },
      hide() { this.visible = false; this.hiddenCount += 1; },
      focus() { this.focusedCount += 1; },
      webContents: contents,
      loadURL: () => Promise.resolve(),
      setTitleBarOverlay() {},
      setMenuBarVisibility() {},
      closeForTest() {
        this.destroyed = true;
        contents.destroyed = true;
        this.emit('closed');
        if (windows.every(item => item.isDestroyed())) {
          app.emit('window-all-closed');
        }
      },
    });
    windows.push(win);
    return win;
  }

  class TrayMock extends EventEmitter {
    constructor(icon) {
      super();
      this.icon = icon;
      this.tooltip = '';
      this.menu = null;
      this.destroyed = false;
      trays.push(this);
    }
    isDestroyed() { return this.destroyed; }
    setToolTip(tip) { this.tooltip = tip; }
    setContextMenu(menu) { this.menu = menu; }
    destroy() { this.destroyed = true; }
  }

  const electron = {
    app,
    ipcMain,
    nativeTheme,
    BrowserWindow: function () { return createWindowMock(); },
    Tray: TrayMock,
    nativeImage: {
      createFromPath: p => ({ kind: 'path', path: p }),
      createEmpty: () => ({ kind: 'empty' }),
    },
    dialog: {
      showErrorBox: (...args) => errors.push(args),
      showMessageBox: () => Promise.resolve({ response: 0 }),
    },
    Menu: {
      buildFromTemplate: value => value,
      setApplicationMenu() {},
    },
    protocol: {
      registerSchemesAsPrivileged() {},
      handle() {},
    },
  };

  const desktopRoot = path.join(__dirname, '..');
  let sidecarOnMessage = null;
  let sidecarOnState = null;

  const context = {
    __dirname: desktopRoot,
    URL,
    Response,
    Buffer,
    process: {
      argv: ['electron', ...argv],
      env: {},
      versions: {},
      platform: 'win32',
      arch: 'x64',
      pid: 1234,
      defaultApp,
      uptime: () => 0,
    },
    setInterval: () => ({ unref() {} }),
    setImmediate,
    setTimeout,
    clearTimeout,
    require(name) {
      if (name === 'electron') return electron;
      if (name === 'node:fs') return {
        mkdirSync() {},
        appendFileSync() {},
        writeFileSync() {},
        readFileSync: () => '{}',
        unlinkSync() {},
        existsSync: p => String(p).endsWith('production-assistant-logo.ico') || !String(p).includes('logo'),
        statSync: () => ({ size: 0, isDirectory: () => true, isFile: () => true }),
      };
      if (name === './lib/environment') return {
        parseEnvironment: () => environment,
        resolveUserDataDir: () => 'fixture-userdata',
        resolveDistRoot: () => 'fixture-dist',
        resolveSidecarPath: () => path.join('fixture-bin', 'ProductionAssistant.Sidecar.exe'),
      };
      if (name === './lib/sidecar-client') return {
        SidecarClient: class {
          constructor({ onMessage, onState }) {
            this.child = { pid: 99 };
            this.snapshot = { state: 'Ready' };
            this.shutdownCalls = 0;
            sidecarOnMessage = onMessage;
            sidecarOnState = onState;
            sidecarInstance = this;
          }
          send() { return true; }
          shutdown() { this.shutdownCalls += 1; return Promise.resolve(); }
        },
      };
      if (name === './lib/renderer-build') return {
        resolveRendererBuild: () => ({ root: 'fixture-dist', buildId: 'fixture-build' }),
        compareInstanceBuild: () => 'same',
      };
      return require(name.startsWith('.') ? path.join(desktopRoot, name) : name);
    },
  };

  vm.runInNewContext(fs.readFileSync(path.join(desktopRoot, 'main.js'), 'utf8'), context);

  return {
    app,
    windows,
    trays,
    errors,
    loginItemUpdates,
    get quitCalls() { return quitCalls; },
    get exitCalls() { return exitCalls; },
    get sidecarInstance() { return sidecarInstance; },
    emitSidecarMessage(msg) { sidecarOnMessage?.(msg); },
    emitSidecarState(state) { sidecarOnState?.(state); },
    setFeishuStateCallback(cb) { feishuStateCallback = cb; },
    get feishuStateCallback() { return feishuStateCallback; },
    ready: () => new Promise(resolve => setImmediate(() => setImmediate(resolve))),
  };
}

test('window close hides window to tray and reuses it on tray click', async () => {
  const h = createHarness({ environment: 'Development' });
  await h.ready();

  assert.equal(h.windows.length, 1);
  let prevented = false;
  h.windows[0].emit('close', { preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(h.windows[0].hiddenCount, 1);
  assert.equal(h.windows[0].isVisible(), false);
  assert.equal(h.windows[0].isDestroyed(), false);
  assert.equal(h.quitCalls, 0);

  h.trays[0].emit('click');
  assert.equal(h.windows.length, 1);
  assert.equal(h.windows[0].shownCount, 1);
  assert.equal(h.windows[0].focusedCount, 1);
  assert.equal(h.windows[0].isVisible(), true);
});

test('window close keeps Electron and Sidecar alive in tray and guards headless broadcasts', async () => {
  const h = createHarness({ environment: 'Development' });
  await h.ready();

  assert.equal(h.windows.length, 1);
  assert.equal(h.trays.length, 1);
  assert.equal(h.trays[0].tooltip, 'ProductionAssistant (测试版)');

  h.windows[0].closeForTest();
  assert.equal(h.quitCalls, 0);
  assert.equal(h.sidecarInstance.shutdownCalls, 0);

  // Sidecar messages/states after window destruction must not throw
  assert.doesNotThrow(() => h.emitSidecarMessage({ id: 'bg-1', ok: true, data: {} }));
  assert.doesNotThrow(() => h.emitSidecarState({ state: 'Ready', phase: 'ready', pid: 99 }));

  // Tray click recreates window
  h.trays[0].emit('click');
  assert.equal(h.windows.length, 2);
  assert.equal(h.windows[1].isDestroyed(), false);

  // Tray click when window is already open & minimized restores, shows and focuses it
  h.windows[1].minimized = true;
  h.trays[0].emit('double-click');
  assert.equal(h.windows.length, 2);
  assert.equal(h.windows[1].restoredCount, 1);
  assert.equal(h.windows[1].shownCount, 1);
  assert.equal(h.windows[1].focusedCount, 1);
});

test('--background and --hidden skip initial BrowserWindow while creating tray and Sidecar', async () => {
  for (const flag of ['--background', '--hidden']) {
    const h = createHarness({ environment: 'Production', argv: [flag] });
    await h.ready();

    assert.equal(h.windows.length, 0);
    assert.equal(h.trays.length, 1);
    assert.equal(h.trays[0].tooltip, 'ProductionAssistant');
    assert.ok(h.sidecarInstance);

    const openItem = h.trays[0].menu.find(item => item.label === '打开主界面');
    openItem.click();
    assert.equal(h.windows.length, 1);
  }
});

test('single-instance lock handles second-instance wakeups and silent secondary exit', async () => {
  const secondary = createHarness({ singleInstanceLock: false });
  await secondary.ready();
  assert.equal(secondary.quitCalls, 1);
  assert.equal(secondary.errors.length, 0);
  assert.equal(secondary.windows.length, 0);

  const primary = createHarness({ argv: ['--background'] });
  await primary.ready();
  assert.equal(primary.windows.length, 0);

  primary.app.emit('second-instance', {}, ['app.exe', '--background'], '', { buildId: 'fixture-build' });
  assert.equal(primary.windows.length, 0);

  primary.app.emit('second-instance', {}, ['app.exe'], '', { buildId: 'fixture-build' });
  assert.equal(primary.windows.length, 1);
});

test('tray menu enforces Production-only autostart and full graceful quit', async () => {
  const dev = createHarness({ environment: 'Development' });
  await dev.ready();
  const devAutostart = dev.trays[0].menu.find(item => item.label?.includes('开机后台静默启动'));
  assert.equal(devAutostart.label, '开机后台静默启动（仅生产版可用）');
  assert.equal(devAutostart.enabled, false);
  assert.equal(devAutostart.checked, false);

  const prod = createHarness({ environment: 'Production', defaultApp: false });
  await prod.ready();
  const prodAutostart = prod.trays[0].menu.find(item => item.label === '开机后台静默启动');
  assert.notEqual(prodAutostart.enabled, false);
  assert.equal(prodAutostart.checked, false);

  prodAutostart.click({ checked: true });
  assert.deepEqual(JSON.parse(JSON.stringify(prod.loginItemUpdates)), [{ openAtLogin: true, args: ['--environment', 'Production', '--background'] }]);

  const quitItem = prod.trays[0].menu.find(item => item.label === '彻底退出');
  quitItem.click();
  assert.equal(prod.trays[0].isDestroyed(), true);
  assert.equal(prod.quitCalls, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prod.sidecarInstance.shutdownCalls, 1);
  assert.deepEqual(prod.exitCalls, [0]);
});

test('before-quit stops feishuWsManager before shutting down sidecar', async () => {
  const mainSource = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const stopIdx = mainSource.indexOf('feishuWsManager?.stop?.()');
  const shutdownIdx = mainSource.indexOf('client?.shutdown()');
  assert.ok(stopIdx > 0 && shutdownIdx > stopIdx, 'feishuWsManager.stop must run serially before client.shutdown');
});
