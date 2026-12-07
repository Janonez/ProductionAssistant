'use strict';

const {
  documentIdentity,
  isTransientFrameError,
  resolveDocumentFrames,
} = require('./frame-guard.cjs');

// Runs inside the document frame. Strictly read-only: no DOM edits, no focus/selection mutations, no network calls.
function readGridPage(options = {}) {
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
    const cleaned = rawText.replace(/[\u200B-\u200D\uFEFF]/g, '');
    return /^\s*$/.test(cleaned) ? '' : cleaned;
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

  for (let r = 0; r <= scanMaxRow; r++) {
    const rowValues = new Array(scanMaxCol + 1);
    for (let c = 0; c <= scanMaxCol; c++) {
      // Pass isIgnoreCustomSheetView: true so custom filter views never remap underlying row indices.
      const cell = targetSheet.getCellDataAtPosition(r, c, { isIgnoreCustomSheetView: true });
      if (cell?.getPivotTableRef?.()) hasPivotTable = true;
      const mergeRef = cell?.getMergeReference?.();
      if (mergeRef) recordMerge(mergeRef);
      const text = cellDisplayText(cell);
      rowValues[c] = text;
      if (text !== '') {
        if (r > actualLastRow) actualLastRow = r;
        if (c > actualLastCol) actualLastCol = c;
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
        rowValues[c] = cellDisplayText(cell);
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

  const selectionAfter = captureSelection();
  return {
    ready: true,
    ok: true,
    selection: selectionAfter,
    selectionUnchanged: JSON.stringify(selectionBefore) === JSON.stringify(selectionAfter),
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

async function readSheetSnapshot(page, config, options = {}) {
  const targetIdentity = documentIdentity(config?.documentUrl);
  if (!targetIdentity) throw Object.assign(Error('目标文档链接无效。'), { code: 'InvalidDocumentUrl' });
  const timeoutMs = Math.min(10000, Math.max(50, options.timeoutMs ?? (config?.timeout ? config.timeout * 1000 : 6000)));
  const checkAlive = typeof options.checkAlive === 'function' ? options.checkAlive : null;
  const started = Date.now();
  const deadline = started + timeoutMs;
  let last = null;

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
          const res = await candidate.evaluate(readGridPage, {
            sheetId: options.sheetId ?? null,
            sheetName: options.sheetName ?? null,
            minRow: options.minRow,
            minCol: options.minCol,
            maxRows: options.maxRows,
            maxCols: options.maxCols,
          });
          if (res && (res.ok || res.code !== 'PageInitializing' || frames.length === 1)) {
            evaluations.push(res);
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
          const res = evaluations[0];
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
            return { snapshot: res.snapshot, selection: res.selection, elapsedMs: Date.now() - started };
          }
          last = res;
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
  mergeAt,
  effectiveCell,
  effectiveText,
  anonymizeSnapshot,
  documentIdentity,
};
