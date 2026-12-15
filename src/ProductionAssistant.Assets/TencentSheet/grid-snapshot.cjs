'use strict';

const {
  documentIdentity,
  isTransientFrameError,
  resolveDocumentFrames,
} = require('./frame-guard.cjs');

// Runs inside the document frame. Strictly read-only: no DOM edits, no focus/selection mutations, no network calls.
function readGridPage(options = {}) {
  const includeCellDetails = options.includeCellDetails === true;
  const maxRows = Number.isInteger(options.maxRows) && options.maxRows > 0 ? options.maxRows : 5000;
  const maxCols = Number.isInteger(options.maxCols) && options.maxCols > 0 ? options.maxCols : 500;
  const minRow = Number.isInteger(options.minRow) && options.minRow >= 0 ? options.minRow : -1;
  const minCol = Number.isInteger(options.minCol) && options.minCol >= 0 ? options.minCol : -1;

  const app = window.SpreadsheetApp;
  const w = app?.workbook;
  const wm = w?.worksheetManager;
  const vars = window.clientVars;

  function captureSelection() {
    const active = w?.activeSheet;
    const activeCell = app?.view?.getActiveCell?.();
    const ranges = app?.view?.getSelectionRanges?.();
    return {
      activeSheetId: active?.getSheetId?.() ?? null,
      activeSheetName: active?.getSheetName?.() ?? null,
      activeCell: activeCell && Number.isInteger(activeCell.rowIndex) && Number.isInteger(activeCell.colIndex)
        ? { row: activeCell.rowIndex, col: activeCell.colIndex }
        : null,
      ranges: Array.isArray(ranges)
        ? ranges.map(r => ({
          sheetId: r?.sheetId ?? null,
          startRow: r?.startRowIndex ?? null,
          endRow: r?.endRowIndex ?? null,
          startCol: r?.startColIndex ?? null,
          endCol: r?.endColIndex ?? null,
        }))
        : [],
    };
  }

  function stripZeroWidth(str) {
    return String(str ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '');
  }

  function normalizeCellString(str) {
    const cleaned = stripZeroWidth(str);
    return /^\s*$/.test(cleaned) ? '' : cleaned;
  }

  function readFormulaString(cell) {
    if (!cell) return '';
    try {
      const f = cell.getFormula?.();
      if (typeof f === 'string') {
        const cleaned = normalizeCellString(f).trim();
        if (cleaned) return cleaned;
      }
    } catch {}
    try {
      const cf = cell.getCellFormula?.();
      if (typeof cf === 'string') {
        const cleaned = normalizeCellString(cf).trim();
        if (cleaned) return cleaned;
      } else if (cf && typeof cf.value === 'string') {
        const cleaned = normalizeCellString(cf.value).trim();
        if (cleaned) return cleaned;
      }
    } catch {}
    return '';
  }

  function cellDisplayText(cell) {
    if (!cell) return '';
    let rawText = '';
    const formatted = cell.getFormattedValue?.();
    if (formatted && formatted.value !== undefined && formatted.value !== null) {
      rawText = String(formatted.value);
    } else if (cell.isRstType?.() || Array.isArray(cell.getValue?.()?.r)) {
      rawText = (cell.getValue()?.r || []).map(part => part?.t ?? '').join('');
    } else {
      const formulaResult = cell.getCellFormulaResult?.();
      if (formulaResult && formulaResult.value !== undefined && formulaResult.value !== null) {
        rawText = String(formulaResult.value);
      } else {
        const val = cell.getValue?.();
        if (val !== undefined && val !== null && typeof val !== 'object') {
          rawText = String(val);
        }
      }
    }
    return normalizeCellString(rawText);
  }

  function extractCellInfo(cell) {
    if (!cell) {
      return { rawValue: '', displayText: '', isEmpty: true, hasFormula: false };
    }
    const displayText = cellDisplayText(cell);
    const val = cell.getValue?.();
    const formulaResult = cell.getCellFormulaResult?.();
    const formulaText = readFormulaString(cell);
    const valueFormula = typeof val === 'string' && stripZeroWidth(val).trimStart().startsWith('=')
      ? normalizeCellString(val).trim()
      : '';
    const hasFormula = Boolean(
      cell.isFormula?.() === true ||
      cell.hasFormula?.() === true ||
      cell.isFormulaType?.() === true ||
      formulaText !== '' ||
      valueFormula !== '' ||
      (formulaResult && ((formulaResult.value !== undefined && formulaResult.value !== null) || formulaResult.error !== undefined))
    );

    let rawValue = '';
    if (formulaText !== '') {
      rawValue = formulaText;
    } else if (valueFormula !== '') {
      rawValue = valueFormula;
    } else if (cell.isRstType?.() || Array.isArray(val?.r)) {
      rawValue = normalizeCellString((val?.r || []).map(part => part?.t ?? '').join(''));
    } else if (val !== undefined && val !== null && typeof val !== 'object') {
      rawValue = normalizeCellString(String(val));
    } else if (val && typeof val === 'object' && !Array.isArray(val) &&
               (typeof val.value === 'number' || typeof val.value === 'string' || typeof val.v === 'number' || typeof val.v === 'string')) {
      const inner = typeof val.value === 'number' || typeof val.value === 'string' ? val.value : val.v;
      rawValue = normalizeCellString(String(inner));
    } else if (formulaResult && formulaResult.value !== undefined && formulaResult.value !== null) {
      rawValue = normalizeCellString(String(formulaResult.value));
    } else {
      rawValue = displayText;
    }

    const isEmpty = !hasFormula && rawValue === '' && displayText === '';
    return { rawValue, displayText, isEmpty, hasFormula };
  }

  const selectionBefore = captureSelection();
  const denied = [...document.querySelectorAll('[role="alert"],.permission-tips,.permission-denied')]
    .some(el => el.getBoundingClientRect().height > 0 && /无权访问|没有访问权限|申请访问|无权限查看/.test(el.textContent || ''));

  if (denied) {
    const selectionAfter = captureSelection();
    return {
      ready: true,
      ok: false,
      code: 'AccessDenied',
      selection: selectionAfter,
      selectionUnchanged: JSON.stringify(selectionBefore) === JSON.stringify(selectionAfter),
    };
  }

  if (!w || !wm || vars?.dataIniting !== false || w.activeSheet?.getIsInitialized?.() !== true) {
    const selectionAfter = captureSelection();
    return {
      ready: false,
      ok: false,
      code: 'PageInitializing',
      selection: selectionAfter,
      selectionUnchanged: JSON.stringify(selectionBefore) === JSON.stringify(selectionAfter),
    };
  }

  const rawList = typeof wm.getDisplayedSheetList === 'function'
    ? wm.getDisplayedSheetList()
    : (typeof wm.getSheetList === 'function' ? wm.getSheetList().filter(s => !s?.getDisplayHidden?.()) : [w.activeSheet].filter(Boolean));
  const sheetNames = rawList.map(s => s?.getSheetName?.()).filter(name => typeof name === 'string');

  let targetSheet = null;
  if (typeof options.sheetId === 'string' && options.sheetId) {
    targetSheet = wm.getSheetBySheetId?.(options.sheetId) ?? null;
    if (!targetSheet) {
      const selectionAfter = captureSelection();
      return {
        ready: true,
        ok: false,
        code: 'SheetMissing',
        sheetNames,
        selection: selectionAfter,
        selectionUnchanged: JSON.stringify(selectionBefore) === JSON.stringify(selectionAfter),
      };
    }
  } else if (typeof options.sheetName === 'string' && options.sheetName) {
    const matches = rawList.filter(s => s?.getSheetName?.() === options.sheetName);
    if (matches.length === 0) {
      const selectionAfter = captureSelection();
      return {
        ready: true,
        ok: false,
        code: 'SheetMissing',
        sheetNames,
        selection: selectionAfter,
        selectionUnchanged: JSON.stringify(selectionBefore) === JSON.stringify(selectionAfter),
      };
    }
    if (matches.length > 1) {
      const selectionAfter = captureSelection();
      return {
        ready: true,
        ok: false,
        code: 'SheetAmbiguous',
        sheetNames,
        selection: selectionAfter,
        selectionUnchanged: JSON.stringify(selectionBefore) === JSON.stringify(selectionAfter),
      };
    }
    targetSheet = matches[0];
  } else {
    targetSheet = w.activeSheet;
  }

  if (!targetSheet || targetSheet.getIsInitialized?.() !== true) {
    const selectionAfter = captureSelection();
    return {
      ready: false,
      ok: false,
      code: 'SheetNotInitialized',
      sheetName: targetSheet?.getSheetName?.() ?? null,
      sheetNames,
      selection: selectionAfter,
      selectionUnchanged: JSON.stringify(selectionBefore) === JSON.stringify(selectionAfter),
    };
  }

  const sheetId = targetSheet.getSheetId?.();
  const sheetName = targetSheet.getSheetName?.();
  const totalRows = targetSheet.getRowCount?.();
  const totalCols = targetSheet.getColCount?.();
  if (typeof sheetId !== 'string' || typeof sheetName !== 'string' ||
      !Number.isInteger(totalRows) || !Number.isInteger(totalCols) || totalRows < 1 || totalCols < 1 ||
      typeof targetSheet.getCellDataAtPosition !== 'function') {
    const selectionAfter = captureSelection();
    return {
      ready: true,
      ok: false,
      code: 'GridModelUnsupported',
      sheetNames,
      selection: selectionAfter,
      selectionUnchanged: JSON.stringify(selectionBefore) === JSON.stringify(selectionAfter),
    };
  }

  if (minRow >= totalRows || minCol >= totalCols) {
    const selectionAfter = captureSelection();
    return {
      ready: true,
      ok: false,
      code: 'CoordinateOutOfBounds',
      totalRows,
      totalCols,
      sheetNames,
      selection: selectionAfter,
      selectionUnchanged: JSON.stringify(selectionBefore) === JSON.stringify(selectionAfter),
    };
  }

  const mergeMap = new Map();
  const recordMerge = m => {
    if (!m) return;
    const sr = m.startRowIndex, er = m.endRowIndex, sc = m.startColIndex, ec = m.endColIndex;
    if (![sr, er, sc, ec].every(v => Number.isInteger(v) && v >= 0)) return;
    if (er < sr || ec < sc || er >= totalRows || ec >= totalCols) return;
    if (sr === er && sc === ec) return;
    mergeMap.set(`${sr},${er},${sc},${ec}`, { startRow: sr, endRow: er, startCol: sc, endCol: ec });
  };

  if (Array.isArray(targetSheet.mergeManager?.mergeList)) {
    for (const m of targetSheet.mergeManager.mergeList) recordMerge(m);
  } else if (typeof targetSheet.mergeManager?.each === 'function') {
    targetSheet.mergeManager.each(m => recordMerge(m));
  }

  let scanMaxRow = minRow;
  let scanMaxCol = minCol;
  const grid = targetSheet.cellDataGrid;
  const gridLastRow = typeof grid?.getLastRow === 'function' ? grid.getLastRow() : null;
  const gridLastCol = typeof grid?.getLastCol === 'function' ? grid.getLastCol() : null;
  if (Number.isInteger(gridLastRow) && gridLastRow >= 0) {
    scanMaxRow = Math.max(scanMaxRow, Math.min(gridLastRow, totalRows - 1));
  } else {
    scanMaxRow = Math.max(scanMaxRow, Math.min(totalRows - 1, maxRows - 1));
  }
  if (Number.isInteger(gridLastCol) && gridLastCol >= 0) {
    scanMaxCol = Math.max(scanMaxCol, Math.min(gridLastCol, totalCols - 1));
  } else {
    scanMaxCol = Math.max(scanMaxCol, Math.min(totalCols - 1, maxCols - 1));
  }

  for (const m of mergeMap.values()) {
    scanMaxRow = Math.max(scanMaxRow, m.endRow);
    scanMaxCol = Math.max(scanMaxCol, m.endCol);
  }

  if (scanMaxRow + 1 > maxRows || scanMaxCol + 1 > maxCols) {
    const selectionAfter = captureSelection();
    return {
      ready: true,
      ok: false,
      code: 'GridTooLarge',
      rowCount: scanMaxRow + 1,
      colCount: scanMaxCol + 1,
      sheetNames,
      selection: selectionAfter,
      selectionUnchanged: JSON.stringify(selectionBefore) === JSON.stringify(selectionAfter),
    };
  }

  let hasPivotTable = false;
  const rangePivot = w.workbookRangeManager?.getWorkbookRangeBySheetId?.(sheetId, 6);
  if (Array.isArray(rangePivot) && rangePivot.length > 0) hasPivotTable = true;

  let actualLastRow = minRow;
  let actualLastCol = minCol;
  const rawCells = [];
  const cellDetails = includeCellDetails ? {} : null;

  for (let r = 0; r <= scanMaxRow; r++) {
    const rowValues = new Array(scanMaxCol + 1);
    for (let c = 0; c <= scanMaxCol; c++) {
      // Pass isIgnoreCustomSheetView: true so custom filter views never remap underlying row indices.
      const cell = targetSheet.getCellDataAtPosition(r, c, { isIgnoreCustomSheetView: true });
      if (cell?.getPivotTableRef?.()) hasPivotTable = true;
      const mergeRef = cell?.getMergeReference?.();
      if (mergeRef) recordMerge(mergeRef);
      if (includeCellDetails) {
        const info = extractCellInfo(cell);
        rowValues[c] = info.displayText;
        if (!info.isEmpty || info.hasFormula) {
          cellDetails[`${r},${c}`] = info;
          if (r > actualLastRow) actualLastRow = r;
          if (c > actualLastCol) actualLastCol = c;
        }
      } else {
        const text = cellDisplayText(cell);
        rowValues[c] = text;
        if (text !== '') {
          if (r > actualLastRow) actualLastRow = r;
          if (c > actualLastCol) actualLastCol = c;
        }
      }
    }
    rawCells.push(rowValues);
  }

  for (const m of mergeMap.values()) {
    if (m.endRow > actualLastRow) actualLastRow = m.endRow;
    if (m.endCol > actualLastCol) actualLastCol = m.endCol;
  }

  // If newly discovered cell-level merge references extended beyond scanMaxRow/Col, read the extension.
  if (actualLastRow > scanMaxRow || actualLastCol > scanMaxCol) {
    if (actualLastRow + 1 > maxRows || actualLastCol + 1 > maxCols) {
      const selectionAfter = captureSelection();
      return {
        ready: true,
        ok: false,
        code: 'GridTooLarge',
        rowCount: actualLastRow + 1,
        colCount: actualLastCol + 1,
        sheetNames,
        selection: selectionAfter,
        selectionUnchanged: JSON.stringify(selectionBefore) === JSON.stringify(selectionAfter),
      };
    }
    for (let r = 0; r <= actualLastRow; r++) {
      const rowValues = rawCells[r] || (rawCells[r] = []);
      const startCol = r <= scanMaxRow ? scanMaxCol + 1 : 0;
      for (let c = startCol; c <= actualLastCol; c++) {
        const cell = targetSheet.getCellDataAtPosition(r, c, { isIgnoreCustomSheetView: true });
        if (cell?.getPivotTableRef?.()) hasPivotTable = true;
        if (includeCellDetails) {
          const info = extractCellInfo(cell);
          rowValues[c] = info.displayText;
          if (!info.isEmpty || info.hasFormula) {
            cellDetails[`${r},${c}`] = info;
          }
        } else {
          rowValues[c] = cellDisplayText(cell);
        }
      }
    }
  }

  const rowCount = actualLastRow + 1;
  const colCount = actualLastCol + 1;
  const cells = rawCells.slice(0, rowCount).map(row => row.slice(0, colCount));

  const merges = [...mergeMap.values()]
    .filter(m => m.endRow < rowCount && m.endCol < colCount)
    .sort((a, b) => a.startRow - b.startRow || a.startCol - b.startCol || a.endRow - b.endRow || a.endCol - b.endCol);

  const viewAccessor = targetSheet.getCurrentViewAccessor?.();
  const hiddenRows = [];
  const filterHiddenRows = [];
  for (let r = 0; r < rowCount; r++) {
    const byFilter = Boolean(targetSheet.isRowHiddenByFilter?.(r) || viewAccessor?.isRowHiddenByFilter?.(r));
    const byUser = Boolean(targetSheet.isRowHiddenByUser?.(r));
    const anyHidden = Boolean(byFilter || byUser || targetSheet.isRowHidden?.(r) || viewAccessor?.isRowHidden?.(r));
    if (anyHidden) hiddenRows.push(r);
    if (byFilter) filterHiddenRows.push(r);
  }

  const hiddenCols = [];
  for (let c = 0; c < colCount; c++) {
    const anyHidden = Boolean(
      targetSheet.isColHidden?.(c) ||
      targetSheet.isColHiddenByUser?.(c) ||
      viewAccessor?.isColHidden?.(c) ||
      viewAccessor?.isColHiddenByUser?.(c)
    );
    if (anyHidden) hiddenCols.push(c);
  }

  const rawBlockWidth = grid?.blockWidth;
  const rawBlockHeight = grid?.blockHeight;
  const rawBlockCount = typeof grid?.getBlockCount === 'function' ? grid.getBlockCount() : null;
  const dcs = app?.dataCenterService;
  const dcsAvailable = Boolean(dcs && typeof dcs.getIsLoaded === 'function');
  const dcsIsLoaded = dcsAvailable ? Boolean(dcs.getIsLoaded(sheetId)) : null;
  const dcsIsFetching = dcsAvailable && typeof dcs.getIsFetching === 'function' ? Boolean(dcs.getIsFetching(sheetId)) : null;
  const chunkMeta = {
    sheetId,
    sheetName,
    isActiveSheet: targetSheet === w.activeSheet,
    totalRows,
    totalCols,
    blockWidth: Number.isInteger(rawBlockWidth) && rawBlockWidth > 0 ? rawBlockWidth : null,
    blockHeight: Number.isInteger(rawBlockHeight) && rawBlockHeight > 0 ? rawBlockHeight : null,
    blockCount: Number.isInteger(rawBlockCount) && rawBlockCount >= 0 ? rawBlockCount : null,
    gridLastRow: Number.isInteger(gridLastRow) ? gridLastRow : null,
    gridLastCol: Number.isInteger(gridLastCol) ? gridLastCol : null,
    mergeCount: mergeMap.size,
    dcsAvailable,
    dcsIsLoaded,
    dcsIsFetching,
  };

  const selectionAfter = captureSelection();
  return {
    ready: true,
    ok: true,
    selection: selectionAfter,
    selectionUnchanged: JSON.stringify(selectionBefore) === JSON.stringify(selectionAfter),
    chunkMeta,
    snapshot: {
      version: 1,
      sheetId,
      sheetName,
      sheetNames,
      rowCount,
      colCount,
      totalRows,
      totalCols,
      cells,
      merges,
      hiddenRows,
      filterHiddenRows,
      hiddenCols,
      hasPivotTable,
      ...(includeCellDetails ? { cellDetails } : {}),
    },
  };
}

function mergeAt(snapshot, row, col) {
  if (!snapshot || !Array.isArray(snapshot.merges)) return null;
  for (const m of snapshot.merges) {
    if (row >= m.startRow && row <= m.endRow && col >= m.startCol && col <= m.endCol) return m;
  }
  return null;
}

function effectiveCell(snapshot, row, col) {
  const merge = mergeAt(snapshot, row, col);
  const originRow = merge ? merge.startRow : row;
  const originCol = merge ? merge.startCol : col;
  const text = snapshot?.cells?.[originRow]?.[originCol] ?? '';
  return { text, merge, originRow, originCol };
}

function effectiveText(snapshot, row, col) {
  return effectiveCell(snapshot, row, col).text;
}

function effectiveCellDetails(snapshot, row, col) {
  const merge = mergeAt(snapshot, row, col);
  const originRow = merge ? merge.startRow : row;
  const originCol = merge ? merge.startCol : col;
  if (snapshot && snapshot.cellDetails && typeof snapshot.cellDetails === 'object') {
    const info = snapshot.cellDetails[`${originRow},${originCol}`];
    if (info && typeof info === 'object') {
      const rawValue = typeof info.rawValue === 'string'
        ? info.rawValue
        : (typeof info.rawValue === 'number' && Number.isFinite(info.rawValue) ? String(info.rawValue) : '');
      const displayText = typeof info.displayText === 'string'
        ? info.displayText
        : (typeof info.displayText === 'number' && Number.isFinite(info.displayText) ? String(info.displayText) : '');
      const hasFormula = Boolean(info.hasFormula);
      const isEmpty = typeof info.isEmpty === 'boolean'
        ? info.isEmpty
        : (!hasFormula && rawValue === '' && displayText === '');
      return {
        rawValue,
        displayText,
        isEmpty,
        hasFormula,
        merge,
        originRow,
        originCol,
      };
    }
    return {
      rawValue: '',
      displayText: '',
      isEmpty: true,
      hasFormula: false,
      merge,
      originRow,
      originCol,
    };
  }
  const text = snapshot?.cells?.[originRow]?.[originCol] ?? '';
  const hasFormula = typeof text === 'string' && text.trimStart().startsWith('=');
  const isEmpty = !hasFormula && text === '';
  return {
    rawValue: text,
    displayText: text,
    isEmpty,
    hasFormula,
    merge,
    originRow,
    originCol,
  };
}

function colIndexToA1(colIndex) {
  let n = colIndex + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function isRectSetCoveringBlock(rects, r0, r1, c0, c1) {
  if (!Array.isArray(rects) || rects.length === 0) return false;
  if (rects.some(r => r.startRow <= r0 && r.endRow >= r1 && r.startCol <= c0 && r.endCol >= c1)) {
    return true;
  }
  const overlapping = rects
    .filter(r => r.endRow >= r0 && r.startRow <= r1 && r.endCol >= c0 && r.startCol <= c1)
    .map(r => ({
      sr: Math.max(r0, r.startRow),
      er: Math.min(r1, r.endRow),
      sc: Math.max(c0, r.startCol),
      ec: Math.min(c1, r.endCol),
    }));
  if (overlapping.length === 0) return false;
  const rowBounds = [...new Set([r0, r1 + 1, ...overlapping.flatMap(r => [r.sr, r.er + 1])])].sort((a, b) => a - b);
  for (let i = 0; i < rowBounds.length - 1; i++) {
    const segStart = rowBounds[i];
    const segEnd = rowBounds[i + 1] - 1;
    if (segEnd < segStart) continue;
    const cols = overlapping
      .filter(r => r.sr <= segStart && r.er >= segEnd)
      .map(r => [r.sc, r.ec])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let coveredUntil = c0 - 1;
    for (const [sc, ec] of cols) {
      if (sc > coveredUntil + 1) return false;
      if (ec > coveredUntil) coveredUntil = ec;
      if (coveredUntil >= c1) break;
    }
    if (coveredUntil < c1) return false;
  }
  return true;
}

function computeMissingBlocks(meta, tracked) {
  if (!meta) return [];
  const totalRows = meta.totalRows;
  const totalCols = meta.totalCols;
  const blockWidth = meta.blockWidth;
  const blockHeight = meta.blockHeight;
  const dcsAvailable = Boolean(meta.dcsAvailable);
  const dcsIsLoaded = meta.dcsIsLoaded;
  const dcsIsFetching = meta.dcsIsFetching;
  if (!Number.isInteger(totalRows) || totalRows < 1 || !Number.isInteger(totalCols) || totalCols < 1) {
    return [];
  }
  if (!tracked && !dcsAvailable) return [];
  if (tracked?.fullSheetLoaded === true) return [];

  if (!(Number.isInteger(blockWidth) && blockWidth > 0 && Number.isInteger(blockHeight) && blockHeight > 0)) {
    if (dcsAvailable && dcsIsLoaded === false) {
      const colRangeText = totalCols === 1 ? colIndexToA1(0) : `${colIndexToA1(0)}–${colIndexToA1(totalCols - 1)}`;
      return [{
        blockRow: 0,
        blockCol: 0,
        startRow: 0,
        endRow: totalRows - 1,
        startCol: 0,
        endCol: totalCols - 1,
        colRangeText,
      }];
    }
    return [];
  }

  const rowBlocks = Math.ceil(totalRows / blockHeight);
  const colBlocks = Math.ceil(totalCols / blockWidth);
  if (rowBlocks <= 1 && colBlocks <= 1) {
    if (dcsAvailable && dcsIsLoaded === false) {
      const colRangeText = totalCols === 1 ? colIndexToA1(0) : `${colIndexToA1(0)}–${colIndexToA1(totalCols - 1)}`;
      return [{
        blockRow: 0,
        blockCol: 0,
        startRow: 0,
        endRow: totalRows - 1,
        startCol: 0,
        endCol: totalCols - 1,
        colRangeText,
      }];
    }
    return [];
  }

  const rects = tracked?.hasSheetRecord
    ? (tracked.coveredRects || [])
    : (meta.isActiveSheet ? (tracked?.unattributedOpenDocRects || []) : []);

  const missing = [];
  if (rects.length === 0) {
    if (dcsAvailable) {
      if (dcsIsLoaded === true && !dcsIsFetching) return [];
    } else if (!tracked?.hasAnyRecord) {
      return [];
    }
    for (let br = 0; br < rowBlocks; br++) {
      const r0 = br * blockHeight;
      const r1 = Math.min(totalRows - 1, r0 + blockHeight - 1);
      for (let bc = 0; bc < colBlocks; bc++) {
        const c0 = bc * blockWidth;
        const c1 = Math.min(totalCols - 1, c0 + blockWidth - 1);
        missing.push({
          blockRow: br,
          blockCol: bc,
          startRow: r0,
          endRow: r1,
          startCol: c0,
          endCol: c1,
          colRangeText: c0 === c1 ? colIndexToA1(c0) : `${colIndexToA1(c0)}–${colIndexToA1(c1)}`,
        });
      }
    }
    return missing;
  }

  for (let br = 0; br < rowBlocks; br++) {
    const r0 = br * blockHeight;
    const r1 = Math.min(totalRows - 1, r0 + blockHeight - 1);
    for (let bc = 0; bc < colBlocks; bc++) {
      const c0 = bc * blockWidth;
      const c1 = Math.min(totalCols - 1, c0 + blockWidth - 1);
      if (!isRectSetCoveringBlock(rects, r0, r1, c0, c1)) {
        missing.push({
          blockRow: br,
          blockCol: bc,
          startRow: r0,
          endRow: r1,
          startCol: c0,
          endCol: c1,
          colRangeText: c0 === c1 ? colIndexToA1(c0) : `${colIndexToA1(c0)}–${colIndexToA1(c1)}`,
        });
      }
    }
  }
  return missing;
}

function mergeContiguousRanges(pairs) {
  if (!pairs.length) return [];
  const sorted = pairs.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [sorted[0].slice()];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const [start, end] = sorted[i];
    if (start <= prev[1] + 1) {
      if (end > prev[1]) prev[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

function formatMissingBlockMessage(missingBlocks, totalRows = 0, totalCols = 0) {
  if (!Array.isArray(missingBlocks) || missingBlocks.length === 0) {
    return {
      missingColumnsText: '',
      missingRowsText: '',
      message: '表格尚未加载完整，请稍后重试核对',
    };
  }
  const colRanges = mergeContiguousRanges(missingBlocks.map(b => [b.startCol, b.endCol]));
  const rowRanges = mergeContiguousRanges(missingBlocks.map(b => [b.startRow, b.endRow]));
  const missingColumnsText = colRanges
    .map(([s, e]) => (s === e ? colIndexToA1(s) : `${colIndexToA1(s)}–${colIndexToA1(e)}`))
    .join('、');
  const missingRowsText = rowRanges
    .map(([s, e]) => (s === e ? `${s + 1}` : `${s + 1}–${e + 1}`))
    .join('、');
  const allColsMissing = colRanges.length === 1 && colRanges[0][0] === 0 && totalCols > 0 && colRanges[0][1] >= totalCols - 1;
  const allRowsMissing = rowRanges.length === 1 && rowRanges[0][0] === 0 && totalRows > 0 && rowRanges[0][1] >= totalRows - 1;

  let message;
  if (allColsMissing && !allRowsMissing && missingRowsText) {
    message = `表格尚未加载完整（缺少第 ${missingRowsText} 行），请稍后重试核对`;
  } else if (!allRowsMissing && missingRowsText && !allColsMissing) {
    message = `表格尚未加载完整（缺少第 ${missingColumnsText} 列），请稍后重试核对`;
  } else {
    message = `表格尚未加载完整（缺少第 ${missingColumnsText} 列），请稍后重试核对`;
  }
  return { missingColumnsText, missingRowsText, message };
}

function captureScrollStatePage() {
  const view = window.SpreadsheetApp?.view;
  const areaData = view?.canvas?.areaData;
  const colOffset = areaData?.col?.flow?.offsetSize;
  const rowOffset = areaData?.row?.flow?.offsetSize;
  let scrollLeft = null;
  let scrollTop = null;
  try {
    const l = view?.getScrollLeft?.();
    if (Number.isFinite(l)) scrollLeft = l;
  } catch {}
  try {
    const t = view?.getScrollTop?.();
    if (Number.isFinite(t)) scrollTop = t;
  } catch {}
  return {
    colOffset: Number.isFinite(colOffset) ? colOffset : null,
    rowOffset: Number.isFinite(rowOffset) ? rowOffset : null,
    scrollLeft,
    scrollTop,
  };
}

function triggerBlockLoadPage(args = {}) {
  const { sheetId, startRow = 0, startCol = 0, tryDataCenterLoad = true } = args;
  const app = window.SpreadsheetApp;
  const w = app?.workbook;
  const view = app?.view;
  const capSel = () => {
    const active = w?.activeSheet;
    const ac = view?.getActiveCell?.();
    const rs = view?.getSelectionRanges?.();
    return JSON.stringify({
      activeSheetId: active?.getSheetId?.() ?? null,
      ac: ac && Number.isInteger(ac.rowIndex) && Number.isInteger(ac.colIndex) ? [ac.rowIndex, ac.colIndex] : null,
      rs: Array.isArray(rs) ? rs.map(r => [r?.sheetId ?? null, r?.startRowIndex ?? null, r?.endRowIndex ?? null, r?.startColIndex ?? null, r?.endColIndex ?? null]) : [],
    });
  };

  const selBefore = capSel();
  const dcs = app?.dataCenterService;
  if (
    tryDataCenterLoad &&
    sheetId &&
    typeof dcs?.loadSheetData === 'function' &&
    !dcs.getIsLoaded?.(sheetId) &&
    !dcs.getIsFetching?.(sheetId)
  ) {
    try {
      Promise.resolve(dcs.loadSheetData(sheetId)).catch(() => {});
      return {
        triggered: true,
        method: 'dataCenterService.loadSheetData',
        didScroll: false,
        selectionUnchanged: selBefore === capSel(),
      };
    } catch {}
  }

  const active = w?.activeSheet;
  if (active && (!sheetId || active.getSheetId?.() === sheetId)) {
    let targetX = 0;
    for (let c = 0; c < startCol; c++) {
      const cw = typeof active.getColWidthWithDefault === 'function' ? active.getColWidthWithDefault(c) : 80;
      targetX += Number.isFinite(cw) && cw > 0 ? cw : 80;
    }
    let targetY = 0;
    for (let r = 0; r < startRow; r++) {
      const rh = typeof active.getRowHeightWithDefault === 'function' ? active.getRowHeightWithDefault(r) : 24;
      targetY += Number.isFinite(rh) && rh > 0 ? rh : 24;
    }

    const scrollApi = view?.canvas?.scrollApi;
    const areaData = view?.canvas?.areaData;
    if (typeof scrollApi?.scrollByPixel === 'function') {
      const curX = Number.isFinite(areaData?.col?.flow?.offsetSize) ? areaData.col.flow.offsetSize : 0;
      const curY = Number.isFinite(areaData?.row?.flow?.offsetSize) ? areaData.row.flow.offsetSize : 0;
      const diffX = targetX - curX;
      const diffY = targetY - curY;
      if (diffX !== 0 || diffY !== 0) {
        scrollApi.scrollByPixel({ areaX: 'flow', diffX, areaY: 'flow', diffY });
        return {
          triggered: true,
          method: 'scrollApi.scrollByPixel',
          didScroll: true,
          selectionUnchanged: selBefore === capSel(),
        };
      }
    } else if (typeof view?.scrollTo === 'function') {
      view.scrollTo(targetX, targetY);
      return {
        triggered: true,
        method: 'view.scrollTo',
        didScroll: true,
        selectionUnchanged: selBefore === capSel(),
      };
    } else if (typeof view?.setScrollLeft === 'function' || typeof view?.setScrollTop === 'function') {
      view.setScrollLeft?.(targetX);
      view.setScrollTop?.(targetY);
      return {
        triggered: true,
        method: 'view.setScroll',
        didScroll: true,
        selectionUnchanged: selBefore === capSel(),
      };
    }
  }

  return {
    triggered: false,
    method: null,
    didScroll: false,
    selectionUnchanged: selBefore === capSel(),
  };
}

function restoreScrollStatePage(saved = {}) {
  const app = window.SpreadsheetApp;
  const w = app?.workbook;
  const view = app?.view;
  const capSel = () => {
    const active = w?.activeSheet;
    const ac = view?.getActiveCell?.();
    const rs = view?.getSelectionRanges?.();
    return JSON.stringify({
      activeSheetId: active?.getSheetId?.() ?? null,
      ac: ac && Number.isInteger(ac.rowIndex) && Number.isInteger(ac.colIndex) ? [ac.rowIndex, ac.colIndex] : null,
      rs: Array.isArray(rs) ? rs.map(r => [r?.sheetId ?? null, r?.startRowIndex ?? null, r?.endRowIndex ?? null, r?.startColIndex ?? null, r?.endColIndex ?? null]) : [],
    });
  };
  const selBefore = capSel();
  const scrollApi = view?.canvas?.scrollApi;
  const areaData = view?.canvas?.areaData;
  if (typeof scrollApi?.scrollByPixel === 'function' && (saved.colOffset !== null || saved.rowOffset !== null)) {
    const curX = Number.isFinite(areaData?.col?.flow?.offsetSize) ? areaData.col.flow.offsetSize : 0;
    const curY = Number.isFinite(areaData?.row?.flow?.offsetSize) ? areaData.row.flow.offsetSize : 0;
    const diffX = Number.isFinite(saved.colOffset) ? saved.colOffset - curX : 0;
    const diffY = Number.isFinite(saved.rowOffset) ? saved.rowOffset - curY : 0;
    if (diffX !== 0 || diffY !== 0) {
      scrollApi.scrollByPixel({ areaX: 'flow', diffX, areaY: 'flow', diffY });
    }
  } else if (typeof view?.scrollTo === 'function' && (saved.scrollLeft !== null || saved.scrollTop !== null)) {
    view.scrollTo(saved.scrollLeft ?? 0, saved.scrollTop ?? 0);
  } else if (typeof view?.setScrollLeft === 'function' || typeof view?.setScrollTop === 'function') {
    if (saved.scrollLeft !== null) view.setScrollLeft?.(saved.scrollLeft);
    if (saved.scrollTop !== null) view.setScrollTop?.(saved.scrollTop);
  }
  return {
    restored: true,
    selectionUnchanged: selBefore === capSel(),
  };
}

async function readSheetSnapshot(page, config, options = {}) {
  const targetIdentity = documentIdentity(config?.documentUrl);
  if (!targetIdentity) throw Object.assign(Error('目标文档链接无效。'), { code: 'InvalidDocumentUrl' });
  const timeoutMs = Math.min(15000, Math.max(50, options.timeoutMs ?? (config?.timeout ? config.timeout * 1000 : 12000)));
  const checkAlive = typeof options.checkAlive === 'function' ? options.checkAlive : null;
  const chunkTracker = options.chunkTracker ?? null;
  const maxTriggerAttempts = Number.isInteger(options.maxTriggerAttempts) && options.maxTriggerAttempts >= 0 ? options.maxTriggerAttempts : 6;
  const triggerIntervalMs = Number.isInteger(options.triggerIntervalMs) && options.triggerIntervalMs >= 0 ? options.triggerIntervalMs : 1200;
  const postTriggerGraceMs = Number.isInteger(options.postTriggerGraceMs) && options.postTriggerGraceMs >= 0 ? options.postTriggerGraceMs : 400;
  const postFinishFlushMs = Number.isInteger(options.postFinishFlushMs) && options.postFinishFlushMs >= 0 ? options.postFinishFlushMs : 50;
  const started = Date.now();
  const deadline = started + timeoutMs;
  let last = null;
  let lastIncomplete = null;
  let activeFrame = null;
  let savedScroll = null;
  let didScroll = false;
  let triedDcsLoad = false;
  let triggerAttempts = 0;
  let lastTriggerAt = 0;
  let didPostFinishFlush = false;

  const evalArgs = {
    sheetId: options.sheetId ?? null,
    sheetName: options.sheetName ?? null,
    minRow: options.minRow,
    minCol: options.minCol,
    maxRows: options.maxRows,
    maxCols: options.maxCols,
    includeCellDetails: options.includeCellDetails === true,
  };

  try {
    do {
      if (checkAlive) await checkAlive();
      if (!page || page.isClosed?.()) {
        throw Object.assign(Error('浏览器页面已关闭。'), { code: 'PageClosed' });
      }
      let sawTransientFrameError = false;
      if (documentIdentity(page.url()) === targetIdentity) {
        const frames = resolveDocumentFrames(page, targetIdentity);
        const evaluations = [];
        for (const candidate of frames) {
          try {
            const res = await candidate.evaluate(readGridPage, evalArgs);
            if (res && (res.ok || res.code !== 'PageInitializing' || frames.length === 1)) {
              evaluations.push({ frame: candidate, res });
            }
          } catch (error) {
            if (checkAlive) await checkAlive();
            if (page.isClosed?.()) {
              throw Object.assign(Error('浏览器页面已关闭。'), { code: 'PageClosed' });
            }
            if (isTransientFrameError(error)) {
              sawTransientFrameError = true;
              last = { ready: false, ok: false, code: 'FrameDetached', reason: error.message };
              break;
            }
            last = { ready: false, ok: false, code: 'FrameEvaluationError', reason: error.message };
          }
        }
        if (!sawTransientFrameError) {
          if (evaluations.length === 1) {
            activeFrame = evaluations[0].frame;
            let res = evaluations[0].res;
            if (res.selectionUnchanged === false) {
              throw Object.assign(Error('只读快照读取期间选区意外发生变化。'), { code: 'SelectionMutatedDuringRead' });
            }
            if (res.ready) {
              if (!res.ok) {
                throw Object.assign(Error('无法读取目标工作表快照：' + (res.code || 'Unknown')), {
                  code: res.code || 'SnapshotFailed',
                  sheetNames: res.sheetNames || [],
                });
              }

              const meta = res.chunkMeta || {};
              const sheetId = meta.sheetId ?? res.snapshot?.sheetId;
              const tracked = typeof chunkTracker?.snapshot === 'function' ? chunkTracker.snapshot(sheetId) : null;
              const missingBlocks = computeMissingBlocks(meta, tracked);
              const sheetInFlight = tracked?.sheetInFlightCount ?? 0;
              const complete =
                missingBlocks.length === 0 &&
                sheetInFlight === 0 &&
                (!meta.dcsAvailable || (meta.dcsIsLoaded !== false && !meta.dcsIsFetching));

              if (complete) {
                if (!meta.dcsAvailable && tracked?.lastActivityAt > 0 && postFinishFlushMs > 0 && (Date.now() - tracked.lastActivityAt) < postFinishFlushMs && !didPostFinishFlush) {
                  didPostFinishFlush = true;
                  await new Promise(resolve => setTimeout(resolve, postFinishFlushMs));
                  const flushed = await activeFrame.evaluate(readGridPage, evalArgs);
                  if (flushed?.selectionUnchanged === false) {
                    throw Object.assign(Error('只读快照读取期间选区意外发生变化。'), { code: 'SelectionMutatedDuringRead' });
                  }
                  if (flushed?.ready && flushed?.ok) {
                    res = flushed;
                  }
                }
                if (didScroll && savedScroll && activeFrame) {
                  const restoreRes = await activeFrame.evaluate(restoreScrollStatePage, savedScroll);
                  didScroll = false;
                  if (restoreRes?.selectionUnchanged === false) {
                    throw Object.assign(Error('只读快照读取期间选区意外发生变化。'), { code: 'SelectionMutatedDuringRead' });
                  }
                }
                return { snapshot: res.snapshot, selection: res.selection, elapsedMs: Date.now() - started };
              }

              lastIncomplete = { meta, missingBlocks };
              last = { ready: false, ok: false, code: 'ChunksLoading' };

              const isIdle = sheetInFlight === 0 && meta.dcsIsFetching !== true;
              const now = Date.now();
              if (isIdle && missingBlocks.length > 0 || (isIdle && meta.dcsAvailable && meta.dcsIsLoaded === false)) {
                if (triggerAttempts < maxTriggerAttempts && (lastTriggerAt === 0 || now - lastTriggerAt >= triggerIntervalMs)) {
                  if (!savedScroll) {
                    savedScroll = await activeFrame.evaluate(captureScrollStatePage);
                  }
                  const targetBlock = missingBlocks.length > 0
                    ? missingBlocks[triggerAttempts % missingBlocks.length]
                    : { startRow: 0, startCol: 0 };
                  const triggerRes = await activeFrame.evaluate(triggerBlockLoadPage, {
                    sheetId,
                    startRow: targetBlock.startRow,
                    startCol: targetBlock.startCol,
                    tryDataCenterLoad: !triedDcsLoad,
                  });
                  if (triggerRes?.selectionUnchanged === false) {
                    throw Object.assign(Error('只读快照读取期间选区意外发生变化。'), { code: 'SelectionMutatedDuringRead' });
                  }
                  if (triggerRes?.method === 'dataCenterService.loadSheetData') {
                    triedDcsLoad = true;
                  }
                  if (triggerRes?.didScroll) {
                    didScroll = true;
                  }
                  triggerAttempts += 1;
                  lastTriggerAt = now;
                } else if (triggerAttempts >= maxTriggerAttempts && now - lastTriggerAt >= postTriggerGraceMs) {
                  break;
                }
              }
            } else {
              last = res;
            }
          } else if (evaluations.length > 1) {
            last = { ready: false, ok: false, code: 'AmbiguousDocumentFrame' };
          }
        }
      }
      if (checkAlive) await checkAlive();
      const wait = Math.min(sawTransientFrameError ? 40 : 100, Math.max(0, deadline - Date.now()));
      if (wait <= 0) break;
      await new Promise(resolve => setTimeout(resolve, wait));
    } while (Date.now() < deadline);
  } finally {
    if (didScroll && savedScroll && activeFrame && !page?.isClosed?.()) {
      try {
        await activeFrame.evaluate(restoreScrollStatePage, savedScroll);
      } catch {}
      didScroll = false;
    }
  }

  if (lastIncomplete) {
    const { meta, missingBlocks } = lastIncomplete;
    const formatted = formatMissingBlockMessage(missingBlocks, meta.totalRows, meta.totalCols);
    throw Object.assign(Error(formatted.message), {
      code: 'SnapshotIncomplete',
      sheetId: meta.sheetId ?? null,
      sheetName: meta.sheetName ?? options.sheetName ?? null,
      totalRows: meta.totalRows ?? null,
      totalCols: meta.totalCols ?? null,
      missingBlocks,
      missingColumnsText: formatted.missingColumnsText,
      missingRowsText: formatted.missingRowsText,
    });
  }

  throw Object.assign(Error('等待工作表只读快照就绪超时。'), {
    code: last?.code || 'SnapshotInitializationTimeout',
    reason: last?.reason ?? null,
    sheetName: last?.sheetName ?? options.sheetName ?? null,
    sheetNames: last?.sheetNames || [],
  });
}

// Replaces numeric business values (excluding pure 1..31 sequential day header rows/cols) with deterministic synthetic numbers
// so exported real-structure fixtures never retain production figures or internal sheet IDs.
function anonymizeSnapshot(snapshot, { seed = 20261203 } = {}) {
  let state = (seed >>> 0) || 1;
  const nextRand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };

  const isSequentialDayRow = row => {
    const nums = row
      .map(v => (/^\s*([1-9]|[12]\d|3[01])\s*$/.exec(v)?.[1]))
      .filter(Boolean)
      .map(Number);
    let streak = 1;
    for (let i = 1; i < nums.length; i++) {
      if (nums[i] === nums[i - 1] + 1) {
        streak++;
        if (streak >= 3) return true;
      } else if (nums[i] !== nums[i - 1]) {
        streak = 1;
      }
    }
    return false;
  };

  const numericPattern = /^(\s*[+-]?)(\d+)(?:\.(\d+))?(%?\s*)$/;
  const cells = snapshot.cells.map(row => {
    const keepDayNumbers = isSequentialDayRow(row);
    return row.map(text => {
      const match = numericPattern.exec(text);
      if (!match) return text;
      const [, prefix, intPart, fracPart, suffix] = match;
      const numVal = Number(intPart + (fracPart ? '.' + fracPart : ''));
      if (keepDayNumbers && !fracPart && !suffix.includes('%') && numVal >= 1 && numVal <= 31) {
        return text;
      }
      const digits = Math.max(1, intPart.length);
      const minInt = digits === 1 ? 1 : 10 ** (digits - 1);
      const maxInt = 10 ** digits - 1;
      const syntheticInt = String(Math.floor(minInt + nextRand() * (maxInt - minInt + 1)));
      if (!fracPart) return `${prefix}${syntheticInt}${suffix}`;
      let syntheticFrac = '';
      for (let i = 0; i < fracPart.length; i++) {
        const d = i === fracPart.length - 1 ? Math.floor(1 + nextRand() * 9) : Math.floor(nextRand() * 10);
        syntheticFrac += String(d);
      }
      return `${prefix}${syntheticInt}.${syntheticFrac}${suffix}`;
    });
  });

  return {
    ...snapshot,
    sheetId: 'synthetic-sheet',
    cells,
  };
}

module.exports = {
  readGridPage,
  readSheetSnapshot,
  colIndexToA1,
  computeMissingBlocks,
  formatMissingBlockMessage,
  mergeAt,
  effectiveCell,
  effectiveText,
  effectiveCellDetails,
  anonymizeSnapshot,
  documentIdentity,
};
