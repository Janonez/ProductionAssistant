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
      if (operation === 'groupSubmission.prepareRun') return { planToken: 'plan-safe-1' };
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

  // 3. Safe retry action allowed -> invokes prepareRun + executeRun(conflictDecisions: null), never authorizeConflict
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
    ['groupSubmission.prepareRun', 'groupSubmission.executeRun'],
  );
  assert.equal(sidecarCalls[1].payload.conflictDecisions, null);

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
