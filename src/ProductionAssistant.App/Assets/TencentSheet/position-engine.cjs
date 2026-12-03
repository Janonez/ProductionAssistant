'use strict';

const { mergeAt, effectiveCell, effectiveText } = require('./grid-snapshot.cjs');
const { columnName, addressParts, dateParts } = require('./core.js');

const ERROR_CODES = Object.freeze({
  NotDataCell: 'NotDataCell',
  DateAxisNotFound: 'DateAxisNotFound',
  RowAmbiguous: 'RowAmbiguous',
  SheetMissing: 'SheetMissing',
  SheetAmbiguous: 'SheetAmbiguous',
  RowNotFound: 'RowNotFound',
  DateNotFound: 'DateNotFound',
  DateAmbiguous: 'DateAmbiguous',
  SubHeaderMismatch: 'SubHeaderMismatch',
  IdentityMismatch: 'IdentityMismatch',
  UnsupportedGrid: 'UnsupportedGrid',
  CoordinateOutOfBounds: 'CoordinateOutOfBounds',
});

const SERIAL_HEADER_NAMES = new Set(['序号', '编号', 'no', 'no.', '#', 'id', '项次']);

const WEEKDAY_WORD_RE = /^(?:星期[一二三四五六日天]|周[一二三四五六日天]|礼拜[一二三四五六日天]|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/i;

const TRAILING_WEEKDAY_PAREN_RE = /(?:\((?:星期[一二三四五六日天]|周[一二三四五六日天]|礼拜[一二三四五六日天]|[一二三四五六日天]|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)\)|\[(?:星期[一二三四五六日天]|周[一二三四五六日天]|礼拜[一二三四五六日天]|[一二三四五六日天]|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)\])$/i;

const TRAILING_WEEKDAY_BARE_RE = /(?:星期[一二三四五六日天]|周[一二三四五六日天]|礼拜[一二三四五六日天]|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/i;

function formatHumanDate(targetDate) {
  if (typeof targetDate !== 'string') return String(targetDate ?? '');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(targetDate);
  if (!m) return targetDate;
  return `${Number(m[2])}月${Number(m[3])}日`;
}

function formatPositionError(code, context = {}) {
  const path = Array.isArray(context.pathLabels)
    ? context.pathLabels.join(' / ')
    : (context.path || '');
  const sheetName = context.sheetName || '';
  const dateLabel = context.dateLabel || (context.date ? formatHumanDate(context.date) : '');
  const axisLabel = context.axis === 'rows' ? '这一行' : '这一列';

  switch (code) {
    case ERROR_CODES.NotDataCell:
      return '请点要填数的格子，不要点表头';
    case ERROR_CODES.DateAxisNotFound:
      return '没找到日期表头，请再点一下明天这个业务的格子';
    case ERROR_CODES.RowAmbiguous:
      if (context.phase === 'identify') {
        return '这一行和其他行名称相同，无法区分，将按固定间隔定位';
      }
      return `表中存在多行「${path}」，无法唯一区分，请检查表头或重新录制`;
    case ERROR_CODES.SheetMissing:
      return `没找到「${sheetName}」工作表，请确认文档已建好本月表`;
    case ERROR_CODES.SheetAmbiguous:
      return `存在多个名为「${sheetName}」的工作表，无法唯一确定`;
    case ERROR_CODES.RowNotFound:
      return `表中找不到「${path}」这一行，表头可能被修改，请重新录制`;
    case ERROR_CODES.DateNotFound:
      return `表中找不到 ${dateLabel} ${axisLabel}`;
    case ERROR_CODES.DateAmbiguous:
      return `表中存在多个 ${dateLabel}，无法唯一确定`;
    case ERROR_CODES.SubHeaderMismatch:
    case ERROR_CODES.IdentityMismatch:
      return '表格结构与录制时不一致，已停止填写，请重新录制';
    case ERROR_CODES.UnsupportedGrid:
      return '当前工作表包含暂不支持的结构（如透视表或无效快照），请改用固定间隔定位';
    case ERROR_CODES.CoordinateOutOfBounds:
      return '所选单元格超出工作表快照范围';
    default:
      return context.message || '表格定位失败，请重试或重新录制';
  }
}

function fail(code, context = {}, details = undefined) {
  const result = {
    ok: false,
    code,
    message: formatPositionError(code, context),
  };
  if (details !== undefined) result.details = details;
  return result;
}

function toA1(row, col) {
  if (!Number.isInteger(row) || row < 0 || !Number.isInteger(col) || col < 0) {
    throw Error('单元格行列索引无效');
  }
  return `${columnName(col + 1)}${row + 1}`;
}

function fromA1(address) {
  const parts = addressParts(address);
  return { row: parts.row - 1, col: parts.column - 1 };
}

function toHalfWidth(text) {
  const raw = String(text ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '');
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code === 0x3000) {
      out += ' ';
    } else if (code >= 0xFF01 && code <= 0xFF5E) {
      out += String.fromCharCode(code - 0xFEE0);
    } else {
      out += raw[i];
    }
  }
  return out;
}

function normalizeLabel(text) {
  const cleaned = String(text ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u00A0\u3000]/g, ' ');
  const joined = cleaned.replace(/[ \t]*(?:\r?\n[ \t]*)+/g, (match, offset, str) => {
    const prev = offset > 0 ? str[offset - 1] : '';
    const next = offset + match.length < str.length ? str[offset + match.length] : '';
    return /[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next) ? ' ' : '';
  });
  return joined.replace(/[ \t]+/g, ' ').trim();
}

function normalizeLabelForMatch(text) {
  return toHalfWidth(normalizeLabel(text)).replace(/\s+/g, ' ').trim();
}

function isPureNumber(text) {
  const s = toHalfWidth(String(text ?? '')).trim();
  if (!s) return false;
  return /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)%?$/.test(s);
}

function isDataPlaceholder(text) {
  const s = toHalfWidth(String(text ?? '')).trim();
  return s === '' || s === '-' || s === '—' || s === '/' || isPureNumber(s);
}

function createGridAccessor(snapshot) {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !Array.isArray(snapshot.cells) ||
    !Array.isArray(snapshot.merges) ||
    !Number.isInteger(snapshot.rowCount) ||
    !Number.isInteger(snapshot.colCount) ||
    snapshot.rowCount < 1 ||
    snapshot.colCount < 1 ||
    snapshot.cells.length < snapshot.rowCount
  ) {
    return { ok: false, error: fail(ERROR_CODES.UnsupportedGrid) };
  }
  if (snapshot.hasPivotTable === true) {
    return { ok: false, error: fail(ERROR_CODES.UnsupportedGrid) };
  }

  const { rowCount, colCount, cells, merges } = snapshot;
  for (let r = 0; r < rowCount; r++) {
    if (!Array.isArray(cells[r])) {
      return { ok: false, error: fail(ERROR_CODES.UnsupportedGrid) };
    }
  }

  const mergeByCell = new Map();
  for (const m of merges) {
    if (!m || typeof m !== 'object') continue;
    const { startRow, endRow, startCol, endCol } = m;
    if (
      ![startRow, endRow, startCol, endCol].every(n => Number.isInteger(n) && n >= 0) ||
      endRow < startRow ||
      endCol < startCol ||
      endRow >= rowCount ||
      endCol >= colCount
    ) {
      continue;
    }
    const normalizedMerge = { startRow, endRow, startCol, endCol };
    for (let r = startRow; r <= endRow; r++) {
      const rowOffset = r * colCount;
      for (let c = startCol; c <= endCol; c++) {
        mergeByCell.set(rowOffset + c, normalizedMerge);
      }
    }
  }

  function getMerge(r, c) {
    if (r < 0 || r >= rowCount || c < 0 || c >= colCount) return null;
    return mergeByCell.get(r * colCount + c) || null;
  }

  function getEffective(r, c) {
    if (r < 0 || r >= rowCount || c < 0 || c >= colCount) {
      return { text: '', merge: null, originRow: r, originCol: c };
    }
    const merge = getMerge(r, c);
    if (!merge) {
      const raw = cells[r][c];
      return { text: raw === undefined || raw === null ? '' : String(raw), merge: null, originRow: r, originCol: c };
    }
    const raw = cells[merge.startRow][merge.startCol];
    return {
      text: raw === undefined || raw === null ? '' : String(raw),
      merge,
      originRow: merge.startRow,
      originCol: merge.startCol,
    };
  }

  return {
    ok: true,
    grid: {
      snapshot,
      rowCount,
      colCount,
      getMerge,
      getEffective,
      effectiveText: (r, c) => (mergeByCell.size ? getEffective(r, c).text : effectiveText(snapshot, r, c)),
      effectiveCell: (r, c) => (mergeByCell.size ? getEffective(r, c) : effectiveCell(snapshot, r, c)),
      mergeAt: (r, c) => (mergeByCell.size ? getMerge(r, c) : mergeAt(snapshot, r, c)),
    },
  };
}

function parseSheetDate(sheetName) {
  if (typeof sheetName !== 'string' || !sheetName.trim()) {
    return { year: null, month: null, mode: 'fixed' };
  }

  const cnRe = /(\d{4}|\d{2})年(\d{1,2})月/g;
  let match;
  while ((match = cnRe.exec(sheetName)) !== null) {
    const yStr = match[1];
    const mStr = match[2];
    const year = yStr.length === 4 ? Number(yStr) : 2000 + Number(yStr);
    const month = Number(mStr);
    if (year >= 1900 && year <= 2100 && month >= 1 && month <= 12) {
      return {
        year,
        month,
        mode: 'monthly',
        kind: 'cn',
        yearDigits: yStr.length,
        monthRaw: mStr,
        sep: '',
        matchIndex: match.index,
        matchLength: match[0].length,
      };
    }
  }

  const sepRe = /(\d{4})([-/.])(\d{1,2})(?!\d|[-/.]\d)/g;
  while ((match = sepRe.exec(sheetName)) !== null) {
    if (match.index > 0 && /\d/.test(sheetName[match.index - 1])) continue;
    const yStr = match[1];
    const sep = match[2];
    const mStr = match[3];
    const year = Number(yStr);
    const month = Number(mStr);
    if (year >= 1900 && year <= 2100 && month >= 1 && month <= 12) {
      return {
        year,
        month,
        mode: 'monthly',
        kind: 'sep',
        yearDigits: 4,
        monthRaw: mStr,
        sep,
        matchIndex: match.index,
        matchLength: match[0].length,
      };
    }
  }

  const yearOnlyMatch = /(?:^|[^\d])(\d{4})年/.exec(sheetName);
  if (yearOnlyMatch) {
    const year = Number(yearOnlyMatch[1]);
    if (year >= 1900 && year <= 2100) {
      return { year, month: null, mode: 'fixed' };
    }
  }

  return { year: null, month: null, mode: 'fixed' };
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildSheetTemplate(sheetName, sheetNames = []) {
  const parsed = parseSheetDate(sheetName);
  if (parsed.mode !== 'monthly') {
    return { template: sheetName, sample: sheetName };
  }

  const prefix = sheetName.slice(0, parsed.matchIndex);
  const suffix = sheetName.slice(parsed.matchIndex + parsed.matchLength);
  const yearToken = parsed.yearDigits === 4 ? '{yyyy}' : '{yy}';

  let monthToken = null;
  if (parsed.monthRaw.length === 2 && parsed.monthRaw.startsWith('0')) {
    monthToken = '{MM}';
  } else if (parsed.monthRaw.length === 1) {
    monthToken = '{M}';
  } else {
    const siblingPattern = parsed.kind === 'cn'
      ? new RegExp(`^${escapeRegex(prefix)}(?:\\d{${parsed.yearDigits}})年(\\d{1,2})月${escapeRegex(suffix)}$`)
      : new RegExp(`^${escapeRegex(prefix)}\\d{4}${escapeRegex(parsed.sep)}(\\d{1,2})${escapeRegex(suffix)}$`);

    let sawUnpadded = false;
    let sawZeroPadded = false;
    if (Array.isArray(sheetNames)) {
      for (const sibling of sheetNames) {
        if (typeof sibling !== 'string') continue;
        const m = siblingPattern.exec(sibling);
        if (!m) continue;
        const mStr = m[1];
        const mVal = Number(mStr);
        if (mVal < 1 || mVal > 9) continue;
        if (mStr.length === 2 && mStr.startsWith('0')) sawZeroPadded = true;
        else if (mStr.length === 1) sawUnpadded = true;
      }
    }
    if (sawUnpadded && !sawZeroPadded) monthToken = '{M}';
    else if (sawZeroPadded && !sawUnpadded) monthToken = '{MM}';
    else monthToken = parsed.kind === 'cn' ? '{M}' : '{MM}';
  }

  const middle = parsed.kind === 'cn'
    ? `${yearToken}年${monthToken}月`
    : `${yearToken}${parsed.sep}${monthToken}`;
  return {
    template: `${prefix}${middle}${suffix}`,
    sample: sheetName,
  };
}

function renderSheetTemplate(template, targetDate) {
  if (typeof template !== 'string' || !template) {
    throw Error('工作表模板无效');
  }
  const { year, month } = dateParts(targetDate);
  const tokens = {
    yyyy: String(year),
    yy: String(year).slice(-2),
    MM: String(month).padStart(2, '0'),
    M: String(month),
  };
  return template.replace(/\{(yyyy|yy|MM|M)\}/g, (_, key) => tokens[key]);
}

function resolveSheetName(sheetSpec, targetDate, sheetNames = []) {
  const template = typeof sheetSpec === 'string' ? sheetSpec : sheetSpec?.template;
  if (typeof template !== 'string' || !template) {
    return fail(ERROR_CODES.SheetMissing, { sheetName: '' });
  }
  const expected = renderSheetTemplate(template, targetDate);
  if (Array.isArray(sheetNames) && sheetNames.length > 0) {
    const matches = sheetNames.filter(name => name === expected);
    if (matches.length === 0) {
      return fail(ERROR_CODES.SheetMissing, { sheetName: expected });
    }
    if (matches.length > 1) {
      return fail(ERROR_CODES.SheetAmbiguous, { sheetName: expected });
    }
  }
  return { ok: true, sheetName: expected };
}

function normalizeDateText(raw) {
  let s = toHalfWidth(String(raw ?? '')).replace(/\s+/g, '');
  if (!s) return '';
  for (let i = 0; i < 2; i++) {
    const next = s
      .replace(TRAILING_WEEKDAY_PAREN_RE, '')
      .replace(TRAILING_WEEKDAY_BARE_RE, '');
    if (next === s) break;
    s = next;
  }
  return s;
}

function isValidCalendarDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function toIsoDate(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function dateFormatFamily(format) {
  if (typeof format !== 'string') return '';
  if (/^\{yyyy\}年\{M+\}月\{d+\}日$/.test(format)) return 'ymd-cn';
  if (/^\{yy\}年\{M+\}月\{d+\}日$/.test(format)) return 'yy-cn';
  if (/^\{M+\}月\{d+\}日$/.test(format)) return 'md-cn';
  if (/^\{yyyy\}-\{M+\}-\{d+\}$/.test(format)) return 'ymd-dash';
  if (/^\{yyyy\}\/\{M+\}\/\{d+\}$/.test(format)) return 'ymd-slash';
  if (/^\{yyyy\}\.\{M+\}\.\{d+\}$/.test(format)) return 'ymd-dot';
  if (/^\{M+\}\/\{d+\}$/.test(format)) return 'md-slash';
  if (/^\{M+\}-\{d+\}$/.test(format)) return 'md-dash';
  if (/^\{M+\}\.\{d+\}$/.test(format)) return 'md-dot';
  if (/^\{d+\}日$/.test(format)) return 'd-cn';
  if (/^\{d+\}$/.test(format)) return 'd-bare';
  return format;
}

function makeParsedDate(year, month, day, family, mRaw, dRaw, yDigits = 4) {
  if (!isValidCalendarDate(year, month, day)) return null;
  const mTok = mRaw && mRaw.length === 2 && mRaw[0] === '0' ? '{MM}' : '{M}';
  const dTok = dRaw && dRaw.length === 2 && dRaw[0] === '0' ? '{dd}' : '{d}';
  const yTok = yDigits === 2 ? '{yy}' : '{yyyy}';
  let format;
  switch (family) {
    case 'ymd-cn':
    case 'yy-cn':
      format = `${yTok}年${mTok}月${dTok}日`;
      break;
    case 'md-cn':
      format = `${mTok}月${dTok}日`;
      break;
    case 'ymd-dash':
      format = `${yTok}-${mTok}-${dTok}`;
      break;
    case 'ymd-slash':
      format = `${yTok}/${mTok}/${dTok}`;
      break;
    case 'ymd-dot':
      format = `${yTok}.${mTok}.${dTok}`;
      break;
    case 'md-slash':
      format = `${mTok}/${dTok}`;
      break;
    case 'md-dash':
      format = `${mTok}-${dTok}`;
      break;
    case 'md-dot':
      format = `${mTok}.${dTok}`;
      break;
    case 'd-cn':
      format = `${dTok}日`;
      break;
    case 'd-bare':
      format = dTok;
      break;
    default:
      return null;
  }
  return {
    date: toIsoDate(year, month, day),
    year,
    month,
    day,
    monthRaw: mRaw || '',
    dayRaw: dRaw || '',
    format,
    family,
  };
}

function parseDateText(raw, context = {}) {
  const half = toHalfWidth(String(raw ?? '')).replace(/\s+/g, '');
  const norm = normalizeDateText(raw);
  if (!norm) return null;
  const hadWeekdaySuffix = norm !== half;

  let m;
  if ((m = /^(\d{4}|\d{2})年(\d{1,2})月(\d{1,2})日$/.exec(norm))) {
    const yStr = m[1];
    const year = yStr.length === 2 ? 2000 + Number(yStr) : Number(m[1]);
    return makeParsedDate(year, Number(m[2]), Number(m[3]), yStr.length === 2 ? 'yy-cn' : 'ymd-cn', m[2], m[3], yStr.length);
  }
  if ((m = /^(\d{1,2})月(\d{1,2})日$/.exec(norm))) {
    if (!Number.isInteger(context.year)) return null;
    return makeParsedDate(context.year, Number(m[1]), Number(m[2]), 'md-cn', m[1], m[2]);
  }
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(norm))) {
    return makeParsedDate(Number(m[1]), Number(m[2]), Number(m[3]), 'ymd-dash', m[2], m[3]);
  }
  if ((m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(norm))) {
    return makeParsedDate(Number(m[1]), Number(m[2]), Number(m[3]), 'ymd-slash', m[2], m[3]);
  }
  if ((m = /^(\d{4})\.(\d{1,2})\.(\d{1,2})$/.exec(norm))) {
    return makeParsedDate(Number(m[1]), Number(m[2]), Number(m[3]), 'ymd-dot', m[2], m[3]);
  }
  if ((m = /^(\d{1,2})\/(\d{1,2})$/.exec(norm))) {
    if (!Number.isInteger(context.year)) return null;
    return makeParsedDate(context.year, Number(m[1]), Number(m[2]), 'md-slash', m[1], m[2]);
  }
  if ((m = /^(\d{1,2})-(\d{1,2})$/.exec(norm))) {
    if (!Number.isInteger(context.year)) return null;
    return makeParsedDate(context.year, Number(m[1]), Number(m[2]), 'md-dash', m[1], m[2]);
  }
  if ((m = /^(\d{1,2})\.(\d{1,2})$/.exec(norm))) {
    if (!context.allowDotMonthDay && !hadWeekdaySuffix) return null;
    if (!Number.isInteger(context.year)) return null;
    return makeParsedDate(context.year, Number(m[1]), Number(m[2]), 'md-dot', m[1], m[2]);
  }
  if ((m = /^(\d{1,2})日$/.exec(norm))) {
    if (!Number.isInteger(context.year) || !Number.isInteger(context.month)) return null;
    return makeParsedDate(context.year, context.month, Number(m[1]), 'd-cn', null, m[1]);
  }
  if (context.allowBareDay === true && (m = /^(\d{1,2})$/.exec(norm))) {
    if (!Number.isInteger(context.year) || !Number.isInteger(context.month)) return null;
    const day = Number(m[1]);
    if (day < 1 || day > 31) return null;
    return makeParsedDate(context.year, context.month, day, 'd-bare', null, m[1]);
  }
  return null;
}

function axisLineCount(grid, axis) {
  return axis === 'columns' ? grid.rowCount : grid.colCount;
}

function axisPosCount(grid, axis) {
  return axis === 'columns' ? grid.colCount : grid.rowCount;
}

function axisCell(grid, axis, line, pos) {
  return axis === 'columns' ? grid.getEffective(line, pos) : grid.getEffective(pos, line);
}

function axisMergeSpan(merge, axis, pos) {
  if (!merge) {
    return { start: pos, end: pos, lineStart: null, lineEnd: null };
  }
  return axis === 'columns'
    ? { start: merge.startCol, end: merge.endCol, lineStart: merge.startRow, lineEnd: merge.endRow }
    : { start: merge.startRow, end: merge.endRow, lineStart: merge.startCol, lineEnd: merge.endCol };
}

function unifyLineFormat(family, entries) {
  let hasSingleMonth = false;
  let hasPaddedMonth = false;
  let hasSingleDay = false;
  let hasPaddedDay = false;
  for (const { parsed } of entries) {
    if (parsed.monthRaw) {
      if (parsed.monthRaw.length === 1) hasSingleMonth = true;
      else if (parsed.monthRaw.startsWith('0')) hasPaddedMonth = true;
    }
    if (parsed.dayRaw) {
      if (parsed.dayRaw.length === 1) hasSingleDay = true;
      else if (parsed.dayRaw.startsWith('0')) hasPaddedDay = true;
    }
  }
  const defaultPad = family === 'ymd-dash';
  const mTok = hasSingleMonth ? '{M}' : hasPaddedMonth ? '{MM}' : defaultPad ? '{MM}' : '{M}';
  const dTok = hasSingleDay ? '{d}' : hasPaddedDay ? '{dd}' : defaultPad ? '{dd}' : '{d}';
  switch (family) {
    case 'ymd-cn': return `{yyyy}年${mTok}月${dTok}日`;
    case 'yy-cn': return `{yy}年${mTok}月${dTok}日`;
    case 'md-cn': return `${mTok}月${dTok}日`;
    case 'ymd-dash': return `{yyyy}-${mTok}-${dTok}`;
    case 'ymd-slash': return `{yyyy}/${mTok}/${dTok}`;
    case 'ymd-dot': return `{yyyy}.${mTok}.${dTok}`;
    case 'md-slash': return `${mTok}/${dTok}`;
    case 'md-dash': return `${mTok}-${dTok}`;
    case 'md-dot': return `${mTok}.${dTok}`;
    case 'd-cn': return `${dTok}日`;
    case 'd-bare': return dTok;
    default: return entries[0].parsed.format;
  }
}

function buildLineSlots(grid, axis, lineIndex) {
  const count = axisPosCount(grid, axis);
  const slots = [];
  let pos = 0;
  while (pos < count) {
    const eff = axisCell(grid, axis, lineIndex, pos);
    const span = axisMergeSpan(eff.merge, axis, pos);
    const endPos = Math.min(count - 1, Math.max(pos, span.end));
    slots.push({
      startPos: pos,
      endPos,
      width: endPos - pos + 1,
      text: eff.text,
      merge: eff.merge,
    });
    pos = endPos + 1;
  }
  return slots;
}

function isMonotonicDateSequence(entries) {
  if (entries.length < 2) return false;
  const distinctDates = new Set();
  let prevDate = null;
  for (const entry of entries) {
    const d = entry.parsed.date;
    if (prevDate && d < prevDate) return false;
    distinctDates.add(d);
    prevDate = d;
  }
  return distinctDates.size >= 2;
}

function daysBetweenIso(isoA, isoB) {
  const a = Date.parse(`${isoA}T00:00:00Z`);
  const b = Date.parse(`${isoB}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

function hasSerialHeaderBefore(slots, firstNumberSlotIndex) {
  for (let i = firstNumberSlotIndex - 1; i >= 0; i--) {
    const label = normalizeLabelForMatch(slots[i].text);
    if (!label) continue;
    return SERIAL_HEADER_NAMES.has(label.toLowerCase());
  }
  return false;
}

function parseDateLine(grid, axis, lineIndex, context = {}) {
  const slots = buildLineSlots(grid, axis, lineIndex);
  const baseYear = Number.isInteger(context.year) ? context.year : null;
  const baseMonth = Number.isInteger(context.month) ? context.month : null;

  // 1. Try explicit (non-decimal, non-bare-day) date formats grouped by family.
  const groups = new Map();
  const yearCarryByFamily = new Map();
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (!slot.text || !slot.text.trim()) continue;
    // Check both with baseYear and with carried year if Dec -> Jan rollover occurs.
    let parsed = parseDateText(slot.text, { year: baseYear, month: baseMonth, allowBareDay: false, allowDotMonthDay: false });
    if (!parsed) continue;

    const fam = parsed.family;
    if (fam.startsWith('md-') && baseYear !== null) {
      const carry = yearCarryByFamily.get(fam);
      if (carry) {
        if (carry.lastMonth === 12 && parsed.month === 1) {
          carry.year += 1;
        }
        if (carry.year !== baseYear) {
          parsed = parseDateText(slot.text, { year: carry.year, month: baseMonth, allowBareDay: false, allowDotMonthDay: false }) || parsed;
        }
        carry.lastMonth = parsed.month;
      } else {
        yearCarryByFamily.set(fam, { year: baseYear, lastMonth: parsed.month });
      }
    }

    if (!groups.has(fam)) groups.set(fam, []);
    groups.get(fam).push({ slot, parsed, slotIndex: i });
  }

  let best = null;
  for (const [family, entries] of groups.entries()) {
    if (!isMonotonicDateSequence(entries)) continue;
    if (
      !best ||
      entries.length > best.entries.length ||
      (entries.length === best.entries.length && entries[0].slot.startPos < best.entries[0].slot.startPos)
    ) {
      best = { family, entries };
    }
  }

  if (best) {
    return {
      lineIndex,
      axis,
      family: best.family,
      format: unifyLineFormat(best.family, best.entries),
      isBareDay: false,
      slots: best.entries.map(e => ({ ...e.slot, parsed: e.parsed })),
      firstDatePos: best.entries[0].slot.startPos,
      lastDatePos: best.entries[best.entries.length - 1].slot.endPos,
    };
  }

  // 2. Try M.d (e.g. 12.1, 12.2, 12.3) when year is known and >= 3 strictly consecutive calendar days appear.
  if (baseYear !== null) {
    const dotEntries = [];
    let dotYear = baseYear;
    let prevMonth = null;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!slot.text || !slot.text.trim()) continue;
      let parsed = parseDateText(slot.text, { year: dotYear, allowDotMonthDay: true });
      if (parsed && parsed.family === 'md-dot') {
        if (prevMonth === 12 && parsed.month === 1) {
          dotYear += 1;
          parsed = parseDateText(slot.text, { year: dotYear, allowDotMonthDay: true }) || parsed;
        }
        prevMonth = parsed.month;
        dotEntries.push({ slot, parsed, slotIndex: i });
      }
    }
    if (dotEntries.length >= 3 && !hasSerialHeaderBefore(slots, dotEntries[0].slotIndex)) {
      let maxStreak = 1;
      let streak = 1;
      let validMonotonic = true;
      for (let i = 1; i < dotEntries.length; i++) {
        const diff = daysBetweenIso(dotEntries[i - 1].parsed.date, dotEntries[i].parsed.date);
        if (diff < 0) {
          validMonotonic = false;
          break;
        }
        if (diff === 1) {
          streak += 1;
          if (streak > maxStreak) maxStreak = streak;
        } else if (diff > 1) {
          streak = 1;
        }
      }
      if (validMonotonic && maxStreak >= 3) {
        return {
          lineIndex,
          axis,
          family: 'md-dot',
          format: unifyLineFormat('md-dot', dotEntries),
          isBareDay: false,
          slots: dotEntries.map(e => ({ ...e.slot, parsed: e.parsed })),
          firstDatePos: dotEntries[0].slot.startPos,
          lastDatePos: dotEntries[dotEntries.length - 1].slot.endPos,
        };
      }
    }
  }

  // 3. Try pure numeric days (1..31) when allowed and >= 3 consecutive incrementing integers appear.
  if (context.allowBareDay !== false && baseYear !== null && baseMonth !== null) {
    const bareEntries = [];
    let hasOutOfRangeNumber = false;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const rawHalf = toHalfWidth(slot.text).trim();
      if (!rawHalf) continue;
      if (isPureNumber(rawHalf)) {
        if (!/^\d{1,2}$/.test(rawHalf)) {
          hasOutOfRangeNumber = true;
          break;
        }
        const n = Number(rawHalf);
        if (n < 1 || n > 31) {
          hasOutOfRangeNumber = true;
          break;
        }
        const parsed = parseDateText(rawHalf, { year: baseYear, month: baseMonth, allowBareDay: true });
        if (!parsed) {
          hasOutOfRangeNumber = true;
          break;
        }
        bareEntries.push({ slot, parsed, slotIndex: i });
      }
    }

    if (!hasOutOfRangeNumber && bareEntries.length >= 3 && !hasSerialHeaderBefore(slots, bareEntries[0].slotIndex)) {
      let maxStreak = 1;
      let streak = 1;
      let validMonotonic = true;
      for (let i = 1; i < bareEntries.length; i++) {
        const diff = bareEntries[i].parsed.day - bareEntries[i - 1].parsed.day;
        if (diff < 0) {
          validMonotonic = false;
          break;
        }
        if (diff === 1 && bareEntries[i].slotIndex === bareEntries[i - 1].slotIndex + 1) {
          streak += 1;
          if (streak > maxStreak) maxStreak = streak;
        } else if (diff > 0) {
          streak = 1;
        }
      }
      if (validMonotonic && maxStreak >= 3) {
        return {
          lineIndex,
          axis,
          family: 'd-bare',
          format: unifyLineFormat('d-bare', bareEntries),
          isBareDay: true,
          slots: bareEntries.map(e => ({ ...e.slot, parsed: e.parsed })),
          firstDatePos: bareEntries[0].slot.startPos,
          lastDatePos: bareEntries[bareEntries.length - 1].slot.endPos,
        };
      }
    }
  }

  return null;
}

function collectRawPathLabels(grid, axis, targetLine, firstDatePos, dateLineIndex) {
  const labels = [];
  let prevMatchKey = null;
  let pos = 0;
  while (pos < firstDatePos) {
    const eff = axisCell(grid, axis, targetLine, pos);
    const span = axisMergeSpan(eff.merge, axis, pos);
    const nextPos = Math.min(firstDatePos, Math.max(pos + 1, span.end + 1));

    // Skip cross-section titles whose merge spans across the date header line itself.
    if (
      eff.merge &&
      span.lineStart !== null &&
      span.lineEnd !== null &&
      dateLineIndex !== null &&
      span.lineStart <= dateLineIndex &&
      span.lineEnd >= dateLineIndex
    ) {
      pos = nextPos;
      continue;
    }

    const norm = normalizeLabel(eff.text);
    if (norm && !isPureNumber(norm)) {
      const key = normalizeLabelForMatch(norm);
      if (key !== prevMatchKey) {
        labels.push(norm);
        prevMatchKey = key;
      }
    }
    pos = nextPos;
  }
  return labels;
}

function detectSubHeaderLines(grid, axis, dateAxis, limitLine) {
  const subHeaderLines = [];
  const dateSlotCount = dateAxis.slots.length;
  const minCoveredSlots = Math.max(2, Math.ceil(dateSlotCount * 0.5));

  for (let line = dateAxis.lineIndex + 1; line < limitLine; line++) {
    let textCount = 0;
    let numericCount = 0;
    let weekdayOnlyCount = 0;
    let nonWeekdayTextCount = 0;
    const labelSlotMap = new Map();

    for (let sIdx = 0; sIdx < dateSlotCount; sIdx++) {
      const slot = dateAxis.slots[sIdx];
      let pos = slot.startPos;
      while (pos <= slot.endPos) {
        const eff = axisCell(grid, axis, line, pos);
        const span = axisMergeSpan(eff.merge, axis, pos);
        const nextPos = Math.min(slot.endPos + 1, Math.max(pos + 1, span.end + 1));
        const norm = normalizeLabel(eff.text);
        if (norm) {
          if (isPureNumber(norm)) {
            numericCount += 1;
          } else {
            textCount += 1;
            const half = toHalfWidth(norm).trim();
            if (WEEKDAY_WORD_RE.test(half)) {
              weekdayOnlyCount += 1;
            } else {
              nonWeekdayTextCount += 1;
              const key = normalizeLabelForMatch(norm);
              if (!labelSlotMap.has(key)) labelSlotMap.set(key, new Set());
              labelSlotMap.get(key).add(sIdx);
            }
          }
        }
        pos = nextPos;
      }
    }

    if (textCount === 0 && numericCount === 0) {
      const leftLabels = collectRawPathLabels(grid, axis, line, dateAxis.firstDatePos, dateAxis.lineIndex);
      if (leftLabels.length > 0) break;
      continue;
    }

    if (weekdayOnlyCount > 0 && nonWeekdayTextCount === 0 && numericCount === 0) {
      continue;
    }

    if (numericCount > 0 && nonWeekdayTextCount === 0) {
      break;
    }

    const coveredSlots = new Set();
    for (const slotSet of labelSlotMap.values()) {
      if (slotSet.size >= 2) {
        for (const sIdx of slotSet) coveredSlots.add(sIdx);
      }
    }

    const hasMergedSlots = dateAxis.slots.some(s => s.width > 1);
    const leftLabels = collectRawPathLabels(grid, axis, line, dateAxis.firstDatePos, dateAxis.lineIndex);
    const isSubHeader =
      nonWeekdayTextCount >= 2 &&
      nonWeekdayTextCount >= numericCount &&
      coveredSlots.size >= minCoveredSlots &&
      (leftLabels.length === 0 || hasMergedSlots);

    if (isSubHeader) {
      subHeaderLines.push(line);
      continue;
    }

    if (numericCount > 0 || leftLabels.length > 0) {
      break;
    }
  }

  return subHeaderLines;
}

function extractCrossLabels(grid, axis, subHeaderLines, pos) {
  const labels = [];
  let prevKey = null;
  for (const line of subHeaderLines) {
    const eff = axisCell(grid, axis, line, pos);
    const norm = normalizeLabel(eff.text);
    if (!norm || isPureNumber(norm)) continue;
    const key = normalizeLabelForMatch(norm);
    if (key !== prevKey) {
      labels.push(norm);
      prevKey = key;
    }
  }
  return labels;
}

function labelArraysEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (normalizeLabelForMatch(a[i]) !== normalizeLabelForMatch(b[i])) return false;
  }
  return true;
}

function findCoveringSlot(dateAxis, pos) {
  for (const slot of dateAxis.slots) {
    if (pos >= slot.startPos && pos <= slot.endPos) return slot;
  }
  return null;
}

function parseCellCoordinates(grid, cell) {
  let row;
  let col;
  if (typeof cell === 'string') {
    try {
      ({ row, col } = fromA1(cell.trim().toUpperCase()));
    } catch {
      return { ok: false, error: fail(ERROR_CODES.CoordinateOutOfBounds) };
    }
  } else if (cell && typeof cell === 'object' && Number.isInteger(cell.row) && Number.isInteger(cell.col)) {
    row = cell.row;
    col = cell.col;
  } else {
    return { ok: false, error: fail(ERROR_CODES.CoordinateOutOfBounds) };
  }

  if (row < 0 || row >= grid.rowCount || col < 0 || col >= grid.colCount) {
    return { ok: false, error: fail(ERROR_CODES.CoordinateOutOfBounds) };
  }
  return { ok: true, row, col };
}

function hasBlockBreakBefore(grid, axis, line, prevLine, firstDatePos, lastDatePos) {
  if (line <= prevLine + 1) return false;
  for (let l = prevLine + 1; l < line; l++) {
    let anyNonEmpty = false;
    let hasCrossTitleMerge = false;
    const pCount = axisPosCount(grid, axis);
    for (let p = 0; p < pCount; p++) {
      const eff = axisCell(grid, axis, l, p);
      if (eff.text && eff.text.trim()) {
        anyNonEmpty = true;
        if (eff.merge) {
          const span = axisMergeSpan(eff.merge, axis, p);
          if (span.start < firstDatePos && span.end >= firstDatePos) {
            hasCrossTitleMerge = true;
          }
        }
      }
    }
    if (!anyNonEmpty || hasCrossTitleMerge) return true;
  }
  return false;
}

function scanDateLinesForAxis(grid, axis, sheetDateContext, options = {}) {
  const total = axisLineCount(grid, axis);
  const allowBareDay = options.allowBareDay !== false;
  const result = [];
  let lastBareAxis = null;
  for (let line = 0; line < total; line++) {
    const explicitOnly = parseDateLine(grid, axis, line, {
      ...sheetDateContext,
      allowBareDay: false,
    });
    if (explicitOnly) {
      result.push(explicitOnly);
      lastBareAxis = null;
      continue;
    }
    if (!allowBareDay) continue;
    const bare = parseDateLine(grid, axis, line, {
      ...sheetDateContext,
      allowBareDay: true,
    });
    if (!bare) continue;
    if (
      lastBareAxis &&
      !hasBlockBreakBefore(grid, axis, line, lastBareAxis.lineIndex, lastBareAxis.firstDatePos, lastBareAxis.lastDatePos)
    ) {
      continue;
    }
    result.push(bare);
    lastBareAxis = bare;
  }
  return result;
}

function formatIdentitySummary(identity) {
  const pathText = identity.pathLabels.join(' · ');
  const crossText = identity.crossLabels.length ? ` · ${identity.crossLabels.join(' / ')}` : '';
  const axisText = identity.axis === 'rows' ? '按日期找行' : '按日期找列';
  return `${pathText}${crossText} · ${axisText}`;
}

function findDateAxisForCell(grid, targetRow, targetCol, sheetDateContext, allowBareDay) {
  const hDateLines = scanDateLinesForAxis(grid, 'columns', sheetDateContext, { allowBareDay });
  const hByLine = new Map(hDateLines.map(d => [d.lineIndex, d]));

  const hSelf = hByLine.get(targetRow);
  if (hSelf && findCoveringSlot(hSelf, targetCol)) {
    return { status: 'on_date_header' };
  }

  let matchedDateAxis = null;
  let nearestAboveHDateAxis = null;
  let crossedExplicitHDateAxis = false;

  for (let r = targetRow - 1; r >= 0; r--) {
    const hLine = hByLine.get(r);
    if (!hLine) continue;
    if (!nearestAboveHDateAxis) nearestAboveHDateAxis = hLine;
    if (!hLine.isBareDay && targetCol >= hLine.firstDatePos) {
      crossedExplicitHDateAxis = true;
    }
    if (findCoveringSlot(hLine, targetCol)) {
      matchedDateAxis = hLine;
      break;
    }
  }

  if (matchedDateAxis) {
    return { status: 'matched', dateAxis: matchedDateAxis, nearestAboveHDateAxis, crossedExplicitHDateAxis };
  }

  const vAllowBare = allowBareDay && !crossedExplicitHDateAxis;
  const vDateLines = scanDateLinesForAxis(grid, 'rows', sheetDateContext, { allowBareDay: vAllowBare });
  const vByLine = new Map(vDateLines.map(d => [d.lineIndex, d]));

  const vSelf = vByLine.get(targetCol);
  if (vSelf && findCoveringSlot(vSelf, targetRow)) {
    return { status: 'on_date_header' };
  }

  for (let c = targetCol - 1; c >= 0; c--) {
    const vLine = vByLine.get(c);
    if (!vLine) continue;
    if (findCoveringSlot(vLine, targetRow)) {
      return { status: 'matched', dateAxis: vLine, nearestAboveHDateAxis, crossedExplicitHDateAxis };
    }
  }

  return { status: 'none', nearestAboveHDateAxis, crossedExplicitHDateAxis };
}

function identifyInternal(grid, rawRow, rawCol, options = {}) {
  const snapshot = grid.snapshot;
  const eff = grid.getEffective(rawRow, rawCol);
  const targetRow = eff.originRow;
  const targetCol = eff.originCol;
  const sheetDate = parseSheetDate(snapshot.sheetName);

  const sheetDateContext = {
    year: options.year ?? sheetDate.year ?? null,
    month: options.month ?? sheetDate.month ?? null,
  };
  if (options.referenceDate) {
    const ref = dateParts(options.referenceDate);
    sheetDateContext.year = ref.year;
    sheetDateContext.month = ref.month;
  }

  if (!options.allowExistingText) {
    if (eff.text !== '' && !isDataPlaceholder(eff.text)) {
      return fail(ERROR_CODES.NotDataCell);
    }
  }

  // Pass 1: try explicit date axes first so data rows with 1, 2, 3 are never mistaken for bare-day headers.
  let lookup = findDateAxisForCell(grid, targetRow, targetCol, sheetDateContext, false);
  if (lookup.status === 'on_date_header') {
    return fail(ERROR_CODES.NotDataCell);
  }
  if (lookup.status === 'none' && !lookup.crossedExplicitHDateAxis) {
    lookup = findDateAxisForCell(grid, targetRow, targetCol, sheetDateContext, true);
    if (lookup.status === 'on_date_header') {
      return fail(ERROR_CODES.NotDataCell);
    }
  }

  if (lookup.status !== 'matched') {
    if (lookup.nearestAboveHDateAxis && targetCol < lookup.nearestAboveHDateAxis.firstDatePos) {
      return fail(ERROR_CODES.NotDataCell);
    }
    return fail(ERROR_CODES.DateAxisNotFound);
  }

  const matchedDateAxis = lookup.dateAxis;

  const axis = matchedDateAxis.axis;
  const targetLine = axis === 'columns' ? targetRow : targetCol;
  const targetPos = axis === 'columns' ? targetCol : targetRow;

  // Reject if the clicked cell is inside a sub-header line itself.
  const subHeaderLinesIncludingTarget = detectSubHeaderLines(grid, axis, matchedDateAxis, targetLine + 1);
  if (subHeaderLinesIncludingTarget.includes(targetLine)) {
    return fail(ERROR_CODES.NotDataCell);
  }

  const subHeaderLines = subHeaderLinesIncludingTarget;
  const dateSlot = findCoveringSlot(matchedDateAxis, targetPos);
  if (!dateSlot) {
    return fail(ERROR_CODES.DateAxisNotFound);
  }

  const crossLabels = extractCrossLabels(grid, axis, subHeaderLines, targetPos);
  const pathLabels = collectRawPathLabels(grid, axis, targetLine, matchedDateAxis.firstDatePos, matchedDateAxis.lineIndex);
  if (pathLabels.length === 0) {
    return fail(ERROR_CODES.NotDataCell);
  }

  const sheetTemplate = buildSheetTemplate(snapshot.sheetName || '', snapshot.sheetNames || []);
  const identity = {
    version: 1,
    sheet: sheetTemplate,
    axis,
    date: {
      format: matchedDateAxis.format,
      span: dateSlot.width,
      offset: targetPos - dateSlot.startPos,
    },
    crossLabels,
    pathLabels,
    evidence: {
      date: dateSlot.parsed.date,
      address: toA1(targetRow, targetCol),
      sheet: snapshot.sheetName || '',
    },
  };

  return { ok: true, identity, row: targetRow, col: targetCol, subHeaderLines };
}

function locateWithGrid(grid, identity, targetDate, options = {}) {
  const snapshot = grid.snapshot;
  if (!identity || typeof identity !== 'object' || identity.version !== 1 || !identity.sheet || !identity.date) {
    return fail(ERROR_CODES.IdentityMismatch);
  }
  if (identity.axis !== 'columns' && identity.axis !== 'rows') {
    return fail(ERROR_CODES.IdentityMismatch);
  }
  if (!Array.isArray(identity.pathLabels) || identity.pathLabels.length === 0) {
    return fail(ERROR_CODES.IdentityMismatch);
  }

  let parsedTargetDate;
  try {
    parsedTargetDate = dateParts(targetDate);
  } catch {
    return fail(ERROR_CODES.DateNotFound, { date: String(targetDate ?? ''), axis: identity.axis });
  }

  // 1. Resolve sheet name.
  const sheetRes = resolveSheetName(identity.sheet, targetDate, snapshot.sheetNames || []);
  if (!sheetRes.ok) return sheetRes;
  if (snapshot.sheetName !== sheetRes.sheetName) {
    return fail(ERROR_CODES.SheetMissing, { sheetName: sheetRes.sheetName });
  }

  const axis = identity.axis;
  const expectedFamily = dateFormatFamily(identity.date.format);
  const sheetDateCtx = {
    year: parsedTargetDate.year,
    month: parsedTargetDate.month,
    allowBareDay: expectedFamily === 'd-bare',
  };

  // 2. Find all valid date lines along identity.axis.
  const dateLines = scanDateLinesForAxis(grid, axis, sheetDateCtx, { allowBareDay: expectedFamily === 'd-bare' });
  if (dateLines.length === 0) {
    return fail(ERROR_CODES.DateNotFound, { date: targetDate, axis });
  }

  const dateLineSet = new Set(dateLines.map(d => d.lineIndex));
  const subHeaderCache = new Map();
  function getSubHeadersForDateLine(dateAxis, limitLine) {
    const key = `${dateAxis.lineIndex}:${limitLine}`;
    if (!subHeaderCache.has(key)) {
      subHeaderCache.set(key, detectSubHeaderLines(grid, axis, dateAxis, limitLine));
    }
    return subHeaderCache.get(key);
  }

  // 3. Find matching row/col by exact normalized pathLabels.
  const totalLines = axisLineCount(grid, axis);
  const matchedLines = [];
  for (let line = 0; line < totalLines; line++) {
    if (dateLineSet.has(line)) continue;
    let nearestDateAxis = null;
    for (let i = dateLines.length - 1; i >= 0; i--) {
      if (dateLines[i].lineIndex < line) {
        nearestDateAxis = dateLines[i];
        break;
      }
    }
    if (!nearestDateAxis) continue;

    const subHeaders = getSubHeadersForDateLine(nearestDateAxis, line + 1);
    if (subHeaders.includes(line)) continue;

    const candidatePath = collectRawPathLabels(grid, axis, line, nearestDateAxis.firstDatePos, nearestDateAxis.lineIndex);
    if (labelArraysEqual(candidatePath, identity.pathLabels)) {
      matchedLines.push({ line, dateAxis: nearestDateAxis, subHeaders });
    }
  }

  if (matchedLines.length === 0) {
    return fail(ERROR_CODES.RowNotFound, { pathLabels: identity.pathLabels });
  }
  if (matchedLines.length > 1) {
    return fail(ERROR_CODES.RowAmbiguous, { pathLabels: identity.pathLabels, phase: options.phase });
  }

  const { line: targetLine, dateAxis } = matchedLines[0];
  const subHeaderLines = detectSubHeaderLines(grid, axis, dateAxis, targetLine);

  // 4. Find targetDate in nearest dateAxis.
  if (dateAxis.family !== expectedFamily) {
    return fail(ERROR_CODES.DateNotFound, { date: targetDate, axis });
  }
  const matchingDateSlots = dateAxis.slots.filter(slot => slot.parsed.date === targetDate);
  if (matchingDateSlots.length === 0) {
    return fail(ERROR_CODES.DateNotFound, { date: targetDate, axis });
  }
  if (matchingDateSlots.length > 1) {
    return fail(ERROR_CODES.DateAmbiguous, { date: targetDate, axis });
  }
  const dateSlot = matchingDateSlots[0];

  // 5. Select sub-column / sub-row.
  const expectedCross = Array.isArray(identity.crossLabels) ? identity.crossLabels : [];
  let targetPos = null;
  if (expectedCross.length > 0) {
    const candidatePositions = [];
    for (let pos = dateSlot.startPos; pos <= dateSlot.endPos; pos++) {
      const actualCross = extractCrossLabels(grid, axis, subHeaderLines, pos);
      if (labelArraysEqual(actualCross, expectedCross)) {
        candidatePositions.push(pos);
      }
    }
    if (candidatePositions.length !== 1) {
      return fail(ERROR_CODES.SubHeaderMismatch);
    }
    targetPos = candidatePositions[0];
  } else {
    const offset = identity.date.offset;
    if (
      !Number.isInteger(identity.date.span) ||
      !Number.isInteger(offset) ||
      dateSlot.width !== identity.date.span ||
      offset < 0 ||
      offset >= dateSlot.width
    ) {
      return fail(ERROR_CODES.SubHeaderMismatch);
    }
    targetPos = dateSlot.startPos + offset;
    const actualCross = extractCrossLabels(grid, axis, subHeaderLines, targetPos);
    if (actualCross.length > 0) {
      return fail(ERROR_CODES.SubHeaderMismatch);
    }
  }

  const rawRow = axis === 'columns' ? targetLine : targetPos;
  const rawCol = axis === 'columns' ? targetPos : targetLine;
  const targetEff = grid.getEffective(rawRow, rawCol);
  const row = targetEff.originRow;
  const col = targetEff.originCol;

  // 6. Round-trip verification.
  if (!options.skipRoundTrip) {
    const reIdentified = identifyInternal(grid, row, col, {
      referenceDate: targetDate,
      allowExistingText: true,
    });
    if (!reIdentified.ok) {
      return fail(ERROR_CODES.IdentityMismatch, {}, { cause: reIdentified });
    }
    const id2 = reIdentified.identity;
    const sameCore =
      id2.axis === identity.axis &&
      id2.sheet.template === identity.sheet.template &&
      dateFormatFamily(id2.date.format) === dateFormatFamily(identity.date.format) &&
      labelArraysEqual(id2.crossLabels, expectedCross) &&
      labelArraysEqual(id2.pathLabels, identity.pathLabels);

    const sameOffsetWhenNoCross =
      expectedCross.length > 0 ||
      (id2.date.span === identity.date.span && id2.date.offset === identity.date.offset);

    if (!sameCore || !sameOffsetWhenNoCross) {
      return fail(ERROR_CODES.IdentityMismatch);
    }
  }

  return {
    ok: true,
    sheet: snapshot.sheetName,
    address: toA1(row, col),
    row,
    col,
  };
}

function identify(snapshot, cell, options = {}) {
  const accessorRes = createGridAccessor(snapshot);
  if (!accessorRes.ok) return accessorRes.error;
  const grid = accessorRes.grid;

  const coordRes = parseCellCoordinates(grid, cell);
  if (!coordRes.ok) return coordRes.error;

  const identified = identifyInternal(grid, coordRes.row, coordRes.col, options);
  if (!identified.ok) return identified;

  const { identity, row, col } = identified;
  const located = locateWithGrid(grid, identity, identity.evidence.date, {
    skipRoundTrip: true,
    phase: 'identify',
  });
  if (!located.ok) {
    if (located.code === ERROR_CODES.RowAmbiguous) {
      return fail(ERROR_CODES.RowAmbiguous, { pathLabels: identity.pathLabels, phase: 'identify' });
    }
    return fail(ERROR_CODES.IdentityMismatch, {}, { cause: located });
  }
  if (located.row !== row || located.col !== col) {
    return fail(ERROR_CODES.IdentityMismatch);
  }

  return {
    ok: true,
    identity,
    summary: formatIdentitySummary(identity),
  };
}

function locate(snapshot, identity, targetDate, options = {}) {
  const accessorRes = createGridAccessor(snapshot);
  if (!accessorRes.ok) return accessorRes.error;
  return locateWithGrid(accessorRes.grid, identity, targetDate, options);
}

module.exports = {
  ERROR_CODES,
  formatPositionError,
  toA1,
  fromA1,
  toHalfWidth,
  normalizeLabel,
  normalizeLabelForMatch,
  isPureNumber,
  isDataPlaceholder,
  createGridAccessor,
  parseSheetDate,
  buildSheetTemplate,
  renderSheetTemplate,
  resolveSheetName,
  normalizeDateText,
  parseDateText,
  dateFormatFamily,
  parseDateLine,
  detectSubHeaderLines,
  extractCrossLabels,
  collectRawPathLabels,
  formatIdentitySummary,
  identify,
  locate,
};
