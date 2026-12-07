'use strict';

const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const {
  PositionRecorder,
  beijingToday,
  addDaysIso,
  nextMonthFirstDay,
  monthDates,
  summarizeRange,
  findCurrentMonthSheet,
  inferFixedPosition,
  locateFixedPosition,
  choosePreviewDate,
  mapTargetPermission,
} = require('../../src/ProductionAssistant.App/Assets/TencentSheet/position-recorder.cjs');
const { TencentPermissions } = require('../../src/ProductionAssistant.App/Assets/TencentSheet/permissions.cjs');
const { ERROR_CODES } = require('../../src/ProductionAssistant.App/Assets/TencentSheet/position-engine.cjs');
const { dispatch } = require('../../src/ProductionAssistant.App/Assets/TencentSheet/runner.cjs');

function buildSyntheticSheetHtml() {
  const days = 5;
  const rows = [];
  // Row 0: title
  rows.push([{ col: 1, colSpan: 10, text: '各单位生产日报' }]);
  // Row 1: upper date header
  const r1 = [{ col: 0, text: '序号' }, { col: 1, colSpan: 4, text: '单位' }];
  for (let d = 1; d <= days; d++) r1.push({ col: 4 + d, text: `2026年12月${d}日` });
  r1.push({ col: 10, text: '当月累计' });
  rows.push(r1);
  // Row 2: 下料 / 滨海公司
  const r2 = [{ col: 0, text: '1' }, { col: 1, text: '下料' }, { col: 2, colSpan: 2, text: '滨海公司' }, { col: 4, text: '吨' }];
  for (let d = 1; d <= days; d++) r2.push({ col: 4 + d, text: d === 1 ? '120' : '' });
  r2.push({ col: 10, text: '120' });
  rows.push(r2);
  // Row 3: 焊接 / 滨海公司 (same company name under different group)
  const r3 = [{ col: 0, text: '2' }, { col: 1, text: '焊接' }, { col: 2, colSpan: 2, text: '滨海公司' }, { col: 4, text: '吨' }];
  for (let d = 1; d <= days; d++) r3.push({ col: 4 + d, text: d === 1 ? '85.5' : '' });
  r3.push({ col: 10, text: '85.5' });
  rows.push(r3);
  // Row 4: spacer
  rows.push([]);
  // Row 5: lower date header (merged 2 cols per day)
  const r5 = [{ col: 1, colSpan: 4, rowSpan: 2, text: '园区' }];
  for (let d = 1; d <= days; d++) r5.push({ col: 5 + (d - 1) * 2, colSpan: 2, text: `2026年12月${d}日` });
  rows.push(r5);
  // Row 6: subheaders
  const r6 = [];
  for (let d = 1; d <= days; d++) {
    r6.push({ col: 5 + (d - 1) * 2, text: '型材' });
    r6.push({ col: 6 + (d - 1) * 2, text: '板材' });
  }
  rows.push(r6);
  // Row 7: 滨海园区
  const r7 = [{ col: 1, colSpan: 3, text: '滨海园区' }, { col: 4, text: '吨' }];
  for (let d = 1; d <= days * 2; d++) r7.push({ col: 4 + d, text: '' });
  rows.push(r7);

  // Build flat cell map for SpreadsheetApp
  const decCells = {};
  const decMerges = [
    { startRowIndex: 0, endRowIndex: 0, startColIndex: 1, endColIndex: 10 },
    { startRowIndex: 1, endRowIndex: 1, startColIndex: 1, endColIndex: 4 },
    { startRowIndex: 2, endRowIndex: 2, startColIndex: 2, endColIndex: 3 },
    { startRowIndex: 3, endRowIndex: 3, startColIndex: 2, endColIndex: 3 },
    { startRowIndex: 5, endRowIndex: 6, startColIndex: 1, endColIndex: 4 },
    { startRowIndex: 7, endRowIndex: 7, startColIndex: 1, endColIndex: 3 },
  ];
  for (let d = 1; d <= days; d++) {
    decMerges.push({ startRowIndex: 5, endRowIndex: 5, startColIndex: 5 + (d - 1) * 2, endColIndex: 6 + (d - 1) * 2 });
  }

  for (let r = 0; r < rows.length; r++) {
    for (const cell of rows[r]) {
      decCells[`${r},${cell.col}`] = cell.text;
    }
  }

  const janCells = {};
  for (const [k, v] of Object.entries(decCells)) {
    janCells[k] = typeof v === 'string' ? v.replace(/2026年12月/g, '2027年1月') : v;
  }

  // Fallback sheet with no date axis
  const noDateCells = {
    '0,0': '项目',
    '0,1': '指标A',
    '0,2': '指标B',
    '1,0': '甲车间',
    '1,1': '',
    '1,2': '',
    '2,0': '乙车间',
    '2,1': '',
    '2,2': '',
  };

  // Ambiguous-row sheet
  const ambigCells = {
    '0,0': '单位',
    '0,1': '2026年12月1日',
    '0,2': '2026年12月2日',
    '1,0': '同名公司',
    '2,0': '同名公司',
  };

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>合成生产日报 - 腾讯文档</title>
<style>
  body { margin: 0; padding: 70px 16px 60px; font-family: sans-serif; }
  table { border-collapse: collapse; }
  td { border: 1px solid #d4d4d8; padding: 6px 10px; min-width: 72px; height: 28px; cursor: pointer; user-select: none; }
  td.active { outline: 2px solid #2563eb; background: #eff6ff; }
  .sheets-bar { position: fixed; bottom: 0; left: 0; right: 0; background: #f4f4f5; padding: 6px 12px; display: flex; gap: 8px; border-top: 1px solid #d4d4d8; }
  .tab-bar-item { padding: 4px 10px; border: 1px solid #d4d4d8; background: #fff; cursor: pointer; border-radius: 4px; }
  .tab-bar-item.selected { background: #292524; color: #fff; }
</style>
</head>
<body>
<div id="grid-wrap"></div>
<div class="alloy-scrollbar-v" role="scrollbar" style="position:fixed;right:4px;top:80px;width:14px;height:200px;"><div class="alloy-scroll-thumb" style="width:100%;height:60px;"></div></div>
<div class="sheets-bar" role="tablist">
  <button type="button" role="tab" class="tab-bar-item" data-sheet="历史表（26年11月）">历史表（26年11月）</button>
  <button type="button" role="tab" class="tab-bar-item" data-sheet="下料、焊接（26年12月）">下料、焊接（26年12月）</button>
  <button type="button" role="tab" class="tab-bar-item" data-sheet="下料、焊接（27年1月）">下料、焊接（27年1月）</button>
  <button type="button" role="tab" class="tab-bar-item" data-sheet="无日期表">无日期表</button>
  <button type="button" role="tab" class="tab-bar-item" data-sheet="同名表">同名表</button>
</div>
<script>
  window.clientVars = { dataIniting: false };
  const specs = {
    'sheet-nov': { id: 'sheet-nov', name: '历史表（26年11月）', rows: 8, cols: 12, cells: {}, merges: [] },
    'sheet-dec': { id: 'sheet-dec', name: '下料、焊接（26年12月）', rows: 12, cols: 16, cells: ${JSON.stringify(decCells)}, merges: ${JSON.stringify(decMerges)} },
    'sheet-jan': { id: 'sheet-jan', name: '下料、焊接（27年1月）', rows: 12, cols: 16, cells: ${JSON.stringify(janCells)}, merges: ${JSON.stringify(decMerges)} },
    'sheet-nodate': { id: 'sheet-nodate', name: '无日期表', rows: 5, cols: 5, cells: ${JSON.stringify(noDateCells)}, merges: [] },
    'sheet-ambig': { id: 'sheet-ambig', name: '同名表', rows: 5, cols: 5, cells: ${JSON.stringify(ambigCells)}, merges: [] },
  };
  let activeSheetId = 'sheet-nov';
  let activeCell = { rowIndex: 0, colIndex: 0 };
  let selectionRanges = [{ sheetId: activeSheetId, startRowIndex: 0, endRowIndex: 0, startColIndex: 0, endColIndex: 0 }];

  function makeSheet(spec) {
    return {
      getSheetId: () => spec.id,
      getSheetName: () => spec.name,
      getIsInitialized: () => true,
      getDisplayHidden: () => false,
      getRowCount: () => spec.rows,
      getColCount: () => spec.cols,
      cellDataGrid: { getLastRow: () => spec.rows - 1, getLastCol: () => spec.cols - 1 },
      mergeManager: { mergeList: spec.merges },
      getCellDataAtPosition: (r, c) => {
        const merge = spec.merges.find(m => r >= m.startRowIndex && r <= m.endRowIndex && c >= m.startColIndex && c <= m.endColIndex);
        const text = spec.cells[r + ',' + c] ?? '';
        return {
          getValue: () => text,
          getFormattedValue: () => ({ value: text }),
          getMergeReference: () => merge || null,
        };
      },
    };
  }

  const sheetList = Object.values(specs).map(makeSheet);
  const wrap = document.getElementById('grid-wrap');

  function renderTable() {
    const spec = specs[activeSheetId];
    const table = document.createElement('table');
    for (let r = 0; r < spec.rows; r++) {
      const tr = document.createElement('tr');
      for (let c = 0; c < spec.cols; c++) {
        const td = document.createElement('td');
        td.dataset.row = String(r);
        td.dataset.col = String(c);
        td.textContent = spec.cells[r + ',' + c] ?? '';
        if (activeCell.rowIndex === r && activeCell.colIndex === c) td.classList.add('active');
        td.addEventListener('pointerdown', () => {
          activeCell = { rowIndex: r, colIndex: c };
          selectionRanges = [{ sheetId: activeSheetId, startRowIndex: r, endRowIndex: r, startColIndex: c, endColIndex: c }];
          for (const el of wrap.querySelectorAll('td.active')) el.classList.remove('active');
          td.classList.add('active');
        });
        tr.appendChild(td);
      }
      table.appendChild(tr);
    }
    wrap.replaceChildren(table);
    for (const tab of document.querySelectorAll('[role="tab"]')) {
      tab.classList.toggle('selected', tab.dataset.sheet === spec.name);
    }
  }

  document.querySelectorAll('[role="tab"]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = sheetList.find(s => s.getSheetName() === btn.dataset.sheet);
      if (target) {
        activeSheetId = target.getSheetId();
        window.SpreadsheetApp.workbook.activeSheet = target;
        renderTable();
      }
    });
  });

  window.setMultiSelection = () => {
    selectionRanges = [{ sheetId: activeSheetId, startRowIndex: 2, endRowIndex: 3, startColIndex: 5, endColIndex: 6 }];
  };
  window.setActiveCell = (r, c) => {
    activeCell = { rowIndex: r, colIndex: c };
    selectionRanges = [{ sheetId: activeSheetId, startRowIndex: r, endRowIndex: r, startColIndex: c, endColIndex: c }];
    renderTable();
  };
  window.setCanvasScrollOffset = (rowOffset, colOffset) => {
    window.SpreadsheetApp.view.canvas = {
      areaData: {
        row: { flow: { offsetSize: rowOffset } },
        col: { flow: { offsetSize: colOffset } },
      },
    };
  };
  window.clearCanvasMock = () => {
    delete window.SpreadsheetApp.view.canvas;
    document.getElementById('pa-test-canvas')?.remove();
  };

  window.SpreadsheetApp = {
    view: {
      getActiveCell: () => activeCell,
      getSelectionRanges: () => selectionRanges,
    },
    workbook: {
      activeSheet: sheetList[0],
      worksheetManager: {
        getSheetList: () => sheetList,
        getDisplayedSheetList: () => sheetList,
        getSheetBySheetId: id => sheetList.find(s => s.getSheetId() === id),
        getSheetBySheetName: name => sheetList.find(s => s.getSheetName() === name),
      },
    },
    switchSheet: sheetId => {
      const found = sheetList.find(s => s.getSheetId() === sheetId);
      if (found) {
        activeSheetId = found.getSheetId();
        window.SpreadsheetApp.workbook.activeSheet = found;
        renderTable();
      }
    },
  };
  renderTable();
</script>
</body>
</html>`;
}

function runPureTests() {
  assert.equal(beijingToday(Date.parse('2026-12-01T16:30:00Z')), '2026-12-02');
  assert.equal(beijingToday(Date.parse('2026-12-01T15:30:00Z')), '2026-12-01');
  assert.equal(addDaysIso('2026-12-31', 1), '2027-01-01');
  assert.equal(nextMonthFirstDay('2026-12-15'), '2027-01-01');
  assert.equal(nextMonthFirstDay('2026-02-28'), '2026-03-01');

  assert.equal(
    findCurrentMonthSheet(['下料（26年11月）', '下料（26年12月）', '下料（27年1月）'], '2026-12-03'),
    '下料（26年12月）'
  );
  assert.equal(findCurrentMonthSheet(['A（26年12月）', 'B（26年12月）'], '2026-12-03'), null);
  assert.equal(findCurrentMonthSheet(['全年总表'], '2026-12-03'), null);

  // Range summary checks: adjacent cols, skipped cols, adjacent rows, irregular gap, missing dates
  const decDates = monthDates('2026-12-01');
  const fullColSum = summarizeRange(
    decDates.map((date, idx) => ({ date, row: 8, col: 5 + idx, address: `C${idx}` })),
    decDates,
    'columns',
    1
  );
  assert.equal(fullColSum.matchedDays, 31);
  assert.equal(fullColSum.totalDaysInMonth, 31);
  assert.equal(fullColSum.spacingText, '逐列相邻');
  assert.deepEqual(fullColSum.missingDates, []);

  const gapColSum = summarizeRange(
    [
      { date: '2026-12-01', row: 34, col: 5, address: 'F35' },
      { date: '2026-12-02', row: 34, col: 7, address: 'H35' },
      { date: '2026-12-03', row: 34, col: 9, address: 'J35' },
    ],
    decDates.slice(0, 5),
    'columns',
    2
  );
  assert.equal(gapColSum.spacingText, '每隔 1 列');
  assert.deepEqual(gapColSum.missingDates, ['2026-12-04', '2026-12-05']);

  const rowSum = summarizeRange(
    [
      { date: '2026-12-01', row: 3, col: 2, address: 'C4' },
      { date: '2026-12-02', row: 4, col: 2, address: 'C5' },
    ],
    ['2026-12-01', '2026-12-02'],
    'rows',
    1
  );
  assert.equal(rowSum.spacingText, '逐行相邻');

  const irregularSum = summarizeRange(
    [
      { date: '2026-12-01', row: 8, col: 5, address: 'F9' },
      { date: '2026-12-02', row: 8, col: 6, address: 'G9' },
      { date: '2026-12-03', row: 8, col: 8, address: 'I9' },
    ],
    decDates.slice(0, 3),
    'columns',
    1
  );
  assert.equal(irregularSum.spacingText, '按日期表头定位（含不规则间隔）');

  const rightFixed = inferFixedPosition(
    { sheet: '无日期表', row: 1, col: 1, date: '2026-12-03' },
    { sheet: '无日期表', row: 1, col: 3 }
  );
  assert.equal(rightFixed.ok, true);
  assert.equal(rightFixed.position.mode, 'fixed');
  assert.equal(rightFixed.position.direction, 'right');
  assert.equal(rightFixed.position.step, 2);
  assert.equal(rightFixed.position.first.cell, 'B2');
  assert.equal(rightFixed.position.second.cell, 'D2');
  assert.deepEqual(rightFixed.position.preview, [
    { date: '2026-12-05', cell: 'F2' },
    { date: '2026-12-06', cell: 'H2' },
    { date: '2026-12-07', cell: 'J2' },
  ]);

  const downFixed = inferFixedPosition(
    { sheet: '无日期表', row: 1, col: 1, date: '2026-12-03' },
    { sheet: '无日期表', row: 2, col: 1 }
  );
  assert.equal(downFixed.ok, true);
  assert.equal(downFixed.position.direction, 'down');
  assert.equal(downFixed.position.step, 1);

  assert.equal(
    inferFixedPosition({ sheet: '表A', row: 1, col: 1 }, { sheet: '表B', row: 1, col: 2 }).code,
    'InvalidFixedStep'
  );
  assert.equal(
    inferFixedPosition({ sheet: '表A', row: 1, col: 1 }, { sheet: '表A', row: 2, col: 2 }).code,
    'InvalidFixedStep'
  );
  assert.equal(
    inferFixedPosition({ sheet: '表A', row: 1, col: 2 }, { sheet: '表A', row: 1, col: 1 }).code,
    'InvalidFixedStep'
  );
  assert.equal(
    inferFixedPosition({ sheet: '表A', row: 1, col: 16380 }, { sheet: '表A', row: 1, col: 16382 }).code,
    'CoordinateOutOfBounds'
  );

  const locatedFixed = locateFixedPosition(rightFixed.position, '2026-12-05', ['无日期表']);
  assert.equal(locatedFixed.ok, true);
  assert.equal(locatedFixed.address, 'F2');

  // Preview date priority tests
  const sampleIdentity = {
    position: {
      mode: 'identity',
      identity: {
        version: 1,
        sheet: { template: '下料、焊接（{yy}年{M}月）', sample: '下料、焊接（26年12月）' },
        axis: 'columns',
        date: { format: '{yyyy}年{M}月{d}日', span: 1, offset: 0 },
        crossLabels: [],
        pathLabels: ['下料', '滨海公司', '吨'],
        evidence: { date: '2026-12-01', address: 'F3', sheet: '下料、焊接（26年12月）' },
      },
    },
  };
  const decNow = Date.parse('2026-12-03T10:00:00+08:00');
  assert.deepEqual(
    choosePreviewDate([sampleIdentity], ['下料、焊接（26年12月）'], null, '2026-12-02', decNow),
    { date: '2026-12-02', reason: 'explicit' }
  );
  assert.deepEqual(
    choosePreviewDate([sampleIdentity], ['下料、焊接（26年12月）', '下料、焊接（27年1月）'], null, null, decNow),
    { date: '2027-01-01', reason: 'next-month' }
  );
  const decOnlySnapshot = {
    version: 1,
    sheetId: 's',
    sheetName: '下料、焊接（26年12月）',
    sheetNames: ['下料、焊接（26年12月）'],
    rowCount: 3,
    colCount: 6,
    cells: [
      ['单位', '', '', '', '', ''],
      ['', '', '', '', '2026年12月1日', '2026年12月2日'],
      ['下料', '滨海公司', '吨', '', '', ''],
    ],
    merges: [],
    hiddenRows: [],
    filterHiddenRows: [],
    hiddenCols: [],
    hasPivotTable: false,
  };
  assert.deepEqual(
    choosePreviewDate([sampleIdentity], ['下料、焊接（26年12月）'], decOnlySnapshot, null, Date.parse('2026-12-02T10:00:00+08:00')),
    { date: '2026-12-02', reason: 'today' }
  );
  // Holiday fallback when Dec 3 is missing in sheet -> picks nearest available (Dec 2)
  assert.deepEqual(
    choosePreviewDate([sampleIdentity], ['下料、焊接（26年12月）'], decOnlySnapshot, null, decNow),
    { date: '2026-12-02', reason: 'nearest-available' }
  );

  // Permission mapping checks (5 variants)
  assert.deepEqual(
    mapTargetPermission(
      { documentAccess: 'allowed', editPermission: 'editable' },
      { protection: 'unprotected', eligibility: 'eligible', reason: 'verified-prerequisites' }
    ),
    { status: 'writable' }
  );
  assert.deepEqual(
    mapTargetPermission(
      { documentAccess: 'allowed', editPermission: 'read-only' },
      { protection: 'unprotected', eligibility: 'denied', reason: 'document-read-only' }
    ),
    { status: 'readonly', reason: 'document-read-only', message: '当前文档仅支持查看，无法写入' }
  );
  assert.deepEqual(
    mapTargetPermission(
      { documentAccess: 'denied', editPermission: 'unknown' },
      { protection: 'unknown', eligibility: 'denied', reason: 'document-access-denied' }
    ),
    { status: 'readonly', reason: 'document-access-denied', message: '当前账号无文档访问权限' }
  );
  assert.deepEqual(
    mapTargetPermission(
      { documentAccess: 'allowed', editPermission: 'editable' },
      { protection: 'protected', eligibility: 'denied', reason: 'protected-read-only' }
    ),
    { status: 'protected', reason: 'protected-read-only', message: '目标格位于受保护区域，当前账号无写入权限' }
  );
  assert.deepEqual(
    mapTargetPermission(
      { documentAccess: 'allowed', editPermission: 'editable' },
      { protection: 'protected', eligibility: 'unknown', reason: 'range-privilege-missing' }
    ),
    { status: 'protected', reason: 'range-privilege-unverified', message: '目标格位于受保护区域，写权限待刷新核验（不自动刷新当前页面）' }
  );
  assert.deepEqual(
    mapTargetPermission(
      { documentAccess: 'allowed', editPermission: 'read-only' },
      { protection: 'unknown', eligibility: 'unknown', reason: 'authentication-unconfirmed' }
    ),
    { status: 'unknown', reason: 'authentication-unconfirmed', message: '写权限未确认，填报前将重新核验' }
  );
  assert.deepEqual(
    mapTargetPermission(null, null),
    { status: 'unknown', reason: 'permission-unavailable', message: '写权限未确认，填报前将重新核验' }
  );

  console.log('PASS pure helpers: Beijing dates, sheet matching, fixed step inference/location, preview date selection, and permission mapping');
}

async function runBrowserAndStateMachineTests() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server'] });
  const targetUrl = 'https://docs.qq.com/sheet/synthetic-recorder';
  const html = buildSyntheticSheetHtml();

  try {
    const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    await context.route('**/*', async route => {
      const u = route.request().url();
      if (u === targetUrl) {
        await route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
        return;
      }
      await route.abort();
    });

    const page = await context.newPage();
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });

    let mutationRequests = 0;
    context.on('request', req => {
      if (req.method() !== 'GET') mutationRequests++;
    });

    const fakeBrowser = {
      context,
      page,
      headless: false,
      generation: 1,
      pageGeneration: 1,
      documentUrl: targetUrl,
      open: async () => ({}),
      backgroundPage: async () => page,
    };

    const config = { documentUrl: targetUrl, timeout: 10 };
    // Anchor simulated clock at 2026-12-03 10:00 CST while letting elapsed time advance naturally.
    const baseOffset = Date.parse('2026-12-03T10:00:00+08:00') - Date.now();
    const anchoredNow = () => Date.now() + baseOffset;
    const recorder = new PositionRecorder(fakeBrowser, {
      autoAdvanceMs: 120,
      tickIntervalMs: 30,
      now: anchoredNow,
    });

    const steps = [
      { businessId: 'cut', name: '下料量' },
      { businessId: 'weld', name: '焊接量' },
      { businessId: 'profile_in', name: '型材入库量' },
      { businessId: 'plate_in', name: '板材入库量' },
    ];

    // 1. Start recording: switches from 26年11月 to current month 26年12月 and shows banner
    const started = await recorder.start(config, { steps, referenceDate: '2026-12-03', autoAdvanceMs: 120 });
    assert.equal(started.state, 'recording');
    assert.equal(started.stepIndex, 0);
    assert.equal(started.activeSheetName, '下料、焊接（26年12月）', 'should auto-open current month sheet');
    assert.match(started.banner.stepText, /第 1\/4 步.*下料量/);
    assert.equal(await page.locator('[data-pa-position-recorder="banner"]').count(), 1);

    // 2. Click a header cell -> NotDataCell warning, stays on step 0
    await page.click('td[data-row="1"][data-col="5"]');
    await new Promise(r => setTimeout(r, 120));
    const afterHeader = await recorder.status({ sessionId: started.sessionId });
    assert.equal(afterHeader.stepIndex, 0);
    assert.equal(afterHeader.banner.status, 'warning');
    assert.match(afterHeader.banner.echoText, /请点要填数的格子/);

    // 3. Multi-cell selection -> rejected without advancing
    await page.dispatchEvent('td[data-row="2"][data-col="5"]', 'pointerdown', { button: 0 });
    await page.evaluate(() => window.setMultiSelection());
    await page.dispatchEvent('td[data-row="3"][data-col="6"]', 'pointerup', { button: 0 });
    await new Promise(r => setTimeout(r, 120));
    const afterMulti = await recorder.status({ sessionId: started.sessionId });
    assert.equal(afterMulti.stepIndex, 0);
    assert.match(afterMulti.banner.echoText, /不要框选多个单元格/);

    // 3b. Scrollbar clicks, drags, scroll changes, and canvas gutter clicks must NOT capture default active cell
    await page.evaluate(() => window.setActiveCell(2, 5)); // Default highlighted valid data cell F3

    await page.click('.alloy-scrollbar-v');
    await page.click('.alloy-scroll-thumb');
    await new Promise(r => setTimeout(r, 120));
    let guardSnap = await recorder.status({ sessionId: started.sessionId });
    assert.equal(guardSnap.stepIndex, 0);
    assert.equal(guardSnap.items[0]?.position ?? null, null, 'scrollbar click must not capture default cell');

    // Mousedown on scrollbar thumb, mouseup on data cell -> must NOT capture
    const thumbBox = await page.locator('.alloy-scroll-thumb').boundingBox();
    const f3Box = await page.locator('td[data-row="2"][data-col="5"]').boundingBox();
    await page.mouse.move(thumbBox.x + thumbBox.width / 2, thumbBox.y + thumbBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(f3Box.x + f3Box.width / 2, f3Box.y + f3Box.height / 2);
    await page.mouse.up();
    await new Promise(r => setTimeout(r, 120));
    guardSnap = await recorder.status({ sessionId: started.sessionId });
    assert.equal(guardSnap.items[0]?.position ?? null, null, 'pointerup after scrollbar pointerdown must not capture');

    // Drag > 8px on grid without multi-cell selection -> must NOT capture
    await page.mouse.move(f3Box.x + 6, f3Box.y + 6);
    await page.mouse.down();
    await page.mouse.move(f3Box.x + 26, f3Box.y + 6);
    await page.mouse.up();
    await new Promise(r => setTimeout(r, 120));
    guardSnap = await recorder.status({ sessionId: started.sessionId });
    assert.equal(guardSnap.items[0]?.position ?? null, null, 'drag > 8px without multi-cell must not capture');

    // Canvas virtual scroll offset change between pointerdown and pointerup -> must NOT capture
    await page.mouse.move(f3Box.x + f3Box.width / 2, f3Box.y + f3Box.height / 2);
    await page.mouse.down();
    await page.evaluate(() => window.setCanvasScrollOffset(120, 0));
    await page.mouse.up();
    await new Promise(r => setTimeout(r, 120));
    guardSnap = await recorder.status({ sessionId: started.sessionId });
    assert.equal(guardSnap.items[0]?.position ?? null, null, 'scroll change during click must not capture');
    await page.evaluate(() => window.clearCanvasMock());

    // Canvas sheet mode: clicks outside canvas or in right/bottom 20px edge (unchanged activeCell) must NOT capture,
    // while clean click in canvas interior (even when activeCell is unchanged) DOES capture
    await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.id = 'pa-test-canvas';
      Object.assign(c.style, {
        position: 'fixed',
        left: '40px',
        top: '80px',
        width: '600px',
        height: '400px',
        zIndex: '10',
      });
      document.body.appendChild(c);
    });
    await page.mouse.click(8, 200); // Outside canvas (left margin)
    await page.mouse.click(40 + 600 - 8, 200); // Rightmost 20px canvas scrollbar gutter
    await page.mouse.click(200, 80 + 400 - 8); // Bottommost 20px canvas scrollbar gutter
    await new Promise(r => setTimeout(r, 120));
    guardSnap = await recorder.status({ sessionId: started.sessionId });
    assert.equal(guardSnap.items[0]?.position ?? null, null, 'outside-canvas and canvas edge gutter must not capture');

    await page.mouse.click(160, 200); // Clean interior canvas click with unchanged default activeCell (2, 5)
    await new Promise(r => setTimeout(r, 120));
    guardSnap = await recorder.status({ sessionId: started.sessionId });
    assert.equal(guardSnap.items[0]?.position?.mode, 'identity', 'clean click on already-selected canvas cell must capture');
    await page.evaluate(() => window.clearCanvasMock());

    await recorder.cancel('user', started.sessionId);

    // 3c. Clean click on an already-selected default DOM data cell (no drag, no scroll) must STILL capture
    const defaultRec = new PositionRecorder(fakeBrowser, { autoAdvanceMs: 120, tickIntervalMs: 30, now: anchoredNow });
    const defaultStart = await defaultRec.start(config, { steps: [steps[0]], referenceDate: '2026-12-03' });
    await page.evaluate(() => window.setActiveCell(2, 5));
    await page.click('td[data-row="2"][data-col="5"]');
    await new Promise(r => setTimeout(r, 120));
    const defaultSnap = await defaultRec.status({ sessionId: defaultStart.sessionId });
    assert.equal(defaultSnap.items[0]?.position?.mode, 'identity');
    await defaultRec.cancel('user', defaultStart.sessionId);

    // 4. Click wrong data cell (焊接 row 3 instead of 下料 row 2), then overwrite within 1s window!
    const slowRecorder = new PositionRecorder(fakeBrowser, { autoAdvanceMs: 600, tickIntervalMs: 30, now: anchoredNow });
    const slowStart = await slowRecorder.start(config, { steps: [steps[0], steps[1]], referenceDate: '2026-12-03' });
    await page.click('td[data-row="3"][data-col="5"]');
    await new Promise(r => setTimeout(r, 120));
    let snapSlow = await slowRecorder.status({ sessionId: slowStart.sessionId });
    assert.equal(snapSlow.stepIndex, 0);
    assert.deepEqual(snapSlow.items[0].position.identity.pathLabels, ['焊接', '滨海公司', '吨']);
    // Re-click row 2 within 600ms to overwrite step 0
    await page.click('td[data-row="2"][data-col="5"]');
    await new Promise(r => setTimeout(r, 120));
    snapSlow = await slowRecorder.status({ sessionId: slowStart.sessionId });
    assert.deepEqual(snapSlow.items[0].position.identity.pathLabels, ['下料', '滨海公司', '吨']);
    await new Promise(r => setTimeout(r, 650));
    snapSlow = await slowRecorder.status({ sessionId: slowStart.sessionId });
    assert.equal(snapSlow.stepIndex, 1, 'auto-advanced after overwrite window');

    // Test banner "上一步" button click (must not be mistaken for grid click)
    await page.click('[data-pa-position-recorder="banner"] button[data-pa-action="prev"]');
    await new Promise(r => setTimeout(r, 100));
    snapSlow = await slowRecorder.status({ sessionId: slowStart.sessionId });
    assert.equal(snapSlow.stepIndex, 0);

    // Test Escape cancellation removes banner and highlights, keeps browser open
    await page.keyboard.press('Escape');
    await new Promise(r => setTimeout(r, 100));
    snapSlow = await slowRecorder.status({ sessionId: slowStart.sessionId });
    assert.equal(snapSlow.state, 'cancelled');
    assert.equal(await page.locator('[data-pa-position-recorder="banner"]').count(), 0);
    assert.equal(await page.locator('[data-pa-position-highlights="1"]').count(), 0);
    assert.equal(page.isClosed(), false);

    // 5. Full 4-business recording with 120ms auto-advance -> auto preview highlights (27年1月!)
    const full = new PositionRecorder(fakeBrowser, {
      autoAdvanceMs: 120,
      tickIntervalMs: 30,
      now: anchoredNow,
    });
    const fullStart = await full.start(config, { steps, referenceDate: '2026-12-03', autoAdvanceMs: 120 });

    const clickCells = [
      { r: 2, c: 5 }, // 下料量 -> F3
      { r: 3, c: 5 }, // 焊接量 -> F4
      { r: 7, c: 5 }, // 型材入库量 -> F8
      { r: 7, c: 6 }, // 板材入库量 -> G8
    ];
    for (let i = 0; i < clickCells.length; i++) {
      await page.click(`td[data-row="${clickCells[i].r}"][data-col="${clickCells[i].c}"]`);
      await new Promise(r => setTimeout(r, 240));
    }

    const finished = await full.status({ sessionId: fullStart.sessionId });
    assert.equal(finished.state, 'finished');
    assert.ok(finished.events.some(e => e.type === 'finished'));
    assert.equal(finished.items.filter(item => item.position?.mode === 'identity').length, 4);
    assert.equal(finished.preview.date, '2027-01-01', 'next month sheet 27年1月 exists so preview selects 2027-01-01');
    assert.equal(finished.preview.dateReason, 'next-month');
    assert.equal(finished.preview.sheet, '下料、焊接（27年1月）');
    assert.equal(finished.activeSheetName, '下料、焊接（27年1月）');
    assert.equal(await page.locator('[data-pa-highlight-business]').count(), 0, 'cell overlay boxes are removed');
    assert.equal(await page.locator('[data-pa-highlight-range]').count(), 0, 'range overlay boxes are removed');
    assert.equal(await page.locator('[data-pa-position-highlights="1"]').count(), 0, 'highlightLayer is removed');
    assert.equal(await page.locator('[data-pa-position-highlights="chips"]').isVisible(), true, 'top-right check card is visible');
    assert.equal(await page.locator('[data-pa-highlight-chip]').count(), 4);
    const chipTexts = await page.locator('[data-pa-highlight-chip]').allInnerTexts();
    assert.ok(chipTexts.some(t => t.includes('下料量')));
    assert.ok(chipTexts.some(t => t.includes('板材入库量')));
    assert.equal(await page.locator('[data-pa-highlight-chip="cut"]').getAttribute('data-pa-highlight-address'), 'F3');
    assert.equal(await page.locator('[data-pa-highlight-chip="plate_in"]').getAttribute('data-pa-highlight-address'), 'G8');
    assert.equal(finished.preview.items[0].matchedDays, 5);
    assert.equal(finished.preview.items[0].totalDaysInMonth, 31);
    assert.equal(finished.preview.items[0].firstDate, '2027-01-01');
    assert.equal(finished.preview.items[0].lastDate, '2027-01-05');
    assert.equal(finished.preview.items[0].firstAddress, 'F3');
    assert.equal(finished.preview.items[0].lastAddress, 'J3');
    assert.equal(finished.preview.items[0].spacingText, '逐列相邻');
    assert.equal(finished.preview.items[0].missingDates.length, 26);
    assert.equal(finished.preview.items[0].crossMonthVerified, true);
    assert.equal(finished.preview.items[3].firstAddress, 'G8');
    assert.equal(finished.preview.items[3].lastAddress, 'O8');
    assert.equal(finished.preview.items[3].spacingText, '每隔 1 列');
    assert.ok(finished.preview.items[0].color);
    await full.cancel('user', fullStart.sessionId);

    // 6. Software action('skip') and fallback to fixed mode (DateAxisNotFound & RowAmbiguous)
    const fallbackRec = new PositionRecorder(fakeBrowser, { autoAdvanceMs: 80, tickIntervalMs: 30, now: anchoredNow });
    const fbStart = await fallbackRec.start(config, {
      steps: [
        { businessId: 'fb1', name: '无日期业务' },
        { businessId: 'fb2', name: '跳过业务' },
      ],
      referenceDate: '2026-12-03',
    });
    // Switch to 无日期表
    await page.click('[role="tab"][data-sheet="无日期表"]');
    await new Promise(r => setTimeout(r, 50));
    await page.click('td[data-row="1"][data-col="1"]'); // B2 -> DateAxisNotFound
    await new Promise(r => setTimeout(r, 120));
    let fbSnap = await fallbackRec.status({ sessionId: fbStart.sessionId });
    assert.equal(fbSnap.stepMode, 'fallback');
    assert.ok(fbSnap.events.some(e => e.type === 'fallback' && e.reason === ERROR_CODES.DateAxisNotFound));

    // Invalid diagonal second click -> stays in fallback with warning
    await page.click('td[data-row="2"][data-col="2"]');
    await new Promise(r => setTimeout(r, 120));
    fbSnap = await fallbackRec.status({ sessionId: fbStart.sessionId });
    assert.equal(fbSnap.stepMode, 'fallback');
    assert.equal(fbSnap.banner.status, 'warning');

    // Valid right second click -> fixed mode captured -> auto-advance to step 1
    await page.click('td[data-row="1"][data-col="2"]');
    await new Promise(r => setTimeout(r, 220));
    fbSnap = await fallbackRec.status({ sessionId: fbStart.sessionId });
    assert.equal(fbSnap.items[0].position.mode, 'fixed');
    assert.equal(fbSnap.items[0].position.first.cell, 'B2');
    assert.equal(fbSnap.items[0].position.second.cell, 'C2');
    assert.equal(fbSnap.stepIndex, 1);

    // Skip step 1 from software action
    fbSnap = await fallbackRec.action({ sessionId: fbStart.sessionId, action: 'skip' });
    assert.equal(fbSnap.state, 'finished');
    assert.equal(fbSnap.items[1].skipped, true);
    assert.equal(fbSnap.items[1].position, null);
    assert.equal(fbSnap.preview.items[0].address, 'B2');
    await fallbackRec.cancel('user', fbStart.sessionId);

    // RowAmbiguous fallback
    const ambRec = new PositionRecorder(fakeBrowser, { autoAdvanceMs: 80, tickIntervalMs: 30, now: anchoredNow });
    const ambStart = await ambRec.start(config, {
      steps: [{ businessId: 'amb', name: '同名业务' }],
      referenceDate: '2026-12-01',
    });
    await page.click('[role="tab"][data-sheet="同名表"]');
    await new Promise(r => setTimeout(r, 50));
    await page.click('td[data-row="1"][data-col="1"]');
    await new Promise(r => setTimeout(r, 120));
    const ambSnap = await ambRec.status({ sessionId: ambStart.sessionId });
    assert.equal(ambSnap.stepMode, 'fallback');
    assert.ok(ambSnap.events.some(e => e.type === 'fallback' && e.reason === ERROR_CODES.RowAmbiguous));
    await ambRec.cancel('user', ambStart.sessionId);

    // 7. Standalone preview + clear
    const prevRes = await full.preview(config, {
      items: [{ businessId: 'cut', name: '下料量', position: finished.items[0].position }],
      date: '2026-12-04',
      highlight: true,
    });
    assert.equal(prevRes.date, '2026-12-04');
    assert.equal(prevRes.items[0].address, 'I3');
    assert.equal(await page.locator('[data-pa-highlight-business]').count(), 0);
    assert.equal(await page.locator('[data-pa-highlight-chip="cut"]').count(), 1);
    assert.equal(await page.locator('[data-pa-position-highlights="chips"]').isVisible(), true);
    await full.preview(config, { clear: true });
    assert.equal(await page.locator('[data-pa-highlight-chip]').count(), 0);
    assert.equal(await page.locator('[data-pa-position-recorder="banner"]').count(), 0);

    // 8. Login dialog interruption during recording -> error LoginRequired + cleanup
    const loginRec = new PositionRecorder(fakeBrowser, { autoAdvanceMs: 80, tickIntervalMs: 30, now: anchoredNow });
    const loginStart = await loginRec.start(config, { steps: [steps[0]], referenceDate: '2026-12-03' });
    await page.evaluate(() => {
      const m = document.createElement('div');
      m.className = 'login-modal';
      m.textContent = '企业微信扫码登录';
      document.body.appendChild(m);
    });
    await new Promise(r => setTimeout(r, 100));
    const loginErr = await loginRec.status({ sessionId: loginStart.sessionId });
    assert.equal(loginErr.state, 'error');
    assert.equal(loginErr.errorCode, 'LoginRequired');
    assert.equal(await page.locator('[data-pa-position-recorder="banner"]').count(), 0);
    await page.evaluate(() => document.querySelector('.login-modal')?.remove());
    await loginRec.cancel('user', loginStart.sessionId);

    // 9. runner.cjs dispatch check for cancel & clear when no browser is active
    const cancelRes = await dispatch({ operation: 'positionRecordCancel' });
    assert.deepEqual(cancelRes, { cancelled: true });
    const clearRes = await dispatch({ operation: 'positionPreview', clear: true });
    assert.deepEqual(clearRes, { cleared: true, items: [] });

    // 10. Page closed interruption
    const closeRec = new PositionRecorder(fakeBrowser, { autoAdvanceMs: 80, tickIntervalMs: 30, now: anchoredNow });
    const closeStart = await closeRec.start(config, { steps: [steps[0]], referenceDate: '2026-12-03' });
    await page.close();
    const closedSnap = await closeRec.status({ sessionId: closeStart.sessionId });
    assert.equal(closedSnap.state, 'error');
    assert.equal(closedSnap.errorCode, 'SessionClosed');

    assert.equal(mutationRequests, 0, 'strictly read-only: zero non-GET requests permitted');
    console.log('PASS browser & state-machine: 4-step recording, NotDataCell, multi-cell guard, 1s overwrite, prev/skip/Esc, fallback fixed mode, next-month preview highlights, login/close guards, zero mutations');
  } finally {
    await browser.close();
  }
}

async function runPermissionPreviewTests() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--no-proxy-server'] });
  const targetUrl = 'https://docs.qq.com/sheet/synthetic-perm-preview';
  const baseHtml = buildSyntheticSheetHtml();

  function withPermissionModel(html, { readOnly = false, denied = false, protectedRanges = [], emitRangePrivilege = false } = {}) {
    const patch = `<script>
      (function () {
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
        const sheets = app.workbook.worksheetManager.getSheetList();
        for (const s of sheets) {
          s.getSheetProtection = () => undefined;
        }
        const ranges = ${JSON.stringify(protectedRanges)}.map(r => {
          const range = new PermRange(r.sheetId, r.sr, r.er, r.sc, r.ec);
          return { getId: () => r.id, getType: () => 3, getRange: () => range };
        });
        const events = new Map();
        const eventBus = {
          listen: (name, fn) => { const list = events.get(name) || []; list.push(fn); events.set(name, list); },
          remove: (name, fn) => events.set(name, (events.get(name) || []).filter(f => f !== fn)),
        };
        window.basicClientVars = { authInfo: { attribute: { canEdit: ${!readOnly} } } };
        window.clientVars = { privilegeAttribute: { can_edit: ${readOnly ? 0 : 1} }, privilegeExpire: false, dataIniting: false };
        app.event = { init: eventBus, rangeAuthEvent: eventBus };
        app.sheetStatus = { getRangeCanEdit: () => true };
        app.view.getSelectionRanges = () => [new PermRange(app.workbook.activeSheet.getSheetId(), 0, 0, 0, 0)];
        app.workbook.workbookRangeManager = {
          getAllWorkbookRanges: () => ranges,
          getWorkbookRangesByType: type => ranges.filter(r => r.getType() === type),
          getWorkbookRangeById: id => ranges.find(r => r.getId() === id),
          getWorkbookRangeBySheetId: (id, type) => ranges.filter(r => r.getType() === type && r.getRange().sheetId === id),
        };
        if (${Boolean(denied)}) {
          const alert = document.createElement('div');
          alert.setAttribute('role', 'alert');
          alert.textContent = '没有访问权限';
          document.body.prepend(alert);
        }
        if (${Boolean(emitRangePrivilege)}) {
          setTimeout(() => fetch('/service/rpc', { method: 'POST', body: 'service=get_user_range_privilege' }), 60);
        }
      })();
    </script>`;
    return html.replace('</body>', `${patch}</body>`);
  }

  try {
    let scenario = { readOnly: false, denied: false, protectedRanges: [], emitRangePrivilege: false };
    let postMutationCount = 0;
    const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    await context.route('**/*', async route => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.href === targetUrl) {
        await route.fulfill({ contentType: 'text/html; charset=utf-8', body: withPermissionModel(baseHtml, scenario) });
        return;
      }
      if (u.pathname === '/service/rpc') {
        await route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            retcode: 0,
            data: {
              isOwner: false,
              rangeCheckResList: [
                { rangeId: 'prot-cut', rangePolicy: 1, rangePrivilege: 1, rangeOtherPrivilegeType: 1 },
                { rangeId: 'prot-cut-jan', rangePolicy: 1, rangePrivilege: 1, rangeOtherPrivilegeType: 1 },
              ],
            },
          }),
        });
        return;
      }
      if (req.method() !== 'GET') postMutationCount++;
      await route.abort();
    });

    const page = await context.newPage();
    let reloadCount = 0;
    const origReload = page.reload.bind(page);
    page.reload = async (...args) => {
      reloadCount++;
      return origReload(...args);
    };

    const baseOffset = Date.parse('2026-12-03T10:00:00+08:00') - Date.now();
    const anchoredNow = () => Date.now() + baseOffset;
    let simClockOffset = 0;
    const permClock = () => Date.now() + simClockOffset;
    const authState = { authentication: 'authenticated', authenticationSource: 'server', authenticationStale: false };

    const fakeBrowser = {
      context,
      page,
      headless: false,
      generation: 1,
      pageGeneration: 1,
      documentUrl: targetUrl,
      authentication: {
        scopeVersion: 1,
        principalScope: 'synthetic-scope',
        snapshot: () => authState,
        verify: async () => authState,
        waitForObservation: async () => {},
      },
      open: async () => ({}),
      backgroundPage: async () => page,
      checkGeneration(val) {
        if (val !== this.generation) throw Object.assign(Error('closed'), { code: 'SessionClosed' });
      },
    };
    const permissions = new TencentPermissions(fakeBrowser, { now: permClock });
    fakeBrowser.permissions = permissions;

    const recorder = new PositionRecorder(fakeBrowser, {
      autoAdvanceMs: 80,
      tickIntervalMs: 30,
      now: anchoredNow,
    });
    const config = { documentUrl: targetUrl, timeout: 5 };

    const cutIdentity = {
      status: 'configured',
      mode: 'identity',
      identity: {
        version: 1,
        sheet: { template: '下料、焊接（{yy}年{M}月）', sample: '下料、焊接（26年12月）' },
        axis: 'columns',
        date: { format: '{yyyy}年{M}月{d}日', span: 1, offset: 0 },
        crossLabels: [],
        pathLabels: ['下料', '滨海公司', '吨'],
        evidence: { date: '2026-12-01', address: 'F3', sheet: '下料、焊接（26年12月）' },
      },
    };
    const fixedPos = {
      status: 'configured',
      mode: 'fixed',
      sheet: '无日期表',
      first: { date: '2026-12-01', cell: 'B2' },
      second: { date: '2026-12-02', cell: 'C2' },
      direction: 'right',
      step: 1,
      preview: [{ date: '2026-12-03', cell: 'D2' }],
    };

    // 1. Writable (identity & fixed, unprotected, NO getUserRangePrivilege cache) + zero selection mutation
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => window.setActiveCell(0, 0));
    const writablePreview = await recorder.preview(config, {
      items: [
        { businessId: 'cut', name: '下料量', position: cutIdentity },
        { businessId: 'fix', name: '固定业务', position: fixedPos },
      ],
      date: '2026-12-03',
      highlight: true,
    });
    assert.deepEqual(writablePreview.items[0].permission, { status: 'writable' });
    assert.deepEqual(writablePreview.items[1].permission, { status: 'writable' });
    assert.equal(await page.locator('[data-pa-highlight-business]').count(), 0);
    assert.equal(await page.locator('[data-pa-position-highlights="chips"]').isVisible(), true);
    assert.equal(await page.locator('[data-pa-highlight-chip="cut"] [data-pa-permission-status="writable"]').textContent(), '可写入');
    assert.equal(await page.locator('[data-pa-highlight-chip="fix"] [data-pa-permission-status="writable"]').textContent(), '可写入');
    const selAfterWritable = await page.evaluate(() => ({
      active: window.SpreadsheetApp.view.getActiveCell(),
      ranges: window.SpreadsheetApp.view.getSelectionRanges(),
    }));
    assert.deepEqual(selAfterWritable.active, { rowIndex: 0, colIndex: 0 });
    assert.equal(selAfterWritable.ranges[0].startRowIndex, 0);
    assert.equal(selAfterWritable.ranges[0].startColIndex, 0);
    await recorder.clearPreview();

    // 2. Protected (protected-read-only) vs unprotected sibling, then expired 15s cache -> range-privilege-unverified with ZERO page.reload()
    scenario = {
      readOnly: false,
      denied: false,
      protectedRanges: [
        { id: 'prot-cut', sheetId: 'sheet-dec', sr: 2, er: 2, sc: 5, ec: 10 },
        { id: 'prot-cut-jan', sheetId: 'sheet-jan', sr: 2, er: 2, sc: 5, ec: 10 },
      ],
      emitRangePrivilege: true,
    };
    await origReload({ waitUntil: 'domcontentloaded' });
    fakeBrowser.pageGeneration++;
    permissions.reset();
    const weldIdentity = {
      status: 'configured',
      mode: 'identity',
      identity: {
        ...cutIdentity.identity,
        pathLabels: ['焊接', '滨海公司', '吨'],
        evidence: { date: '2026-12-01', address: 'F4', sheet: '下料、焊接（26年12月）' },
      },
    };
    const protPreview = await recorder.preview(config, {
      items: [
        { businessId: 'cut', name: '下料量', position: cutIdentity },
        { businessId: 'weld', name: '焊接量', position: weldIdentity },
      ],
      date: '2026-12-03',
      highlight: true,
    });
    assert.deepEqual(protPreview.items[0].permission, {
      status: 'protected',
      reason: 'protected-read-only',
      message: '目标格位于受保护区域，当前账号无写入权限',
    });
    assert.deepEqual(protPreview.items[1].permission, { status: 'writable' });
    assert.equal(await page.locator('[data-pa-highlight-chip="cut"] [data-pa-permission-status="protected"]').textContent(), '区域受保护');
    assert.equal(await page.locator('[data-pa-highlight-chip="weld"] [data-pa-permission-status="writable"]').textContent(), '可写入');

    // Advance virtual clock beyond 15s rangeLifetimeMs -> protected turns into range-privilege-unverified, unprotected stays writable, reloadCount === 0
    simClockOffset += 16000;
    const expiredProtPreview = await recorder.preview(config, {
      items: [
        { businessId: 'cut', name: '下料量', position: cutIdentity },
        { businessId: 'weld', name: '焊接量', position: weldIdentity },
      ],
      date: '2026-12-03',
      highlight: true,
    });
    assert.deepEqual(expiredProtPreview.items[0].permission, {
      status: 'protected',
      reason: 'range-privilege-unverified',
      message: '目标格位于受保护区域，写权限待刷新核验（不自动刷新当前页面）',
    });
    assert.deepEqual(expiredProtPreview.items[1].permission, { status: 'writable' });
    assert.equal(await page.locator('[data-pa-highlight-chip="cut"] [data-pa-permission-status="protected"]').textContent(), '受保护·待核验');
    assert.equal(reloadCount, 0, 'preview must NEVER force page.reload()');
    await recorder.clearPreview();

    // 3. finishRecording() exposes permission on session.preview.items
    const recStart = await recorder.start(config, { steps: [{ businessId: 'cut', name: '下料量' }], referenceDate: '2026-12-03', autoAdvanceMs: 80 });
    await page.click('td[data-row="2"][data-col="5"]');
    await new Promise(r => setTimeout(r, 220));
    const recDone = await recorder.status({ sessionId: recStart.sessionId });
    assert.equal(recDone.state, 'finished');
    assert.equal(recDone.preview.items[0].permission.status, 'protected');
    await recorder.cancel('user', recStart.sessionId);

    // 4. Read-only document
    scenario = { readOnly: true, denied: false, protectedRanges: [], emitRangePrivilege: false };
    await origReload({ waitUntil: 'domcontentloaded' });
    fakeBrowser.pageGeneration++;
    permissions.reset();
    const roPreview = await recorder.preview(config, {
      items: [{ businessId: 'cut', name: '下料量', position: cutIdentity }],
      date: '2026-12-03',
      highlight: true,
    });
    assert.deepEqual(roPreview.items[0].permission, {
      status: 'readonly',
      reason: 'document-read-only',
      message: '当前文档仅支持查看，无法写入',
    });
    assert.equal(await page.locator('[data-pa-highlight-chip="cut"] [data-pa-permission-status="readonly"]').textContent(), '文档只读');

    // 5. Graceful degradation to unknown when permissions.inspect throws or browser.permissions is missing
    fakeBrowser.permissions = { inspect: async () => { throw Error('simulated inspect crash'); } };
    const failedPermPreview = await recorder.preview(config, {
      items: [{ businessId: 'cut', name: '下料量', position: cutIdentity }],
      date: '2026-12-03',
      highlight: false,
    });
    assert.deepEqual(failedPermPreview.items[0].permission, {
      status: 'unknown',
      reason: 'permission-check-failed',
      message: '写权限未确认，填报前将重新核验',
    });

    delete fakeBrowser.permissions;
    const missingPermPreview = await recorder.preview(config, {
      items: [{ businessId: 'cut', name: '下料量', position: cutIdentity }],
      date: '2026-12-03',
      highlight: true,
    });
    assert.deepEqual(missingPermPreview.items[0].permission, {
      status: 'unknown',
      reason: 'permission-unavailable',
      message: '写权限未确认，填报前将重新核验',
    });
    assert.equal(await page.locator('[data-pa-highlight-chip="cut"] [data-pa-permission-status="unknown"]').textContent(), '权限待确认');
    await recorder.clearPreview();
    assert.equal(await page.locator('[data-pa-highlight-chip]').count(), 0);

    assert.equal(reloadCount, 0, 'zero page.reload() calls throughout permission preview');
    assert.equal(postMutationCount, 0, 'zero non-GET document mutation requests');
    permissions.dispose();
    await context.close();
    console.log('PASS permission preview integration: writable without 15s cache, protected-read-only, expired cache -> range-privilege-unverified without reload, readonly, finishRecording, and unknown fallback');
  } finally {
    await browser.close();
  }
}

async function main() {
  runPureTests();
  await runBrowserAndStateMachineTests();
  await runPermissionPreviewTests();
}

if (require.main === module) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { runPureTests, runBrowserAndStateMachineTests, runPermissionPreviewTests };
