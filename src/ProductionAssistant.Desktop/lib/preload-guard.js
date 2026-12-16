'use strict';

const BLOCKED_RENDERER_OPERATIONS = new Set([
  'settings.getFeishuRuntimeCredentials',
]);

function isBlockedRendererOperation(operation) {
  return typeof operation === 'string' && BLOCKED_RENDERER_OPERATIONS.has(operation.trim());
}

function assertRendererBridgeAllowed(message) {
  if (message && typeof message === 'object' && isBlockedRendererOperation(message.operation)) {
    throw new Error(`受限操作禁止由渲染进程调用: ${message.operation}`);
  }
}

module.exports = {
  BLOCKED_RENDERER_OPERATIONS,
  isBlockedRendererOperation,
  assertRendererBridgeAllowed,
};
