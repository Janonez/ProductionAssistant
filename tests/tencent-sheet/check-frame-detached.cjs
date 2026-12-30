'use strict';
// Isolated fixture and in-memory faults only; never opens a real business document/profile.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const frameGuard = require('../../src/ProductionAssistant.Assets/TencentSheet/frame-guard.cjs');
const site = require('../../src/ProductionAssistant.Assets/TencentSheet/site-adapter.cjs');
const gridSnapshot = require('../../src/ProductionAssistant.Assets/TencentSheet/grid-snapshot.cjs');
const { PositionRecorder } = require('../../src/ProductionAssistant.Assets/TencentSheet/position-recorder.cjs');
const { TencentPermissions } = require('../../src/ProductionAssistant.Assets/TencentSheet/permissions.cjs');

const detachedError = (msg = 'frame.frameElement: Frame has been detached.') => Error(msg);
const destroyedError = () => Error('frame.evaluate: Execution context was destroyed, most likely because of a navigation.');
const missingContextError = () => Error('Protocol error (Runtime.callFunctionOn): Cannot find context with specified id');

function buildSyntheticSheetIframeHtml() {
  const cells = {
    '0,0': '单位',
    '1,0': '序号',
    '1,1': '项目',
    '1,5': '2026年12月1日',
    '1,6': '2026年12月2日',
    '2,0': '1',
    '2,1': '下料',
    '2,2': '滨海公司',
    '2,4': '吨',
    '2,5': '120',
    '2,6': '',
  };
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><style>
  body { margin: 0; padding: 60px 12px 24px; font-family: sans-serif; }
  td { border: 1px solid #d4d4d8; padding: 6px 10px; min-width: 64px; height: 24px; cursor: pointer; }
</style></head>
<body>
<div id="wrap"></div>
<script>
  window.clientVars = { dataIniting: false };
  const cells = ${JSON.stringify(cells)};
  let activeCell = { rowIndex: 0, colIndex: 0 };
  let selectionRanges = [{ sheetId: 'sheet-dec', startRowIndex: 0, endRowIndex: 0, startColIndex: 0, endColIndex: 0 }];
  const sheet = {
    getSheetId: () => 'sheet-dec',
    getSheetName: () => '下料（26年12月）',
    getIsInitialized: () => true,
    getDisplayHidden: () => false,
    getRowCount: () => 8,
    getColCount: () => 10,
    cellDataGrid: { getLastRow: () => 4, getLastCol: () => 7 },
    mergeManager: { mergeList: [] },
    getCellDataAtPosition: (r, c) => {
      if (window.__onCellRead) window.__onCellRead(r, c);
      const text = cells[r + ',' + c] ?? '';
      return {
        getValue: () => text,
        getFormattedValue: () => ({ value: text }),
        getMergeReference: () => null,
      };
    },
  };
  window.SpreadsheetApp = {
    view: {
      getActiveCell: () => activeCell,
      getSelectionRanges: () => selectionRanges,
    },
    workbook: {
      activeSheet: sheet,
      worksheetManager: {
        getSheetList: () => [sheet],
        getDisplayedSheetList: () => [sheet],
        getSheetBySheetId: id => (id === 'sheet-dec' ? sheet : null),
        getSheetBySheetName: name => (name === '下料（26年12月）' ? sheet : null),
      },
    },
  };
  const table = document.createElement('table');
  for (let r = 0; r < 4; r++) {
    const tr = document.createElement('tr');
    for (let c = 0; c < 7; c++) {
      const td = document.createElement('td');
      td.dataset.row = String(r);
      td.dataset.col = String(c);
      td.textContent = cells[r + ',' + c] ?? '';
      td.addEventListener('pointerdown', () => {
        activeCell = { rowIndex: r, colIndex: c };
        selectionRanges = [{ sheetId: 'sheet-dec', startRowIndex: r, endRowIndex: r, startColIndex: c, endColIndex: c }];
      });
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  document.getElementById('wrap').appendChild(table);
</script>
</body>
</html>`;
}

async function frameGuardUnitChecks() {
  assert.equal(site.isTransientFrameError, frameGuard.isTransientFrameError);
  assert.equal(site.isFrameDetached, frameGuard.isFrameDetached);
  assert.equal(site.retryFrameRead, frameGuard.retryFrameRead);

  // Transient error classification
  for (const err of [
    { code: 'FrameDetached', message: 'custom' },
    detachedError('frame.frameElement: Frame has been detached.'),
    detachedError('Frame was detached'),
    detachedError('Frame is detached'),
    destroyedError(),
    missingContextError(),
  ]) {
    assert.equal(frameGuard.isTransientFrameError(err), true, `should classify as transient: ${err.message}`);
    assert.equal(frameGuard.isFrameDetached(err), true);
  }

  for (const err of [
    Error('Target page, context or browser has been closed'),
    Error('Target closed'),
    Object.assign(Error('Timeout 3000ms exceeded'), { name: 'TimeoutError' }),
    Object.assign(Error('请重新扫码登录'), { code: 'LoginRequired' }),
    Error('strict mode violation: locator resolved to 2 elements'),
    Error('Element is not attached to the DOM'),
    Object.assign(Error('Execution context was destroyed'), { code: 'SessionClosed' }),
    Object.assign(Error('Frame was detached'), { code: 'PageClosed' }),
  ]) {
    assert.equal(frameGuard.isTransientFrameError(err), false, `must NOT classify as transient: ${err.message || err.code}`);
  }

  // Recovery within 3 attempts for FrameDetached and Execution context was destroyed
  for (const factory of [detachedError, destroyedError, missingContextError]) {
    let attempts = 0;
    const res = await frameGuard.retryFrameRead(async () => {
      attempts++;
      if (attempts < 3) throw factory();
      return 'ok';
    });
    assert.equal(res, 'ok');
    assert.equal(attempts, 3);
  }

  // Nested retryFrameRead shares one 3-attempt budget and attaches cause/details/message
  let nestedAttempts = 0;
  const leafErr = destroyedError();
  await assert.rejects(
    frameGuard.retryFrameRead(() => frameGuard.retryFrameRead(async () => {
      nestedAttempts++;
      throw leafErr;
    })),
    error =>
      error.code === 'FrameDetached' &&
      error.cause === leafErr &&
      error.details === leafErr.message &&
      error.message === 'iframe 重建期间读取失败（已尝试 3 次），请待页面稳定后重试。'
  );
  assert.equal(nestedAttempts, 3, 'nested retryFrameRead must share one 3-attempt budget');

  // checkAlive aborts immediately without retrying
  let aliveCalls = 0;
  let actionCalls = 0;
  await assert.rejects(
    frameGuard.retryFrameRead(
      async () => {
        actionCalls++;
        throw detachedError();
      },
      {
        checkAlive: () => {
          aliveCalls++;
          if (aliveCalls >= 2) throw Object.assign(Error('浏览器会话已结束。'), { code: 'SessionClosed' });
        },
      }
    ),
    error => error.code === 'SessionClosed'
  );
  assert.equal(actionCalls, 1, 'checkAlive failure must abort before next retry');

  // Non-transient errors pass through untouched in 1 attempt
  for (const original of [
    Error('Target page, context or browser has been closed'),
    Error('Timeout 3000ms exceeded'),
    Object.assign(Error('请重新扫码登录'), { code: 'LoginRequired', reasonCode: 'LoginDialogDetected' }),
    Error('strict mode violation'),
    Error('Element is not attached to the DOM'),
  ]) {
    let attempts = 0;
    await assert.rejects(
      frameGuard.retryFrameRead(async () => {
        attempts++;
        throw original;
      }),
      actual => actual === original
    );
    assert.equal(attempts, 1);
  }

  // resolveDocumentFrames filters by normalized origin+pathname and skips detached frames
  const docFrames = frameGuard.resolveDocumentFrames(
    {
      isClosed: () => false,
      frames: () => [
        { url: () => 'https://docs.qq.com/sheet/abc/?tab=1', isDetached: () => false, id: 'active-match' },
        { url: () => 'https://docs.qq.com/sheet/abc', isDetached: () => true, id: 'detached-match' },
        { url: () => 'https://open.work.weixin.qq.com/wwopen/sso', isDetached: () => false, id: 'other-origin' },
      ],
    },
    'https://docs.qq.com/sheet/abc#hash'
  );
  assert.deepEqual(docFrames.map(f => f.id), ['active-match']);

  // site.resolveControl must propagate transient frame errors instead of swallowing into ControlUnavailable
  const detachedControlPage = {
    isClosed: () => false,
    locator: () => ({
      filter: () => ({
        count: async () => {
          throw destroyedError();
        },
      }),
    }),
  };
  await assert.rejects(
    site.resolveControl(
      detachedControlPage,
      { frame: [], strategies: [{ type: 'css', value: '#name' }], sampleText: 'A1' },
      'cellAddressBox'
    ),
    error => frameGuard.isTransientFrameError(error) && error.code !== 'ControlUnavailable'
  );

  // site.waitForControl recovers across transient frame errors via shared retryFrameRead
  let waitCountCalls = 0;
  const recoveringWaitPage = {
    isClosed: () => false,
    waitForTimeout: async () => {},
    locator: selector => {
      if (selector === '.login-modal:visible') {
        return { count: async () => 0 };
      }
      if (selector === 'iframe:visible,frame:visible') {
        return { all: async () => [] };
      }
      return {
        filter: () => ({
          count: async () => {
            waitCountCalls++;
            if (waitCountCalls < 3) throw detachedError();
            return 1;
          },
        }),
      };
    },
  };
  const resolved = await site.waitForControl(
    recoveringWaitPage,
    { frame: [], strategies: [{ type: 'css', value: '#name' }], sampleText: 'A1' },
    'cellAddressBox',
    500,
    { locationOnly: true }
  );
  assert.ok(resolved);
  assert.equal(waitCountCalls, 3);

  console.log('PASS group 1 (frame-guard unit): transient classification, shared 3-attempt budget, checkAlive abort, non-transient passthrough, resolveDocumentFrames, resolveControl/waitForControl');
}

async function assertNoLoginBrowserChecks(browser) {
  const context = await browser.newContext();
  try {
    const sheetHtml = '<div id="ok">已登录表格</div>';
    const passportHtml = '<div>请扫码</div>';
    const genericDialogHtml = '<div role="dialog" aria-modal="true">普通提示弹窗</div>';
    const modalLoginHtml = '<div class="login-modal">请重新扫码登录</div>';
    const nestedLoginHtml = '<iframe id="inner" src="https://open.work.weixin.qq.com/wwopen/sso/qrConnect"></iframe>';

    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.hostname === 'docs.qq.com') {
        if (url.pathname === '/sheet/host') {
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<iframe id="sheet" src="/sheet/embed"></iframe>' });
        }
        if (url.pathname === '/sheet/embed' || url.pathname === '/sheet/rebuilt') {
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: sheetHtml });
        }
        if (url.pathname === '/sheet/generic-dialog') {
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: genericDialogHtml });
        }
        if (url.pathname === '/sheet/modal-login') {
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: modalLoginHtml });
        }
        if (url.pathname === '/sheet/nested-login') {
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: nestedLoginHtml });
        }
        if (url.pathname === '/passport') {
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: passportHtml });
        }
      }
      if (url.hostname === 'open.work.weixin.qq.com') {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: passportHtml });
      }
      return route.abort();
    });

    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    page.setDefaultNavigationTimeout(15000);
    const waitForFrameHref = async (frameLocator, expectedHref, timeoutMs = 3000) => {
      const deadline = Date.now() + timeoutMs;
      let lastHref = null;
      while (Date.now() < deadline) {
        const remaining = Math.max(50, deadline - Date.now());
        try {
          const body = frameLocator.locator('body');
          await body.waitFor({ state: 'attached', timeout: Math.min(250, remaining) });
          const href = await body.evaluate(el => el.ownerDocument.location.href);
          lastHref = href;
          if (href === expectedHref) return;
        } catch {
          // Ignore transient frame detachment / navigation errors while waiting for commit.
        }
        await page.waitForTimeout(25);
      }
      throw Error(`Timed out waiting for frame href ${expectedHref} (last: ${lastHref})`);
    };
    await page.goto('https://docs.qq.com/sheet/host', { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.locator('#sheet').contentFrame().locator('#ok').waitFor({ timeout: 15000 });

    // Disable page.frames() completely during assertNoLogin scans
    page.frames = () => {
      throw Error('assertNoLogin must not enumerate Frame objects via page.frames()');
    };

    await site.assertNoLogin(page);

    // 1. Mid-scan iframe replacement to enterprise WeChat login page -> LoginRequired + LoginDialogDetected
    const rawLocator = page.locator.bind(page);
    let injectedLoginSwap = false;
    page.locator = (selector, ...args) => {
      const found = rawLocator(selector, ...args);
      if (selector === 'iframe:visible,frame:visible') {
        const all = found.all.bind(found);
        found.all = async () => {
          const current = await all();
          if (!injectedLoginSwap) {
            injectedLoginSwap = true;
            await rawLocator('#sheet').evaluate(el => {
              const next = el.cloneNode();
              next.src = 'https://open.work.weixin.qq.com/wwopen/sso/qrConnect';
              el.replaceWith(next);
            });
            await waitForFrameHref(rawLocator('#sheet').contentFrame(), 'https://open.work.weixin.qq.com/wwopen/sso/qrConnect');
          }
          return current;
        };
      }
      return found;
    };
    await assert.rejects(
      site.assertNoLogin(page),
      error => error.code === 'LoginRequired' && error.reasonCode === 'LoginDialogDetected'
    );
    page.locator = rawLocator;

    // 2. Mid-scan iframe replacement to healthy sheet -> recovers and passes
    await rawLocator('#sheet').evaluate(el => {
      el.src = '/sheet/embed';
    });
    await waitForFrameHref(rawLocator('#sheet').contentFrame(), 'https://docs.qq.com/sheet/embed');
    await rawLocator('#sheet').contentFrame().locator('#ok').waitFor();
    let injectedHealthySwap = false;
    page.locator = (selector, ...args) => {
      const found = rawLocator(selector, ...args);
      if (selector === 'iframe:visible,frame:visible') {
        const all = found.all.bind(found);
        found.all = async () => {
          const current = await all();
          if (!injectedHealthySwap) {
            injectedHealthySwap = true;
            await rawLocator('#sheet').evaluate(el => {
              const next = el.cloneNode();
              next.src = '/sheet/rebuilt';
              el.replaceWith(next);
            });
            await waitForFrameHref(rawLocator('#sheet').contentFrame(), 'https://docs.qq.com/sheet/rebuilt');
            await rawLocator('#sheet').contentFrame().locator('#ok').waitFor();
          }
          return current;
        };
      }
      return found;
    };
    await site.assertNoLogin(page);
    page.locator = rawLocator;

    // 3. Same DOM iframe node effective URL via location & history.replaceState
    await rawLocator('#sheet').evaluate(el => {
      el.src = '/sheet/embed';
    });
    await waitForFrameHref(rawLocator('#sheet').contentFrame(), 'https://docs.qq.com/sheet/embed');
    await rawLocator('#sheet').contentFrame().locator('#ok').waitFor();
    // Same-origin /passport on docs.qq.com must NOT false-positive (PR #104 tightened rule)
    await rawLocator('#sheet').contentFrame().locator('body').evaluate(el => {
      el.ownerDocument.defaultView.history.replaceState(null, '', '/passport');
    });
    await site.assertNoLogin(page);

    // Same iframe DOM node (attribute src stays '/sheet/embed') navigated internally to work weixin
    await rawLocator('#sheet').evaluate(el => {
      window.__keptIframe = el;
    });
    await rawLocator('#sheet').contentFrame().locator('body').evaluate(el => {
      el.ownerDocument.defaultView.location.replace('https://open.work.weixin.qq.com/wwopen/sso/start');
    });
    await waitForFrameHref(rawLocator('#sheet').contentFrame(), 'https://open.work.weixin.qq.com/wwopen/sso/start');
    assert.equal(await rawLocator('#sheet').evaluate(el => el === window.__keptIframe), true);
    assert.equal(await rawLocator('#sheet').getAttribute('src'), '/sheet/embed');
    // Same-node history.replaceState within open.work.weixin.qq.com updates effective URL
    await rawLocator('#sheet').contentFrame().locator('body').evaluate(el => {
      el.ownerDocument.defaultView.history.replaceState(null, '', '/wwopen/sso/qrConnect');
    });
    await assert.rejects(
      site.assertNoLogin(page),
      error => error.code === 'LoginRequired' && error.reasonCode === 'LoginDialogDetected'
    );

    // 4. Hidden login iframe must not false-positive
    await rawLocator('#sheet').evaluate(el => {
      el.style.display = 'none';
    });
    await site.assertNoLogin(page);

    // 5. Nested visible login iframe
    await rawLocator('#sheet').evaluate(el => {
      el.style.display = '';
      el.src = '/sheet/nested-login';
    });
    await waitForFrameHref(
      rawLocator('#sheet').contentFrame().locator('#inner').contentFrame(),
      'https://open.work.weixin.qq.com/wwopen/sso/qrConnect'
    );
    await assert.rejects(
      site.assertNoLogin(page),
      error => error.code === 'LoginRequired' && error.reasonCode === 'LoginDialogDetected'
    );

    // 6. Visible .login-modal inside child frame and main frame, while generic [role="dialog"] passes
    await rawLocator('#sheet').evaluate(el => {
      el.src = '/sheet/generic-dialog';
    });
    await rawLocator('#sheet').contentFrame().locator('[role="dialog"]').waitFor();
    await site.assertNoLogin(page);

    await rawLocator('#sheet').evaluate(el => {
      el.src = '/sheet/modal-login';
    });
    await rawLocator('#sheet').contentFrame().locator('.login-modal').waitFor();
    await assert.rejects(
      site.assertNoLogin(page),
      error => error.code === 'LoginRequired' && error.reasonCode === 'LoginDialogDetected'
    );

    await rawLocator('#sheet').evaluate(el => {
      el.src = '/sheet/embed';
    });
    await waitForFrameHref(rawLocator('#sheet').contentFrame(), 'https://docs.qq.com/sheet/embed');
    await rawLocator('#sheet').contentFrame().locator('#ok').waitFor();
    await page.evaluate(() => {
      const modal = document.createElement('div');
      modal.className = 'login-modal';
      modal.textContent = '企业微信登录';
      document.body.append(modal);
    });
    await assert.rejects(
      site.assertNoLogin(page),
      error => error.code === 'LoginRequired' && error.reasonCode === 'LoginDialogDetected'
    );

    console.log('PASS group 2 (assertNoLogin browser): page.frames() disabled, mid-scan replacement, same-node effective URL / replaceState, nested visible login iframe, hidden iframe ignored');
  } finally {
    await context.close();
  }
}

async function gridSnapshotChecks(browser) {
  const url = 'https://docs.qq.com/sheet/snap-doc';

  // Unit check: transient Execution context was destroyed recovers on next poll
  let unitAttempts = 0;
  const recoveredSnap = await gridSnapshot.readSheetSnapshot(
    {
      url: () => url,
      isClosed: () => false,
      frames: () => [
        {
          url: () => url,
          isDetached: () => false,
          evaluate: async () => {
            unitAttempts++;
            if (unitAttempts === 1) throw destroyedError();
            return {
              ready: true,
              ok: true,
              selectionUnchanged: true,
              selection: { activeSheetName: '表1', activeCell: { row: 0, col: 0 }, ranges: [] },
              snapshot: { version: 1, sheetName: '表1', sheetNames: ['表1'], rowCount: 1, colCount: 1, cells: [['']], merges: [] },
            };
          },
        },
      ],
    },
    { documentUrl: url, timeout: 1 }
  );
  assert.equal(unitAttempts, 2);
  assert.equal(recoveredSnap.snapshot.sheetName, '表1');

  // Unit check: checkAlive aborts immediately without waiting until timeout
  let abortedCalls = 0;
  await assert.rejects(
    gridSnapshot.readSheetSnapshot(
      {
        url: () => url,
        isClosed: () => false,
        frames: () => [
          {
            url: () => url,
            isDetached: () => false,
            evaluate: async () => {
              abortedCalls++;
              return { ready: false, ok: false, code: 'PageInitializing' };
            },
          },
        ],
      },
      { documentUrl: url, timeout: 5 },
      {
        checkAlive: () => {
          if (abortedCalls >= 1) {
            throw Object.assign(Error('浏览器会话已结束。'), { code: 'SessionClosed' });
          }
        },
      }
    ),
    error => error.code === 'SessionClosed'
  );
  assert.equal(abortedCalls, 1);

  // Browser check: destroy & rebuild iframe mid-read -> recovers with selectionUnchanged === true
  const context = await browser.newContext();
  try {
    const iframeHtml = buildSyntheticSheetIframeHtml();
    await context.route('**/*', async route => {
      const reqUrl = new URL(route.request().url());
      if (reqUrl.href === url) {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<iframe id="grid-frame" src="/sheet/snap-doc?embed=1" style="width:100%;height:500px;border:0;"></iframe>',
        });
      }
      if (reqUrl.href.startsWith(url + '?embed=')) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: iframeHtml });
      }
      return route.abort();
    });

    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.locator('#grid-frame').contentFrame().locator('td[data-row="2"][data-col="5"]').waitFor();

    let rebuiltOnce = false;
    await context.exposeBinding('rebuildGridFrameOnce', async () => {
      if (rebuiltOnce) return;
      rebuiltOnce = true;
      await page.locator('#grid-frame').evaluate(el => {
        const next = el.cloneNode();
        next.src = '/sheet/snap-doc?embed=2';
        el.replaceWith(next);
      });
    });

    await page.locator('#grid-frame').contentFrame().locator('body').evaluate(() => {
      let triggered = false;
      window.__onCellRead = () => {
        if (!triggered) {
          triggered = true;
          void window.rebuildGridFrameOnce();
        }
      };
    });

    const snapRes = await gridSnapshot.readSheetSnapshot(page, { documentUrl: url, timeout: 5 });
    assert.equal(rebuiltOnce, true);
    assert.equal(snapRes.snapshot.sheetName, '下料（26年12月）');
    assert.equal(snapRes.snapshot.cells[2][5], '120');
    assert.deepEqual(snapRes.selection.activeCell, { row: 0, col: 0 });

    console.log('PASS group 3 (grid-snapshot): mid-read iframe rebuild self-heals with selectionUnchanged=true and checkAlive aborts immediately');
  } finally {
    await context.close();
  }
}

async function positionRecorderChecks(browser) {
  const url = 'https://docs.qq.com/sheet/rec-doc';

  // Unit check: tick() tolerates <= 3 consecutive transient errors, resets on healthy tick, stops after 4th
  let fakeAlive = true;
  const fakeBrowser = {
    generation: 1,
    pageGeneration: 1,
    checkGeneration: val => {
      if (val !== fakeBrowser.generation) throw Object.assign(Error('浏览器会话已结束。'), { code: 'SessionClosed' });
    },
  };
  const unitRec = new PositionRecorder(fakeBrowser, { tickIntervalMs: 60000 });
  const fakeFrame = {
    url: () => url,
    isDetached: () => false,
    evaluate: async () => {
      if (!fakeAlive) throw missingContextError();
      return { installed: true, hasSpreadsheet: true, actions: [], clicks: [], activeSheetName: '下料（26年12月）' };
    },
  };
  const unitSession = {
    id: 'unit-sess',
    token: 'tok',
    config: { documentUrl: url, timeout: 5 },
    steps: [{ businessId: 'cut', name: '下料量' }],
    referenceDate: '2026-12-03',
    autoAdvanceMs: 100,
    stepIndex: 0,
    stepMode: 'waiting',
    pendingFallback: null,
    autoAdvanceAt: null,
    bannerStatus: 'waiting',
    bannerEcho: '',
    results: new Map(),
    skipped: new Set(),
    events: [],
    eventSeq: 0,
    preview: null,
    state: 'recording',
    errorCode: null,
    errorMessage: null,
    consecutiveFrameErrors: 0,
    activeSheetName: '下料（26年12月）',
    page: {
      url: () => url,
      isClosed: () => false,
      locator: selector => ({
        count: async () => 0,
        all: async () => (selector === 'iframe:visible,frame:visible' ? [] : []),
      }),
      frames: () => [fakeFrame],
    },
    generation: 1,
    pageGeneration: 1,
  };
  unitRec.session = unitSession;
  unitRec.tickTimer = setInterval(() => {}, 60000);
  try {
    fakeAlive = false;
    await unitRec.tick();
    assert.equal(unitSession.state, 'recording');
    assert.equal(unitSession.consecutiveFrameErrors, 1);
    assert.ok(unitRec.tickTimer);

    await unitRec.tick();
    assert.equal(unitSession.state, 'recording');
    assert.equal(unitSession.consecutiveFrameErrors, 2);

    await unitRec.tick();
    assert.equal(unitSession.state, 'recording');
    assert.equal(unitSession.consecutiveFrameErrors, 3);

    // Healthy tick resets counter
    fakeAlive = true;
    await unitRec.tick();
    assert.equal(unitSession.state, 'recording');
    assert.equal(unitSession.consecutiveFrameErrors, 0);

    // 4 consecutive transient errors stop pump and transition to error (FrameDetached)
    fakeAlive = false;
    for (let i = 0; i < 4; i++) {
      await unitRec.tick();
    }
    assert.equal(unitSession.state, 'error');
    assert.equal(unitSession.errorCode, 'FrameDetached');
    assert.equal(unitRec.tickTimer, null);
  } finally {
    unitRec.stopPump();
  }

  // Browser check: rebuild iframe mid-recording -> banner re-injected, session stays recording, click finishes
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const iframeHtml = buildSyntheticSheetIframeHtml();
    await context.route('**/*', async route => {
      const reqUrl = new URL(route.request().url());
      if (reqUrl.href === url) {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<iframe id="sheet-frame" src="/sheet/rec-doc?embed=1" style="width:100%;height:700px;border:0;"></iframe>',
        });
      }
      if (reqUrl.href.startsWith(url + '?embed=')) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: iframeHtml });
      }
      return route.abort();
    });

    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.locator('#sheet-frame').contentFrame().locator('td[data-row="2"][data-col="5"]').waitFor();

    const browserStub = {
      context,
      page,
      headless: false,
      generation: 1,
      pageGeneration: 1,
      documentUrl: url,
      checkGeneration(val) {
        if (val !== this.generation) throw Object.assign(Error('浏览器会话已结束。'), { code: 'SessionClosed' });
      },
      open: async () => ({}),
      backgroundPage: async () => page,
    };

    const recorder = new PositionRecorder(browserStub, { autoAdvanceMs: 80, tickIntervalMs: 30 });
    const config = { documentUrl: url, timeout: 5 };
    const started = await recorder.start(config, {
      steps: [{ businessId: 'cut', name: '下料量' }],
      referenceDate: '2026-12-03',
      autoAdvanceMs: 80,
    });
    assert.equal(started.state, 'recording');
    assert.equal(
      await page.locator('#sheet-frame').contentFrame().locator('[data-pa-position-recorder="banner"]').count(),
      1
    );

    // Destroy and rebuild #sheet-frame mid-recording
    await page.locator('#sheet-frame').evaluate(el => {
      const next = el.cloneNode();
      next.src = '/sheet/rec-doc?embed=2';
      el.replaceWith(next);
    });
    await page.locator('#sheet-frame').contentFrame().locator('td[data-row="2"][data-col="5"]').waitFor();
    await new Promise(resolve => setTimeout(resolve, 120));

    const afterRebuild = await recorder.status({ sessionId: started.sessionId });
    assert.equal(afterRebuild.state, 'recording', 'session must stay recording across iframe rebuild');
    assert.equal(
      await page.locator('#sheet-frame').contentFrame().locator('[data-pa-position-recorder="banner"]').count(),
      1,
      'banner must automatically re-inject into rebuilt iframe'
    );

    // Click data cell in rebuilt iframe -> captured and finishes
    await page.locator('#sheet-frame').contentFrame().locator('td[data-row="2"][data-col="5"]').click();
    await new Promise(resolve => setTimeout(resolve, 220));
    const finished = await recorder.status({ sessionId: started.sessionId });
    assert.equal(finished.state, 'finished');
    assert.equal(finished.items[0]?.position?.mode, 'identity');
    assert.deepEqual(finished.items[0]?.position?.identity?.pathLabels, ['下料', '滨海公司', '吨']);

    // Cancel & clearPreview ignore transient detach on stale frames
    await recorder.cancel('user', started.sessionId);
    assert.equal(
      await page.locator('#sheet-frame').contentFrame().locator('[data-pa-position-recorder="banner"]').count(),
      0
    );
    await recorder.clearFrames(
      {
        isClosed: () => false,
        url: () => url,
        frames: () => [
          {
            url: () => url,
            isDetached: () => false,
            evaluate: async () => {
              throw destroyedError();
            },
          },
        ],
      },
      config,
      'stale-token'
    );

    console.log('PASS group 4 (position-recorder): mid-recording iframe rebuild self-heals, re-injects banner, finishes click, and stops after >3 consecutive transient errors');

    // Group 5: PositionRecorder.preview() + TencentPermissions.inspect() recover when iframe detaches/rebuilds mid-permission-check
    await page.locator('#sheet-frame').evaluate(el => {
      const next = el.cloneNode();
      next.src = '/sheet/rec-doc?embed=3';
      el.replaceWith(next);
    });
    await page.locator('#sheet-frame').contentFrame().locator('td[data-row="2"][data-col="5"]').waitFor();
    await page.locator('#sheet-frame').contentFrame().locator('body').evaluate(() => {
      class PermRange {
        constructor(sheetId, sr, er, sc, ec) {
          this.sheetId = sheetId;
          this.startRowIndex = sr;
          this.endRowIndex = er;
          this.startColIndex = sc;
          this.endColIndex = ec;
        }
        clone() {
          return new PermRange(this.sheetId, this.startRowIndex, this.endRowIndex, this.startColIndex, this.endColIndex);
        }
        isInvalid() {
          return this.startRowIndex < 0 || this.startColIndex < 0 || this.endRowIndex < this.startRowIndex || this.endColIndex < this.startColIndex;
        }
        contains(other) {
          return this.sheetId === other.sheetId && !this.isInvalid() && !other.isInvalid() &&
            this.startRowIndex <= other.startRowIndex && other.endRowIndex <= this.endRowIndex &&
            this.startColIndex <= other.startColIndex && other.endColIndex <= this.endColIndex;
        }
        isAll() { return this.isRow() && this.isCol(); }
        isRow() { return this.startColIndex === 0 && this.endColIndex === 2147483647; }
        isCol() { return this.startRowIndex === 0 && this.endRowIndex === 2147483647; }
      }
      const app = window.SpreadsheetApp;
      const sheet = app.workbook.activeSheet;
      sheet.getSheetProtection = () => undefined;
      window.basicClientVars = { authInfo: { attribute: { canEdit: true } } };
      window.clientVars = { privilegeAttribute: { can_edit: 1 }, privilegeExpire: false, dataIniting: false };
      const eventBus = { listen: () => {}, remove: () => {} };
      app.event = { init: eventBus, rangeAuthEvent: eventBus };
      app.sheetStatus = { getRangeCanEdit: () => true };
      app.view.getSelectionRanges = () => [new PermRange(sheet.getSheetId(), 0, 0, 0, 0)];
      app.workbook.workbookRangeManager = {
        getAllWorkbookRanges: () => [],
        getWorkbookRangesByType: () => [],
        getWorkbookRangeById: () => undefined,
        getWorkbookRangeBySheetId: () => [],
      };
    });

    const authState = { authentication: 'authenticated', authenticationSource: 'server', authenticationStale: false };
    const permBrowserStub = {
      ...browserStub,
      authentication: {
        scopeVersion: 1,
        principalScope: 'synthetic-scope',
        snapshot: () => authState,
        verify: async () => authState,
        waitForObservation: async () => {},
      },
    };
    const permissions = new TencentPermissions(permBrowserStub);
    const rawInspect = permissions.inspect.bind(permissions);
    let injectedTransient = false;
    permissions.inspect = async (cfg, targetPage, auth) => {
      if (!injectedTransient) {
        injectedTransient = true;
        const origEval = page.frames.bind(page);
        let firstCall = true;
        targetPage.frames = () => {
          const list = origEval();
          if (firstCall) {
            firstCall = false;
            return [
              {
                url: () => url,
                isDetached: () => false,
                evaluate: async () => { throw destroyedError(); },
              },
              ...list,
            ];
          }
          return list;
        };
      }
      return rawInspect(cfg, targetPage, auth);
    };
    permBrowserStub.permissions = permissions;

    const permRecorder = new PositionRecorder(permBrowserStub);
    let permReloads = 0;
    const origPermReload = page.reload.bind(page);
    page.reload = async (...args) => { permReloads++; return origPermReload(...args); };
    const activeBeforePerm = await page.locator('#sheet-frame').contentFrame().locator('body').evaluate(() => window.SpreadsheetApp.view.getActiveCell());

    const permPreview = await permRecorder.preview(config, {
      items: [{
        businessId: 'cut',
        name: '下料量',
        position: finished.items[0].position,
      }],
      date: '2026-12-01',
      highlight: false,
    });
    assert.equal(injectedTransient, true);
    assert.deepEqual(permPreview.items[0].permission, { status: 'writable' });
    assert.equal(permReloads, 0);
    const activeAfterPerm = await page.locator('#sheet-frame').contentFrame().locator('body').evaluate(() => window.SpreadsheetApp.view.getActiveCell());
    assert.deepEqual(activeAfterPerm, activeBeforePerm, 'permission preview must preserve selection');
    permissions.dispose();

    console.log('PASS group 5 (permissions + preview): recovers from transient detached frame with zero reload and unchanged selection');
  } finally {
    await context.close();
  }
}

async function d31SubframeHardeningChecks() {
  // 1. TargetClosed / PageClosed / SessionClosed must never be classified as transient.
  for (const err of [
    Object.assign(Error('Frame has been detached'), { code: 'TargetClosed' }),
    Object.assign(Error('Target closed'), { code: 'FrameDetached' }),
    Error('Session closed'),
    Error('Browser has been closed'),
  ]) {
    assert.equal(frameGuard.isTransientFrameError(err), false, `must not swallow closed error: ${err.message}`);
  }

  // 2. safeIsSubframeVisible: root frame -> true; detached -> false; transient frameElement -> false + dispose(); TargetClosed -> throws + dispose().
  assert.equal(await frameGuard.safeIsSubframeVisible({ parentFrame: () => null }), true);
  assert.equal(await frameGuard.safeIsSubframeVisible({ parentFrame: () => ({}), isDetached: () => true }), false);

  let disposedDetached = false;
  assert.equal(await frameGuard.safeIsSubframeVisible({
    parentFrame: () => ({}),
    isDetached: () => false,
    frameElement: async () => ({
      isVisible: async () => { throw detachedError('frame has been detached'); },
      dispose: async () => { disposedDetached = true; },
    }),
  }), false);
  assert.equal(disposedDetached, true);

  let disposedClosed = false;
  await assert.rejects(
    () => frameGuard.safeIsSubframeVisible({
      parentFrame: () => ({}),
      isDetached: () => false,
      frameElement: async () => ({
        isVisible: async () => { throw Object.assign(Error('Target closed'), { code: 'TargetClosed' }); },
        dispose: async () => { disposedClosed = true; },
      }),
    }),
    err => err.code === 'TargetClosed'
  );
  assert.equal(disposedClosed, true);

  // 3. login.cjs readEnterpriseLogin skips detached/invisible subframes and disposes frameElement.
  const loginMod = require('../../src/ProductionAssistant.Assets/TencentSheet/login.cjs');
  let loginDisposed = false;
  const fakeLoginPage = {
    url: () => 'https://docs.qq.com/sheet/TEST',
    frames: () => [
      {
        url: () => 'https://open.work.weixin.qq.com/wwopen/sso/qrConnect',
        isDetached: () => true,
        parentFrame: () => ({}),
        frameElement: async () => { throw Error('should not call frameElement on detached frame'); },
      },
      {
        url: () => 'https://open.work.weixin.qq.com/wwopen/sso/qrConnect',
        isDetached: () => false,
        parentFrame: () => ({}),
        frameElement: async () => ({
          isVisible: async () => false,
          dispose: async () => { loginDisposed = true; },
        }),
      },
    ],
  };
  const loginRes = await loginMod.readEnterpriseLogin(
    { page: fakeLoginPage, context: { pages: () => [fakeLoginPage] } },
    { pagesBefore: new Set() }
  );
  assert.deepEqual(loginRes, {});
  assert.equal(loginDisposed, true);

  // 4. runner.cjs writeFailureObservation skips detached subframes without aborting remaining frames.
  const siteSrc = fs.readFileSync(
    path.resolve(__dirname, '../../src/ProductionAssistant.Assets/TencentSheet/site-adapter.cjs'),
    'utf8'
  );
  const runnerSrc = fs.readFileSync(
    path.resolve(__dirname, '../../src/ProductionAssistant.Assets/TencentSheet/runner.cjs'),
    'utf8'
  );
  assert.equal(siteSrc.includes('safeIsSubframeVisible'), true);
  assert.equal(siteSrc.includes('element?.dispose?.()'), true);
  assert.equal(runnerSrc.includes('frame.isDetached?.()'), true);

  console.log('PASS group 6 (D3.1 subframe hardening): closed errors not swallowed, safeIsSubframeVisible disposes handles, login/site-adapter/runner tolerate detached frames');
}

const fs = require('node:fs');
const path = require('node:path');

async function main() {
  await frameGuardUnitChecks();
  await d31SubframeHardeningChecks();
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server'] });
  try {
    await assertNoLoginBrowserChecks(browser);
    await gridSnapshotChecks(browser);
    await positionRecorderChecks(browser);
  } finally {
    await browser.close();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = {
  frameGuardUnitChecks,
  assertNoLoginBrowserChecks,
  gridSnapshotChecks,
  positionRecorderChecks,
};
