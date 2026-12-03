'use strict';

const assert = require('node:assert/strict');
const {
  ERROR_CODES,
  formatPositionError,
  toA1,
  fromA1,
  normalizeLabel,
  parseSheetDate,
  buildSheetTemplate,
  renderSheetTemplate,
  resolveSheetName,
  normalizeDateText,
  parseDateText,
  dateFormatFamily,
  identify,
  locate,
} = require('../../src/ProductionAssistant.App/Assets/TencentSheet/position-engine.cjs');

function makeSnapshot({
  sheetName = '下料、装焊（26年12月）',
  sheetNames = undefined,
  rows = [],
  merges = [],
  hasPivotTable = false,
}) {
  const rowCount = rows.length;
  const colCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const cells = rows.map(row => {
    const padded = row.slice();
    while (padded.length < colCount) padded.push('');
    return padded;
  });
  return {
    version: 1,
    sheetId: 'synthetic-sheet',
    sheetName,
    sheetNames: sheetNames ?? [sheetName],
    rowCount,
    colCount,
    totalRows: rowCount + 10,
    totalCols: colCount + 10,
    cells,
    merges: merges.map(([startRow, endRow, startCol, endCol]) => ({ startRow, endRow, startCol, endCol })),
    hiddenRows: [],
    filterHiddenRows: [],
    hiddenCols: [],
    hasPivotTable,
  };
}

function buildDualBlockSheet({
  sheetName = '下料、装焊（26年12月）',
  sheetNames = ['下料、装焊（26年12月）', '下料、装焊（27年1月）'],
  year = 2026,
  month = 12,
  daysInMonth = 31,
  insertColumnBeforeDay2 = false,
  insertRowBeforeBinhai = false,
  insertThirdSubCol = false,
  swapSubCols = false,
  withSerialColumn = true,
} = {}) {
  const dayHeaderStartCol = 5;
  const rows = [];
  const merges = [];

  const titleRow = ['', '各单位日完成情况'];
  rows.push(titleRow);
  merges.push([0, 0, 1, 10]);

  const upperDateRow = [withSerialColumn ? '序号' : '', '单位', '', '', ''];
  let colCursor = dayHeaderStartCol;
  for (let d = 1; d <= daysInMonth; d++) {
    if (insertColumnBeforeDay2 && d === 2) {
      upperDateRow[colCursor++] = '周小计';
    }
    upperDateRow[colCursor++] = `${year}年${month}月${d}日`;
  }
  upperDateRow[colCursor++] = '当月累计';
  upperDateRow[colCursor++] = '全年累计';
  const upperLastDateCol = colCursor - 3;
  rows.push(upperDateRow);
  merges.push([1, 1, 1, 4]);

  function addUpperRow(group, name, subName, unit, serialNo, valuesByDay) {
    const r = rows.length;
    const row = [withSerialColumn ? String(serialNo) : '', group, name, subName, unit];
    let c = dayHeaderStartCol;
    for (let d = 1; d <= daysInMonth; d++) {
      if (insertColumnBeforeDay2 && d === 2) {
        row[c++] = String(d * 10);
      }
      row[c++] = valuesByDay(d);
    }
    row[c++] = '999';
    row[c++] = '8888';
    rows.push(row);
    return r;
  }

  const rCutStart = addUpperRow('下料', '', '合计', '吨', 101, d => String(100 + d));
  const rLineStart = addUpperRow('', '自动\n加工\n中心', '1#产线', '吨', 102, d => (d <= 3 ? String(20 + d) : ''));
  addUpperRow('', '', '2#产线', '吨', 103, d => (d === 1 ? '33.5' : ''));
  merges.push([rLineStart, rLineStart + 1, 2, 2]);
  if (insertRowBeforeBinhai) {
    const rExtra = addUpperRow('', '新增车间', '', '吨', 104, () => '');
    merges.push([rExtra, rExtra, 2, 3]);
  }
  const rCutEast = addUpperRow('', '东海公司', '', '吨', 105, d => (d === 1 ? '67.45' : ''));
  merges.push([rCutEast, rCutEast, 2, 3]);
  const rCutWest = addUpperRow('', '西山公司', '', '吨', 106, () => '');
  merges.push([rCutWest, rCutWest, 2, 3]);
  merges.push([rCutStart, rCutWest, 1, 1]);

  const rWeldStart = addUpperRow('装焊', '合计', '', '吨', 201, d => String(500 + d));
  merges.push([rWeldStart, rWeldStart, 2, 3]);
  const rWeldCrane = addUpperRow('', '重机部', '', '吨', 202, () => '');
  merges.push([rWeldCrane, rWeldCrane, 2, 3]);
  const rWeldEast = addUpperRow('', '东海公司', '', '吨', 203, d => (d === 1 ? '102.38' : ''));
  merges.push([rWeldEast, rWeldEast, 2, 3]);
  merges.push([rWeldStart, rWeldEast, 1, 1]);

  // Spacer row
  rows.push([]);

  // Lower block
  const lowerTitleRowIdx = rows.length;
  rows.push(['二、', '各园区型材、板材日入库情况']);
  merges.push([lowerTitleRowIdx, lowerTitleRowIdx, 1, 10]);

  const subCols = insertThirdSubCol
    ? ['型材', '管材', '板材']
    : swapSubCols
      ? ['板材', '型材']
      : ['型材', '板材'];
  const span = subCols.length;

  const lowerDateRowIdx = rows.length;
  const lowerDateRow = ['', '园区名称', '', '', ''];
  const lowerSubRow = ['', '', '', '', ''];
  let lc = dayHeaderStartCol;
  for (let d = 1; d <= daysInMonth; d++) {
    if (insertColumnBeforeDay2 && d === 2) {
      lowerDateRow[lc] = '周累计';
      lowerSubRow[lc] = '';
      lc += 1;
    }
    const startCol = lc;
    lowerDateRow[startCol] = `${year}年${month}月${d}日`;
    for (let k = 0; k < span; k++) {
      lowerSubRow[startCol + k] = subCols[k];
    }
    merges.push([lowerDateRowIdx, lowerDateRowIdx, startCol, startCol + span - 1]);
    lc += span;
  }
  rows.push(lowerDateRow);
  rows.push(lowerSubRow);
  merges.push([lowerDateRowIdx, lowerDateRowIdx + 1, 1, 4]);

  function addParkRow(parkName, seedVal) {
    const r = rows.length;
    const row = ['', parkName, '', '', '吨'];
    let c = dayHeaderStartCol;
    for (let d = 1; d <= daysInMonth; d++) {
      if (insertColumnBeforeDay2 && d === 2) row[c++] = '';
      for (let k = 0; k < span; k++) {
        row[c++] = d === 1 && seedVal !== null ? String(seedVal + k) : '';
      }
    }
    rows.push(row);
    merges.push([r, r, 1, 3]);
    return r;
  }

  const rParkA = addParkRow('南湾园区', null);
  const rParkB = addParkRow('东海园区', 3);
  const rParkTotal = addParkRow('合计', 10);

  return {
    snapshot: makeSnapshot({ sheetName, sheetNames, rows, merges }),
    coords: {
      upperDateRow: 1,
      upperLastDateCol,
      rCutStart,
      rLineStart,
      rCutEast,
      rCutWest,
      rWeldStart,
      rWeldCrane,
      rWeldEast,
      lowerDateRowIdx,
      lowerSubRowIdx: lowerDateRowIdx + 1,
      rParkA,
      rParkB,
      rParkTotal,
      dayHeaderStartCol,
      span,
    },
  };
}

function buildVerticalDateSheet({
  sheetName = '竖排日报（26年12月）',
  sheetNames = ['竖排日报（26年12月）', '竖排日报（27年1月）'],
  year = 2026,
  month = 12,
  daysInMonth = 31,
  titleText = '2026年12月车间生产日报',
  insertRowAtDay2 = false,
} = {}) {
  const rows = [
    [titleText, '', '', '', ''],
    ['日期', '班次', '甲车间', '乙车间', '备注'],
  ];
  const merges = [[0, 0, 0, 4]];

  const dayRowStart = {};
  for (let d = 1; d <= daysInMonth; d++) {
    if (insertRowAtDay2 && d === 2) {
      rows.push(['周小计', '', '100', '200', '']);
    }
    const r0 = rows.length;
    dayRowStart[d] = r0;
    rows.push([`${year}年${month}月${d}日`, '白班', d === 1 ? '12.5' : '', '', '']);
    rows.push(['', '夜班', d === 1 ? '18.2' : '', '', '']);
    merges.push([r0, r0 + 1, 0, 0]);
  }

  return {
    snapshot: makeSnapshot({ sheetName, sheetNames, rows, merges }),
    dayRowStart,
  };
}

function buildMultiLevelSubHeaderSheet({
  sheetName = '多级表头（26年12月）',
  sheetNames = ['多级表头（26年12月）'],
  year = 2026,
  month = 12,
  daysInMonth = 31,
  addOutScrapCol = false,
} = {}) {
  const sub1 = addOutScrapCol ? ['入库', '入库', '出库', '出库', '出库'] : ['入库', '入库', '出库', '出库'];
  const sub2 = addOutScrapCol ? ['型材', '板材', '型材', '板材', '废料'] : ['型材', '板材', '型材', '板材'];
  const span = sub1.length;

  const dateRow = ['单位', ''];
  const subRow1 = ['', ''];
  const subRow2 = ['', ''];
  const merges = [[0, 2, 0, 1]];

  let c = 2;
  for (let d = 1; d <= daysInMonth; d++) {
    const start = c;
    dateRow[start] = `${month}月${d}日`;
    merges.push([0, 0, start, start + span - 1]);
    for (let k = 0; k < span; k++) {
      subRow1[start + k] = sub1[k];
      subRow2[start + k] = sub2[k];
    }
    merges.push([1, 1, start, start + 1]); // 入库
    merges.push([1, 1, start + 2, start + span - 1]); // 出库
    c += span;
  }

  const rows = [
    dateRow,
    subRow1,
    subRow2,
    ['一号基地', '吨', '11', '22', '33', '44'],
    ['二号基地', '吨', '55', '66', '77', '88'],
  ];

  return makeSnapshot({ sheetName, sheetNames, rows, merges });
}

function runTests() {
  // 1. Sheet naming templates and resolution
  assert.deepEqual(buildSheetTemplate('下料、装焊（26年12月）', ['下料、装焊（26年12月）']), {
    template: '下料、装焊（{yy}年{M}月）',
    sample: '下料、装焊（26年12月）',
  });
  assert.deepEqual(buildSheetTemplate('生产报表（2026年02月）', []), {
    template: '生产报表（{yyyy}年{MM}月）',
    sample: '生产报表（2026年02月）',
  });
  assert.deepEqual(buildSheetTemplate('2026-12', ['2026-9', '2026-12']), {
    template: '{yyyy}-{M}',
    sample: '2026-12',
  });
  assert.deepEqual(buildSheetTemplate('2026-12', []), {
    template: '{yyyy}-{MM}',
    sample: '2026-12',
  });
  assert.deepEqual(buildSheetTemplate('生产统计', []), {
    template: '生产统计',
    sample: '生产统计',
  });
  assert.deepEqual(parseSheetDate('2026年生产总表'), { year: 2026, month: null, mode: 'fixed' });
  assert.equal(renderSheetTemplate('下料、装焊（{yy}年{M}月）', '2027-01-05'), '下料、装焊（27年1月）');
  assert.equal(renderSheetTemplate('{yyyy}-{MM}', '2027-01-05'), '2027-01');
  assert.equal(renderSheetTemplate('{yyyy}-{M}', '2027-01-05'), '2027-1');
  assert.equal(resolveSheetName('2026-01', '2026-01-02', ['2026-01']).ok, true);
  assert.equal(resolveSheetName('2026-02', '2026-02-02', ['2026-01']).code, ERROR_CODES.SheetMissing);
  assert.equal(resolveSheetName('重复表', '2026-02-02', ['重复表', '重复表']).code, ERROR_CODES.SheetAmbiguous);

  // 2. Date normalization & parsing
  assert.equal(normalizeDateText(' 12月1日(一) '), '12月1日');
  assert.equal(normalizeDateText('2026年12月1日 星期二'), '2026年12月1日');
  assert.equal(normalizeDateText('2026-12-01(Tue)'), '2026-12-01');
  assert.equal(normalizeDateText('12/1\n周二'), '12/1');
  assert.equal(normalizeDateText('２０２６年１２月１日（二）'), '2026年12月1日');

  assert.equal(parseDateText('2026年12月1日')?.date, '2026-12-01');
  assert.equal(parseDateText('2026年12月1日')?.family, 'ymd-cn');
  assert.equal(parseDateText('12月1日(一)', { year: 2026 })?.date, '2026-12-01');
  assert.equal(parseDateText('2026-12-01')?.date, '2026-12-01');
  assert.equal(parseDateText('2026/12/1')?.date, '2026-12-01');
  assert.equal(parseDateText('12/1', { year: 2026 })?.date, '2026-12-01');
  assert.equal(parseDateText('12-1', { year: 2026 })?.date, '2026-12-01');
  assert.equal(parseDateText('5日', { year: 2026, month: 12 })?.date, '2026-12-05');
  assert.equal(parseDateText('2月30日', { year: 2026 }), null, 'invalid calendar date rejected');
  assert.equal(parseDateText('15', { year: 2026, month: 12 }), null, 'bare integer rejected by default');
  assert.equal(parseDateText('15', { year: 2026, month: 12, allowBareDay: true })?.date, '2026-12-15');
  assert.equal(parseDateText('12.5', { year: 2026 }), null, 'decimal number is not treated as explicit date');
  assert.equal(dateFormatFamily('{yyyy}年{M}月{d}日'), dateFormatFamily('{yyyy}年{MM}月{dd}日'));
  assert.equal(normalizeLabel('智能\n加工\n配送\n中心'), '智能加工配送中心');
  assert.equal(normalizeLabel('Line\n1\nA'), 'Line 1 A');

  // 3. Dual-block main table: same-name groups, multi-col subheaders, newline label, cross-month, structural mutations
  const dual = buildDualBlockSheet();
  const cutIdRes = identify(dual.snapshot, { row: dual.coords.rCutEast, col: 5 });
  assert.equal(cutIdRes.ok, true);
  assert.deepEqual(cutIdRes.identity.pathLabels, ['下料', '东海公司', '吨']);
  assert.deepEqual(cutIdRes.identity.crossLabels, []);
  assert.equal(cutIdRes.identity.axis, 'columns');
  assert.equal(cutIdRes.identity.date.span, 1);
  assert.equal(cutIdRes.identity.sheet.template, '下料、装焊（{yy}年{M}月）');

  const weldIdRes = identify(dual.snapshot, { row: dual.coords.rWeldEast, col: 5 });
  assert.equal(weldIdRes.ok, true);
  assert.deepEqual(weldIdRes.identity.pathLabels, ['装焊', '东海公司', '吨']);
  assert.notEqual(
    locate(dual.snapshot, cutIdRes.identity, '2026-12-15').address,
    locate(dual.snapshot, weldIdRes.identity, '2026-12-15').address,
    'same-name companies in different groups must resolve to distinct rows'
  );

  const lineIdRes = identify(dual.snapshot, { row: dual.coords.rLineStart, col: 5 });
  assert.equal(lineIdRes.ok, true);
  assert.deepEqual(lineIdRes.identity.pathLabels, ['下料', '自动加工中心', '1#产线', '吨']);

  // Lower block: two businesses on the exact same row via sub-headers
  const parkProfileRes = identify(dual.snapshot, { row: dual.coords.rParkB, col: 5 });
  const parkPlateRes = identify(dual.snapshot, { row: dual.coords.rParkB, col: 6 });
  assert.equal(parkProfileRes.ok, true);
  assert.equal(parkPlateRes.ok, true);
  assert.deepEqual(parkProfileRes.identity.pathLabels, ['东海园区', '吨']);
  assert.deepEqual(parkProfileRes.identity.crossLabels, ['型材']);
  assert.deepEqual(parkPlateRes.identity.crossLabels, ['板材']);
  assert.equal(parkProfileRes.identity.date.span, 2);
  assert.equal(parkPlateRes.identity.date.offset, 1);

  // Structural invariance: insert row, insert subtotal column, swap & expand sub-columns, switch to next month (27年1月)
  const mutatedJan = buildDualBlockSheet({
    sheetName: '下料、装焊（27年1月）',
    sheetNames: ['下料、装焊（26年12月）', '下料、装焊（27年1月）'],
    year: 2027,
    month: 1,
    insertColumnBeforeDay2: true,
    insertRowBeforeBinhai: true,
    insertThirdSubCol: true,
    swapSubCols: false,
  });
  const locCutJan2 = locate(mutatedJan.snapshot, cutIdRes.identity, '2027-01-02');
  assert.equal(locCutJan2.ok, true);
  assert.equal(locCutJan2.row, mutatedJan.coords.rCutEast);
  assert.equal(locCutJan2.col, 7, 'shifted by +1 inserted row and +1 inserted subtotal column before day 2');

  const locPlateJan2 = locate(mutatedJan.snapshot, parkPlateRes.identity, '2027-01-02');
  assert.equal(locPlateJan2.ok, true);
  assert.equal(locPlateJan2.row, mutatedJan.coords.rParkB);
  // Day 1 takes cols 5..7 (3 cols), col 8 is 周累计, Day 2 starts at col 9 (型材=9, 管材=10, 板材=11)
  assert.equal(locPlateJan2.col, 11, 'located 板材 even after inserting 管材 sub-column and subtotal column');

  const swappedJan = buildDualBlockSheet({
    sheetName: '下料、装焊（27年1月）',
    sheetNames: ['下料、装焊（26年12月）', '下料、装焊（27年1月）'],
    year: 2027,
    month: 1,
    swapSubCols: true,
  });
  const locSwappedPlate = locate(swappedJan.snapshot, parkPlateRes.identity, '2027-01-01');
  assert.equal(locSwappedPlate.ok, true);
  assert.equal(locSwappedPlate.col, 5, 'crossLabels follows swapped sub-column order');

  // Target cell already containing existing non-numeric text (for future Slice C conflict detection) must still locate cleanly
  const withOldText = buildDualBlockSheet();
  withOldText.snapshot.cells[withOldText.coords.rCutEast][9] = '休假';
  const locOldText = locate(withOldText.snapshot, cutIdRes.identity, '2026-12-05');
  assert.equal(locOldText.ok, true);
  assert.equal(locOldText.row, withOldText.coords.rCutEast);
  assert.equal(locOldText.col, 9);

  // 4. Vertical date layout (axis: 'rows')
  const vert = buildVerticalDateSheet();
  const vertId = identify(vert.snapshot, { row: vert.dayRowStart[1], col: 2 });
  assert.equal(vertId.ok, true);
  assert.equal(vertId.identity.axis, 'rows');
  assert.deepEqual(vertId.identity.pathLabels, ['甲车间']);
  assert.deepEqual(vertId.identity.crossLabels, ['白班']);
  assert.equal(vertId.identity.date.span, 2);

  const vertNightId = identify(vert.snapshot, { row: vert.dayRowStart[1] + 1, col: 3 });
  assert.equal(vertNightId.ok, true);
  assert.deepEqual(vertNightId.identity.pathLabels, ['乙车间']);
  assert.deepEqual(vertNightId.identity.crossLabels, ['夜班']);

  const vertJan = buildVerticalDateSheet({
    sheetName: '竖排日报（27年1月）',
    sheetNames: ['竖排日报（26年12月）', '竖排日报（27年1月）'],
    year: 2027,
    month: 1,
    titleText: '2027年1月车间生产日报',
    insertRowAtDay2: true,
  });
  const vertLoc = locate(vertJan.snapshot, vertNightId.identity, '2027-01-02');
  assert.equal(vertLoc.ok, true);
  assert.equal(vertLoc.row, vertJan.dayRowStart[2] + 1);
  assert.equal(vertLoc.col, 3);

  // 5. Bare numeric dates (1..31) and serial-number false-positive guards
  const bareSheet = makeSnapshot({
    sheetName: '日报（2026-12）',
    rows: [
      ['单位', '1', '2', '3', '4', '5'],
      ['东海车间', '10', '20', '', '', ''],
      ['西山车间', '1', '2', '3', '4', '5'],
    ],
  });
  const bareId = identify(bareSheet, { row: 1, col: 3 });
  assert.equal(bareId.ok, true);
  assert.equal(bareId.identity.date.format, '{d}');
  assert.equal(locate(bareSheet, bareId.identity, '2026-12-05').col, 5);
  const bareDataRowWithSeqId = identify(bareSheet, { row: 2, col: 2 });
  assert.equal(bareDataRowWithSeqId.ok, true, 'data row containing 1..5 under bare date header must remain identifiable');
  assert.equal(locate(bareSheet, bareDataRowWithSeqId.identity, '2026-12-04').address, 'E3');

  // Only 2 bare numbers -> DateAxisNotFound
  const twoBareNums = makeSnapshot({
    sheetName: '日报（2026-12）',
    rows: [
      ['单位', '1', '2'],
      ['东海车间', '10', '20'],
    ],
  });
  assert.equal(identify(twoBareNums, { row: 1, col: 1 }).code, ERROR_CODES.DateAxisNotFound);

  // Serial number column ("序号" + 1, 2, 3, 4) must NOT be mistaken for vertical bare date axis
  const serialTrap = makeSnapshot({
    sheetName: '日报（2026-12）',
    rows: [
      ['序号', '单位', '2026-12-01', '2026-12-02', '当月累计'],
      ['1', '东海车间', '10', '20', '30'],
      ['2', '西山车间', '15', '25', '40'],
      ['3', '南湾车间', '12', '18', '30'],
      ['4', '北港车间', '11', '19', '30'],
    ],
  });
  assert.equal(identify(serialTrap, { row: 1, col: 4 }).code, ERROR_CODES.DateAxisNotFound);

  // Clicking 当月累计 on dual block (even if col 0 had 1, 2, 3...) must return DateAxisNotFound
  assert.equal(
    identify(dual.snapshot, { row: dual.coords.rCutEast, col: dual.coords.upperLastDateCol + 1 }).code,
    ERROR_CODES.DateAxisNotFound
  );

  // 6. Weekday-decorated dates, separate weekday row, and sparse data-row note not polluting crossLabels
  const weekdaySheet = makeSnapshot({
    sheetName: '2026-12',
    rows: [
      ['项目', '12月1日(二)', '12月2日(三)', '12月3日(四)', '12月4日(五)'],
      ['', '星期二', '星期三', '星期四', '星期五'],
      ['东海车间', '检修', '88', '', ''],
      ['西山车间', '', '', '', ''],
    ],
  });
  const wkId = identify(weekdaySheet, { row: 3, col: 1 });
  assert.equal(wkId.ok, true);
  assert.deepEqual(wkId.identity.crossLabels, [], 'separate weekday row and sparse data-row note must not pollute crossLabels');
  assert.equal(locate(weekdaySheet, wkId.identity, '2026-12-04').address, 'E4');

  // 7. Multi-level sub-headers
  const multi = buildMultiLevelSubHeaderSheet();
  const multiId = identify(multi, 'F4'); // row 3, col 5 -> 出库 / 板材 on Dec 1
  assert.equal(multiId.ok, true);
  assert.deepEqual(multiId.identity.pathLabels, ['一号基地', '吨']);
  assert.deepEqual(multiId.identity.crossLabels, ['出库', '板材']);
  const multiExpanded = buildMultiLevelSubHeaderSheet({ addOutScrapCol: true });
  const multiLoc = locate(multiExpanded, multiId.identity, '2026-12-02');
  assert.equal(multiLoc.ok, true);
  assert.equal(multiLoc.row, 3);
  assert.equal(multiLoc.col, 2 + 5 + 3, 'Day 2 (col 7) + 出库/板材 (offset 3)');

  // 8. Exhaustive error codes
  assert.equal(identify(dual.snapshot, { row: 1, col: 5 }).code, ERROR_CODES.NotDataCell); // date header
  assert.equal(identify(dual.snapshot, { row: dual.coords.rCutEast, col: 2 }).code, ERROR_CODES.NotDataCell); // row label
  assert.equal(identify(dual.snapshot, { row: dual.coords.lowerSubRowIdx, col: 5 }).code, ERROR_CODES.NotDataCell); // sub-header
  assert.equal(identify(dual.snapshot, { row: 0, col: 1 }).code, ERROR_CODES.NotDataCell); // title
  assert.equal(identify(dual.snapshot, { row: dual.coords.rCutEast - 1 + 100, col: 5 }).code, ERROR_CODES.CoordinateOutOfBounds);

  const pivotSnap = makeSnapshot({
    sheetName: '透视表（26年12月）',
    rows: [['单位', '2026年12月1日', '2026年12月2日'], ['甲', '1', '2']],
    hasPivotTable: true,
  });
  assert.equal(identify(pivotSnap, 'B2').code, ERROR_CODES.UnsupportedGrid);

  const dupRowSnap = makeSnapshot({
    sheetName: '重复行（26年12月）',
    rows: [
      ['单位', '2026年12月1日', '2026年12月2日'],
      ['甲公司', '1', '2'],
      ['甲公司', '3', '4'],
    ],
  });
  const dupIdentify = identify(dupRowSnap, 'B2');
  assert.equal(dupIdentify.code, ERROR_CODES.RowAmbiguous);
  assert.match(dupIdentify.message, /固定间隔/);
  assert.equal(locate(dupRowSnap, {
    version: 1,
    sheet: { template: '重复行（{yy}年{M}月）', sample: '重复行（26年12月）' },
    axis: 'columns',
    date: { format: '{yyyy}年{M}月{d}日', span: 1, offset: 0 },
    crossLabels: [],
    pathLabels: ['甲公司'],
    evidence: { date: '2026-12-01', address: 'B2', sheet: '重复行（26年12月）' },
  }, '2026-12-02').code, ERROR_CODES.RowAmbiguous);

  assert.equal(locate(dual.snapshot, cutIdRes.identity, '2027-01-01').code, ERROR_CODES.SheetMissing);
  const dupSheetSnap = makeSnapshot({
    sheetName: '下料、装焊（26年12月）',
    sheetNames: ['下料、装焊（26年12月）', '下料、装焊（26年12月）'],
    rows: dual.snapshot.cells,
    merges: dual.snapshot.merges.map(m => [m.startRow, m.endRow, m.startCol, m.endCol]),
  });
  assert.equal(locate(dupSheetSnap, cutIdRes.identity, '2026-12-01').code, ERROR_CODES.SheetAmbiguous);

  const renamedRowSnap = buildDualBlockSheet();
  renamedRowSnap.snapshot.cells[renamedRowSnap.coords.rCutEast][2] = '改名公司';
  assert.equal(locate(renamedRowSnap.snapshot, cutIdRes.identity, '2026-12-01').code, ERROR_CODES.RowNotFound);

  const missingDateSnap = buildDualBlockSheet({ daysInMonth: 10 });
  assert.equal(locate(missingDateSnap.snapshot, cutIdRes.identity, '2026-12-25').code, ERROR_CODES.DateNotFound);

  const dupDateSnap = makeSnapshot({
    sheetName: '重复日期（26年12月）',
    rows: [
      ['单位', '2026年12月1日', '2026年12月2日', '2026年12月2日'],
      ['甲公司', '1', '2', '3'],
    ],
  });
  const dupDateId = identify(dupDateSnap, 'B2');
  assert.equal(dupDateId.ok, true);
  assert.equal(locate(dupDateSnap, dupDateId.identity, '2026-12-02').code, ERROR_CODES.DateAmbiguous);

  const changedSubSnap = buildDualBlockSheet();
  changedSubSnap.snapshot.cells[changedSubSnap.coords.lowerSubRowIdx][5] = '异形材';
  changedSubSnap.snapshot.cells[changedSubSnap.coords.lowerSubRowIdx][7] = '异形材';
  assert.equal(locate(changedSubSnap.snapshot, parkProfileRes.identity, '2026-12-01').code, ERROR_CODES.SubHeaderMismatch);

  const addedSubOnUpperSnap = makeSnapshot({
    sheetName: '结构变化（26年12月）',
    rows: [
      ['单位', '2026年12月1日', '2026年12月2日'],
      ['', '新增子列', '新增子列'],
      ['甲公司', '10', '20'],
    ],
  });
  assert.equal(locate(addedSubOnUpperSnap, {
    version: 1,
    sheet: { template: '结构变化（{yy}年{M}月）', sample: '结构变化（26年12月）' },
    axis: 'columns',
    date: { format: '{yyyy}年{M}月{d}日', span: 1, offset: 0 },
    crossLabels: [],
    pathLabels: ['甲公司'],
    evidence: { date: '2026-12-01', address: 'B2', sheet: '结构变化（26年12月）' },
  }, '2026-12-01').code, ERROR_CODES.SubHeaderMismatch);

  assert.match(formatPositionError(ERROR_CODES.SheetMissing, { sheetName: 'X表' }), /没找到「X表」工作表/);

  // 9. Round-trip property tests across diverse fixtures and all days of the month
  const propertyCases = [
    {
      name: 'dual-block',
      snapshot: dual.snapshot,
      year: 2026,
      month: 12,
      days: 31,
      targets: [
        { row: dual.coords.rLineStart, col: 5 },
        { row: dual.coords.rLineStart + 1, col: 5 },
        { row: dual.coords.rCutEast, col: 5 },
        { row: dual.coords.rWeldEast, col: 5 },
        { row: dual.coords.rParkA, col: 5 },
        { row: dual.coords.rParkB, col: 5 },
        { row: dual.coords.rParkB, col: 6 },
      ],
    },
    {
      name: 'dual-block-with-inserted-cols',
      snapshot: buildDualBlockSheet({ insertColumnBeforeDay2: true, insertThirdSubCol: true }).snapshot,
      year: 2026,
      month: 12,
      days: 31,
      targets: [
        { row: dual.coords.rCutEast, col: 5 },
        { row: dual.coords.rWeldEast, col: 5 },
        { row: dual.coords.rParkB, col: 5 },
        { row: dual.coords.rParkB, col: 6 },
        { row: dual.coords.rParkB, col: 7 },
      ],
    },
    {
      name: 'vertical-dates',
      snapshot: vert.snapshot,
      year: 2026,
      month: 12,
      days: 31,
      targets: [
        { row: vert.dayRowStart[1], col: 2 },
        { row: vert.dayRowStart[1] + 1, col: 2 },
        { row: vert.dayRowStart[1], col: 3 },
        { row: vert.dayRowStart[1] + 1, col: 3 },
      ],
    },
    {
      name: 'multi-level-subheaders',
      snapshot: multi,
      year: 2026,
      month: 12,
      days: 31,
      targets: [
        { row: 3, col: 2 },
        { row: 3, col: 3 },
        { row: 3, col: 4 },
        { row: 3, col: 5 },
        { row: 4, col: 2 },
        { row: 4, col: 5 },
      ],
    },
    {
      name: 'bare-numeric-full-month',
      snapshot: makeSnapshot({
        sheetName: '2026-12',
        rows: [
          ['单位', ...Array.from({ length: 31 }, (_, i) => String(i + 1))],
          ['甲车间', ...Array(31).fill('')],
          ['乙车间', ...Array(31).fill('')],
        ],
      }),
      year: 2026,
      month: 12,
      days: 31,
      targets: [
        { row: 1, col: 1 },
        { row: 2, col: 10 },
      ],
    },
    {
      name: 'weekday-slash-full-month',
      snapshot: makeSnapshot({
        sheetName: '月报（2026年12月）',
        rows: [
          ['单位', ...Array.from({ length: 31 }, (_, i) => `12/${i + 1}(周${['一', '二', '三', '四', '五', '六', '日'][i % 7]})`)],
          ['甲车间', ...Array(31).fill('')],
          ['乙车间', ...Array(31).fill('')],
        ],
      }),
      year: 2026,
      month: 12,
      days: 31,
      targets: [
        { row: 1, col: 1 },
        { row: 2, col: 15 },
      ],
    },
  ];

  for (const tc of propertyCases) {
    const identities = [];
    for (const cell of tc.targets) {
      const idRes = identify(tc.snapshot, cell);
      assert.equal(idRes.ok, true, `${tc.name} identify(${cell.row},${cell.col}) failed: ${idRes.code} ${idRes.message || ''}`);
      const back = locate(tc.snapshot, idRes.identity, idRes.identity.evidence.date);
      assert.equal(back.ok, true, `${tc.name} round-trip locate failed: ${back.code}`);
      assert.equal(back.row, cell.row, `${tc.name} round-trip row mismatch`);
      assert.equal(back.col, cell.col, `${tc.name} round-trip col mismatch`);
      assert.equal(back.address, toA1(cell.row, cell.col));
      identities.push(idRes.identity);
    }

    for (let d = 1; d <= tc.days; d++) {
      const iso = `${tc.year}-${String(tc.month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const seenAddresses = new Set();
      for (const identity of identities) {
        const res = locate(tc.snapshot, identity, iso);
        assert.equal(res.ok, true, `${tc.name} locate(${iso}) failed: ${res.code} ${res.message || ''}`);
        assert.equal(seenAddresses.has(res.address), false, `${tc.name} duplicate address ${res.address} on ${iso}`);
        seenAddresses.add(res.address);
        const { row, col } = fromA1(res.address);
        assert.equal(row, res.row);
        assert.equal(col, res.col);
      }
    }
  }

  // Sweep every single data cell in dual-block (rows * all 31 days) to verify identify -> locate round-trip
  const sweepRows = [
    dual.coords.rCutStart,
    dual.coords.rLineStart,
    dual.coords.rLineStart + 1,
    dual.coords.rCutEast,
    dual.coords.rCutWest,
    dual.coords.rWeldStart,
    dual.coords.rWeldCrane,
    dual.coords.rWeldEast,
    dual.coords.rParkA,
    dual.coords.rParkB,
    dual.coords.rParkTotal,
  ];
  let sweptCells = 0;
  for (const r of sweepRows) {
    const isLower = r >= dual.coords.rParkA;
    const colEnd = isLower ? dual.coords.dayHeaderStartCol + 31 * 2 - 1 : dual.coords.upperLastDateCol;
    for (let c = dual.coords.dayHeaderStartCol; c <= colEnd; c++) {
      const idRes = identify(dual.snapshot, { row: r, col: c });
      assert.equal(idRes.ok, true, `sweep identify(${r},${c}) failed: ${idRes.code}`);
      const locRes = locate(dual.snapshot, idRes.identity, idRes.identity.evidence.date);
      assert.equal(locRes.ok, true, `sweep locate(${r},${c}) failed: ${locRes.code}`);
      assert.equal(locRes.row, r);
      assert.equal(locRes.col, c);
      sweptCells += 1;
    }
  }
  assert.ok(sweptCells > 400, `expected >400 swept cells, got ${sweptCells}`);

  console.log(`PASS position-engine checks: sheet templates, date parser, dual-block, vertical-dates, bare-days, multi-level subheaders, structural mutations, all error codes, and ${sweptCells}-cell round-trip property suite`);
}

if (require.main === module) {
  runTests();
}

module.exports = { runTests };
