'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  shell,
  session,
  screen,
  clipboard,
  net,
  safeStorage,
  webContents,
} = require('electron');
const path = require('node:path');
const { loadExtensions, extensionRoots } = require('./extensions');
const accioBridge = require('./accio-bridge');
const { translateTexts } = require('./translate');
const fs = require('node:fs');
const os = require('node:os');

const APP_ID = 'com.yanjie.desktop';
const APP_NAME = '言界';
const PARTITION = 'persist:yanjie';

// Compat mode for Windows environments where Chromium's GPU/broker sandbox
// cannot create its job object (Electron otherwise exits before first paint).
// Node isolation and context isolation remain enabled for all web guests.
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu-sandbox');
const IS_SMOKE_TEST = process.argv.includes('--smoke-test');
const SMOKE_DIR = process.env.YANJIE_SMOKE_DIR
  ? path.resolve(process.env.YANJIE_SMOKE_DIR)
  : app.isPackaged
    ? path.join(os.tmpdir(), 'yanjie-smoke')
    : path.join(__dirname, '..', 'screenshots');
// Base domains only — sub-domains (www., m., business., web.) match by suffix.
const ALLOWED_WEBVIEW_HOSTS = new Set([
  'translate.google.com',
  'wise.com',
  'world-clock.app',
  'chat.deepseek.com',
  'facebook.com',
  'messenger.com',
  'linkedin.com',
  'licdn.com',
  'whatsapp.com',
  'whatsapp.net',
]);

// 这几个站点的登录页会主动发起通行密钥（WebAuthn）请求，必须在页面里挡掉，
// 否则未签名的构建会弹出 Windows 安全中心的「请将安全密钥插入 USB 端口」。
const PASSKEY_HOST_RE = /(^|\.)(facebook\.com|messenger\.com|meta\.com|instagram\.com)$/i;
const PASSKEY_GUARD_SCRIPT = `(() => {
  try {
    const creds = navigator.credentials;
    if (!creds) return 'no-credentials';
    if (creds.__yanjieGuarded) return 'already';
    const reject = () => Promise.reject(
      new DOMException('Passkeys are disabled inside YanJie Desk', 'NotAllowedError')
    );
    try { Object.defineProperty(creds, 'get', { value: reject, configurable: true, writable: true }); }
    catch { creds.get = reject; }
    try { Object.defineProperty(creds, 'create', { value: reject, configurable: true, writable: true }); }
    catch { creds.create = reject; }
    try {
      if (window.PublicKeyCredential) {
        PublicKeyCredential.isConditionalMediationAvailable = () => Promise.resolve(false);
        PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(false);
      }
    } catch {}
    Object.defineProperty(creds, '__yanjieGuarded', { value: true, configurable: true });
    return 'guarded';
  } catch (error) {
    return 'error:' + (error && error.message);
  }
})();`;

function hostMatchesAllowed(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return false;
  for (const allowed of ALLOWED_WEBVIEW_HOSTS) {
    if (host === allowed || host.endsWith(`.${allowed}`)) return true;
  }
  return false;
}

app.setName(APP_NAME);
app.setAppUserModelId(APP_ID);
function resolveUserDataDir() {
  if (process.env.YANJIE_USER_DATA) return path.resolve(process.env.YANJIE_USER_DATA);
  // %APPDATA%\Roaming is the Chromium/Electron default, but some Windows
  // security suites block unsigned apps from writing there. Probe with a real
  // file write and fall back to Local / temp so the app always gets a usable
  // profile directory instead of dying before first paint.
  const candidates = [
    path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'YanJieData'),
    path.join(app.getPath('appData'), 'YanJieData'),
    // Last portable resort: keep the profile next to the executable. Some
    // security suites block AppData/Temp writes for unsigned binaries, and the
    // app must still be able to start and persist its settings.
    path.join(path.dirname(process.execPath), 'YanJieData'),
    path.join(os.tmpdir(), 'YanJieData'),
  ];
  for (const candidate of candidates) {
    try {
      fs.mkdirSync(candidate, { recursive: true });
      const probe = path.join(candidate, `.write-probe-${process.pid}`);
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      return candidate;
    } catch (error) {
      console.error(`[main] user data directory unusable (${candidate}):`, error.message);
    }
  }
  return path.join(os.tmpdir(), 'YanJieData');
}

const USER_DATA_DIR = resolveUserDataDir();
try {
  fs.mkdirSync(USER_DATA_DIR, { recursive: true });
  console.log(`[main] user data: ${USER_DATA_DIR}`);
} catch (error) {
  console.error('[main] failed to create user data directory:', error);
}
app.setPath('userData', USER_DATA_DIR);

const chromeVersion = process.versions.chrome || '156.0.0.0';
const USER_AGENT =
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ` +
  `(KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;

let mainWindow = null;
let extensionState = { loaded: [], failed: [], skipped: [], roots: [] };

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isAllowedWebviewUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && hostMatchesAllowed(parsed.hostname);
  } catch {
    return false;
  }
}

function getWindowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function readWindowState() {
  try {
    const state = JSON.parse(fs.readFileSync(getWindowStatePath(), 'utf8'));
    const width = Number(state.width);
    const height = Number(state.height);
    const x = Number(state.x);
    const y = Number(state.y);

    if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
    if (width < 980 || height < 640) return null;

    if (Number.isFinite(x) && Number.isFinite(y)) {
      const visible = screen.getAllDisplays().some((display) => {
        const area = display.workArea;
        return (
          x + 120 > area.x &&
          x < area.x + area.width - 120 &&
          y + 80 > area.y &&
          y < area.y + area.height - 80
        );
      });
      if (visible) return { x, y, width, height };
    }
    return { width, height };
  } catch {
    return null;
  }
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const bounds = mainWindow.isMaximized()
      ? mainWindow.getNormalBounds()
      : mainWindow.getBounds();
    fs.mkdirSync(path.dirname(getWindowStatePath()), { recursive: true });
    fs.writeFileSync(
      getWindowStatePath(),
      JSON.stringify({ ...bounds, maximized: mainWindow.isMaximized() }, null, 2),
      'utf8'
    );
  } catch {
    /* Window-state persistence must never block shutdown. */
  }
}

function broadcastWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('window:state', {
    maximized: mainWindow.isMaximized(),
    fullscreen: mainWindow.isFullScreen(),
  });
}

function setGuestSecurity(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, url) => {
    if (!isHttpUrl(url)) event.preventDefault();
  });

  contents.on('will-redirect', (event, url) => {
    if (!isHttpUrl(url)) event.preventDefault();
  });

  /*
   * Facebook / Meta / Instagram login pages proactively ask for a passkey via
   * WebAuthn (including silent "conditional mediation" autofill right after the
   * page loads). Windows only trusts signed applications for that request, so an
   * unsigned build pops the system dialog
   * 「Windows 安全中心 · 确保这是你本人 · 请将安全密钥插入 USB 端口」.
   *
   * Guard rules:
   *   1. patch every frame in the subtree, not just the main frame — Meta calls
   *      WebAuthn from an accounts.meta.com iframe;
   *   2. kill conditional mediation as well, otherwise the page can start a
   *      passkey request before the user clicks anything;
   *   3. re-apply on load, frame load, in-page navigation and load stop, because
   *      each of those can bring a fresh JS context.
   * The page then falls back to its normal password flow.
   */
  const applyPasskeyGuard = () => {
    if (!PASSKEY_HOST_RE.test(safeHostname(contents.getURL()))) return;
    let frames = [];
    try {
      frames = contents.mainFrame?.framesInSubtree || [];
    } catch {
      frames = [];
    }
    if (!frames.length) {
      if (!contents.isDestroyed?.()) contents.executeJavaScript(PASSKEY_GUARD_SCRIPT, true).catch(() => {});
      return;
    }
    for (const frame of frames) {
      try {
        if (frame.isDestroyed?.()) continue;
        frame.executeJavaScript(PASSKEY_GUARD_SCRIPT, true).catch(() => {});
      } catch {
        /* Frame detached between enumeration and execution. */
      }
    }
  };

  for (const eventName of ['dom-ready', 'did-frame-finish-load', 'did-navigate-in-page', 'did-stop-loading']) {
    contents.on(eventName, applyPasskeyGuard);
  }
}

function safeHostname(value) {
  try {
    return new URL(value).hostname || '';
  } catch {
    return '';
  }
}

function installShortcuts(contents) {
  if (contents.__yanjieShortcutsInstalled) return;
  contents.__yanjieShortcutsInstalled = true;

  contents.on('before-input-event', (event, input) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (input.type !== 'keyDown' || input.isAutoRepeat) return;

    const ctrl = input.control || input.meta;
    const key = String(input.key || '');
    const code = String(input.code || '');
    let shortcut = null;

    if (ctrl && !input.shift && ['1', '2', '3', '4', '5', '6', '7'].includes(key)) {
      shortcut = `tab:${key}`;
    } else if ((ctrl && key.toLowerCase() === 'r') || key === 'F5') {
      shortcut = 'page:reload';
    } else if (ctrl && input.shift && key.toLowerCase() === 'o') {
      shortcut = 'page:external';
    } else if (input.alt && key === 'ArrowLeft') {
      shortcut = 'page:back';
    } else if (input.alt && key === 'ArrowRight') {
      shortcut = 'page:forward';
    } else if (ctrl && (key === '=' || key === '+' || code === 'Equal')) {
      shortcut = 'zoom:in';
    } else if (ctrl && (key === '-' || code === 'Minus')) {
      shortcut = 'zoom:out';
    } else if (ctrl && key === '0') {
      shortcut = 'zoom:reset';
    } else if (key === 'F11') {
      event.preventDefault();
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
      return;
    }

    if (shortcut) {
      event.preventDefault();
      mainWindow.webContents.send('app:shortcut', shortcut);
    }
  });
}

function attachWebContentsGuards() {
  app.on('web-contents-created', (_event, contents) => {
    installShortcuts(contents);
    if (contents.getType() === 'webview') {
      setGuestSecurity(contents);
    } else {
      contents.setWindowOpenHandler(({ url }) => {
        if (isHttpUrl(url)) shell.openExternal(url).catch(() => {});
        return { action: 'deny' };
      });
    }
  });
}

function configureSession() {
  const ses = session.fromPartition(PARTITION);
  ses.setUserAgent(USER_AGENT);
  session.defaultSession.setUserAgent(USER_AGENT);
  app.userAgentFallback = USER_AGENT;

  try {
    ses.setSpellCheckerEnabled(true);
    ses.setSpellCheckerLanguages(['zh-CN', 'en-US']);
  } catch {
    /* Optional on minimal Windows installs. */
  }

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestUrl = details?.requestingUrl || webContents.getURL();
    let host = '';
    try {
      host = new URL(requestUrl).hostname;
    } catch {
      host = requestUrl;
    }

    if (IS_SMOKE_TEST) {
      callback(false);
      return;
    }

    if (permission === 'media') {
      dialog
        .showMessageBox(mainWindow || undefined, {
          type: 'question',
          title: '麦克风权限',
          message: `${host || '当前网页'} 请求使用麦克风`,
          detail: '用于语音输入或翻译。只有在你点击“允许”后才会启用。',
          buttons: ['允许', '拒绝'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        })
        .then(({ response }) => callback(response === 0))
        .catch(() => callback(false));
      return;
    }

    callback(
      ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'notifications'].includes(
        permission
      )
    );
  });

  ses.setPermissionCheckHandler((_webContents, permission) => {
    return ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'media'].includes(
      permission
    );
  });

  ses.on('will-download', (_event, item) => {
    const directory = app.getPath('downloads');
    const originalName = item.getFilename() || 'download';
    const parsed = path.parse(originalName);
    let target = path.join(directory, originalName);
    let counter = 1;
    while (fs.existsSync(target)) {
      target = path.join(directory, `${parsed.name} (${counter})${parsed.ext}`);
      counter += 1;
    }
    item.setSavePath(target);
    item.once('done', (_doneEvent, state) => {
      if (state === 'completed' && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('app:download-complete', {
          name: path.basename(target),
          path: target,
        });
      }
    });
  });
}

function createWindow() {
  const savedState = readWindowState();

  mainWindow = new BrowserWindow({
    width: savedState?.width || 1440,
    height: savedState?.height || 920,
    x: savedState?.x,
    y: savedState?.y,
    minWidth: 980,
    minHeight: 640,
    show: false,
    frame: false,
    resizable: true,
    maximizable: true,
    minimizable: true,
    fullscreenable: true,
    backgroundColor: '#0c1b18',
    title: APP_NAME,
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      spellcheck: true,
      backgroundThrottling: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.allowRunningInsecureContent = false;
    webPreferences.partition = PARTITION;
    webPreferences.backgroundThrottling = false;

    const initialSrc = String(params.src || '');
    if (initialSrc && initialSrc !== 'about:blank' && !isAllowedWebviewUrl(initialSrc)) {
      event.preventDefault();
      return;
    }
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    // Allow the shell page to reload itself (Ctrl+R / location.reload) but never
    // let it navigate away from the bundled UI.
    const currentUrl = mainWindow.webContents.getURL();
    const isSameDocument =
      Boolean(url) &&
      (url === currentUrl ||
        (url.startsWith('file:') &&
          decodeURIComponent(url).toLowerCase().endsWith('/src/index.html')));
    if (!isSameDocument) event.preventDefault();
  });

  mainWindow.webContents.on('console-message', (event) => {
    if (!IS_SMOKE_TEST) return;
    const text =
      event && typeof event === 'object' && 'message' in event
        ? event.message
        : String(event);
    if (text) console.log(`[renderer] ${text}`);
  });

  mainWindow.on('maximize', broadcastWindowState);
  mainWindow.on('unmaximize', broadcastWindowState);
  mainWindow.on('enter-full-screen', broadcastWindowState);
  mainWindow.on('leave-full-screen', broadcastWindowState);
  mainWindow.on('restore', broadcastWindowState);
  mainWindow.on('close', saveWindowState);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.once('ready-to-show', () => {
    if (savedState?.maximized) mainWindow.maximize();
    mainWindow.show();
    mainWindow.moveTop();
    mainWindow.focus();
    broadcastWindowState();

    if (IS_SMOKE_TEST) {
      runSmokeTest(mainWindow).catch((error) => {
        console.error('[smoke] failed:', error);
        process.exitCode = 1;
        app.quit();
      });
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
}

function safeExportName(value, extension) {
  const base = String(value || '报价单')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90) || '报价单';
  return base.toLowerCase().endsWith(extension) ? base : `${base}${extension}`;
}

function uniqueFilePath(directory, filename) {
  const parsed = path.parse(filename);
  let target = path.join(directory, filename);
  let counter = 1;
  while (fs.existsSync(target)) {
    target = path.join(directory, `${parsed.name} (${counter})${parsed.ext}`);
    counter += 1;
  }
  return target;
}

let lastExportDirectory = null;

async function chooseQuoteExportDirectory(title) {
  const testDirectory = process.env.YANJIE_TEST_EXPORT_DIR;
  if (testDirectory) {
    const directory = path.resolve(testDirectory);
    fs.mkdirSync(directory, { recursive: true });
    return directory;
  }

  const result = await dialog.showOpenDialog(mainWindow, {
    title,
    defaultPath: lastExportDirectory || app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: '保存到此文件夹',
  });
  if (result.canceled || !result.filePaths[0]) return null;
  lastExportDirectory = result.filePaths[0];
  return lastExportDirectory;
}

async function exportQuotePdf(event, payload) {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Unauthorized PDF export request');
  }
  const documents = Array.isArray(payload?.documents) ? payload.documents : [];
  if (documents.length < 1 || documents.length > 4) {
    throw new Error('Invalid quote document set');
  }
  for (const document of documents) {
    if (
      !document ||
      typeof document.html !== 'string' ||
      document.html.length < 200 ||
      document.html.length > 8_000_000 ||
      !/^\s*<!doctype html>/i.test(document.html) ||
      typeof document.fileName !== 'string'
    ) {
      throw new Error('Invalid quote document');
    }
  }

  const directory = await chooseQuoteExportDirectory('选择报价单保存文件夹');
  if (!directory) return { canceled: true };

  const printWindow = new BrowserWindow({
    show: false,
    width: 794,
    height: 1123,
    backgroundColor: '#ffffff',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      backgroundThrottling: false,
    },
  });

  const files = [];
  try {
    printWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const document of documents) {
      const filePath = uniqueFilePath(
        directory,
        safeExportName(document.fileName, '.pdf')
      );
      await printWindow.loadURL(
        `data:text/html;charset=UTF-8,${encodeURIComponent(document.html)}`
      );
      await delay(350);
      const pdf = await printWindow.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        margins: { marginType: 'none' },
        preferCSSPageSize: true,
      });
      await fs.promises.writeFile(filePath, pdf);
      files.push({ path: filePath, name: path.basename(filePath) });
    }
    return { ok: true, files };
  } finally {
    if (!printWindow.isDestroyed()) printWindow.destroy();
  }
}

function asText(value, fallback = '') {
  const text = value === null || value === undefined ? fallback : String(value);
  return text.trim();
}

function asNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

async function writeQuoteExcel(data) {
  const ExcelJS = require('exceljs');
  const workbook = new ExcelJS.Workbook();
  workbook.creator = '言界';
  workbook.created = new Date();
  const isEn = data.lang === 'en';
  const L = isEn
    ? {
        sheet: 'Quotation',
        company: 'Your Company Name',
        subtitle: 'QUOTATION',
        customer: 'Customer',
        quoteInfo: 'Quote details',
        trade: 'Trade terms',
        seller: 'Seller',
        unnamedItem: 'Unnamed product',
        unit: 'unit',
        no: 'No.',
        date: 'Date',
        validUntil: 'Valid until',
        destination: 'Destination',
        currency: 'Currency',
        index: '#',
        product: 'Product / Specification',
        qty: 'Qty',
        unitColumn: 'Unit',
        unitPrice: 'Unit price',
        amount: 'Amount',
        subtotal: 'Subtotal',
        discount: 'Discount',
        total: 'TOTAL',
        payment: 'Payment terms',
        delivery: 'Delivery time',
        validity: 'Validity',
        remarks: 'Remarks',
        days: 'days',
        until: 'until',
        footer: 'Generated by YanJie Quote Calculator · Subject to final contract',
      }
    : {
        sheet: '报价单',
        company: '你的公司名称',
        subtitle: '报价单   QUOTATION',
        customer: '客户',
        quoteInfo: '报价信息',
        trade: '贸易条款',
        seller: '报价方',
        unnamedItem: '未命名产品',
        unit: '台',
        no: '单号',
        date: '日期',
        validUntil: '有效期至',
        destination: '目的港',
        currency: '币种',
        index: '序号',
        product: '产品 / 规格',
        qty: '数量',
        unitColumn: '单位',
        unitPrice: '单价',
        amount: '金额',
        subtotal: '小计',
        discount: '折扣',
        total: '报价总额',
        payment: '付款方式',
        delivery: '交货期',
        validity: '有效期',
        remarks: '备注',
        days: '天',
        until: '至',
        footer: '本报价单由言界报价计算器生成 · 报价以最终合同为准',
      };

  const sheet = workbook.addWorksheet(L.sheet, {
    views: [{ showGridLines: false }],
    pageSetup: {
      paperSize: 9,
      orientation: 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: {
        left: 0.35,
        right: 0.35,
        top: 0.45,
        bottom: 0.45,
        header: 0.2,
        footer: 0.2,
      },
    },
  });
  sheet.columns = [
    { width: 11 },
    { width: 40 },
    { width: 10 },
    { width: 9 },
    { width: 17 },
    { width: 19 },
  ];

  const ink = 'FF11251F';
  const accent = 'FFB4633F';
  const pale = 'FFF7ECE6';
  const line = 'FFD8E1DC';
  const thin = { style: 'thin', color: { argb: line } };
  const seller = data.seller || {};
  const meta = data.meta || {};
  const totals = data.totals || {};
  const terms = data.terms || {};
  const currency = asText(meta.currency, 'USD') || 'USD';

  const styleRange = (row, from, to, style) => {
    for (let column = from; column <= to; column += 1) {
      const cell = sheet.getCell(row, column);
      cell.border = { top: thin, left: thin, bottom: thin, right: thin };
      if (style?.fill) cell.fill = style.fill;
      if (style?.font) cell.font = style.font;
      if (style?.alignment) cell.alignment = style.alignment;
    }
  };

  sheet.mergeCells('A1:F1');
  const titleCell = sheet.getCell('A1');
  titleCell.value = asText(seller.company, L.company);
  titleCell.font = { name: 'Microsoft YaHei', size: 18, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ink } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
  sheet.getRow(1).height = 38;

  sheet.mergeCells('A2:F2');
  const subtitleCell = sheet.getCell('A2');
  subtitleCell.value = L.subtitle;
  subtitleCell.font = { name: 'Microsoft YaHei', size: 13, bold: true, color: { argb: accent } };
  subtitleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: pale } };
  subtitleCell.alignment = { vertical: 'middle', horizontal: 'left' };
  sheet.getRow(2).height = 27;

  const sellerLine = [
    asText(seller.contact),
    asText(seller.phone),
    asText(seller.email),
    asText(seller.address),
  ]
    .filter(Boolean)
    .join('  ·  ');

  const metaRows = [
    [
      L.customer,
      asText(meta.customer, '—') +
        (asText(meta.contact) ? `  ·  ${asText(meta.contact)}` : ''),
    ],
    [
      L.quoteInfo,
      isEn
        ? `${L.no} ${asText(meta.quoteNo, '—')}  ·  ${L.date} ${asText(meta.date, '—')}  ·  ${L.validUntil} ${asText(meta.validUntil, '—')}`
        : `${L.no} ${asText(meta.quoteNo, '—')}  ·  ${L.date} ${asText(meta.date, '—')}  ·  ${L.validUntil} ${asText(meta.validUntil, '—')}`,
    ],
    [
      L.trade,
      isEn
        ? `${asText(meta.tradeTerm, 'FOB')}  ·  ${L.destination} ${asText(meta.destination, '—')}  ·  ${L.currency} ${currency}`
        : `${asText(meta.tradeTerm, 'FOB')}  ·  ${L.destination} ${asText(meta.destination, '—')}  ·  ${L.currency} ${currency}`,
    ],
    [L.seller, sellerLine || '—'],
  ];

  let rowNumber = 4;
  for (const [label, value] of metaRows) {
    sheet.mergeCells(rowNumber, 2, rowNumber, 6);
    const labelCell = sheet.getCell(rowNumber, 1);
    const valueCell = sheet.getCell(rowNumber, 2);
    labelCell.value = label;
    labelCell.font = { name: 'Microsoft YaHei', size: 10, bold: true, color: { argb: 'FF53635C' } };
    labelCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F6F3' } };
    labelCell.alignment = { vertical: 'middle', horizontal: 'left' };
    valueCell.value = value;
    valueCell.font = { name: 'Microsoft YaHei', size: 10, color: { argb: 'FF24342D' } };
    valueCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    styleRange(rowNumber, 1, 6, null);
    sheet.getRow(rowNumber).height = 24;
    rowNumber += 1;
  }

  rowNumber += 1;
  const headerRow = sheet.getRow(rowNumber);
  headerRow.values = [
    L.index,
    L.product,
    L.qty,
    L.unitColumn,
    `${L.unitPrice} (${currency})`,
    `${L.amount} (${currency})`,
  ];
  headerRow.height = 26;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Microsoft YaHei', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: accent } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = { top: thin, left: thin, bottom: thin, right: thin };
  });
  const tableStart = rowNumber;
  rowNumber += 1;

  const items = Array.isArray(data.items) ? data.items : [];
  for (const [index, item] of items.entries()) {
    const name = asText(item.name, L.unnamedItem);
    const spec = asText(item.spec);
    const row = sheet.getRow(rowNumber);
    row.values = [
      index + 1,
      spec ? `${name}\n${spec}` : name,
      asNumber(item.qty),
      asText(item.unit, L.unit),
      asNumber(item.unitPrice),
      asNumber(item.amount),
    ];
    row.height = Math.min(72, spec ? 20 + Math.ceil(spec.length / 34) * 15 : 24);
    row.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(2).alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    row.getCell(3).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(4).alignment = { vertical: 'middle', horizontal: 'center' };
    row.getCell(5).numFmt = '#,##0.00';
    row.getCell(6).numFmt = '#,##0.00';
    row.getCell(5).alignment = { vertical: 'middle', horizontal: 'right' };
    row.getCell(6).alignment = { vertical: 'middle', horizontal: 'right' };
    row.eachCell((cell) => {
      cell.border = { top: thin, left: thin, bottom: thin, right: thin };
      cell.font = { name: 'Microsoft YaHei', size: 10, color: { argb: 'FF24342D' } };
    });
    rowNumber += 1;
  }

  const totalRow = (label, value, options = {}) => {
    sheet.mergeCells(rowNumber, 1, rowNumber, 4);
    const labelCell = sheet.getCell(rowNumber, 1);
    labelCell.value = label;
    labelCell.alignment = { vertical: 'middle', horizontal: 'right' };
    labelCell.font = {
      name: 'Microsoft YaHei',
      size: 10,
      bold: Boolean(options.bold),
      color: { argb: options.bold ? ink : 'FF53635C' },
    };
    const valueCell = sheet.getCell(rowNumber, 6);
    valueCell.value = asNumber(value);
    valueCell.numFmt = '#,##0.00';
    valueCell.alignment = { vertical: 'middle', horizontal: 'right' };
    valueCell.font = {
      name: 'Microsoft YaHei',
      size: options.bold ? 12 : 10,
      bold: Boolean(options.bold),
      color: { argb: options.bold ? accent : 'FF24342D' },
    };
    styleRange(rowNumber, 1, 6, options.bold
      ? { fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: pale } } }
      : null);
    sheet.getRow(rowNumber).height = options.bold ? 28 : 23;
    rowNumber += 1;
  };

  totalRow(L.subtotal, totals.subtotal);
  if (asNumber(totals.discount) > 0) {
    totalRow(`${L.discount} (${asNumber(totals.discountRate)}%)`, -asNumber(totals.discount));
  }
  totalRow(L.total, totals.total, { bold: true });

  rowNumber += 1;
  const termsRows = [
    [L.payment, asText(terms.payment)],
    [L.delivery, asText(terms.delivery)],
    [
      L.validity,
      isEn
        ? `${asNumber(terms.validityDays)} ${L.days}, ${L.until} ${asText(meta.validUntil, '—')}`
        : `${asNumber(terms.validityDays)} ${L.days}，${L.until} ${asText(meta.validUntil, '—')}`,
    ],
    [L.remarks, asText(terms.notes)],
  ].filter(([, value]) => Boolean(value));

  for (const [label, value] of termsRows) {
    sheet.mergeCells(rowNumber, 1, rowNumber, 6);
    const cell = sheet.getCell(rowNumber, 1);
    cell.value = `${label}${isEn ? ': ' : '：'}${value}`;
    cell.font = { name: 'Microsoft YaHei', size: 9.5, color: { argb: 'FF3C4C45' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAF8' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = { top: thin, left: thin, bottom: thin, right: thin };
    sheet.getRow(rowNumber).height = 24;
    rowNumber += 1;
  }

  rowNumber += 1;
  sheet.mergeCells(rowNumber, 1, rowNumber, 6);
  const footer = sheet.getCell(rowNumber, 1);
  footer.value = L.footer;
  footer.font = { name: 'Microsoft YaHei', size: 8.5, color: { argb: 'FF7A8982' } };
  footer.alignment = { vertical: 'middle', horizontal: 'center' };
  sheet.getRow(rowNumber).height = 22;

  sheet.pageSetup.printArea = `A1:F${rowNumber}`;
  sheet.pageSetup.printTitlesRow = `${tableStart}:${tableStart}`;
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function exportQuoteExcel(event, payload) {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error('Unauthorized Excel export request');
  }
  const documents = Array.isArray(payload?.documents) ? payload.documents : [];
  if (documents.length < 1 || documents.length > 4) {
    throw new Error('Invalid quote data set');
  }
  for (const document of documents) {
    if (
      !document ||
      !document.data ||
      typeof document.data !== 'object' ||
      !Array.isArray(document.data.items) ||
      typeof document.fileName !== 'string'
    ) {
      throw new Error('Invalid quote data');
    }
  }

  const directory = await chooseQuoteExportDirectory('选择报价单保存文件夹');
  if (!directory) return { canceled: true };

  const files = [];
  for (const document of documents) {
    const filePath = uniqueFilePath(
      directory,
      safeExportName(document.fileName, '.xlsx')
    );
    const buffer = await writeQuoteExcel(document.data);
    await fs.promises.writeFile(filePath, buffer);
    files.push({ path: filePath, name: path.basename(filePath) });
  }
  return { ok: true, files };
}

/* ------------------------------------------------------------------ *
 * DeepSeek API
 * The API key never leaves the main process once saved: the renderer
 * only ever receives a masked hint. Conversations stream through IPC.
 * ------------------------------------------------------------------ */

const DEEPSEEK_DEFAULT_BASE = 'https://api.deepseek.com';
const DEEPSEEK_MODELS = ['deepseek-chat', 'deepseek-reasoner'];
const MODEL_ID_PATTERN = /^[A-Za-z0-9._:-]{2,64}$/;

function pickModel(candidate, fallback) {
  if (typeof candidate === 'string' && MODEL_ID_PATTERN.test(candidate.trim())) return candidate.trim();
  return fallback;
}
const DEEPSEEK_MAX_MESSAGES = 80;
const DEEPSEEK_MAX_CHARS = 240_000;
const deepseekRequests = new Map();

function deepseekConfigPath() {
  return path.join(app.getPath('userData'), 'deepseek-config.json');
}

function readDeepseekConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(deepseekConfigPath(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDeepseekConfig(config) {
  const target = deepseekConfigPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(config, null, 2), 'utf8');
}

function encryptSecret(text) {
  if (safeStorage.isEncryptionAvailable()) {
    try {
      return {
        value: safeStorage.encryptString(text).toString('base64'),
        mode: 'os-keychain',
      };
    } catch {
      /* fall through to obfuscation */
    }
  }
  return { value: Buffer.from(text, 'utf8').toString('base64'), mode: 'base64' };
}

function decryptSecret(entry) {
  if (!entry || typeof entry.value !== 'string' || !entry.value) return '';
  const buffer = Buffer.from(entry.value, 'base64');
  if (entry.mode === 'os-keychain') {
    try {
      return safeStorage.decryptString(buffer);
    } catch {
      return '';
    }
  }
  return buffer.toString('utf8');
}

/*
 * A key seeded by an installer / support flow may be stored as base64 only.
 * Upgrade it to OS keychain (DPAPI) storage on the first launch that can do so,
 * so the plaintext-obscured copy does not stay on disk.
 */
function migrateDeepseekSecret() {
  const config = readDeepseekConfig();
  if (!config.apiKey || config.apiKey.mode === 'os-keychain') return;
  const plain = decryptSecret(config.apiKey);
  if (!plain || !safeStorage.isEncryptionAvailable()) return;
  config.apiKey = encryptSecret(plain);
  writeDeepseekConfig(config);
  console.log('[main] DeepSeek key upgraded to system keychain storage');
}

function maskSecret(secret) {
  if (!secret) return '';
  const tail = secret.slice(-4);
  return `••••••••${tail}`;
}

function normalizeBaseUrl(value) {
  const raw = asText(value, DEEPSEEK_DEFAULT_BASE) || DEEPSEEK_DEFAULT_BASE;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('接口地址格式不正确，请填写以 http:// 或 https:// 开头的地址');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('接口地址只支持 http 或 https');
  }
  if (parsed.protocol === 'http:' && !['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) {
    throw new Error('出于安全考虑，http 地址只允许本机调试使用，远程请使用 https');
  }
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

function publicDeepseekConfig() {
  const config = readDeepseekConfig();
  const key = decryptSecret(config.apiKey);
  return {
    hasKey: Boolean(key),
    keyMask: maskSecret(key),
    keyStorage: config.apiKey?.mode || null,
    model: pickModel(config.model, DEEPSEEK_MODELS[0]),
    models: Array.from(new Set([...DEEPSEEK_MODELS, ...(Array.isArray(config.availableModels) ? config.availableModels : [])])),
    availableModels: Array.isArray(config.availableModels) ? config.availableModels : [],
    baseUrl: config.baseUrl || DEEPSEEK_DEFAULT_BASE,
    temperature: Number.isFinite(Number(config.temperature)) ? Number(config.temperature) : 1,
    lastTest: config.lastTest || null,
  };
}

function describeDeepseekError(status, body) {
  let message = '';
  try {
    const parsed = JSON.parse(body);
    message = parsed?.error?.message || parsed?.message || '';
  } catch {
    message = String(body || '').slice(0, 240);
  }
  const base = `HTTP ${status}`;
  if (status === 401) return `API Key 无效或已失效（${base}）。请在设置中重新填写。`;
  if (status === 402) return `账户余额不足（${base}），请前往 DeepSeek 开放平台充值。`;
  if (status === 422) return `请求参数不被接受（${base}）：${message}`;
  if (status === 429) return `请求过于频繁或已限流（${base}），请稍后重试。`;
  if (status >= 500) return `DeepSeek 服务暂时不可用（${base}），请稍后重试。`;
  return `${base}${message ? `：${message}` : ' 请求失败'}`;
}

function sanitizeMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const cleaned = [];
  let total = 0;
  for (const message of list) {
    if (!message || typeof message !== 'object') continue;
    const role = ['system', 'user', 'assistant'].includes(message.role) ? message.role : null;
    if (!role) continue;
    const content = asText(message.content);
    if (!content) continue;
    total += content.length;
    if (cleaned.length >= DEEPSEEK_MAX_MESSAGES || total > DEEPSEEK_MAX_CHARS) break;
    cleaned.push({ role, content });
  }
  return cleaned;
}

function sendDeepseekEvent(sender, payload) {
  if (!sender || sender.isDestroyed()) return;
  sender.send('deepseek:event', payload);
}

async function readSseStream(response, emit) {
  const contentType = String(response.headers.get('content-type') || '');
  if (!contentType.includes('text/event-stream')) {
    const text = await response.text();
    try {
      const parsed = JSON.parse(text);
      const message = parsed?.choices?.[0]?.message || {};
      if (message.reasoning_content) emit.reasoning(message.reasoning_content);
      if (message.content) emit.delta(message.content);
      if (parsed?.usage) emit.usage(parsed.usage);
      return;
    } catch {
      throw new Error('无法解析 DeepSeek 返回内容');
    }
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    emit.raw(text);
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let finished = false;

  while (!finished) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newlineIndex = buffer.indexOf('\n');
    while (newlineIndex >= 0 && !finished) {
      const line = buffer.slice(0, newlineIndex).replace(/\r$/, '').trim();
      buffer = buffer.slice(newlineIndex + 1);
      newlineIndex = buffer.indexOf('\n');
      if (!line || line.startsWith(':')) continue;
      if (!line.startsWith('data:')) continue;

      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') {
        finished = true;
        break;
      }

      let parsed;
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      if (parsed?.error) {
        throw new Error(parsed.error.message || 'DeepSeek 返回错误');
      }
      const choice = parsed?.choices?.[0];
      const delta = choice?.delta || {};
      if (delta.reasoning_content) emit.reasoning(delta.reasoning_content);
      if (delta.content) emit.delta(delta.content);
      if (parsed?.usage) emit.usage(parsed.usage);
    }
  }

  try {
    await reader.cancel();
  } catch {
    /* stream already closed */
  }
}

async function startDeepseekStream(sender, payload) {
  const requestId = asText(payload?.requestId) || `req-${Date.now()}`;
  const apiKey = decryptSecret(readDeepseekConfig().apiKey);
  if (!apiKey) {
    sendDeepseekEvent(sender, {
      type: 'error',
      requestId,
      message: '尚未配置 DeepSeek API Key，请先在设置中填写。',
      code: 'no-key',
    });
    return;
  }

  const config = readDeepseekConfig();
  let baseUrl;
  try {
    baseUrl = normalizeBaseUrl(payload?.baseUrl || config.baseUrl);
  } catch (error) {
    sendDeepseekEvent(sender, { type: 'error', requestId, message: error.message });
    return;
  }

  const messages = sanitizeMessages(payload?.messages);
  if (!messages.length) {
    sendDeepseekEvent(sender, { type: 'error', requestId, message: '消息内容为空' });
    return;
  }

  const model = pickModel(payload?.model, pickModel(config.model, DEEPSEEK_MODELS[0]));
  const temperature = Number.isFinite(Number(payload?.temperature))
    ? Math.min(2, Math.max(0, Number(payload.temperature)))
    : Number.isFinite(Number(config.temperature))
      ? Math.min(2, Math.max(0, Number(config.temperature)))
      : 1;

  const controller = new AbortController();
  deepseekRequests.set(requestId, controller);
  const timeout = setTimeout(() => controller.abort(), 300_000);

  let pendingReasoning = '';
  let pendingContent = '';
  let usage = null;

  const flush = () => {
    if (!pendingReasoning && !pendingContent) return;
    sendDeepseekEvent(sender, {
      type: 'delta',
      requestId,
      content: pendingContent,
      reasoning: pendingReasoning,
    });
    pendingReasoning = '';
    pendingContent = '';
  };

  try {
    sendDeepseekEvent(sender, { type: 'start', requestId, model });

    const response = await net.fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        temperature,
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: Math.min(8192, Math.max(256, Number(payload?.maxTokens) || 4096)),
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(describeDeepseekError(response.status, body));
    }

    await readSseStream(response, {
      delta: (text) => {
        pendingContent += text;
        if (pendingContent.length > 24) flush();
      },
      reasoning: (text) => {
        pendingReasoning += text;
        if (pendingReasoning.length > 24) flush();
      },
      usage: (value) => {
        usage = value;
      },
      raw: (text) => {
        pendingContent += text;
        flush();
      },
    });

    flush();
    sendDeepseekEvent(sender, { type: 'done', requestId, usage });
  } catch (error) {
    flush();
    const aborted = controller.signal.aborted || error?.name === 'AbortError';
    const message = aborted
      ? '已停止生成'
      : /fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network/i.test(String(error?.message))
        ? `无法连接 DeepSeek 接口：${error.message}。请检查网络或接口地址。`
        : error?.message || '未知错误';
    sendDeepseekEvent(sender, {
      type: aborted ? 'aborted' : 'error',
      requestId,
      message,
    });
  } finally {
    clearTimeout(timeout);
    deepseekRequests.delete(requestId);
  }
}

async function testDeepseekConnection(sender) {
  const config = readDeepseekConfig();
  const apiKey = decryptSecret(config.apiKey);
  if (!apiKey) {
    return { ok: false, message: '尚未配置 API Key' };
  }
  let baseUrl;
  try {
    baseUrl = normalizeBaseUrl(config.baseUrl);
  } catch (error) {
    return { ok: false, message: error.message };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await net.fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      return { ok: false, message: describeDeepseekError(response.status, body) };
    }
    const payload = await response.json().catch(() => ({}));
    const models = Array.isArray(payload?.data)
      ? payload.data.map((entry) => entry?.id).filter(Boolean)
      : [];
    const lastTest = {
      at: new Date().toISOString(),
      ok: true,
      models,
    };
    writeDeepseekConfig({ ...readDeepseekConfig(), lastTest, availableModels: models });
    return {
      ok: true,
      message: models.length ? `连接正常，可用模型：${models.join('、')}` : '连接正常',
      models,
    };
  } catch (error) {
    const message = controller.signal.aborted
      ? '连接超时，请检查网络或接口地址'
      : `连接失败：${error.message}`;
    writeDeepseekConfig({
      ...readDeepseekConfig(),
      lastTest: { at: new Date().toISOString(), ok: false, message },
    });
    return { ok: false, message };
  } finally {
    clearTimeout(timeout);
  }
}

function registerDeepseekIpc() {
  ipcMain.handle('deepseek:config', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      throw new Error('Unauthorized');
    }
    return publicDeepseekConfig();
  });

  ipcMain.handle('deepseek:save-config', (event, payload = {}) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      throw new Error('Unauthorized');
    }
    const config = readDeepseekConfig();

    if (payload.clearKey === true) {
      delete config.apiKey;
    } else if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
      const key = payload.apiKey.trim();
      if (key.length < 16 || /\s/.test(key)) {
        throw new Error('API Key 格式似乎不正确，请检查是否完整复制');
      }
      config.apiKey = encryptSecret(key);
    }

    if (typeof payload.model === 'string' && MODEL_ID_PATTERN.test(payload.model.trim())) {
      config.model = payload.model.trim();
    }
    if (typeof payload.baseUrl === 'string' && payload.baseUrl.trim()) {
      config.baseUrl = normalizeBaseUrl(payload.baseUrl);
    }
    if (payload.temperature !== undefined) {
      const value = Number(payload.temperature);
      if (Number.isFinite(value)) config.temperature = Math.min(2, Math.max(0, value));
    }

    writeDeepseekConfig(config);
    return publicDeepseekConfig();
  });

  ipcMain.handle('deepseek:test', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      throw new Error('Unauthorized');
    }
    return testDeepseekConnection(event.sender);
  });

  ipcMain.on('deepseek:chat', (event, payload) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    startDeepseekStream(event.sender, payload).catch((error) => {
      sendDeepseekEvent(event.sender, {
        type: 'error',
        requestId: asText(payload?.requestId),
        message: error?.message || '未知错误',
      });
    });
  });

  ipcMain.on('deepseek:abort', (event, requestId) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    const controller = deepseekRequests.get(asText(requestId));
    if (controller) controller.abort();
  });
}

/* ------------------------------------------------------------------ *
 * Live FX rates
 * Returns CNY per 1 unit of each currency, which is exactly what the quote
 * calculator stores. Two public sources are tried in order so a single
 * provider outage does not break quoting.
 * ------------------------------------------------------------------ */

const FX_CACHE_MS = 5 * 60 * 1000;
const FX_WISE_CACHE_MS = 2 * 60 * 1000;
const FX_CODES = ['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'AED', 'SAR', 'RUB', 'CNY'];
const FX_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
let fxCache = null;

/*
 * Wise publishes the same mid-market numbers its converter uses through an
 * unauthenticated endpoint: GET /rates/live?source=USD&target=CNY returns
 * { value: 6.6678 } — CNY per 1 USD, already the direction the quote form wants.
 * One call per pair is needed, so they run in parallel and any failed pair is
 * filled in later by the daily table below.
 */
async function fetchWiseRates() {
  const pairs = FX_CODES.filter((code) => code !== 'CNY');
  const settled = await Promise.allSettled(
    pairs.map(async (code) => {
      const response = await net.fetch(
        `https://wise.com/rates/live?source=${code}&target=CNY`,
        { headers: { accept: 'application/json', 'user-agent': FX_UA } }
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      const value = Number(payload?.value);
      if (!Number.isFinite(value) || value <= 0) throw new Error('bad value');
      return [code, value];
    })
  );

  const rates = { CNY: 1 };
  for (const item of settled) {
    if (item.status === 'fulfilled') rates[item.value[0]] = item.value[1];
  }
  const filled = Object.keys(rates).length - 1;
  if (!(rates.USD > 4 && rates.USD < 12)) return null;
  if (filled < 5) return null;
  return {
    ok: true,
    source: 'wise.com',
    at: Date.now(),
    rates,
    partial: filled < pairs.length,
  };
}

async function fetchFxRates() {
  const ttl =
    fxCache && fxCache.source === 'wise.com' ? FX_WISE_CACHE_MS : FX_CACHE_MS;
  if (fxCache && Date.now() - fxCache.at < ttl) return fxCache;

  try {
    const wise = await fetchWiseRates();
    if (wise) {
      fxCache = wise;
      return wise;
    }
  } catch (error) {
    console.error('[fx] wise failed:', error.message);
  }

  const sources = [
    {
      name: 'open.er-api.com',
      url: 'https://open.er-api.com/v6/latest/CNY',
      pick: (json) => json?.rates,
    },
    {
      name: 'frankfurter.app',
      url: 'https://api.frankfurter.app/latest?from=CNY',
      pick: (json) => json?.rates,
    },
  ];

  for (const source of sources) {
    try {
      const response = await net.fetch(source.url, {
        headers: { accept: 'application/json' },
      });
      if (!response.ok) continue;
      const table = source.pick(await response.json());
      if (!table || typeof table !== 'object') continue;

      const rates = {};
      for (const [code, value] of Object.entries(table)) {
        const amount = Number(value);
        if (!/^[A-Z]{3}$/.test(code)) continue;
        if (!Number.isFinite(amount) || amount <= 0) continue;
        rates[code] = 1 / amount; // CNY per 1 unit
      }
      // Sanity check: the USD/CNY pair must look like a real exchange rate.
      if (!(rates.USD > 4 && rates.USD < 12)) continue;

      fxCache = { ok: true, source: source.name, at: Date.now(), rates };
      return fxCache;
    } catch (error) {
      console.error(`[fx] ${source.name} failed:`, error.message);
    }
  }

  return { ok: false, at: Date.now(), error: '汇率接口暂时不可用，请手动填写' };
}

function registerIpc() {
  ipcMain.on('win:minimize', () => mainWindow?.minimize());
  ipcMain.on('win:toggle-maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('win:close', () => mainWindow?.close());
  ipcMain.handle('win:is-maximized', () => Boolean(mainWindow?.isMaximized()));
  ipcMain.handle('win:toggle-fullscreen', () => {
    if (!mainWindow) return false;
    mainWindow.setFullScreen(!mainWindow.isFullScreen());
    return mainWindow.isFullScreen();
  });

  ipcMain.handle('fx:rates', async () => fetchFxRates());

  // 设置页的 MCP 连通性检测：只做一次带超时的 GET，不启动任何进程。
  ipcMain.handle('mcp:probe', async (_event, rawUrl) => {
    let parsed;
    try {
      parsed = new URL(String(rawUrl || '').trim());
    } catch {
      return { ok: false, status: 0, message: '地址格式不正确' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, status: 0, message: '仅支持 http / https 地址' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const response = await net.fetch(parsed.toString(), {
        method: 'GET',
        headers: { accept: 'application/json, text/event-stream' },
        signal: controller.signal,
      });
      return {
        ok: response.status < 500,
        status: response.status,
        message: response.statusText || '',
      };
    } catch (error) {
      return {
        ok: false,
        status: 0,
        message: error?.name === 'AbortError' ? '请求超时（6 秒）' : error?.message || '请求失败',
      };
    } finally {
      clearTimeout(timer);
    }
  });

  // 扩展的弹窗/设置页必须用 chrome-extension:// 打开，否则拿不到扩展存储、也就无法登录。
  ipcMain.handle('extensions:open-ui', async (_event, id) => {
    const target = extensionState.loaded.find((item) => item.id === id) || extensionState.loaded[0];
    if (!target) return { ok: false, message: '没有已加载的扩展' };
    let manifest = {};
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(target.directory, 'manifest.json'), 'utf8'));
    } catch (error) {
      return { ok: false, message: '读取 manifest 失败：' + error.message };
    }
    const rawPage =
      (manifest.action && manifest.action.default_popup) ||
      manifest.options_page ||
      (manifest.options_ui && manifest.options_ui.page) ||
      'index.html';
    const page = String(rawPage).replace(/^\.?\//, '');
    const url = 'chrome-extension://' + target.id + '/' + page;
    const win = new BrowserWindow({
      width: 520,
      height: 700,
      parent: mainWindow || undefined,
      autoHideMenuBar: true,
      title: target.name,
      webPreferences: {
        partition: 'persist:yanjie',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    try {
      await win.loadURL(url);
      return { ok: true, url };
    } catch (error) {
      return { ok: false, message: error.message, url };
    }
  });

  ipcMain.handle('webview:probe', async (_event, host) => {
    const pattern = /whatsapp.com$/.test(String(host || '')) ? /web\.whatsapp\.com/ : null;
    if (!pattern) return { ok: false, message: 'unsupported host' };
    const target = webContents.getAllWebContents().find((wc) => pattern.test(wc.getURL()));
    if (!target) return { ok: false, message: '页签未加载' };
    try {
      const value = await target.executeJavaScript(
        `(function () {
          var all = document.querySelectorAll('*');
          var hosts = 0;
          for (var i = 0; i < all.length; i += 1) { if (all[i].shadowRoot) hosts += 1; }
          var scripts = Array.prototype.slice
            .call(document.querySelectorAll('script[src^="chrome-extension://"]'))
            .map(function (s) { return s.src; });
          var marks = Array.prototype.slice
            .call(document.querySelectorAll('[id*="okki"],[class*="okki"],[id*="xiaoman"],[class*="xiaoman"]'))
            .slice(0, 5)
            .map(function (el) { return el.id || el.className; });
          return {
            url: location.href,
            shadowHosts: hosts,
            owlBar: !!document.querySelector('.owl-bar'),
            extScripts: scripts.slice(0, 5),
            markers: marks,
          };
        })()`
      );
      return { ok: true, value };
    } catch (error) {
      return { ok: false, message: String(error && error.message) };
    }
  });

  ipcMain.handle('template:parse', async (_event, filePath) => {
    try {
      if (!filePath || !fs.existsSync(filePath)) return { ok: false, message: '文件不存在' };
      const ext = path.extname(filePath).toLowerCase();
      const name = path.basename(filePath, ext);
      let text = '';
      if (ext === '.csv' || ext === '.txt') text = fs.readFileSync(filePath, 'utf8');
      else if (ext === '.xlsx') text = await readXlsxText(filePath);
      else if (ext === '.pdf') text = readPdfText(filePath);
      else if (ext === '.xls') return { ok: false, message: '旧版 .xls 需要先另存为 .xlsx' };
      else return { ok: false, message: '暂不支持 ' + ext };
      return { ok: true, chars: text.length, text: text.slice(0, 4000), fields: detectDocFields(text), name };
    } catch (error) {
      return { ok: false, message: String((error && error.message) || error) };
    }
  });

  ipcMain.handle('owl:settings:get', () => ({ ok: true, settings: accioBridge.getOwlSettings() }));
  ipcMain.handle('owl:settings:set', (_event, patch) => ({ ok: true, settings: accioBridge.setOwlSettings(patch || {}) }));

  ipcMain.handle('accio:status', () => accioBridge.status());

  ipcMain.handle('accio:configure', async (_event, patch) => {
    const result = await accioBridge.configure(patch || {});
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('accio:changed', result);
    }
    return result;
  });

  ipcMain.handle('app:extensions', () => ({
    loaded: extensionState.loaded,
    failed: extensionState.failed,
    skipped: extensionState.skipped,
    roots: extensionRoots(),
  }));

  ipcMain.handle('app:open-extensions-dir', async () => {
    const roots = extensionRoots();
    const target = roots.find((root) => {
      try {
        return fs.statSync(root).isDirectory();
      } catch {
        return false;
      }
    }) || app.getPath('userData');
    const error = await shell.openPath(target);
    return { ok: !error, path: target, message: error || '' };
  });

  ipcMain.handle('translate:texts', (_event, texts, target) => translateTexts(texts, target || 'en'));

  ipcMain.handle('app:copy-text', (_event, text) => {
    clipboard.writeText(String(text == null ? '' : text));
    return true;
  });

  ipcMain.handle('app:info', () => ({
    name: APP_NAME,
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    userAgent: USER_AGENT,
    packaged: app.isPackaged,
    // 冒烟测试不预加载 Facebook：那条路径会触发 Windows 通行密钥弹窗。
    smoke: IS_SMOKE_TEST,
  }));

  ipcMain.handle('app:open-external', async (_event, url) => {
    if (!isHttpUrl(url)) return false;
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle('app:show-item', (_event, filePath) => {
    if (typeof filePath === 'string' && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return true;
    }
    return false;
  });

  ipcMain.handle('quote:export-pdf', exportQuotePdf);
  ipcMain.handle('quote:export-excel', exportQuoteExcel);

  ipcMain.on('menu:webview', (event, params = {}) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    const id = Number(params.webContentsId);
    if (!Number.isFinite(id)) return;
    const contents = require('electron').webContents.fromId(id);
    if (!contents || contents.getType() !== 'webview') return;

    const linkUrl = isHttpUrl(params.linkURL) ? params.linkURL : null;
    const pageUrl = isHttpUrl(contents.getURL()) ? contents.getURL() : null;
    const template = [];

    if (linkUrl) {
      template.push({
        label: '在默认浏览器中打开链接',
        click: () => shell.openExternal(linkUrl).catch(() => {}),
      });
      template.push({ type: 'separator' });
    }

    template.push(
      {
        label: '后退',
        enabled: contents.canGoBack(),
        click: () => contents.goBack(),
      },
      {
        label: '前进',
        enabled: contents.canGoForward(),
        click: () => contents.goForward(),
      },
      {
        label: '重新加载',
        click: () => contents.reload(),
      },
      { type: 'separator' }
    );

    if (params.isEditable) {
      template.push(
        {
          label: '剪切',
          enabled: Boolean(params.selectionText),
          click: () => contents.cut(),
        },
        {
          label: '复制',
          enabled: Boolean(params.selectionText),
          click: () => contents.copy(),
        },
        { label: '粘贴', click: () => contents.paste() },
        { label: '全选', click: () => contents.selectAll() },
        { type: 'separator' }
      );
    } else if (params.selectionText) {
      template.push(
        { label: '复制', click: () => contents.copy() },
        { label: '全选', click: () => contents.selectAll() },
        { type: 'separator' }
      );
    }

    template.push({
      label: '复制页面地址',
      enabled: Boolean(pageUrl),
      click: () => pageUrl && clipboard.writeText(pageUrl),
    });
    template.push({
      label: '在默认浏览器中打开本页',
      enabled: Boolean(pageUrl),
      click: () => pageUrl && shell.openExternal(pageUrl).catch(() => {}),
    });

    if (!app.isPackaged) {
      template.push({ type: 'separator' });
      template.push({
        label: '检查元素',
        click: () => contents.inspectElement(params.x || 0, params.y || 0),
      });
    }

    Menu.buildFromTemplate(template).popup({ window: mainWindow });
  });
}

async function waitForRendererApi(win, timeoutMs = 60000) {
  const started = Date.now();
  return (async () => {
    while (Date.now() - started < timeoutMs) {
      try {
        // executeJavaScript 在页面还没 load 完时会一直挂着，必须自己给它时限
        const probe = win.webContents.executeJavaScript(
          'Boolean(window.__YJ_TEST__ && window.__YJ_TEST__.isReady())'
        );
        const ready = await Promise.race([probe, delay(2500).then(() => false)]);
        if (ready) return true;
      } catch {
        /* The renderer may still be loading. */
      }
      await delay(500);
    }
    return false;
  })();
}

let smokeTestStarted = false;

async function runSmokeTest(win) {
  if (smokeTestStarted) {
    console.log('[smoke] duplicate invocation ignored');
    return;
  }
  smokeTestStarted = true;
  fs.mkdirSync(SMOKE_DIR, { recursive: true });
  win.show();
  win.moveTop();
  win.focus();
  console.log('[smoke] window shown; waiting for webviews');
  const apiReady = await waitForRendererApi(win);
  if (!apiReady) {
    // 失败也要留证据：截图 + 当前 URL，否则只能猜
    try {
      const shot = await win.webContents.capturePage();
      fs.writeFileSync(path.join(SMOKE_DIR, 'not-ready.png'), shot.toPNG());
    } catch (error) {
      console.error('[smoke] capture failed:', error && error.message);
    }
    try {
      const where = await Promise.race([
        win.webContents.executeJavaScript('JSON.stringify({ url: location.href, title: document.title, hasApi: Boolean(window.__YJ_TEST__), bodyLen: document.body ? document.body.innerHTML.length : 0 })'),
        delay(3000).then(() => 'timeout'),
      ]);
      console.error('[smoke] renderer state: ' + where);
    } catch {}
    throw new Error('Renderer test API did not become ready');
  }

  await delay(16000);
  const results = [];

  for (const key of ['translate', 'currency', 'time', 'chat', 'quote']) {
    const activated = await win.webContents.executeJavaScript(
      `window.__YJ_TEST__.activate(${JSON.stringify(key)})`
    );
    console.log(`[smoke] requested ${key}, renderer active=${activated}`);
    await delay(6500);

    await win.webContents.executeJavaScript(
      `new Promise((resolve) => {
        document.getAnimations({ subtree: true }).forEach((animation) => {
          try { animation.finish(); } catch {}
        });
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 300)));
      })`
    );
    win.webContents.invalidate();
    await delay(700);

    const stats = await win.webContents.executeJavaScript(
      'window.__YJ_TEST__.stats()'
    );
    console.log(`[smoke] ${key}:`, JSON.stringify(stats));

    const image = await Promise.race([
      win.webContents.capturePage(),
      delay(12000).then(() => null),
    ]);
    if (!image) throw new Error(`capturePage timed out for ${key}`);
    const file = path.join(SMOKE_DIR, `${key}.png`);
    fs.writeFileSync(file, image.toPNG());
    console.log(
      `[smoke] captured ${file} (${image.getSize().width}x${image.getSize().height})`
    );
    results.push({ key, file, stats });
  }

  // ---- v1.7.0 功能断言：拖拽排序、LinkedIn 页签、设置页、报价单英文翻译 ----
  const assertions = [];
  const runCheck = async (name, script) => {
    let record;
    try {
      const value = await win.webContents.executeJavaScript(script);
      record = { name, ok: Boolean(value && value.ok !== false), value };
    } catch (error) {
      record = { name, ok: false, error: String(error && error.message) };
    }
    assertions.push(record);
    console.log('[smoke] check ' + name + ': ' + JSON.stringify(record));
    return record;
  };

  await runCheck(
    'nav-reorder',
    `(function () {
      const api = window.__YJ_TEST__;
      const before = api.stats().navOrder;
      const next = ['whatsapp', 'quote', 'social', 'chat', 'time', 'currency', 'translate'];
      api.setNavOrder(next);
      const after = api.stats().navOrder;
      const dom = api.domNavOrder();
      const stored = JSON.parse(window.localStorage.getItem('yanjie:nav:order:v1') || '[]');
      const ok = after.join(',') === next.join(',') && dom.join(',') === next.join(',') && stored.join(',') === next.join(',');
      return { ok: ok, before: before, after: after, dom: dom, stored: stored };
    })()`
  );

  await delay(500);
  await runCheck(
    'nav-reorder-restore',
    `(function () {
      const api = window.__YJ_TEST__;
      api.setNavOrder(['translate', 'currency', 'time', 'chat', 'quote', 'social', 'whatsapp']);
      return { ok: api.stats().navOrder[0] === 'translate', order: api.stats().navOrder };
    })()`
  );

  await runCheck(
    'social-tab-switch',
    `(function () {
      const api = window.__YJ_TEST__;
      api.activate('social');
      api.setSocialTab('linkedin');
      return { ok: api.stats().socialTab === 'linkedin', tab: api.stats().socialTab };
    })()`
  );
  await delay(9000);
  await runCheck(
    'social-linkedin-loaded',
    `(function () {
      const api = window.__YJ_TEST__;
      const guest = api.stats().guests.find(function (entry) { return entry.key === 'linkedin'; });
      const active = document.querySelector('#webview-linkedin');
      const visible = Boolean(active && active.classList.contains('is-social-active'));
      return {
        ok: Boolean(guest && guest.webContentsId && visible),
        visible: visible,
        guest: guest || null,
      };
    })()`
  );

  // WhatsApp 工作台：激活后应真正拉起 web.whatsapp.com。
  await runCheck(
    'whatsapp-tab',
    `(function () {
      const api = window.__YJ_TEST__;
      api.activate('whatsapp');
      return { ok: api.stats().active === 'whatsapp', active: api.stats().active };
    })()`
  );
  await delay(9000);
  await runCheck(
    'whatsapp-loaded',
    `(function () {
      const guest = window.__YJ_TEST__.stats().guests.find(function (entry) { return entry.key === 'whatsapp'; });
      const url = guest ? guest.url : '';
      return { ok: Boolean(guest && guest.webContentsId && /web\.whatsapp\.com/.test(url)), url: url, guest: guest || null };
    })()`
  );

  // 扩展必须真的挂到 webview 用的会话上，而不是只写进了配置。
  try {
    const extSession = session.fromPartition('persist:yanjie');
    const list =
      (extSession.extensions && extSession.extensions.getAllExtensions
        ? extSession.extensions.getAllExtensions()
        : extSession.getAllExtensions()) || [];
    const names = list.map((item) => ({ name: item.name, version: item.version, id: item.id }));
    assertions.push({
      name: 'extensions-loaded',
      ok: names.some((item) => item.name === '小满助手'),
      value: names,
    });
    console.log('[smoke] check extensions-loaded: ' + JSON.stringify(names));
  } catch (error) {
    assertions.push({ name: 'extensions-loaded', ok: false, error: error.message });
  }

  // 通行密钥守卫自检：把同一段脚本注入 LinkedIn 页，确认 navigator.credentials
  // 被覆盖且立即拒绝，从而不会走到 Windows 安全中心的系统弹窗。
  let guardTarget = null;
  try {
    const lookup = await runCheck(
      'passkey-guard-target',
      `(function () {
        const guest = window.__YJ_TEST__.stats().guests.find(function (entry) { return entry.key === 'linkedin'; });
        return { ok: Boolean(guest && guest.webContentsId), id: guest ? guest.webContentsId : null };
      })()`
    );
    if (lookup.ok) guardTarget = webContents.fromId(lookup.value.id);
  } catch (error) {
    console.error('[smoke] passkey guard lookup failed:', error.message);
  }
  if (guardTarget && !guardTarget.isDestroyed()) {
    await guardTarget.executeJavaScript(PASSKEY_GUARD_SCRIPT, true);
    const guardState = await guardTarget.executeJavaScript(
      `(async () => {
        const guarded = Boolean(navigator.credentials && navigator.credentials.__yanjieGuarded);
        const mediation = await PublicKeyCredential.isConditionalMediationAvailable().catch(() => true);
        let rejected = false;
        try {
          await navigator.credentials.get({ publicKey: { challenge: new Uint8Array([1, 2, 3]), timeout: 800 } });
        } catch (error) {
          rejected = error && error.name === 'NotAllowedError';
        }
        return { guarded: guarded, mediation: mediation, rejected: rejected };
      })()`,
      true
    );
    assertions.push({
      name: 'passkey-guard',
      ok: guardState.guarded === true && guardState.rejected === true && guardState.mediation === false,
      value: guardState,
    });
    console.log('[smoke] check passkey-guard: ' + JSON.stringify(guardState));
  } else {
    assertions.push({ name: 'passkey-guard', ok: false, error: 'linkedin guest not available' });
  }

  await runCheck(
    'settings-modal',
    `(function () {
      const api = window.__YJ_TEST__;
      api.openSettings();
      const opened = api.settingsSnapshot();
      const set = function (id, value) {
        const el = document.getElementById(id);
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      set('settingsSellerCompany', '山东万驰机械有限公司');
      set('settingsSellerCompanyEn', 'Shandong Wanchi Group Co., Ltd.');
      set('settingsSellerContact', 'Racyn Zhai');
      set('settingsSellerPhone', '+86 133 2511 9370');
      set('settingsSellerEmail', 'info@wanchigroup.com');
      set('settingsSellerAddress', '山东省济南市');
      set('settingsSellerAddressEn', 'Jinan, Shandong, China');
      document.getElementById('settingsSaveSeller').click();
      const applied = window.QuoteApp.getSellerProfile();
      const snapshot = api.settingsSnapshot();
      return {
        ok: opened.open === true && applied.companyEn === 'Shandong Wanchi Group Co., Ltd.' && applied.addressEn === 'Jinan, Shandong, China',
        opened: opened.open,
        applied: applied,
        snapshot: snapshot,
      };
    })()`
  );

  await delay(400);
  await runCheck(
    'quote-english-translation',
    `(async function () {
      const api = window.__YJ_TEST__;
      api.activate('quote');
      await new Promise(function (resolve) { setTimeout(resolve, 400); });
      const set = function (selector, value) {
        const el = document.querySelector(selector);
        if (!el) throw new Error('missing ' + selector);
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      set('[data-item-field="name"]', 'HOWO 6x4 自卸车');
      set('[data-item-field="spec"]', '配置：发动机、驱动形式、货箱、轮胎');
      set('#quoteCustomer', 'Al Noor Trading LLC');
      set('#quoteDestination', '拉各斯');
      set('#quotePayment', '30% T/T 定金，余款发货前付清');
      set('#quoteDelivery', '收到定金后 30 天内');
      await new Promise(function (resolve) { setTimeout(resolve, 400); });
      window.QuoteApp.setPreviewLanguage('en');
      await new Promise(function (resolve) { setTimeout(resolve, 300); });
      const text = window.QuoteApp.getPreviewText();
      const model = window.QuoteApp.getComputed();
      const pdfHtml = window.QuoteApp.__test.buildPdfHtml(model, 'en');
      const excelModel = window.QuoteApp.__test.modelToExcel(model, 'en');
      const excelText = JSON.stringify(excelModel);
      return {
        ok:
          text.indexOf('Dump Truck') >= 0 &&
          text.indexOf('自卸车') < 0 &&
          /deposit, balance before shipment/i.test(text) &&
          /within 30 days after receipt of deposit/i.test(text) &&
          text.indexOf('Lagos') >= 0 &&
          pdfHtml.indexOf('Dump Truck') >= 0 &&
          pdfHtml.indexOf('自卸车') < 0 &&
          excelText.indexOf('Dump Truck') >= 0 &&
          excelText.indexOf('自卸车') < 0,
        residue: window.QuoteApp.getI18nResidue(),
        preview: text.replace(/\\s+/g, ' ').slice(0, 320),
        pdfHasDumpTruck: pdfHtml.indexOf('Dump Truck') >= 0,
        excelHasDumpTruck: excelText.indexOf('Dump Truck') >= 0,
      };
    })()`
  );

  // 贸易术语必须改变计入的费用：EXW 只含产品，FOB 加国内费用，CFR 加海运，CIF 加保险，DDP 加关税。
  await runCheck(
    'incoterm-costing',
    `(async function () {
      const setValue = function (selector, value) {
        const el = document.querySelector(selector);
        if (!el) throw new Error('missing ' + selector);
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const setTerm = function (term) {
        const el = document.getElementById('quoteTradeTerm');
        el.value = term;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setValue('[data-item-field="costCny"]', '900');
      setValue('[data-item-field="qty"]', '1');
      setValue('#quoteDomesticFee', '500');
      setValue('#quoteFreight', '350');
      setValue('#quoteInsurance', '630');
      setValue('#quoteDuty', '1000');
      setValue('#quoteOther', '200');
      setValue('#quoteProfit', '0');
      setValue('#quoteDiscount', '0');
      await new Promise(function (resolve) { setTimeout(resolve, 300); });

      const totals = {};
      for (const term of ['EXW', 'FOB', 'CFR', 'CIF', 'DDP']) {
        setTerm(term);
        await new Promise(function (resolve) { setTimeout(resolve, 120); });
        totals[term] = window.QuoteApp.getComputed().total;
      }
      const model = window.QuoteApp.getComputed();
      const domesticInQuote = model.rate > 0 ? 500 / model.rate : 0;
      const near = function (a, b) { return Math.abs(a - b) < 0.06; };
      const checks = {
        exwToFob: near(totals.FOB - totals.EXW, domesticInQuote),
        fobToCfr: near(totals.CFR - totals.FOB, 350),
        cfrToCif: near(totals.CIF - totals.CFR, 630),
        cifToDdp: near(totals.DDP - totals.CIF, 1000),
        monotonic:
          totals.EXW < totals.FOB && totals.FOB < totals.CFR && totals.CFR < totals.CIF && totals.CIF < totals.DDP,
      };
      const ok = Object.keys(checks).every(function (key) { return checks[key]; });
      setTerm('CIF');
      return {
        ok: ok,
        totals: totals,
        domesticInQuote: Math.round(domesticInQuote * 100) / 100,
        checks: checks,
      };
    })()`
  );

  // PI：总额、定金/余款拆分、英文大写金额，以及单据内容不能出现成本与毛利。
  await runCheck(
    'pi-calculations',
    `(async function () {
      const shell = window.__YJ_TEST__;
      shell.activate('quote');
      await new Promise(function (resolve) { setTimeout(resolve, 300); });
      window.PIApp.setTab('pi');
      window.PIApp.setData({
        buyer: 'Al Noor Trading LLC',
        buyerAddress: 'Lagos, Nigeria',
        portDestination: 'Lagos, Nigeria',
        depositPct: 30,
        currency: 'USD',
        items: [{ description: 'HOWO 6x4 自卸车', qty: 2, unit: '台', unitPrice: 720 }],
      });
      const model = window.PIApp.getComputed();
      window.PIApp.setPreviewLanguage('en');
      const text = window.PIApp.getPreviewText();
      const words = model.inWords;
      return {
        ok:
          model.total === 1440 &&
          model.deposit === 432 &&
          model.balance === 1008 &&
          words === 'SAY US DOLLARS ONE THOUSAND FOUR HUNDRED AND FORTY ONLY' &&
          text.indexOf('PROFORMA INVOICE') >= 0 &&
          text.indexOf('Dump Truck') >= 0 &&
          text.indexOf('Deposit 30%') >= 0 &&
          text.indexOf('$432.00') >= 0 &&
          text.indexOf('毛利') < 0 &&
          text.indexOf('成本') < 0,
        total: model.total,
        deposit: model.deposit,
        balance: model.balance,
        inWords: words,
        sample: text.replace(/\\s+/g, ' ').slice(0, 260),
      };
    })()`
  );

  // PI：缺关键字段时必须拦住导出；补齐后能真的落盘，且草稿里写不进成本项。
  await runCheck(
    'pi-export',
    `(async function () {
      const setValue = function (id, value) {
        const el = document.getElementById(id);
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const blocked = await (async function () {
        window.PIApp.setData({ buyer: '' });
        return window.PIApp.exportPdf();
      })();
      window.PIApp.setData({ buyer: 'Al Noor Trading LLC', portDestination: 'Lagos, Nigeria' });
      setValue('piExportScope', 'en');
      document.getElementById('piExportNote').textContent = '';
      const exported = await window.PIApp.exportPdf();
      return {
        ok:
          blocked && blocked.canceled === true &&
          Array.isArray(blocked.problems) && blocked.problems.length >= 1 &&
          exported && exported.ok !== false && Array.isArray(exported.files) && exported.files.length === 1,
        blocked: blocked && blocked.problems,
        files: exported && exported.files,
      };
    })()`
  );

  // PI 的收款账户来自设置里的报价方资料，改了要立刻反映到单据上。
  await runCheck(
    'pi-bank-profile',
    `(function () {
      const profile = JSON.parse(window.localStorage.getItem('yanjie:seller:v1') || '{}');
      profile.companyEn = 'Shandong Wanchi Group Co., Ltd.';
      profile.bank = { beneficiary: 'SHANDONG WANCHI GROUP CO., LTD.', bankName: 'Test Bank HK', accountNo: 'TEST-0001', swift: 'TESTHKHH', bankAddress: 'Hong Kong' };
      window.localStorage.setItem('yanjie:seller:v1', JSON.stringify(profile));
      window.PIApp.onActivate();
      const text = window.PIApp.getPreviewText();
      return {
        ok: text.indexOf('TESTHKHH') >= 0 && text.indexOf('TEST-0001') >= 0,
        sample: text.replace(/\\s+/g, ' ').slice(-240),
      };
    })()`
  );

  // 在线翻译：术语表里没有的中文（如「加强货斗」）应被真实翻成英文并缓存。
  await runCheck(
    'machine-translate',
    `(async function () {
      window.__YJ_TEST__.activate('quote');
      await new Promise(function (resolve) { setTimeout(resolve, 300); });
      const set = function (selector, value) {
        const el = document.querySelector(selector);
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      set('#quoteCustomer', 'Al Noor Trading LLC');
      set('[data-item-field="name"]', '加强货斗 6x4 自卸车');
      set('[data-item-field="spec"]', '液压举升系统，带副车架');
      window.QuoteApp.setPreviewLanguage('en');
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        await new Promise(function (resolve) { setTimeout(resolve, 500); });
        if (window.QuoteApp.getI18nResidue().length === 0) break;
      }
      await new Promise(function (resolve) { setTimeout(resolve, 800); });
      const text = window.QuoteApp.getPreviewText();
      const residue = window.QuoteApp.getI18nResidue();
      return {
        ok: window.QuoteI18n.machineSize() > 0 && residue.length === 0 && /[\\u4e00-\\u9fff]/.test(text) === false,
        machineSize: window.QuoteI18n.machineSize(), entries: window.QuoteI18n.machineEntries(),
        residue: residue,
        sample: text.replace(/\\s+/g, ' ').slice(0, 200),
      };
    })()`
  );

  // PI 版式实测：产品行必须是一行三段、金额不许溢出卡片、操作栏按钮在同一行。
  await runCheck(
    'pi-layout',
    `(async function () {
      window.__YJ_TEST__.closeSettings();
      await new Promise(function (resolve) { setTimeout(resolve, 200); });
      window.__YJ_TEST__.activate('quote');
      await new Promise(function (resolve) { setTimeout(resolve, 300); });
      window.PIApp.setTab('pi');
      await new Promise(function (resolve) { setTimeout(resolve, 400); });
      const pane = document.querySelector('[data-quote-pane="pi"]');
      const item = pane.querySelector('.quote-item');
      const top = item.querySelector('.quote-item-top');
      const topBoxes = Array.from(top.children).map(function (node) { return node.getBoundingClientRect(); });
      const tops = topBoxes.map(function (box) { return box.top; });
      const sameRow = Math.max.apply(null, tops) - Math.min.apply(null, tops) < 40;
      const itemBox = item.getBoundingClientRect();
      const amountBox = item.querySelector('[data-item-amount]').getBoundingClientRect();
      const amountInside = amountBox.right <= itemBox.right + 1 && amountBox.left >= itemBox.left - 1;
      const actions = pane.querySelector('.quote-actions');
      const actionBoxes = Array.from(actions.children).map(function (node) {
        return node.getBoundingClientRect();
      }).filter(function (box) { return box.width > 0; });
      const actionTopsSorted = actionBoxes.map(function (box) { return box.top; }).sort(function (a, b) { return a - b; });
      let actionRows = 0;
      let lastTop = -999;
      for (const top of actionTopsSorted) {
        if (top - lastTop > 20) actionRows += 1;
        lastTop = top;
      }
      return {
        ok: sameRow && amountInside && actionRows <= 2,
        sameRow: sameRow,
        amountInside: amountInside,
        actionRows: actionRows,
        actionTops: actionBoxes.map(function (box) { return Math.round(box.top); }),
        itemWidth: Math.round(itemBox.width),
        children: Array.from(top.children).map(function (node) { return { cls: node.className, top: Math.round(node.getBoundingClientRect().top), w: Math.round(node.getBoundingClientRect().width) }; }),
      };
    })()`
  );
  await delay(600);
  try {
    const shot = await win.webContents.capturePage();
    fs.writeFileSync(path.join(SMOKE_DIR, 'PI.png'), shot.toPNG());
    console.log('[smoke] PI screenshot written');
  } catch (error) {
    console.error('[smoke] PI screenshot failed:', error.message);
  }

  // 扩展弹窗必须真的能用 chrome-extension:// 打开（小满的登录入口在这里）。
  await runCheck(
    'extension-ui',
    `(async function () {
      const info = await window.desktop.getExtensions();
      const target = (info.loaded || [])[0];
      if (!target) return { ok: false, error: 'no extension loaded' };
      const result = await window.desktop.openExtensionUi(target.id);
      return {
        ok: Boolean(result && result.ok && /^chrome-extension:\\/\\//.test(result.url || '')),
        id: target.id,
        url: result && result.url,
        message: result && result.message,
      };
    })()`
  );

  await runCheck(
    'quote-export-files',
    `(async function () {
      const api = window.__YJ_TEST__;
      api.closeSettings();
      const before = await window.QuoteApp.exportPdf();
      const after = await window.QuoteApp.exportExcel();
      return {
        ok: Boolean(before && after),
        pdf: before,
        excel: after,
      };
    })()`
  );

  const sampleCsv = path.join(SMOKE_DIR, 'sample-pi.csv');
  fs.writeFileSync(
    sampleCsv,
    [
      'PROFORMA INVOICE',
      'PI No.: PI-2026-8899',
      'Buyer: ACME TRADING LTD',
      'Seller: Shandong Wanchi Group',
      'Trade term: CIF Lagos',
      'Port of loading: Qingdao, China',
      'Packing: 2 units / GW 5000 KGS / 80 CBM',
      'Total: USD 52,000.00',
      'Payment terms: 30% T/T deposit',
    ].join('\n'),
    'utf8'
  );

  // 猫头鹰设置：在言界设置页里改，扩展从桥接读到（不再单独弹窗）
  await runCheck(
    'owl-settings-sync',
    `(async function () {
      const saved = await window.desktop.owlSettingsSet({ outgoingTarget: 'en', showLocalTime: false, engine: 'google' });
      const got = await window.desktop.owlSettingsGet();
      const status = await window.desktop.accioStatus();
      const res = await fetch('http://127.0.0.1:' + status.port + '/v1/owl/settings');
      const body = await res.json();
      const ok = Boolean(
        saved && saved.ok &&
        got && got.settings && got.settings.outgoingTarget === 'en' && got.settings.showLocalTime === false &&
        body && body.ok && body.settings && body.settings.outgoingTarget === 'en' && body.settings.showLocalTime === false
      );
      await window.desktop.owlSettingsSet({ showLocalTime: true });
      return { ok: ok, saved: saved && saved.settings, bridge: body && body.settings, port: status.port };
    })()`
  );

  // 模板：切换只换外观，数据与合计不能变；投喂文件要能解析出单据字段
  const tplScript = `(async function () {
    const api = window.__YJ_TEST__;
    api.closeSettings();
    api.activate('quote');
    await new Promise(function (r) { setTimeout(r, 400); });
    const paper = document.getElementById('quotePaper');
    const beforeTotal = (paper.querySelector('.paper-total-row.is-grand') || {}).textContent || '';
    const beforeBuyer = (paper.querySelector('.paper-meta strong') || {}).textContent || '';
    document.getElementById('quoteTplChange').click();
    await new Promise(function (r) { setTimeout(r, 350); });
    const cards = document.querySelectorAll('#tplGrid .tpl-card');
    const modalOpen = !document.getElementById('tplModal').hidden;
    const ocean = Array.from(cards).find(function (c) { return c.dataset.tplId === 'ocean'; });
    if (ocean) ocean.click();
    await new Promise(function (r) { setTimeout(r, 500); });
    const afterTotal = (paper.querySelector('.paper-total-row.is-grand') || {}).textContent || '';
    const afterBuyer = (paper.querySelector('.paper-meta strong') || {}).textContent || '';
    const applied = paper.getAttribute('data-tpl') === 'ocean';
    const th = paper.querySelector('.paper-table thead th');
    const headColor = th ? getComputedStyle(th).backgroundColor : '';
    const parsed = await window.desktop.parseTemplateFile(${JSON.stringify(sampleCsv)});
    const parseOk = Boolean(parsed && parsed.ok && (parsed.fields || []).length >= 4);
    return {
      ok: cards.length >= 4 && modalOpen && applied && beforeTotal === afterTotal && beforeBuyer === afterBuyer && parseOk,
      cards: cards.length,
      modalOpen: modalOpen,
      applied: applied,
      totalKept: beforeTotal === afterTotal,
      buyerKept: beforeBuyer === afterBuyer,
      headColor: headColor,
      parseOk: parseOk,
      fields: (parsed && parsed.fields) || [],
      chars: parsed && parsed.chars,
    };
  })()`;
  await runCheck('doc-templates', tplScript);

  // PI 业务逻辑：CIF 必须分列运费与保险，合计 = 货值 + 运费 + 保险；显示开关要能裁剪条款
  await runCheck(
    'pi-cif-breakdown',
    `(async function () {
      const api = window.__YJ_TEST__;
      api.closeSettings();
      api.activate('quote');
      await new Promise(function (r) { setTimeout(r, 400); });
      document.querySelector('[data-quote-tab="pi"]').click();
      await new Promise(function (r) { setTimeout(r, 400); });
      const enBtn = document.querySelector('[data-pi-lang="en"]');
      if (enBtn) enBtn.click();

      function setValue(id, value, evt) {
        const node = document.getElementById(id);
        node.value = value;
        node.dispatchEvent(new Event(evt || 'input', { bubbles: true }));
      }
      function money(text) {
        const num = String(text).replace(/[^0-9.]/g, '');
        return num ? parseFloat(num) : 0;
      }
      function rows() {
        return Array.from(document.querySelectorAll('#piPaper .paper-total-row')).map(function (row) {
          return {
            label: row.children[0].textContent.trim(),
            value: money(row.children[1].textContent),
            grand: row.classList.contains('is-grand'),
          };
        });
      }

      setValue('piBuyer', 'CIF Test Buyer Ltd');
      setValue('piPortDestination', 'Lagos, Nigeria');
      setValue('piTradeTerm', 'CIF', 'change');
      await new Promise(function (r) { setTimeout(r, 250); });

      const freightInput = document.getElementById('piFreight');
      const insuranceInput = document.getElementById('piInsurance');
      const enabledOnCif = !freightInput.disabled && !insuranceInput.disabled;

      const row = document.querySelector('#piItems .quote-item');
      const desc = row.querySelector('[data-item-field="description"]');
      desc.value = 'HOWO 371 dump truck 6x4';
      desc.dispatchEvent(new Event('input', { bubbles: true }));
      const qty = row.querySelector('[data-item-field="qty"]');
      qty.value = '2';
      qty.dispatchEvent(new Event('input', { bubbles: true }));
      const price = row.querySelector('[data-item-field="unitPrice"]');
      price.value = '1000';
      price.dispatchEvent(new Event('input', { bubbles: true }));
      setValue('piFreight', '1200');
      setValue('piInsurance', '300');
      await new Promise(function (r) { setTimeout(r, 700); });

      const list = rows();
      const subtotalRow = list.find(function (x) { return /Goods value|货值/i.test(x.label); });
      const freightRow = list.find(function (x) { return /Freight|运费/i.test(x.label); });
      const insRow = list.find(function (x) { return /Insurance|保险/i.test(x.label); });
      const grandRow = list.find(function (x) { return x.grand; });
      const subtotal = subtotalRow ? subtotalRow.value : 0;
      const grand = grandRow ? grandRow.value : 0;
      const mathOk = Boolean(freightRow && insRow && subtotal === 2000 && grand === 3500);

      // FOB：两项置灰，且单据不出现运费/保险行
      setValue('piTradeTerm', 'FOB', 'change');
      await new Promise(function (r) { setTimeout(r, 500); });
      const disabledOnFob = freightInput.disabled && insuranceInput.disabled;
      const fobRows = rows();
      const fobExcludes = !fobRows.some(function (x) { return /Freight|运费|Insurance|保险/i.test(x.label); });
      const fobGrand = (fobRows.find(function (x) { return x.grand; }) || {}).value;

      setValue('piTradeTerm', 'CIF', 'change');
      await new Promise(function (r) { setTimeout(r, 500); });

      // 显示开关：关掉「包装与装运」后单据不再出现 Shipment
      const flag = document.querySelector('[data-pi-show="showPacking"]');
      const before = /Shipment/i.test(document.getElementById('piPaper').innerText);
      flag.checked = false;
      flag.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(function (r) { setTimeout(r, 500); });
      const packingRow = document.querySelector('#piPaper .paper-row-packing');
      const after = packingRow ? getComputedStyle(packingRow).display === 'none' : !/Shipment/i.test(document.getElementById('piPaper').innerText);
      const flagChecked = flag.checked;
      const stateAfterToggle = window.__YJ_PI__ ? window.__YJ_PI__.state().showPacking : 'no-hook';
      if (window.__YJ_PI__) window.__YJ_PI__.render();
      await new Promise(function (r) { setTimeout(r, 300); });
      const afterForceRender = /Shipment/i.test(document.getElementById('piPaper').innerText);
      const paperLen = document.getElementById('piPaper').innerHTML.length;
      flag.checked = true;
      flag.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(function (r) { setTimeout(r, 300); });

      return {
        ok: enabledOnCif && mathOk && disabledOnFob && fobExcludes && fobGrand === 2000 && before === true && after === false,
        enabledOnCif: enabledOnCif,
        rows: list,
        subtotal: subtotal,
        grand: grand,
        mathOk: mathOk,
        disabledOnFob: disabledOnFob,
        fobExcludes: fobExcludes,
        fobGrand: fobGrand,
        shipmentBefore: before,
        shipmentAfter: after,
        flagChecked: flagChecked,
        stateAfterToggle: stateAfterToggle,
        afterForceRender: afterForceRender,
        paperLen: paperLen,
        paperHead: document.getElementById('piPaper').innerText.slice(0, 160),
      };
    })()`
  );

  // 回归：设置里的「+ 添加服务」必须真的加出一行（原 bug：被存储里的旧数据覆盖）
  await runCheck(
    'mcp-add-row',
    `(async function () {
      const api = window.__YJ_TEST__;
      api.openSettings();
      await new Promise(function (r) { setTimeout(r, 300); });
      const before = document.querySelectorAll('#mcpList .mcp-row').length;
      document.getElementById('mcpAdd').click();
      await new Promise(function (r) { setTimeout(r, 200); });
      const afterAdd = document.querySelectorAll('#mcpList .mcp-row').length;
      const nameInput = document.querySelector('#mcpList .mcp-row [data-mcp-field="name"]');
      const focused = document.activeElement === nameInput;
      document.querySelector('#mcpList .mcp-row [data-mcp-remove]').click();
      await new Promise(function (r) { setTimeout(r, 200); });
      const afterRemove = document.querySelectorAll('#mcpList .mcp-row').length;
      api.closeSettings();
      return {
        ok: afterAdd === before + 1 && Boolean(nameInput) && afterRemove === before,
        before: before,
        afterAdd: afterAdd,
        afterRemove: afterRemove,
        focused: focused,
      };
    })()`
  );

  // 回归：进网页版后必须还能切回 API 对话（原 bug：模式开关随 API 面板一起被隐藏）
  await runCheck(
    'chat-mode-roundtrip',
    `(async function () {
      const api = window.__YJ_TEST__;
      api.closeSettings();
      api.activate('chat');
      await new Promise(function (r) { setTimeout(r, 400); });
      const tabs = Array.from(document.querySelectorAll('.chat-mode-btn'));
      const tabVisible = function () {
        const head = document.querySelector('.chat-head');
        return head ? head.getBoundingClientRect().height > 20 : false;
      };
      const webBtn = tabs.find(function (b) { return b.dataset.chatMode === 'web'; });
      webBtn.click();
      await new Promise(function (r) { setTimeout(r, 600); });
      const inWeb = {
        mode: api.stats().chatMode,
        headerVisible: tabVisible(),
        apiHidden: document.getElementById('chatApi').hidden,
        webHidden: document.getElementById('chatWeb').hidden,
      };
      const apiBtn = tabs.find(function (b) { return b.dataset.chatMode === 'api'; });
      const apiBtnBox = apiBtn.getBoundingClientRect();
      apiBtn.click();
      await new Promise(function (r) { setTimeout(r, 600); });
      const backToApi = {
        mode: api.stats().chatMode,
        apiHidden: document.getElementById('chatApi').hidden,
        webHidden: document.getElementById('chatWeb').hidden,
        headerVisible: tabVisible(),
      };
      const ok =
        inWeb.headerVisible === true &&
        inWeb.webHidden === false &&
        apiBtnBox.width > 0 &&
        backToApi.mode === 'api' &&
        backToApi.apiHidden === false &&
        backToApi.webHidden === true;
      return { ok: ok, tabs: tabs.length, inWeb: inWeb, backToApi: backToApi, apiBtnWidth: Math.round(apiBtnBox.width) };
    })()`
  );

  // 猫头鹰插件必须随包加载，并且能在 WhatsApp 页签里注入
  await runCheck(
    'owl-extension',
    `(async function () {
      const info = await window.desktop.getExtensions();
      const loaded = info.loaded || [];
      const owl = loaded.find(function (item) { return /猫头鹰/.test(item.name); });
      const failed = (info.failed || []).filter(function (item) { return /owl-translate/.test(item.directory || ''); });
      return {
        ok: Boolean(owl) && failed.length === 0,
        names: loaded.map(function (item) { return item.name; }),
        owl: owl || null,
        failed: failed,
      };
    })()`
  );

  // 猫头鹰内容脚本要真的注入到 WhatsApp 页面里（不只看扩展有没有加载）
  try {
    await win.webContents.executeJavaScript(`window.__YJ_TEST__.activate('whatsapp')`);
    await delay(6000);
    const target = webContents
      .getAllWebContents()
      .find((wc) => /web\.whatsapp\.com/.test(wc.getURL()));
    if (!target) {
      assertions.push({ name: 'owl-content-script', ok: false, error: 'whatsapp webview not found' });
    } else {
      // 内容脚本跑在隔离世界，变量读不到；只看它写进 DOM 的标记与元素
      const value = await target.executeJavaScript(
        `(function () {
          return {
            ok: document.documentElement.dataset.owl === 'ready',
            bar: !!document.querySelector('.owl-bar'),
            tag: document.documentElement.dataset.owl || '',
            url: location.href,
          };
        })()`
      );
      assertions.push({ name: 'owl-content-script', ok: Boolean(value && value.ok), value });
      console.log('[smoke] check owl-content-script: ' + JSON.stringify(value));
    }
  } catch (error) {
    assertions.push({ name: 'owl-content-script', ok: false, error: String(error && error.message) });
  }

  // Accio 通道桥接必须起来；HTTP 从主进程直接打，避免渲染进程 CSP 干扰
  try {
    const st = accioBridge.status();
    let body = null;
    let blockedStatus = 0;
    let blockedReason = '';
    if (st.running) {
      const res = await net.fetch('http://127.0.0.1:' + st.port + '/health');
      body = await res.json();
      const blocked = await net.fetch('http://127.0.0.1:' + st.port + '/v1/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texts: ['hello'], target: 'zh-CN' }),
      });
      blockedStatus = blocked.status;
      blockedReason = ((await blocked.json()) || {}).reason || '';
    }
    assertions.push({
      name: 'accio-bridge',
      ok: Boolean(st.running && body && body.ok),
      value: { running: st.running, port: st.port, gateway: body && body.gateway, translateStatus: blockedStatus, translateReason: blockedReason },
    });
    console.log('[smoke] check accio-bridge:', JSON.stringify(assertions[assertions.length - 1]));
  } catch (error) {
    assertions.push({ name: 'accio-bridge', ok: false, error: String(error && error.message) });
  }


  fs.writeFileSync(
    path.join(SMOKE_DIR, 'smoke-result.json'),
    JSON.stringify({ screenshots: results, assertions }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(SMOKE_DIR, 'smoke-assertions.json'),
    JSON.stringify(assertions, null, 2),
    'utf8'
  );
  console.log('[smoke] ASSERTIONS ' + JSON.stringify(assertions.map((item) => ({ name: item.name, ok: item.ok }))));
  await delay(800);
  app.quit();
}

attachWebContentsGuards();

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});


/* ---------------- 模板文件解析（PDF / Excel / CSV） ---------------- */

function detectDocFields(text) {
  const t = String(text || '');
  const rules = [
    ['PI 单号', /(proforma\s*invoice|PI)\s*(no\.?|number|#)?/i],
    ['买方', /(buyer|consignee|messrs|applicant|买方)/i],
    ['卖方', /(seller|exporter|beneficiary|shipper|卖方)/i],
    ['贸易术语', /\b(EXW|FOB|CFR|CIF|DAP|DDP)\b/],
    ['装运港', /(port\s*of\s*loading|loading\s*port|装运港)/i],
    ['目的港', /(port\s*of\s*discharge|destination|目的港)/i],
    ['付款方式', /(payment\s*terms?|T\/T|L\/C|付款)/i],
    ['金额合计', /(total|amount|合计|总计)/i],
    ['HS 编码', /(hs\s*code|商品编码)/i],
    ['箱单信息', /(packing|gross\s*weight|CBM|件数|毛重)/i],
    ['银行信息', /(bank|swift|account\s*no|开户行|账号)/i],
    ['有效期', /(validity|valid\s*until|有效期)/i],
  ];
  const hit = rules.filter(([, re]) => re.test(t)).map(([name]) => name);
  return hit;
}

function readPdfText(filePath) {
  const zlib = require('zlib');
  const buf = fs.readFileSync(filePath);
  const chunks = [];
  const raw = buf.toString('latin1');
  const re = /stream\r?\n([\s\S]*?)endstream/g;
  let match;
  while ((match = re.exec(raw)) !== null) {
    const body = Buffer.from(match[1], 'latin1');
    let decoded = null;
    try {
      decoded = zlib.inflateSync(body).toString('latin1');
    } catch {
      decoded = match[1];
    }
    const pieces = [];
    const tj = /\(((?:\\.|[^\\()])*)\)\s*(?:Tj|'|")/g;
    let m;
    while ((m = tj.exec(decoded)) !== null) pieces.push(m[1]);
    const arr = /\[((?:[^\[\]]|\\\])*)\]\s*TJ/g;
    while ((m = arr.exec(decoded)) !== null) {
      const inner = m[1];
      const seg = /\(((?:\\.|[^\\()])*)\)/g;
      let s2;
      while ((s2 = seg.exec(inner)) !== null) pieces.push(s2[1]);
    }
    if (pieces.length) chunks.push(pieces.join(''));
  }
  return chunks
    .join('\n')
    .replace(/\\([nrt])/g, ' ')
    .replace(/\\/g, '')
    .trim();
}

async function readXlsxText(filePath) {
  const os = require('os');
  const { execFile } = require('child_process');
  const tmp = path.join(os.tmpdir(), 'yanjie-xlsx-' + Date.now());
  fs.mkdirSync(tmp, { recursive: true });
  const zipCopy = path.join(tmp, 'book.zip');
  fs.copyFileSync(filePath, zipCopy);
  const unzipDir = path.join(tmp, 'unzipped');
  await new Promise((resolve, reject) => {
    execFile(
      'powershell',
      ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zipCopy}' -DestinationPath '${unzipDir}' -Force`],
      { timeout: 30000 },
      (error) => (error ? reject(error) : resolve())
    );
  });
  const readIf = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
  const shared = readIf(path.join(unzipDir, 'xl', 'sharedStrings.xml'));
  const strings = [];
  const si = /<si>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = si.exec(shared)) !== null) {
    strings.push((m[1].match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join(''));
  }
  const sheet = readIf(path.join(unzipDir, 'xl', 'worksheets', 'sheet1.xml'));
  const cells = [];
  const cellRe = /<c[^>]*?(?:t="([^"]*)")?[^>]*>([\s\S]*?)<\/c>/g;
  while ((m = cellRe.exec(sheet)) !== null) {
    const type = m[1];
    const inner = m[2] || '';
    const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
    if (v == null) {
      const inline = (inner.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1];
      if (inline) cells.push(inline);
      continue;
    }
    if (type === 's') cells.push(strings[Number(v)] || '');
    else cells.push(v);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  return cells.join(' | ');
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  Menu.setApplicationMenu(null);
  configureSession();
  migrateDeepseekSecret();
  registerIpc();
  registerDeepseekIpc();
  createWindow();

  // 本地通道：只绑 127.0.0.1，给页签里的扩展用；失败不影响主流程
  try {
    accioBridge.setOwlFile(path.join(app.getPath('userData'), 'owl-settings.json'));
    const bridge = await accioBridge.start({});
    console.log('[accio-bridge] ' + JSON.stringify(bridge));
  } catch (error) {
    console.error('[accio-bridge] start failed:', error && error.message);
  }

  // 扩展必须挂在 webview 用的那个会话上（persist:yanjie），装完再让页面去加载。
  try {
    extensionState = await loadExtensions(session.fromPartition('persist:yanjie'));
    console.log(
      '[extensions] loaded ' +
        extensionState.loaded.length +
        (extensionState.failed.length ? ', failed ' + extensionState.failed.length : '')
    );
    if (extensionState.failed.length) console.log('[extensions] failures ' + JSON.stringify(extensionState.failed));
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('extensions:changed', extensionState.loaded);
    }
  } catch (error) {
    console.error('[extensions] load crashed:', error && error.message);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  saveWindowState();
});

process.on('uncaughtException', (error) => {
  console.error('[main] uncaught exception:', error);
});

process.on('unhandledRejection', (error) => {
  console.error('[main] unhandled rejection:', error);
});


