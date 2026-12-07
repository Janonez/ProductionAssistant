'use strict';

const crypto = require('node:crypto');
const core = require('./core.js');
const site = require('./site-adapter.cjs');
const gridSnapshot = require('./grid-snapshot.cjs');
const positionEngine = require('./position-engine.cjs');
const frameGuard = require('./frame-guard.cjs');

const DEFAULT_AUTO_ADVANCE_MS = 1000;
const DEFAULT_TICK_INTERVAL_MS = 120;
const HIGHLIGHT_COLORS = Object.freeze([
  '#C2703D',
  '#2563EB',
  '#059669',
  '#7C3AED',
  '#D97706',
  '#0891B2',
]);

function beijingToday(now = Date.now()) {
  const ts = Number(now);
  if (!Number.isFinite(ts)) throw Error('当前时间无效。');
  return new Date(ts + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function addDaysIso(isoDate, delta) {
  core.dateParts(isoDate);
  if (!Number.isInteger(delta)) throw Error('日期偏移天数必须为整数。');
  const ms = Date.parse(`${isoDate}T00:00:00Z`) + delta * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

function daysBetweenIso(isoA, isoB) {
  core.dateParts(isoA);
  core.dateParts(isoB);
  const a = Date.parse(`${isoA}T00:00:00Z`);
  const b = Date.parse(`${isoB}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

function nextMonthFirstDay(isoDate) {
  const { year, month } = core.dateParts(isoDate);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-01`;
}

function monthDates(isoDate) {
  const { year, month } = core.dateParts(isoDate);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const prefix = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-`;
  const dates = [];
  for (let d = 1; d <= daysInMonth; d++) {
    dates.push(`${prefix}${String(d).padStart(2, '0')}`);
  }
  return dates;
}

function summarizeRange(entries, allMonthDates, axis = 'columns', fallbackStep = 1) {
  const totalDaysInMonth = Array.isArray(allMonthDates) ? allMonthDates.length : entries.length;
  if (!Array.isArray(entries) || entries.length === 0) {
    return {
      matchedDays: 0,
      totalDaysInMonth,
      firstDate: null,
      lastDate: null,
      firstAddress: null,
      lastAddress: null,
      spacingText: '未识别到日期',
      missingDates: Array.isArray(allMonthDates) ? allMonthDates.slice() : [],
    };
  }

  const matchedSet = new Set(entries.map(e => e.date));
  const missingDates = Array.isArray(allMonthDates) ? allMonthDates.filter(d => !matchedSet.has(d)) : [];

  const rowSteps = [];
  const colSteps = [];
  let hasNonMonotonic = false;
  for (let i = 1; i < entries.length; i++) {
    const prev = entries[i - 1];
    const curr = entries[i];
    if (daysBetweenIso(prev.date, curr.date) !== 1) continue;
    const dr = curr.row - prev.row;
    const dc = curr.col - prev.col;
    rowSteps.push(dr);
    colSteps.push(dc);
    if (dr < 0 || dc < 0 || (dr > 0 && dc > 0) || (dr === 0 && dc === 0)) {
      hasNonMonotonic = true;
    }
  }

  let spacingText;
  if (hasNonMonotonic) {
    spacingText = '按日期表头定位';
  } else if (rowSteps.length > 0) {
    const allRight = rowSteps.every(dr => dr === 0) && colSteps.every(dc => dc > 0);
    const allDown = colSteps.every(dc => dc === 0) && rowSteps.every(dr => dr > 0);
    if (allRight) {
      const uniqueDc = [...new Set(colSteps)];
      spacingText = uniqueDc.length === 1
        ? (uniqueDc[0] === 1 ? '逐列相邻' : `每隔 ${uniqueDc[0] - 1} 列`)
        : '按日期表头定位（含不规则间隔）';
    } else if (allDown) {
      const uniqueDr = [...new Set(rowSteps)];
      spacingText = uniqueDr.length === 1
        ? (uniqueDr[0] === 1 ? '逐行相邻' : `每隔 ${uniqueDr[0] - 1} 行`)
        : '按日期表头定位（含不规则间隔）';
    } else {
      spacingText = '按日期表头定位（含不规则间隔）';
    }
  } else {
    const step = Number.isInteger(fallbackStep) && fallbackStep >= 1 ? fallbackStep : 1;
    spacingText = axis === 'rows'
      ? (step === 1 ? '逐行相邻' : `每隔 ${step - 1} 行`)
      : (step === 1 ? '逐列相邻' : `每隔 ${step - 1} 列`);
  }

  return {
    matchedDays: entries.length,
    totalDaysInMonth,
    firstDate: entries[0].date,
    lastDate: entries[entries.length - 1].date,
    firstAddress: entries[0].address,
    lastAddress: entries[entries.length - 1].address,
    spacingText,
    missingDates,
  };
}

function findCurrentMonthSheet(sheetNames, todayIso) {
  if (!Array.isArray(sheetNames) || sheetNames.length === 0) return null;
  const { year, month } = core.dateParts(todayIso);
  const matches = sheetNames.filter(name => {
    if (typeof name !== 'string' || !name.trim()) return false;
    const parsed = positionEngine.parseSheetDate(name);
    return parsed.mode === 'monthly' && parsed.year === year && parsed.month === month;
  });
  return matches.length === 1 ? matches[0] : null;
}

function normalizePoint(point) {
  if (!point || typeof point !== 'object') return null;
  let row = point.row;
  let col = point.col;
  if ((!Number.isInteger(row) || !Number.isInteger(col)) && typeof point.address === 'string') {
    try {
      ({ row, col } = positionEngine.fromA1(point.address.trim().toUpperCase()));
    } catch {
      return null;
    }
  }
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0 || row >= 1048576 || col >= 16384) {
    return null;
  }
  return {
    sheet: typeof point.sheet === 'string' ? point.sheet : '',
    row,
    col,
    address: positionEngine.toA1(row, col),
    date: typeof point.date === 'string' ? point.date : null,
  };
}

function inferFixedPosition(firstPoint, secondPoint, now = Date.now()) {
  const a = normalizePoint(firstPoint);
  const b = normalizePoint(secondPoint);
  if (!a || !b || !a.sheet || !b.sheet) {
    return { ok: false, code: 'CoordinateOutOfBounds', message: '单元格位置无效，请重新点击。' };
  }
  if (a.sheet !== b.sheet) {
    return { ok: false, code: 'InvalidFixedStep', message: '两次点击必须在同一张工作表内，请重新点击明天的格子。' };
  }
  const dr = b.row - a.row;
  const dc = b.col - a.col;
  const isRight = dr === 0 && dc > 0;
  const isDown = dc === 0 && dr > 0;
  if (!isRight && !isDown) {
    return {
      ok: false,
      code: 'InvalidFixedStep',
      message: '请在同一工作表里点击向右或向下排列的明天格子（不能斜向、向左或向上）。',
    };
  }
  const direction = isRight ? 'right' : 'down';
  const step = isRight ? dc : dr;
  const firstDate = a.date && /^\d{4}-\d{2}-\d{2}$/.test(a.date) ? a.date : beijingToday(now);
  const secondDate = addDaysIso(firstDate, 1);

  const preview = [];
  for (let i = 1; i <= 3; i++) {
    const r = b.row + (direction === 'down' ? step * i : 0);
    const c = b.col + (direction === 'right' ? step * i : 0);
    if (r < 0 || r >= 1048576 || c < 0 || c >= 16384) {
      return {
        ok: false,
        code: 'CoordinateOutOfBounds',
        message: '按固定间隔推算后续日期超出表格范围，请重新点击。',
      };
    }
    preview.push({
      date: addDaysIso(secondDate, i),
      cell: positionEngine.toA1(r, c),
    });
  }

  const directionText = direction === 'right' ? `每天向右移 ${step} 列` : `每天向下移 ${step} 行`;
  return {
    ok: true,
    position: {
      status: 'configured',
      mode: 'fixed',
      sheet: a.sheet,
      first: { date: firstDate, cell: a.address },
      second: { date: secondDate, cell: b.address },
      direction,
      step,
      preview,
    },
    summary: `按固定间隔定位（${directionText}）`,
  };
}

function locateFixedPosition(position, targetDate, sheetNames = []) {
  if (
    !position ||
    typeof position !== 'object' ||
    !position.first ||
    typeof position.first.date !== 'string' ||
    typeof position.first.cell !== 'string' ||
    (position.direction !== 'right' && position.direction !== 'down') ||
    !Number.isInteger(position.step) ||
    position.step < 1 ||
    typeof position.sheet !== 'string' ||
    !position.sheet.trim()
  ) {
    return {
      ok: false,
      code: positionEngine.ERROR_CODES.IdentityMismatch,
      message: '固定间隔位置配置无效，请重新录制。',
    };
  }

  try {
    core.dateParts(targetDate);
    core.dateParts(position.first.date);
  } catch {
    return {
      ok: false,
      code: positionEngine.ERROR_CODES.DateNotFound,
      message: positionEngine.formatPositionError(positionEngine.ERROR_CODES.DateNotFound, { date: targetDate }),
    };
  }

  let base;
  try {
    base = positionEngine.fromA1(position.first.cell.trim().toUpperCase());
  } catch {
    return {
      ok: false,
      code: positionEngine.ERROR_CODES.CoordinateOutOfBounds,
      message: positionEngine.formatPositionError(positionEngine.ERROR_CODES.CoordinateOutOfBounds),
    };
  }

  const sheetSpec = positionEngine.buildSheetTemplate(position.sheet, sheetNames);
  const sheetRes = positionEngine.resolveSheetName(sheetSpec, targetDate, sheetNames);
  if (!sheetRes.ok) return sheetRes;

  const days = daysBetweenIso(position.first.date, targetDate);
  const row = base.row + (position.direction === 'down' ? days * position.step : 0);
  const col = base.col + (position.direction === 'right' ? days * position.step : 0);
  if (row < 0 || row >= 1048576 || col < 0 || col >= 16384) {
    return {
      ok: false,
      code: positionEngine.ERROR_CODES.CoordinateOutOfBounds,
      message: positionEngine.formatPositionError(positionEngine.ERROR_CODES.CoordinateOutOfBounds),
    };
  }

  return {
    ok: true,
    sheet: sheetRes.sheetName,
    address: positionEngine.toA1(row, col),
    row,
    col,
  };
}

function extractIdentity(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.position?.mode === 'identity' && item.position?.identity) return item.position.identity;
  if (item.position?.identity && item.position?.mode !== 'fixed') return item.position.identity;
  if (item.identity) return item.identity;
  return null;
}

function findNearestSnapshotDate(snapshot, identities, todayIso) {
  if (!snapshot || !identities.length) return null;
  const accessorRes = positionEngine.createGridAccessor(snapshot);
  if (!accessorRes.ok) return null;
  const grid = accessorRes.grid;
  const { year, month } = core.dateParts(todayIso);
  const candidates = new Set();

  for (const id of identities) {
    const axis = id.axis === 'rows' ? 'rows' : 'columns';
    const expectedFamily = positionEngine.dateFormatFamily(id.date?.format);
    const lineCount = axis === 'columns' ? grid.rowCount : grid.colCount;
    for (let line = 0; line < lineCount; line++) {
      const parsedLine = positionEngine.parseDateLine(grid, axis, line, {
        year,
        month,
        allowBareDay: expectedFamily === 'd-bare',
      });
      if (!parsedLine || parsedLine.family !== expectedFamily) continue;
      for (const slot of parsedLine.slots) {
        if (slot.parsed?.date) candidates.add(slot.parsed.date);
      }
    }
  }

  if (candidates.size === 0) return null;
  const sorted = [...candidates].sort();
  let bestPast = null;
  let bestFuture = null;
  for (const d of sorted) {
    if (d <= todayIso) {
      bestPast = d;
    } else if (!bestFuture) {
      bestFuture = d;
    }
  }
  if (bestPast && bestFuture) {
    const pastDiff = Math.abs(daysBetweenIso(bestPast, todayIso));
    const futureDiff = Math.abs(daysBetweenIso(todayIso, bestFuture));
    return pastDiff <= futureDiff ? bestPast : bestFuture;
  }
  return bestPast || bestFuture;
}

function choosePreviewDate(items = [], sheetNames = [], activeSnapshot = null, explicitDate = null, now = Date.now()) {
  if (explicitDate !== undefined && explicitDate !== null && explicitDate !== '') {
    core.dateParts(explicitDate);
    return { date: explicitDate, reason: 'explicit' };
  }

  const today = beijingToday(now);
  const nextFirst = nextMonthFirstDay(today);
  const identityItems = (Array.isArray(items) ? items : []).map(extractIdentity).filter(Boolean);

  if (identityItems.length > 0 && Array.isArray(sheetNames) && sheetNames.length > 0) {
    let allNextExist = true;
    let anySheetDiffers = false;
    for (const id of identityItems) {
      const nextSheet = positionEngine.resolveSheetName(id.sheet, nextFirst, sheetNames);
      if (!nextSheet.ok) {
        allNextExist = false;
        break;
      }
      const todayExpected = positionEngine.renderSheetTemplate(id.sheet.template, today);
      if (nextSheet.sheetName !== todayExpected) {
        anySheetDiffers = true;
      }
    }
    if (allNextExist && anySheetDiffers) {
      return { date: nextFirst, reason: 'next-month' };
    }
  }

  if (activeSnapshot && identityItems.length > 0) {
    const matching = identityItems.filter(id => {
      try {
        return positionEngine.renderSheetTemplate(id.sheet.template, today) === activeSnapshot.sheetName;
      } catch {
        return false;
      }
    });
    if (matching.length > 0) {
      const results = matching.map(id => positionEngine.locate(activeSnapshot, id, today));
      const anyOk = results.some(r => r.ok);
      const allDateNotFound = results.every(r => !r.ok && r.code === positionEngine.ERROR_CODES.DateNotFound);
      if (!anyOk && allDateNotFound) {
        const nearest = findNearestSnapshotDate(activeSnapshot, matching, today);
        if (nearest) {
          return { date: nearest, reason: 'nearest-available' };
        }
      }
    }
  }

  return { date: today, reason: 'today' };
}

// ---------- Page-injected functions (strictly read-only on sheet content) ----------

function installRecorderPage({ token, bannerState }) {
  const GLOBAL_KEY = '__paPositionRecorderV1';
  const prev = window[GLOBAL_KEY];
  if (prev && typeof prev.cleanup === 'function') {
    prev.cleanup();
  }

  const state = {
    token,
    capturing: Boolean(bannerState?.capturing),
    actionSeq: 0,
    clickSeq: 0,
    actions: [],
    clicks: [],
    highlights: [],
    activeSheetName: '',
    pendingPointer: null,
    scrollSeq: 0,
    scrollTimer: null,
    clickTimer: null,
  };

  const banner = document.createElement('div');
  banner.dataset.paPositionRecorder = 'banner';
  banner.dataset.paToken = token;
  Object.assign(banner.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    right: '0',
    zIndex: '2147483647',
    background: '#292524',
    color: '#fafaf9',
    borderBottom: '2px solid #C2703D',
    padding: '10px 16px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    fontFamily: 'system-ui, -apple-system, "Microsoft YaHei", sans-serif',
    fontSize: '14px',
    lineHeight: '1.4',
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.28)',
    pointerEvents: 'auto',
  });

  const left = document.createElement('div');
  Object.assign(left.style, {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '10px',
    minWidth: '0',
    flex: '1 1 auto',
  });

  const stepEl = document.createElement('span');
  stepEl.dataset.paRole = 'step-text';
  stepEl.style.fontWeight = '600';

  const echoEl = document.createElement('span');
  echoEl.dataset.paRole = 'echo-text';
  Object.assign(echoEl.style, {
    padding: '2px 8px',
    borderRadius: '4px',
    fontSize: '13px',
    display: 'none',
  });

  left.append(stepEl, echoEl);

  const actionsEl = document.createElement('div');
  Object.assign(actionsEl.style, {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexShrink: '0',
  });

  const makeButton = (label, action) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.dataset.paAction = action;
    Object.assign(btn.style, {
      padding: '5px 12px',
      borderRadius: '6px',
      border: '1px solid rgba(255, 255, 255, 0.22)',
      background: 'rgba(255, 255, 255, 0.08)',
      color: '#fafaf9',
      cursor: 'pointer',
      fontSize: '13px',
      fontWeight: '500',
    });
    return btn;
  };

  const prevBtn = makeButton('上一步', 'prev');
  const skipBtn = makeButton('跳过', 'skip');
  const cancelBtn = makeButton('取消 (Esc)', 'cancel');
  actionsEl.append(prevBtn, skipBtn, cancelBtn);
  banner.append(left, actionsEl);

  const highlightLayer = document.createElement('div');
  highlightLayer.dataset.paPositionHighlights = '1';
  highlightLayer.dataset.paToken = token;
  Object.assign(highlightLayer.style, {
    position: 'fixed',
    inset: '0',
    pointerEvents: 'none',
    zIndex: '2147483645',
    overflow: 'hidden',
  });

  const chipPanel = document.createElement('div');
  chipPanel.dataset.paPositionHighlights = 'chips';
  chipPanel.dataset.paToken = token;
  Object.assign(chipPanel.style, {
    position: 'fixed',
    top: '56px',
    right: '16px',
    zIndex: '2147483646',
    pointerEvents: 'none',
    display: 'none',
    flexDirection: 'column',
    gap: '8px',
    minWidth: '280px',
    maxWidth: '420px',
    background: 'rgba(41, 37, 36, 0.94)',
    color: '#fafaf9',
    border: '1px solid #C2703D',
    borderRadius: '8px',
    padding: '10px 12px',
    fontFamily: 'system-ui, -apple-system, "Microsoft YaHei", sans-serif',
    fontSize: '12px',
    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.24)',
  });

  document.body.append(highlightLayer, chipPanel, banner);

  const applyBanner = next => {
    if (!next) return;
    state.capturing = Boolean(next.capturing);
    state.standalonePreview = Boolean(next.standalonePreview);
    stepEl.textContent = String(next.stepText || '');
    const echo = String(next.echoText || '');
    if (echo) {
      echoEl.style.display = 'inline-block';
      echoEl.textContent = echo;
      if (next.status === 'captured') {
        echoEl.style.background = 'rgba(34, 197, 94, 0.2)';
        echoEl.style.color = '#86efac';
        echoEl.style.border = '1px solid rgba(34, 197, 94, 0.45)';
      } else if (next.status === 'warning') {
        echoEl.style.background = 'rgba(239, 68, 68, 0.2)';
        echoEl.style.color = '#fca5a5';
        echoEl.style.border = '1px solid rgba(239, 68, 68, 0.45)';
      } else {
        echoEl.style.background = 'rgba(194, 112, 61, 0.22)';
        echoEl.style.color = '#fed7aa';
        echoEl.style.border = '1px solid rgba(194, 112, 61, 0.5)';
      }
    } else {
      echoEl.style.display = 'none';
      echoEl.textContent = '';
    }

    prevBtn.style.display = next.showPrev === false ? 'none' : 'inline-block';
    prevBtn.disabled = !next.canPrev;
    prevBtn.style.opacity = prevBtn.disabled ? '0.45' : '1';
    prevBtn.style.cursor = prevBtn.disabled ? 'not-allowed' : 'pointer';

    skipBtn.style.display = next.showSkip === false ? 'none' : 'inline-block';
    skipBtn.disabled = !next.canSkip;
    skipBtn.style.opacity = skipBtn.disabled ? '0.45' : '1';
    skipBtn.style.cursor = skipBtn.disabled ? 'not-allowed' : 'pointer';

    cancelBtn.textContent = next.cancelLabel || '取消 (Esc)';
  };

  const stopBannerEvent = e => {
    e.stopPropagation();
  };
  for (const evt of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
    banner.addEventListener(evt, stopBannerEvent, false);
  }
  banner.addEventListener('click', e => {
    e.stopPropagation();
    const btn = e.target?.closest?.('button[data-pa-action]');
    if (!btn || btn.disabled) return;
    if (state.standalonePreview && btn.dataset.paAction === 'cancel') {
      state.cleanup();
      return;
    }
    state.actions.push({ seq: ++state.actionSeq, action: btn.dataset.paAction });
  }, false);

  const readSelectionSnapshot = () => {
    const app = window.SpreadsheetApp;
    const active = app?.workbook?.activeSheet;
    const activeCell = app?.view?.getActiveCell?.();
    const ranges = app?.view?.getSelectionRanges?.();
    return {
      sheetId: active?.getSheetId?.() ?? null,
      sheetName: active?.getSheetName?.() ?? null,
      activeCell: activeCell && Number.isInteger(activeCell.rowIndex) && Number.isInteger(activeCell.colIndex)
        ? { row: activeCell.rowIndex, col: activeCell.colIndex }
        : null,
      ranges: Array.isArray(ranges) ? ranges : [],
      activeSheet: active || null,
    };
  };

  const findGridCanvas = () => {
    let best = null;
    let bestArea = 0;
    for (const canvas of document.querySelectorAll('canvas')) {
      if (typeof canvas.getBoundingClientRect !== 'function') continue;
      const r = canvas.getBoundingClientRect();
      if (r.width >= 200 && r.height >= 100 && r.width * r.height > bestArea) {
        best = canvas;
        bestArea = r.width * r.height;
      }
    }
    return best;
  };

  const readCanvasScrollOffset = () => {
    const view = window.SpreadsheetApp?.view;
    const areaData = view?.canvas?.areaData;
    const rowOffset = areaData?.row?.flow?.offsetSize;
    const colOffset = areaData?.col?.flow?.offsetSize;
    let scrollTop = null;
    let scrollLeft = null;
    try {
      const top = view?.getScrollTop?.();
      if (Number.isFinite(top)) scrollTop = top;
    } catch {}
    try {
      const left = view?.getScrollLeft?.();
      if (Number.isFinite(left)) scrollLeft = left;
    } catch {}
    return {
      rowOffset: Number.isFinite(rowOffset) ? rowOffset : null,
      colOffset: Number.isFinite(colOffset) ? colOffset : null,
      scrollTop,
      scrollLeft,
      winX: Number.isFinite(window.scrollX) ? window.scrollX : 0,
      winY: Number.isFinite(window.scrollY) ? window.scrollY : 0,
    };
  };

  const hasScrollChanged = (before, after) => {
    if (!before || !after) return false;
    return (
      before.rowOffset !== after.rowOffset ||
      before.colOffset !== after.colOffset ||
      before.scrollTop !== after.scrollTop ||
      before.scrollLeft !== after.scrollLeft ||
      before.winX !== after.winX ||
      before.winY !== after.winY
    );
  };

  const isNonGridUiTarget = (target, event) => {
    const el = target && target.nodeType === 1 ? target : target?.parentElement || null;
    if (!el || typeof el.closest !== 'function') return false;
    if (banner.contains(el) || highlightLayer.contains(el) || chipPanel.contains(el)) return true;
    if (
      el.closest(
        '[role="tab"],[role="tablist"],[role="toolbar"],[role="menubar"],[role="menu"],[role="scrollbar"],[role="slider"],[role="dialog"],[role="status"],.tab-bar-item,.sheets-bar,header,nav,footer,button,a,input,textarea,select'
      )
    ) {
      return true;
    }

    const hasPoint = Boolean(
      event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY) && (event.clientX !== 0 || event.clientY !== 0)
    );

    for (let node = el, depth = 0; node && depth < 6 && node !== document.body && node !== document.documentElement; node = node.parentElement, depth++) {
      if (node.getAttribute?.('role') === 'scrollbar' || node.getAttribute?.('data-role') === 'scrollbar') {
        return true;
      }
      const cls = typeof node.className === 'string' ? node.className : (node.className?.baseVal || '');
      const id = node.id || '';
      if (/scrollbar|scroll[-_]?(?:bar|track|thumb|rail|slider|arrow|btn|handle)/i.test(`${id} ${cls}`)) {
        return true;
      }
      if (hasPoint && typeof node.getBoundingClientRect === 'function') {
        const r = node.getBoundingClientRect();
        if (node.clientWidth > 0 && node.scrollHeight > node.clientHeight && event.clientX >= r.left + node.clientWidth && event.clientX <= r.right) {
          return true;
        }
        if (node.clientHeight > 0 && node.scrollWidth > node.clientWidth && event.clientY >= r.top + node.clientHeight && event.clientY <= r.bottom) {
          return true;
        }
      }
    }

    if (hasPoint) {
      const gridCanvas = findGridCanvas();
      if (gridCanvas) {
        const cr = gridCanvas.getBoundingClientRect();
        if (event.clientX < cr.left || event.clientX > cr.right || event.clientY < cr.top || event.clientY > cr.bottom) {
          return true;
        }
        if (el !== gridCanvas && !el.closest('td[data-row][data-col]')) {
          for (let node = el, depth = 0; node && depth < 3 && node !== document.body && node !== document.documentElement; node = node.parentElement, depth++) {
            if (typeof node.getBoundingClientRect !== 'function') continue;
            const r = node.getBoundingClientRect();
            if (
              (r.width > 0 && r.width <= 28 && r.height >= 40 && r.right >= cr.right - 24) ||
              (r.height > 0 && r.height <= 28 && r.width >= 40 && r.bottom >= cr.bottom - 24)
            ) {
              return true;
            }
          }
        }
      }
    }

    return false;
  };

  const onPointerDown = e => {
    if (!state.capturing || e.button !== 0 || isNonGridUiTarget(e.target, e)) {
      state.pendingPointer = null;
      return;
    }
    const sel = readSelectionSnapshot();
    state.pendingPointer = {
      sheetIdBefore: sel.sheetId,
      activeCellBefore: sel.activeCell ? { row: sel.activeCell.row, col: sel.activeCell.col } : null,
      scrollSeqBefore: state.scrollSeq,
      scrollBefore: readCanvasScrollOffset(),
      x: Number.isFinite(e.clientX) ? e.clientX : null,
      y: Number.isFinite(e.clientY) ? e.clientY : null,
      target: e.target,
      at: Date.now(),
    };
  };

  const onPointerUp = e => {
    if (!state.capturing || e.button !== 0) return;
    if (isNonGridUiTarget(e.target, e)) {
      state.pendingPointer = null;
      return;
    }
    const down = state.pendingPointer;
    state.pendingPointer = null;
    if (!down) return;
    const upX = Number.isFinite(e.clientX) ? e.clientX : null;
    const upY = Number.isFinite(e.clientY) ? e.clientY : null;
    const hasUpPoint = upX !== null && upY !== null && (upX !== 0 || upY !== 0);
    if (state.clickTimer) clearTimeout(state.clickTimer);
    state.clickTimer = setTimeout(() => {
      state.clickTimer = null;
      if (!state.capturing) return;
      if (state.scrollSeq !== down.scrollSeqBefore) return;
      if (hasScrollChanged(down.scrollBefore, readCanvasScrollOffset())) return;
      const sel = readSelectionSnapshot();
      if (!sel.activeCell || !sel.sheetId) return;
      if (down.sheetIdBefore && sel.sheetId !== down.sheetIdBefore) return;

      let multiCell = false;
      if (sel.ranges.length > 1) {
        multiCell = true;
      } else if (sel.ranges.length === 1) {
        const r = sel.ranges[0];
        if (
          r &&
          Number.isInteger(r.startRowIndex) &&
          Number.isInteger(r.endRowIndex) &&
          Number.isInteger(r.startColIndex) &&
          Number.isInteger(r.endColIndex) &&
          (r.startRowIndex !== r.endRowIndex || r.startColIndex !== r.endColIndex)
        ) {
          const cell = sel.activeSheet?.getCellDataAtPosition?.(r.startRowIndex, r.startColIndex, {
            isIgnoreCustomSheetView: true,
          });
          const mergeRef = cell?.getMergeReference?.();
          const isSingleMerge =
            mergeRef &&
            mergeRef.startRowIndex === r.startRowIndex &&
            mergeRef.endRowIndex === r.endRowIndex &&
            mergeRef.startColIndex === r.startColIndex &&
            mergeRef.endColIndex === r.endColIndex;
          if (!isSingleMerge) multiCell = true;
        }
      }

      if (!multiCell && down.x !== null && down.y !== null && upX !== null && upY !== null && Math.hypot(upX - down.x, upY - down.y) > 8) {
        return;
      }

      const selectionChanged =
        !down.activeCellBefore ||
        down.activeCellBefore.row !== sel.activeCell.row ||
        down.activeCellBefore.col !== sel.activeCell.col;

      if (!multiCell && !selectionChanged && hasUpPoint) {
        const gridCanvas = findGridCanvas();
        if (gridCanvas) {
          const cr = gridCanvas.getBoundingClientRect();
          if (upX >= cr.right - 20 || upY >= cr.bottom - 20) return;
        }
      }

      if (multiCell) {
        state.clicks.push({
          seq: ++state.clickSeq,
          multiCell: true,
          sheetId: sel.sheetId,
          sheetName: sel.sheetName,
          at: Date.now(),
        });
        return;
      }

      let row = sel.activeCell.row;
      let col = sel.activeCell.col;
      const cell = sel.activeSheet?.getCellDataAtPosition?.(row, col, { isIgnoreCustomSheetView: true });
      const mergeRef = cell?.getMergeReference?.();
      if (
        mergeRef &&
        Number.isInteger(mergeRef.startRowIndex) &&
        Number.isInteger(mergeRef.startColIndex)
      ) {
        row = mergeRef.startRowIndex;
        col = mergeRef.startColIndex;
      }

      state.clicks.push({
        seq: ++state.clickSeq,
        multiCell: false,
        sheetId: sel.sheetId,
        sheetName: sel.sheetName,
        row,
        col,
        at: Date.now(),
      });
    }, 50);
  };

  const onKeyDown = e => {
    if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      if (state.standalonePreview) {
        state.cleanup();
        return;
      }
      state.actions.push({ seq: ++state.actionSeq, action: 'cancel' });
    }
  };

  const resolveCellBox = item => {
    const app = window.SpreadsheetApp;
    const view = app?.view;
    const sheet = app?.workbook?.activeSheet;
    const row = item.row;
    const col = item.col;
    const endRow = Number.isInteger(item.endRow) ? item.endRow : row;
    const endCol = Number.isInteger(item.endCol) ? item.endCol : col;
    if (!Number.isInteger(row) || !Number.isInteger(col)) return null;

    // Level 1: Native View rect API if available
    if (typeof view?.getRangeRect === 'function') {
      try {
        const rect = view.getRangeRect({ startRowIndex: row, endRowIndex: endRow, startColIndex: col, endColIndex: endCol });
        if (rect && Number.isFinite(rect.left) && Number.isFinite(rect.top) && rect.width > 0 && rect.height > 0) {
          return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
        }
      } catch {}
    }
    if (typeof view?.getCellRect === 'function') {
      try {
        const rect = view.getCellRect(row, col);
        if (rect && Number.isFinite(rect.left) && Number.isFinite(rect.top) && rect.width > 0 && rect.height > 0) {
          return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
        }
      } catch {}
    }

    // Level 2: Tencent sheet canvas geometry
    const canvasObj = view?.canvas;
    const canvasEl = document.querySelector('canvas');
    const accessor = sheet?.getCurrentViewAccessor?.();
    if (canvasObj?.areaData && canvasEl && typeof accessor?.getColWidthWithDefault === 'function' && typeof accessor?.getRowHeightWithDefault === 'function') {
      try {
        const canvasRect = canvasEl.getBoundingClientRect();
        const scale = typeof canvasObj.scale === 'number' ? canvasObj.scale : (canvasObj.scale?.getScale?.() ?? 1);
        const headW = (canvasObj.headSize?.rowWidth ?? canvasObj.headSize?.width ?? 0) * scale;
        const headH = (canvasObj.headSize?.colHeight ?? canvasObj.headSize?.height ?? 0) * scale;
        const rowFrozenEnd = canvasObj.areaData.row?.frozen?.endIndex ?? -1;
        const colFrozenEnd = canvasObj.areaData.col?.frozen?.endIndex ?? -1;
        const rowScroll = canvasObj.areaData.row?.flow?.offsetSize ?? 0;
        const colScroll = canvasObj.areaData.col?.flow?.offsetSize ?? 0;

        let x = canvasRect.left + headW;
        for (let c = 0; c < col; c++) {
          if (sheet.isColHidden?.(c) || sheet.isColHiddenByUser?.(c)) continue;
          x += accessor.getColWidthWithDefault(c) * scale;
        }
        if (col > colFrozenEnd) x -= colScroll * scale;

        let y = canvasRect.top + headH;
        for (let r = 0; r < row; r++) {
          if (sheet.isRowHidden?.(r) || sheet.isRowHiddenByFilter?.(r) || sheet.isRowHiddenByUser?.(r)) continue;
          y += accessor.getRowHeightWithDefault(r) * scale;
        }
        if (row > rowFrozenEnd) y -= rowScroll * scale;

        let w = 0;
        for (let c = col; c <= endCol; c++) {
          if (sheet.isColHidden?.(c) || sheet.isColHiddenByUser?.(c)) continue;
          w += accessor.getColWidthWithDefault(c) * scale;
        }
        let h = 0;
        for (let r = row; r <= endRow; r++) {
          if (sheet.isRowHidden?.(r) || sheet.isRowHiddenByFilter?.(r) || sheet.isRowHiddenByUser?.(r)) continue;
          h += accessor.getRowHeightWithDefault(r) * scale;
        }

        if (w > 0 && h > 0 && x + w > canvasRect.left && y + h > canvasRect.top && x < canvasRect.right && y < canvasRect.bottom) {
          return { left: x, top: y, width: w, height: h };
        }
      } catch {}
    }

    // Level 3: DOM fallback for synthetic tables/tests
    const startEl = document.querySelector(`[data-row="${row}"][data-col="${col}"]`);
    if (startEl && typeof startEl.getBoundingClientRect === 'function') {
      const r1 = startEl.getBoundingClientRect();
      if (r1.width > 0 && r1.height > 0) {
        let right = r1.right;
        let bottom = r1.bottom;
        if (endRow !== row || endCol !== col) {
          const endEl = document.querySelector(`[data-row="${endRow}"][data-col="${endCol}"]`);
          if (endEl && typeof endEl.getBoundingClientRect === 'function') {
            const r2 = endEl.getBoundingClientRect();
            if (r2.width > 0 && r2.height > 0) {
              right = Math.max(right, r2.right);
              bottom = Math.max(bottom, r2.bottom);
            }
          }
        }
        if (right > 0 && bottom > 0 && r1.left < window.innerWidth && r1.top < window.innerHeight) {
          return { left: r1.left, top: r1.top, width: right - r1.left, height: bottom - r1.top };
        }
      }
    }

    return null;
  };

  const renderHighlights = () => {
    highlightLayer.innerHTML = '';
    chipPanel.innerHTML = '';
    const list = Array.isArray(state.highlights) ? state.highlights : [];
    if (list.length === 0) {
      chipPanel.style.display = 'none';
      return;
    }

    const currentSheet = window.SpreadsheetApp?.workbook?.activeSheet?.getSheetName?.() ?? state.activeSheetName ?? '';
    const missingChips = [];
    for (const item of list) {
      const color = item.color || '#C2703D';
      const sameSheet = !item.sheet || !currentSheet || item.sheet === currentSheet;
      const box = sameSheet ? resolveCellBox(item) : null;
      if (!box) {
        missingChips.push({ item, sameSheet });
        continue;
      }

      if (sameSheet && Array.isArray(item.rangeCells)) {
        for (const rc of item.rangeCells) {
          const rbox = resolveCellBox(rc);
          if (!rbox) continue;
          const rangeEl = document.createElement('div');
          rangeEl.dataset.paHighlightRange = item.businessId || '';
          Object.assign(rangeEl.style, {
            position: 'fixed',
            left: `${rbox.left}px`,
            top: `${rbox.top}px`,
            width: `${rbox.width}px`,
            height: `${rbox.height}px`,
            border: `1px dashed ${color}99`,
            background: `${color}1A`,
            boxSizing: 'border-box',
            borderRadius: '2px',
            pointerEvents: 'none',
          });
          highlightLayer.appendChild(rangeEl);
        }
      }

      const boxEl = document.createElement('div');
      boxEl.dataset.paHighlightBusiness = item.businessId || '';
      boxEl.dataset.paHighlightAddress = item.address || '';
      Object.assign(boxEl.style, {
        position: 'fixed',
        left: `${box.left}px`,
        top: `${box.top}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
        border: `2px solid ${color}`,
        background: `${color}2E`,
        boxSizing: 'border-box',
        borderRadius: '3px',
        pointerEvents: 'none',
      });

      const tagEl = document.createElement('div');
      tagEl.textContent = item.label || item.address;
      Object.assign(tagEl.style, {
        position: 'absolute',
        left: '-2px',
        top: box.top > 72 ? '-22px' : `${box.height + 2}px`,
        background: color,
        color: '#ffffff',
        padding: '1px 6px',
        borderRadius: '4px',
        fontSize: '11px',
        fontWeight: '600',
        whiteSpace: 'nowrap',
        boxShadow: '0 2px 6px rgba(0,0,0,0.2)',
      });
      boxEl.appendChild(tagEl);
      highlightLayer.appendChild(boxEl);
    }

    const fmtMonthDay = iso => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
      return m ? `${Number(m[2])}月${Number(m[3])}日` : String(iso || '');
    };
    const fmtMissingSummary = missing => {
      if (!Array.isArray(missing) || missing.length === 0) return '';
      if (missing.length <= 4) return `未识别：${missing.map(fmtMonthDay).join('、')}`;
      return `未识别：${fmtMonthDay(missing[0])}–${fmtMonthDay(missing[missing.length - 1])} 等 ${missing.length} 天`;
    };

    if (missingChips.length > 0) {
      chipPanel.style.display = 'flex';
      const hasRangeInfo = missingChips.some(({ item }) => item.firstAddress && item.lastAddress);
      if (hasRangeInfo) {
        const header = document.createElement('div');
        header.textContent = currentSheet ? `填写范围核对 · ${currentSheet}` : '填写范围核对';
        Object.assign(header.style, {
          fontWeight: '600',
          fontSize: '12px',
          color: '#fed7aa',
          borderBottom: '1px solid rgba(255, 255, 255, 0.14)',
          paddingBottom: '4px',
        });
        chipPanel.appendChild(header);
      }

      for (const { item, sameSheet } of missingChips) {
        const chip = document.createElement('div');
        chip.dataset.paHighlightChip = item.businessId || '';
        Object.assign(chip.style, {
          display: 'flex',
          flexDirection: 'column',
          gap: '2px',
        });
        const row1 = document.createElement('div');
        Object.assign(row1.style, {
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
        });
        const dot = document.createElement('span');
        Object.assign(dot.style, {
          width: '8px',
          height: '8px',
          borderRadius: '9999px',
          background: item.color || '#C2703D',
          flexShrink: '0',
        });
        const title = document.createElement('span');
        title.style.fontWeight = '600';
        const label = item.label || item.businessId;
        if (item.firstAddress && item.lastAddress && item.targetDate && item.address) {
          title.textContent = `${label} · ${fmtMonthDay(item.targetDate)} → ${item.address}`;
        } else {
          const sheetSuffix = !sameSheet && item.sheet ? `（${item.sheet}）` : '';
          title.textContent = `${label}${sheetSuffix}`;
        }
        row1.append(dot, title);
        chip.appendChild(row1);

        if (item.firstAddress && item.lastAddress) {
          const row2 = document.createElement('div');
          Object.assign(row2.style, {
            paddingLeft: '14px',
            fontSize: '11px',
            color: '#d6d3d1',
          });
          const sheetTag = !sameSheet && item.sheet ? ` · ${item.sheet}` : '';
          row2.textContent = `${item.firstAddress} → ${item.lastAddress} · ${item.spacingText || '按日期表头定位'} · ${fmtMonthDay(item.firstDate)}–${fmtMonthDay(item.lastDate)}（${item.matchedDays}/${item.totalDaysInMonth} 天）${sheetTag}`;
          chip.appendChild(row2);
        }

        const missingText = fmtMissingSummary(item.missingDates);
        if (missingText) {
          const row3 = document.createElement('div');
          Object.assign(row3.style, {
            paddingLeft: '14px',
            fontSize: '11px',
            color: '#fdba74',
          });
          row3.textContent = missingText;
          chip.appendChild(row3);
        }

        chipPanel.appendChild(chip);
      }
    } else {
      chipPanel.style.display = 'none';
    }
  };

  const scheduleHighlightRender = () => {
    if (state.scrollTimer) return;
    state.scrollTimer = setTimeout(() => {
      state.scrollTimer = null;
      renderHighlights();
    }, 120);
  };

  const onScroll = () => {
    state.scrollSeq += 1;
    scheduleHighlightRender();
  };

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointerup', onPointerUp, true);
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', scheduleHighlightRender, false);

  state.applyBanner = applyBanner;
  state.setHighlights = (highlights, activeSheetName) => {
    state.highlights = Array.isArray(highlights) ? highlights : [];
    if (typeof activeSheetName === 'string') state.activeSheetName = activeSheetName;
    renderHighlights();
  };
  state.cleanup = () => {
    state.capturing = false;
    if (state.clickTimer) clearTimeout(state.clickTimer);
    if (state.scrollTimer) clearTimeout(state.scrollTimer);
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('pointerup', onPointerUp, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', scheduleHighlightRender, false);
    banner.remove();
    highlightLayer.remove();
    chipPanel.remove();
    if (window[GLOBAL_KEY] === state) {
      delete window[GLOBAL_KEY];
    }
  };

  window[GLOBAL_KEY] = state;
  applyBanner(bannerState);
  return { installed: true, token };
}

function updateRecorderPage({ token, bannerState }) {
  const state = window.__paPositionRecorderV1;
  if (!state || state.token !== token) return { installed: false };
  state.applyBanner(bannerState);
  return { installed: true };
}

function readRecorderPageState({ token }) {
  const state = window.__paPositionRecorderV1;
  const active = window.SpreadsheetApp?.workbook?.activeSheet;
  const activeSheetId = active?.getSheetId?.() ?? null;
  const activeSheetName = active?.getSheetName?.() ?? null;
  const hasSpreadsheet = Boolean(active);
  if (!state || state.token !== token) {
    return { installed: false, hasSpreadsheet, actions: [], clicks: [], activeSheetId, activeSheetName };
  }
  const actions = state.actions.splice(0, state.actions.length);
  const clicks = state.clicks.splice(0, state.clicks.length);
  return { installed: true, hasSpreadsheet, actions, clicks, activeSheetId, activeSheetName };
}

function renderHighlightsPage({ token, highlights, activeSheetName }) {
  const state = window.__paPositionRecorderV1;
  if (!state || state.token !== token) {
    return { rendered: false };
  }
  state.setHighlights(highlights, activeSheetName);
  return { rendered: true, mode: state.standalonePreview ? 'preview' : 'recorder' };
}

function clearRecorderPage({ token } = {}) {
  const state = window.__paPositionRecorderV1;
  if (state && (!token || state.token === token)) {
    state.cleanup();
  }
  for (const selector of ['[data-pa-position-recorder]', '[data-pa-position-highlights]']) {
    for (const el of document.querySelectorAll(selector)) {
      if (!token || el.dataset.paToken === token) el.remove();
    }
  }
  return { cleared: true };
}

function switchSheetInPage({ sheetName }) {
  if (!sheetName) return { switched: false, reason: 'missing-sheet-name' };
  const app = window.SpreadsheetApp;
  const active = app?.workbook?.activeSheet;
  if (active?.getSheetName?.() === sheetName) {
    return { switched: true, alreadyActive: true };
  }

  const wm = app?.workbook?.worksheetManager;
  const targetSheet = wm?.getSheetBySheetName?.(sheetName);
  const targetSheetId = targetSheet?.getSheetId?.();
  if (targetSheetId && typeof app?.switchSheet === 'function') {
    try {
      app.switchSheet(targetSheetId);
      return { switched: true, method: 'app.switchSheet' };
    } catch {}
  }

  const tabs = [...document.querySelectorAll('[role="tab"], .tab-bar-item, .sheet-tab, [data-sheet-id]')];
  const visibleMatches = tabs.filter(el => {
    const rect = el.getBoundingClientRect?.();
    return rect && rect.width > 0 && rect.height > 0 && (el.textContent || '').trim() === sheetName;
  });
  if (visibleMatches.length === 1) {
    visibleMatches[0].click();
    return { switched: true, method: 'tab-click' };
  }

  return { switched: false, reason: visibleMatches.length > 1 ? 'ambiguous-tab' : 'tab-not-found' };
}

// ---------- Node coordinator ----------

class PositionRecorder {
  constructor(browser, { autoAdvanceMs = DEFAULT_AUTO_ADVANCE_MS, tickIntervalMs = DEFAULT_TICK_INTERVAL_MS, now = () => Date.now() } = {}) {
    this.browser = browser;
    this.autoAdvanceMs = autoAdvanceMs;
    this.tickIntervalMs = tickIntervalMs;
    this.now = now;
    this.session = null;
    this.previewToken = null;
    this.tickTimer = null;
    this._pumping = false;
  }

  checkSessionGeneration(generation) {
    if (typeof this.browser?.checkGeneration === 'function') {
      this.browser.checkGeneration(generation);
      return;
    }
    if (generation !== this.browser?.generation) {
      throw Object.assign(Error('浏览器会话已结束。'), { code: 'SessionClosed' });
    }
  }

  async clearFrames(page, config, token) {
    if (!page || page.isClosed?.()) return;
    const targetIdentity = frameGuard.documentIdentity(config?.documentUrl || page.url?.());
    const frames = frameGuard.resolveDocumentFrames(page, targetIdentity);
    const targets = frames.length > 0 ? frames : (typeof page.frames === 'function' ? [] : [page]);
    for (const frame of targets) {
      try {
        await frame.evaluate(clearRecorderPage, { token: token || undefined });
      } catch (error) {
        if (frameGuard.isTransientFrameError(error)) continue;
      }
    }
  }

  async resolveFrame(page, config) {
    const targetIdentity = frameGuard.documentIdentity(config?.documentUrl);
    const frames = frameGuard.resolveDocumentFrames(page, targetIdentity);
    if (frames.length <= 1) return frames[0] || page;

    let transientError = null;
    for (const frame of frames) {
      try {
        const hasSheet = await frame.evaluate(() => Boolean(window.SpreadsheetApp?.workbook?.activeSheet));
        if (hasSheet) return frame;
      } catch (error) {
        if (frameGuard.isTransientFrameError(error)) {
          transientError = error;
        }
      }
    }
    if (transientError) throw transientError;
    return frames[0];
  }

  async trySelectSheet(page, config, targetSheetName) {
    if (!targetSheetName) return false;
    const generation = this.browser?.generation;
    try {
      const frame = await this.resolveFrame(page, config);
      if (config?.webControls?.sheetTab) {
        try {
          const target = await site.waitForControl(page, config.webControls.sheetTab, 'sheetTab', Math.min(3000, (config.timeout || 15) * 1000), {
            collectionOnly: true,
            text: targetSheetName,
          });
          await target.click();
          return true;
        } catch {}
      }
      const res = await frame.evaluate(switchSheetInPage, { sheetName: targetSheetName });
      if (!res?.switched) return false;
      await gridSnapshot.readSheetSnapshot(page, config, {
        sheetName: targetSheetName,
        timeoutMs: 3000,
        checkAlive: () => this.checkSessionGeneration(generation),
      });
      return true;
    } catch {
      return false;
    }
  }

  emit(session, event) {
    const entry = { seq: ++session.eventSeq, ...event };
    session.events.push(entry);
    if (session.events.length > 200) session.events.splice(0, session.events.length - 200);
    return entry;
  }

  buildBannerState(session) {
    if (session.state === 'finished') {
      return {
        capturing: false,
        status: 'captured',
        stepText: '录制完成，已在表格中高亮预览位置，请返回软件确认保存',
        echoText: session.preview?.items?.length ? `已预览 ${session.preview.items.length} 项` : '',
        showPrev: false,
        showSkip: false,
        cancelLabel: '关闭提示 (Esc)',
      };
    }
    if (session.state === 'error' || session.state === 'cancelled') {
      return {
        capturing: false,
        status: 'warning',
        stepText: session.errorMessage || '录制已结束',
        echoText: '',
        showPrev: false,
        showSkip: false,
        cancelLabel: '关闭',
      };
    }

    const step = session.steps[session.stepIndex];
    const prefix = `第 ${session.stepIndex + 1}/${session.steps.length} 步`;
    let stepText = `${prefix}：请点击 ${step.name} 任意一天要填数的格子`;
    if (session.stepMode === 'fallback') {
      stepText = `${prefix}（${step.name}）：${
        session.pendingFallback?.reason === positionEngine.ERROR_CODES.RowAmbiguous
          ? '这一行与其他行名称相同，请再点一下明天这个业务的格子'
          : '这张表没找到日期表头，请再点一下明天这个业务的格子'
      }`;
    }

    return {
      capturing: true,
      status: session.bannerStatus || 'waiting',
      stepText,
      echoText: session.bannerEcho || '',
      showPrev: true,
      canPrev: session.stepIndex > 0 || session.stepMode === 'fallback',
      showSkip: true,
      canSkip: true,
      cancelLabel: '取消 (Esc)',
    };
  }

  buildRecordingHighlights(session) {
    const highlights = [];
    for (let i = 0; i < session.steps.length; i++) {
      const step = session.steps[i];
      const color = HIGHLIGHT_COLORS[i % HIGHLIGHT_COLORS.length];
      if (i === session.stepIndex && session.stepMode === 'fallback' && session.pendingFallback) {
        highlights.push({
          businessId: step.businessId,
          label: `${step.name}（第一点）`,
          address: session.pendingFallback.address,
          row: session.pendingFallback.row,
          col: session.pendingFallback.col,
          endRow: session.pendingFallback.row,
          endCol: session.pendingFallback.col,
          sheet: session.pendingFallback.sheet,
          color,
        });
        continue;
      }

      const pos = session.results.get(step.businessId);
      if (!pos) continue;
      if (pos.mode === 'identity' && pos.identity?.evidence?.address) {
        try {
          const { row, col } = positionEngine.fromA1(pos.identity.evidence.address);
          highlights.push({
            businessId: step.businessId,
            label: step.name,
            address: pos.identity.evidence.address,
            row,
            col,
            endRow: row,
            endCol: col,
            sheet: pos.identity.evidence.sheet,
            color,
          });
        } catch {}
      } else if (pos.mode === 'fixed' && pos.first?.cell) {
        try {
          const firstCoord = positionEngine.fromA1(pos.first.cell);
          highlights.push({
            businessId: step.businessId,
            label: step.name,
            address: `${pos.first.cell} → ${pos.second.cell}`,
            row: firstCoord.row,
            col: firstCoord.col,
            endRow: firstCoord.row,
            endCol: firstCoord.col,
            sheet: pos.sheet,
            color,
          });
        } catch {}
      }
    }
    return highlights;
  }

  async syncPageVisuals(session) {
    if (!session.page || session.page.isClosed?.()) return;
    const frame = await this.resolveFrame(session.page, session.config);
    const bannerState = this.buildBannerState(session);
    const updated = await frame.evaluate(updateRecorderPage, { token: session.token, bannerState });
    if (!updated?.installed) {
      await frame.evaluate(installRecorderPage, { token: session.token, bannerState });
    }
    const highlights = session.state === 'finished'
      ? (session.preview?.highlights || [])
      : this.buildRecordingHighlights(session);
    await frame.evaluate(renderHighlightsPage, {
      token: session.token,
      highlights,
      activeSheetName: session.activeSheetName || '',
    });
  }

  stopPump() {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  snapshot(session, sinceEventSeq = 0) {
    const items = session.steps.map(step => ({
      businessId: step.businessId,
      name: step.name,
      skipped: session.skipped.has(step.businessId),
      position: session.results.get(step.businessId) || null,
    }));
    const events = session.events.filter(e => e.seq > sinceEventSeq);
    return {
      sessionId: session.id,
      state: session.state,
      stepIndex: session.stepIndex,
      totalSteps: session.steps.length,
      currentBusinessId: session.steps[session.stepIndex]?.businessId ?? null,
      stepMode: session.stepMode,
      activeSheetName: session.activeSheetName || null,
      banner: this.buildBannerState(session),
      items,
      preview: session.preview || null,
      errorCode: session.errorCode || null,
      errorMessage: session.errorMessage || null,
      eventSeq: session.eventSeq,
      events,
    };
  }

  async start(config, request = {}) {
    const rawSteps = request.steps;
    if (!Array.isArray(rawSteps) || rawSteps.length === 0 || rawSteps.length > 50) {
      throw Error('请提供 1 至 50 个要录制的业务。');
    }
    const seenIds = new Set();
    const steps = rawSteps.map(item => {
      const businessId = typeof item?.businessId === 'string' ? item.businessId.trim() : '';
      const name = typeof item?.name === 'string' ? item.name.trim() : '';
      if (!businessId || businessId.length > 100 || seenIds.has(businessId) || !name || name.length > 100) {
        throw Error('录制业务列表包含无效或重复的业务标识。');
      }
      seenIds.add(businessId);
      return { businessId, name };
    });

    const referenceDate = typeof request.referenceDate === 'string' && request.referenceDate
      ? (() => { core.dateParts(request.referenceDate); return request.referenceDate; })()
      : beijingToday(this.now());

    const autoAdvanceMs = Number.isInteger(request.autoAdvanceMs) && request.autoAdvanceMs >= 0 && request.autoAdvanceMs <= 5000
      ? request.autoAdvanceMs
      : this.autoAdvanceMs;

    await this.cancel('superseded');
    await this.clearPreview();

    const targetIdentity = gridSnapshot.documentIdentity(config?.documentUrl);
    if (!targetIdentity) throw Error('目标文档链接无效。');

    let page = this.browser.page;
    const sameVisibleDoc =
      this.browser.context &&
      this.browser.headless === false &&
      page &&
      !page.isClosed?.() &&
      gridSnapshot.documentIdentity(page.url()) === targetIdentity;

    if (sameVisibleDoc) {
      await page.bringToFront?.();
    } else {
      await this.browser.open(config, false);
      page = this.browser.page;
    }

    const generation = this.browser.generation;
    const checkAlive = () => this.checkSessionGeneration(generation);

    await site.assertNoLogin(page);

    let initialSnap = await gridSnapshot.readSheetSnapshot(page, config, { checkAlive });
    const currentMonthSheet = findCurrentMonthSheet(initialSnap.snapshot.sheetNames, referenceDate);
    if (currentMonthSheet && initialSnap.snapshot.sheetName !== currentMonthSheet) {
      const switched = await this.trySelectSheet(page, config, currentMonthSheet);
      if (switched) {
        initialSnap = await gridSnapshot.readSheetSnapshot(page, config, { sheetName: currentMonthSheet, checkAlive });
      }
    }

    const token = crypto.randomUUID().replaceAll('-', '');
    const session = {
      id: crypto.randomUUID(),
      token,
      config,
      steps,
      referenceDate,
      autoAdvanceMs,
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
      activeSheetName: initialSnap.snapshot.sheetName,
      page,
      generation,
      pageGeneration: this.browser.pageGeneration,
    };

    this.session = session;
    this.emit(session, { type: 'step', index: 0, businessId: steps[0].businessId });

    const frame = await this.resolveFrame(page, config);
    await frame.evaluate(installRecorderPage, { token, bannerState: this.buildBannerState(session) });

    this.tickTimer = setInterval(() => {
      void this.tick();
    }, this.tickIntervalMs);
    this.tickTimer.unref?.();

    return this.snapshot(session, 0);
  }

  async handleClick(session, click) {
    if (click.multiCell) {
      session.autoAdvanceAt = null;
      session.bannerStatus = 'warning';
      session.bannerEcho = '请单击单个单元格，不要框选多个单元格';
      return;
    }

    const step = session.steps[session.stepIndex];
    const snapResult = await gridSnapshot.readSheetSnapshot(session.page, session.config, {
      minRow: click.row,
      minCol: click.col,
      checkAlive: () => this.checkSessionGeneration(session.generation),
    });
    const snapshot = snapResult.snapshot;
    session.activeSheetName = snapshot.sheetName;
    const eff = gridSnapshot.effectiveCell(snapshot, click.row, click.col);

    if (session.stepMode === 'fallback' && session.pendingFallback) {
      const fixedRes = inferFixedPosition(
        session.pendingFallback,
        {
          sheet: snapshot.sheetName,
          row: eff.originRow,
          col: eff.originCol,
          address: positionEngine.toA1(eff.originRow, eff.originCol),
        },
        this.now()
      );
      if (!fixedRes.ok) {
        session.bannerStatus = 'warning';
        session.bannerEcho = fixedRes.message;
        return;
      }
      session.results.set(step.businessId, fixedRes.position);
      session.skipped.delete(step.businessId);
      session.stepMode = 'captured';
      session.autoAdvanceAt = this.now() + session.autoAdvanceMs;
      session.bannerStatus = 'captured';
      session.bannerEcho = `✓ ${fixedRes.summary}`;
      this.emit(session, {
        type: 'captured',
        businessId: step.businessId,
        position: fixedRes.position,
        summary: fixedRes.summary,
      });
      return;
    }

    const identified = positionEngine.identify(snapshot, { row: eff.originRow, col: eff.originCol }, {
      referenceDate: session.referenceDate,
    });
    if (identified.ok) {
      const position = {
        status: 'configured',
        mode: 'identity',
        identity: identified.identity,
        summary: identified.summary,
      };
      session.results.set(step.businessId, position);
      session.skipped.delete(step.businessId);
      session.stepMode = 'captured';
      session.pendingFallback = null;
      session.autoAdvanceAt = this.now() + session.autoAdvanceMs;
      session.bannerStatus = 'captured';
      session.bannerEcho = `✓ ${identified.summary}`;
      this.emit(session, {
        type: 'captured',
        businessId: step.businessId,
        position,
        summary: identified.summary,
      });
      return;
    }

    session.autoAdvanceAt = null;
    if (
      identified.code === positionEngine.ERROR_CODES.DateAxisNotFound ||
      identified.code === positionEngine.ERROR_CODES.RowAmbiguous ||
      identified.code === positionEngine.ERROR_CODES.UnsupportedGrid
    ) {
      const addr = positionEngine.toA1(eff.originRow, eff.originCol);
      session.stepMode = 'fallback';
      session.pendingFallback = {
        businessId: step.businessId,
        sheet: snapshot.sheetName,
        row: eff.originRow,
        col: eff.originCol,
        address: addr,
        date: session.referenceDate,
        reason: identified.code,
      };
      session.bannerStatus = 'fallback';
      session.bannerEcho = `已选第一点 ${addr}`;
      this.emit(session, {
        type: 'fallback',
        businessId: step.businessId,
        reason: identified.code,
      });
      return;
    }

    session.stepMode = 'waiting';
    session.pendingFallback = null;
    session.bannerStatus = 'warning';
    session.bannerEcho = identified.message || '请点要填数的格子，不要点表头';
  }

  async applyAction(session, actionName) {
    if (session.state !== 'recording') return;
    if (actionName === 'cancel') {
      await this.cancelInternal('user', session.id);
      return;
    }
    if (actionName === 'prev') {
      session.autoAdvanceAt = null;
      if (session.stepIndex > 0) {
        session.stepIndex -= 1;
        session.stepMode = 'waiting';
        session.pendingFallback = null;
        session.bannerStatus = 'waiting';
        session.bannerEcho = '';
        this.emit(session, {
          type: 'step',
          index: session.stepIndex,
          businessId: session.steps[session.stepIndex].businessId,
        });
      } else if (session.stepMode === 'fallback' || session.stepMode === 'captured') {
        session.stepMode = 'waiting';
        session.pendingFallback = null;
        session.bannerStatus = 'waiting';
        session.bannerEcho = '';
      }
      return;
    }
    if (actionName === 'skip') {
      const step = session.steps[session.stepIndex];
      session.skipped.add(step.businessId);
      session.results.delete(step.businessId);
      session.autoAdvanceAt = null;
      session.pendingFallback = null;
      await this.advanceStep(session);
      return;
    }
    if (actionName === 'retry') {
      const step = session.steps[session.stepIndex];
      session.skipped.delete(step.businessId);
      session.results.delete(step.businessId);
      session.stepMode = 'waiting';
      session.pendingFallback = null;
      session.autoAdvanceAt = null;
      session.bannerStatus = 'waiting';
      session.bannerEcho = '';
      return;
    }
    throw Error('不支持的录制操作。');
  }

  async advanceStep(session) {
    session.autoAdvanceAt = null;
    session.pendingFallback = null;
    if (session.stepIndex + 1 < session.steps.length) {
      session.stepIndex += 1;
      session.stepMode = 'waiting';
      session.bannerStatus = 'waiting';
      session.bannerEcho = '';
      this.emit(session, {
        type: 'step',
        index: session.stepIndex,
        businessId: session.steps[session.stepIndex].businessId,
      });
      return;
    }
    await this.finishRecording(session);
  }

  async finishRecording(session) {
    this.stopPump();
    const previewItems = [];
    for (const step of session.steps) {
      const pos = session.results.get(step.businessId);
      if (pos) {
        previewItems.push({ businessId: step.businessId, name: step.name, position: pos });
      }
    }

    let preview = { date: session.referenceDate, dateReason: 'today', sheet: session.activeSheetName, items: [], highlights: [] };
    if (previewItems.length > 0) {
      try {
        preview = await this.previewInternal(session.config, {
          items: previewItems,
          highlight: false,
        });
        if (preview.sheet && preview.sheet !== session.activeSheetName) {
          const switched = await this.trySelectSheet(session.page, session.config, preview.sheet);
          if (switched) session.activeSheetName = preview.sheet;
        }
      } catch (error) {
        preview = {
          date: session.referenceDate,
          dateReason: 'today',
          sheet: session.activeSheetName,
          items: previewItems.map(item => ({
            businessId: item.businessId,
            error: { code: error.code || 'PreviewFailed', message: error.message || '预览定位失败' },
          })),
          highlights: [],
        };
      }
    }

    session.preview = { date: preview.date, dateReason: preview.dateReason, sheet: preview.sheet, items: preview.items, highlights: preview.highlights || [] };
    session.state = 'finished';
    session.stepMode = 'finished';
    this.emit(session, { type: 'finished' });
  }

  async tick() {
    const session = this.session;
    if (!session || session.state !== 'recording' || this._pumping) return;
    this._pumping = true;
    const isPageAliveForDoc = () => Boolean(
      session.page &&
      !session.page.isClosed?.() &&
      session.generation === this.browser.generation &&
      frameGuard.documentIdentity(session.page.url()) === frameGuard.documentIdentity(session.config.documentUrl)
    );
    try {
      if (!isPageAliveForDoc()) {
        session.state = 'error';
        session.errorCode = 'SessionClosed';
        session.errorMessage = '文档页面已关闭或离开目标文档，录制已结束。';
        this.emit(session, { type: 'error', code: 'SessionClosed', message: session.errorMessage });
        this.stopPump();
        return;
      }

      await site.assertNoLogin(session.page);

      const frame = await this.resolveFrame(session.page, session.config);
      const pageState = await frame.evaluate(readRecorderPageState, { token: session.token });
      if (!pageState.installed && pageState.hasSpreadsheet === false) {
        throw Object.assign(Error('Frame has been detached: spreadsheet frame rebuilding'), { code: 'FrameDetached' });
      }
      if (pageState.activeSheetName) session.activeSheetName = pageState.activeSheetName;

      if (!pageState.installed) {
        await frame.evaluate(installRecorderPage, { token: session.token, bannerState: this.buildBannerState(session) });
      }

      let dirty = false;
      for (const item of pageState.actions || []) {
        await this.applyAction(session, item.action);
        dirty = true;
        if (session.state !== 'recording') break;
      }

      if (session.state === 'recording' && Array.isArray(pageState.clicks) && pageState.clicks.length > 0) {
        const latestClick = pageState.clicks[pageState.clicks.length - 1];
        await this.handleClick(session, latestClick);
        dirty = true;
      }

      if (session.state === 'recording' && session.autoAdvanceAt !== null && this.now() >= session.autoAdvanceAt) {
        await this.advanceStep(session);
        dirty = true;
      }

      if (dirty || !pageState.installed) {
        if (session.state === 'recording' || session.state === 'finished') {
          await this.syncPageVisuals(session);
        }
      }
      session.consecutiveFrameErrors = 0;
    } catch (error) {
      if (!isPageAliveForDoc()) {
        session.state = 'error';
        session.errorCode = 'SessionClosed';
        session.errorMessage = '文档页面已关闭或离开目标文档，录制已结束。';
        this.emit(session, { type: 'error', code: 'SessionClosed', message: session.errorMessage });
        this.stopPump();
        return;
      }
      if (frameGuard.isTransientFrameError(error)) {
        session.consecutiveFrameErrors = (session.consecutiveFrameErrors || 0) + 1;
        if (session.consecutiveFrameErrors <= 3) {
          return;
        }
        session.state = 'error';
        session.errorCode = 'FrameDetached';
        session.errorMessage = error.message || 'iframe 持续重建导致录制中断，请待页面稳定后重新开始。';
        this.emit(session, { type: 'error', code: 'FrameDetached', message: session.errorMessage });
        this.stopPump();
        await this.clearFrames(session.page, session.config, session.token);
        return;
      }
      session.state = 'error';
      session.errorCode = error.code || 'RecordingFailed';
      session.errorMessage = error.message || '录制过程中发生异常，已停止录制。';
      this.emit(session, { type: 'error', code: session.errorCode, message: session.errorMessage });
      this.stopPump();
      await this.clearFrames(session.page, session.config, session.token);
    } finally {
      this._pumping = false;
    }
  }

  async status(request = {}) {
    const session = this.session;
    if (!session) {
      throw Error('当前没有进行中的位置录制会话。');
    }
    if (request.sessionId && request.sessionId !== session.id) {
      throw Error('位置录制会话已失效，请重新开始。');
    }
    while (this._pumping) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    if (session.state === 'recording') {
      await this.tick();
    } else if (session.state === 'finished') {
      // Allow closing preview banner via Esc/button even after recording finished
      try {
        if (session.page && !session.page.isClosed?.() && session.generation === this.browser.generation) {
          const frame = await this.resolveFrame(session.page, session.config);
          const pageState = await frame.evaluate(readRecorderPageState, { token: session.token });
          if ((pageState.actions || []).some(a => a.action === 'cancel')) {
            await this.cancelInternal('user', session.id);
          }
        }
      } catch {}
    }
    const since = Number.isInteger(request.sinceEventSeq) && request.sinceEventSeq >= 0 ? request.sinceEventSeq : 0;
    return this.snapshot(session, since);
  }

  async action(request = {}) {
    const session = this.session;
    if (!session || (request.sessionId && request.sessionId !== session.id)) {
      throw Error('位置录制会话已失效，请重新开始。');
    }
    if (!['prev', 'skip', 'retry'].includes(request.action)) {
      throw Error('不支持的录制控制动作。');
    }
    while (this._pumping) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    await this.applyAction(session, request.action);
    if (session.state === 'recording' || session.state === 'finished') {
      await this.syncPageVisuals(session);
    }
    const since = Number.isInteger(request.sinceEventSeq) && request.sinceEventSeq >= 0 ? request.sinceEventSeq : 0;
    return this.snapshot(session, since);
  }

  async cancelInternal(reason = 'user', sessionId = null) {
    this.stopPump();
    const session = this.session;
    if (session && sessionId && session.id !== sessionId) {
      return { cancelled: true };
    }
    if (session) {
      if (session.state === 'recording' || session.state === 'finished') {
        session.state = 'cancelled';
        this.emit(session, { type: 'cancelled', reason });
      }
      if (session.page && !session.page.isClosed?.() && session.generation === this.browser.generation) {
        await this.clearFrames(session.page, session.config, session.token);
      }
      if (reason !== 'user') {
        this.session = null;
      }
    }
    return { cancelled: true };
  }

  async cancel(reason = 'user', sessionId = null) {
    this.stopPump();
    while (this._pumping) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    return this.cancelInternal(reason, sessionId);
  }

  async clearPreview() {
    const page = this.browser?.page;
    if (page && !page.isClosed?.()) {
      await this.clearFrames(page, { documentUrl: page.url() }, this.previewToken || undefined);
    }
    this.previewToken = null;
    return { cleared: true, items: [] };
  }

  async previewInternal(config, request = {}) {
    const items = request.items;
    if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
      throw Error('请提供 1 至 50 个要预览的业务位置。');
    }

    const explicitDate = typeof request.date === 'string' && request.date ? request.date : null;
    if (explicitDate) core.dateParts(explicitDate);

    const targetIdentity = gridSnapshot.documentIdentity(config?.documentUrl);
    if (!targetIdentity) throw Error('目标文档链接无效。');

    let page = this.browser.page;
    const reuseVisible =
      this.browser.context &&
      this.browser.headless === false &&
      page &&
      !page.isClosed?.() &&
      gridSnapshot.documentIdentity(page.url()) === targetIdentity;

    if (!reuseVisible) {
      if (request.highlight === true && typeof this.browser.open === 'function') {
        await this.browser.open(config, false);
        page = this.browser.page;
      } else {
        page = await this.browser.backgroundPage(config);
      }
    } else if (request.highlight === true) {
      await page.bringToFront?.();
    }

    const generation = this.browser.generation;
    const checkAlive = () => this.checkSessionGeneration(generation);

    await site.assertNoLogin(page);
    const activeSnapRes = await gridSnapshot.readSheetSnapshot(page, config, { checkAlive });
    const activeSnapshot = activeSnapRes.snapshot;
    const sheetNames = activeSnapshot.sheetNames || [activeSnapshot.sheetName];

    const dateChoice = choosePreviewDate(items, sheetNames, activeSnapshot, explicitDate, this.now());
    const targetDate = dateChoice.date;
    const allMonthDates = monthDates(targetDate);
    const crossMonthVerified = dateChoice.reason === 'next-month';

    const snapshotsBySheet = new Map([[activeSnapshot.sheetName, activeSnapshot]]);
    const getSnapshotForSheet = async sheetName => {
      if (snapshotsBySheet.has(sheetName)) return snapshotsBySheet.get(sheetName);
      const res = await gridSnapshot.readSheetSnapshot(page, config, { sheetName, checkAlive });
      snapshotsBySheet.set(sheetName, res.snapshot);
      return res.snapshot;
    };

    const resolvedItems = [];
    const highlights = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const businessId = typeof item?.businessId === 'string' ? item.businessId : '';
      const label = typeof item?.name === 'string' && item.name ? item.name : businessId;
      const color = HIGHLIGHT_COLORS[i % HIGHLIGHT_COLORS.length];
      const pos = item?.position;

      if (!pos || typeof pos !== 'object' || pos.status !== 'configured') {
        resolvedItems.push({
          businessId,
          error: { code: 'Unconfigured', message: '尚未录制填写位置' },
        });
        continue;
      }

      if (pos.mode === 'fixed') {
        const fixedLoc = locateFixedPosition(pos, targetDate, sheetNames);
        if (!fixedLoc.ok) {
          resolvedItems.push({
            businessId,
            error: { code: fixedLoc.code, message: fixedLoc.message },
          });
          continue;
        }
        const rangeCells = [];
        const matchedEntries = [];
        for (const iso of allMonthDates) {
          const dayLoc = locateFixedPosition(pos, iso, sheetNames);
          if (!dayLoc.ok || dayLoc.sheet !== fixedLoc.sheet || dayLoc.row < 0 || dayLoc.col < 0) continue;
          matchedEntries.push({ date: iso, row: dayLoc.row, col: dayLoc.col, address: dayLoc.address });
          rangeCells.push({
            row: dayLoc.row,
            col: dayLoc.col,
            endRow: dayLoc.row,
            endCol: dayLoc.col,
          });
        }
        const rangeSummary = summarizeRange(
          matchedEntries.length ? matchedEntries : [{ date: targetDate, row: fixedLoc.row, col: fixedLoc.col, address: fixedLoc.address }],
          allMonthDates,
          pos.direction === 'down' ? 'rows' : 'columns',
          pos.step
        );
        resolvedItems.push({
          businessId,
          sheet: fixedLoc.sheet,
          address: fixedLoc.address,
          color,
          matchedDays: rangeSummary.matchedDays,
          totalDaysInMonth: rangeSummary.totalDaysInMonth,
          firstDate: rangeSummary.firstDate,
          lastDate: rangeSummary.lastDate,
          firstAddress: rangeSummary.firstAddress,
          lastAddress: rangeSummary.lastAddress,
          spacingText: rangeSummary.spacingText,
          missingDates: rangeSummary.missingDates,
          crossMonthVerified,
        });
        highlights.push({
          businessId,
          label,
          address: fixedLoc.address,
          targetDate,
          row: fixedLoc.row,
          col: fixedLoc.col,
          endRow: fixedLoc.row,
          endCol: fixedCoordEnd(fixedLoc.col),
          sheet: fixedLoc.sheet,
          color,
          matchedDays: rangeSummary.matchedDays,
          totalDaysInMonth: rangeSummary.totalDaysInMonth,
          firstDate: rangeSummary.firstDate,
          lastDate: rangeSummary.lastDate,
          firstAddress: rangeSummary.firstAddress,
          lastAddress: rangeSummary.lastAddress,
          spacingText: rangeSummary.spacingText,
          missingDates: rangeSummary.missingDates,
          rangeCells: rangeCells.length ? rangeCells : [{ row: fixedLoc.row, col: fixedLoc.col, endRow: fixedLoc.row, endCol: fixedLoc.col }],
        });
        continue;
      }

      const id = extractIdentity(item);
      if (!id) {
        resolvedItems.push({
          businessId,
          error: { code: positionEngine.ERROR_CODES.IdentityMismatch, message: '填写位置配置无效，请重新录制' },
        });
        continue;
      }

      const sheetCheck = positionEngine.resolveSheetName(id.sheet, targetDate, sheetNames);
      if (!sheetCheck.ok) {
        resolvedItems.push({
          businessId,
          error: { code: sheetCheck.code, message: sheetCheck.message },
        });
        continue;
      }

      let targetSnapshot;
      try {
        targetSnapshot = await getSnapshotForSheet(sheetCheck.sheetName);
      } catch (error) {
        resolvedItems.push({
          businessId,
          error: { code: error.code || 'SheetMissing', message: error.message },
        });
        continue;
      }

      const located = positionEngine.locate(targetSnapshot, id, targetDate);
      if (!located.ok) {
        resolvedItems.push({
          businessId,
          error: { code: located.code, message: located.message },
        });
        continue;
      }

      const rangeCells = [];
      const matchedEntries = [];
      for (const iso of allMonthDates) {
        const dayLoc = positionEngine.locate(targetSnapshot, id, iso);
        if (!dayLoc.ok) continue;
        const dayEff = gridSnapshot.effectiveCell(targetSnapshot, dayLoc.row, dayLoc.col);
        matchedEntries.push({ date: iso, row: dayLoc.row, col: dayLoc.col, address: dayLoc.address });
        rangeCells.push({
          row: dayLoc.row,
          col: dayLoc.col,
          endRow: dayEff.merge ? dayEff.merge.endRow : dayLoc.row,
          endCol: dayEff.merge ? dayEff.merge.endCol : dayLoc.col,
        });
      }
      const rangeSummary = summarizeRange(
        matchedEntries.length ? matchedEntries : [{ date: targetDate, row: located.row, col: located.col, address: located.address }],
        allMonthDates,
        id.axis,
        id.date?.span || 1
      );
      const eff = gridSnapshot.effectiveCell(targetSnapshot, located.row, located.col);
      resolvedItems.push({
        businessId,
        sheet: located.sheet,
        address: located.address,
        color,
        matchedDays: rangeSummary.matchedDays,
        totalDaysInMonth: rangeSummary.totalDaysInMonth,
        firstDate: rangeSummary.firstDate,
        lastDate: rangeSummary.lastDate,
        firstAddress: rangeSummary.firstAddress,
        lastAddress: rangeSummary.lastAddress,
        spacingText: rangeSummary.spacingText,
        missingDates: rangeSummary.missingDates,
        crossMonthVerified,
      });
      highlights.push({
        businessId,
        label,
        address: located.address,
        targetDate,
        row: located.row,
        col: located.col,
        endRow: eff.merge ? eff.merge.endRow : located.row,
        endCol: eff.merge ? eff.merge.endCol : located.col,
        sheet: located.sheet,
        color,
        matchedDays: rangeSummary.matchedDays,
        totalDaysInMonth: rangeSummary.totalDaysInMonth,
        firstDate: rangeSummary.firstDate,
        lastDate: rangeSummary.lastDate,
        firstAddress: rangeSummary.firstAddress,
        lastAddress: rangeSummary.lastAddress,
        spacingText: rangeSummary.spacingText,
        missingDates: rangeSummary.missingDates,
        rangeCells: rangeCells.length ? rangeCells : [{
          row: located.row,
          col: located.col,
          endRow: eff.merge ? eff.merge.endRow : located.row,
          endCol: eff.merge ? eff.merge.endCol : located.col,
        }],
      });
    }

    const locatedSheets = [...new Set(resolvedItems.filter(r => r.sheet).map(r => r.sheet))];
    const primarySheet = locatedSheets.length === 1 ? locatedSheets[0] : activeSnapshot.sheetName;

    if (request.highlight !== false && (reuseVisible || request.highlight === true) && highlights.length > 0) {
      if (primarySheet && primarySheet !== activeSnapshot.sheetName) {
        await this.trySelectSheet(page, config, primarySheet);
      }
      const frame = await this.resolveFrame(page, config);
      this.previewToken = crypto.randomUUID().replaceAll('-', '');
      await frame.evaluate(installRecorderPage, {
        token: this.previewToken,
        bannerState: {
          capturing: false,
          standalonePreview: true,
          stepText: '已高亮预览各业务的填写位置（只读）',
          echoText: '',
          status: 'waiting',
          showPrev: false,
          showSkip: false,
          cancelLabel: '关闭高亮 (Esc)',
        },
      });
      await frame.evaluate(renderHighlightsPage, {
        token: this.previewToken,
        highlights,
        activeSheetName: primarySheet,
      });
    }

    return {
      date: targetDate,
      dateReason: dateChoice.reason,
      sheet: primarySheet,
      items: resolvedItems,
      highlights,
    };
  }

  async preview(config, request = {}) {
    if (request.clear === true) {
      return this.clearPreview();
    }
    const result = await this.previewInternal(config, request);
    return {
      date: result.date,
      dateReason: result.dateReason,
      sheet: result.sheet,
      items: result.items,
    };
  }
}

function fixedCoordEnd(v) {
  return v;
}

module.exports = {
  PositionRecorder,
  beijingToday,
  addDaysIso,
  daysBetweenIso,
  nextMonthFirstDay,
  monthDates,
  summarizeRange,
  findCurrentMonthSheet,
  inferFixedPosition,
  locateFixedPosition,
  choosePreviewDate,
  installRecorderPage,
  updateRecorderPage,
  readRecorderPageState,
  renderHighlightsPage,
  clearRecorderPage,
  switchSheetInPage,
};
