'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { TencentDocsBrowser } = require('../../src/ProductionAssistant.App/Assets/TencentSheet/browser.cjs');
const {
  readGridPage,
  readSheetSnapshot,
  mergeAt,
  effectiveCell,
  effectiveText,
  anonymizeSnapshot,
} = require('../../src/ProductionAssistant.App/Assets/TencentSheet/grid-snapshot.cjs');

function createSyntheticRealm(options = {}) {
  const {
    initializing = false,
    denied = false,
    mutateSelectionOnRead = false,
    remapWhenViewNotIgnored = false,
    pivotRangeCount = 0,
    sheets = null,
  } = options;

  let activeSelection = {
    sheetId: 'sheet-dec',
    startRowIndex: 8,
    endRowIndex: 8,
    startColIndex: 5,
    endColIndex: 5,
  };
  let activeCell = { rowIndex: 8, colIndex: 5 };
  const calls = { ignoreCustomSheetViewFlags: [] };

  function makeCell(spec) {
    if (!spec) return null;
    if (typeof spec === 'string') {
      return {
        getValue: () => spec,
        getFormattedValue: () => ({ value: spec }),
      };
    }
    return {
      getValue: () => spec.raw,
      getFormattedValue: () => (spec.formatted !== undefined ? { value: spec.formatted } : undefined),
      isRstType: () => Boolean(spec.rich),
      getCellFormulaResult: () => (spec.formulaResult !== undefined ? { value: spec.formulaResult } : undefined),
      getMergeReference: () => spec.mergeRef,
      getPivotTableRef: () => spec.pivotRef,
    };
  }

  function buildSheet({
    id = 'sheet-dec',
    name = '下料、焊接（26年12月）',
    initialized = !initializing,
    hidden = false,
    totalRows = 100,
    totalCols = 60,
    lastRow = 35,
    lastCol = 9,
    cells = {},
    merges = [],
    userHiddenRows = [],
    filterHiddenRows = [],
    userHiddenCols = [],
  } = {}) {
    return {
      getSheetId: () => id,
      getSheetName: () => name,
      getIsInitialized: () => initialized,
      getDisplayHidden: () => hidden,
      getRowCount: () => totalRows,
      getColCount: () => totalCols,
      cellDataGrid: lastRow !== null ? { getLastRow: () => lastRow, getLastCol: () => lastCol } : undefined,
      mergeManager: { mergeList: merges },
      isRowHidden: r => userHiddenRows.includes(r) || filterHiddenRows.includes(r),
      isRowHiddenByUser: r => userHiddenRows.includes(r),
      isRowHiddenByFilter: r => filterHiddenRows.includes(r),
      isColHidden: c => userHiddenCols.includes(c),
      isColHiddenByUser: c => userHiddenCols.includes(c),
      getCellDataAtPosition: (r, c, opts) => {
        calls.ignoreCustomSheetViewFlags.push(Boolean(opts?.isIgnoreCustomSheetView));
        if (mutateSelectionOnRead && r === 0 && c === 0) {
          activeCell = { rowIndex: 0, colIndex: 0 };
        }
        const effectiveRow = remapWhenViewNotIgnored && !opts?.isIgnoreCustomSheetView ? r + 10 : r;
        return makeCell(cells[`${effectiveRow},${c}`]);
      },
    };
  }

  const defaultCells = {
    // Upper block: 1 col per day (Row index 1 = Excel Row 2, Row index 8 = Excel Row 9)
    '1,5': { raw: 46357, formatted: '2026年12月1日' },
    '1,6': { raw: 46358, formatted: '2026年12月2日' },
    '8,0': '下料',
    '8,1': { rich: true, raw: { r: [{ t: '滨海' }, { t: '公司' }] } },
    '8,2': '吨\u200B',
    '8,5': { raw: 128.5, formatted: '128.50' },
    '8,6': { formulaResult: '136.25' },
    // Hidden row index 12 still retains its physical data
    '12,1': '隐藏分组行',
    '12,5': { raw: 88 },
    // Lower block: merged 2 cols per day + subheaders (Row index 23 = Excel Row 24, Row index 24 = Excel Row 25, Row index 34 = Excel Row 35)
    '23,5': { raw: 46357, formatted: '2026年12月1日' },
    '23,7': { raw: 46358, formatted: '2026年12月2日' },
    '24,5': '型材',
    '24,6': '板材',
    '24,7': '型材',
    '24,8': '板材',
    '34,1': '滨海园区',
    '34,2': '吨',
    '34,5': { raw: 45.6, formatted: '45.6' },
    '34,6': { raw: 92.3, formatted: '92.3' },
    // Trailing blank / zero-width cell should normalize to ''
    '35,9': '  \u200B\uFEFF  ',
  };

  const defaultMerges = [
    { startRowIndex: 8, endRowIndex: 10, startColIndex: 0, endColIndex: 0 },
    { startRowIndex: 23, endRowIndex: 23, startColIndex: 5, endColIndex: 6 },
    { startRowIndex: 23, endRowIndex: 23, startColIndex: 7, endColIndex: 8 },
  ];

  const sheetObjects = (sheets || [
    {
      id: 'sheet-dec',
      name: '下料、焊接（26年12月）',
      cells: defaultCells,
      merges: defaultMerges,
      userHiddenRows: [12],
      filterHiddenRows: [15],
      userHiddenCols: [4],
    },
    {
      id: 'sheet-jan',
      name: '下料、焊接（27年1月）',
      initialized: false,
      cells: {},
      merges: [],
    },
    {
      id: 'sheet-hidden',
      name: '历史归档隐藏表',
      hidden: true,
      cells: {},
      merges: [],
    },
  ]).map(buildSheet);

  const activeSheet = sheetObjects[0];
  const context = {
    window: {
      clientVars: { dataIniting: initializing },
      SpreadsheetApp: {
        view: {
          getActiveCell: () => activeCell,
          getSelectionRanges: () => [activeSelection],
        },
        workbook: {
          activeSheet,
          worksheetManager: {
            getSheetList: () => sheetObjects,
            getDisplayedSheetList: () => sheetObjects.filter(s => !s.getDisplayHidden()),
            getSheetBySheetId: id => sheetObjects.find(s => s.getSheetId() === id),
            getSheetBySheetName: name => sheetObjects.find(s => s.getSheetName() === name),
          },
          workbookRangeManager: {
            getWorkbookRangeBySheetId: (_id, type) => (type === 6 ? new Array(pivotRangeCount).fill({}) : []),
          },
        },
      },
    },
    document: {
      querySelectorAll: () => (denied
        ? [{ getBoundingClientRect: () => ({ height: 24 }), textContent: '当前账号没有访问权限' }]
        : []),
    },
  };
  context.window.window = context.window;
  context.window.document = context.document;
  vm.createContext(context);

  // Mirror Playwright frame.evaluate's structured JSON serialization across realms.
  const evaluate = (fn, arg) =>
    JSON.parse(JSON.stringify(vm.runInContext(`(${fn.toString()})(${JSON.stringify(arg ?? {})})`, context)));

  return { context, calls, evaluate };
}

async function runChecks() {
  // 1. Display text, merges, hidden rows/cols, custom filter view bypass, and zero selection mutation.
  const realm = createSyntheticRealm({ remapWhenViewNotIgnored: true });
  const raw = realm.evaluate(readGridPage, {});
  assert.equal(raw.ready, true);
  assert.equal(raw.ok, true);
  assert.equal(raw.selectionUnchanged, true);
  assert.ok(realm.calls.ignoreCustomSheetViewFlags.length > 0);
  assert.ok(realm.calls.ignoreCustomSheetViewFlags.every(Boolean), 'every cell read must pass isIgnoreCustomSheetView: true');

  const snap = raw.snapshot;
  assert.equal(snap.version, 1);
  assert.equal(snap.sheetName, '下料、焊接（26年12月）');
  assert.deepEqual(snap.sheetNames, ['下料、焊接（26年12月）', '下料、焊接（27年1月）'], 'hidden worksheets are excluded from displayed sheetNames');
  // Trailing blank cell at (35,9) is trimmed away; max content/merge is row 34, col 8 => 35 x 9.
  assert.equal(snap.rowCount, 35);
  assert.equal(snap.colCount, 9);
  assert.equal(snap.hasPivotTable, false);

  // Formatted date serial, rich string, zero-width stripping, formula result, and hidden row content.
  assert.equal(snap.cells[1][5], '2026年12月1日');
  assert.equal(snap.cells[8][1], '滨海公司');
  assert.equal(snap.cells[8][2], '吨');
  assert.equal(snap.cells[8][5], '128.50');
  assert.equal(snap.cells[8][6], '136.25');
  assert.equal(snap.cells[12][1], '隐藏分组行');
  assert.equal(snap.cells[12][5], '88');

  // Merge ranges & effectiveText (Section 4.1: F24:G24 returns '2026年12月1日' for both col 5 and col 6).
  assert.equal(snap.merges.length, 3);
  assert.deepEqual(mergeAt(snap, 23, 6), { startRow: 23, endRow: 23, startCol: 5, endCol: 6 });
  assert.equal(effectiveText(snap, 23, 5), '2026年12月1日');
  assert.equal(effectiveText(snap, 23, 6), '2026年12月1日');
  assert.equal(effectiveText(snap, 9, 0), '下料');
  assert.deepEqual(effectiveCell(snap, 10, 0), {
    text: '下料',
    merge: { startRow: 8, endRow: 10, startCol: 0, endCol: 0 },
    originRow: 8,
    originCol: 0,
  });

  // Hidden rows (user + filter) and hidden cols.
  assert.deepEqual(snap.hiddenRows, [12, 15]);
  assert.deepEqual(snap.filterHiddenRows, [15]);
  assert.deepEqual(snap.hiddenCols, [4]);

  // 2. minRow / minCol extends snapshot up to clicked target cell even if trailing area is blank.
  const extended = realm.evaluate(readGridPage, { minRow: 42, minCol: 14 });
  assert.equal(extended.ok, true);
  assert.equal(extended.snapshot.rowCount, 43);
  assert.equal(extended.snapshot.colCount, 15);
  assert.equal(extended.snapshot.cells[42][14], '');

  // 3. Error / readiness contracts: initializing, uninitialized target sheet, missing/ambiguous sheet, bounds, pivot, denied.
  assert.equal(createSyntheticRealm({ initializing: true }).evaluate(readGridPage, {}).ready, false);
  assert.equal(createSyntheticRealm({ denied: true }).evaluate(readGridPage, {}).code, 'AccessDenied');
  const uninitRes = realm.evaluate(readGridPage, { sheetName: '下料、焊接（27年1月）' });
  assert.equal(uninitRes.ready, false);
  assert.equal(uninitRes.code, 'SheetNotInitialized');
  assert.equal(realm.evaluate(readGridPage, { sheetName: '不存在的表' }).code, 'SheetMissing');
  assert.equal(realm.evaluate(readGridPage, { minRow: 999 }).code, 'CoordinateOutOfBounds');
  assert.equal(realm.evaluate(readGridPage, { maxRows: 10 }).code, 'GridTooLarge');

  const dupRealm = createSyntheticRealm({
    sheets: [
      { id: 's1', name: '同名表', lastRow: 1, lastCol: 1, cells: { '0,0': 'A' } },
      { id: 's2', name: '同名表', lastRow: 1, lastCol: 1, cells: { '0,0': 'B' } },
    ],
  });
  assert.equal(dupRealm.evaluate(readGridPage, { sheetName: '同名表' }).code, 'SheetAmbiguous');
  assert.equal(createSyntheticRealm({ pivotRangeCount: 1 }).evaluate(readGridPage, {}).snapshot.hasPivotTable, true);

  // 4. Node coordinator readSheetSnapshot: waits for initialization, verifies selection invariance.
  const url = 'https://docs.qq.com/sheet/synthetic';
  let readyPhase = false;
  const initRealm = createSyntheticRealm({ initializing: true });
  const readyRealm = createSyntheticRealm();
  let evalCount = 0;
  const fakePage = {
    url: () => url,
    isClosed: () => false,
    frames: () => [{
      url: () => url,
      evaluate: async (fn, arg) => {
        evalCount++;
        if (evalCount >= 2) readyPhase = true;
        return (readyPhase ? readyRealm : initRealm).evaluate(fn, arg);
      },
    }],
  };
  const coordinated = await readSheetSnapshot(fakePage, { documentUrl: url, timeout: 1 });
  assert.equal(coordinated.snapshot.sheetName, '下料、焊接（26年12月）');
  assert.deepEqual(coordinated.selection.activeCell, { row: 8, col: 5 });

  // Selection mutation guard must reject immediately.
  const mutatingRealm = createSyntheticRealm({ mutateSelectionOnRead: true });
  const mutatingPage = {
    url: () => url,
    isClosed: () => false,
    evaluate: async (fn, arg) => mutatingRealm.evaluate(fn, arg),
  };
  await assert.rejects(
    () => readSheetSnapshot(mutatingPage, { documentUrl: url, timeout: 1 }),
    err => err.code === 'SelectionMutatedDuringRead'
  );

  // 5. Anonymizer preserves headers, dates, sequential day numbers (1..31), merges, and replaces business numbers.
  const dayHeaderSnap = {
    ...snap,
    cells: [
      ['序号', '项目', '1', '2', '3', '4'],
      ['1', '滨海公司', '128.50', '136.25', '95', '104.8'],
    ],
    rowCount: 2,
    colCount: 6,
  };
  const anon = anonymizeSnapshot(dayHeaderSnap, { seed: 42 });
  assert.equal(anon.sheetId, 'synthetic-sheet');
  assert.deepEqual(anon.cells[0], ['序号', '项目', '1', '2', '3', '4'], 'sequential day header numbers 1..31 are preserved');
  assert.equal(anon.cells[1][1], '滨海公司');
  assert.notEqual(anon.cells[1][2], '128.50');
  assert.match(anon.cells[1][2], /^\d{3}\.\d{2}$/, 'decimal precision and digit magnitude are preserved');

  // 6. Deterministic missing-block ledger + active read-only trigger + SnapshotIncomplete guardrail
  const chunkBrowser = new TencentDocsBrowser('unused-profile', { headless: true });
  const fakeContext = new EventEmitter();
  chunkBrowser.context = fakeContext;
  const fakeAdoptedPage = Object.assign(new EventEmitter(), {
    url: () => url,
    isClosed: () => false,
    mainFrame: () => fakeAdoptedPage,
  });
  chunkBrowser.adoptPage(fakeAdoptedPage);
  assert.ok(chunkBrowser.sheetChunks, 'adoptPage attaches sheetChunks tracker');

  const makeChunkReq = reqUrl => ({
    url: () => reqUrl,
    postData: () => null,
    frame: () => ({ page: () => fakeAdoptedPage }),
  });
  const emitChunkFinished = (req, status = 200) => {
    fakeContext.emit('request', req);
    fakeContext.emit('response', { request: () => req, status: () => status });
    fakeContext.emit('requestfinished', req);
  };

  const buildBlockSheet = ({ sheetId, sheetName, totalRows = 40, totalCols, blockCount, loadedCols, lastRow = 30, merges = [], cells = {} }) => {
    const visibleCells = {};
    for (const [k, v] of Object.entries(cells)) {
      const col = Number(k.split(',')[1]);
      if (col < loadedCols) visibleCells[k] = v;
    }
    const visibleMerges = merges.filter(m => m.endColIndex < loadedCols);
    return {
      getSheetId: () => sheetId,
      getSheetName: () => sheetName,
      getIsInitialized: () => true,
      getDisplayHidden: () => false,
      getRowCount: () => totalRows,
      getColCount: () => totalCols,
      getColWidthWithDefault: () => 80,
      getRowHeightWithDefault: () => 24,
      cellDataGrid: {
        blockWidth: 32,
        blockHeight: 64,
        getBlockCount: () => blockCount,
        getLastRow: () => lastRow,
        getLastCol: () => Math.max(0, loadedCols - 1),
      },
      mergeManager: { mergeList: visibleMerges },
      isRowHidden: () => false,
      isRowHiddenByUser: () => false,
      isRowHiddenByFilter: () => false,
      isColHidden: () => false,
      isColHiddenByUser: () => false,
      getCellDataAtPosition: (r, c) => {
        const val = visibleCells[`${r},${c}`];
        return val === undefined ? null : { getValue: () => val, getFormattedValue: () => ({ value: val }) };
      },
    };
  };

  const createBlockEvalHarness = ({ sheetsRef, onScrollByPixel }) => {
    const scrollState = { colOffset: 0, rowOffset: 54 };
    const scrollCalls = [];
    const activeCell = { rowIndex: 8, colIndex: 5 };
    const activeSelection = { sheetId: 'sheet-a', startRowIndex: 8, endRowIndex: 8, startColIndex: 5, endColIndex: 5 };
    const evaluate = async (fn, arg) => {
      const sheets = sheetsRef();
      const prevWin = globalThis.window;
      const prevDoc = globalThis.document;
      globalThis.document = { querySelectorAll: () => [] };
      globalThis.window = {
        clientVars: { dataIniting: false },
        SpreadsheetApp: {
          view: {
            getActiveCell: () => activeCell,
            getSelectionRanges: () => [activeSelection],
            canvas: {
              areaData: {
                col: { flow: { get offsetSize() { return scrollState.colOffset; } } },
                row: { flow: { get offsetSize() { return scrollState.rowOffset; } } },
              },
              scrollApi: {
                scrollByPixel: payload => {
                  scrollCalls.push({ ...payload });
                  if (Number.isFinite(payload?.diffX)) scrollState.colOffset += payload.diffX;
                  if (Number.isFinite(payload?.diffY)) scrollState.rowOffset += payload.diffY;
                  onScrollByPixel?.(scrollState, payload);
                },
              },
            },
          },
          workbook: {
            activeSheet: sheets[0],
            worksheetManager: {
              getDisplayedSheetList: () => sheets,
              getSheetBySheetId: id => sheets.find(s => s.getSheetId() === id) || null,
              getSheetBySheetName: name => sheets.find(s => s.getSheetName() === name) || null,
            },
            workbookRangeManager: { getWorkbookRangeBySheetId: () => [] },
          },
        },
      };
      try {
        return JSON.parse(JSON.stringify(fn(arg)));
      } finally {
        globalThis.window = prevWin;
        globalThis.document = prevDoc;
      }
    };
    return { evaluate, scrollState, scrollCalls, activeCell };
  };

  // Scenario 6a: Lazy block 2 (64..95, BM-BO) only arrives after active read-only scroll trigger -> returns full 67 cols & restores scroll
  const sheetACells = {
    '1,5': '2026年12月1日',
    '1,31': '2026年12月27日',
    '1,37': '2026年12月31日',
    '2,0': '下料',
    '24,65': '型材',
    '24,66': '板材',
  };
  let sheetAState = { sheetId: 'sheet-a', sheetName: '表A', totalRows: 40, totalCols: 67, blockCount: 7, loadedCols: 64, cells: sheetACells };
  let activeSheetsA = [buildBlockSheet(sheetAState)];
  let block2Triggered = false;
  const harnessA = createBlockEvalHarness({
    sheetsRef: () => activeSheetsA,
    onScrollByPixel: state => {
      if (!block2Triggered && state.colOffset >= 32 * 80) {
        block2Triggered = true;
        const req2 = makeChunkReq('https://docs.qq.com/dop-api/get/sheet?subId=sheet-a&block_start_row=0&block_end_row=255&block_start_col=64&block_end_col=95');
        fakeContext.emit('request', req2);
        setTimeout(() => {
          sheetAState = { ...sheetAState, blockCount: 9, loadedCols: 67 };
          activeSheetsA = [buildBlockSheet(sheetAState)];
          fakeContext.emit('response', { request: () => req2, status: () => 200 });
          fakeContext.emit('requestfinished', req2);
        }, 40);
      }
    },
  });
  const chunkPageA = {
    url: () => url,
    isClosed: () => false,
    frames: () => [{ url: () => url, evaluate: harnessA.evaluate }],
  };

  emitChunkFinished(makeChunkReq('https://docs.qq.com/dop-api/opendoc?tab=sheet-a&block_start_row=0&block_end_row=255&block_start_col=0&block_end_col=31'));
  emitChunkFinished(makeChunkReq('https://docs.qq.com/dop-api/get/sheet?subId=sheet-a&block_start_row=0&block_end_row=255&block_start_col=32&block_end_col=63'));

  const fullChunkRes = await readSheetSnapshot(chunkPageA, { documentUrl: url, timeout: 5 }, {
    chunkTracker: chunkBrowser.sheetChunks,
    triggerIntervalMs: 30,
    maxTriggerAttempts: 3,
    postFinishFlushMs: 0,
  });
  assert.equal(block2Triggered, true, 'must actively trigger read-only scroll for missing block 2 (BM-BO)');
  assert.ok(harnessA.scrollCalls.length >= 2, 'must scroll to target block and restore original scroll');
  assert.deepEqual(harnessA.scrollState, { colOffset: 0, rowOffset: 54 }, 'viewport scroll must be restored exactly');
  assert.deepEqual(fullChunkRes.selection.activeCell, { row: 8, col: 5 }, 'selection must remain unchanged');
  assert.equal(fullChunkRes.snapshot.colCount, 67, 'must return all 67 columns after active trigger');
  assert.equal(fullChunkRes.snapshot.cells[24][66], '板材');

  // Scenario 6b: Persistent missing block 2 (64..66, BM-BO) -> hard error SnapshotIncomplete, never returns 64-col partial snapshot
  chunkBrowser.sheetChunks.reset();
  const stuckSheet = buildBlockSheet({
    sheetId: 'sheet-stuck',
    sheetName: '缺块表',
    totalRows: 40,
    totalCols: 67,
    blockCount: 7,
    loadedCols: 64,
    cells: sheetACells,
  });
  const harnessStuck = createBlockEvalHarness({
    sheetsRef: () => [stuckSheet],
    onScrollByPixel: state => {
      if (state.colOffset >= 32 * 80) {
        const failedReq = makeChunkReq('https://docs.qq.com/dop-api/get/sheet?subId=sheet-stuck&block_start_row=0&block_end_row=255&block_start_col=64&block_end_col=95');
        fakeContext.emit('request', failedReq);
        fakeContext.emit('requestfailed', failedReq);
      }
    },
  });
  const stuckPage = {
    url: () => url,
    isClosed: () => false,
    frames: () => [{ url: () => url, evaluate: harnessStuck.evaluate }],
  };
  emitChunkFinished(makeChunkReq('https://docs.qq.com/dop-api/opendoc?tab=sheet-stuck&block_start_row=0&block_end_row=255&block_start_col=0&block_end_col=31'));
  emitChunkFinished(makeChunkReq('https://docs.qq.com/dop-api/get/sheet?subId=sheet-stuck&block_start_row=0&block_end_row=255&block_start_col=32&block_end_col=63'));

  await assert.rejects(
    () => readSheetSnapshot(stuckPage, { documentUrl: url, timeout: 3 }, {
      chunkTracker: chunkBrowser.sheetChunks,
      triggerIntervalMs: 25,
      maxTriggerAttempts: 2,
      postTriggerGraceMs: 40,
      timeoutMs: 1500,
    }),
    err => {
      assert.equal(err.code, 'SnapshotIncomplete');
      assert.match(err.message, /BM–BO/, 'error message must clearly name missing columns BM–BO');
      assert.ok(Array.isArray(err.missingBlocks) && err.missingBlocks.some(b => b.blockCol === 2 && b.startCol === 64 && b.endCol === 66));
      return true;
    }
  );
  assert.deepEqual(harnessStuck.scrollState, { colOffset: 0, rowOffset: 54 }, 'scroll must still be restored in finally on SnapshotIncomplete');

  // Scenario 6c-1: Empty trailing blocks (206x67 with empty rows 192..205, blockCount=9) -> completes without false SnapshotIncomplete
  chunkBrowser.sheetChunks.reset();
  const emptyTrailingSheet = buildBlockSheet({
    sheetId: 'sheet-206',
    sheetName: '含空尾块表',
    totalRows: 206,
    totalCols: 67,
    blockCount: 9,
    lastRow: 170,
    loadedCols: 67,
    cells: { '1,5': '2026年12月1日', '170,66': '尾格' },
  });
  const harness206 = createBlockEvalHarness({ sheetsRef: () => [emptyTrailingSheet] });
  const page206 = {
    url: () => url,
    isClosed: () => false,
    frames: () => [{ url: () => url, evaluate: harness206.evaluate }],
  };
  emitChunkFinished(makeChunkReq('https://docs.qq.com/dop-api/opendoc?tab=sheet-206&block_start_row=0&block_end_row=255&block_start_col=0&block_end_col=31'));
  emitChunkFinished(makeChunkReq('https://docs.qq.com/dop-api/get/sheet?subId=sheet-206&block_start_row=0&block_end_row=255&block_start_col=32&block_end_col=63'));
  emitChunkFinished(makeChunkReq('https://docs.qq.com/dop-api/get/sheet?subId=sheet-206&block_start_row=0&block_end_row=255&block_start_col=64&block_end_col=95'));

  const res206 = await readSheetSnapshot(page206, { documentUrl: url, timeout: 3 }, {
    chunkTracker: chunkBrowser.sheetChunks,
    postFinishFlushMs: 0,
  });
  assert.equal(res206.snapshot.colCount, 67);
  assert.equal(res206.snapshot.rowCount, 171);
  assert.equal(harness206.scrollCalls.length, 0, 'complete 206x67 sheet with empty trailing row blocks must not trigger scroll');

  // Scenario 6c-2: Cross-sheet isolation + requestfinished gate (Sheet A's blocks never satisfy Sheet B; response alone does not release)
  let sheetBState = {
    sheetId: 'sheet-b',
    sheetName: '表B',
    totalRows: 40,
    totalCols: 67,
    blockCount: 4,
    loadedCols: 32,
    cells: { '1,5': '2027年1月1日', '24,66': '板材' },
  };
  let activeSheetsB = [buildBlockSheet(sheetBState)];
  const harnessB = createBlockEvalHarness({ sheetsRef: () => activeSheetsB });
  const pageB = {
    url: () => url,
    isClosed: () => false,
    frames: () => [{ url: () => url, evaluate: harnessB.evaluate }],
  };
  emitChunkFinished(makeChunkReq('https://docs.qq.com/dop-api/opendoc?tab=sheet-b&block_start_row=0&block_end_row=255&block_start_col=0&block_end_col=31'));
  const reqB1 = makeChunkReq('https://docs.qq.com/dop-api/get/sheet?subId=sheet-b&block_start_row=0&block_end_row=255&block_start_col=32&block_end_col=66');
  fakeContext.emit('request', reqB1);
  // Emit response headers ONLY (body not finished yet) -> must NOT mark covered or release!
  fakeContext.emit('response', { request: () => reqB1, status: () => 200 });
  assert.equal(chunkBrowser.sheetChunks.snapshot('sheet-b').sheetInFlightCount, 1, 'in-flight must remain active until requestfinished');
  assert.equal(chunkBrowser.sheetChunks.snapshot('sheet-b').coveredRects.length, 1, 'response headers alone must not commit chunk coverage');

  let sheetBResolved = false;
  const sheetBPromise = readSheetSnapshot(pageB, { documentUrl: url, timeout: 5 }, {
    sheetName: '表B',
    chunkTracker: chunkBrowser.sheetChunks,
    postFinishFlushMs: 0,
  }).then(r => {
    sheetBResolved = true;
    return r;
  });

  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(sheetBResolved, false, 'Sheet A finished blocks and Sheet B headers-only response must NOT release Sheet B');

  sheetBState = { ...sheetBState, blockCount: 9, loadedCols: 67 };
  activeSheetsB = [buildBlockSheet(sheetBState)];
  fakeContext.emit('requestfinished', reqB1);

  const sheetBRes = await sheetBPromise;
  assert.equal(sheetBRes.snapshot.colCount, 67, 'Sheet B must complete with all 67 cols after requestfinished');
  assert.equal(sheetBRes.snapshot.cells[24][66], '板材');

  chunkBrowser.unwatchPage?.();
  console.log('PASS grid-snapshot checks: formatted/rich/formula text, merges, hidden & filter-hidden rows/cols, custom-view bypass, pivot flag, readiness/error codes, selection invariance, deterministic missing-block active trigger & SnapshotIncomplete guardrail, and fixture anonymizer');
}

if (require.main === module) {
  runChecks().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { runChecks };
