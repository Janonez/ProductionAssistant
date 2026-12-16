'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  BLOCKED_RENDERER_OPERATIONS,
  isBlockedRendererOperation,
  assertRendererBridgeAllowed,
} = require('../lib/preload-guard');

test('preload guard blocks settings.getFeishuRuntimeCredentials synchronously', () => {
  assert.equal(BLOCKED_RENDERER_OPERATIONS.has('settings.getFeishuRuntimeCredentials'), true);
  assert.equal(isBlockedRendererOperation('settings.getFeishuRuntimeCredentials'), true);
  assert.equal(isBlockedRendererOperation('  settings.getFeishuRuntimeCredentials  '), true);
  assert.equal(isBlockedRendererOperation('settings.open'), false);

  assert.throws(
    () => assertRendererBridgeAllowed({ id: '1', operation: 'settings.getFeishuRuntimeCredentials' }),
    /受限操作禁止由渲染进程调用/,
  );

  assert.doesNotThrow(() =>
    assertRendererBridgeAllowed({ id: '2', operation: 'settings.open' }),
  );
});

test('preload.js works under sandbox:true (only require("electron")) and blocks restricted operations', () => {
  const preloadSource = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  const exposed = {};
  const sentMessages = [];

  const sandboxRequire = id => {
    if (id !== 'electron') {
      throw new Error(`module not found: ${id}`);
    }
    return {
      contextBridge: {
        exposeInMainWorld(name, api) {
          exposed[name] = api;
        },
      },
      ipcRenderer: {
        send(channel, message) {
          sentMessages.push({ channel, message });
        },
        on() {},
      },
    };
  };

  vm.runInNewContext(preloadSource, { require: sandboxRequire });

  assert.ok(exposed.paHost);
  assert.equal(typeof exposed.paHost.postMessage, 'function');
  assert.equal(typeof exposed.paHost.addEventListener, 'function');

  assert.throws(
    () => exposed.paHost.postMessage({ id: '1', operation: 'settings.getFeishuRuntimeCredentials' }),
    /受限操作禁止由渲染进程调用/,
  );
  assert.equal(sentMessages.length, 0);

  exposed.paHost.postMessage({ id: '2', operation: 'settings.open' });
  assert.deepEqual(sentMessages, [
    { channel: 'bridge:message', message: { id: '2', operation: 'settings.open' } },
  ]);
});
