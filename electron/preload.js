'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

/* 插件通道白名单（#186）。这九条必须与 main.js `registerPluginIpc()` 里注册的
 * `handle('plugin:*')` 一一对应；多一条会指向不存在的通道，少一条会让某个功能哑掉。
 * 为什么用白名单而不是直通 ipcRenderer：渲染页如果能拼任意通道名，等于拿到全量主进程 IPC
 * （读文件、发邮件、导出都能拼出来）。越权通道回 channel-not-allowed，不抛。 */
const PLUGIN_CHANNELS = [
  'plugin:list',
  'plugin:toggle',
  'plugin:install',
  'plugin:update',
  'plugin:reload',
  'plugin:uninstall',
  'plugin:pickSource',
  'plugin:uiUrl',
  'plugin:storage',
];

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

  /* 插件管理面（#178 建，**#186 收敛为唯一形态**）。
   *
   * 这里曾经把九件事平铺成 `window.pluginApi`，而两个消费方（src/plugin-loader.js:213、
   * src/plugin-ui.js:70）都在找 `window.desktop.plugin` —— 三种探测全部落空，
   * 统一回 `no-host`，设置里的插件页因此是**死的**，而且看起来像"宿主还没接上"，不像故障。
   *
   * 现在只留这一种：desktop.plugin.invoke(channel, payload)。旧形态已删，
   * 不要再加回 `window.pluginApi` 或 `desktop.pluginXxx` —— 两套同样好用，但接手的人会踩错。
   *
   * 插件自己的 ui.js 跑在无 allow-same-origin 的 iframe 里，既拿不到 `desktop` 也拿不到这里
   * （契约 §5「不转发任何 IPC 名」）；它要 storage 时经渲染侧加载器转进来。 */
  plugin: {
    invoke: (channel, payload) => {
      const name = String(channel == null ? '' : channel);
      if (PLUGIN_CHANNELS.indexOf(name) < 0) {
        return Promise.resolve({
          ok: false,
          code: 'CHANNEL_NOT_ALLOWED',
          reason: 'channel-not-allowed',
          message: '不允许的插件通道：' + (name || '(空)'),
        });
      }
      return ipcRenderer.invoke(name, payload == null ? {} : payload);
    },
    onChanged: (callback) => subscribe('plugin:changed', callback),
  },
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
