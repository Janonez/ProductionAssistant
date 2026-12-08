'use strict';

const crypto = require('node:crypto');
const core = require('./core.js');
const site = require('./site-adapter.cjs');
const gridSnapshot = require('./grid-snapshot.cjs');
const positionEngine = require('./position-engine.cjs');
const frameGuard = require('./frame-guard.cjs');
const { locateFixedPosition } = require('./position-recorder.cjs');
const { documentUrl } = require('./session.cjs');

const DEFAULT_TIMEOUT_SECONDS = 15;
const MAX_TARGETS = 100;

function computeCellFingerprint({ sheetId, address, rawValue, displayText, hasFormula }) {
  const payload = JSON.stringify([
    String(sheetId ?? ''),
    String(address ?? '').trim().toUpperCase(),
    String(rawValue ?? ''),
    String(displayText ?? ''),
    Boolean(hasFormula),
  ]);
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

function mapLocateErrorCode(code) {
  switch (code) {
    case positionEngine.ERROR_CODES.SheetMissing:
    case positionEngine.ERROR_CODES.SheetAmbiguous:
      return 'SheetNotFound';
    case positionEngine.ERROR_CODES.DateNotFound:
    case positionEngine.ERROR_CODES.DateAmbiguous:
      return 'DateColumnNotFound';
    case positionEngine.ERROR_CODES.IdentityMismatch:
    case positionEngine.ERROR_CODES.SubHeaderMismatch:
      return 'RoundTripMismatch';
    case 'SnapshotIncomplete':
      return 'SnapshotIncomplete';
    default:
      return 'PositionInvalid';
  }
}

function isProtectedCacheMissing(targetResult) {
  return Boolean(
    targetResult &&
    targetResult.protection === 'protected' &&
    targetResult.eligibility === 'unknown' &&
    (targetResult.reason === 'range-privilege-missing' || targetResult.reason === 'range-privilege-expired')
  );
}

function mapPreflightPermission(inspectResult, targetResult, { isHeaded = false } = {}) {
  if (!inspectResult || typeof inspectResult !== 'object') {
    return {
      status: 'PermissionUnverified',
      code: 'PermissionUnverified',
      reason: 'permission-unavailable',
      message: '未能获取实时写入权限状态，请重试。',
    };
  }

  const reason = typeof targetResult?.reason === 'string' && targetResult.reason ? targetResult.reason : null;
  if (reason === 'authentication-required') {
    return {
      status: 'unknown',
      code: 'LoginRequired',
      reason,
      message: '当前登录已失效，请重新扫码登录。',
    };
  }
  if (reason === 'authentication-unconfirmed') {
    return {
      status: 'PermissionUnverified',
      code: 'PermissionUnverified',
      reason,
      message: '未能确认账号登录态，无法验证单元格写权限。',
    };
  }
  if (inspectResult.documentAccess === 'denied' || reason === 'document-access-denied') {
    return {
      status: 'readonly',
      code: 'DocumentReadOnly',
      reason: 'document-access-denied',
      message: '当前账号无文档访问权限。',
    };
  }
  if (inspectResult.editPermission === 'read-only' || reason === 'document-read-only') {
    return {
      status: 'readonly',
      code: 'DocumentReadOnly',
      reason: 'document-read-only',
      message: '当前文档仅支持查看，无法写入。',
    };
  }
  if (targetResult?.protection === 'unprotected' && targetResult?.eligibility === 'eligible') {
    return {
      status: 'writable',
      code: null,
      reason: reason || 'verified-prerequisites',
      message: null,
    };
  }
  if (reason === 'protected-read-only') {
    return {
      status: 'protected',
      code: 'CellProtected',
      reason: 'protected-read-only',
      message: '目标单元格位于受保护区域，当前账号无写入权限。',
    };
  }
  if (isProtectedCacheMissing(targetResult)) {
    return isHeaded
      ? {
          status: 'PermissionUnverified',
          code: 'PermissionUnverified',
          reason: 'range-privilege-expired-headed',
          message: '受保护区域的权限缓存已过期；为避免刷新当前打开的文档窗口，请关闭文档窗口后重试。',
        }
      : {
          status: 'PermissionUnverified',
          code: 'PermissionUnverified',
          reason: 'range-privilege-missing',
          message: '受保护区域的权限缓存未命中或已过期，未能确认写权限。',
        };
  }
  if (targetResult?.protection === 'protected') {
    return {
      status: 'protected',
      code: 'PermissionUnverified',
      reason: reason || 'protected-unverified',
      message: '目标单元格位于受保护区域，未能确认当前账号的写入权限。',
    };
  }

  return {
    status: 'PermissionUnverified',
    code: 'PermissionUnverified',
    reason: reason || inspectResult.code || 'permission-unverified',
    message: '未能确认目标单元格的实时写入权限。',
  };
}

function resolveTargetSheetName(position, targetDate, sheetNames) {
  if (!position || typeof position !== 'object' || position.status !== 'configured') {
    return {
      ok: false,
      code: 'PositionUnconfigured',
      message: '尚未录制填写位置。',
    };
  }

  if (position.mode === 'fixed') {
    const fixedLoc = locateFixedPosition(position, targetDate, sheetNames);
    if (!fixedLoc.ok) {
      return {
        ok: false,
        code: mapLocateErrorCode(fixedLoc.code),
        message: fixedLoc.message,
      };
    }
    return {
      ok: true,
      mode: 'fixed',
      sheetName: fixedLoc.sheet,
      fixedLoc,
    };
  }

  if (position.mode === 'identity') {
    const identity = position.identity;
    if (!identity || typeof identity !== 'object' || !identity.sheet) {
      return {
        ok: false,
        code: 'PositionInvalid',
        message: '填写位置配置无效，请重新录制。',
      };
    }
    const sheetCheck = positionEngine.resolveSheetName(identity.sheet, targetDate, sheetNames);
    if (!sheetCheck.ok) {
      return {
        ok: false,
        code: mapLocateErrorCode(sheetCheck.code),
        message: sheetCheck.message,
      };
    }
    return {
      ok: true,
      mode: 'identity',
      sheetName: sheetCheck.sheetName,
      identity,
    };
  }

  return {
    ok: false,
    code: 'PositionInvalid',
    message: '填写位置模式无效，请重新录制。',
  };
}

class PreflightInspector {
  constructor(browser, positionRecorder, options = {}) {
    this.browser = browser;
    this.positionRecorder = positionRecorder;
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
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
        observe({ invalidation: 'LoginExpired', source: 'inspectRunTargets', reasonCode });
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
        observe({ invalidation: 'LoginExpired', source: 'inspectRunTargets', reasonCode: 'LoginCredentialsMissing' });
        return {
          ok: false,
          blockingError: { code: 'LoginRequired', message: '当前专属会话未发现保存的登录资料，请先扫码登录。' },
        };
      }
    }

    try {
      await frameGuard.retryFrameRead(() => site.assertNoLogin(page), { checkAlive });
    } catch (error) {
      if (error?.code === 'LoginRequired') {
        observe({
          invalidation: 'LoginExpired',
          source: 'inspectRunTargets',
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

  async inspectRunTargets(request = {}, observe = () => {}) {
    const rawUrl = request.documentUrl || request.config?.documentUrl;
    const docUrl = documentUrl(rawUrl);
    const targetIdentity = frameGuard.documentIdentity(docUrl);
    if (!targetIdentity) {
      throw Object.assign(Error('目标文档链接无效。'), { code: 'InvalidDocumentUrl' });
    }

    const targetDate = request.targetDate;
    core.dateParts(targetDate);

    if (!Array.isArray(request.targets) || request.targets.length > MAX_TARGETS) {
      throw Error(`请提供 0 至 ${MAX_TARGETS} 个要预检的业务目标。`);
    }

    if (this.positionRecorder?.isRecording?.() || this.positionRecorder?.session?.state === 'recording') {
      return {
        blockingError: {
          code: 'RecorderBusy',
          message: '当前正在录制填写位置，请先完成或取消录制后再执行填报预检。',
        },
        documentName: null,
        isHeaded: Boolean(this.browser?.context && this.browser?.headless === false),
        inspectedSheets: [],
        items: [],
      };
    }

    if (request.targets.length === 0) {
      return {
        blockingError: null,
        documentName: null,
        isHeaded: false,
        inspectedSheets: [],
        items: [],
      };
    }

    const timeout = Number.isInteger(request.timeout) && request.timeout >= 5 && request.timeout <= 120
      ? request.timeout
      : Number.isInteger(request.config?.timeout) && request.config.timeout >= 5 && request.config.timeout <= 120
        ? request.config.timeout
        : DEFAULT_TIMEOUT_SECONDS;
    const config = { documentUrl: docUrl, timeout };

    let page;
    let isHeaded = false;
    if (this.browser.context && this.browser.headless === false) {
      const currentPage = this.browser.page;
      if (currentPage && !currentPage.isClosed?.() && frameGuard.documentIdentity(currentPage.url()) === targetIdentity) {
        page = currentPage;
        isHeaded = true;
      } else {
        return {
          blockingError: {
            code: 'ManualSessionBusy',
            message: '当前有人工网页正在使用，请关闭该文档窗口后重试。',
          },
          documentName: null,
          isHeaded: true,
          inspectedSheets: [],
          items: [],
        };
      }
    } else {
      page = await this.browser.backgroundPage(config);
      isHeaded = false;
    }

    const generation = this.browser.generation;
    const checkAlive = () => {
      if (typeof this.browser?.checkGeneration === 'function') {
        this.browser.checkGeneration(generation);
      }
    };

    const authCheck = await this.ensureAuthenticated(config, page, checkAlive, observe);
    if (!authCheck.ok) {
      return {
        blockingError: authCheck.blockingError,
        documentName: null,
        isHeaded,
        inspectedSheets: [],
        items: [],
      };
    }

    let activeSnapshot;
    try {
      const activeRes = await frameGuard.retryFrameRead(
        () => gridSnapshot.readSheetSnapshot(page, config, {
          checkAlive,
          chunkTracker: this.browser?.sheetChunks,
          includeCellDetails: true,
        }),
        { checkAlive }
      );
      activeSnapshot = activeRes.snapshot;
    } catch (error) {
      if (error?.code === 'AccessDenied') {
        const auth = this.browser.authentication?.snapshot?.();
        if (auth?.authentication === 'authenticated' && auth.authenticationSource === 'server' && !auth.authenticationStale) {
          observe({ invalidation: 'AccessDenied', source: 'inspectRunTargets', reasonCode: 'AccessDenied' });
        }
        return {
          blockingError: { code: 'AccessDenied', message: '当前账号无权访问目标文档。' },
          documentName: null,
          isHeaded,
          inspectedSheets: [],
          items: [],
        };
      }
      if (error?.code === 'SnapshotIncomplete') {
        return {
          blockingError: { code: 'SnapshotIncomplete', message: error.message },
          documentName: null,
          isHeaded,
          inspectedSheets: [],
          items: request.targets.map(t => ({
            businessId: String(t?.businessId ?? ''),
            businessName: String(t?.businessName ?? ''),
            ok: false,
            error: { code: 'SnapshotIncomplete', message: error.message },
          })),
        };
      }
      throw error;
    }

    const sheetNames = activeSnapshot.sheetNames || [activeSnapshot.sheetName];
    const snapshotsBySheet = new Map([[activeSnapshot.sheetName, activeSnapshot]]);
    const sheetReadErrors = new Map();

    const itemResults = new Array(request.targets.length);
    const sheetGroups = new Map();

    for (let i = 0; i < request.targets.length; i++) {
      const target = request.targets[i] || {};
      const businessId = typeof target.businessId === 'string' ? target.businessId : '';
      const businessName = typeof target.businessName === 'string' ? target.businessName : businessId;
      const resolvedSheet = resolveTargetSheetName(target.position, targetDate, sheetNames);
      if (!resolvedSheet.ok) {
        itemResults[i] = {
          businessId,
          businessName,
          ok: false,
          error: { code: resolvedSheet.code, message: resolvedSheet.message },
        };
        continue;
      }

      const sheetName = resolvedSheet.sheetName;
      if (!sheetGroups.has(sheetName)) {
        sheetGroups.set(sheetName, []);
      }
      sheetGroups.get(sheetName).push({ index: i, businessId, businessName, target, resolvedSheet });
    }

    // Read each target worksheet snapshot at most once.
    for (const [sheetName, group] of sheetGroups.entries()) {
      if (snapshotsBySheet.has(sheetName) || sheetReadErrors.has(sheetName)) continue;
      try {
        const res = await frameGuard.retryFrameRead(
          () => gridSnapshot.readSheetSnapshot(page, config, {
            sheetName,
            checkAlive,
            chunkTracker: this.browser?.sheetChunks,
            includeCellDetails: true,
          }),
          { checkAlive }
        );
        snapshotsBySheet.set(sheetName, res.snapshot);
      } catch (error) {
        sheetReadErrors.set(sheetName, {
          code: error?.code === 'SnapshotIncomplete' ? 'SnapshotIncomplete' : mapLocateErrorCode(error?.code),
          message: error?.message || `无法读取工作表「${sheetName}」的只读快照。`,
        });
      }

      if (sheetReadErrors.has(sheetName)) {
        const err = sheetReadErrors.get(sheetName);
        for (const entry of group) {
          itemResults[entry.index] = {
            businessId: entry.businessId,
            businessName: entry.businessName,
            ok: false,
            error: err,
          };
        }
      }
    }

    const locatedEntries = [];
    for (const [sheetName, group] of sheetGroups.entries()) {
      if (sheetReadErrors.has(sheetName)) continue;
      const snapshot = snapshotsBySheet.get(sheetName);
      for (const entry of group) {
        const { index, businessId, businessName, resolvedSheet } = entry;
        let located;
        if (resolvedSheet.mode === 'fixed') {
          const fixedLoc = resolvedSheet.fixedLoc;
          if (
            fixedLoc.row < 0 ||
            fixedLoc.col < 0 ||
            fixedLoc.row >= snapshot.totalRows ||
            fixedLoc.col >= snapshot.totalCols
          ) {
            itemResults[index] = {
              businessId,
              businessName,
              ok: false,
              error: {
                code: 'PositionInvalid',
                message: positionEngine.formatPositionError(positionEngine.ERROR_CODES.CoordinateOutOfBounds),
              },
            };
            continue;
          }
          located = fixedLoc;
        } else {
          located = positionEngine.locate(snapshot, resolvedSheet.identity, targetDate);
          if (!located.ok) {
            itemResults[index] = {
              businessId,
              businessName,
              ok: false,
              error: {
                code: mapLocateErrorCode(located.code),
                message: located.message,
              },
            };
            continue;
          }
        }

        const eff = gridSnapshot.effectiveCellDetails(snapshot, located.row, located.col);
        const targetRow = eff.originRow;
        const targetCol = eff.originCol;
        const address = positionEngine.toA1(targetRow, targetCol);
        const existing = {
          rawValue: eff.rawValue,
          displayText: eff.displayText,
          isEmpty: eff.isEmpty,
          hasFormula: eff.hasFormula,
        };
        const originalFingerprint = computeCellFingerprint({
          sheetId: snapshot.sheetId,
          address,
          rawValue: existing.rawValue,
          displayText: existing.displayText,
          hasFormula: existing.hasFormula,
        });

        itemResults[index] = {
          businessId,
          businessName,
          ok: true,
          target: {
            sheetId: snapshot.sheetId,
            sheetName: snapshot.sheetName,
            row: targetRow,
            col: targetCol,
            address,
          },
          existing,
          originalFingerprint,
          permission: null,
          error: null,
        };

        locatedEntries.push({
          itemIndex: index,
          sheetName: snapshot.sheetName,
          address,
          label: businessName || businessId,
        });
      }
    }

    let documentName = null;
    if (locatedEntries.length > 0) {
      if (typeof this.browser?.permissions?.inspect === 'function') {
        const permissionTargets = locatedEntries.map(entry => ({
          sheetName: entry.sheetName,
          address: entry.address,
          label: entry.label,
        }));
        const readPermissions = async () => {
          const authSnapshot = this.browser.authentication?.snapshot?.() || { authentication: 'unknown' };
          return this.browser.permissions.inspect(
            { ...config, permissionTargets },
            page,
            authSnapshot
          );
        };

        let inspectResult = await readPermissions();
        let inspectedTargets = Array.isArray(inspectResult?.permissionCheck?.targets)
          ? inspectResult.permissionCheck.targets
          : [];

        // 15s range-privilege cache expiry boundary:
        // - Headless background page: safe single read-only reload to capture getUserRangePrivilege.
        // - Headed user-opened page: NEVER call page.reload(); fail-closed to PermissionUnverified.
        if (!isHeaded && inspectedTargets.some(isProtectedCacheMissing)) {
          await page.reload({ waitUntil: 'domcontentloaded', timeout: Math.min(timeout * 1000, 15000) });
          checkAlive();
          const reAuth = await this.ensureAuthenticated(config, page, checkAlive, observe);
          if (!reAuth.ok) {
            return {
              blockingError: reAuth.blockingError,
              documentName: null,
              isHeaded,
              inspectedSheets: [...snapshotsBySheet.keys()],
              items: [],
            };
          }
          inspectResult = await readPermissions();
          inspectedTargets = Array.isArray(inspectResult?.permissionCheck?.targets)
            ? inspectResult.permissionCheck.targets
            : [];
        }

        documentName = inspectResult?.documentName ?? null;
        const authAfter = this.browser.authentication?.snapshot?.();
        if (authAfter?.authentication === 'authenticated' && authAfter.authenticationSource === 'server' && !authAfter.authenticationStale) {
          if (inspectResult?.documentAccess === 'denied') {
            observe({ invalidation: 'AccessDenied', source: 'inspectRunTargets', reasonCode: 'AccessDenied' });
          } else if (inspectResult?.documentAccess === 'allowed' && inspectResult?.editPermission === 'read-only') {
            observe({ invalidation: 'ReadOnly', source: 'inspectRunTargets', reasonCode: 'ReadOnly' });
          }
        }

        for (let idx = 0; idx < locatedEntries.length; idx++) {
          const locatedEntry = locatedEntries[idx];
          const perm = mapPreflightPermission(inspectResult, inspectedTargets[idx], { isHeaded });
          itemResults[locatedEntry.itemIndex].permission = perm;
        }
      } else {
        for (const locatedEntry of locatedEntries) {
          itemResults[locatedEntry.itemIndex].permission = {
            status: 'PermissionUnverified',
            code: 'PermissionUnverified',
            reason: 'permission-unavailable',
            message: '权限检查服务不可用，未能确认目标单元格的写权限。',
          };
        }
      }
    }

    return {
      blockingError: null,
      documentName,
      isHeaded,
      inspectedSheets: [...snapshotsBySheet.keys()],
      items: itemResults,
    };
  }
}

module.exports = {
  PreflightInspector,
  computeCellFingerprint,
  mapPreflightPermission,
  mapLocateErrorCode,
};
