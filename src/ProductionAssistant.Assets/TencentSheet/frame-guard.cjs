'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

// Nested read operations share one retry budget; writes never enter this scope.
const frameReadScope = new AsyncLocalStorage();

const TRANSIENT_FRAME_DETACHED_PATTERN = /\bframe (?:has been|was|is) detached\b/i;
const TRANSIENT_CONTEXT_PATTERN = /execution context was destroyed|cannot find context with specified id/i;
const NON_TRANSIENT_CLOSED_PATTERN = /target (?:page, context or browser has been )?closed|page has been closed|browser has been closed|session closed/i;
const NON_TRANSIENT_CODES = new Set([
  'LoginRequired',
  'SessionClosed',
  'PageClosed',
  'TargetClosed',
  'SelectionMutatedDuringRead',
]);

function documentIdentity(value) {
  try {
    const u = new URL(value);
    return u.origin + u.pathname.replace(/\/$/, '');
  } catch {
    return null;
  }
}

function isTransientFrameError(error) {
  if (!error) return false;
  if (NON_TRANSIENT_CODES.has(error.code)) return false;
  const message = String(error.message || '');
  if (NON_TRANSIENT_CLOSED_PATTERN.test(message)) return false;
  if (error.code === 'FrameDetached') return true;
  return TRANSIENT_FRAME_DETACHED_PATTERN.test(message) || TRANSIENT_CONTEXT_PATTERN.test(message);
}

async function safeIsSubframeVisible(frame) {
  if (!frame) return false;
  if (!frame.parentFrame?.()) return true;
  if (typeof frame.isDetached === 'function' && frame.isDetached()) return false;
  let element = null;
  try {
    element = await frame.frameElement();
    return Boolean(element && await element.isVisible());
  } catch (error) {
    if (isTransientFrameError(error)) return false;
    throw error;
  } finally {
    await element?.dispose?.().catch(() => {});
  }
}

async function retryFrameRead(action, { maxAttempts = 3, checkAlive } = {}) {
  if (frameReadScope.getStore()) {
    if (typeof checkAlive === 'function') {
      await checkAlive();
    }
    return action();
  }

  const attempts = Number.isInteger(maxAttempts) && maxAttempts >= 1 ? maxAttempts : 3;
  return frameReadScope.run(true, async () => {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (typeof checkAlive === 'function') {
        await checkAlive();
      }
      try {
        return await action();
      } catch (error) {
        if (!isTransientFrameError(error)) throw error;
        if (attempt === attempts) {
          throw Object.assign(
            Error(`iframe 重建期间读取失败（已尝试 ${attempts} 次），请待页面稳定后重试。`, { cause: error }),
            { code: 'FrameDetached', details: error?.message || '' }
          );
        }
      }
    }
  });
}

function resolveDocumentFrames(page, targetIdentity) {
  if (!page || page.isClosed?.()) return [];

  let expected = null;
  if (targetIdentity !== undefined && targetIdentity !== null && targetIdentity !== '') {
    expected = documentIdentity(targetIdentity);
    if (!expected) return [];
  }

  if (typeof page.frames === 'function') {
    const active = [];
    for (const frame of page.frames()) {
      if (!frame || (typeof frame.isDetached === 'function' && frame.isDetached())) continue;
      let frameUrl;
      try {
        frameUrl = frame.url?.();
      } catch {
        continue;
      }
      if (!expected || documentIdentity(frameUrl) === expected) {
        active.push(frame);
      }
    }
    return active;
  }

  let pageUrl;
  try {
    pageUrl = page.url?.();
  } catch {
    return [];
  }
  return !expected || documentIdentity(pageUrl) === expected ? [page] : [];
}

module.exports = {
  documentIdentity,
  isTransientFrameError,
  isFrameDetached: isTransientFrameError,
  safeIsSubframeVisible,
  retryFrameRead,
  resolveDocumentFrames,
};
