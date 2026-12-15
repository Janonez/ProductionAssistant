'use strict';

const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const {
  PreflightInspector,
  computeCellFingerprint,
  mapPreflightPermission,
} = require('../../src/ProductionAssistant.Assets/TencentSheet/preflight-inspector.cjs');
const {
  readGridPage,
  effectiveCellDetails,
} = require('../../src/ProductionAssistant.Assets/TencentSheet/grid-snapshot.cjs');
const { PositionRecorder } = require('../../src/ProductionAssistant.Assets/TencentSheet/position-recorder.cjs');
const { TencentPermissions } = require('../../src/ProductionAssistant.Assets/TencentSheet/permissions.cjs');
const { dispatch } = require('../../src/ProductionAssistant.Assets/TencentSheet/runner.cjs');

function buildSyntheticPreflightHtml(options = {}) {
  const readOnly = Boolean(options.readOnly);
  const protectedRanges = Array.isArray(options.protectedRanges) ? options.protectedRanges : [];
  const dcsLoaded = options.dcsLoaded !== false;

  const statePayload = JSON.stringify({ readOnly, protectedRanges, dcsLoaded });
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>集团生产日报（演练合成表） - 腾讯文档</title></head>
<body>
  <div id="grid"></div>
  <script>
    (() => {
      const cfg = ${statePayload};
      class Range {
        constructor(sheetId = 'sheet-dec', sr = 0, er = 0, sc = 0, ec = 0) {
          this.sheetId = sheetId;
          this.startRowIndex = sr;
          this.endRowIndex = er;
          this.startColIndex = sc;
          this.endColIndex = ec;
        }
        clone() { return new Range(this.sheetId, this.startRowIndex, this.endRowIndex, this.startColIndex, this.endColIndex); }
        isInvalid() { return this.startRowIndex < 0 || this.startColIndex < 0 || this.endRowIndex < this.startRowIndex || this.endColIndex < this.startColIndex; }
        contains(other) {
          return this.sheetId === other.sheetId && !this.isInvalid() && !other.isInvalid() &&
            this.startRowIndex <= other.startRowIndex && other.endRowIndex <= this.endRowIndex &&
            this.startColIndex <= other.startColIndex && other.endColIndex <= this.endColIndex;
        }
        isAll() { return this.isRow() && this.isCol(); }
        isRow() { return this.startColIndex === 0 && this.endColIndex === 2147483647; }
        isCol() { return this.startRowIndex === 0 && this.endRowIndex === 2147483647; }
      }

      const cellsDec = {
        '0,0': { raw: '序号' },
        '0,1': { raw: '业务' },
        '0,2': { raw: '单位' },
        '0,3': { raw: '2026年12月1日' },
        '0,4': { raw: '2026年12月2日' },
        '0,5': { raw: '2026年12月3日' },
        // Row 1: 下料 (D2=12.50, E2=0, F2=empty)
        '1,0': { raw: 1 },
        '1,1': { raw: '下料' },
        '1,2': { raw: '吨' },
        '1,3': { raw: 12.5, formatted: '12.50' },
        '1,4': { raw: 0, formatted: '0' },
        // Row 2: 焊接 (D3=formula via getFormula+result, E3=formula via '=' string, F3=88.25)
        '2,0': { raw: 2 },
        '2,1': { raw: '焊接' },
        '2,2': { raw: '吨' },
        '2,3': { raw: 100, formatted: '100', formula: '=SUM(D2:D2)*8', formulaResult: 100, isFormula: true },
        '2,4': { raw: '=D2+10', formatted: '22.5' },
        '2,5': { raw: 88.25, formatted: '88.25' },
        // Row 3: 涂装 (protected in test scenarios)
        '3,0': { raw: 3 },
        '3,1': { raw: '涂装' },
        '3,2': { raw: '吨' },
        '3,3': { raw: '' },
        '3,4': { raw: 0, formatted: '0' },
      };

      const cellsJan = {
        '0,0': { raw: '序号' },
        '0,1': { raw: '业务' },
        '0,2': { raw: '单位' },
        '0,3': { raw: '2027年1月1日' },
        '0,4': { raw: '2027年1月2日' },
        '1,0': { raw: 1 },
        '1,1': { raw: '下料' },
        '1,2': { raw: '吨' },
        '1,3': { raw: 42, formatted: '42' },
      };

      function makeCell(spec) {
        if (!spec) return null;
        return {
          getValue: () => spec.raw,
          getFormattedValue: () => (spec.formatted !== undefined ? { value: spec.formatted } : { value: spec.raw }),
          isFormula: () => Boolean(spec.isFormula),
          getFormula: () => spec.formula,
          getCellFormulaResult: () => (spec.formulaResult !== undefined ? { value: spec.formulaResult } : undefined),
        };
      }

      function makeSheet(id, name, cells) {
        return {
          getSheetId: () => id,
          getSheetName: () => name,
          getIsInitialized: () => true,
          getDisplayHidden: () => false,
          getRowCount: () => 50,
          getColCount: () => 20,
          cellDataGrid: { getLastRow: () => 5, getLastCol: () => 6, blockWidth: 32, blockHeight: 50 },
          mergeManager: { mergeList: [] },
          getSheetProtection: () => undefined,
          getCellDataAtPosition: (r, c, opts) => {
            if (!opts || opts.isIgnoreCustomSheetView !== true) return null;
            return makeCell(cells[r + ',' + c]);
          },
        };
      }

      const sheetDec = makeSheet('sheet-dec', '生产（26年12月）', cellsDec);
      const sheetJan = makeSheet('sheet-jan', '生产（27年1月）', cellsJan);
      const sheets = [sheetDec, sheetJan];
      const ranges = cfg.protectedRanges.map((r, idx) => {
        const range = new Range(r.sheetId || 'sheet-dec', r.sr, r.er, r.sc, r.ec);
        return { getId: () => r.id || ('prot-' + idx), getType: () => 3, getRange: () => range };
      });
      const events = new Map();
      const eventBus = {
        listen: (name, fn) => { const list = events.get(name) || []; list.push(fn); events.set(name, list); },
        remove: (name, fn) => events.set(name, (events.get(name) || []).filter(f => f !== fn)),
      };

      const selection = new Range('sheet-dec', 1, 1, 3, 3);
      const activeCell = { rowIndex: 1, colIndex: 3 };

      window.basicClientVars = { authInfo: { attribute: { canEdit: !cfg.readOnly } } };
      window.clientVars = {
        dataIniting: false,
        privilegeAttribute: { can_edit: cfg.readOnly ? 0 : 1 },
        privilegeExpire: false,
      };
      window.SpreadsheetApp = {
        event: { init: eventBus, rangeAuthEvent: eventBus },
        dataCenterService: {
          getIsLoaded: () => cfg.dcsLoaded,
          getIsFetching: () => false,
        },
        view: {
          getActiveCell: () => activeCell,
          getSelectionRanges: () => [selection],
        },
        sheetStatus: { getRangeCanEdit: () => true },
        workbook: {
          activeSheet: sheetDec,
          worksheetManager: {
            getSheetList: () => sheets,
            getDisplayedSheetList: () => sheets,
            getSheetBySheetId: id => sheets.find(s => s.getSheetId() === id),
            getSheetBySheetName: name => sheets.find(s => s.getSheetName() === name),
          },
          workbookRangeManager: {
            getAllWorkbookRanges: () => ranges,
            getWorkbookRangesByType: type => ranges.filter(r => r.getType() === type),
            getWorkbookRangeById: id => ranges.find(r => r.getId() === id),
            getWorkbookRangeBySheetId: (id, type) => ranges.filter(r => r.getType() === type && r.getRange().sheetId === id),
          },
        },
      };
    })();
  </script>
</body>
</html>`;
}

function makeIdentityPosition(businessName, evidenceAddress) {
  return {
    status: 'configured',
    mode: 'identity',
    identity: {
      version: 1,
      sheet: { template: '生产（{yy}年{M}月）', sample: '生产（26年12月）' },
      axis: 'columns',
      date: { format: '{yyyy}年{M}月{d}日', span: 1, offset: 0 },
      crossLabels: [],
      pathLabels: [businessName, '吨'],
      evidence: { date: '2026-12-01', address: evidenceAddress, sheet: '生产（26年12月）' },
    },
  };
}

async function runUnitChecks() {
  // 1. Fingerprint determinism & sensitivity
  const fp1 = computeCellFingerprint({ sheetId: 's1', address: 'd2', rawValue: '0', displayText: '0', hasFormula: false });
  const fp2 = computeCellFingerprint({ sheetId: 's1', address: 'D2', rawValue: '0', displayText: '0', hasFormula: false });
  const fpEmpty = computeCellFingerprint({ sheetId: 's1', address: 'D2', rawValue: '', displayText: '', hasFormula: false });
  const fpFormula = computeCellFingerprint({ sheetId: 's1', address: 'D2', rawValue: '0', displayText: '0', hasFormula: true });
  assert.equal(fp1, fp2);
  assert.equal(fp1.length, 64);
  assert.notEqual(fp1, fpEmpty, 'explicit 0 fingerprint must differ from blank cell');
  assert.notEqual(fp1, fpFormula, 'formula flag must alter fingerprint');

  // 2. readGridPage includeCellDetails semantic checks (0 vs empty vs formula)
  const vm = require('node:vm');
  const makeCell = spec => {
    if (!spec) return null;
    return {
      getValue: () => spec.raw,
      getFormattedValue: () => (spec.formatted !== undefined ? { value: spec.formatted } : undefined),
      isFormula: () => Boolean(spec.isFormula),
      getFormula: () => spec.formula,
      getCellFormulaResult: () => (spec.formulaResult !== undefined ? { value: spec.formulaResult } : undefined),
    };
  };
  const cells = {
    '0,0': { raw: '标题' },
    '1,0': { raw: 0, formatted: '0' },
    '1,1': { raw: '=SUM(A1:A1)', formatted: '0', isFormula: true },
    '1,2': { raw: '', formatted: '' },
    '1,3': { raw: undefined, formula: '=A2*2', formulaResult: 0 },
    '1,4': { raw: { value: 0 }, formatted: '-' },
  };
  const sheet = {
    getSheetId: () => 's1',
    getSheetName: () => '表1',
    getIsInitialized: () => true,
    getRowCount: () => 10,
    getColCount: () => 10,
    cellDataGrid: { getLastRow: () => 2, getLastCol: () => 5 },
    mergeManager: { mergeList: [] },
    getCellDataAtPosition: (r, c) => makeCell(cells[`${r},${c}`]),
  };
  const ctx = {
    window: {
      clientVars: { dataIniting: false },
      SpreadsheetApp: {
        view: { getActiveCell: () => ({ rowIndex: 0, colIndex: 0 }), getSelectionRanges: () => [] },
        workbook: {
          activeSheet: sheet,
          worksheetManager: { getDisplayedSheetList: () => [sheet], getSheetBySheetId: () => sheet },
        },
      },
    },
    document: { querySelectorAll: () => [] },
  };
  ctx.window.window = ctx.window;
  ctx.window.document = ctx.document;
  vm.createContext(ctx);
  const res = JSON.parse(JSON.stringify(vm.runInContext(`(${readGridPage.toString()})({ includeCellDetails: true })`, ctx)));
  assert.equal(res.ok, true);
  assert.deepEqual(effectiveCellDetails(res.snapshot, 1, 0), {
    rawValue: '0',
    displayText: '0',
    isEmpty: false,
    hasFormula: false,
    merge: null,
    originRow: 1,
    originCol: 0,
  });
  assert.deepEqual(effectiveCellDetails(res.snapshot, 1, 4), {
    rawValue: '0',
    displayText: '-',
    isEmpty: false,
    hasFormula: false,
    merge: null,
    originRow: 1,
    originCol: 4,
  });
  assert.deepEqual(effectiveCellDetails(res.snapshot, 1, 1), {
    rawValue: '=SUM(A1:A1)',
    displayText: '0',
    isEmpty: false,
    hasFormula: true,
    merge: null,
    originRow: 1,
    originCol: 1,
  });
  assert.deepEqual(effectiveCellDetails(res.snapshot, 1, 2), {
    rawValue: '',
    displayText: '',
    isEmpty: true,
    hasFormula: false,
    merge: null,
    originRow: 1,
    originCol: 2,
  });
  assert.deepEqual(effectiveCellDetails(res.snapshot, 1, 3), {
    rawValue: '=A2*2',
    displayText: '0',
    isEmpty: false,
    hasFormula: true,
    merge: null,
    originRow: 1,
    originCol: 3,
  });

  // 3. RecorderBusy mutex check
  const busyRecorder = { isRecording: () => true, session: { state: 'recording' } };
  const busyInspector = new PreflightInspector({}, busyRecorder);
  const busyRes = await busyInspector.inspectRunTargets({
    documentUrl: 'https://docs.qq.com/sheet/synthetic-preflight',
    targetDate: '2026-12-01',
    targets: [{ businessId: 'b1', businessName: '下料', position: makeIdentityPosition('下料', 'D2') }],
  });
  assert.equal(busyRes.blockingError?.code, 'RecorderBusy');

  // 4. SnapshotIncomplete guardrail & single-read-per-sheet grouping
  let readCount = 0;
  const incompleteBrowser = {
    context: {},
    headless: true,
    generation: 1,
    pageGeneration: 1,
    checkGeneration: () => {},
    backgroundPage: async () => ({
      isClosed: () => false,
      url: () => 'https://docs.qq.com/sheet/synthetic-preflight',
      frames: () => [{
        url: () => 'https://docs.qq.com/sheet/synthetic-preflight',
        isDetached: () => false,
        evaluate: async fn => {
          const fnSrc = fn.toString();
          if (fnSrc.includes('readGridPage')) {
            readCount++;
            return {
              ready: true,
              ok: true,
              selection: {},
              selectionUnchanged: true,
              chunkMeta: {
                sheetId: 'sheet-dec',
                sheetName: '生产（26年12月）',
                isActiveSheet: true,
                totalRows: 50,
                totalCols: 64,
                blockWidth: 32,
                blockHeight: 50,
                dcsAvailable: true,
                dcsIsLoaded: false,
                dcsIsFetching: false,
              },
              snapshot: {
                version: 1,
                sheetId: 'sheet-dec',
                sheetName: '生产（26年12月）',
                sheetNames: ['生产（26年12月）'],
                rowCount: 2,
                colCount: 4,
                totalRows: 50,
                totalCols: 64,
                cells: [['序号', '业务', '单位', '2026年12月1日'], ['1', '下料', '吨', '12']],
                merges: [],
                hiddenRows: [],
                filterHiddenRows: [],
                hiddenCols: [],
                hasPivotTable: false,
              },
            };
          }
          if (fnSrc.includes('captureScrollStatePage')) return { colOffset: 0, rowOffset: 0, scrollLeft: 0, scrollTop: 0 };
          if (fnSrc.includes('triggerBlockLoadPage')) return { triggered: false, method: null, didScroll: false, selectionUnchanged: true };
          return null;
        },
      }],
      locator: () => ({ all: async () => [], count: async () => 0 }),
    }),
    sheetChunks: {
      snapshot: () => ({
        inFlightCount: 0,
        sheetInFlightCount: 0,
        hasSheetRecord: true,
        hasAnyRecord: true,
        fullSheetLoaded: false,
        coveredRects: [{ startRow: 0, endRow: 49, startCol: 0, endCol: 31 }],
        unattributedOpenDocRects: [],
        lastActivityAt: 0,
      }),
    },
    authentication: {
      waitForServerResult: async () => ({ authentication: 'authenticated', authenticationSource: 'server', authenticationStale: false }),
      snapshot: () => ({ authentication: 'authenticated', authenticationSource: 'server', authenticationStale: false }),
    },
  };
  const incompleteInspector = new PreflightInspector(incompleteBrowser, new PositionRecorder(incompleteBrowser));
  // Short-circuit readSheetSnapshot timeout by overriding options in a quick wrapper check via gridSnapshot.readSheetSnapshot
  const incompletePage = await incompleteBrowser.backgroundPage();
  const { readSheetSnapshot } = require('../../src/ProductionAssistant.Assets/TencentSheet/grid-snapshot.cjs');
  await assert.rejects(
    () => readSheetSnapshot(incompletePage, { documentUrl: 'https://docs.qq.com/sheet/synthetic-preflight' }, {
      chunkTracker: incompleteBrowser.sheetChunks,
      timeoutMs: 80,
      maxTriggerAttempts: 0,
      includeCellDetails: true,
    }),
    err => err.code === 'SnapshotIncomplete'
  );
  assert.ok(readCount >= 1);
  assert.equal(mapPreflightPermission({ documentAccess: 'allowed', editPermission: 'editable' }, { protection: 'protected', eligibility: 'unknown', reason: 'range-privilege-missing' }, { isHeaded: true }).code, 'PermissionUnverified');
}

async function runBrowserChecks() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const context = await browser.newContext();
    let html = buildSyntheticPreflightHtml({ readOnly: false, protectedRanges: [{ id: 'prot-paint', sr: 3, er: 3, sc: 3, ec: 5 }] });
    const httpMethods = [];
    let reloadCount = 0;

    await context.route('https://docs.qq.com/**', async route => {
      const req = route.request();
      httpMethods.push(req.method());
      const u = new URL(req.url());
      if (u.pathname === '/sheet/synthetic-preflight') {
        await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    const page = await context.newPage();
    const originalReload = page.reload.bind(page);
    page.reload = async opts => {
      reloadCount++;
      return originalReload(opts);
    };

    const docUrl = 'https://docs.qq.com/sheet/synthetic-preflight';
    await page.goto(docUrl, { waitUntil: 'domcontentloaded' });

    let readSnapshotCalls = 0;
    const origEval = page.evaluate.bind(page);
    const frameEvalSpy = frame => {
      if (frame.__spied) return;
      frame.__spied = true;
      const orig = frame.evaluate.bind(frame);
      frame.evaluate = async (fn, arg) => {
        if (fn.toString().includes('function readGridPage')) readSnapshotCalls++;
        return orig(fn, arg);
      };
    };
    frameEvalSpy(page.mainFrame());

    const authState = {
      authentication: 'authenticated',
      authenticationSource: 'server',
      authenticationStale: false,
      authenticationObservedAt: new Date().toISOString(),
    };
    const fakeBrowser = {
      context,
      page,
      headless: true,
      generation: 1,
      pageGeneration: 1,
      documentUrl: docUrl,
      checkGeneration(gen) { if (gen !== this.generation) throw Error('SessionClosed'); },
      authentication: {
        scopeVersion: 1,
        principalScope: 'synthetic-principal',
        waitForServerResult: async () => authState,
        verify: async () => authState,
        waitForObservation: async () => {},
        snapshot: () => authState,
      },
      permissions: null,
      sheetChunks: {
        snapshot: () => ({
          inFlightCount: 0,
          sheetInFlightCount: 0,
          hasSheetRecord: true,
          hasAnyRecord: true,
          fullSheetLoaded: true,
          coveredRects: [],
          unattributedOpenDocRects: [],
          lastActivityAt: 0,
        }),
      },
      async backgroundPage() { return page; },
    };
    fakeBrowser.permissions = new TencentPermissions(fakeBrowser);

    const recorder = new PositionRecorder(fakeBrowser);
    const inspector = new PreflightInspector(fakeBrowser, recorder);

    // Case A: Multi-business same sheet reads snapshot ONCE; reads 12.50, explicit 0, blank, and formula cells; zero selection change; zero non-GET requests.
    const selBefore = await origEval(() => JSON.stringify({
      ac: window.SpreadsheetApp.view.getActiveCell(),
      rs: window.SpreadsheetApp.view.getSelectionRanges(),
    }));

    const res1 = await inspector.inspectRunTargets({
      documentUrl: docUrl,
      targetDate: '2026-12-02',
      targets: [
        { businessId: 'cut', businessName: '下料', position: makeIdentityPosition('下料', 'D2') },
        { businessId: 'weld', businessName: '焊接', position: makeIdentityPosition('焊接', 'D3') },
      ],
    });
    assert.equal(res1.blockingError, null);
    assert.equal(readSnapshotCalls, 1, 'same sheet across multiple businesses must read snapshot only once');
    assert.equal(res1.items.length, 2);

    // cut on 2026-12-02 -> E2 = explicit 0
    assert.equal(res1.items[0].ok, true);
    assert.equal(res1.items[0].target.address, 'E2');
    assert.deepEqual(res1.items[0].existing, { rawValue: '0', displayText: '0', isEmpty: false, hasFormula: false });
    assert.equal(res1.items[0].permission.status, 'writable');

    // weld on 2026-12-02 -> E3 = formula '=D2+10'
    assert.equal(res1.items[1].ok, true);
    assert.equal(res1.items[1].target.address, 'E3');
    assert.equal(res1.items[1].existing.hasFormula, true);
    assert.equal(res1.items[1].existing.rawValue, '=D2+10');
    assert.equal(res1.items[1].permission.status, 'writable');

    // Case B: Empty cell (F2 on 2026-12-03) and formula cell via getFormula() (D3 on 2026-12-01)
    readSnapshotCalls = 0;
    const res2 = await inspector.inspectRunTargets({
      documentUrl: docUrl,
      targetDate: '2026-12-03',
      targets: [{ businessId: 'cut', businessName: '下料', position: makeIdentityPosition('下料', 'D2') }],
    });
    assert.equal(readSnapshotCalls, 1);
    assert.equal(res2.items[0].target.address, 'F2');
    assert.deepEqual(res2.items[0].existing, { rawValue: '', displayText: '', isEmpty: true, hasFormula: false });

    const resFormulaObj = await inspector.inspectRunTargets({
      documentUrl: docUrl,
      targetDate: '2026-12-01',
      targets: [{ businessId: 'weld', businessName: '焊接', position: makeIdentityPosition('焊接', 'D3') }],
    });
    assert.equal(resFormulaObj.items[0].target.address, 'D3');
    assert.equal(resFormulaObj.items[0].existing.hasFormula, true);
    assert.equal(resFormulaObj.items[0].existing.rawValue, '=SUM(D2:D2)*8');
    assert.equal(resFormulaObj.items[0].existing.displayText, '100');

    // Case C: Headed window + protected cell with expired 15s cache -> MUST NOT reload, returns PermissionUnverified
    fakeBrowser.headless = false;
    reloadCount = 0;
    const resHeadedProtected = await inspector.inspectRunTargets({
      documentUrl: docUrl,
      targetDate: '2026-12-01',
      targets: [{ businessId: 'paint', businessName: '涂装', position: makeIdentityPosition('涂装', 'D4') }],
    });
    assert.equal(reloadCount, 0, 'headed browser window must NEVER call page.reload()');
    assert.equal(resHeadedProtected.items[0].permission.status, 'PermissionUnverified');
    assert.equal(resHeadedProtected.items[0].permission.code, 'PermissionUnverified');

    // Case D: Headless window + protected cell with missing/expired 15s cache -> reloads ONCE and captures range privilege
    fakeBrowser.headless = true;
    reloadCount = 0;
    const origReloadForPrivilege = page.reload;
    page.reload = async opts => {
      const res = await origReloadForPrivilege(opts);
      const req = {
        url: () => 'https://docs.qq.com/service/rpc',
        postData: () => 'service=get_user_range_privilege',
        frame: () => ({ page: () => page, url: () => docUrl }),
      };
      fakeBrowser.permissions.onRequest(req);
      fakeBrowser.permissions.onResponse({
        request: () => req,
        status: () => 200,
        json: async () => ({
          retcode: 0,
          data: {
            isOwner: false,
            rangeCheckResList: [{ rangeId: 'prot-paint', rangePolicy: 1, rangePrivilege: 1, rangeOtherPrivilegeType: 1 }],
          },
        }),
      });
      return res;
    };
    const resHeadlessProtected = await inspector.inspectRunTargets({
      documentUrl: docUrl,
      targetDate: '2026-12-01',
      targets: [{ businessId: 'paint', businessName: '涂装', position: makeIdentityPosition('涂装', 'D4') }],
    });
    assert.equal(reloadCount, 1, 'headless background page should reload once on expired range privilege');
    assert.equal(resHeadlessProtected.items[0].permission.status, 'protected');
    assert.equal(resHeadlessProtected.items[0].permission.code, 'CellProtected');

    // Case E: Document read-only
    html = buildSyntheticPreflightHtml({ readOnly: true });
    await origReloadForPrivilege({ waitUntil: 'domcontentloaded' });
    fakeBrowser.permissions.reset();
    const resReadOnly = await inspector.inspectRunTargets({
      documentUrl: docUrl,
      targetDate: '2026-12-01',
      targets: [{ businessId: 'cut', businessName: '下料', position: makeIdentityPosition('下料', 'D2') }],
    });
    assert.equal(resReadOnly.items[0].permission.status, 'readonly');
    assert.equal(resReadOnly.items[0].permission.code, 'DocumentReadOnly');

    const selAfter = await origEval(() => JSON.stringify({
      ac: window.SpreadsheetApp.view.getActiveCell(),
      rs: window.SpreadsheetApp.view.getSelectionRanges(),
    }));
    assert.equal(selAfter, selBefore, 'selection must remain completely unchanged');
    assert.ok(httpMethods.every(m => m === 'GET'), `expected only GET requests, observed: ${[...new Set(httpMethods)].join(',')}`);

    // Case F: runner.dispatch smoke test for missing/invalid parameters without touching real profile
    await assert.rejects(() => dispatch({ operation: 'inspectRunTargets', documentUrl: 'https://example.com/bad', targetDate: '2026-12-01', targets: [] }));

    fakeBrowser.permissions.dispose();
    await context.close();
  } finally {
    await browser.close();
  }
}

async function main() {
  await runUnitChecks();
  await runBrowserChecks();
  console.log('PASS preflight-inspector checks: empty/zero/formula reads, SHA-256 fingerprint, single-read per sheet, SnapshotIncomplete, RecorderBusy, headed no-reload PermissionUnverified, headless range reload, readonly, zero selection mutation, zero non-GET requests');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
