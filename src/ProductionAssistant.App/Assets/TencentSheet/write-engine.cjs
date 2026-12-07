'use strict';

const core = require('./core.js');
const site = require('./site-adapter.cjs');
const gridSnapshot = require('./grid-snapshot.cjs');
const positionEngine = require('./position-engine.cjs');
const frameGuard = require('./frame-guard.cjs');
const { computeCellFingerprint, mapPreflightPermission } = require('./preflight-inspector.cjs');
const { documentUrl } = require('./session.cjs');

const DEFAULT_TIMEOUT_SECONDS = 15;
const MAX_ITEMS = 100;
const LOCAL_COMMIT_TIMEOUT_MS = 2000;
const LOCAL_COMMIT_POLL_MS = 50;
const CLOUD_SYNC_POLL_MS = 50;

const STAGE = {
  PRE_INPUT: 'PRE_INPUT',
  SELECT: 'SELECT',
  INPUT_STARTED: 'INPUT_STARTED',
  LOCAL_COMMIT: 'LOCAL_COMMIT',
  CLOUD_SYNC: 'CLOUD_SYNC',
  RELOAD_VERIFY: 'RELOAD_VERIFY',
  DONE: 'DONE',
};

function isProtectedCacheMissing(targetResult) {
  return Boolean(
    targetResult &&
    targetResult.protection === 'protected' &&
    targetResult.eligibility === 'unknown' &&
    (targetResult.reason === 'range-privilege-missing' || targetResult.reason === 'range-privilege-expired')
  );
}

function isTargetClosedError(error) {
  if (!error) return false;
  if (error.code === 'SessionClosed' || error.code === 'PageClosed' || error.code === 'TargetClosed') {
    return true;
  }
  const msg = String(error.message || '');
  return /target page, context or browser has been closed|page has been closed|browser has been closed|session closed/i.test(msg);
}

function isTimeoutError(error) {
  if (!error) return false;
  if (error.code === 'Timeout' || error.name === 'TimeoutError') return true;
  return /timeout \d+ms exceeded|timed out/i.test(String(error.message || ''));
}

function parseFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/,/g, '').trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function valuesMatch(expectedText, expectedNumeric, actualRaw, actualDisplay) {
  const targetNum = Number.isFinite(expectedNumeric) ? expectedNumeric : parseFiniteNumber(expectedText);
  const rawNum = parseFiniteNumber(actualRaw);
  const dispNum = parseFiniteNumber(actualDisplay);
  if (targetNum !== null) {
    if (rawNum !== null && Math.abs(rawNum - targetNum) <= 1e-6) return true;
    if (dispNum !== null && Math.abs(dispNum - targetNum) <= 1e-6) return true;
    return false;
  }
  const normExpected = String(expectedText ?? '').trim();
  const normRaw = String(actualRaw ?? '').trim();
  const normDisp = String(actualDisplay ?? '').trim();
  return normExpected !== '' && (normRaw === normExpected || normDisp === normExpected);
}

async function evaluateInDocumentFrame(page, targetIdentity, fn, arg, checkAlive) {
  if (checkAlive) checkAlive();
  if (!page || page.isClosed?.()) {
    throw Object.assign(Error('浏览器页面已关闭。'), { code: 'PageClosed' });
  }
  const frames = frameGuard.resolveDocumentFrames(page, targetIdentity);
  if (frames.length !== 1) {
    throw Object.assign(
      Error(frames.length === 0 ? '文档框架已分离，请待页面稳定后重试。' : '检测到多个匹配文档框架，无法安全定位单元格。'),
      { code: frames.length === 0 ? 'FrameDetached' : 'AmbiguousDocumentFrame' }
    );
  }
  return frames[0].evaluate(fn, arg);
}

async function defaultSwitchToSheet(page, targetIdentity, { sheetId, sheetName, timeoutMs = 15000 } = {}, checkAlive, sleepFn, nowFn) {
  const sleep = typeof sleepFn === 'function' ? sleepFn : ms => new Promise(r => setTimeout(r, ms));
  const now = typeof nowFn === 'function' ? nowFn : () => Date.now();
  const deadline = now() + timeoutMs;
  let transientRetries = 0;
  let switchTriggered = false;

  while (true) {
    if (checkAlive) checkAlive();
    let res;
    try {
      res = await evaluateInDocumentFrame(page, targetIdentity, ({ sid, sname, canTrigger }) => {
        const norm = v => String(v ?? '').trim();
        const app = window.SpreadsheetApp;
        const wb = app?.workbook;
        const wm = wb?.worksheetManager;
        const active = wb?.activeSheet;
        if (!app || !wb || !active || active.getIsInitialized?.() !== true) {
          return { ready: false };
        }

        const sheetList = typeof wm?.getDisplayedSheetList === 'function'
          ? wm.getDisplayedSheetList()
          : (typeof wm?.getSheetList === 'function'
              ? wm.getSheetList()
              : (typeof wb.getSheets === 'function' ? wb.getSheets() : []));
        let targetSheet = sid ? (wm?.getSheetBySheetId?.(sid) ?? sheetList.find(s => s?.getSheetId?.() === sid)) : null;
        if (!targetSheet && sname) {
          targetSheet = wm?.getSheetBySheetName?.(sname) ?? sheetList.find(s => norm(s?.getSheetName?.() ?? s?.getName?.()) === norm(sname)) ?? null;
        }
        const switchTargetId = targetSheet?.getSheetId?.() || sid || null;
        const targetName = targetSheet?.getSheetName?.() ?? targetSheet?.getName?.() ?? sname ?? null;

        const isTargetActive = sheet => {
          if (!sheet || sheet.getIsInitialized?.() !== true) return false;
          const curId = sheet.getSheetId?.();
          const curName = norm(sheet.getSheetName?.() ?? sheet.getName?.());
          if (switchTargetId) return curId === switchTargetId;
          return Boolean(targetName) && curName === norm(targetName);
        };

        if (isTargetActive(active)) {
          return {
            ready: true,
            ok: true,
            sheetId: active.getSheetId?.() ?? switchTargetId,
            sheetName: active.getSheetName?.() ?? active.getName?.() ?? targetName,
          };
        }

        if (!canTrigger) {
          return { ready: false };
        }

        if (switchTargetId && typeof app.switchSheet === 'function') {
          app.switchSheet(switchTargetId);
          const after = wb.activeSheet;
          if (isTargetActive(after)) {
            return {
              ready: true,
              ok: true,
              triggered: true,
              method: 'app.switchSheet',
              sheetId: after.getSheetId?.(),
              sheetName: after.getSheetName?.() ?? after.getName?.(),
            };
          }
          return { ready: false, triggered: true, method: 'app.switchSheet' };
        }

        const tabCandidates = [...new Set(document.querySelectorAll('[role="tab"], .tab-bar-item, .sheet-tab, [data-tab-id], [data-sheet-id]'))];
        let matches = switchTargetId
          ? tabCandidates.filter(el =>
              el.getAttribute?.('data-tab-id') === switchTargetId ||
              el.getAttribute?.('data-sheet-id') === switchTargetId)
          : [];
        if (matches.length === 0 && targetName) {
          const expected = norm(targetName);
          matches = tabCandidates.filter(el => {
            const rect = el.getBoundingClientRect?.();
            return (!rect || (rect.width > 0 && rect.height > 0)) && norm(el.textContent) === expected;
          });
        }

        if (matches.length > 1) {
          return {
            ready: true,
            ok: false,
            code: 'SheetAmbiguous',
            message: `找到多个匹配「${targetName || switchTargetId}」的工作表标签，无法安全切换。`,
          };
        }
        if (matches.length === 0) {
          return {
            ready: true,
            ok: false,
            code: 'SheetNotFound',
            message: `无法定位目标工作表「${targetName || switchTargetId}」。`,
          };
        }

        const targetTab = matches[0];
        targetTab.scrollIntoView?.({ block: 'nearest', inline: 'center' });
        targetTab.click();
        const afterClick = wb.activeSheet;
        if (isTargetActive(afterClick)) {
          return {
            ready: true,
            ok: true,
            triggered: true,
            method: 'tab-click',
            sheetId: afterClick.getSheetId?.(),
            sheetName: afterClick.getSheetName?.() ?? afterClick.getName?.(),
          };
        }
        return { ready: false, triggered: true, method: 'tab-click' };
      }, { sid: sheetId, sname: sheetName, canTrigger: !switchTriggered }, checkAlive);
    } catch (error) {
      if (transientRetries === 0 && frameGuard.isTransientFrameError(error)) {
        transientRetries++;
        await sleep(50);
        continue;
      }
      throw error;
    }

    if (res?.triggered) {
      switchTriggered = true;
    }
    if (res?.ready) {
      return res;
    }
    if (now() >= deadline) {
      throw Object.assign(
        Error(`等待切换到目标工作表「${sheetName || sheetId || ''}」超时。`),
        { code: 'SheetSwitchTimeout' }
      );
    }
    await sleep(50);
  }
}

async function defaultSelectAndFocusCell(page, targetIdentity, { sheetId, sheetName, row, col }, checkAlive) {
  if (sheetId || sheetName) {
    const sw = await defaultSwitchToSheet(page, targetIdentity, { sheetId, sheetName }, checkAlive);
    if (sw && sw.ok === false) {
      return sw;
    }
  }
  return evaluateInDocumentFrame(page, targetIdentity, ({ sid, sname, r, c }) => {
    const app = window.SpreadsheetApp;
    if (!app || !app.workbook || !app.view) {
      return { ok: false, code: 'SpreadsheetAppUnavailable', message: '未检测到表格应用对象。' };
    }
    const active = app.workbook.activeSheet;
    const actualSheetId = active?.getSheetId?.();
    const actualSheetName = String(active?.getSheetName?.() ?? active?.getName?.() ?? '').trim();
    if (!active || (sid && actualSheetId !== sid) || (!sid && sname && actualSheetName !== String(sname).trim())) {
      return { ok: false, code: 'SheetSwitchFailed', message: `未能切换到目标工作表（实际 ${actualSheetId}，预期 ${sid || sname}）。` };
    }
    if (typeof app.view.setCurrentSelection !== 'function' || typeof app.view.getActiveCell !== 'function') {
      return { ok: false, code: 'SelectionApiUnavailable', message: '表格选区 API 不可用。' };
    }
    app.view.setCurrentSelection({ xRange: [c, c], yRange: [r, r] });
    const activeCell = app.view.getActiveCell();
    if (
      !activeCell ||
      (sid && activeCell.sheetId !== sid) ||
      activeCell.rowIndex !== r ||
      activeCell.colIndex !== c
    ) {
      return {
        ok: false,
        code: 'SelectionMismatch',
        message: `选区未命中目标单元格（预期 [${r},${c}]，实际 [${activeCell?.rowIndex},${activeCell?.colIndex}]）。`,
      };
    }
    const editor = document.querySelector('#alloy-rich-text-editor');
    if (!editor || typeof editor.focus !== 'function') {
      return { ok: false, code: 'EditorNotFound', message: '未找到表格键盘输入焦点接收器。' };
    }
    editor.focus();
    const afterFocus = app.view.getActiveCell();
    if (
      !afterFocus ||
      (sid && afterFocus.sheetId !== sid) ||
      afterFocus.rowIndex !== r ||
      afterFocus.colIndex !== c
    ) {
      return { ok: false, code: 'FocusSelectionDrifted', message: '聚焦编辑器后活动单元格发生偏移。' };
    }
    return { ok: true, sheetId: activeCell.sheetId, rowIndex: activeCell.rowIndex, colIndex: activeCell.colIndex };
  }, { sid: sheetId, sname: sheetName, r: row, c: col }, checkAlive);
}

async function defaultReadLocalCell(page, targetIdentity, { sheetId, row, col }, checkAlive) {
  return evaluateInDocumentFrame(page, targetIdentity, ({ sid, r, c }) => {
    const app = window.SpreadsheetApp;
    const active = app?.workbook?.activeSheet;
    if (!active || (sid && active.getSheetId?.() !== sid)) {
      return { ok: false, code: 'SheetMismatch', message: '本地回读时活动工作表与目标不一致。' };
    }
    const cell = typeof active.getCellDataAtPosition === 'function'
      ? active.getCellDataAtPosition(r, c, { isIgnoreCustomSheetView: true })
      : null;
    const raw = cell && typeof cell.getValue === 'function' ? cell.getValue() : null;
    const formattedObj = cell && typeof cell.getFormattedValue === 'function' ? cell.getFormattedValue() : null;
    const displayText = typeof formattedObj === 'string'
      ? formattedObj
      : (formattedObj && typeof formattedObj.value === 'string'
          ? formattedObj.value
          : (formattedObj?.value != null ? String(formattedObj.value) : ''));
    return {
      ok: true,
      rawValue: raw === null || raw === undefined ? '' : String(raw),
      rawNumeric: typeof raw === 'number' && Number.isFinite(raw) ? raw : null,
      displayText,
    };
  }, { sid: sheetId, r: row, c: col }, checkAlive);
}

class WriteEngine {
  constructor(browser, positionRecorder, options = {}) {
    this.browser = browser;
    this.positionRecorder = positionRecorder;
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.sleep = typeof options.sleep === 'function' ? options.sleep : ms => new Promise(r => setTimeout(r, ms));
    this.readSheetSnapshot = typeof options.readSheetSnapshot === 'function'
      ? options.readSheetSnapshot
      : gridSnapshot.readSheetSnapshot;
    this.assertNoLogin = typeof options.assertNoLogin === 'function'
      ? options.assertNoLogin
      : site.assertNoLogin;
    this.switchToSheet = typeof options.switchToSheet === 'function'
      ? options.switchToSheet
      : (p, tid, opts, ca) => defaultSwitchToSheet(p, tid, opts, ca, this.sleep, this.now);
    this.selectAndFocusCell = typeof options.selectAndFocusCell === 'function'
      ? options.selectAndFocusCell
      : defaultSelectAndFocusCell;
    this.readLocalCell = typeof options.readLocalCell === 'function'
      ? options.readLocalCell
      : defaultReadLocalCell;
    this.defaultCloudSyncTimeoutMs = Number.isInteger(options.cloudSyncTimeoutMs) && options.cloudSyncTimeoutMs > 0
      ? options.cloudSyncTimeoutMs
      : null;
    this.localCommitTimeoutMs = Number.isInteger(options.localCommitTimeoutMs) && options.localCommitTimeoutMs > 0
      ? options.localCommitTimeoutMs
      : LOCAL_COMMIT_TIMEOUT_MS;
  }

  async waitForLocalCommit(page, targetIdentity, { sheetId, row, col }, valueText, numericValue, timeoutMs, checkAlive) {
    const deadline = this.now() + timeoutMs;
    let lastCell = null;
    while (true) {
      if (checkAlive) checkAlive();
      if (!page || page.isClosed?.()) {
        throw Object.assign(Error('浏览器页面已关闭。'), { code: 'PageClosed' });
      }
      lastCell = await this.readLocalCell(
        page,
        targetIdentity,
        { sheetId, row, col },
        checkAlive
      );
      if (lastCell?.ok && valuesMatch(valueText, numericValue, lastCell.rawValue, lastCell.displayText)) {
        return { matched: true, localCell: lastCell };
      }
      if (this.now() >= deadline) {
        return { matched: false, localCell: lastCell };
      }
      await this.sleep(LOCAL_COMMIT_POLL_MS);
    }
  }

  async ensureAuthenticated(config, page, checkAlive, observe) {
    const auth = this.browser.authentication;
    if (auth) {
      const maxWaitMs = Math.min(4000, (config.timeout || DEFAULT_TIMEOUT_SECONDS) * 1000);
      let state = (await auth.waitForServerResult?.(maxWaitMs)) ?? auth.snapshot?.();
      if (state?.authentication === 'unknown' && typeof auth.verify === 'function') {
        state = await auth.verify();
      }
      if (checkAlive) checkAlive();

      if (state?.authentication === 'required' && state.authenticationSource === 'server' && !state.authenticationStale) {
        const reasonCode = state.authenticationReason || 'server-requires-login';
        observe({ invalidation: 'LoginExpired', source: 'executeWritePlan', reasonCode });
        return {
          ok: false,
          blockingError: { code: 'LoginRequired', message: '当前登录已失效，请重新扫码登录。' },
        };
      }
      if (
        state?.authentication === 'unknown' &&
        state.authenticationReason === 'token-not-observed' &&
        state.authenticationDiagnostics?.cookieEvidence === 'empty'
      ) {
        observe({ invalidation: 'LoginExpired', source: 'executeWritePlan', reasonCode: 'LoginCredentialsMissing' });
        return {
          ok: false,
          blockingError: { code: 'LoginRequired', message: '当前专属会话未发现保存的登录资料，请先扫码登录。' },
        };
      }
    }

    try {
      await frameGuard.retryFrameRead(() => this.assertNoLogin(page), { maxAttempts: 2, checkAlive });
    } catch (error) {
      if (error?.code === 'LoginRequired') {
        observe({
          invalidation: 'LoginExpired',
          source: 'executeWritePlan',
          reasonCode: error.reasonCode || 'LoginDialogDetected',
        });
        return {
          ok: false,
          blockingError: { code: 'LoginRequired', message: error.message || '当前登录已失效，请重新扫码登录。' },
        };
      }
      throw error;
    }

    return { ok: true };
  }

  async waitForCloudSync(page, beforeSnapshot, timeoutMs, checkAlive) {
    const tracker = this.browser?.cloudSaves;
    if (!tracker || typeof tracker.snapshot !== 'function') {
      return { ok: false, code: 'CloudSyncUnavailable', message: '云端保存状态追踪器不可用。' };
    }
    const deadline = this.now() + timeoutMs;
    const beforeCompleted = beforeSnapshot?.completedSaveCount ?? 0;
    const beforePageGen = beforeSnapshot?.pageGeneration;

    while (true) {
      if (checkAlive) checkAlive();
      if (!page || page.isClosed?.()) {
        throw Object.assign(Error('浏览器页面已关闭。'), { code: 'PageClosed' });
      }
      const snap = tracker.snapshot();
      if (beforePageGen !== undefined && snap.pageGeneration !== beforePageGen) {
        throw Object.assign(Error('等待云端保存确认期间页面上下文发生切换。'), { code: 'FrameDetached' });
      }
      if (snap.inFlightSaveCount === 0 && snap.completedSaveCount > beforeCompleted) {
        return { ok: true, completedSaveCount: snap.completedSaveCount, lastCompletedAt: snap.lastCompletedAt };
      }
      if (this.now() >= deadline) {
        return {
          ok: false,
          code: 'CloudSyncTimeout',
          message: '等待腾讯文档云端保存响应超时（/websocket/save 未在时限内完成 HTTP 200）。',
        };
      }
      await this.sleep(CLOUD_SYNC_POLL_MS);
    }
  }

  validateItems(items) {
    if (!Array.isArray(items) || items.length > MAX_ITEMS) {
      throw Error(`请提供 0 至 ${MAX_ITEMS} 个待写入项。`);
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || typeof item !== 'object') {
        throw Error(`第 ${i + 1} 个待写入项格式无效。`);
      }
      if (typeof item.businessId !== 'string' || !item.businessId.trim()) {
        throw Error(`第 ${i + 1} 个待写入项缺少 businessId。`);
      }
      if (typeof item.valueText !== 'string' || item.valueText.length === 0) {
        throw Error(`业务「${item.businessName || item.businessId}」缺少合法的待写入文本 valueText。`);
      }
      if (typeof item.originalFingerprint !== 'string' || !item.originalFingerprint) {
        throw Error(`业务「${item.businessName || item.businessId}」缺少 originalFingerprint。`);
      }
      const target = item.target;
      if (
        !target ||
        typeof target !== 'object' ||
        typeof target.sheetName !== 'string' ||
        !target.sheetName ||
        !Number.isInteger(target.row) ||
        target.row < 0 ||
        !Number.isInteger(target.col) ||
        target.col < 0 ||
        typeof target.address !== 'string' ||
        !target.address
      ) {
        throw Error(`业务「${item.businessName || item.businessId}」缺少完整定位坐标。`);
      }
    }
  }

  async executeWritePlan(request = {}, observe = () => {}) {
    const rawUrl = request.documentUrl || request.config?.documentUrl;
    const docUrl = documentUrl(rawUrl);
    const targetIdentity = frameGuard.documentIdentity(docUrl);
    if (!targetIdentity) {
      throw Object.assign(Error('目标文档链接无效。'), { code: 'InvalidDocumentUrl' });
    }
    if (request.targetDate !== undefined && request.targetDate !== null && request.targetDate !== '') {
      core.dateParts(request.targetDate);
    }

    const items = request.items ?? [];
    this.validateItems(items);

    if (this.positionRecorder?.isRecording?.() || this.positionRecorder?.session?.state === 'recording') {
      return {
        blockingError: {
          code: 'RecorderBusy',
          message: '当前正在录制填写位置，请先完成或取消录制后再执行填报。',
        },
        closedPreviewWindow: false,
        items: [],
      };
    }

    if (items.length === 0) {
      return {
        blockingError: null,
        closedPreviewWindow: false,
        items: [],
      };
    }

    let closedPreviewWindow = false;
    if (this.browser?.context && this.browser?.headless === false) {
      // Clear any idle preview highlight without failing on transient detached frames, then close headed window to release profile lock.
      try {
        await this.positionRecorder?.clearPreview?.();
      } catch {
        // Ignored per execution boundary: clearPreview failure must not prevent releasing headed window.
      }
      await this.browser.close();
      closedPreviewWindow = true;
    }

    const timeout = Number.isInteger(request.timeout) && request.timeout >= 5 && request.timeout <= 120
      ? request.timeout
      : Number.isInteger(request.config?.timeout) && request.config.timeout >= 5 && request.config.timeout <= 120
        ? request.config.timeout
        : DEFAULT_TIMEOUT_SECONDS;
    const cloudSyncTimeoutMs = Number.isInteger(request.cloudSyncTimeoutMs) && request.cloudSyncTimeoutMs > 0
      ? request.cloudSyncTimeoutMs
      : (this.defaultCloudSyncTimeoutMs ?? Math.min(timeout * 1000, 10000));
    const config = { documentUrl: docUrl, timeout };

    const page = await this.browser.backgroundPage(config);
    const generation = this.browser.generation;
    const checkAlive = () => {
      if (typeof this.browser?.checkGeneration === 'function') {
        this.browser.checkGeneration(generation);
      }
    };

    const itemResults = items.map(item => ({
      businessId: item.businessId,
      businessName: typeof item.businessName === 'string' && item.businessName ? item.businessName : item.businessId,
      status: 'pending',
      writeStage: STAGE.PRE_INPUT,
      errorCode: null,
      errorMessage: null,
      verifiedAfter: null,
    }));

    const authCheck = await this.ensureAuthenticated(config, page, checkAlive, observe);
    if (!authCheck.ok) {
      return {
        blockingError: authCheck.blockingError,
        closedPreviewWindow,
        items: itemResults.map(r => ({
          ...r,
          status: 'failed',
          errorCode: authCheck.blockingError.code,
          errorMessage: authCheck.blockingError.message,
        })),
      };
    }

    // Group items by target sheetName while preserving original indices.
    const sheetGroups = new Map();
    for (let i = 0; i < items.length; i++) {
      const sheetName = items[i].target.sheetName;
      if (!sheetGroups.has(sheetName)) sheetGroups.set(sheetName, []);
      sheetGroups.get(sheetName).push({ index: i, item: items[i] });
    }

    const pendingVerifyEntries = [];
    let blockingError = null;
    let aborted = false;

    const markRemainingAborted = (fromSheetGroups, processedSet, errorCode, errorMessage) => {
      for (const entry of fromSheetGroups) {
        if (processedSet.has(entry.index)) continue;
        const r = itemResults[entry.index];
        if (r.status === 'pending') {
          r.status = 'failed';
          r.errorCode = errorCode;
          r.errorMessage = errorMessage;
        }
      }
    };

    const allEntries = [...sheetGroups.values()].flat();
    const processedIndices = new Set();

    for (const [sheetName, group] of sheetGroups.entries()) {
      if (aborted) break;

      // Step 1: Authenticate + Read full chunked snapshot for this sheet (read-only retry <= 1).
      const sheetAuth = await this.ensureAuthenticated(config, page, checkAlive, observe);
      if (!sheetAuth.ok) {
        blockingError = sheetAuth.blockingError;
        aborted = true;
        markRemainingAborted(allEntries, processedIndices, blockingError.code, blockingError.message);
        break;
      }

      let snapshot;
      const targetSheetIdForGroup = group.find(e => e.item?.target?.sheetId)?.item.target.sheetId ?? null;
      try {
        const switchRes = await this.switchToSheet(
          page,
          targetIdentity,
          { sheetId: targetSheetIdForGroup, sheetName, timeoutMs: timeout * 1000 },
          checkAlive
        );
        if (switchRes && switchRes.ok === false) {
          throw Object.assign(Error(switchRes.message || `无法切换到目标工作表「${sheetName}」。`), { code: switchRes.code || 'SheetNotFound' });
        }
        const res = await frameGuard.retryFrameRead(
          () => this.readSheetSnapshot(page, config, {
            sheetName,
            checkAlive,
            chunkTracker: this.browser?.sheetChunks,
            includeCellDetails: true,
          }),
          { maxAttempts: 2, checkAlive }
        );
        snapshot = res.snapshot;
      } catch (error) {
        if (error?.code === 'AccessDenied' || error?.code === 'LoginRequired') {
          blockingError = { code: error.code, message: error.message };
          aborted = true;
          markRemainingAborted(allEntries, processedIndices, blockingError.code, blockingError.message);
          break;
        }
        const errCode = error?.code === 'SnapshotIncomplete'
          ? 'SnapshotIncomplete'
          : (frameGuard.isTransientFrameError(error) ? 'FrameDetached' : (error?.code || 'SnapshotFailed'));
        const errMsg = error?.message || `无法读取工作表「${sheetName}」快照。`;
        for (const entry of group) {
          processedIndices.add(entry.index);
          itemResults[entry.index].status = 'failed';
          itemResults[entry.index].errorCode = errCode;
          itemResults[entry.index].errorMessage = errMsg;
        }
        continue;
      }

      // Step 2: Live per-sheet permission check (single reload allowed in headless if protected cache expired).
      let inspectedTargets = null;
      let inspectResult = null;
      let permissionFatalError = null;
      if (typeof this.browser?.permissions?.inspect === 'function') {
        const permissionTargets = group.map(entry => ({
          sheetName: snapshot.sheetName || sheetName,
          address: entry.item.target.address,
          label: itemResults[entry.index].businessName,
        }));
        const readPermissions = async () => {
          const authSnapshot = this.browser.authentication?.snapshot?.() || { authentication: 'unknown' };
          return frameGuard.retryFrameRead(
            () => this.browser.permissions.inspect(
              { ...config, permissionTargets },
              page,
              authSnapshot
            ),
            { maxAttempts: 2, checkAlive }
          );
        };

        try {
          inspectResult = await readPermissions();
          inspectedTargets = Array.isArray(inspectResult?.permissionCheck?.targets)
            ? inspectResult.permissionCheck.targets
            : [];

          if (inspectedTargets.some(isProtectedCacheMissing)) {
            await page.reload({ waitUntil: 'domcontentloaded', timeout: Math.min(timeout * 1000, 15000) });
            checkAlive();
            const reAuth = await this.ensureAuthenticated(config, page, checkAlive, observe);
            if (!reAuth.ok) {
              permissionFatalError = reAuth.blockingError;
            } else {
              const switchAfterReload = await this.switchToSheet(
                page,
                targetIdentity,
                { sheetId: targetSheetIdForGroup, sheetName, timeoutMs: timeout * 1000 },
                checkAlive
              );
              if (switchAfterReload && switchAfterReload.ok === false) {
                throw Object.assign(Error(switchAfterReload.message || `无法切换到目标工作表「${sheetName}」。`), { code: switchAfterReload.code || 'SheetNotFound' });
              }
              const refreshedRes = await frameGuard.retryFrameRead(
                () => this.readSheetSnapshot(page, config, {
                  sheetName,
                  checkAlive,
                  chunkTracker: this.browser?.sheetChunks,
                  includeCellDetails: true,
                }),
                { maxAttempts: 2, checkAlive }
              );
              snapshot = refreshedRes.snapshot;
              inspectResult = await readPermissions();
              inspectedTargets = Array.isArray(inspectResult?.permissionCheck?.targets)
                ? inspectResult.permissionCheck.targets
                : [];
            }
          }
        } catch (error) {
          permissionFatalError = {
            code: error?.code === 'LoginRequired' ? 'LoginRequired' : (error?.code || 'PermissionUnverified'),
            message: error?.message || '权限二次核验失败。',
          };
        }
      }

      if (permissionFatalError) {
        if (permissionFatalError.code === 'LoginRequired' || isTargetClosedError(permissionFatalError)) {
          blockingError = permissionFatalError;
          aborted = true;
          markRemainingAborted(allEntries, processedIndices, blockingError.code, blockingError.message);
          break;
        }
        for (const entry of group) {
          processedIndices.add(entry.index);
          itemResults[entry.index].status = 'failed';
          itemResults[entry.index].errorCode = 'PermissionDenied';
          itemResults[entry.index].errorMessage = permissionFatalError.message;
        }
        continue;
      }

      // Check for LoginRequired at permission level across this sheet.
      if (inspectResult && Array.isArray(inspectedTargets)) {
        for (let k = 0; k < group.length; k++) {
          const perm = mapPreflightPermission(inspectResult, inspectedTargets[k], { isHeaded: false });
          if (perm.code === 'LoginRequired') {
            blockingError = { code: 'LoginRequired', message: perm.message };
            aborted = true;
            break;
          }
        }
        if (aborted) {
          markRemainingAborted(allEntries, processedIndices, blockingError.code, blockingError.message);
          break;
        }
      }

      // Step 3-7: Per-item PRE_INPUT -> SELECT -> INPUT_STARTED -> LOCAL_COMMIT -> CLOUD_SYNC.
      for (let k = 0; k < group.length; k++) {
        const entry = group[k];
        const result = itemResults[entry.index];
        const item = entry.item;
        processedIndices.add(entry.index);

        // Permission check for this item.
        if (inspectResult && Array.isArray(inspectedTargets)) {
          const perm = mapPreflightPermission(inspectResult, inspectedTargets[k], { isHeaded: false });
          if (perm.status !== 'writable') {
            result.status = 'failed';
            result.errorCode = 'PermissionDenied';
            result.errorMessage = perm.message || '目标单元格当前不可写。';
            continue;
          }
        } else if (typeof this.browser?.permissions?.inspect !== 'function') {
          result.status = 'failed';
          result.errorCode = 'PermissionDenied';
          result.errorMessage = '权限核验服务不可用，禁止盲目写入。';
          continue;
        }

        // PRE_INPUT: Verify fingerprint still matches originalFingerprint.
        result.writeStage = STAGE.PRE_INPUT;
        const targetSheetId = item.target.sheetId || snapshot.sheetId;
        if (item.target.sheetId && snapshot.sheetId && item.target.sheetId !== snapshot.sheetId) {
          result.status = 'failed';
          result.errorCode = 'SheetNotFound';
          result.errorMessage = `目标工作表 ID 已变化（预期 ${item.target.sheetId}，实际 ${snapshot.sheetId}）。`;
          continue;
        }
        if (item.target.row >= snapshot.totalRows || item.target.col >= snapshot.totalCols) {
          result.status = 'failed';
          result.errorCode = 'PositionInvalid';
          result.errorMessage = `目标坐标 ${item.target.address} 超出当前工作表边界。`;
          continue;
        }

        const eff = gridSnapshot.effectiveCellDetails(snapshot, item.target.row, item.target.col);
        const currentAddress = positionEngine.toA1(eff.originRow, eff.originCol);
        const currentFingerprint = computeCellFingerprint({
          sheetId: snapshot.sheetId,
          address: currentAddress,
          rawValue: eff.rawValue,
          displayText: eff.displayText,
          hasFormula: eff.hasFormula,
        });
        if (currentFingerprint !== item.originalFingerprint) {
          result.status = 'failed';
          result.errorCode = 'FingerprintMismatch';
          result.errorMessage = `写前二次核对发现单元格 ${item.target.address} 内容已变化，本次已跳过以防误覆盖。`;
          continue;
        }

        // SELECT (zero keystrokes pressed yet; allow <= 1 retry on transient frame detach).
        result.writeStage = STAGE.SELECT;
        let selectResult = null;
        let selectError = null;
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            checkAlive();
            selectResult = await this.selectAndFocusCell(
              page,
              targetIdentity,
              {
                sheetId: targetSheetId,
                sheetName: snapshot.sheetName || sheetName,
                row: eff.originRow,
                col: eff.originCol,
              },
              checkAlive
            );
            selectError = null;
            if (selectResult?.ok) break;
            if (attempt === 1 && selectResult?.code === 'FrameDetached') continue;
            break;
          } catch (error) {
            selectError = error;
            if (attempt === 1 && frameGuard.isTransientFrameError(error)) {
              continue;
            }
            break;
          }
        }

        if (selectError) {
          const closed = isTargetClosedError(selectError);
          result.status = 'failed';
          result.errorCode = closed ? selectError.code || 'SessionClosed' : (frameGuard.isTransientFrameError(selectError) ? 'FrameDetached' : (selectError.code || 'SelectionFailed'));
          result.errorMessage = selectError.message || '选中并聚焦目标单元格失败。';
          if (closed) {
            blockingError = { code: result.errorCode, message: result.errorMessage };
            aborted = true;
            markRemainingAborted(allEntries, processedIndices, blockingError.code, blockingError.message);
            break;
          }
          continue;
        }

        if (!selectResult?.ok) {
          result.status = 'failed';
          result.errorCode = selectResult?.code || 'SelectionMismatch';
          result.errorMessage = selectResult?.message || '未能精准选中目标单元格。';
          continue;
        }

        // INPUT_STARTED + LOCAL_COMMIT: NO KEYBOARD REPLAY ON FAILURE OR DETACH.
        const beforeSaveSnapshot = this.browser?.cloudSaves?.snapshot?.() ?? {
          inFlightSaveCount: 0,
          completedSaveCount: 0,
          failedSaveCount: 0,
          pageGeneration: this.browser?.pageGeneration,
        };
        const numericValue = parseFiniteNumber(item.numericValue) ?? parseFiniteNumber(item.valueText);

        let uncertainFailure = null;
        let localMismatch = false;
        let localMismatchCell = null;
        try {
          checkAlive();
          result.writeStage = STAGE.INPUT_STARTED;
          await page.keyboard.type(item.valueText);
          await page.keyboard.press('Enter');

          result.writeStage = STAGE.LOCAL_COMMIT;
          const localCommitRes = await this.waitForLocalCommit(
            page,
            targetIdentity,
            { sheetId: targetSheetId, row: eff.originRow, col: eff.originCol },
            item.valueText,
            numericValue,
            this.localCommitTimeoutMs,
            checkAlive
          );
          if (!localCommitRes.matched) {
            const afterCommitSaves = this.browser?.cloudSaves?.snapshot?.() ?? null;
            const beforeCompleted = beforeSaveSnapshot?.completedSaveCount ?? 0;
            const hasSaveActivity = Boolean(
              afterCommitSaves &&
              (afterCommitSaves.inFlightSaveCount > 0 ||
               afterCommitSaves.completedSaveCount > beforeCompleted ||
               (beforeSaveSnapshot?.pageGeneration !== undefined &&
                afterCommitSaves.pageGeneration !== beforeSaveSnapshot.pageGeneration))
            );
            if (hasSaveActivity) {
              uncertainFailure = Object.assign(
                Error('等待本地单元格模型提交超时，但检测到云端保存请求已触发，状态不确定，请人工核实。'),
                { code: 'WriteStateUncertain' }
              );
            } else {
              localMismatch = true;
              localMismatchCell = localCommitRes.localCell;
            }
          }
        } catch (error) {
          uncertainFailure = error;
        }

        if (uncertainFailure) {
          result.status = 'uncertain';
          result.errorCode = 'WriteStateUncertain';
          result.errorMessage = '写入键入或本地提交阶段发生页面中断，状态不确定；请人工核实表格后决定是否补填（系统已禁止自动重放）。';
          blockingError = { code: 'WriteStateUncertain', message: result.errorMessage };
          aborted = true;
          markRemainingAborted(
            allEntries,
            processedIndices,
            'AbortedAfterUncertainWrite',
            '前序写入处于不确定状态，已中止后续条目以防止重复写入。'
          );
          break;
        }

        if (localMismatch) {
          result.status = 'failed';
          result.errorCode = 'LocalCommitMismatch';
          result.errorMessage = localMismatchCell?.message || `本地单元格回读值未匹配预期输入（预期「${item.valueText}」，实际「${localMismatchCell?.rawValue ?? ''}」）。`;
          continue;
        }

        // CLOUD_SYNC: wait for POST /websocket/save HTTP 200; on frame detach/timeout, never replay keystrokes.
        result.writeStage = STAGE.CLOUD_SYNC;
        try {
          const syncRes = await this.waitForCloudSync(page, beforeSaveSnapshot, cloudSyncTimeoutMs, checkAlive);
          if (!syncRes.ok) {
            result.status = 'failed';
            result.errorCode = syncRes.code;
            result.errorMessage = syncRes.message;
            continue;
          }
          pendingVerifyEntries.push({
            index: entry.index,
            item,
            sheetId: snapshot.sheetId || targetSheetId,
            sheetName: snapshot.sheetName || sheetName,
            row: eff.originRow,
            col: eff.originCol,
            numericValue,
          });
        } catch (error) {
          if (frameGuard.isTransientFrameError(error)) {
            // Defer to read-only RELOAD_VERIFY instead of replaying keyboard input.
            pendingVerifyEntries.push({
              index: entry.index,
              item,
              sheetId: snapshot.sheetId || targetSheetId,
              sheetName: snapshot.sheetName || sheetName,
              row: eff.originRow,
              col: eff.originCol,
              numericValue,
            });
          } else {
            result.status = 'uncertain';
            result.errorCode = isTimeoutError(error) || isTargetClosedError(error) ? 'WriteStateUncertain' : (error?.code || 'WriteStateUncertain');
            result.errorMessage = '等待云端保存确认期间发生中断，写入状态不确定，请人工核实。';
            blockingError = { code: result.errorCode, message: result.errorMessage };
            aborted = true;
            markRemainingAborted(
              allEntries,
              processedIndices,
              'AbortedAfterUncertainWrite',
              '前序写入等待云端保存时中断，已中止后续条目。'
            );
            break;
          }
        }
      }
    }

    // Step 8: Single batch RELOAD_VERIFY after all local commits & cloud saves (read-only <= 1 retry, NEVER re-type).
    if (pendingVerifyEntries.length > 0 && !isTargetClosedError(blockingError)) {
      const verifyResult = await this.verifyAfterReload(
        config,
        page,
        pendingVerifyEntries,
        itemResults,
        timeout,
        checkAlive,
        observe
      );
      if (verifyResult.blockingError && !blockingError) {
        blockingError = verifyResult.blockingError;
      }
    } else if (pendingVerifyEntries.length > 0) {
      const msg = blockingError?.message || '页面或会话在刷新核验前已关闭，无法确认已提交项是否持久落盘，请人工核实。';
      for (const entry of pendingVerifyEntries) {
        const res = itemResults[entry.index];
        res.status = 'uncertain';
        res.writeStage = STAGE.RELOAD_VERIFY;
        res.errorCode = 'WriteStateUncertain';
        res.errorMessage = msg;
      }
    }

    return {
      blockingError,
      closedPreviewWindow,
      items: itemResults,
    };
  }

  async verifyAfterReload(config, page, pendingEntries, itemResults, timeout, checkAlive, observe) {
    for (const entry of pendingEntries) {
      itemResults[entry.index].writeStage = STAGE.RELOAD_VERIFY;
    }

    const markVerifyUncertain = (code, message) => {
      for (const entry of pendingEntries) {
        const res = itemResults[entry.index];
        res.status = 'uncertain';
        res.errorCode = code;
        res.errorMessage = message;
      }
    };

    try {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: Math.min(timeout * 1000, 15000) });
      checkAlive();
    } catch (error) {
      const msg = error?.message || '刷新页面以核验云端持久化时发生异常，写入结果未知，请人工核实。';
      markVerifyUncertain('WriteStateUncertain', msg);
      return { blockingError: { code: isTargetClosedError(error) ? 'WriteStateUncertain' : 'ReloadVerifyFailed', message: msg } };
    }

    const reAuth = await this.ensureAuthenticated(config, page, checkAlive, observe);
    if (!reAuth.ok) {
      markVerifyUncertain('WriteStateUncertain', reAuth.blockingError.message);
      return { blockingError: reAuth.blockingError };
    }

    const sheetsToVerify = new Map();
    for (const entry of pendingEntries) {
      if (!sheetsToVerify.has(entry.sheetName)) {
        sheetsToVerify.set(entry.sheetName, {
          sheetId: entry.sheetId ?? entry.item?.target?.sheetId ?? null,
          sheetName: entry.sheetName,
        });
      }
    }
    const targetIdentity = frameGuard.documentIdentity(config.documentUrl);
    const snapshotsBySheet = new Map();
    const sheetReadErrors = new Map();

    for (const [sheetName, sheetInfo] of sheetsToVerify.entries()) {
      try {
        const switchRes = await this.switchToSheet(
          page,
          targetIdentity,
          { sheetId: sheetInfo.sheetId, sheetName, timeoutMs: timeout * 1000 },
          checkAlive
        );
        if (switchRes && switchRes.ok === false) {
          throw Object.assign(Error(switchRes.message || `刷新后无法切换到目标工作表「${sheetName}」。`), { code: switchRes.code || 'SheetNotFound' });
        }
        // <= 1 retry via maxAttempts: 2 for read-only reload verification.
        const res = await frameGuard.retryFrameRead(
          () => this.readSheetSnapshot(page, config, {
            sheetName,
            checkAlive,
            chunkTracker: this.browser?.sheetChunks,
            includeCellDetails: true,
          }),
          { maxAttempts: 2, checkAlive }
        );
        snapshotsBySheet.set(sheetName, res.snapshot);
      } catch (error) {
        sheetReadErrors.set(sheetName, error);
      }
    }

    for (const entry of pendingEntries) {
      const res = itemResults[entry.index];
      if (sheetReadErrors.has(entry.sheetName)) {
        const err = sheetReadErrors.get(entry.sheetName);
        res.status = 'uncertain';
        res.errorCode = 'WriteStateUncertain';
        res.errorMessage = err?.message || '刷新回读目标工作表失败，无法确认云端持久化结果。';
        continue;
      }

      const snapshot = snapshotsBySheet.get(entry.sheetName);
      const eff = gridSnapshot.effectiveCellDetails(snapshot, entry.row, entry.col);
      res.verifiedAfter = {
        rawValue: eff.rawValue,
        displayText: eff.displayText,
        isEmpty: eff.isEmpty,
        hasFormula: eff.hasFormula,
      };

      if (eff.isEmpty === false && valuesMatch(entry.item.valueText, entry.numericValue, eff.rawValue, eff.displayText)) {
        res.status = 'completed';
        res.writeStage = STAGE.DONE;
        res.errorCode = null;
        res.errorMessage = null;
      } else {
        res.status = 'failed';
        res.errorCode = 'VerifyMismatch';
        res.errorMessage = `刷新回读不一致（预期「${entry.item.valueText}」，实际「${eff.rawValue || eff.displayText || '空白'}」）。`;
      }
    }

    return { blockingError: null };
  }
}

module.exports = {
  WriteEngine,
  STAGE,
  valuesMatch,
  parseFiniteNumber,
  defaultSwitchToSheet,
};
