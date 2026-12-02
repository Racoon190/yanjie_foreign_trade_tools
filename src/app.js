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
  social: {
    title: '社媒运营',
    eyebrow: 'SOCIAL DESK',
    subtitle: 'Facebook 主页 · 消息 · 广告后台',
    host: 'facebook.com',
    url: 'https://www.facebook.com/',
    webviewId: 'webview-social',
    subTabs: ['social', 'linkedin'],
  },
  whatsapp: {
    title: 'WhatsApp',
    eyebrow: 'WHATSAPP DESK',
    subtitle: '客户会话 · 二维码登录 · 与社媒共用会话',
    host: 'web.whatsapp.com',
    url: 'https://web.whatsapp.com/',
    webviewId: 'webview-whatsapp',
    lazy: true,
  },
  // 社媒的第二个页签：不作为独立侧边栏工作台，只挂在内置浏览器里。
  linkedin: {
    title: '社媒运营',
    eyebrow: 'SOCIAL DESK',
    subtitle: 'LinkedIn 动态 · 人脉 · 消息',
    host: 'linkedin.com',
    url: 'https://www.linkedin.com/',
    webviewId: 'webview-linkedin',
    parent: 'social',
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

const DEFAULT_TAB_ORDER = ['translate', 'currency', 'time', 'chat', 'quote', 'social', 'whatsapp'];
// 侧边栏顺序可在界面上拖拽调整，顺序会写进本地存储；Ctrl + 1…6 跟随当前顺序。
let TAB_ORDER = DEFAULT_TAB_ORDER.slice();
// 有页面但没有侧边栏入口的内部工作台（社媒的 LinkedIn 页签）。
const EXTRA_GUEST_KEYS = ['linkedin'];
const NAV_ORDER_KEY = 'yanjie:nav:order:v1';
const SELLER_PROFILE_KEY = 'yanjie:seller:v1';
const MCP_SERVERS_KEY = 'yanjie:mcp:servers:v1';
const ACCIO_KEY = 'yanjie:accio:channel:v1';
const ZOOM_MIN = -3;
const ZOOM_MAX = 4;

const state = {
  activeTab: 'translate',
  modules: {},
  online: navigator.onLine,
  toastTimer: null,
  initialized: false,
  tabHistory: [],
  socialTab: 'facebook',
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
  socialTabs: Array.from(document.querySelectorAll('[data-social-tab]')),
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
  settingsSaveKey: document.getElementById('settingsSaveKey'),
  settingsSellerCompany: document.getElementById('settingsSellerCompany'),
  settingsSellerCompanyEn: document.getElementById('settingsSellerCompanyEn'),
  settingsSellerContact: document.getElementById('settingsSellerContact'),
  settingsSellerPhone: document.getElementById('settingsSellerPhone'),
  settingsSellerEmail: document.getElementById('settingsSellerEmail'),
  settingsSellerAddress: document.getElementById('settingsSellerAddress'),
  settingsSellerAddressEn: document.getElementById('settingsSellerAddressEn'),
  settingsBankBeneficiary: document.getElementById('settingsBankBeneficiary'),
  settingsBankName: document.getElementById('settingsBankName'),
  settingsBankAccount: document.getElementById('settingsBankAccount'),
  settingsBankSwift: document.getElementById('settingsBankSwift'),
  settingsBankAddress: document.getElementById('settingsBankAddress'),
  settingsSellerStatus: document.getElementById('settingsSellerStatus'),
  settingsSaveSeller: document.getElementById('settingsSaveSeller'),
  mcpList: document.getElementById('mcpList'),
  mcpStatus: document.getElementById('mcpStatus'),
  mcpAdd: document.getElementById('mcpAdd'),
  mcpExport: document.getElementById('mcpExport'),
  mcpSave: document.getElementById('mcpSave'),
  owlEnabled: document.getElementById('owlEnabled'),
  owlAutoIncoming: document.getElementById('owlAutoIncoming'),
  owlShowOriginal: document.getElementById('owlShowOriginal'),
  owlShowLocalTime: document.getElementById('owlShowLocalTime'),
  owlIncomingTarget: document.getElementById('owlIncomingTarget'),
  owlOutgoingTarget: document.getElementById('owlOutgoingTarget'),
  owlEngine: document.getElementById('owlEngine'),
  owlStatus: document.getElementById('owlStatus'),
  owlClearCache: document.getElementById('owlClearCache'),
  owlSaveSettings: document.getElementById('owlSaveSettings'),
  settingsAccioGateway: document.getElementById('settingsAccioGateway'),
  settingsAccioToken: document.getElementById('settingsAccioToken'),
  settingsAccioStatus: document.getElementById('settingsAccioStatus'),
  settingsAccioTest: document.getElementById('settingsAccioTest'),
  settingsAccioCopy: document.getElementById('settingsAccioCopy'),
  settingsAccioSave: document.getElementById('settingsAccioSave'),
  accioToolSearch: document.getElementById('accioToolSearch'),
  accioToolLoad: document.getElementById('accioToolLoad'),
  accioToolList: document.getElementById('accioToolList'),
  accioArgs: document.getElementById('accioArgs'),
  accioRun: document.getElementById('accioRun'),
  accioResult: document.getElementById('accioResult'),
  extensionList: document.getElementById('extensionList'),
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
  extensionStatus: document.getElementById('extensionStatus'),
  extensionRefresh: document.getElementById('extensionRefresh'),
  extensionOpenDir: document.getElementById('extensionOpenDir'),
  extensionProbe: document.getElementById('extensionProbe'),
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

/* 社媒有两个页面（Facebook / LinkedIn），其余工作台只有一个页面。
 * 所有「当前页面」相关的操作都走 activeGuest()，避免两套逻辑分叉。 */
function socialGuestKey() {
  return state.socialTab === 'linkedin' ? 'linkedin' : 'social';
}

function activeGuestKey() {
  if (state.activeTab === 'social') return socialGuestKey();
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

  if (state.activeTab === 'social') {
    applySocialTab(state.socialTab, { activate: false });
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

  // WhatsApp 按需加载：不点就不建立连接，避免无谓占用。
  if (state.activeTab === 'whatsapp') ensureWebview('whatsapp');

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

/* 社媒页签切换：只切可见的 webview，不重建页面，登录态与滚动位置都保留。 */
function applySocialTab(tab, options = {}) {
  const next = tab === 'linkedin' ? 'linkedin' : 'facebook';
  state.socialTab = next;
  const activeKey = next === 'linkedin' ? 'linkedin' : 'social';
  const idleKey = next === 'linkedin' ? 'social' : 'linkedin';

  for (const button of elements.socialTabs) {
    const on = button.dataset.socialTab === next;
    button.classList.toggle('is-active', on);
    button.setAttribute('aria-selected', on ? 'true' : 'false');
  }

  const activeView = elements.webviews[activeKey];
  const idleView = elements.webviews[idleKey];
  if (activeView) activeView.classList.add('is-social-active');
  if (idleView) idleView.classList.remove('is-social-active');

  const activeState = elements.states[activeKey];
  const idleState = elements.states[idleKey];
  if (idleState) idleState.dataset.state = 'none';
  if (activeState) {
    const guest = state.modules[activeKey];
    if (guest?.everLoaded) activeState.dataset.state = 'none';
    else if (guest?.failed) activeState.dataset.state = 'error';
    else activeState.dataset.state = 'loading';
  }
  if (next === 'linkedin') {
    const title = document.querySelector('[data-view="social"] .social-error-title');
    if (title) title.textContent = 'LinkedIn 暂时无法打开';
  }

  if (options.activate === false) return;
  if (state.activeTab !== 'social') {
    activateTab('social');
    return;
  }
  ensureWebview(activeKey);
  updateProgress();
  updateNavigationButtons();
  updateStatusBar();
}

function setSocialTab(tab) {
  applySocialTab(tab, { activate: true });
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

function setSettingsStatus(node, message, type = '') {
  if (!node) return;
  node.textContent = message || '';
  node.classList.toggle('is-ok', type === 'ok');
  node.classList.toggle('is-error', type === 'error');
}

async function openSettings() {
  if (!elements.settingsModal) return;
  elements.settingsModal.hidden = false;
  fillSellerForm();
  renderMcpList();
  renderExtensions();
  renderAccioChannel();
  renderOwlSettings();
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
  const seller = sellerProfileFromAnywhere();
  elements.settingsSellerCompany.value = seller.company || '';
  elements.settingsSellerCompanyEn.value = seller.companyEn || '';
  elements.settingsSellerContact.value = seller.contact || '';
  elements.settingsSellerPhone.value = seller.phone || '';
  elements.settingsSellerEmail.value = seller.email || '';
  elements.settingsSellerAddress.value = seller.address || '';
  elements.settingsSellerAddressEn.value = seller.addressEn || '';
  const bank = seller.bank || {};
  elements.settingsBankBeneficiary.value = bank.beneficiary || '';
  elements.settingsBankName.value = bank.bankName || '';
  elements.settingsBankAccount.value = bank.accountNo || '';
  elements.settingsBankSwift.value = bank.swift || '';
  elements.settingsBankAddress.value = bank.bankAddress || '';
  setSettingsStatus(elements.settingsSellerStatus, '');
}

function saveSellerSettings() {
  const profile = {
    company: elements.settingsSellerCompany.value.trim(),
    companyEn: elements.settingsSellerCompanyEn.value.trim(),
    contact: elements.settingsSellerContact.value.trim(),
    phone: elements.settingsSellerPhone.value.trim(),
    email: elements.settingsSellerEmail.value.trim(),
    address: elements.settingsSellerAddress.value.trim(),
    addressEn: elements.settingsSellerAddressEn.value.trim(),
    bank: {
      beneficiary: elements.settingsBankBeneficiary.value.trim(),
      bankName: elements.settingsBankName.value.trim(),
      accountNo: elements.settingsBankAccount.value.trim(),
      swift: elements.settingsBankSwift.value.trim(),
      bankAddress: elements.settingsBankAddress.value.trim(),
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

async function renderExtensions() {
  if (!elements.extensionList) return;
  setSettingsStatus(elements.extensionStatus, '正在读取…');
  try {
    const info = await window.desktop.getExtensions();
    const loaded = info?.loaded || [];
    const failed = info?.failed || [];
    if (!loaded.length && !failed.length) {
      elements.extensionList.innerHTML =
        '<div class="mcp-empty">还没有装扩展。把解包后的扩展目录放进下面这个目录，重启应用即生效。</div>';
    } else {
      elements.extensionList.innerHTML = loaded
        .map(
          (item) => `
          <div class="extension-row">
            <div class="extension-meta">
              <strong>${escapeAttribute(item.name)}</strong>
              <span>v${escapeAttribute(item.version)} · ${escapeAttribute(item.id)}</span>
            </div>
            ${/猫头鹰/.test(item.name)
              ? '<button class="ghost-btn extension-config" type="button" data-owl-config="1">在设置中配置</button>'
              : `<button class="ghost-btn extension-open" type="button" data-extension-open="${escapeAttribute(item.id)}">打开</button>`}
          </div>`
        )
        .join('');
    }
    setSettingsStatus(
      elements.extensionStatus,
      failed.length
        ? `已加载 ${loaded.length} 个，${failed.length} 个失败：${failed.map((item) => item.message).join('；')}`
        : `已加载 ${loaded.length} 个扩展`,
      failed.length ? 'error' : 'ok'
    );
  } catch (error) {
    setSettingsStatus(elements.extensionStatus, error.message || '读取扩展失败', 'error');
  }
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
  elements.settingsAccioToken.placeholder = cfg.token ? '已保存口令 · 留空则保持不变' : '粘贴 Accio 网关口令';
  setSettingsStatus(elements.settingsAccioStatus, '正在读取通道状态…');
  try {
    const info = await window.desktop?.accioStatus?.();
    if (!info) {
      setSettingsStatus(elements.settingsAccioStatus, '当前版本没有通道能力', 'error');
      return;
    }
    const gw = info.lastProbe || {};
    const port = info.port || '未启动';
    const desc = info.running
      ? `桥接已启动 127.0.0.1:${port}${gw.reachable ? ` · Accio ${gw.appVersion || ''} · 工具 ${gw.tools || 0}` : ' · Accio 网关未连通'}`
      : '桥接未启动';
    setSettingsStatus(elements.settingsAccioStatus, desc, gw.reachable ? 'ok' : '');
  } catch (error) {
    setSettingsStatus(elements.settingsAccioStatus, error.message || '读取通道失败', 'error');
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

function tplLib() {
  return window.YanJieTemplates;
}

function tplPaper(kind) {
  return document.getElementById(kind === 'pi' ? 'piPaper' : 'quotePaper');
}

function rerenderDoc(kind) {
  const App = kind === 'pi' ? window.PIApp : window.QuoteApp;
  if (!App) return;
  const lang = App.getPreviewLanguage ? App.getPreviewLanguage() : 'zh';
  App.setPreviewLanguage ? App.setPreviewLanguage(lang) : null;
  tplLib()?.apply(kind);
}

function tplThumb(kind, tplId) {
  const wrap = document.createElement('div');
  wrap.className = 'tpl-thumb';
  const src = tplPaper(kind);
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
  const modal = elements.tplModal || document.getElementById('tplModal');
  const title = elements.tplModalTitle || document.getElementById('tplModalTitle');
  if (!window.YanJieTemplates || !modal) {
    console.warn('[yanjie] template modal unavailable', { lib: Boolean(window.YanJieTemplates), modal: Boolean(modal) });
    return;
  }
  elements.tplModal = modal;
  elements.tplModalTitle = title;
  if (elements.tplModalTitle) {
    elements.tplModalTitle.textContent = kind === 'pi' ? '更换 PI 模板' : '更换报价单模板';
  }
  renderTplGrid(kind);
  if (elements.tplModal) elements.tplModal.hidden = false;
}

function openTplAdd(kind) {
  tplKind = kind;
  tplSourceName = '';
  if (elements.tplForm) elements.tplForm.hidden = true;
  if (elements.tplParseNote) elements.tplParseNote.textContent = '';
  if (elements.tplName) elements.tplName.value = '';
  if (elements.tplAddModal) elements.tplAddModal.hidden = false;
}

async function handleTplFile(file) {
  if (!file) return;
  tplSourceName = file.name || '';
  elements.tplForm.hidden = false;
  elements.tplName.value = tplSourceName.replace(/\.[^.]+$/, '');
  elements.tplParseNote.textContent = '正在解析文件…';
  try {
    const path = file.path || '';
    const res = await window.desktop?.parseTemplateFile?.(path);
    if (res && res.ok) {
      const fields = (res.fields || []).slice(0, 8);
      elements.tplParseNote.textContent = res.chars
        ? `已读取 ${res.chars} 字${fields.length ? ' · 识别到：' + fields.join('、') : ''}`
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
  const id = lib.addTemplate({
    name: elements.tplName.value.trim() || '未命名模板',
    accent: elements.tplAccent.value,
    table: elements.tplTable.value,
    sourceName: tplSourceName,
  });
  lib.setActive(tplKind, id);
  rerenderDoc(tplKind);
  elements.tplAddModal.hidden = true;
  window.showYanjieToast?.('模板已保存并应用');
}

window.YanJieTplUI = { open: (kind) => openTplModal(kind), add: (kind) => openTplAdd(kind) };


/* ---------------- 猫头鹰实时翻译设置 ---------------- */

const OWL_LANGS = [
  ['zh-CN', '中文（简体）'], ['zh-TW', '中文（繁體）'], ['en', 'English'], ['es', 'Español'],
  ['fr', 'Français'], ['ru', 'Русский'], ['ar', 'العربية'], ['pt', 'Português'],
  ['id', 'Bahasa Indonesia'], ['tr', 'Türkçe'], ['vi', 'Tiếng Việt'], ['ja', '日本語'],
  ['ko', '한국어'], ['th', 'ไทย'], ['hi', 'हिन्दी'], ['fa', 'فارسی'],
];

async function renderOwlSettings() {
  if (!elements.owlIncomingTarget) return;
  const options = OWL_LANGS.map(([code, name]) => `<option value="${code}">${name}</option>`).join('');
  if (elements.owlIncomingTarget.options.length < 2) elements.owlIncomingTarget.innerHTML = options;
  if (elements.owlOutgoingTarget.options.length < 2) elements.owlOutgoingTarget.innerHTML = options;
  try {
    const res = await window.desktop?.owlSettingsGet?.();
    const st = (res && res.settings) || {};
    elements.owlEnabled.checked = st.enabled !== false;
    elements.owlAutoIncoming.checked = st.autoIncoming !== false;
    elements.owlShowOriginal.checked = st.showOriginal !== false;
    elements.owlShowLocalTime.checked = st.showLocalTime !== false;
    elements.owlIncomingTarget.value = st.incomingTarget || 'zh-CN';
    elements.owlOutgoingTarget.value = st.outgoingTarget || 'en';
    elements.owlEngine.value = st.engine || 'google';
    setSettingsStatus(elements.owlStatus, '已从本机读取猫头鹰设置，改完点保存即可在 WhatsApp 页签生效。');
  } catch (error) {
    setSettingsStatus(elements.owlStatus, '读取设置失败：' + (error.message || error), 'error');
  }
}

async function saveOwlSettings() {
  const patch = {
    enabled: elements.owlEnabled.checked,
    autoIncoming: elements.owlAutoIncoming.checked,
    showOriginal: elements.owlShowOriginal.checked,
    showLocalTime: elements.owlShowLocalTime.checked,
    incomingTarget: elements.owlIncomingTarget.value,
    outgoingTarget: elements.owlOutgoingTarget.value,
    engine: elements.owlEngine.value,
  };
  try {
    await window.desktop.owlSettingsSet(patch);
    setSettingsStatus(elements.owlStatus, '已保存。WhatsApp 页签里的猫头鹰会在 15 秒内自动套用。', 'ok');
  } catch (error) {
    setSettingsStatus(elements.owlStatus, '保存失败：' + (error.message || error), 'error');
  }
}

async function clearOwlCache() {
  try {
    await window.desktop.owlSettingsSet({ clearAt: Date.now() });
    setSettingsStatus(elements.owlStatus, '已通知插件清空翻译缓存。', 'ok');
  } catch (error) {
    setSettingsStatus(elements.owlStatus, '清空失败：' + (error.message || error), 'error');
  }
}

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

function bindUi() {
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

  for (const button of elements.socialTabs) {
    button.addEventListener('click', () => setSocialTab(button.dataset.socialTab));
  }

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
  elements.settingsSaveSeller?.addEventListener('click', saveSellerSettings);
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

  elements.owlSaveSettings?.addEventListener('click', saveOwlSettings);
  elements.owlClearCache?.addEventListener('click', clearOwlCache);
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
  elements.settingsAccioCopy?.addEventListener('click', async () => {
    const info = await window.desktop?.accioStatus?.();
    const url = `http://127.0.0.1:${(info && info.port) || 47821}`;
    await window.desktop.copyText?.(url);
    setSettingsStatus(elements.settingsAccioStatus, `桥接地址已复制：${url}（扩展里填这个）`, 'ok');
  });
  elements.extensionRefresh?.addEventListener('click', renderExtensions);
  elements.extensionList?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-extension-open]');
    if (!button) return;
    const result = await window.desktop.openExtensionUi?.(button.dataset.extensionOpen);
    setSettingsStatus(
      elements.extensionStatus,
      result?.ok ? '已打开扩展界面，登录后回到 WhatsApp 页签即可看到面板。' : result?.message || '无法打开扩展界面',
      result?.ok ? 'ok' : 'error'
    );
  });
  elements.extensionProbe?.addEventListener('click', async () => {
    setSettingsStatus(elements.extensionStatus, '正在检测 WhatsApp 页签的注入情况…');
    try {
      const res = await window.desktop.probeWebview('web.whatsapp.com');
      if (!res || !res.ok) {
        setSettingsStatus(elements.extensionStatus, '检测失败：' + ((res && res.message) || '未知'), 'error');
        return;
      }
      const v = res.value || {};
      const parts = [
        `猫头鹰状态栏 ${v.owlBar ? '在' : '不在'}`,
        `Shadow DOM 宿主 ${v.shadowHosts || 0} 个`,
        `扩展注入脚本 ${(v.extScripts || []).length} 个`,
        (v.markers || []).length ? `小满标记 ${(v.markers || []).join('/')}` : '未见小满标记',
      ];
      setSettingsStatus(elements.extensionStatus, parts.join(' · '), 'ok');
    } catch (error) {
      setSettingsStatus(elements.extensionStatus, error.message || '检测失败', 'error');
    }
  });

  elements.extensionOpenDir?.addEventListener('click', async () => {
    const result = await window.desktop.openExtensionsDir?.();
    setSettingsStatus(
      elements.extensionStatus,
      result?.ok ? `已打开 ${result.path}` : result?.message || '无法打开目录',
      result?.ok ? '' : 'error'
    );
  });
  window.desktop.onExtensionsChanged?.(() => {
    if (elements.settingsModal && !elements.settingsModal.hidden) renderExtensions();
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
  activateTab('translate');

  startModule('translate', 0);
  startModule('currency', 450);
  startModule('time', 900);
  // 冒烟测试不预加载 Facebook：登录页会触发 Windows 通行密钥系统弹窗。
  if (!info?.smoke) startModule('social', 1350);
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
    setSocialTab,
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
  setSocialTab,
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
    socialTab: state.socialTab,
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
    guests: [...TAB_ORDER, ...EXTRA_GUEST_KEYS].map((key) => {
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

bootstrap().catch((error) => {
  console.error('[yanjie] bootstrap failed', error);
  showToast('应用初始化失败，请重启后重试', { error: true, duration: 5000 });
});
