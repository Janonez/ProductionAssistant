'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const { assertRendererBridgeAllowed } = require('./lib/preload-guard');

contextBridge.exposeInMainWorld('paHost', {
  postMessage(message) {
    assertRendererBridgeAllowed(message);
    ipcRenderer.send('bridge:message', message);
  },
  addEventListener(name, callback) {
    if (name !== 'message' || typeof callback !== 'function') return;
    ipcRenderer.on('bridge:response', (_event, response) => callback({ data: response }));
  },
});
