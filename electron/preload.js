'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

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
  parseTemplateFile: (filePath) => ipcRenderer.invoke('template:parse', filePath),
  // Electron 32 起 File.path 被移除，只能由主进程侧 webUtils 换回真实路径
  // 草稿镜像给外部 MCP 用；失败不抛，避免影响保存
  syncDraft: (kind, data) => ipcRenderer.invoke('draft:sync', { kind, data }).catch(() => ({ ok: false })),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return (file && file.path) || '';
    }
  },
  accioStatus: () => ipcRenderer.invoke('accio:status'),
  accioConfigure: (patch) => ipcRenderer.invoke('accio:configure', patch),
  aiEngine: () => ipcRenderer.invoke('ai:engine'),
  aiAsk: (payload) => ipcRenderer.invoke('ai:ask', payload),
  aiCheck: (payload) => ipcRenderer.invoke('ai:check', payload),
  copyText: (text) => ipcRenderer.invoke('app:copy-text', text),
  exportQuotePdf: (payload) => ipcRenderer.invoke('quote:export-pdf', payload),
  exportQuoteExcel: (payload) => ipcRenderer.invoke('quote:export-excel', payload),
  getExportDir: () => ipcRenderer.invoke('export:dir:get'),
  chooseExportDir: () => ipcRenderer.invoke('export:dir:choose'),
  openExportDir: () => ipcRenderer.invoke('export:dir:open'),
  savePack: (payload) => ipcRenderer.invoke('pack:save', payload),
  openPack: () => ipcRenderer.invoke('pack:open'),
  showWebviewMenu: (params) => ipcRenderer.send('menu:webview', params),
  onWindowState: (callback) => subscribe('window:state', callback),
  onShortcut: (callback) => subscribe('app:shortcut', callback),
  onDownloadComplete: (callback) => subscribe('app:download-complete', callback),
});

contextBridge.exposeInMainWorld('deepseekApi', {
  getConfig: () => ipcRenderer.invoke('deepseek:config'),
  saveConfig: (payload) => ipcRenderer.invoke('deepseek:save-config', payload),
  testConnection: () => ipcRenderer.invoke('deepseek:test'),
  disconnectKey: () => ipcRenderer.invoke('deepseek:disconnect'),
  reconnectKey: () => ipcRenderer.invoke('deepseek:reconnect'),
  setFallback: (enabled) => ipcRenderer.invoke('deepseek:set-fallback', enabled),
  forgetKey: () => ipcRenderer.invoke('deepseek:forget'),
  chat: (payload) => ipcRenderer.send('deepseek:chat', payload),
  abort: (requestId) => ipcRenderer.send('deepseek:abort', requestId),
  onEvent: (callback) => subscribe('deepseek:event', callback),
});
