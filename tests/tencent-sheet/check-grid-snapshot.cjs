'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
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

  console.log('PASS grid-snapshot checks: formatted/rich/formula text, merges, hidden & filter-hidden rows/cols, custom-view bypass, pivot flag, readiness/error codes, selection invariance, and fixture anonymizer');
}

if (require.main === module) {
  runChecks().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { runChecks };
