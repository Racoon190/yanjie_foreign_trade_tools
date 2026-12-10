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
  // 导入来件 → 候选字段（#147）。与 parseTemplateFile 是两条通道：
  // 那条产「版面模板」，这条产「可编辑字段」。入参 docType 为目标单据类型 'quote' | 'pi'。
  parseImportFile: (filePath, docType) => ipcRenderer.invoke('import:parse', { filePath, docType }),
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

/* 外部数据层（第三方公开数据，只进界面、不上纸面）。
 * 契约见 EXTERN-CONTRACT.md；所有方法 async，统一信封
 * {ok:boolean, data?, reason?, cached?, stale?}，永不 throw。 */
contextBridge.exposeInMainWorld('Extern', {
  ports: {
    status: (key) => ipcRenderer.invoke('extern:ports-status', key),
    bulk: (keys) => ipcRenderer.invoke('extern:ports-bulk', keys),
    meta: () => ipcRenderer.invoke('extern:ports-meta'),
  },
  incidents: {
    list: () => ipcRenderer.invoke('extern:incidents-list'),
    forPort: (key, opts) => ipcRenderer.invoke('extern:incidents-port', key, opts),
    forRoute: (a, b, opts) => ipcRenderer.invoke('extern:incidents-route', a, b, opts),
  },
  hs: {
    lookup: (productName) => ipcRenderer.invoke('extern:hs-lookup', productName),
  },
  eta: {
    estimate: (a, b, opts) => ipcRenderer.invoke('extern:eta', a, b, opts),
  },
  // 陆运驾车：本地估算，method 恒为 'local'。要真实路况需自申请 Mapbox token（未接入）。
  road: {
    estimate: (a, b, opts) => ipcRenderer.invoke('extern:road-estimate', a, b, opts),
  },
  routes: {
    list: () => ipcRenderer.invoke('extern:routes-list'),
  },
  refresh: (scope) => ipcRenderer.invoke('extern:refresh', scope),
  health: () => ipcRenderer.invoke('extern:health'),
});

/* 插件管理面（#178）。刻意与 `desktop` 分开暴露：
 * 设置页用 `window.pluginApi` 管插件；插件自己的 ui.js 跑在无 allow-same-origin 的 iframe 里，
 * 既拿不到 `desktop` 也拿不到这里（契约 §5「不转发任何 IPC 名」）。 */
contextBridge.exposeInMainWorld('pluginApi', {
  list: (options) => ipcRenderer.invoke('plugin:list', options || {}),
  toggle: (id, enabled) => ipcRenderer.invoke('plugin:toggle', { id, enabled }),
  install: (sourcePath) => ipcRenderer.invoke('plugin:install', { sourcePath }),
  update: (sourcePath) => ipcRenderer.invoke('plugin:update', { sourcePath }),
  reload: (id) => ipcRenderer.invoke('plugin:reload', { id }),
  uninstall: (id, keepData) => ipcRenderer.invoke('plugin:uninstall', { id, keepData: Boolean(keepData) }),
  pickSource: (mode) => ipcRenderer.invoke('plugin:pickSource', { mode: mode === 'dir' ? 'dir' : 'zip' }),
  /* 只做 storage 四件事；ui.js 的键值经渲染侧加载器转到这里，不直接给插件任何 IPC。 */
  storage: (payload) => ipcRenderer.invoke('plugin:storage', payload || {}),
  onChanged: (callback) => subscribe('plugin:changed', callback),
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
