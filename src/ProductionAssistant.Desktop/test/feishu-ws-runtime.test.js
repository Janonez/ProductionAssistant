'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('feishu-ws-runtime manages 4 states and restricts card callbacks to safe retry only', async () => {
  const { createFeishuWsManager } = await import('../feishu-ws-runtime.mjs');

  const states = [];
  const sidecarCalls = [];
  let wsStarted = 0;
  let wsClosed = 0;
  let registeredHandlers = null;
  let shouldFailStart = false;

  const fakeSdk = {
    LoggerLevel: { error: 4 },
    EventDispatcher: class {
      register(handlers) {
        registeredHandlers = handlers;
        return this;
      }
    },
    WSClient: class {
      async start() {
        wsStarted++;
        if (shouldFailStart) throw new Error('ws handshake failed');
      }
      async close() {
        wsClosed++;
      }
    },
  };

  const manager = createFeishuWsManager({
    sdk: fakeSdk,
    onStateChange: state => states.push(state.status),
    invokeSidecar: async (operation, payload) => {
      sidecarCalls.push({ operation, payload });
      return { status: 'completed' };
    },
  });

  // 1. unconfigured
  await manager.syncCredentials({ enabled: false, appId: '', appSecret: '' });
  assert.equal(manager.getState().status, 'unconfigured');

  // 2. connecting -> connected
  await manager.syncCredentials({ enabled: true, appId: 'cli_1', appSecret: 'sec_1' });
  assert.equal(manager.getState().status, 'connected');
  assert.equal(wsStarted, 1);
  assert.deepEqual(states.slice(0, 3), ['unconfigured', 'connecting', 'connected']);

  // 3. Safe retry action allowed -> invokes single executeRun(mode: feishu_safe_retry), never authorizeConflict
  const retryToast = await registeredHandlers['card.action.trigger']({
    action: {
      value: {
        action: 'group_submission_retry',
        documentId: 'doc-1',
        targetDate: '2026-12-15',
        businessIds: ['b1'],
      },
    },
  });
  assert.equal(retryToast.toast.type, 'info');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(
    sidecarCalls.map(c => c.operation),
    ['groupSubmission.executeRun'],
  );
  assert.equal(sidecarCalls[0].payload.mode, 'feishu_safe_retry');
  assert.equal(sidecarCalls[0].payload.documentId, 'doc-1');
  assert.equal(sidecarCalls[0].payload.targetDate, '2026-12-15');
  assert.deepEqual(sidecarCalls[0].payload.businessIds, ['b1']);

  // 4. Non-allowlisted / dangerous actions must be rejected
  const beforeCount = sidecarCalls.length;
  for (const forbidden of [
    'groupSubmission.authorizeConflict',
    'authorizeConflict',
    'login',
    'manual_fill',
    '',
  ]) {
    const res = await registeredHandlers['card.action.trigger']({
      action: { value: { action: forbidden, targetDate: '2026-12-15' } },
    });
    assert.equal(res.toast.type, 'warning');
    assert.equal(res.toast.content, '请回到桌面端处理');
  }
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(sidecarCalls.length, beforeCount);

  // 5. disconnected on error, secret redacted
  shouldFailStart = true;
  await manager.syncCredentials({ enabled: true, appId: 'cli_2', appSecret: 'super-secret-xyz' });
  assert.equal(manager.getState().status, 'disconnected');
  assert.equal(manager.getState().detail.includes('super-secret-xyz'), false);
  assert.ok(wsClosed >= 1);

  await manager.stop();
});

test('feishu-ws-runtime captureMode ignores messages when off, captures p2p open_id and group chat_id once, and supports timeout/cancel', async () => {
  const { createFeishuWsManager } = await import('../feishu-ws-runtime.mjs');

  const captureEvents = [];
  let registeredHandlers = null;

  const fakeSdk = {
    LoggerLevel: { error: 4 },
    EventDispatcher: class {
      register(handlers) {
        registeredHandlers = handlers;
        return this;
      }
    },
    WSClient: class {
      async start() {}
      async close() {}
    },
  };

  const manager = createFeishuWsManager({
    sdk: fakeSdk,
    captureTimeoutMs: 40,
    onCaptureEvent: evt => captureEvents.push(evt),
  });

  await manager.syncCredentials({ enabled: true, appId: 'cli_1', appSecret: 'sec_1' });

  // 1. Default off: message events must NOT trigger capture
  await registeredHandlers['im.message.receive_v1']({
    message: { chat_type: 'p2p', chat_id: 'oc_p2p_1' },
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_ignored' } },
  });
  assert.equal(captureEvents.length, 0);

  // 2. Start capture -> p2p returns open_id and immediately disables captureMode
  assert.equal(manager.startReceiveIdCapture(), true);
  await registeredHandlers['im.message.receive_v1']({
    message: { chat_type: 'p2p', chat_id: 'oc_p2p_1' },
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_user_123' } },
  });
  // Second message after capture must be ignored
  await registeredHandlers['im.message.receive_v1']({
    message: { chat_type: 'group', chat_id: 'oc_group_ignored' },
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_user_456' } },
  });
  assert.deepEqual(captureEvents, [
    { status: 'waiting' },
    { status: 'captured', receiveId: 'ou_user_123', receiveIdType: 'open_id' },
  ]);

  // 3. Start capture -> group returns chat_id and disables captureMode
  captureEvents.length = 0;
  assert.equal(manager.startReceiveIdCapture(), true);
  await registeredHandlers['im.message.receive_v1']({
    message: { chat_type: 'group', chat_id: 'oc_group_999' },
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_user_789' } },
  });
  assert.deepEqual(captureEvents, [
    { status: 'waiting' },
    { status: 'captured', receiveId: 'oc_group_999', receiveIdType: 'chat_id' },
  ]);

  // 4. Cancel capture
  captureEvents.length = 0;
  manager.startReceiveIdCapture();
  manager.cancelReceiveIdCapture();
  assert.deepEqual(captureEvents, [{ status: 'waiting' }, { status: 'cancelled' }]);

  // 5. Timeout automatically closes captureMode
  captureEvents.length = 0;
  manager.startReceiveIdCapture();
  await new Promise(resolve => setTimeout(resolve, 70));
  assert.deepEqual(captureEvents.map(e => e.status), ['waiting', 'timeout']);

  await manager.stop();
});
