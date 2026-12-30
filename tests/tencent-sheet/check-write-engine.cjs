'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { TencentDocsBrowser } = require('../../src/ProductionAssistant.Assets/TencentSheet/browser.cjs');
const { WriteEngine, STAGE, valuesMatch, defaultSwitchToSheet, evaluateInDocumentFrame } = require('../../src/ProductionAssistant.Assets/TencentSheet/write-engine.cjs');
const { computeCellFingerprint } = require('../../src/ProductionAssistant.Assets/TencentSheet/preflight-inspector.cjs');

const DOC_URL = 'https://docs.qq.com/sheet/TESTDOCB2';

function makeSnapshot({
  sheetId = 'sheet-1',
  sheetName = '2026年12月',
  totalRows = 20,
  totalCols = 40,
  cellDetails = {},
} = {}) {
  const cells = Array.from({ length: totalRows }, () => Array.from({ length: totalCols }, () => ''));
  for (const [key, detail] of Object.entries(cellDetails)) {
    const [rStr, cStr] = key.split(',');
    const r = Number(rStr);
    const c = Number(cStr);
    if (Number.isInteger(r) && Number.isInteger(c) && cells[r]) {
      cells[r][c] = detail.displayText ?? detail.rawValue ?? '';
    }
  }
  return {
    sheetId,
    sheetName,
    totalRows,
    totalCols,
    merges: [],
    cells,
    cellDetails,
  };
}

function makeFakeBrowser({
  headless = true,
  contextPresent = false,
  permissionInspector = null,
  assertNoLoginResult = true,
} = {}) {
  const contextEmitter = new EventEmitter();
  const pageEmitter = new EventEmitter();
  let pageClosed = false;
  let reloadCount = 0;
  let closeCount = 0;
  const typedValues = [];
  const pressedKeys = [];

  const page = Object.assign(pageEmitter, {
    url: () => DOC_URL,
    isClosed: () => pageClosed,
    frames: () => [
      {
        url: () => DOC_URL,
        isDetached: () => false,
        evaluate: async () => ({ ready: true }),
      },
    ],
    reload: async () => {
      reloadCount++;
    },
    keyboard: {
      type: async text => {
        typedValues.push(text);
        if (page._onType) await page._onType(text);
      },
      press: async key => {
        pressedKeys.push(key);
        if (page._onPress) await page._onPress(key);
      },
    },
    _markClosed: () => {
      pageClosed = true;
    },
  });

  const trackerBridge = new TencentDocsBrowser('unused-profile');
  trackerBridge.context = contextEmitter;
  trackerBridge.generation = 1;
  trackerBridge.adoptPage(page);

  const cloudSaves = trackerBridge.cloudSaves;

  const browser = {
    context: contextPresent ? contextEmitter : trackerBridge.context,
    headless,
    page,
    generation: 1,
    get pageGeneration() {
      return trackerBridge.pageGeneration;
    },
    cloudSaves,
    sheetChunks: trackerBridge.sheetChunks,
    authentication: {
      snapshot: () => ({ authentication: 'authenticated', authenticationSource: 'server', authenticationStale: false }),
      waitForServerResult: async () => ({ authentication: 'authenticated', authenticationSource: 'server', authenticationStale: false }),
    },
    permissions: permissionInspector ?? {
      inspect: async req => ({
        documentName: '合成测试表',
        documentAccess: 'allowed',
        editPermission: 'editable',
        permissionCheck: {
          targets: (req.permissionTargets || []).map(() => ({
            protection: 'unprotected',
            eligibility: 'eligible',
            reason: 'verified-prerequisites',
          })),
        },
      }),
    },
    checkGeneration: gen => {
      if (gen !== browser.generation) {
        throw Object.assign(Error('浏览器会话已结束。'), { code: 'SessionClosed' });
      }
    },
    close: async () => {
      closeCount++;
      browser.generation++;
      browser.headless = true;
      browser.context = null;
    },
    backgroundPage: async () => {
      browser.headless = true;
      browser.context = contextEmitter;
      return page;
    },
  };

  return {
    browser,
    page,
    contextEmitter,
    pageEmitter,
    trackerBridge,
    metrics: {
      get reloadCount() { return reloadCount; },
      get closeCount() { return closeCount; },
      typedValues,
      pressedKeys,
    },
    emitSave200: () => {
      const req = {
        method: () => 'POST',
        url: () => 'https://docs.qq.com/websocket/save?id=1',
        frame: () => ({ page: () => page }),
      };
      contextEmitter.emit('request', req);
      contextEmitter.emit('response', { request: () => req, status: () => 200 });
      contextEmitter.emit('requestfinished', req);
    },
  };
}

async function testCloudSaveTracker() {
  const b = new TencentDocsBrowser('unused');
  const contextEmitter = new EventEmitter();
  const pageEmitter = new EventEmitter();
  pageEmitter.url = () => DOC_URL;
  b.context = contextEmitter;
  b.adoptPage(pageEmitter);

  assert.deepEqual(b.cloudSaves.snapshot(), {
    inFlightSaveCount: 0,
    completedSaveCount: 0,
    failedSaveCount: 0,
    lastCompletedAt: 0,
    lastFailedAt: 0,
    pageGeneration: 1,
  });

  // Ignore GET /websocket/save and POST to unrelated paths.
  const ignoredGet = { method: () => 'GET', url: () => 'https://docs.qq.com/websocket/save', frame: () => ({ page: () => pageEmitter }) };
  const ignoredPost = { method: () => 'POST', url: () => 'https://docs.qq.com/telemetry/ping', frame: () => ({ page: () => pageEmitter }) };
  contextEmitter.emit('request', ignoredGet);
  contextEmitter.emit('request', ignoredPost);
  assert.equal(b.cloudSaves.snapshot().inFlightSaveCount, 0);

  // Track in-flight -> HTTP 200 completed.
  const saveReq = { method: () => 'POST', url: () => 'https://docs.qq.com/websocket/save', frame: () => ({ page: () => pageEmitter }) };
  contextEmitter.emit('request', saveReq);
  assert.equal(b.cloudSaves.snapshot().inFlightSaveCount, 1);
  contextEmitter.emit('response', { request: () => saveReq, status: () => 200 });
  contextEmitter.emit('requestfinished', saveReq);
  assert.equal(b.cloudSaves.snapshot().inFlightSaveCount, 0);
  assert.equal(b.cloudSaves.snapshot().completedSaveCount, 1);
  assert.ok(b.cloudSaves.snapshot().lastCompletedAt > 0);

  // Track HTTP 500 & failed requests.
  const errReq = { method: () => 'POST', url: () => 'https://docs.qq.com/websocket/save', frame: () => ({ page: () => pageEmitter }) };
  contextEmitter.emit('request', errReq);
  contextEmitter.emit('response', { request: () => errReq, status: () => 500 });
  contextEmitter.emit('requestfinished', errReq);
  assert.equal(b.cloudSaves.snapshot().failedSaveCount, 1);
  assert.equal(b.cloudSaves.snapshot().completedSaveCount, 1);

  const abortedReq = { method: () => 'POST', url: () => 'https://docs.qq.com/websocket/save', frame: () => ({ page: () => pageEmitter }) };
  contextEmitter.emit('request', abortedReq);
  contextEmitter.emit('requestfailed', abortedReq);
  assert.equal(b.cloudSaves.snapshot().failedSaveCount, 2);

  // Detaches listeners on close.
  pageEmitter.emit('close');
  assert.equal(b.cloudSaves.snapshot().completedSaveCount, 0);
  b.unwatchPage();
  assert.equal(contextEmitter.listenerCount('request'), 0);
}

async function testNormalWriteWithZeroAndSingleBatchReload() {
  const { browser, page, metrics, emitSave200 } = makeFakeBrowser();
  const fpA = computeCellFingerprint({ sheetId: 'sheet-1', address: 'AI9', rawValue: '', displayText: '', hasFormula: false });
  const fpB = computeCellFingerprint({ sheetId: 'sheet-2', address: 'B5', rawValue: '10', displayText: '10', hasFormula: false });

  const writtenBySheet = new Map();
  const operations = [];
  let currentSheet = null;
  page.reload = async () => {
    operations.push('reload');
    currentSheet = 'sheet-1';
  };
  page._onPress = async key => {
    if (key === 'Enter') {
      writtenBySheet.set(currentSheet, true);
      emitSave200();
    }
  };

  const engine = new WriteEngine(browser, { isRecording: () => false }, {
    switchToSheet: async (_p, _tid, opts) => {
      operations.push(`switch:${opts.sheetName}:${opts.sheetId || ''}`);
      currentSheet = opts.sheetId;
      return { ok: true, sheetId: opts.sheetId, sheetName: opts.sheetName };
    },
    readSheetSnapshot: async (_p, _cfg, opts) => {
      operations.push(`read:${opts.sheetName}`);
      if (opts.sheetName === '表A') {
        const cellDetails = writtenBySheet.get('sheet-1')
          ? { '8,34': { rawValue: '0', displayText: '0.00 ', isEmpty: false, hasFormula: false } }
          : {};
        return { snapshot: makeSnapshot({ sheetId: 'sheet-1', sheetName: '表A', cellDetails }) };
      }
      const cellDetails = writtenBySheet.get('sheet-2')
        ? { '4,1': { rawValue: '42.5', displayText: '42.5', isEmpty: false, hasFormula: false } }
        : { '4,1': { rawValue: '10', displayText: '10', isEmpty: false, hasFormula: false } };
      return { snapshot: makeSnapshot({ sheetId: 'sheet-2', sheetName: '表B', cellDetails }) };
    },
    assertNoLogin: async () => {},
    selectAndFocusCell: async (_p, _id, target) => {
      currentSheet = target.sheetId;
      return { ok: true, sheetId: target.sheetId, rowIndex: target.row, colIndex: target.col };
    },
    readLocalCell: async (_p, _id, target) => {
      if (target.sheetId === 'sheet-1') {
        return { ok: true, rawValue: '0', rawNumeric: 0, displayText: '0.00 ' };
      }
      return { ok: true, rawValue: '42.5', rawNumeric: 42.5, displayText: '42.5' };
    },
    cloudSyncTimeoutMs: 500,
    sleep: async () => {},
  });

  const res = await engine.executeWritePlan({
    documentUrl: DOC_URL,
    targetDate: '2026-12-06',
    items: [
      {
        businessId: 'biz-zero',
        businessName: '下料',
        valueText: '0',
        numericValue: 0,
        originalFingerprint: fpA,
        target: { sheetId: 'sheet-1', sheetName: '表A', row: 8, col: 34, address: 'AI9' },
      },
      {
        businessId: 'biz-float',
        businessName: '焊接',
        valueText: '42.5',
        numericValue: 42.5,
        originalFingerprint: fpB,
        target: { sheetId: 'sheet-2', sheetName: '表B', row: 4, col: 1, address: 'B5' },
      },
    ],
  });

  assert.equal(res.blockingError, null);
  assert.equal(res.closedPreviewWindow, false);
  assert.deepEqual(metrics.typedValues, ['0', '42.5']);
  assert.deepEqual(metrics.pressedKeys, ['Enter', 'Enter']);
  assert.deepEqual(operations, [
    'switch:表A:sheet-1',
    'read:表A',
    'switch:表B:sheet-2',
    'read:表B',
    'reload',
    'switch:表A:sheet-1',
    'read:表A',
    'switch:表B:sheet-2',
    'read:表B',
  ]);
  assert.equal(res.items[0].status, 'completed');
  assert.equal(res.items[0].writeStage, STAGE.DONE);
  assert.equal(res.items[0].verifiedAfter.isEmpty, false);
  assert.equal(res.items[0].verifiedAfter.rawValue, '0');
  assert.equal(res.items[1].status, 'completed');
  assert.equal(res.items[1].writeStage, STAGE.DONE);
}

async function testRecorderBusyAndIdleHeadedPreviewAutoClose() {
  // 1. RecorderBusy blocks immediately.
  const b1 = makeFakeBrowser({ headless: false, contextPresent: true });
  const fp = computeCellFingerprint({ sheetId: 'sheet-1', address: 'A1', rawValue: '', displayText: '', hasFormula: false });
  const busyEngine = new WriteEngine(b1.browser, { isRecording: () => true });
  const busyRes = await busyEngine.executeWritePlan({
    documentUrl: DOC_URL,
    items: [{ businessId: 'b1', businessName: 'B1', valueText: '5', originalFingerprint: fp, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } }],
  });
  assert.equal(busyRes.blockingError?.code, 'RecorderBusy');
  assert.equal(b1.metrics.typedValues.length, 0);
  assert.equal(b1.metrics.closeCount, 0);

  // 2. Idle headed preview window calls clearPreview (ignoring detached frame), closes browser, runs headless.
  const b2 = makeFakeBrowser({ headless: false, contextPresent: true });
  let clearPreviewCalled = false;
  let phase = 'before';
  b2.page._onPress = async () => { phase = 'after'; b2.emitSave200(); };

  const previewEngine = new WriteEngine(b2.browser, {
    isRecording: () => false,
    clearPreview: async () => {
      clearPreviewCalled = true;
      throw Object.assign(Error('frame was detached'), { code: 'FrameDetached' });
    },
  }, {
    switchToSheet: async () => ({ ok: true }),
    readSheetSnapshot: async () => ({
      snapshot: makeSnapshot({
        sheetId: 'sheet-1',
        sheetName: 'S1',
        cellDetails: phase === 'after' ? { '0,0': { rawValue: '5', displayText: '5', isEmpty: false, hasFormula: false } } : {},
      }),
    }),
    assertNoLogin: async () => {},
    selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 0, colIndex: 0 }),
    readLocalCell: async () => ({ ok: true, rawValue: '5', rawNumeric: 5, displayText: '5' }),
    cloudSyncTimeoutMs: 500,
    sleep: async () => {},
  });

  const okRes = await previewEngine.executeWritePlan({
    documentUrl: DOC_URL,
    items: [{ businessId: 'b1', businessName: 'B1', valueText: '5', originalFingerprint: fp, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } }],
  });
  assert.equal(clearPreviewCalled, true);
  assert.equal(b2.metrics.closeCount, 1);
  assert.equal(okRes.closedPreviewWindow, true);
  assert.equal(okRes.blockingError, null);
  assert.equal(okRes.items[0].status, 'completed');
}

async function testFingerprintMismatchAndPermissionReverify() {
  // Fingerprint mismatch skips without typing, while other valid item succeeds.
  const b1 = makeFakeBrowser();
  const fpStale = computeCellFingerprint({ sheetId: 'sheet-1', address: 'A1', rawValue: '', displayText: '', hasFormula: false });
  const fpOk = computeCellFingerprint({ sheetId: 'sheet-1', address: 'A2', rawValue: '', displayText: '', hasFormula: false });
  let phase = 'before';
  b1.page._onPress = async () => { phase = 'after'; b1.emitSave200(); };

  const eng1 = new WriteEngine(b1.browser, { isRecording: () => false }, {
    switchToSheet: async () => ({ ok: true }),
    readSheetSnapshot: async () => ({
      snapshot: makeSnapshot({
        sheetId: 'sheet-1',
        sheetName: 'S1',
        cellDetails: {
          '0,0': { rawValue: '99', displayText: '99', isEmpty: false, hasFormula: false },
          ...(phase === 'after' ? { '1,0': { rawValue: '7', displayText: '7', isEmpty: false, hasFormula: false } } : {}),
        },
      }),
    }),
    assertNoLogin: async () => {},
    selectAndFocusCell: async (_p, _id, target) => ({ ok: true, sheetId: target.sheetId, rowIndex: target.row, colIndex: target.col }),
    readLocalCell: async () => ({ ok: true, rawValue: '7', rawNumeric: 7, displayText: '7' }),
    cloudSyncTimeoutMs: 500,
    sleep: async () => {},
  });

  const fpRes = await eng1.executeWritePlan({
    documentUrl: DOC_URL,
    items: [
      { businessId: 'stale', businessName: 'Stale', valueText: '1', originalFingerprint: fpStale, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } },
      { businessId: 'ok', businessName: 'Ok', valueText: '7', originalFingerprint: fpOk, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 1, col: 0, address: 'A2' } },
    ],
  });
  assert.equal(fpRes.items[0].status, 'failed');
  assert.equal(fpRes.items[0].errorCode, 'FingerprintMismatch');
  assert.equal(fpRes.items[1].status, 'completed');
  assert.deepEqual(b1.metrics.typedValues, ['7']);

  // Protected cache missing -> 1 headless reload -> protected-read-only -> PermissionDenied with 0 typing.
  let permCalls = 0;
  const b2 = makeFakeBrowser({
    permissionInspector: {
      inspect: async () => {
        permCalls++;
        if (permCalls === 1) {
          return {
            documentAccess: 'allowed',
            editPermission: 'editable',
            permissionCheck: {
              targets: [{ protection: 'protected', eligibility: 'unknown', reason: 'range-privilege-expired' }],
            },
          };
        }
        return {
          documentAccess: 'allowed',
          editPermission: 'editable',
          permissionCheck: {
            targets: [{ protection: 'protected', eligibility: 'denied', reason: 'protected-read-only' }],
          },
        };
      },
    },
  });
  const eng2 = new WriteEngine(b2.browser, { isRecording: () => false }, {
    switchToSheet: async () => ({ ok: true }),
    readSheetSnapshot: async () => ({ snapshot: makeSnapshot({ sheetId: 'sheet-1', sheetName: 'S1' }) }),
    assertNoLogin: async () => {},
  });
  const permRes = await eng2.executeWritePlan({
    documentUrl: DOC_URL,
    items: [{ businessId: 'p1', businessName: 'P1', valueText: '3', originalFingerprint: fpStale, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } }],
  });
  assert.equal(permCalls, 2);
  assert.equal(b2.metrics.reloadCount, 1);
  assert.equal(permRes.items[0].status, 'failed');
  assert.equal(permRes.items[0].errorCode, 'PermissionDenied');
  assert.equal(b2.metrics.typedValues.length, 0);
}

async function testThreeStageDetachedFrameStateMachine() {
  const fp1 = computeCellFingerprint({ sheetId: 'sheet-1', address: 'A1', rawValue: '', displayText: '', hasFormula: false });
  const fp2 = computeCellFingerprint({ sheetId: 'sheet-1', address: 'A2', rawValue: '', displayText: '', hasFormula: false });

  // Stage 1: SELECT transient FrameDetached -> retries <= 1 and succeeds.
  {
    const { browser, page, emitSave200, metrics } = makeFakeBrowser();
    let selectAttempts = 0;
    let phase = 'before';
    page._onPress = async () => { phase = 'after'; emitSave200(); };

    const eng = new WriteEngine(browser, { isRecording: () => false }, {
      switchToSheet: async () => ({ ok: true }),
      readSheetSnapshot: async () => ({
        snapshot: makeSnapshot({
          sheetId: 'sheet-1',
          sheetName: 'S1',
          cellDetails: phase === 'after' ? { '0,0': { rawValue: '9', displayText: '9', isEmpty: false, hasFormula: false } } : {},
        }),
      }),
      assertNoLogin: async () => {},
      selectAndFocusCell: async () => {
        selectAttempts++;
        if (selectAttempts === 1) {
          throw Object.assign(Error('Execution context was destroyed'), { code: 'FrameDetached' });
        }
        return { ok: true, sheetId: 'sheet-1', rowIndex: 0, colIndex: 0 };
      },
      readLocalCell: async () => ({ ok: true, rawValue: '9', rawNumeric: 9, displayText: '9' }),
      cloudSyncTimeoutMs: 500,
      sleep: async () => {},
    });
    const res = await eng.executeWritePlan({
      documentUrl: DOC_URL,
      items: [{ businessId: 'b1', businessName: 'B1', valueText: '9', originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } }],
    });
    assert.equal(selectAttempts, 2);
    assert.equal(res.items[0].status, 'completed');
    assert.deepEqual(metrics.typedValues, ['9']);
  }

  // Stage 2: INPUT_STARTED / LOCAL_COMMIT FrameDetached -> NEVER replay keystrokes, marks WriteStateUncertain, aborts remaining items.
  {
    const { browser, metrics } = makeFakeBrowser();
    const eng = new WriteEngine(browser, { isRecording: () => false }, {
      switchToSheet: async () => ({ ok: true }),
      readSheetSnapshot: async () => ({ snapshot: makeSnapshot({ sheetId: 'sheet-1', sheetName: 'S1' }) }),
      assertNoLogin: async () => {},
      selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 0, colIndex: 0 }),
      readLocalCell: async () => {
        throw Error('frame has been detached');
      },
    });
    const res = await eng.executeWritePlan({
      documentUrl: DOC_URL,
      items: [
        { businessId: 'b1', businessName: 'B1', valueText: '12', originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } },
        { businessId: 'b2', businessName: 'B2', valueText: '13', originalFingerprint: fp2, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 1, col: 0, address: 'A2' } },
      ],
    });
    assert.deepEqual(metrics.typedValues, ['12'], 'must NEVER replay keyboard input or continue to second item');
    assert.equal(res.blockingError?.code, 'WriteStateUncertain');
    assert.equal(res.items[0].status, 'uncertain');
    assert.equal(res.items[0].errorCode, 'WriteStateUncertain');
    assert.equal(res.items[1].status, 'failed');
    assert.equal(res.items[1].errorCode, 'AbortedAfterUncertainWrite');
  }

  // Stage 3a: CLOUD_SYNC FrameDetached -> no keyboard replay, deferred to read-only RELOAD_VERIFY.
  {
    const { browser, page, metrics } = makeFakeBrowser();
    let reloaded = false;
    page.reload = async () => {
      reloaded = true;
    };
    // Simulate frame detach invalidate while waiting in cloudSync (changing pageGeneration).
    let polled = false;
    const origSnapshot = browser.cloudSaves.snapshot;
    browser.cloudSaves.snapshot = () => {
      const s = origSnapshot();
      if (!polled) {
        polled = true;
        return { ...s, pageGeneration: s.pageGeneration + 1 };
      }
      return s;
    };

    const eng = new WriteEngine(browser, { isRecording: () => false }, {
      switchToSheet: async () => ({ ok: true }),
      readSheetSnapshot: async () => ({
        snapshot: makeSnapshot({
          sheetId: 'sheet-1',
          sheetName: 'S1',
          cellDetails: reloaded ? { '0,0': { rawValue: '25', displayText: '25', isEmpty: false, hasFormula: false } } : {},
        }),
      }),
      assertNoLogin: async () => {},
      selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 0, colIndex: 0 }),
      readLocalCell: async () => ({ ok: true, rawValue: '25', rawNumeric: 25, displayText: '25' }),
      cloudSyncTimeoutMs: 500,
      sleep: async () => {},
    });

    const res = await eng.executeWritePlan({
      documentUrl: DOC_URL,
      items: [{ businessId: 'b1', businessName: 'B1', valueText: '25', originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } }],
    });
    assert.deepEqual(metrics.typedValues, ['25']);
    assert.equal(reloaded, true);
    assert.equal(res.items[0].status, 'completed');
  }

  // Stage 3b: CLOUD_SYNC timeout -> CloudSyncTimeout without extra typing.
  {
    const { browser, metrics } = makeFakeBrowser();
    let tick = 0;
    const eng = new WriteEngine(browser, { isRecording: () => false }, {
      switchToSheet: async () => ({ ok: true }),
      readSheetSnapshot: async () => ({ snapshot: makeSnapshot({ sheetId: 'sheet-1', sheetName: 'S1' }) }),
      assertNoLogin: async () => {},
      selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 0, colIndex: 0 }),
      readLocalCell: async () => ({ ok: true, rawValue: '25', rawNumeric: 25, displayText: '25' }),
      now: () => (tick += 200),
      cloudSyncTimeoutMs: 300,
      sleep: async () => {},
    });
    const res = await eng.executeWritePlan({
      documentUrl: DOC_URL,
      items: [{ businessId: 'b1', businessName: 'B1', valueText: '25', originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } }],
    });
    assert.deepEqual(metrics.typedValues, ['25']);
    assert.equal(res.items[0].status, 'failed');
    assert.equal(res.items[0].errorCode, 'CloudSyncTimeout');
  }

  // Stage 3c: RELOAD_VERIFY mismatch -> VerifyMismatch with 0 extra typing.
  {
    const { browser, metrics, page, emitSave200 } = makeFakeBrowser();
    page._onPress = async () => { emitSave200(); };
    const eng = new WriteEngine(browser, { isRecording: () => false }, {
      switchToSheet: async () => ({ ok: true }),
      readSheetSnapshot: async () => ({ snapshot: makeSnapshot({ sheetId: 'sheet-1', sheetName: 'S1' }) }),
      assertNoLogin: async () => {},
      selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 0, colIndex: 0 }),
      readLocalCell: async () => ({ ok: true, rawValue: '25', rawNumeric: 25, displayText: '25' }),
      cloudSyncTimeoutMs: 500,
      sleep: async () => {},
    });
    const res = await eng.executeWritePlan({
      documentUrl: DOC_URL,
      items: [{ businessId: 'b1', businessName: 'B1', valueText: '25', originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } }],
    });
    assert.deepEqual(metrics.typedValues, ['25']);
    assert.equal(res.items[0].status, 'failed');
    assert.equal(res.items[0].errorCode, 'VerifyMismatch');
  }
}

async function testSourceHygieneAndValueMatching() {
  assert.equal(valuesMatch('0', 0, '0', '0.00 '), true);
  assert.equal(valuesMatch('0', 0, '', ''), false);
  assert.equal(valuesMatch('12.5', 12.5, '12.5000001', '12.5'), true);

  const src = fs.readFileSync(
    path.resolve(__dirname, '../../src/ProductionAssistant.Assets/TencentSheet/write-engine.cjs'),
    'utf8'
  );
  assert.equal(/\bsetCellValue\b/.test(src), false, 'must never invoke private JS setCellValue');
  assert.equal(/\.\s*getCellsByRowIndex\b/.test(src), false);
  assert.equal(/\._[A-Za-z0-9_]+/.test(src), false, 'must never reference obfuscated _short props');
  assert.equal(/\bworkSheetManager\b/.test(src), false, 'must use lowercase worksheetManager matching Tencent Docs');
  assert.equal(src.includes('SpreadsheetApp'), true);
  assert.equal(src.includes('#alloy-rich-text-editor'), true);
}

async function testDefaultSwitchToSheetSemanticApi() {
  let activeId = 'sheet-1';
  let activeReady = false;
  let evalCount = 0;
  const switchedCalls = [];
  const sheets = [
    { getSheetId: () => 'sheet-1', getSheetName: () => '2026年11月', getIsInitialized: () => activeReady },
    { getSheetId: () => 'sheet-2', getSheetName: () => '2026年12月', getIsInitialized: () => true },
  ];

  global.window = {
    SpreadsheetApp: {
      workbook: {
        get activeSheet() {
          return sheets.find(s => s.getSheetId() === activeId);
        },
        worksheetManager: {
          getDisplayedSheetList: () => sheets,
          getSheetBySheetId: id => sheets.find(s => s.getSheetId() === id) ?? null,
        },
      },
      switchSheet: id => {
        switchedCalls.push(id);
        activeId = id;
      },
    },
  };

  try {
    const fakePage = {
      isClosed: () => false,
      frames: () => [
        {
          url: () => DOC_URL,
          isDetached: () => false,
          evaluate: async (fn, arg) => {
            evalCount++;
            if (evalCount >= 2) activeReady = true;
            return fn(arg);
          },
        },
      ],
    };

    const res = await defaultSwitchToSheet(
      fakePage,
      DOC_URL,
      { sheetName: '2026年12月', timeoutMs: 2000 },
      () => {},
      async () => {}
    );
    assert.equal(res.ok, true);
    assert.equal(res.sheetId, 'sheet-2');
    assert.deepEqual(switchedCalls, ['sheet-2']);
  } finally {
    delete global.window;
  }

  // Fallback to DOM tab click when app.switchSheet is undefined (matches real Tencent Docs):
  // - prioritizes data-tab-id over text; calls scrollIntoView + single click; waits for async sheet init;
  // - throws SheetSwitchTimeout when activeSheet never finishes switching.
  {
    let activeId = 'sheet-1';
    let targetInit = false;
    let pollAfterClick = 0;
    let clickCount = 0;
    const scrolledWith = [];

    const tab1 = {
      getAttribute: attr => (attr === 'data-tab-id' ? 'sheet-1' : attr === 'role' ? 'tab' : null),
      textContent: ' 2026年12月 ',
      getBoundingClientRect: () => ({ width: 170, height: 29 }),
      scrollIntoView: () => {},
      click: () => {},
    };
    const tab2 = {
      getAttribute: attr => (attr === 'data-tab-id' ? 'sheet-2' : attr === 'role' ? 'tab' : null),
      textContent: ' 2026年11月 ',
      getBoundingClientRect: () => ({ width: 170, height: 29 }),
      scrollIntoView: opts => scrolledWith.push(opts),
      click: () => {
        clickCount++;
        // Active sheet changes asynchronously after click.
        pollAfterClick = 1;
      },
    };
    const tab3NoAttr = {
      getAttribute: attr => (attr === 'role' ? 'tab' : null),
      textContent: ' 安装调试（6月） ',
      getBoundingClientRect: () => ({ width: 136, height: 29 }),
      scrollIntoView: () => {},
      click: () => {
        activeId = 'sheet-3';
      },
    };

    const sheets = [
      { getSheetId: () => 'sheet-1', getSheetName: () => '2026年12月', getIsInitialized: () => true },
      { getSheetId: () => 'sheet-2', getSheetName: () => '2026年11月', getIsInitialized: () => targetInit },
      { getSheetId: () => 'sheet-3', getSheetName: () => '安装调试（6月）', getIsInitialized: () => true },
    ];

    global.window = {
      SpreadsheetApp: {
        workbook: {
          get activeSheet() {
            return sheets.find(s => s.getSheetId() === activeId);
          },
          worksheetManager: {
            getDisplayedSheetList: () => sheets,
            getSheetBySheetId: id => sheets.find(s => s.getSheetId() === id) ?? null,
            getSheetBySheetName: name => sheets.find(s => s.getSheetName() === name) ?? null,
          },
        },
        // Intentionally omit switchSheet to mirror real Tencent Docs.
      },
    };
    global.document = {
      querySelectorAll: () => [tab1, tab2, tab3NoAttr],
    };

    try {
      const fakePage = {
        isClosed: () => false,
        frames: () => [
          {
            url: () => DOC_URL,
            isDetached: () => false,
            evaluate: async (fn, arg) => {
              if (pollAfterClick === 1) {
                activeId = 'sheet-2';
                pollAfterClick = 2;
              } else if (pollAfterClick === 2) {
                targetInit = true;
              }
              return fn(arg);
            },
          },
        ],
      };

      const res = await defaultSwitchToSheet(
        fakePage,
        DOC_URL,
        { sheetName: '2026年11月', timeoutMs: 2000 },
        () => {},
        async () => {}
      );
      assert.equal(res.ok, true);
      assert.equal(res.sheetId, 'sheet-2');
      assert.equal(clickCount, 1, 'must click target tab strictly once (no double-click rename)');
      assert.deepEqual(scrolledWith, [{ block: 'nearest', inline: 'center' }]);

      // Normalized sheetName fallback when tab has no data-tab-id attribute.
      const res3 = await defaultSwitchToSheet(
        fakePage,
        DOC_URL,
        { sheetName: '安装调试（6月）', timeoutMs: 2000 },
        () => {},
        async () => {}
      );
      assert.equal(res3.ok, true);
      assert.equal(res3.sheetId, 'sheet-3');

      // Timeout when sheet stays stuck on old sheet.
      let nowTick = 0;
      await assert.rejects(
        () =>
          defaultSwitchToSheet(
            fakePage,
            DOC_URL,
            { sheetName: '2026年12月', timeoutMs: 100 },
            () => {},
            async () => {},
            () => (nowTick += 60)
          ),
        err => err?.code === 'SheetSwitchTimeout'
      );
    } finally {
      delete global.window;
      delete global.document;
    }
  }
}

async function testLocalCommitAsyncPollingAndTimeoutEscalation() {
  const fp1 = computeCellFingerprint({ sheetId: 'sheet-1', address: 'AI9', rawValue: '', displayText: '', hasFormula: false });
  const fp2 = computeCellFingerprint({ sheetId: 'sheet-1', address: 'AI10', rawValue: '', displayText: '', hasFormula: false });

  // 1. Delayed async local commit: first 2 reads return "", 3rd returns "0" (while inFlightSaveCount initially 0).
  {
    const { browser, page, emitSave200, metrics } = makeFakeBrowser();
    let localReads = 0;
    let phase = 'before';
    page._onPress = async () => {
      phase = 'after';
      // Cloud save completes right around when local model finishes settling.
      setTimeout(() => emitSave200(), 10);
    };

    const eng = new WriteEngine(browser, { isRecording: () => false }, {
      switchToSheet: async () => ({ ok: true }),
      readSheetSnapshot: async () => ({
        snapshot: makeSnapshot({
          sheetId: 'sheet-1',
          sheetName: 'S1',
          cellDetails: phase === 'after' ? { '8,34': { rawValue: '0', displayText: '0.00 ', isEmpty: false, hasFormula: false } } : {},
        }),
      }),
      assertNoLogin: async () => {},
      selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 8, colIndex: 34 }),
      readLocalCell: async () => {
        localReads++;
        if (localReads <= 2) {
          // Even though inFlightSaveCount is 0 before debounce, polling continues!
          assert.equal(browser.cloudSaves.snapshot().inFlightSaveCount, 0);
          return { ok: true, rawValue: '', rawNumeric: null, displayText: '' };
        }
        return { ok: true, rawValue: '0', rawNumeric: 0, displayText: '0.00 ' };
      },
      localCommitTimeoutMs: 1000,
      cloudSyncTimeoutMs: 500,
      sleep: ms => new Promise(r => setTimeout(r, Math.min(ms, 15))),
    });

    const res = await eng.executeWritePlan({
      documentUrl: DOC_URL,
      items: [{ businessId: 'b1', businessName: 'B1', valueText: '0', numericValue: 0, originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 8, col: 34, address: 'AI9' } }],
    });
    assert.equal(localReads, 3);
    assert.deepEqual(metrics.typedValues, ['0']);
    assert.equal(res.blockingError, null);
    assert.equal(res.items[0].status, 'completed');
    assert.equal(res.items[0].writeStage, STAGE.DONE);
  }

  // 2. LOCAL_COMMIT times out AFTER a cloud save request was already triggered -> escalate to WriteStateUncertain & abort remaining.
  {
    const { browser, page, contextEmitter, metrics } = makeFakeBrowser();
    let tick = 0;
    page._onPress = async () => {
      // Simulate POST /websocket/save staying in-flight when local commit times out.
      const saveReq = { method: () => 'POST', url: () => 'https://docs.qq.com/websocket/save', frame: () => ({ page: () => page }) };
      contextEmitter.emit('request', saveReq);
    };

    const eng = new WriteEngine(browser, { isRecording: () => false }, {
      switchToSheet: async () => ({ ok: true }),
      readSheetSnapshot: async () => ({ snapshot: makeSnapshot({ sheetId: 'sheet-1', sheetName: 'S1' }) }),
      assertNoLogin: async () => {},
      selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 8, colIndex: 34 }),
      readLocalCell: async () => ({ ok: true, rawValue: '', rawNumeric: null, displayText: '' }),
      now: () => (tick += 120),
      localCommitTimeoutMs: 300,
      sleep: async () => {},
    });

    const res = await eng.executeWritePlan({
      documentUrl: DOC_URL,
      items: [
        { businessId: 'b1', businessName: 'B1', valueText: '0', numericValue: 0, originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 8, col: 34, address: 'AI9' } },
        { businessId: 'b2', businessName: 'B2', valueText: '5', numericValue: 5, originalFingerprint: fp2, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 9, col: 34, address: 'AI10' } },
      ],
    });
    assert.deepEqual(metrics.typedValues, ['0'], 'must NOT replay keyboard or touch item 2');
    assert.equal(res.blockingError?.code, 'WriteStateUncertain');
    assert.equal(res.items[0].status, 'uncertain');
    assert.equal(res.items[0].errorCode, 'WriteStateUncertain');
    assert.equal(res.items[1].status, 'failed');
    assert.equal(res.items[1].errorCode, 'AbortedAfterUncertainWrite');
  }

  // 3. LOCAL_COMMIT times out with ZERO save activity -> cleanly fails as LocalCommitMismatch.
  {
    const { browser, metrics } = makeFakeBrowser();
    let tick = 0;
    const eng = new WriteEngine(browser, { isRecording: () => false }, {
      switchToSheet: async () => ({ ok: true }),
      readSheetSnapshot: async () => ({ snapshot: makeSnapshot({ sheetId: 'sheet-1', sheetName: 'S1' }) }),
      assertNoLogin: async () => {},
      selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 8, colIndex: 34 }),
      readLocalCell: async () => ({ ok: true, rawValue: '', rawNumeric: null, displayText: '' }),
      now: () => (tick += 120),
      localCommitTimeoutMs: 300,
      sleep: async () => {},
    });

    const res = await eng.executeWritePlan({
      documentUrl: DOC_URL,
      items: [{ businessId: 'b1', businessName: 'B1', valueText: '0', numericValue: 0, originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 8, col: 34, address: 'AI9' } }],
    });
    assert.deepEqual(metrics.typedValues, ['0']);
    assert.equal(res.blockingError, null);
    assert.equal(res.items[0].status, 'failed');
    assert.equal(res.items[0].errorCode, 'LocalCommitMismatch');
  }
}

async function testD31WriteEngineStabilityAndBlackbox() {
  const fp1 = computeCellFingerprint({ sheetId: 'sheet-1', address: 'A1', rawValue: '', displayText: '', hasFormula: false });
  const fp2 = computeCellFingerprint({ sheetId: 'sheet-1', address: 'A2', rawValue: '10', displayText: '10', hasFormula: false });

  // 1. evaluateInDocumentFrame timeout protection & timer cleanup.
  {
    const fakePage = {
      isClosed: () => false,
      frames: () => [
        {
          url: () => DOC_URL,
          isDetached: () => false,
          evaluate: () => new Promise(() => {}), // never resolves
        },
      ],
    };
    await assert.rejects(
      () => evaluateInDocumentFrame(fakePage, DOC_URL, () => {}, undefined, () => {}, 30),
      err => err?.code === 'EvaluateTimeout'
    );
  }

  // 2. valuesMatch accounting "-", "89.00 ", "0"/"0.00", "1,234.00", \u00a0, zero-width chars.
  {
    assert.equal(valuesMatch('0', 0, '', '-'), true);
    assert.equal(valuesMatch('0', 0, '', ' - \u00a0'), true);
    assert.equal(valuesMatch('0', 0, '\u200B0.00\u00a0', '-'), true);
    assert.equal(valuesMatch('89', 89, '89.00 ', '89.00 '), true);
    assert.equal(valuesMatch('1234', 1234, '1,234.00', '1,234.00'), true);
    assert.equal(valuesMatch('5', 5, '', '-'), false);
    assert.equal(valuesMatch('物料\u00a0A', null, '物料 A\u200B', ''), true);
  }

  // 3. waitForDocumentSettled: normal 2-sample stability & timeout non-blocking downgrade.
  {
    const { browser } = makeFakeBrowser();
    let tick = 0;
    const eng = new WriteEngine(browser, { isRecording: () => false }, {
      now: () => (tick += 100),
      sleep: async () => {},
      settledTimeoutMs: 1000,
      settledStableIntervalMs: 300,
    });
    const settledRes = await eng.waitForDocumentSettled(browser.page, DOC_URL, () => {});
    assert.equal(settledRes.settled, true);
    assert.equal(settledRes.settledTimedOut, false);

    // Timeout downgrade when frame stays detached.
    const { browser: b2, page: p2 } = makeFakeBrowser();
    p2.frames = () => [];
    let tick2 = 0;
    const eng2 = new WriteEngine(b2, { isRecording: () => false }, {
      now: () => (tick2 += 120),
      sleep: async () => {},
      settledTimeoutMs: 200,
      settledStableIntervalMs: 100,
    });
    const timedOutRes = await eng2.waitForDocumentSettled(p2, DOC_URL, () => {});
    assert.equal(timedOutRes.settled, false);
    assert.equal(timedOutRes.settledTimedOut, true);
  }

  // 4. waitForLocalCommit absorbs 2 consecutive FrameDetached errors with 150ms backoff; keyboard typed strictly once.
  {
    const { browser, page, emitSave200, metrics } = makeFakeBrowser();
    let readCount = 0;
    let phase = 'before';
    const sleepArgs = [];
    page._onPress = async () => { phase = 'after'; emitSave200(); };

    const eng = new WriteEngine(browser, { isRecording: () => false }, {
      switchToSheet: async () => ({ ok: true }),
      readSheetSnapshot: async () => ({
        snapshot: makeSnapshot({
          sheetId: 'sheet-1',
          sheetName: 'S1',
          cellDetails: phase === 'after' ? { '0,0': { rawValue: '88', displayText: '88', isEmpty: false, hasFormula: false } } : {},
        }),
      }),
      assertNoLogin: async () => {},
      selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 0, colIndex: 0 }),
      readLocalCell: async () => {
        readCount++;
        if (readCount <= 2) {
          throw Object.assign(Error('frame was detached'), { code: 'FrameDetached' });
        }
        return { ok: true, rawValue: '88', rawNumeric: 88, displayText: '88' };
      },
      settledTimeoutMs: 0,
      localCommitTimeoutMs: 2000,
      localCommitDetachBackoffMs: 150,
      cloudSyncTimeoutMs: 500,
      sleep: async ms => { sleepArgs.push(ms); },
    });

    const res = await eng.executeWritePlan({
      documentUrl: DOC_URL,
      items: [{ businessId: 'b1', businessName: 'B1', valueText: '88', numericValue: 88, originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } }],
    });
    assert.equal(readCount, 3);
    assert.equal(sleepArgs.filter(ms => ms === 150).length, 2);
    assert.deepEqual(metrics.typedValues, ['88']);
    assert.equal(res.items[0].status, 'completed');
  }

  // 5. In-place recovery boundaries + blackbox JSONL + URL sanitization + 5MB rotation.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-d31-diag-'));
  try {
    // 5a. Normal recovery on item 1 (0 extra typing, 0 reload during recovery), then item 2 succeeds -> blackbox log verified.
    {
      const { browser, page, emitSave200, metrics } = makeFakeBrowser();
      let item1LocalReadCalls = 0;
      let reloadCalls = 0;
      let currentVal1 = '';
      let currentVal2 = '10';
      let tick = 0;
      page.reload = async () => { reloadCalls++; };
      page._onPress = async () => {
        if (metrics.typedValues.length === 1) {
          currentVal1 = '55';
          emitSave200();
        } else {
          currentVal2 = '66';
          emitSave200();
        }
      };

      const eng = new WriteEngine(browser, { isRecording: () => false }, {
        switchToSheet: async () => ({ ok: true }),
        readSheetSnapshot: async () => ({
          snapshot: makeSnapshot({
            sheetId: 'sheet-1',
            sheetName: 'S1',
            cellDetails: {
              '0,0': { rawValue: currentVal1, displayText: currentVal1, isEmpty: !currentVal1, hasFormula: false },
              '1,0': { rawValue: currentVal2, displayText: currentVal2, isEmpty: false, hasFormula: false },
            },
          }),
        }),
        assertNoLogin: async () => {},
        selectAndFocusCell: async (_p, _id, target) => ({ ok: true, sheetId: 'sheet-1', rowIndex: target.row, colIndex: target.col }),
        readLocalCell: async (_p, _id, target) => {
          if (target.row === 0) {
            item1LocalReadCalls++;
            if (item1LocalReadCalls <= 2) {
              throw Object.assign(Error('Execution context was destroyed'), { code: 'FrameDetached' });
            }
            return { ok: true, rawValue: '55', rawNumeric: 55, displayText: '55' };
          }
          return { ok: true, rawValue: '66', rawNumeric: 66, displayText: '66' };
        },
        now: () => (tick += 5000),
        settledTimeoutMs: 0,
        localCommitTimeoutMs: 100,
        localCommitDetachBackoffMs: 10,
        inPlaceRecoveryTimeoutMs: 5000,
        cloudSyncTimeoutMs: 5000,
        diagLogDir: tmpDir,
        sleep: async () => {},
      });

      const res = await eng.executeWritePlan({
        documentUrl: `${DOC_URL}?tab=secret123#frag`,
        targetDate: '2026-12-30',
        items: [
          { businessId: 'b1', businessName: 'B1', valueText: '55', numericValue: 55, originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } },
          { businessId: 'b2', businessName: 'B2', valueText: '66', numericValue: 66, originalFingerprint: fp2, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 1, col: 0, address: 'A2' } },
        ],
      });
      assert.equal(res.blockingError, null);
      assert.deepEqual(metrics.typedValues, ['55', '66']);
      assert.equal(reloadCalls, 1, 'only batch-end verifyAfterReload may reload; recovery must not reload');
      assert.equal(res.items[0].recoveredByReadback, true);
      assert.equal(res.items[0].status, 'completed');
      assert.equal(res.items[1].status, 'completed');

      const logPath = path.join(tmpDir, 'tencent-sheet-write-diag.jsonl');
      const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
      assert.equal(lines.length, 1);
      const entry = JSON.parse(lines[0]);
      assert.equal(entry.documentUrl, DOC_URL);
      assert.equal(entry.finalStatus, 'completed');
      assert.equal(entry.items.length, 2);
      assert.equal(entry.items[0].recoveredByReadback, true);
      assert.equal(entry.items[0].pageGenerationDrifted, false);
    }

    // 5b. failedSaveCount > 0 -> fast fail, NEVER marks success.
    {
      const { browser, page, contextEmitter, metrics } = makeFakeBrowser();
      page._onPress = async () => {
        const req = { method: () => 'POST', url: () => 'https://docs.qq.com/websocket/save', frame: () => ({ page: () => page }) };
        contextEmitter.emit('request', req);
        contextEmitter.emit('response', { request: () => req, status: () => 500 });
        contextEmitter.emit('requestfinished', req);
      };
      let tick = 0;
      const eng = new WriteEngine(browser, { isRecording: () => false }, {
        switchToSheet: async () => ({ ok: true }),
        readSheetSnapshot: async () => ({ snapshot: makeSnapshot({ sheetId: 'sheet-1', sheetName: 'S1' }) }),
        assertNoLogin: async () => {},
        selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 0, colIndex: 0 }),
        readLocalCell: async () => ({ ok: true, rawValue: '', rawNumeric: null, displayText: '' }),
        settledTimeoutMs: 0,
        now: () => (tick += 100),
        localCommitTimeoutMs: 200,
        inPlaceRecoveryTimeoutMs: 5000,
        sleep: async () => {},
      });
      const res = await eng.executeWritePlan({
        documentUrl: DOC_URL,
        items: [{ businessId: 'b1', businessName: 'B1', valueText: '55', numericValue: 55, originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } }],
      });
      assert.equal(res.items[0].status, 'uncertain');
      assert.equal(res.items[0].rawErrorCode, 'CloudSaveFailed');
      assert.equal(res.items[0].recoveredByReadback, false);
      assert.deepEqual(metrics.typedValues, ['55']);
    }

    // 5c. inFlightSaveCount > 0 -> NEVER marks success, falls to uncertain.
    {
      const { browser, page, contextEmitter } = makeFakeBrowser();
      page._onPress = async () => {
        const req = { method: () => 'POST', url: () => 'https://docs.qq.com/websocket/save', frame: () => ({ page: () => page }) };
        contextEmitter.emit('request', req);
      };
      let tick = 0;
      let calls = 0;
      const eng = new WriteEngine(browser, { isRecording: () => false }, {
        switchToSheet: async () => ({ ok: true }),
        readSheetSnapshot: async () => ({ snapshot: makeSnapshot({ sheetId: 'sheet-1', sheetName: 'S1' }) }),
        assertNoLogin: async () => {},
        selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 0, colIndex: 0 }),
        readLocalCell: async () => (++calls <= 2 ? { ok: true, rawValue: '', rawNumeric: null, displayText: '' } : { ok: true, rawValue: '55', rawNumeric: 55, displayText: '55' }),
        settledTimeoutMs: 0,
        now: () => (tick += 5000),
        localCommitTimeoutMs: 100,
        inPlaceRecoveryTimeoutMs: 300,
        cloudSyncTimeoutMs: 300,
        sleep: async () => {},
      });
      const res = await eng.executeWritePlan({
        documentUrl: DOC_URL,
        items: [{ businessId: 'b1', businessName: 'B1', valueText: '55', numericValue: 55, originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } }],
      });
      assert.equal(res.items[0].status, 'uncertain');
      assert.equal(res.items[0].recoveredByReadback, false);
    }

    // 5d. pageGeneration drifted -> conservative uncertain & pageGenerationDrifted: true in blackbox.
    {
      const { browser, pageEmitter } = makeFakeBrowser();
      const rotDir = path.join(tmpDir, 'drift');
      const eng = new WriteEngine(browser, { isRecording: () => false }, {
        switchToSheet: async () => ({ ok: true }),
        readSheetSnapshot: async () => ({ snapshot: makeSnapshot({ sheetId: 'sheet-1', sheetName: 'S1' }) }),
        assertNoLogin: async () => {},
        selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 0, colIndex: 0 }),
        readLocalCell: async () => {
          pageEmitter.emit('close'); // triggers invalidate() -> pageGeneration++
          throw Object.assign(Error('frame was detached'), { code: 'FrameDetached' });
        },
        settledTimeoutMs: 0,
        localCommitTimeoutMs: 50,
        diagLogDir: rotDir,
        sleep: async () => {},
      });
      const res = await eng.executeWritePlan({
        documentUrl: DOC_URL,
        items: [{ businessId: 'b1', businessName: 'B1', valueText: '55', numericValue: 55, originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } }],
      });
      assert.equal(res.items[0].status, 'uncertain');
      const entry = JSON.parse(fs.readFileSync(path.join(rotDir, 'tencent-sheet-write-diag.jsonl'), 'utf8').trim());
      assert.equal(entry.items[0].pageGenerationDrifted, true);
    }

    // 5e. Third-party unexpected value after transient detach -> conservative uncertain.
    {
      const { browser, page, emitSave200 } = makeFakeBrowser();
      let calls = 0;
      page._onPress = async () => { emitSave200(); };
      const eng = new WriteEngine(browser, { isRecording: () => false }, {
        switchToSheet: async () => ({ ok: true }),
        readSheetSnapshot: async () => ({ snapshot: makeSnapshot({ sheetId: 'sheet-1', sheetName: 'S1' }) }),
        assertNoLogin: async () => {},
        selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 0, colIndex: 0 }),
        readLocalCell: async () => {
          calls++;
          if (calls === 1) throw Object.assign(Error('frame was detached'), { code: 'FrameDetached' });
          return { ok: true, rawValue: '999', rawNumeric: 999, displayText: '999' };
        },
        settledTimeoutMs: 0,
        localCommitTimeoutMs: 50,
        inPlaceRecoveryTimeoutMs: 200,
        sleep: async () => {},
      });
      const res = await eng.executeWritePlan({
        documentUrl: DOC_URL,
        items: [{ businessId: 'b1', businessName: 'B1', valueText: '55', numericValue: 55, originalFingerprint: fp1, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 0, col: 0, address: 'A1' } }],
      });
      assert.equal(res.items[0].status, 'uncertain');
      assert.equal(res.items[0].recoveredByReadback, false);
    }

    // 5f. No save activity + readback equals existingBefore after transient error -> LocalCommitMismatch.
    {
      const { browser } = makeFakeBrowser();
      let calls = 0;
      const eng = new WriteEngine(browser, { isRecording: () => false }, {
        switchToSheet: async () => ({ ok: true }),
        readSheetSnapshot: async () => ({ snapshot: makeSnapshot({ sheetId: 'sheet-1', sheetName: 'S1', cellDetails: { '1,0': { rawValue: '10', displayText: '10', isEmpty: false, hasFormula: false } } }) }),
        assertNoLogin: async () => {},
        selectAndFocusCell: async () => ({ ok: true, sheetId: 'sheet-1', rowIndex: 1, colIndex: 0 }),
        readLocalCell: async () => {
          calls++;
          if (calls === 1) throw Object.assign(Error('frame was detached'), { code: 'FrameDetached' });
          return { ok: true, rawValue: '10', rawNumeric: 10, displayText: '10' };
        },
        settledTimeoutMs: 0,
        localCommitTimeoutMs: 50,
        inPlaceRecoveryTimeoutMs: 100,
        sleep: async () => {},
      });
      const res = await eng.executeWritePlan({
        documentUrl: DOC_URL,
        items: [{ businessId: 'b2', businessName: 'B2', valueText: '55', numericValue: 55, originalFingerprint: fp2, target: { sheetId: 'sheet-1', sheetName: 'S1', row: 1, col: 0, address: 'A2' } }],
      });
      assert.equal(res.items[0].status, 'failed');
      assert.equal(res.items[0].errorCode, 'LocalCommitMismatch');
      assert.equal(res.items[0].rawErrorCode, 'LocalCommitMismatch');
    }

    // 5g. Diag log rotation to .1 when exceeding diagLogMaxBytes.
    {
      const rotFile = path.join(tmpDir, 'rot-diag.jsonl');
      const { browser } = makeFakeBrowser();
      const eng = new WriteEngine(browser, { isRecording: () => false }, {
        diagLogPath: rotFile,
        diagLogMaxBytes: 50,
      });
      eng.appendDiagLog({ seq: 1, pad: 'x'.repeat(80) });
      eng.appendDiagLog({ seq: 2 });
      assert.equal(fs.existsSync(`${rotFile}.1`), true);
      assert.equal(JSON.parse(fs.readFileSync(rotFile, 'utf8').trim()).seq, 2);
      assert.equal(JSON.parse(fs.readFileSync(`${rotFile}.1`, 'utf8').trim()).seq, 1);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  await testCloudSaveTracker();
  await testNormalWriteWithZeroAndSingleBatchReload();
  await testRecorderBusyAndIdleHeadedPreviewAutoClose();
  await testFingerprintMismatchAndPermissionReverify();
  await testThreeStageDetachedFrameStateMachine();
  await testDefaultSwitchToSheetSemanticApi();
  await testLocalCommitAsyncPollingAndTimeoutEscalation();
  await testSourceHygieneAndValueMatching();
  await testD31WriteEngineStabilityAndBlackbox();
  console.log('TencentSheet write engine checks passed.');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
