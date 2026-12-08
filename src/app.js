'use strict';

const MODULES = {
  translate: {
    title: '翻译',
    eyebrow: 'GOOGLE TRANSLATE',
    subtitle: '即时翻译，跨越语言边界',
    host: 'translate.google.com',
    url: 'https://translate.google.com/?hl=zh-CN&sl=en&tl=zh-CN&op=translate',
    webviewId: 'webview-translate',
  },
  currency: {
    title: '汇率',
    eyebrow: 'WISE CURRENCY CONVERTER',
    subtitle: 'Wise 实时汇率，换汇成本一目了然',
    host: 'wise.com',
    url: 'https://wise.com/zh-cn/currency-converter/cny-to-usd-rate?amount=1000',
    webviewId: 'webview-currency',
  },
  time: {
    title: '世界时间',
    eyebrow: 'WORLD CLOCK',
    subtitle: '全球时区，一屏掌握',
    host: 'world-clock.app',
    url: 'https://world-clock.app/zh/',
    webviewId: 'webview-time',
  },
  chat: {
    title: 'DeepSeek',
    eyebrow: 'DEEPSEEK CHAT',
    subtitle: 'API 直连 · 长上下文 · 深度思考',
    host: 'api.deepseek.com',
    url: 'https://chat.deepseek.com/',
    webviewId: 'webview-chat',
    lazy: true,
  },
  quote: {
    title: '报价计算器',
    eyebrow: 'QUOTE BUILDER',
    subtitle: '成本测算 · 实时预览 · 一键导出',
    host: '本地报价',
    url: '',
    webviewId: null,
    native: true,
  },
};

const DEFAULT_TAB_ORDER = ['translate', 'currency', 'time', 'chat', 'quote'];
// 侧边栏顺序可在界面上拖拽调整，顺序会写进本地存储；Ctrl + 1…5 跟随当前顺序。
let TAB_ORDER = DEFAULT_TAB_ORDER.slice();
// 全部工作台都有侧边栏入口，不再有隐藏页签。
const EXTRA_GUEST_KEYS = [];
const NAV_ORDER_KEY = 'yanjie:nav:order:v1';
const SELLER_PROFILE_KEY = 'yanjie:seller:v1';
const MCP_SERVERS_KEY = 'yanjie:mcp:servers:v1';
const ACCIO_KEY = 'yanjie:accio:channel:v1';
const ZOOM_MIN = -3;
const ZOOM_MAX = 4;

const state = {
  // 打开就进报价单：翻译、汇率、世界时间是辅助工具，不该占着首页
  activeTab: 'quote',
  modules: {},
  online: navigator.onLine,
  toastTimer: null,
  initialized: false,
  tabHistory: [],
  mcpServers: [],
};

const elements = {
  body: document.body,
  moduleTitle: document.getElementById('moduleTitle'),
  moduleEyebrow: document.getElementById('moduleEyebrow'),
  moduleSubtitle: document.getElementById('moduleSubtitle'),
  navItems: Array.from(document.querySelectorAll('.nav-item')),
  views: Array.from(document.querySelectorAll('.view')),
  webviews: {},
  states: {},
  backButton: document.getElementById('backButton'),
  forwardButton: document.getElementById('forwardButton'),
  reloadButton: document.getElementById('reloadButton'),
  externalButton: document.getElementById('externalButton'),
  minimizeButton: document.getElementById('minimizeButton'),
  maximizeButton: document.getElementById('maximizeButton'),
  closeButton: document.getElementById('closeButton'),
  networkPill: document.getElementById('networkPill'),
  networkText: document.getElementById('networkText'),
  loadProgress: document.getElementById('loadProgress'),
  currentHost: document.getElementById('currentHost'),
  loadStatus: document.getElementById('loadStatus'),
  statusLight: document.getElementById('statusLight'),
  appVersion: document.getElementById('appVersion'),
  modalVersion: document.getElementById('modalVersion'),
  sideDate: document.getElementById('sideDate'),
  sideTime: document.getElementById('sideTime'),
  helpButton: document.getElementById('helpButton'),
  helpModal: document.getElementById('helpModal'),
  helpClose: document.getElementById('helpClose'),
  nav: document.querySelector('.nav'),
  settingsButton: document.getElementById('settingsButton'),
  settingsModal: document.getElementById('yanjieSettingsModal'),
  settingsClose: document.getElementById('settingsClose'),
  settingsVersion: document.getElementById('settingsVersion'),
  settingsApiKey: document.getElementById('settingsApiKey'),
  settingsBaseUrl: document.getElementById('settingsBaseUrl'),
  settingsModel: document.getElementById('settingsModel'),
  settingsTemperature: document.getElementById('settingsTemperature'),
  settingsApiStatus: document.getElementById('settingsApiStatus'),
  settingsTestKey: document.getElementById('settingsTestKey'),
  settingsClearKey: document.getElementById('settingsClearKey'),
  settingsReconnect: document.getElementById('settingsReconnect'),
  settingsForgetKey: document.getElementById('settingsForgetKey'),
  settingsFallback: document.getElementById('settingsFallback'),
  settingsSaveKey: document.getElementById('settingsSaveKey'),
  settingsSellerCompany: document.getElementById('settingsSellerCompany'),
  settingsSellerCompanyEn: document.getElementById('settingsSellerCompanyEn'),
  settingsSellerContact: document.getElementById('settingsSellerContact'),
  settingsSellerPhone: document.getElementById('settingsSellerPhone'),
  settingsSellerEmail: document.getElementById('settingsSellerEmail'),
  settingsSellerWebsite: document.getElementById('settingsSellerWebsite'),
  settingsSellerAddress: document.getElementById('settingsSellerAddress'),
  settingsSellerAddressEn: document.getElementById('settingsSellerAddressEn'),
  settingsBankBeneficiary: document.getElementById('settingsBankBeneficiary'),
  settingsBankName: document.getElementById('settingsBankName'),
  settingsBankAccount: document.getElementById('settingsBankAccount'),
  settingsBankSwift: document.getElementById('settingsBankSwift'),
  settingsBankAddress: document.getElementById('settingsBankAddress'),
  settingsBankShow: document.getElementById('settingsBankShow'),
  bankPaste: document.getElementById('bankPaste'),
  bankParse: document.getElementById('bankParse'),
  bankParseStatus: document.getElementById('bankParseStatus'),
  settingsSellerStatus: document.getElementById('settingsSellerStatus'),
  settingsSaveSeller: document.getElementById('settingsSaveSeller'),
  logoGrid: document.getElementById('logoGrid'),
  logoFile: document.getElementById('logoFile'),
  logoUpload: document.getElementById('logoUpload'),
  logoStatus: document.getElementById('logoStatus'),
  sealGrid: document.getElementById('sealGrid'),
  sealFile: document.getElementById('sealFile'),
  sealUpload: document.getElementById('sealUpload'),
  sealStatus: document.getElementById('sealStatus'),
  settingsExportDir: document.getElementById('settingsExportDir'),
  settingsExportStatus: document.getElementById('settingsExportStatus'),
  settingsExportOpen: document.getElementById('settingsExportOpen'),
  settingsExportChoose: document.getElementById('settingsExportChoose'),
  mcpList: document.getElementById('mcpList'),
  mcpStatus: document.getElementById('mcpStatus'),
  mcpAdd: document.getElementById('mcpAdd'),
  mcpExport: document.getElementById('mcpExport'),
  mcpSave: document.getElementById('mcpSave'),
  settingsAccioGateway: document.getElementById('settingsAccioGateway'),
  settingsAccioToken: document.getElementById('settingsAccioToken'),
  settingsAccioStatus: document.getElementById('settingsAccioStatus'),
  settingsAccioTest: document.getElementById('settingsAccioTest'),
  settingsAccioCopy: document.getElementById('settingsAccioCopy'),
  settingsAccioAuto: document.getElementById('settingsAccioAuto'),
  settingsAccioSave: document.getElementById('settingsAccioSave'),
  accioToolSearch: document.getElementById('accioToolSearch'),
  accioToolLoad: document.getElementById('accioToolLoad'),
  accioToolList: document.getElementById('accioToolList'),
  accioArgs: document.getElementById('accioArgs'),
  accioRun: document.getElementById('accioRun'),
  accioResult: document.getElementById('accioResult'),
  quoteTplChange: document.getElementById('quoteTplChange'),
  quoteTplAdd: document.getElementById('quoteTplAdd'),
  piTplChange: document.getElementById('piTplChange'),
  piTplAdd: document.getElementById('piTplAdd'),
  tplModal: document.getElementById('tplModal'),
  tplGrid: document.getElementById('tplGrid'),
  tplClose: document.getElementById('tplClose'),
  tplModalTitle: document.getElementById('tplModalTitle'),
  tplAddModal: document.getElementById('tplAddModal'),
  tplAddClose: document.getElementById('tplAddClose'),
  tplDrop: document.getElementById('tplDrop'),
  tplFile: document.getElementById('tplFile'),
  tplForm: document.getElementById('tplForm'),
  tplName: document.getElementById('tplName'),
  tplAccent: document.getElementById('tplAccent'),
  tplTable: document.getElementById('tplTable'),
  tplParseNote: document.getElementById('tplParseNote'),
  tplSave: document.getElementById('tplSave'),
  tplCancel: document.getElementById('tplCancel'),
  tplExportPack: document.getElementById('tplExportPack'),
  tplImportPack: document.getElementById('tplImportPack'),
  toast: document.getElementById('toast'),
  toastText: document.getElementById('toastText'),
  topbar: document.querySelector('.topbar'),
};

function initializeModuleState() {
  for (const key of [...TAB_ORDER, ...EXTRA_GUEST_KEYS]) {
    const webview = MODULES[key].webviewId
      ? document.getElementById(MODULES[key].webviewId)
      : null;
    const viewState = document.querySelector(`[data-view-state="${key}"]`);
    state.modules[key] = {
      key,
      native: Boolean(MODULES[key].native),
      webview,
      viewState,
      loading: false,
      failed: false,
      everLoaded: false,
      domReady: false,
      lastError: null,
      zoom: readStoredZoom(key),
      started: false,
      contentProbeTimer: null,
      probeAttempts: 0,
      probeInFlight: false,
    };
    elements.webviews[key] = webview;
    elements.states[key] = viewState;
  }
}

function readStoredZoom(key) {
  const raw = window.localStorage.getItem(`yanjie:zoom:${key}`);
  const zoom = Number(raw);
  if (!Number.isFinite(zoom)) return 0;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

function storeZoom(key, zoom) {
  try {
    window.localStorage.setItem(`yanjie:zoom:${key}`, String(zoom));
  } catch {
    /* Local storage is optional. */
  }
}

function currentModule() {
  return state.modules[state.activeTab];
}

// 每个页签只有一个页面，当前页签就是当前 guest。
function activeGuestKey() {
  return state.activeTab;
}

function activeGuest() {
  return state.modules[activeGuestKey()] || currentModule();
}

function getFallbackUserAgent() {
  return navigator.userAgent
    .replace(/\sElectron\/[\d.]+/i, '')
    .replace(/\sYanJie\/[\d.]+/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function setViewState(key, mode) {
  const moduleState = state.modules[key];
  if (!moduleState || !moduleState.viewState) return;
  moduleState.viewState.dataset.state = mode;
}

function setErrorDetail(key, message) {
  const moduleState = state.modules[key];
  if (!moduleState) return;
  const detail = moduleState.viewState?.querySelector('.error-detail');
  if (detail) detail.textContent = message;
}

function errorMessageForCode(code) {
  switch (code) {
    case -106:
      return '网络连接已断开，请检查 Wi-Fi 或网线后重试。';
    case -105:
      return '无法解析服务器地址，请检查网络或 DNS 设置。';
    case -118:
    case -7:
      return '连接服务器超时，请稍后重试。';
    case -102:
      return '服务器拒绝了连接，请稍后重试。';
    case -200:
      return '安全证书校验失败，无法建立连接。';
    default:
      return '网络请求未能完成，请检查网络连接后重试。';
  }
}

function updateNetworkUi() {
  state.online = navigator.onLine;
  elements.networkPill.classList.toggle('is-offline', !state.online);
  elements.networkText.textContent = state.online ? '在线' : '离线';
  elements.networkPill.title = state.online ? '网络已连接' : '网络已断开';
  updateStatusBar();
}

function chatApiMode() {
  return state.activeTab === 'chat' && window.ChatApp?.getMode?.() === 'api';
}

function updateStatusBar() {
  const moduleState = activeGuest();
  if (!moduleState) return;

  if (moduleState.native) {
    elements.currentHost.textContent = '本地报价';
    elements.loadStatus.textContent = '自动保存';
    elements.statusLight.classList.remove('is-busy', 'is-offline');
    return;
  }

  if (chatApiMode()) {
    elements.currentHost.textContent = 'api.deepseek.com';
    elements.loadStatus.textContent = state.online ? 'API 对话' : '网络已断开';
    elements.statusLight.classList.remove('is-busy');
    elements.statusLight.classList.toggle('is-offline', !state.online);
    return;
  }

  const webview = moduleState.webview;
  let host = MODULES[activeGuestKey()].host;
  let url = '';
  try {
    url = webview.getURL();
    if (url && url.startsWith('http')) host = new URL(url).hostname;
  } catch {
    /* The guest is not ready yet. */
  }

  elements.currentHost.textContent = host;
  elements.statusLight.classList.remove('is-busy', 'is-offline');

  if (!state.online) {
    elements.loadStatus.textContent = '网络已断开';
    elements.statusLight.classList.add('is-offline');
    return;
  }

  if (moduleState.failed) {
    elements.loadStatus.textContent = '连接失败';
    elements.statusLight.classList.add('is-offline');
    return;
  }

  if (moduleState.loading || !moduleState.everLoaded) {
    elements.loadStatus.textContent = moduleState.loading ? '正在加载' : '等待连接';
    elements.statusLight.classList.add('is-busy');
    return;
  }

  elements.loadStatus.textContent = '已连接';
}

function updateProgress() {
  const moduleState = activeGuest();
  const loading = Boolean(moduleState?.loading && !moduleState.native);
  elements.loadProgress.classList.toggle('is-loading', loading);
}

function updateNavigationButtons() {
  const moduleState = activeGuest();
  if (!moduleState || moduleState.native) {
    elements.backButton.disabled = true;
    elements.forwardButton.disabled = true;
    elements.reloadButton.disabled = true;
    elements.externalButton.disabled = true;
    return;
  }

  if (chatApiMode()) {
    elements.backButton.disabled = true;
    elements.forwardButton.disabled = true;
    elements.reloadButton.disabled = true;
    elements.externalButton.disabled = false;
    return;
  }

  elements.reloadButton.disabled = false;
  elements.externalButton.disabled = false;
  let canGoBack = false;
  let canGoForward = false;
  try {
    canGoBack = moduleState.webview.canGoBack();
    canGoForward = moduleState.webview.canGoForward();
  } catch {
    /* Not attached yet. */
  }
  elements.backButton.disabled = !canGoBack;
  elements.forwardButton.disabled = !canGoForward;
}

function updateTabUi() {
  const module = MODULES[state.activeTab];
  elements.body.dataset.tab = state.activeTab;
  elements.moduleTitle.textContent = module.title;
  elements.moduleEyebrow.textContent = module.eyebrow;
  elements.moduleSubtitle.textContent = module.subtitle;
  document.title = `${module.title} · 言界`;

  for (const item of elements.navItems) {
    const active = item.dataset.tab === state.activeTab;
    item.classList.toggle('is-active', active);
    item.setAttribute('aria-current', active ? 'page' : 'false');
  }

  for (const view of elements.views) {
    view.classList.toggle('is-active', view.dataset.view === state.activeTab);
  }

  const moduleState = activeGuest();
  if (!moduleState || moduleState.native) {
    updateProgress();
    updateNavigationButtons();
    updateStatusBar();
    window.QuoteApp?.onActivate();
    window.PIApp?.onActivate();
    return;
  }

  if (state.activeTab === 'chat') {
    if (window.ChatApp?.getMode?.() === 'api') {
      updateProgress();
      updateNavigationButtons();
      updateStatusBar();
      return;
    }
    ensureWebview('chat');
  }

  if (moduleState.everLoaded) {
    setViewState(moduleState.key, 'none');
  } else if (moduleState.failed) {
    setViewState(moduleState.key, 'error');
  } else {
    setViewState(moduleState.key, 'loading');
  }

  updateProgress();
  updateNavigationButtons();
  updateStatusBar();
}

function activateTab(key) {
  if (!MODULES[key]) return false;
  state.activeTab = key;
  const stackLine = String(new Error().stack || '')
    .split('\n')
    .slice(2, 4)
    .join(' <- ')
    .trim();
  state.tabHistory.push({ at: Date.now(), key, stackLine });
  if (state.tabHistory.length > 30) state.tabHistory.shift();
  updateTabUi();
  if (key === 'chat' && window.ChatApp?.getMode?.() === 'api') {
    window.ChatApp?.focus?.();
  }
  return true;
}

function clearContentProbe(moduleState) {
  if (moduleState.contentProbeTimer) {
    window.clearTimeout(moduleState.contentProbeTimer);
    moduleState.contentProbeTimer = null;
  }
  moduleState.probeInFlight = false;
}

function hideLoadingOnSuccess(key) {
  const moduleState = state.modules[key];
  if (!moduleState) return;
  clearContentProbe(moduleState);
  moduleState.everLoaded = true;
  moduleState.loading = false;
  moduleState.failed = false;
  moduleState.lastError = null;
  setViewState(key, 'none');
  if (state.activeTab === key) {
    updateProgress();
    updateNavigationButtons();
    updateStatusBar();
  }
}

function scheduleContentProbe(key, delayMs) {
  const moduleState = state.modules[key];
  if (!moduleState || moduleState.everLoaded) return;
  window.clearTimeout(moduleState.contentProbeTimer);
  moduleState.probeAttempts = 0;
  moduleState.contentProbeTimer = window.setTimeout(
    () => probeContentReady(key),
    delayMs
  );
}

function probeContentReady(key) {
  const moduleState = state.modules[key];
  if (!moduleState || moduleState.everLoaded || moduleState.failed) return;
  if (moduleState.probeInFlight) return;

  moduleState.probeInFlight = true;
  moduleState.probeAttempts += 1;

  let probe;
  try {
    probe = moduleState.webview.executeJavaScript(
      `(() => {
        const body = document.body;
        return {
          hasBody: Boolean(body),
          textLength: body ? body.innerText.trim().length : 0,
          readyState: document.readyState,
          title: document.title,
        };
      })()`,
      true
    );
  } catch {
    moduleState.probeInFlight = false;
    if (moduleState.probeAttempts < 16) {
      moduleState.contentProbeTimer = window.setTimeout(
        () => probeContentReady(key),
        750
      );
    }
    return;
  }

  Promise.resolve(probe)
    .then((result) => {
      moduleState.probeInFlight = false;
      if (moduleState.everLoaded || moduleState.failed) return;
      const hasUsableContent =
        result &&
        result.hasBody &&
        (result.textLength > 20 ||
          result.readyState === 'complete' ||
          moduleState.probeAttempts >= 8);

      if (hasUsableContent) {
        hideLoadingOnSuccess(key);
        return;
      }
      if (moduleState.probeAttempts < 18) {
        moduleState.contentProbeTimer = window.setTimeout(
          () => probeContentReady(key),
          750
        );
      }
    })
    .catch(() => {
      moduleState.probeInFlight = false;
      if (moduleState.probeAttempts < 18) {
        moduleState.contentProbeTimer = window.setTimeout(
          () => probeContentReady(key),
          750
        );
      }
    });
}

function handleLoadStart(key) {
  const moduleState = state.modules[key];
  if (!moduleState) return;
  moduleState.loading = true;
  moduleState.failed = false;

  if (!moduleState.everLoaded) {
    setViewState(key, 'loading');
  }

  if (state.activeTab === key) {
    updateProgress();
    updateStatusBar();
  }
}

function handleLoadStop(key) {
  const moduleState = state.modules[key];
  if (!moduleState) return;
  moduleState.loading = false;

  if (!moduleState.failed && !moduleState.everLoaded) {
    hideLoadingOnSuccess(key);
  }

  if (state.activeTab === key) {
    updateProgress();
    updateNavigationButtons();
    updateStatusBar();
  }
}

function handleLoadFailure(key, event) {
  if (!event || event.errorCode === -3 || event.isMainFrame === false) return;
  const moduleState = state.modules[key];
  if (!moduleState) return;

  clearContentProbe(moduleState);
  moduleState.loading = false;
  moduleState.failed = true;
  moduleState.lastError = event.errorCode;
  setErrorDetail(key, errorMessageForCode(event.errorCode));
  setViewState(key, 'error');

  if (state.activeTab === key) {
    updateProgress();
    updateStatusBar();
  }
}

function handleNavigate(key, url) {
  if (!url || !url.startsWith('http')) return;
  if (state.activeTab === key) {
    updateNavigationButtons();
    updateStatusBar();
  }
}

function attachWebviewEvents(key, webview) {
  webview.addEventListener('dom-ready', () => {
    const moduleState = state.modules[key];
    moduleState.domReady = true;
    try {
      webview.setZoomLevel(moduleState.zoom);
    } catch {
      /* Zoom is progressive enhancement. */
    }
    if (!moduleState.everLoaded) scheduleContentProbe(key, 900);
    if (state.activeTab === key) updateNavigationButtons();
  });

  webview.addEventListener('did-start-loading', () => handleLoadStart(key));
  webview.addEventListener('did-stop-loading', () => handleLoadStop(key));
  webview.addEventListener('did-finish-load', () => {
    if (state.modules[key].failed) return;
    hideLoadingOnSuccess(key);
  });

  webview.addEventListener('did-fail-load', (event) => handleLoadFailure(key, event));
  webview.addEventListener('did-navigate', (event) => handleNavigate(key, event.url));
  webview.addEventListener('did-navigate-in-page', (event) => {
    if (event.isMainFrame) handleNavigate(key, event.url);
  });

  webview.addEventListener('context-menu', (event) => {
    event.preventDefault();
    let webContentsId;
    try {
      webContentsId = webview.getWebContentsId();
    } catch {
      return;
    }
    window.desktop.showWebviewMenu({
      webContentsId,
      x: event.params?.x || 0,
      y: event.params?.y || 0,
      linkURL: event.params?.linkURL || '',
      srcURL: event.params?.srcURL || '',
      selectionText: event.params?.selectionText || '',
      isEditable: Boolean(event.params?.isEditable),
      canGoBack: webview.canGoBack(),
      canGoForward: webview.canGoForward(),
    });
  });
}

function ensureWebview(key) {
  const moduleState = state.modules[key];
  if (!moduleState || moduleState.native) return;
  if (moduleState.started) return;
  startModule(key, 0);
}

function startModule(key, delayMs) {
  const moduleState = state.modules[key];
  if (!moduleState || moduleState.started || moduleState.native) return;
  moduleState.started = true;
  const begin = () => {
    if (!moduleState.started) return;
    try {
      moduleState.webview.setAttribute('src', MODULES[key].url);
    } catch {
      moduleState.failed = true;
      setErrorDetail(key, '内置浏览器初始化失败，请重启应用后重试。');
      setViewState(key, 'error');
    }
  };
  if (delayMs) window.setTimeout(begin, delayMs);
  else begin();
}

function focusActiveWebview() {
  const webview = activeGuest()?.webview;
  if (!webview) return;
  try {
    webview.focus();
  } catch {
    /* Ignore focus failures. */
  }
}

function handleExternalOpen() {
  const moduleState = activeGuest();
  if (!moduleState || moduleState.native) {
    showToast('报价单可直接导出为 PDF 或 Excel');
    return;
  }
  let url = MODULES[state.activeTab].url;
  try {
    const current = moduleState.webview.getURL();
    if (current && current.startsWith('http')) url = current;
  } catch {
    /* Use the module home URL. */
  }
  window.desktop.openExternal(url).then((opened) => {
    if (opened) showToast('已在默认浏览器中打开');
    else showToast('无法打开该链接', { error: true });
  });
}

function retryActiveModule() {
  const key = state.activeTab;
  const moduleState = state.modules[key];
  if (!moduleState || moduleState.native) return;
  moduleState.failed = false;
  moduleState.loading = true;
  setViewState(key, 'loading');
  updateProgress();
  updateStatusBar();
  try {
    moduleState.webview.loadURL(MODULES[key].url);
  } catch {
    moduleState.webview.setAttribute('src', MODULES[key].url);
  }
  scheduleContentProbe(key, 1800);
}

function reloadActiveModule() {
  const moduleState = activeGuest();
  if (!moduleState || moduleState.native) {
    window.QuoteApp?.onReloadShortcut();
    return;
  }
  if (chatApiMode()) {
    window.ChatApp?.focus?.();
    showToast('API 对话无需刷新页面');
    return;
  }
  if (moduleState.failed) {
    retryActiveModule();
    return;
  }

  elements.reloadButton.classList.add('is-spinning');
  window.setTimeout(() => elements.reloadButton.classList.remove('is-spinning'), 850);

  try {
    moduleState.webview.reload();
  } catch {
    retryActiveModule();
  }
}

function goBack() {
  if (activeGuest()?.native) return;
  try {
    const webview = activeGuest().webview;
    if (webview.canGoBack()) webview.goBack();
  } catch {
    /* Ignore. */
  }
}

function goForward() {
  if (activeGuest()?.native) return;
  try {
    const webview = activeGuest().webview;
    if (webview.canGoForward()) webview.goForward();
  } catch {
    /* Ignore. */
  }
}

function zoomActive(delta) {
  const moduleState = activeGuest();
  if (!moduleState) return;
  if (moduleState.native) {
    showToast('报价页使用固定排版，导出 PDF 不受缩放影响');
    return;
  }
  const next = Math.min(
    ZOOM_MAX,
    Math.max(ZOOM_MIN, Math.round((moduleState.zoom + delta) * 10) / 10)
  );
  moduleState.zoom = next;
  storeZoom(moduleState.key, next);
  try {
    moduleState.webview.setZoomLevel(next);
  } catch {
    /* Ignore. */
  }
  const percent = Math.round(Math.pow(1.2, next) * 100);
  showToast(`页面缩放 ${percent}%`);
}

function resetZoom() {
  const moduleState = activeGuest();
  if (!moduleState) return;
  if (moduleState.native) {
    showToast('报价页使用固定排版，导出 PDF 不受缩放影响');
    return;
  }
  moduleState.zoom = 0;
  storeZoom(moduleState.key, 0);
  try {
    moduleState.webview.setZoomLevel(0);
  } catch {
    /* Ignore. */
  }
  showToast('页面缩放已重置为 100%');
}

function showToast(message, options = {}) {
  window.clearTimeout(state.toastTimer);
  elements.toastText.textContent = message;
  elements.toast.classList.toggle('is-error', Boolean(options.error));
  elements.toast.classList.add('is-visible');
  state.toastTimer = window.setTimeout(() => {
    elements.toast.classList.remove('is-visible');
  }, options.duration || 2600);
}

function openHelp() {
  elements.helpModal.hidden = false;
  elements.helpClose.focus();
}

function closeHelp() {
  if (elements.helpModal.hidden) return;
  elements.helpModal.hidden = true;
  elements.helpButton.focus();
}

function updateClock() {
  const now = new Date();
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  elements.sideDate.textContent = `${now.getMonth() + 1}月${now.getDate()}日 ${weekdays[now.getDay()]}`;
  elements.sideTime.textContent = `${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes()
  ).padStart(2, '0')}`;
}

/* ---------------- 侧边栏顺序 ---------------- */

function readStoredNavOrder() {
  try {
    const raw = JSON.parse(window.localStorage.getItem(NAV_ORDER_KEY) || '[]');
    if (!Array.isArray(raw) || raw.length !== DEFAULT_TAB_ORDER.length) return null;
    if (new Set(raw).size !== raw.length) return null;
    for (const key of DEFAULT_TAB_ORDER) {
      if (!raw.includes(key)) return null;
    }
    return raw;
  } catch {
    return null;
  }
}

function applyNavOrder(order, options = {}) {
  const list =
    Array.isArray(order) && order.length === DEFAULT_TAB_ORDER.length
      ? order.slice()
      : DEFAULT_TAB_ORDER.slice();
  TAB_ORDER = list;
  const byKey = new Map(elements.navItems.map((item) => [item.dataset.tab, item]));
  for (const key of TAB_ORDER) {
    const item = byKey.get(key);
    if (item) elements.nav.appendChild(item);
  }
  if (options.persist) {
    try {
      window.localStorage.setItem(NAV_ORDER_KEY, JSON.stringify(TAB_ORDER));
    } catch {
      /* 本地存储不可用时只是不记住顺序。 */
    }
  }
}

function currentNavOrder() {
  return Array.from(elements.nav.querySelectorAll('.nav-item')).map((item) => item.dataset.tab);
}

function bindNavDrag() {
  if (!elements.nav) return;
  let dragging = null;
  for (const item of elements.navItems) {
    item.draggable = true;
    item.addEventListener('dragstart', (event) => {
      dragging = item;
      item.classList.add('is-dragging');
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        try {
          event.dataTransfer.setData('text/plain', item.dataset.tab);
        } catch {
          /* Firefox 需要 data，Chromium 不强制。 */
        }
      }
    });
    item.addEventListener('dragover', (event) => {
      if (!dragging || dragging === item) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      const rect = item.getBoundingClientRect();
      const dropAfter = event.clientY - rect.top > rect.height / 2;
      item.classList.add('is-drop-target');
      if (dropAfter) item.after(dragging);
      else item.before(dragging);
    });
    item.addEventListener('dragleave', () => item.classList.remove('is-drop-target'));
    item.addEventListener('drop', (event) => {
      event.preventDefault();
      item.classList.remove('is-drop-target');
    });
    item.addEventListener('dragend', () => {
      item.classList.remove('is-dragging');
      elements.nav
        .querySelectorAll('.nav-item.is-drop-target')
        .forEach((node) => node.classList.remove('is-drop-target'));
      if (!dragging) return;
      dragging = null;
      const order = currentNavOrder();
      if (order.join(',') === TAB_ORDER.join(',')) return;
      applyNavOrder(order, { persist: true });
      showToast('侧边栏顺序已保存');
    });
  }
}

/* ---------------- 设置 ---------------- */

function readJson(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}



/* ---------------- 公司标识 LOGO ---------------- */

function renderLogos() {
  try {
  const grid = document.getElementById('logoGrid');
  if (!grid) return;
  elements.logoGrid = grid;
  const lib = window.YanJieLogos;
  if (!lib) return;
  const activeId = lib.activeId();
  grid.innerHTML = lib
    .all()
    .map(
      (logo) => `<div class="seal-card${logo.id === activeId ? ' is-active' : ''}">
        <div class="seal-thumb"><img src="${logo.data}" alt="${escapeAttribute(logo.name)}" style="max-width:120px" /></div>
        <div class="seal-meta">
          <b>${escapeAttribute(logo.name)}</b>
          <span>${logo.id === activeId ? '当前使用中' : '点下方按钮切换'}</span>
        </div>
        <div class="seal-actions">
          <button type="button" class="ghost-btn" data-logo-use="${escapeAttribute(logo.id)}"${logo.id === activeId ? ' disabled' : ''}>设为当前</button>
          ${logo.builtin ? '' : `<button type="button" class="ghost-btn" data-logo-del="${escapeAttribute(logo.id)}">删除</button>`}
        </div>
      </div>`
    )
    .join('');

  grid.onclick = (event) => {
    const use = event.target.closest('[data-logo-use]');
    if (use) {
      lib.setActive(use.dataset.logoUse);
      renderLogos();
      refreshSealedPapers();
      setSettingsStatus(elements.logoStatus, '已切换 LOGO，单据抬头立即生效。', 'ok');
      return;
    }
    const del = event.target.closest('[data-logo-del]');
    if (del) {
      lib.remove(del.dataset.logoDel);
      renderLogos();
      refreshSealedPapers();
      setSettingsStatus(elements.logoStatus, '已删除该 LOGO。', 'ok');
    }
  };
  } catch (error) {
    console.error('renderLogos failed: ' + (error && error.message) + ' / ' + (error && error.stack || '').slice(0, 300));
  }
}

async function uploadLogo(event) {
  const file = event?.target?.files?.[0];
  if (!file) return;
  try {
    const data = await shrinkImage(file, 480);
    const logo = window.YanJieLogos.add({ name: file.name.replace(/\.[^.]+$/, ''), data });
    if (logo) {
      window.YanJieLogos.setActive(logo.id);
      renderLogos();
      refreshSealedPapers();
      setSettingsStatus(elements.logoStatus, '新 LOGO 已上传并设为当前。', 'ok');
    }
  } catch (error) {
    setSettingsStatus(elements.logoStatus, '上传失败：' + (error.message || error), 'error');
  } finally {
    if (elements.logoFile) elements.logoFile.value = '';
  }
}

/* ---------------- 模板包（给同事用） ---------------- */

function templatePack() {
  const lib = window.YanJieTemplates;
  return {
    app: 'YanJieDesk',
    kind: 'template-pack',
    version: 1,
    exportedAt: new Date().toISOString(),
    templates: (lib?.readCustom?.() || []).map((tpl) => ({
      name: tpl.name,
      accent: tpl.accent,
      table: tpl.table,
      soft: tpl.soft,
      source: tpl.source,
    })),
    seals: (window.YanJieSeals?.all?.() || []).filter((seal) => !seal.builtin),
    logos: (window.YanJieLogos?.all?.() || []).filter((logo) => !logo.builtin),
  };
}

async function exportTplPack() {
  const pack = templatePack();
  if (!pack.templates.length && !pack.seals.length && !pack.logos.length) {
    notify('还没有自制模板或印章可导出', { error: true });
    return;
  }
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const res = await window.desktop?.savePack?.({
    name: `言界模板包-${stamp}.json`,
    text: JSON.stringify(pack, null, 2),
  });
  if (res && res.ok) notify(`模板包已导出：${res.path}`, { duration: 5200 });
  else notify('导出失败：' + ((res && res.message) || '未知错误'), { error: true });
}

async function importTplPack() {
  const res = await window.desktop?.openPack?.();
  if (!res || res.canceled) return;
  if (!res.ok) {
    notify('读取失败：' + (res.message || '文件不可读'), { error: true });
    return;
  }
  let pack = null;
  try {
    pack = JSON.parse(res.text);
  } catch {
    notify('不是有效的模板包（JSON 解析失败）', { error: true });
    return;
  }
  if (!pack || pack.kind !== 'template-pack') {
    notify('这不是言界的模板包文件', { error: true });
    return;
  }
  let count = 0;
  for (const tpl of pack.templates || []) {
    if (!tpl || !tpl.name) continue;
    window.YanJieTemplates.addTemplate(tpl);
    count += 1;
  }
  for (const seal of pack.seals || []) {
    if (seal && seal.data) window.YanJieSeals.add({ name: seal.name, data: seal.data });
  }
  for (const logo of pack.logos || []) {
    if (logo && logo.data) window.YanJieLogos.add({ name: logo.name, data: logo.data });
  }
  renderTplGrid(tplKind);
  renderLogos();
  renderSeals();
  notify(`已导入 ${count} 个模板${(pack.seals || []).length ? '、' + pack.seals.length + ' 枚印章' : ''}`);
}

/* ---------------- 印章 ---------------- */

function renderSeals() {
  const grid = document.getElementById('sealGrid');
  if (!grid) return;
  elements.sealGrid = grid;
  const lib = window.YanJieSeals;
  if (!lib) return;
  const activeId = lib.activeId();
  const list = lib.all();
  grid.innerHTML = list
    .map(
      (seal) => `<div class="seal-card${seal.id === activeId ? ' is-active' : ''}" data-seal-id="${escapeAttribute(seal.id)}">
        <div class="seal-thumb"><img src="${seal.data}" alt="${escapeAttribute(seal.name)}" /></div>
        <div class="seal-meta">
          <b>${escapeAttribute(seal.name)}</b>
          <span>${seal.id === activeId ? '当前使用中' : '点下方按钮切换'}</span>
        </div>
        <div class="seal-actions">
          <button type="button" class="ghost-btn seal-use" data-seal-use="${escapeAttribute(seal.id)}"${seal.id === activeId ? ' disabled' : ''}>设为当前</button>
          ${seal.builtin ? '' : `<button type="button" class="ghost-btn seal-del" data-seal-del="${escapeAttribute(seal.id)}">删除</button>`}
        </div>
      </div>`
    )
    .join('');
  grid.onclick = async (event) => {
    const use = event.target.closest('[data-seal-use]');
    if (use) {
      lib.setActive(use.dataset.sealUse);
      renderSeals();
  renderLogos();
      refreshSealedPapers();
      setSettingsStatus(elements.sealStatus, '已切换印章，单据签字处立即生效。', 'ok');
      return;
    }
    const del = event.target.closest('[data-seal-del]');
    if (del) {
      lib.remove(del.dataset.sealDel);
      renderSeals();
      refreshSealedPapers();
      setSettingsStatus(elements.sealStatus, '已删除该印章。', 'ok');
    }
  };
}

/* 换章后把三种单据的预览重新渲染一遍，立刻能看到章 */
function refreshSealedPapers() {
  try {
    window.PIApp?.setData?.({});
  } catch {}
  try {
    const lang = window.QuoteApp?.getPreviewLanguage?.() || 'zh';
    window.QuoteApp?.setPreviewLanguage?.(lang);
  } catch {}
  try {
    window.DocApp?.render?.();
  } catch {}
}

async function uploadSeal(event) {
  const file = event?.target?.files?.[0];
  if (!file) return;
  try {
    const data = await shrinkImage(file, 420);
    const seal = window.YanJieSeals.add({ name: file.name.replace(/\.[^.]+$/, ''), data });
    if (seal) {
      window.YanJieSeals.setActive(seal.id);
      renderSeals();
      refreshSealedPapers();
      setSettingsStatus(elements.sealStatus, '新印章已上传并设为当前。', 'ok');
    }
  } catch (error) {
    setSettingsStatus(elements.sealStatus, '上传失败：' + (error.message || error), 'error');
  } finally {
    if (elements.sealFile) elements.sealFile.value = '';
  }
}

/* 印章只用 400px 左右就够，压一下别把本地存储塞满 */
function shrinkImage(file, maxSize) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error('图片格式不支持'));
      image.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(image.width, image.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/png'));
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function setSettingsStatus(node, message, type = '') {
  if (!node) return;
  node.textContent = message || '';
  node.classList.toggle('is-ok', type === 'ok');
  node.classList.toggle('is-error', type === 'error');
}


/* 报价 / PI / 出口单据三块工作台，左右两栏中间加可拖动分隔条。
 * 宽度按像素记在本机，双击分隔条恢复默认；窄屏下自动让预览至少留 320px。 */

/* 预览区 Ctrl + 滚轮缩放：只缩右边纸张，不动整个界面，比例记在本机 */
const PREVIEW_ZOOM_KEY = 'yanjie:preview:zoom';

function previewZoomValue() {
  const raw = Number(window.localStorage.getItem(PREVIEW_ZOOM_KEY));
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  return Math.min(2, Math.max(0.5, raw));
}

/* 面板宽度 / A4 宽 = 刚好放得下的比例 */
function fittedPreviewZoom() {
  const pane = document.querySelector('.quote-paper-scroll');
  if (!pane) return 1;
  const available = pane.clientWidth - 56;
  if (!available || available <= 0) return 1;
  return Math.max(0.4, Math.min(1, available / 794));
}

function previewZoomAuto() {
  try {
    return window.localStorage.getItem('yanjie:preview:zoom:auto') !== '0';
  } catch {
    return true;
  }
}

function setPreviewZoomAuto(on) {
  try {
    window.localStorage.setItem('yanjie:preview:zoom:auto', on ? '1' : '0');
  } catch {
    /* 忽略 */
  }
}

function applyPreviewZoom(value) {
  // 手动调过就不再自动适配，否则每次重绘都会被拉回去
  if (value) setPreviewZoomAuto(false);
  const zoom = value || (previewZoomAuto() ? fittedPreviewZoom() : previewZoomValue());
  const targets = document.querySelectorAll('.quote-paper-scroll .quote-paper');
  for (const node of targets) {
    node.style.zoom = zoom === 1 ? '' : String(zoom);
  }
  const labels = document.querySelectorAll('[id^="previewZoomLabel"]');
  for (const label of labels) label.textContent = Math.round(zoom * 100) + '%';
}

// 窗口尺寸变了就重算，前提是用户没手动调过
window.addEventListener('resize', () => {
  if (previewZoomAuto()) applyPreviewZoom();
});

let ctrlHeld = false;


/* 预览右上角的缩放控制：Ctrl + 滚轮、按钮、Ctrl +/- 三种方式都能用 */
function mountZoomControls() {
  const heads = document.querySelectorAll('.quote-preview-head');
  let index = 0;
  for (const head of heads) {
    if (head.querySelector('.preview-zoom')) continue;
    const box = document.createElement('div');
    box.className = 'preview-zoom';
    box.innerHTML =
      '<button type="button" data-zoom="out" title="缩小预览">−</button>' +
      '<span id="' + (index === 0 ? 'previewZoomLabel' : 'previewZoomLabel' + index) + '">' + Math.round(previewZoomValue() * 100) + '%</span>' +
      '<button type="button" data-zoom="in" title="放大预览">＋</button>';
    head.appendChild(box);
    box.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-zoom]');
      if (!btn) return;
      const step = btn.dataset.zoom === 'in' ? 0.1 : -0.1;
      const next = Math.min(2, Math.max(0.5, Math.round((previewZoomValue() + step) * 100) / 100));
      try { window.localStorage.setItem(PREVIEW_ZOOM_KEY, next.toFixed(2)); } catch { /* 忽略 */ }
      applyPreviewZoom(next);
    });
    index += 1;
  }
  applyPreviewZoom();
}

window.addEventListener('keydown', (event) => {
  if (!event.ctrlKey) return;
  if (event.key === '0') {
    try { window.localStorage.setItem(PREVIEW_ZOOM_KEY, '1'); } catch { /* 忽略 */ }
    applyPreviewZoom(1);
    event.preventDefault();
    return;
  }
  const isPlus = event.key === '+' || event.key === '=' || event.code === 'NumpadAdd';
  const isMinus = event.key === '-' || event.code === 'NumpadSubtract';
  if (!isPlus && !isMinus) return;
  const next = Math.min(2, Math.max(0.5, Math.round((previewZoomValue() + (isPlus ? 0.1 : -0.1)) * 100) / 100));
  try { window.localStorage.setItem(PREVIEW_ZOOM_KEY, next.toFixed(2)); } catch { /* 忽略 */ }
  applyPreviewZoom(next);
  event.preventDefault();
});

function initPreviewZoom() {
  if (window.__YJ_ZOOM_BOUND__) {
    applyPreviewZoom();
    return;
  }
  window.__YJ_ZOOM_BOUND__ = true;

  // 有些输入通道的 wheel 事件不带 ctrlKey，自己记 Ctrl 是否按住更稳
  window.addEventListener('keydown', (e) => { if (e.key === 'Control') ctrlHeld = true; }, true);
  window.addEventListener('keyup', (e) => { if (e.key === 'Control') ctrlHeld = false; }, true);

  document.addEventListener(
    'wheel',
    (event) => {
      const area = event.target && event.target.closest ? event.target.closest('.quote-paper-scroll') : null;
      if (!area) return;
      if (!event.ctrlKey && !ctrlHeld) return;
      event.preventDefault();
      const step = event.deltaY > 0 ? -0.1 : 0.1;
      const next = Math.min(2, Math.max(0.5, Math.round((previewZoomValue() + step) * 100) / 100));
      try {
        window.localStorage.setItem(PREVIEW_ZOOM_KEY, next.toFixed(2));
      } catch {
        /* 忽略 */
      }
      applyPreviewZoom(next);
    },
    { passive: false, capture: true }
  );

  applyPreviewZoom();
}

const SPLIT_KEY = 'yanjie:quote:split';

function readSplitWidth() {
  const raw = Number(window.localStorage.getItem(SPLIT_KEY));
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function applyQuoteSplit(space, width) {
  if (!space) return;
  const total = space.getBoundingClientRect().width || 0;
  if (!total) return;
  const minLeft = Math.min(420, Math.round(total * 0.42));
  const maxLeft = Math.max(minLeft, total - 330);
  const saved = width || readSplitWidth();
  const left = Math.min(maxLeft, Math.max(minLeft, Math.round(saved || total * 0.52)));
  space.style.gridTemplateColumns = `${left}px 10px minmax(0, 1fr)`;
}

/* v1.12.1：取消左右拖动。
 * 拖拽条在窄窗口下会把左栏挤成一条、预览区变空，得不偿失。
 * 这里顺带把旧版本存下来的宽度也清掉，栅格回到 CSS 的默认两栏。
 */
function resetQuoteSplit() {
  try {
    window.localStorage.removeItem(SPLIT_KEY);
  } catch {
    /* 忽略 */
  }
  for (const space of document.querySelectorAll('[data-quote-pane]')) {
    space.style.gridTemplateColumns = '';
    const bar = space.querySelector(':scope > .quote-splitter');
    if (bar) bar.remove();
  }
}

function initQuoteSplitter() {
  resetQuoteSplit();
  initPreviewZoom();
  mountZoomControls();
}

window.addEventListener('resize', resetQuoteSplit);

async function openSettings() {
  if (!elements.settingsModal) return;
  elements.settingsModal.hidden = false;
  fillSellerForm();
  window.deepseekApi?.getConfig?.().then(renderKeyButtons).catch(() => {});
  renderMcpList();
  renderAccioChannel();
  renderExportDir();
  renderLogos();
  renderSeals();
  setSettingsStatus(elements.settingsApiStatus, '正在读取本机配置…');
  try {
    const config = (await window.deepseekApi?.getConfig?.()) || {};
    elements.settingsBaseUrl.value = config.baseUrl || 'https://api.deepseek.com';
    elements.settingsModel.value = config.model || 'deepseek-chat';
    elements.settingsTemperature.value = String(config.temperature ?? 1);
    elements.settingsApiKey.value = '';
    elements.settingsApiKey.placeholder = config.hasKey
      ? `已保存 ${config.keyMask || ''} · 留空则保持不变`
      : 'sk-xxxxxxxxxxxxxxxx';
    setSettingsStatus(
      elements.settingsApiStatus,
      config.hasKey
        ? `当前 Key 已加密保存在本机（${config.keyStorage === 'base64' ? '未启用系统密钥库' : '系统密钥库'}）`
        : '尚未配置，可到 platform.deepseek.com 创建 Key。'
    );
  } catch (error) {
    setSettingsStatus(elements.settingsApiStatus, error.message || '读取配置失败', 'error');
  }
  window.setTimeout(() => elements.settingsApiKey?.focus(), 60);
}

function closeSettings() {
  if (!elements.settingsModal || elements.settingsModal.hidden) return;
  elements.settingsModal.hidden = true;
  elements.settingsButton?.focus();
}

async function saveApiSettings() {
  const payload = {
    baseUrl: elements.settingsBaseUrl.value.trim() || 'https://api.deepseek.com',
    model: elements.settingsModel.value,
    temperature: Number(elements.settingsTemperature.value || 1),
  };
  if (elements.settingsApiKey.value.trim()) payload.apiKey = elements.settingsApiKey.value.trim();
  elements.settingsSaveKey.disabled = true;
  setSettingsStatus(elements.settingsApiStatus, '正在保存…');
  try {
    await window.deepseekApi.saveConfig(payload);
    elements.settingsApiKey.value = '';
    setSettingsStatus(elements.settingsApiStatus, 'API 设置已保存。', 'ok');
    await window.ChatApp?.reloadConfig?.();
  } catch (error) {
    setSettingsStatus(elements.settingsApiStatus, error.message || '保存失败', 'error');
  } finally {
    elements.settingsSaveKey.disabled = false;
  }
}

function renderKeyButtons(config) {
  if (elements.settingsFallback) elements.settingsFallback.checked = Boolean(config && config.fallback);
  const hasKey = Boolean(config && config.hasKey);
  const off = Boolean(config && config.disconnected);
  if (elements.settingsClearKey) elements.settingsClearKey.hidden = !hasKey || off;
  if (elements.settingsReconnect) elements.settingsReconnect.hidden = !hasKey || !off;
  if (elements.settingsForgetKey) elements.settingsForgetKey.hidden = !hasKey;
  if (elements.settingsApiKey && hasKey) {
    elements.settingsApiKey.placeholder = config.keyMask
      ? `已保存 ${config.keyMask} · 留空则保持不变`
      : '已保存 · 留空则保持不变';
  }
}

async function disconnectApi() {
  const confirmed = window.confirm('断开后聊天暂停使用 DeepSeek，Key 仍保存在本机，随时可以「重新连接」。确认断开？');
  if (!confirmed) return;
  try {
    const config = await window.deepseekApi?.disconnectKey?.();
    renderKeyButtons(config);
    setSettingsStatus(elements.settingsApiStatus, '已断开：Key 仍保存在本机，可随时重新连接');
    window.dispatchEvent(new Event('yanjie:deepseek-changed'));
  } catch (error) {
    setSettingsStatus(elements.settingsApiStatus, '断开失败：' + String((error && error.message) || error));
  }
}

async function reconnectApi() {
  try {
    const config = await window.deepseekApi?.reconnectKey?.();
    renderKeyButtons(config);
    setSettingsStatus(elements.settingsApiStatus, '已重新连接');
    window.dispatchEvent(new Event('yanjie:deepseek-changed'));
  } catch (error) {
    setSettingsStatus(elements.settingsApiStatus, '重连失败：' + String((error && error.message) || error));
  }
}

async function forgetApi() {
  const confirmed = window.confirm('这会从本机永久删除已保存的 DeepSeek Key，下次需要重新粘贴。确认删除？');
  if (!confirmed) return;
  try {
    const config = await window.deepseekApi?.forgetKey?.();
    if (elements.settingsApiKey) {
      elements.settingsApiKey.value = '';
      elements.settingsApiKey.placeholder = '未配置 · 填入 sk- 开头的 Key';
    }
    renderKeyButtons(config);
    setSettingsStatus(elements.settingsApiStatus, '已删除本机保存的 Key');
    window.dispatchEvent(new Event('yanjie:deepseek-changed'));
  } catch (error) {
    setSettingsStatus(elements.settingsApiStatus, '删除失败：' + String((error && error.message) || error));
  }
}

async function testApiSettings() {
  elements.settingsTestKey.disabled = true;
  setSettingsStatus(elements.settingsApiStatus, '正在测试连接…');
  try {
    if (elements.settingsApiKey.value.trim()) {
      await window.deepseekApi.saveConfig({
        apiKey: elements.settingsApiKey.value.trim(),
        baseUrl: elements.settingsBaseUrl.value.trim() || 'https://api.deepseek.com',
        model: elements.settingsModel.value,
        temperature: Number(elements.settingsTemperature.value || 1),
      });
      elements.settingsApiKey.value = '';
      await window.ChatApp?.reloadConfig?.();
    }
    const result = await window.deepseekApi.testConnection();
    setSettingsStatus(
      elements.settingsApiStatus,
      result.message || (result.ok ? '连接正常' : '连接失败'),
      result.ok ? 'ok' : 'error'
    );
  } catch (error) {
    setSettingsStatus(elements.settingsApiStatus, error.message || '测试失败', 'error');
  } finally {
    elements.settingsTestKey.disabled = false;
  }
}

function sellerProfileFromAnywhere() {
  const stored = readJson(SELLER_PROFILE_KEY, null);
  const fromQuote = window.QuoteApp?.getData?.()?.seller || null;
  return { ...(fromQuote || {}), ...(stored || {}) };
}

function fillSellerForm() {
  window.YanJieValidate?.bindAll?.(document);
  const seller = sellerProfileFromAnywhere();
  elements.settingsSellerCompany.value = seller.company || '';
  elements.settingsSellerCompanyEn.value = seller.companyEn || '';
  elements.settingsSellerContact.value = seller.contact || '';
  elements.settingsSellerPhone.value = seller.phone || '';
  elements.settingsSellerEmail.value = seller.email || '';
  if (elements.settingsSellerWebsite) elements.settingsSellerWebsite.value = seller.website || '';
  elements.settingsSellerAddress.value = seller.address || '';
  elements.settingsSellerAddressEn.value = seller.addressEn || '';
  const bank = seller.bank || {};
  if (elements.settingsBankShow) elements.settingsBankShow.checked = bank.show !== false;
  elements.settingsBankBeneficiary.value = bank.beneficiary || '';
  elements.settingsBankName.value = bank.bankName || '';
  elements.settingsBankAccount.value = bank.accountNo || '';
  elements.settingsBankSwift.value = bank.swift || '';
  elements.settingsBankAddress.value = bank.bankAddress || '';
  setSettingsStatus(elements.settingsSellerStatus, '');
}

/* ---------------- 导出目录 ---------------- */

async function renderExportDir() {
  if (!elements.settingsExportDir) return;
  try {
    const res = await window.desktop?.getExportDir?.();
    if (elements.settingsExportDir) elements.settingsExportDir.value = (res && res.dir) || '';
    setSettingsStatus(elements.settingsExportStatus, '导出的 PDF / Excel 直接存进这个文件夹，不再弹窗确认。');
  } catch (error) {
    setSettingsStatus(elements.settingsExportStatus, '读取导出目录失败：' + (error.message || error), 'error');
  }
}

async function chooseExportDir() {
  try {
    const res = await window.desktop?.chooseExportDir?.();
    if (res && res.dir && elements.settingsExportDir) elements.settingsExportDir.value = res.dir;
    setSettingsStatus(
      elements.settingsExportStatus,
      res && res.canceled ? '已取消，保持原目录。' : '已切换导出目录：' + ((res && res.dir) || ''),
      res && res.canceled ? '' : 'ok'
    );
  } catch (error) {
    setSettingsStatus(elements.settingsExportStatus, '切换失败：' + (error.message || error), 'error');
  }
}

async function openExportDir() {
  try {
    const res = await window.desktop?.openExportDir?.();
    setSettingsStatus(
      elements.settingsExportStatus,
      res && res.ok ? '已打开 ' + res.path : (res && res.message) || '无法打开目录',
      res && res.ok ? 'ok' : 'error'
    );
  } catch (error) {
    setSettingsStatus(elements.settingsExportStatus, '打开失败：' + (error.message || error), 'error');
  }
}


/* 粘贴整段银行资料 → 拆成收款行字段 */
function parseBankIntoForm() {
  const text = elements.bankPaste?.value || '';
  if (!text.trim()) {
    setSettingsStatus(elements.bankParseStatus, '先把银行给的那段账户信息粘进来。', 'error');
    return;
  }
  const parsed = window.parseBankText ? window.parseBankText(text) : null;
  if (!parsed) {
    setSettingsStatus(elements.bankParseStatus, '解析器没加载成功，请重启言界。', 'error');
    return;
  }
  const filled = [];
  const map = [
    ['beneficiary', elements.settingsBankBeneficiary, '收款人'],
    ['bankName', elements.settingsBankName, '开户行'],
    ['accountNo', elements.settingsBankAccount, '账号'],
    ['swift', elements.settingsBankSwift, 'SWIFT'],
    ['bankAddress', elements.settingsBankAddress, '银行地址'],
  ];
  for (const [key, node, label] of map) {
    if (parsed[key] && node) {
      node.value = parsed[key];
      filled.push(label);
    }
  }
  const missing = map.filter(([key, , label]) => !(parsed[key])).map(([, , label]) => label);
  const extra = [parsed.country && '国家 ' + parsed.country, parsed.bankCode && '银行码 ' + parsed.bankCode, parsed.branchCode && '分行码 ' + parsed.branchCode]
    .filter(Boolean)
    .join('；');
  // 设置页里解析完直接落盘，不用再点一次保存
  saveSellerSettings();
  setSettingsStatus(
    elements.bankParseStatus,
    `已识别并保存：${filled.join('、') || '无'}${missing.length ? '；未识别：' + missing.join('、') : ''}${extra ? '；' + extra : ''}。`,
    missing.length ? 'error' : 'ok'
  );
}

function saveSellerSettings() {
  const profile = {
    company: elements.settingsSellerCompany.value.trim(),
    companyEn: elements.settingsSellerCompanyEn.value.trim(),
    contact: elements.settingsSellerContact.value.trim(),
    phone: elements.settingsSellerPhone.value.trim(),
    email: elements.settingsSellerEmail.value.trim(),
    website: elements.settingsSellerWebsite ? elements.settingsSellerWebsite.value.trim() : '',
    address: elements.settingsSellerAddress.value.trim(),
    addressEn: elements.settingsSellerAddressEn.value.trim(),
    bank: {
      beneficiary: elements.settingsBankBeneficiary.value.trim(),
      bankName: elements.settingsBankName.value.trim(),
      accountNo: elements.settingsBankAccount.value.trim(),
      swift: elements.settingsBankSwift.value.trim(),
      bankAddress: elements.settingsBankAddress.value.trim(),
      show: elements.settingsBankShow ? Boolean(elements.settingsBankShow.checked) : true,
    },
  };
  writeJson(SELLER_PROFILE_KEY, profile);
  const applied = window.QuoteApp?.applySellerProfile?.(profile);
  window.PIApp?.onActivate?.();
  setSettingsStatus(
    elements.settingsSellerStatus,
    applied === false ? '已保存，报价页未就绪，重新打开报价页后生效。' : '已保存并应用到报价单。',
    applied === false ? '' : 'ok'
  );
}

/* ---------------- Accio 通道 ---------------- */

function loadAccioChannel() {
  const stored = readJson(ACCIO_KEY, null);
  return {
    gateway: (stored && stored.gateway) || 'http://127.0.0.1:4097',
    token: (stored && stored.token) || '',
  };
}

function saveAccioChannel(patch) {
  const next = { ...loadAccioChannel(), ...patch };
  writeJson(ACCIO_KEY, next);
  return next;
}

async function renderAccioChannel() {
  if (!elements.settingsAccioGateway) return;
  const cfg = loadAccioChannel();
  elements.settingsAccioGateway.value = cfg.gateway;
  elements.settingsAccioToken.value = '';
  elements.settingsAccioToken.placeholder = '留空即自动读取本机 Accio 口令，也可手动粘贴覆盖';
  setSettingsStatus(elements.settingsAccioStatus, '正在读取通道状态…');
  try {
    const info = await window.desktop?.accioStatus?.();
    if (!info) {
      setSettingsStatus(elements.settingsAccioStatus, '当前版本没有通道能力', 'error');
      return;
    }
    const gw = info.lastProbe || {};
    const port = info.port || '未启动';
    const sourceLabel = {
      settings: '手动填写',
      local: '本机自动读取',
      env: '环境变量',
      none: '未找到',
    }[info.tokenSource || gw.tokenSource || 'none'] || '未知';
    // 顺带把「对话通道」握手状态带上，版本与绑定情况一起显示
    let channel = '';
    try {
      const engine = await window.desktop?.aiEngine?.();
      const stream = (engine && engine.accio && engine.accio.stream) || {};
      if (stream.ready && stream.hasBinding) channel = ' · 对话通道已绑定';
      else if (stream.reason) channel = ' · 对话通道未绑定';
      else if (engine && engine.accio && engine.accio.online) channel = ' · 对话通道未绑定';
    } catch {
      channel = '';
    }
    const desc = info.running
      ? `桥接已启动 127.0.0.1:${port}${gw.reachable ? ` · Accio ${gw.appVersion || ''} · 工具 ${gw.tools || 0}${channel}` : ' · Accio 网关未连通'} · 口令${sourceLabel}`
      : '桥接未启动';
    setSettingsStatus(elements.settingsAccioStatus, desc, gw.reachable ? 'ok' : '');
  } catch (error) {
    setSettingsStatus(elements.settingsAccioStatus, error.message || '读取通道失败', 'error');
  }
}


/* 口令不用用户去找：Accio 每次启动都把它写在本机 gateway-cli.json 里，
 * 这里清掉手动值，让桥接自动读取，再探一次。 */
async function useLocalAccioToken() {
  const gateway = elements.settingsAccioGateway?.value.trim() || 'http://127.0.0.1:4097';
  saveAccioChannel({ gateway, token: '' });
  if (elements.settingsAccioToken) elements.settingsAccioToken.value = '';
  setSettingsStatus(elements.settingsAccioStatus, '正在读取本机 Accio 口令…');
  try {
    const result = await window.desktop?.accioConfigure?.({ gatewayUrl: gateway, token: '' });
    const gw = (result && result.gateway) || {};
    if (gw.reachable) {
      setSettingsStatus(
        elements.settingsAccioStatus,
        `已用本机口令连上 Accio ${gw.appVersion || ''} · 工具 ${gw.tools || 0}`,
        'ok'
      );
    } else {
      setSettingsStatus(
        elements.settingsAccioStatus,
        (gw.error || '没读到本机口令') + '（确认 Accio Work 正在运行）',
        'error'
      );
    }
    await renderAccioChannel();
  } catch (error) {
    setSettingsStatus(elements.settingsAccioStatus, '读取失败：' + (error.message || error), 'error');
  }
}

async function saveAccioChannelSettings() {
  const gateway = elements.settingsAccioGateway.value.trim() || 'http://127.0.0.1:4097';
  const typed = elements.settingsAccioToken.value.trim();
  const cfg = saveAccioChannel({ gateway, ...(typed ? { token: typed } : {}) });
  setSettingsStatus(elements.settingsAccioStatus, '正在检测…');
  try {
    const result = await window.desktop.accioConfigure({ gatewayUrl: cfg.gateway, token: cfg.token });
    const gw = (result && result.gateway) || {};
    elements.settingsAccioToken.value = '';
    elements.settingsAccioToken.placeholder = '已保存口令 · 留空则保持不变';
    setSettingsStatus(
      elements.settingsAccioStatus,
      gw.reachable
        ? `通道可用 · Accio ${gw.appVersion || ''} · 工具 ${gw.tools || 0} 个 · 桥接 127.0.0.1:${result.port}`
        : `已保存，但网关未连通：${gw.error || '请确认 Accio Work 正在运行，且口令正确'}`,
      gw.reachable ? 'ok' : 'error'
    );
  } catch (error) {
    setSettingsStatus(elements.settingsAccioStatus, error.message || '检测失败', 'error');
  }
}

async function testAccioChannel() {
  const cfg = loadAccioChannel();
  setSettingsStatus(elements.settingsAccioStatus, '正在检测…');
  try {
    const result = await window.desktop.accioConfigure({ gatewayUrl: cfg.gateway, token: cfg.token });
    const gw = (result && result.gateway) || {};
    setSettingsStatus(
      elements.settingsAccioStatus,
      gw.reachable
        ? `连通正常 · 工具 ${gw.tools || 0} 个 · 桥接 127.0.0.1:${result.port}`
        : `未连通：${gw.error || 'Accio Work 未运行或口令不对'}`,
      gw.reachable ? 'ok' : 'error'
    );
  } catch (error) {
    setSettingsStatus(elements.settingsAccioStatus, error.message || '检测失败', 'error');
  }
}


let accioTools = [];
let accioToolPicked = '';

async function accioBridgeBase() {
  const info = await window.desktop?.accioStatus?.();
  return `http://127.0.0.1:${(info && info.port) || 47821}`;
}

function renderAccioTools() {
  if (!elements.accioToolList) return;
  if (!accioTools.length) {
    elements.accioToolList.innerHTML = '<div class="mcp-empty">还没有载入工具。点「载入工具」从 Accio 网关拉取。</div>';
    return;
  }
  elements.accioToolList.innerHTML = accioTools
    .map(
      (tool) => `
      <button type="button" class="accio-tool${accioToolPicked === tool.name ? ' is-active' : ''}" data-accio-tool="${escapeAttribute(tool.name)}">
        <strong>${escapeAttribute(tool.name)}</strong>
        <span>${escapeAttribute((tool.description || '').slice(0, 90))}</span>
      </button>`
    )
    .join('');
}

async function loadAccioTools() {
  if (!elements.accioToolList) return;
  setSettingsStatus(elements.settingsAccioStatus, '正在从 Accio 拉取工具目录…');
  try {
    const base = await accioBridgeBase();
    const keyword = elements.accioToolSearch?.value.trim() || '';
    const res = await fetch(`${base}/v1/tools?keyword=${encodeURIComponent(keyword)}`);
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.reason || 'gateway_error');
    accioTools = data.tools || [];
    renderAccioTools();
    setSettingsStatus(
      elements.settingsAccioStatus,
      `已载入 ${accioTools.length} 个工具（目录共 ${data.total || 0} 个）。点一个工具填参数即可调用。`,
      'ok'
    );
  } catch (error) {
    setSettingsStatus(elements.settingsAccioStatus, '载入失败：' + (error.message || error), 'error');
  }
}

async function runAccioTool() {
  if (!elements.accioResult) return;
  if (!accioToolPicked) {
    setSettingsStatus(elements.settingsAccioStatus, '先在上面点一个工具。', 'error');
    return;
  }
  let args = {};
  const raw = elements.accioArgs?.value.trim();
  if (raw) {
    try {
      args = JSON.parse(raw);
    } catch {
      setSettingsStatus(elements.settingsAccioStatus, '参数不是合法 JSON。', 'error');
      return;
    }
  }
  elements.accioResult.hidden = false;
  elements.accioResult.textContent = '调用中…';
  try {
    const base = await accioBridgeBase();
    const res = await fetch(`${base}/v1/tool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: accioToolPicked, arguments: args }),
    });
    const data = await res.json();
    elements.accioResult.textContent = JSON.stringify(data, null, 2).slice(0, 4000);
    setSettingsStatus(elements.settingsAccioStatus, data.ok ? `已调用 ${accioToolPicked}` : `调用失败：${data.reason || ''}`, data.ok ? 'ok' : 'error');
  } catch (error) {
    elements.accioResult.textContent = String(error.message || error);
    setSettingsStatus(elements.settingsAccioStatus, '调用失败：' + (error.message || error), 'error');
  }
}


/* ---------------- 单据模板 ---------------- */

let tplKind = 'quote';
let tplSourceName = '';
let pendingImageTpl = null;
/*
 * #127：表格类（xlsx/pdf）模板解析出来的版式与字段，选完文件到点保存之间先存这里。
 * 之前解析结果拿到手只用 `res.fields` 拼了一句提示语，`res.layout` 整个丢掉了，
 * 所以保存下来只剩配色 —— Racyn 说的「模板不是只有颜色样式」就是这一段断的。
 */
let pendingSheetTpl = null;

const IMAGE_EXT = /\.(jpe?g|png|webp|bmp|gif)$/i;

/* 图片模板的字段下拉项：键只列一次，标签来自 src/tpl-fields.js */
/*
 * 手工映射下拉框的可选字段。
 * 标签统一取自 src/tpl-fields.js，这里只保留「键」——不再抄一遍中文，
 * 否则又会出现「表里改了名、下拉里还是旧名」的分叉（这轮修的就是这个）。
 *
 * 为什么不是把表里所有 doc 级字段都列出来：只有 collect() 真的取得到值的字段才配出现在这里。
 * seller / bank 表里有槽位，但 collect() 目前给空串，列出来就是「绑了也永远空着」。
 */
const TPL_FIELD_KEYS = ['docNo', 'date', 'validity', 'buyer', 'destination', 'portLoading', 'tradeTerm', 'payment', 'delivery', 'currency', 'total', 'deposit', 'balance', 'items', 'remarks'];
const TPL_FIELDS = [
  ['', '不绑定（保留原图文字）'],
  ...TPL_FIELD_KEYS.map((key) => [key, window.YanJieTplFields ? window.YanJieTplFields.label(key) : key]),
];

/* 画布缩图：模板要存进 localStorage，不能把原图直接塞进去 */
function imageToDataUrl(file, maxWidth = 1400, quality = 0.86) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxWidth / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve({ dataUrl: canvas.toDataURL('image/jpeg', quality), width: canvas.width, height: canvas.height });
      } catch (error) {
        reject(error);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('这张图片解不开，换一张 jpg / png'));
    };
    img.src = url;
  });
}

function tplMapRow(block) {
  const row = document.createElement('div');
  row.className = 'tpl-map-row';
  row.dataset.block = block.id;
  const options = TPL_FIELDS.map(
    ([value, label]) => `<option value="${value}"${block.field === value ? ' selected' : ''}>${label}</option>`
  ).join('');
  row.innerHTML = `
    <span class="tpl-map-pos">${block.y.toFixed(0)}%</span>
    <input class="tpl-map-label" value="${escapeAttribute(block.label || '')}" placeholder="这块是什么？例如 Reference No" />
    <select class="tpl-map-field">${options}</select>
  `;
  return row;
}

function renderTplMap() {
  const list = document.getElementById('tplMapList');
  const preview = document.getElementById('tplMapPreview');
  const wrap = document.getElementById('tplMap');
  if (!list || !pendingImageTpl) return;
  if (wrap) wrap.hidden = false;
  const blocks = pendingImageTpl.blocks || [];
  list.innerHTML = '';
  blocks.forEach((block) => list.appendChild(tplMapRow(block)));

  if (preview) {
    preview.style.backgroundImage = `url('${pendingImageTpl.image}')`;
    preview.innerHTML = blocks
      .map(
        (block) =>
          `<i class="tpl-map-box${block.field ? ' is-bound' : ''}" data-block="${block.id}" style="left:${block.x}%;top:${block.y}%;width:${block.w}%;height:${block.h}%"></i>`
      )
      .join('');
  }
}

async function handleImageTpl(file, path) {
  elements.tplForm.hidden = false;
  elements.tplName.value = (file.name || '图片模板').replace(/\.[^.]+$/, '');
  elements.tplParseNote.textContent = '正在拆版式并识别文字…（首次约 2 秒）';
  try {
    const shot = await imageToDataUrl(file);
    const res = await window.desktop?.parseTemplateFile?.(path);
    if (!res || !res.ok) {
      elements.tplParseNote.textContent = '解析失败：' + ((res && res.message) || '未知原因');
      return;
    }
    const blocks = (res.blocks || []).map((block) => ({ ...block }));
    if (!blocks.length) {
      elements.tplParseNote.textContent = '没找到文字块，可能图片太糊或全是色块；换一张清晰的扫描件';
      return;
    }
    pendingImageTpl = {
      image: shot.dataUrl,
      width: shot.width,
      height: shot.height,
      accent: res.accent || '#ffffff',
      blocks,
      hash: `${file.name}-${file.size}-${blocks.length}`,
    };
    const matched = blocks.filter((block) => block.field).length;
    elements.tplParseNote.textContent = `识别出 ${blocks.length} 个文字块${
      matched ? `，自动匹配了 ${matched} 个字段` : ''
    }；下面逐个确认要往哪块盖字段即可。`;
    renderTplMap();
  } catch (error) {
    elements.tplParseNote.textContent = '解析失败：' + ((error && error.message) || error);
  }
}

function bindTplMap() {
  const list = document.getElementById('tplMapList');
  if (!list || list.dataset.bound === '1') return;
  list.dataset.bound = '1';
  list.addEventListener('input', (event) => {
    const row = event.target.closest('.tpl-map-row');
    if (!row || !pendingImageTpl) return;
    const block = pendingImageTpl.blocks.find((item) => item.id === row.dataset.block);
    if (!block) return;
    if (event.target.classList.contains('tpl-map-label')) block.label = event.target.value;
  });
  list.addEventListener('change', (event) => {
    const row = event.target.closest('.tpl-map-row');
    if (!row || !pendingImageTpl) return;
    const block = pendingImageTpl.blocks.find((item) => item.id === row.dataset.block);
    if (!block || !event.target.classList.contains('tpl-map-field')) return;
    block.field = event.target.value;
    const box = document.querySelector(`.tpl-map-box[data-block="${block.id}"]`);
    if (box) box.classList.toggle('is-bound', Boolean(block.field));
  });
  list.addEventListener('click', (event) => {
    const row = event.target.closest('.tpl-map-row');
    if (!row) return;
    document.querySelectorAll('.tpl-map-box.is-active').forEach((box) => box.classList.remove('is-active'));
    document.querySelector(`.tpl-map-box[data-block="${row.dataset.block}"]`)?.classList.add('is-active');
  });
}

function tplLib() {
  return window.YanJieTemplates;
}

function tplPaper(kind) {
  if (kind === 'doc') return document.getElementById('docPaper');
  return document.getElementById(kind === 'pi' ? 'piPaper' : 'quotePaper');
}

function rerenderDoc(kind) {
  if (kind === 'doc') {
    window.DocApp?.render?.();
    tplLib()?.apply('doc');
    return;
  }
  const App = kind === 'pi' ? window.PIApp : window.QuoteApp;
  if (!App) return;
  const lang = App.getPreviewLanguage ? App.getPreviewLanguage() : 'zh';
  App.setPreviewLanguage ? App.setPreviewLanguage(lang) : null;
  tplLib()?.apply(kind);
}

function tplThumb(kind, tplId) {
  const wrap = document.createElement('div');
  wrap.className = 'tpl-thumb';
  let src = tplPaper(kind);
  if (!src && kind === 'doc' && window.DocApp) {
    // 单据页签还没渲染过时，直接用生成器给一张缩略图
    const holder = document.createElement('div');
    holder.innerHTML = window.DocApp.build ? window.DocApp.build() : '';
    src = holder.firstElementChild;
  }
  if (src) {
    const clone = src.cloneNode(true);
    clone.removeAttribute('id');
    clone.setAttribute('data-tpl', tplId);
    clone.classList.add('tpl-thumb-paper');
    wrap.appendChild(clone);
  }
  return wrap;
}

function renderTplGrid(kind) {
  const lib = tplLib();
  const grid = elements.tplGrid || document.getElementById('tplGrid');
  if (!lib || !grid) return;
  elements.tplGrid = grid;
  elements.tplGrid.innerHTML = '';
  const active = lib.activeFor(kind);
  grid.innerHTML = '';
  lib.all().forEach((tpl) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'tpl-card' + (tpl.id === active ? ' is-active' : '');
    card.dataset.tplId = tpl.id;
    card.appendChild(tplThumb(kind, tpl.id));
    const meta = document.createElement('div');
    meta.className = 'tpl-meta';
    const strong = document.createElement('strong');
    strong.textContent = tpl.name;
    const span = document.createElement('span');
    span.textContent = tpl.hint || '';
    meta.appendChild(strong);
    meta.appendChild(span);
    card.appendChild(meta);
    if (tpl.source === 'file') {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'tpl-del';
      del.textContent = '删除';
      del.dataset.tplDelete = tpl.id;
      card.appendChild(del);
    }
    grid.appendChild(card);
  });
}

function openTplModal(kind) {
  tplKind = kind;
  resolveTplDom();
  const modal = elements.tplModal || document.getElementById('tplModal');
  const title = elements.tplModalTitle || document.getElementById('tplModalTitle');
  if (!window.YanJieTemplates || !modal) {
    console.warn('[yanjie] template modal unavailable', { lib: Boolean(window.YanJieTemplates), modal: Boolean(modal) });
    return;
  }
  elements.tplModal = modal;
  elements.tplModalTitle = title;
  if (elements.tplModalTitle) {
    elements.tplModalTitle.textContent =
      kind === 'pi' ? '更换 PI 模板' : kind === 'doc' ? '更换出口单据模板' : '更换报价单模板';
  }
  renderTplGrid(kind);
  if (elements.tplModal) elements.tplModal.hidden = false;
}

function openTplAdd(kind) {
  tplKind = kind;
  resolveTplDom();
  tplSourceName = '';
  pendingImageTpl = null;
  pendingSheetTpl = null;
  if (elements.tplForm) elements.tplForm.hidden = true;
  if (elements.tplParseNote) elements.tplParseNote.textContent = '';
  if (elements.tplName) elements.tplName.value = '';
  const list = document.getElementById('tplMapList');
  if (list) list.innerHTML = '';
  const preview = document.getElementById('tplMapPreview');
  if (preview) {
    preview.innerHTML = '';
    preview.style.backgroundImage = '';
  }
  const mapWrap = document.getElementById('tplMap');
  if (mapWrap) mapWrap.hidden = true;
  bindTplMap();
  if (elements.tplAddModal) elements.tplAddModal.hidden = false;
}

async function handleTplFile(file) {
  if (!file) return;
  tplSourceName = file.name || '';
  elements.tplForm.hidden = false;
  elements.tplName.value = tplSourceName.replace(/\.[^.]+$/, '');
  const path = (window.desktop && window.desktop.pathForFile ? window.desktop.pathForFile(file) : '') || file.path || '';
  if (IMAGE_EXT.test(file.name || '')) {
    if (!path) {
      elements.tplParseNote.textContent = '解析失败：拿不到文件路径，请用安装版重新选择图片';
      return;
    }
    await handleImageTpl(file, path);
    return;
  }
  elements.tplParseNote.textContent = '正在解析文件…';
  try {
    // Electron 45 已经没有 File.path，先问 webUtils，再退回老字段
    const path = (window.desktop && window.desktop.pathForFile ? window.desktop.pathForFile(file) : '') || file.path || '';
    if (!path) {
      elements.tplParseNote.textContent = '解析失败：拿不到文件路径，请用安装版重新选择文件';
      return;
    }
    const res = await window.desktop?.parseTemplateFile?.(path);
    if (res && res.ok) {
      const fields = (res.fields || []).slice(0, 8);
      /*
       * #127：解析结果里真正值钱的是 layout（blocks 坐标 + 分区）与 fields，
       * 必须在「选完文件 → 点保存」之间留住，否则保存时无处可取。
       * 只认真实 block 数组：没有 blocks 的 layout 一律当没有，避免存一个空壳进去。
       */
      const layout = res.layout && Array.isArray(res.layout.blocks) && res.layout.blocks.length
        ? res.layout
        : null;
      pendingSheetTpl = layout
        ? { layout, fields: Array.isArray(res.fields) ? res.fields : [], kind: layout.kind || 'sheet' }
        : null;
      const blockCount = layout ? layout.blocks.length : 0;
      elements.tplParseNote.textContent = res.chars
        ? `已读取 ${res.chars} 字${layout ? ` · 版式 ${blockCount} 块 / ${fields.length} 个字段` : ''}${
            fields.length ? ' · 识别到：' + fields.join('、') : ''
          }`
        : '文件里没抽到文字，可手工命名后保存';
      if (res.name) elements.tplName.value = res.name;
    } else {
      elements.tplParseNote.textContent = '解析失败：' + ((res && res.message) || '未知原因');
    }
  } catch (error) {
    elements.tplParseNote.textContent = '解析失败：' + (error.message || error);
  }
}

function saveTplFromForm() {
  const lib = tplLib();
  if (!lib) return;
  if (pendingImageTpl) {
    const id = lib.addImageTemplate({
      name: elements.tplName.value.trim() || '图片模板',
      layout: pendingImageTpl,
      sourceName: tplSourceName,
    });
    lib.setActive(tplKind, id);
    rerenderDoc(tplKind);
    window.YanJieImageTpl?.paint?.(tplKind);
    elements.tplAddModal.hidden = true;
    pendingImageTpl = null;
    window.showYanjieToast?.('图片模板已保存并应用');
    return;
  }
  /*
   * #127：把解析出来的 layout 与 fields 一并交给模板库。
   * 之前这里只传 name/accent/table/sourceName，记录里自然没有排版，
   * 读回来就只剩 css（419 字符的 --tpl-accent / --tpl-soft / border 三类）。
   */
  const sheet = pendingSheetTpl;
  const id = lib.addTemplate({
    name: elements.tplName.value.trim() || '未命名模板',
    accent: elements.tplAccent.value,
    table: elements.tplTable.value,
    sourceName: tplSourceName,
    fields: sheet ? sheet.fields : [],
    layout: sheet ? sheet.layout : null,
  });
  lib.setActive(tplKind, id);
  rerenderDoc(tplKind);
  elements.tplAddModal.hidden = true;
  pendingSheetTpl = null;
  window.showYanjieToast?.(
    sheet
      ? `模板已保存并应用（版式 ${sheet.layout.blocks.length} 块 · 字段 ${sheet.fields.length} 项）`
      : '模板已保存并应用'
  );
}

window.YanJieTplUI = { open: (kind) => openTplModal(kind), add: (kind) => openTplAdd(kind), handleFile: (file) => handleTplFile(file) };


function loadMcpServers() {
  const stored = readJson(MCP_SERVERS_KEY, null);
  state.mcpServers = Array.isArray(stored) ? stored : [];
  return state.mcpServers;
}

function mcpRowMarkup(server, index) {
  const isHttp = server.type === 'http' || server.type === 'sse';
  return `
    <div class="mcp-row" data-mcp-index="${index}">
      <input data-mcp-field="name" type="text" placeholder="服务名" value="${escapeAttribute(server.name || '')}" />
      <select data-mcp-field="type">
        <option value="stdio"${isHttp ? '' : ' selected'}>stdio</option>
        <option value="http"${server.type === 'http' ? ' selected' : ''}>http</option>
        <option value="sse"${server.type === 'sse' ? ' selected' : ''}>sse</option>
      </select>
      <input data-mcp-field="target" type="text" placeholder="${isHttp ? 'https://example.com/mcp' : '可执行命令，如 npx -y 某工具'}" value="${escapeAttribute(server.target || '')}" />
      <span class="mcp-actions">
        <button type="button" class="mcp-probe" data-mcp-probe="${index}">检测</button>
        <button type="button" class="mcp-remove" data-mcp-remove="${index}">删除</button>
      </span>
    </div>
  `;
}

function escapeAttribute(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderMcpList(servers) {
  // 传了就用传进来的那份（新加/编辑中的行），否则才从本地存储读；
  // 否则刚 push 进去的空行会被旧数据覆盖，表现为「点了添加没反应」。
  const list = Array.isArray(servers) ? servers : loadMcpServers();
  if (!elements.mcpList) return;
  elements.mcpList.innerHTML = list.length
    ? list.map((server, index) => mcpRowMarkup(server, index)).join('')
    : '<div class="mcp-empty">还没有登记 MCP 服务。点「+ 添加服务」开始。</div>';
  setSettingsStatus(
    elements.mcpStatus,
    list.length ? `本机已登记 ${list.length} 个 MCP 服务。` : ''
  );
}

function readMcpRows() {
  if (!elements.mcpList) return [];
  return Array.from(elements.mcpList.querySelectorAll('.mcp-row')).map((row) => {
    const value = (field) => row.querySelector(`[data-mcp-field="${field}"]`)?.value?.trim() || '';
    return {
      name: value('name'),
      type: value('type') || 'stdio',
      target: value('target'),
    };
  });
}

function addMcpServer() {
  state.mcpServers = readMcpRows();
  state.mcpServers.push({ name: '', type: 'stdio', target: '' });
  renderMcpList(state.mcpServers);
  const rows = elements.mcpList.querySelectorAll('.mcp-row');
  rows[rows.length - 1]?.querySelector('[data-mcp-field="name"]')?.focus();
}

function saveMcpServers() {
  const servers = readMcpRows().filter((server) => server.name || server.target);
  const missing = servers.find((server) => !server.name);
  if (missing) {
    setSettingsStatus(elements.mcpStatus, '服务名不能为空。', 'error');
    return;
  }
  state.mcpServers = servers;
  const ok = writeJson(MCP_SERVERS_KEY, servers);
  renderMcpList(servers);
  setSettingsStatus(
    elements.mcpStatus,
    ok ? `已保存 ${servers.length} 个 MCP 服务。` : '本地存储不可用，未能保存。',
    ok ? 'ok' : 'error'
  );
}

async function probeMcpServer(index) {
  const servers = readMcpRows();
  const server = servers[index];
  if (!server) return;
  if (server.type === 'stdio') {
    setSettingsStatus(elements.mcpStatus, 'stdio 服务由外部客户端启动，言界不做连通性检测。', '');
    return;
  }
  if (!/^https?:\/\//i.test(server.target)) {
    setSettingsStatus(elements.mcpStatus, 'HTTP / SSE 服务需要填写 http(s) 地址。', 'error');
    return;
  }
  setSettingsStatus(elements.mcpStatus, `正在检测 ${server.name || server.target} …`);
  try {
    const result = await window.desktop.mcpProbe(server.target);
    setSettingsStatus(
      elements.mcpStatus,
      result?.ok
        ? `连通正常（HTTP ${result.status}）。`
        : `未连通：${result?.message || '无响应'}`,
      result?.ok ? 'ok' : 'error'
    );
  } catch (error) {
    setSettingsStatus(elements.mcpStatus, error.message || '检测失败', 'error');
  }
}

function copyMcpJson() {
  const servers = readMcpRows().filter((server) => server.name && server.target);
  if (!servers.length) {
    setSettingsStatus(elements.mcpStatus, '还没有可导出的服务。', 'error');
    return;
  }
  const mcpServers = {};
  for (const server of servers) {
    if (server.type === 'stdio') {
      const [command, ...args] = server.target.split(/\s+/);
      mcpServers[server.name] = { command, args };
    } else {
      mcpServers[server.name] = { url: server.target };
    }
  }
  const text = JSON.stringify({ mcpServers }, null, 2);
  const done = () => setSettingsStatus(elements.mcpStatus, 'JSON 已复制，可粘贴到 MCP 客户端配置。', 'ok');
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(done, () => window.desktop.copyText?.(text) && done());
  } else if (window.desktop.copyText) {
    window.desktop.copyText(text);
    done();
  } else {
    setSettingsStatus(elements.mcpStatus, '当前环境不支持复制。', 'error');
  }
}

function refreshWindowState() {
  window.desktop.isMaximized().then((maximized) => {
    elements.body.classList.toggle('is-maximized', Boolean(maximized));
    elements.maximizeButton.title = maximized ? '还原' : '最大化';
    elements.maximizeButton.setAttribute('aria-label', maximized ? '还原' : '最大化');
  });
}

/* 单据模板弹窗的节点全部在 body 末尾。若脚本顺序变动、或页面被重新装配，
 * 解析期缓存下来的引用会是 null，导致 ✕ 与「添加模板」点了毫无反应。
 * 绑定监听前和每次打开前都从 DOM 重新取一次，避免再踩同一个坑。 */
const TPL_DOM_IDS = [
  'tplModal', 'tplModalTitle', 'tplGrid', 'tplClose',
  'tplAddModal', 'tplAddClose', 'tplDrop', 'tplFile', 'tplForm',
  'tplName', 'tplAccent', 'tplTable', 'tplParseNote', 'tplSave', 'tplCancel',
  'quoteTplChange', 'quoteTplAdd', 'piTplChange', 'piTplAdd', 'tplAddInline',
];

function resolveTplDom() {
  for (const id of TPL_DOM_IDS) {
    const node = document.getElementById(id);
    if (node) elements[id] = node;
  }
  if (elements.tplModal) {
    const inner = elements.tplModal.querySelector('.tpl-modal');
    if (inner) elements.tplDialog = inner;
  }
}

function bindUi() {
  resolveTplDom();
  for (const item of elements.navItems) {
    item.addEventListener('click', () => {
      activateTab(item.dataset.tab);
      window.desktop.isMaximized().then((maximized) => {
        elements.body.classList.toggle('is-maximized', Boolean(maximized));
      });
    });
  }

  elements.backButton.addEventListener('click', goBack);
  elements.forwardButton.addEventListener('click', goForward);
  elements.reloadButton.addEventListener('click', reloadActiveModule);
  elements.externalButton.addEventListener('click', handleExternalOpen);

  elements.minimizeButton.addEventListener('click', () => window.desktop.minimize());
  elements.maximizeButton.addEventListener('click', () => {
    window.desktop.toggleMaximize();
    window.setTimeout(refreshWindowState, 120);
  });
  elements.closeButton.addEventListener('click', () => window.desktop.close());

  elements.topbar.addEventListener('dblclick', (event) => {
    if (event.target.closest('button, .tool-group, .window-controls, .network-pill')) return;
    window.desktop.toggleMaximize();
    window.setTimeout(refreshWindowState, 120);
  });

  document.querySelectorAll('.retry-button').forEach((button) => {
    button.addEventListener('click', () => {
      const key = button.closest('[data-view-state]')?.dataset.viewState;
      if (key && key !== state.activeTab) activateTab(key);
      retryActiveModule();
    });
  });

  document.querySelectorAll('.external-fallback').forEach((button) => {
    button.addEventListener('click', () => {
      const key = button.closest('[data-view-state]')?.dataset.viewState;
      if (key && key !== state.activeTab) activateTab(key);
      handleExternalOpen();
    });
  });

  elements.helpButton.addEventListener('click', openHelp);
  elements.helpClose.addEventListener('click', closeHelp);
  elements.helpModal.addEventListener('click', (event) => {
    if (event.target === elements.helpModal) closeHelp();
  });

  bindNavDrag();

  // 报价工作台的两个页签：报价单 / PI 形式发票
  for (const button of document.querySelectorAll('[data-quote-tab]')) {
    button.addEventListener('click', () => {
      window.PIApp?.setTab(button.dataset.quoteTab);
    });
  }

  elements.settingsButton?.addEventListener('click', openSettings);
  elements.settingsClose?.addEventListener('click', closeSettings);
  elements.settingsModal?.addEventListener('click', (event) => {
    if (event.target === elements.settingsModal) closeSettings();
  });
  elements.settingsSaveKey?.addEventListener('click', saveApiSettings);
  elements.settingsTestKey?.addEventListener('click', testApiSettings);
  elements.settingsClearKey?.addEventListener('click', disconnectApi);
  elements.settingsReconnect?.addEventListener('click', reconnectApi);
  elements.settingsForgetKey?.addEventListener('click', forgetApi);
  elements.settingsFallback?.addEventListener('change', async () => {
    try {
      const config = await window.deepseekApi.setFallback(elements.settingsFallback.checked);
      renderKeyButtons(config);
      setSettingsStatus(
        elements.settingsApiStatus,
        config.fallback ? '已允许 DeepSeek 兜底：聊天会消耗你的 DeepSeek 额度' : '已关闭兜底：聊天只用 Accio 通道'
      );
      window.dispatchEvent(new Event('yanjie:deepseek-changed'));
    } catch (error) {
      setSettingsStatus(elements.settingsApiStatus, '切换失败：' + String((error && error.message) || error));
    }
  });
  elements.settingsSaveSeller?.addEventListener('click', saveSellerSettings);
  elements.bankParse?.addEventListener('click', parseBankIntoForm);
  elements.settingsExportChoose?.addEventListener('click', chooseExportDir);
  elements.logoUpload?.addEventListener('click', () => elements.logoFile?.click());
  elements.logoFile?.addEventListener('change', uploadLogo);
  elements.sealUpload?.addEventListener('click', () => elements.sealFile?.click());
  elements.sealFile?.addEventListener('change', uploadSeal);
  elements.settingsExportOpen?.addEventListener('click', openExportDir);
  elements.mcpAdd?.addEventListener('click', addMcpServer);
  elements.mcpSave?.addEventListener('click', saveMcpServers);
  elements.mcpExport?.addEventListener('click', copyMcpJson);
  // tpl-card-delegate
  document.addEventListener('click', (event) => {
    const del = event.target && event.target.closest ? event.target.closest('[data-tpl-delete]') : null;
    if (del) {
      event.stopPropagation();
      tplLib()?.removeTemplate(del.dataset.tplDelete);
      renderTplGrid(tplKind);
      rerenderDoc(tplKind);
      return;
    }
    const card = event.target && event.target.closest ? event.target.closest('[data-tpl-id]') : null;
    if (!card || !card.closest('#tplGrid')) return;
    tplLib()?.setActive(tplKind, card.dataset.tplId);
    rerenderDoc(tplKind);
    const modal = document.getElementById('tplModal');
    if (modal) modal.hidden = true;
  });

  // tpl-delegate
  document.addEventListener('click', (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-tpl-open],#quoteTplChange,#piTplChange,#quoteTplAdd,#piTplAdd') : null;
    if (!btn) return;
    if (btn.id === 'quoteTplChange') return openTplModal('quote');
    if (btn.id === 'piTplChange') return openTplModal('pi');
    if (btn.id === 'quoteTplAdd') return openTplAdd('quote');
    if (btn.id === 'piTplAdd') return openTplAdd('pi');
  });

  elements.quoteTplChange?.addEventListener('click', () => openTplModal('quote'));
  elements.piTplChange?.addEventListener('click', () => openTplModal('pi'));
  elements.quoteTplAdd?.addEventListener('click', () => openTplAdd('quote'));
  elements.piTplAdd?.addEventListener('click', () => openTplAdd('pi'));
  elements.tplClose?.addEventListener('click', () => { elements.tplModal.hidden = true; });
  elements.tplExportPack?.addEventListener('click', exportTplPack);
  elements.tplImportPack?.addEventListener('click', importTplPack);
  elements.tplAddInline?.addEventListener('click', () => {
    elements.tplModal.hidden = true;
    openTplAdd(tplKind);
  });
  elements.tplModal?.addEventListener('click', (event) => {
    if (event.target === elements.tplModal) elements.tplModal.hidden = true;
  });
  elements.tplGrid?.addEventListener('click', (event) => {
    const del = event.target.closest('[data-tpl-delete]');
    if (del) {
      event.stopPropagation();
      tplLib()?.removeTemplate(del.dataset.tplDelete);
      renderTplGrid(tplKind);
      rerenderDoc(tplKind);
      return;
    }
    const card = event.target.closest('[data-tpl-id]');
    if (!card) return;
    tplLib()?.setActive(tplKind, card.dataset.tplId);
    rerenderDoc(tplKind);
    elements.tplModal.hidden = true;
  });
  elements.tplAddClose?.addEventListener('click', () => { elements.tplAddModal.hidden = true; });
  elements.tplCancel?.addEventListener('click', () => { elements.tplAddModal.hidden = true; });
  elements.tplAddModal?.addEventListener('click', (event) => {
    if (event.target === elements.tplAddModal) elements.tplAddModal.hidden = true;
  });
  elements.tplDrop?.addEventListener('click', () => elements.tplFile?.click());
  elements.tplFile?.addEventListener('change', () => handleTplFile(elements.tplFile.files[0]));
  ['dragover', 'dragenter'].forEach((type) => {
    elements.tplDrop?.addEventListener(type, (event) => {
      event.preventDefault();
      elements.tplDrop.classList.add('is-over');
    });
  });
  ['dragleave', 'drop'].forEach((type) => {
    elements.tplDrop?.addEventListener(type, (event) => {
      event.preventDefault();
      elements.tplDrop.classList.remove('is-over');
    });
  });
  elements.tplDrop?.addEventListener('drop', (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (file) handleTplFile(file);
  });
  elements.tplSave?.addEventListener('click', saveTplFromForm);

  elements.settingsAccioSave?.addEventListener('click', saveAccioChannelSettings);
  elements.accioToolLoad?.addEventListener('click', loadAccioTools);
  elements.accioRun?.addEventListener('click', runAccioTool);
  elements.accioToolSearch?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); loadAccioTools(); }
  });
  elements.accioToolList?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-accio-tool]');
    if (!btn) return;
    accioToolPicked = btn.dataset.accioTool;
    renderAccioTools();
    setSettingsStatus(elements.settingsAccioStatus, `已选工具 ${accioToolPicked}，填好参数后点「调用工具」。`);
  });
  elements.settingsAccioTest?.addEventListener('click', testAccioChannel);
  elements.settingsAccioAuto?.addEventListener('click', useLocalAccioToken);
  elements.settingsAccioCopy?.addEventListener('click', async () => {
    const info = await window.desktop?.accioStatus?.();
    const url = `http://127.0.0.1:${(info && info.port) || 47821}`;
    await window.desktop.copyText?.(url);
    setSettingsStatus(elements.settingsAccioStatus, `桥接地址已复制：${url}（MCP 客户端填这个）`, 'ok');
  });
  elements.mcpList?.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-mcp-remove]');
    if (remove) {
      state.mcpServers = readMcpRows();
      state.mcpServers.splice(Number(remove.dataset.mcpRemove), 1);
      writeJson(MCP_SERVERS_KEY, state.mcpServers);
      renderMcpList(state.mcpServers);
      return;
    }
    const probe = event.target.closest('[data-mcp-probe]');
    if (probe) probeMcpServer(Number(probe.dataset.mcpProbe));
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (elements.settingsModal && !elements.settingsModal.hidden) {
        event.preventDefault();
        closeSettings();
        return;
      }
      if (!elements.helpModal.hidden) {
        event.preventDefault();
        closeHelp();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === ',') {
      event.preventDefault();
      openSettings();
    }
  });

  window.addEventListener('online', () => {
    updateNetworkUi();
    showToast('网络已恢复连接');
  });

  window.addEventListener('offline', () => {
    updateNetworkUi();
    showToast('网络连接已断开', { error: true, duration: 3600 });
  });

  window.desktop.onWindowState((payload) => {
    elements.body.classList.toggle('is-maximized', Boolean(payload?.maximized));
    elements.maximizeButton.title = payload?.maximized ? '还原' : '最大化';
  });

  window.desktop.onShortcut((shortcut) => {
    if (shortcut.startsWith('tab:')) {
      const index = Number(shortcut.split(':')[1]) - 1;
      if (TAB_ORDER[index]) activateTab(TAB_ORDER[index]);
      return;
    }

    if (shortcut === 'page:reload') reloadActiveModule();
    else if (shortcut === 'page:external') handleExternalOpen();
    else if (shortcut === 'page:back') goBack();
    else if (shortcut === 'page:forward') goForward();
    else if (shortcut === 'zoom:in') zoomActive(0.5);
    else if (shortcut === 'zoom:out') zoomActive(-0.5);
    else if (shortcut === 'zoom:reset') resetZoom();
  });

  window.desktop.onDownloadComplete((download) => {
    showToast(`已下载：${download?.name || '文件'}`, { duration: 4200 });
  });
}

async function bootstrap() {
  initQuoteSplitter();
  initPreviewZoom();
  mountZoomControls();
  applyNavOrder(readStoredNavOrder() || DEFAULT_TAB_ORDER.slice());
  initializeModuleState();

  // 把已保存的 Accio 通道口令在启动时交给主进程，桥接才能带着鉴权去探测工具目录
  const accioCfg = loadAccioChannel();
  if (accioCfg.token) {
    window.desktop?.accioConfigure?.({ gatewayUrl: accioCfg.gateway, token: accioCfg.token }).catch(() => {});
  }

  try {
    await window.ChatApp?.init?.();
  } catch (error) {
    console.error('[yanjie] chat init failed', error);
  }

  let info = null;
  try {
    info = await window.desktop.getInfo();
  } catch {
    info = null;
  }

  const userAgent = info?.userAgent || getFallbackUserAgent();
  for (const key of [...TAB_ORDER, ...EXTRA_GUEST_KEYS]) {
    const webview = elements.webviews[key];
    if (!webview) continue;
    webview.setAttribute('useragent', userAgent);
    attachWebviewEvents(key, webview);
  }

  const version = info?.version || '1.10.0';
  elements.appVersion.textContent = `v${version}`;
  elements.modalVersion.textContent = `言界 ${version}`;
  if (elements.settingsVersion) elements.settingsVersion.textContent = `言界 ${version}`;
  window.showYanjieToast = showToast;

  bindUi();
  updateNetworkUi();
  updateClock();
  window.setInterval(updateClock, 15000);
  // 首页 = 报价单；翻译/汇率/时间在后台按需加载，不抢首屏
  activateTab('quote');
  localStorage.setItem('yanjie:tab:last', 'quote');

  startModule('quote', 0);
  startModule('translate', 450);
  startModule('currency', 900);
  startModule('time', 1350);
  // DeepSeek starts lazily: API mode needs no page load, web mode loads on demand.
  if (window.ChatApp?.getMode?.() === 'web') startModule('chat', 1200);

  window.YanjieShell = {
    ensureWebview,
    refreshChrome: () => {
      updateProgress();
      updateNavigationButtons();
      updateStatusBar();
    },
    showToast,
    getNavOrder: () => TAB_ORDER.slice(),
    setNavOrder: (order) => {
      applyNavOrder(order, { persist: true });
      return TAB_ORDER.slice();
    },
      openSettings,
    closeSettings,
  };
  loadMcpServers();
  window.QuoteApp?.onShellReady?.();
  try {
    if (window.YanJieTemplates) {
      window.YanJieTemplates.applyAll();
      rerenderDoc('quote');
      rerenderDoc('pi');
    }
  } catch (error) {
    console.warn('[yanjie] template apply failed', error);
  }
  refreshWindowState();
  state.initialized = true;

  window.setTimeout(() => updateNavigationButtons(), 1200);
}

window.__YJ_TEST__ = {
  isReady: () => state.initialized,
  activate: (key) => {
    activateTab(key);
    return state.activeTab;
  },
  zoomActive: (delta) => zoomActive(delta),
  navOrder: () => TAB_ORDER.slice(),
  domNavOrder: () => currentNavOrder(),
  setNavOrder: (order) => {
    applyNavOrder(order, { persist: true });
    return TAB_ORDER.slice();
  },
  openSettings,
  closeSettings,
  settingsSnapshot: () => ({
    open: Boolean(elements.settingsModal && !elements.settingsModal.hidden),
    apiKeyPlaceholder: elements.settingsApiKey?.placeholder || '',
    sellerCompany: elements.settingsSellerCompany?.value || '',
    mcpRows: elements.mcpList?.querySelectorAll('.mcp-row').length || 0,
    accioStatus: elements.settingsAccioStatus?.textContent || '',
  }),
  openTpl: (kind) => { openTplModal(kind); return true; },
  tplState: () => ({ active: window.YanJieTemplates?.activeFor('quote'), total: window.YanJieTemplates?.all().length || 0 }),
  accioChannel: async () => {
    const info = await window.desktop?.accioStatus?.();
    return info || null;
  },
  stats: () => ({
    active: state.activeTab,
    navOrder: TAB_ORDER.slice(),
    online: state.online,
    chatMode: window.ChatApp?.getMode?.() || null,
    chatStreaming: window.ChatApp?.isStreaming?.() || false,
    size: { width: window.innerWidth, height: window.innerHeight },
    tabHistory: state.tabHistory,
    ui: {
      datasetTab: document.body.dataset.tab,
      header: elements.moduleTitle.textContent,
      activeNav: document.querySelector('.nav-item.is-active')?.dataset.tab || '',
      activeView: document.querySelector('.view.is-active')?.dataset.view || '',
      stateOpacity: (() => {
        const el = document.querySelector('.view.is-active .view-state');
        return el ? getComputedStyle(el).opacity : null;
      })(),
      webviewRect: (() => {
        const el = document.querySelector('.view.is-active .webview');
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        return {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
      })(),
    },
    guests: TAB_ORDER.map((key) => {
      const moduleState = state.modules[key];
      let url = '';
      let webContentsId = null;
      try {
        url = moduleState?.webview?.getURL() || '';
        webContentsId = moduleState?.webview?.getWebContentsId() || null;
      } catch {
        /* Guest not ready. */
      }
      return {
        key,
        nav: TAB_ORDER.includes(key),
        url,
        webContentsId,
        loaded: Boolean(moduleState?.everLoaded),
        failed: Boolean(moduleState?.failed),
        state: moduleState?.viewState?.dataset.state || '',
      };
    }),
    tabs: TAB_ORDER.map((key) => {
      const moduleState = state.modules[key];
      let url = '';
      let title = '';
      let webContentsId = null;
      try {
        url = moduleState.webview?.getURL() || '';
        title = moduleState.webview?.getTitle() || '';
        webContentsId = moduleState.webview?.getWebContentsId() || null;
      } catch {
        /* Guest not ready. */
      }
      const apiMode = key === 'chat' && window.ChatApp?.getMode?.() === 'api';
      return {
        key,
        url,
        title,
        webContentsId,
        native: Boolean(moduleState.native),
        loading: apiMode ? false : moduleState.loading,
        loaded: moduleState.native || apiMode ? true : moduleState.everLoaded,
        failed: apiMode ? false : moduleState.failed,
        errorCode: moduleState.lastError,
        state: moduleState.viewState?.dataset.state || '',
      };
    }),
  }),
};

window.addEventListener('load', () => {
  window.setTimeout(() => window.YanJieValidate && window.YanJieValidate.bindAll && window.YanJieValidate.bindAll(document), 600);
});

bootstrap().catch((error) => {
  console.error('[yanjie] bootstrap failed', error);
  showToast('应用初始化失败，请重启后重试', { error: true, duration: 5000 });
});

