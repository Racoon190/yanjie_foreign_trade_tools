'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('desktop', {
  minimize: () => ipcRenderer.send('win:minimize'),
  toggleMaximize: () => ipcRenderer.send('win:toggle-maximize'),
  close: () => ipcRenderer.send('win:close'),
  isMaximized: () => ipcRenderer.invoke('win:is-maximized'),
  toggleFullscreen: () => ipcRenderer.invoke('win:toggle-fullscreen'),
  getInfo: () => ipcRenderer.invoke('app:info'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  showItemInFolder: (filePath) => ipcRenderer.invoke('app:show-item', filePath),
  getFxRates: () => ipcRenderer.invoke('fx:rates'),
  mcpProbe: (url) => ipcRenderer.invoke('mcp:probe', url),
  translateTexts: (texts, target) => ipcRenderer.invoke('translate:texts', texts, target),
  getExtensions: () => ipcRenderer.invoke('app:extensions'),
  openExtensionUi: (id) => ipcRenderer.invoke('extensions:open-ui', id),
  openExtensionsDir: () => ipcRenderer.invoke('app:open-extensions-dir'),
  probeWebview: (host) => ipcRenderer.invoke('webview:probe', host),
  parseTemplateFile: (filePath) => ipcRenderer.invoke('template:parse', filePath),
  owlSettingsGet: () => ipcRenderer.invoke('owl:settings:get'),
  owlSettingsSet: (patch) => ipcRenderer.invoke('owl:settings:set', patch),
  accioStatus: () => ipcRenderer.invoke('accio:status'),
  accioConfigure: (patch) => ipcRenderer.invoke('accio:configure', patch),
  onExtensionsChanged: (callback) => subscribe('extensions:changed', callback),
  copyText: (text) => ipcRenderer.invoke('app:copy-text', text),
  exportQuotePdf: (payload) => ipcRenderer.invoke('quote:export-pdf', payload),
  exportQuoteExcel: (payload) => ipcRenderer.invoke('quote:export-excel', payload),
  showWebviewMenu: (params) => ipcRenderer.send('menu:webview', params),
  onWindowState: (callback) => subscribe('window:state', callback),
  onShortcut: (callback) => subscribe('app:shortcut', callback),
  onDownloadComplete: (callback) => subscribe('app:download-complete', callback),
});

contextBridge.exposeInMainWorld('deepseekApi', {
  getConfig: () => ipcRenderer.invoke('deepseek:config'),
  saveConfig: (payload) => ipcRenderer.invoke('deepseek:save-config', payload),
  testConnection: () => ipcRenderer.invoke('deepseek:test'),
  chat: (payload) => ipcRenderer.send('deepseek:chat', payload),
  abort: (requestId) => ipcRenderer.send('deepseek:abort', requestId),
  onEvent: (callback) => subscribe('deepseek:event', callback),
});
