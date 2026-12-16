'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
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
