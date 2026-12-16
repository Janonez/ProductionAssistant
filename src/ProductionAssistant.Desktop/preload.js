'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const BLOCKED_RENDERER_OPERATIONS = new Set([
  'settings.getFeishuRuntimeCredentials',
]);

contextBridge.exposeInMainWorld('paHost', {
  postMessage(message) {
    if (
      message &&
      typeof message === 'object' &&
      typeof message.operation === 'string' &&
      BLOCKED_RENDERER_OPERATIONS.has(message.operation.trim())
    ) {
      throw new Error(`受限操作禁止由渲染进程调用: ${message.operation}`);
    }
    ipcRenderer.send('bridge:message', message);
  },
  addEventListener(name, callback) {
    if (name !== 'message' || typeof callback !== 'function') return;
    ipcRenderer.on('bridge:response', (_event, response) => callback({ data: response }));
  },
});
