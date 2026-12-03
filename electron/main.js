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

const accioBridge = require('./accio-bridge');
const { parseImageTemplate } = require('./image-template');
const { accioChat, MiniSocket } = require('./accio-chat');
const accioProtocol = require('./accio-protocol');
const mcpRegister = require('./mcp-register');
const { buildPrompt: buildReviewPrompt, normalizeIssues } = require('./ai-review');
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
]);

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

// 冒烟/多开用：YANJIE_USER_DATA 指到独立目录，避免和正在运行的正式实例抢锁
const USER_DATA_DIR = process.env.YANJIE_USER_DATA || resolveUserDataDir();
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

// 导出同一个单据应该覆盖同名文件，而不是无限追加 (1)(2)(3)：
// 只有文件正被别的程序占用、写不进去时才退回到唯一文件名。
function targetFilePath(directory, name) {
  const file = path.join(directory, name);
  if (!fs.existsSync(file)) return file;
  try {
    fs.accessSync(file, fs.constants.W_OK);
    return file;
  } catch {
    return uniqueFilePath(directory, name);
  }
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

/* 导出目录：默认固定一个文件夹，导单据不再每次弹窗确认。
 * 目录写在 <userData>/export-settings.json，可在设置 →「导出目录」里改。 */
let exportDirectory = null;

function exportSettingsFile() {
  return path.join(app.getPath('userData'), 'export-settings.json');
}

function defaultExportDirectory() {
  return path.join(app.getPath('documents'), '言界单据');
}

function loadExportDirectory() {
  if (exportDirectory) return exportDirectory;
  try {
    const raw = JSON.parse(fs.readFileSync(exportSettingsFile(), 'utf8'));
    if (raw && typeof raw.dir === 'string' && raw.dir.trim()) exportDirectory = raw.dir;
  } catch {
    /* 没有配置文件就用默认目录 */
  }
  if (!exportDirectory) exportDirectory = defaultExportDirectory();
  return exportDirectory;
}

function setExportDirectory(dir) {
  const target = path.resolve(String(dir || ''));
  fs.mkdirSync(target, { recursive: true });
  exportDirectory = target;
  try {
    fs.writeFileSync(exportSettingsFile(), JSON.stringify({ dir: target }, null, 2), 'utf8');
  } catch {
    /* 记不住也不影响本次导出 */
  }
  return exportDirectory;
}

async function chooseQuoteExportDirectory(title) {
  const testDirectory = process.env.YANJIE_TEST_EXPORT_DIR;
  if (testDirectory) {
    const directory = path.resolve(testDirectory);
    fs.mkdirSync(directory, { recursive: true });
    return directory;
  }

  // 默认静默写固定目录；只有目录不可写时才退回系统选择框。
  try {
    const directory = loadExportDirectory();
    fs.mkdirSync(directory, { recursive: true });
    fs.accessSync(directory, fs.constants.W_OK);
    return directory;
  } catch (error) {
    console.error('[export] default directory unusable:', error && error.message);
  }

  const result = await dialog.showOpenDialog(mainWindow, {
    title,
    defaultPath: loadExportDirectory() || app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: '保存到此文件夹',
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return setExportDirectory(result.filePaths[0]);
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
      const filePath = targetFilePath(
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
    const filePath = targetFilePath(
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
    disconnected: Boolean(config.disconnected),
    fallback: Boolean(config.fallbackToDeepseek),
    connected: Boolean(key) && !config.disconnected,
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

function abortAllDeepseek() {
  for (const controller of deepseekRequests.values()) {
    try {
      controller.abort();
    } catch {
      /* 忽略 */
    }
  }
  deepseekRequests.clear();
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
    // 手动保存过设置就当作重新连接
    config.disconnected = false;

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

  // 断开 = 停连接，Key 仍留在本机；下次点「重新连接」即可，不用重新粘贴
  ipcMain.handle('deepseek:disconnect', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const config = readDeepseekConfig();
    writeDeepseekConfig({ ...config, disconnected: true });
    abortAllDeepseek();
    return { ...publicDeepseekConfig(), kept: true };
  });

  // 是否允许用 DeepSeek 兜底：默认关闭，避免在用户不知情时消耗他的额度
  ipcMain.handle('deepseek:set-fallback', (event, enabled) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const config = readDeepseekConfig();
    writeDeepseekConfig({ ...config, fallbackToDeepseek: enabled === true });
    return { ...publicDeepseekConfig() };
  });

  ipcMain.handle('deepseek:reconnect', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const config = readDeepseekConfig();
    writeDeepseekConfig({ ...config, disconnected: false });
    return { ...publicDeepseekConfig() };
  });

  // 真正删除 Key 才写空，必须显式调用
  ipcMain.handle('deepseek:forget', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const config = readDeepseekConfig();
    writeDeepseekConfig({ ...config, apiKey: '', disconnected: false });
    abortAllDeepseek();
    return { ...publicDeepseekConfig(), removed: true };
  });

  ipcMain.on('deepseek:abort', (event, requestId) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    const controller = deepseekRequests.get(asText(requestId));
    if (controller) controller.abort();
  });

  /* ---------------- Accio 默认引擎 ---------------- */

  // 引擎状态：Accio 网关连没连上、有没有推理路由，DeepSeek 有没有 Key
  ipcMain.handle('mcp:status', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const status = mcpRegister.status();
    return { ...status, scriptPath: path.join(USER_DATA_DIR, 'mcp', 'yanjie-mcp.js') };
  });

  ipcMain.handle('mcp:register', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    return ensureYanjieMcp();
  });

  ipcMain.handle('ai:engine', async (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const bridge = accioBridge.status();
    let inference = { available: false, route: '', reason: '网关未连通' };
    if (bridge.configured) {
      try {
        inference = await accioBridge.inferenceProbe(true);
      } catch (error) {
        inference = { available: false, route: '', reason: String((error && error.message) || error) };
      }
    }
    // 顺带把「对话通道」的绑定情况带出来：握手成功才有 connectionId + binding token
    let stream = { ready: false, hasBinding: false, connectionId: '' };
    if (bridge.configured) {
      try {
        const specInfo = await currentAccioSpec();
        accioChat.configure({
          endpoint: specInfo.endpoint,
          token: specInfo.auth,
          version: specInfo.appVersion,
          spec: specInfo.spec,
        });
        const state = await accioChat.open();
        stream = {
          ready: Boolean(state.ready),
          hasBinding: Boolean(state.hasBinding),
          connectionId: state.connectionId || '',
          spec: specInfo.spec
            ? { method: specInfo.spec.method, mode: specInfo.spec.mode, cached: Boolean(specInfo.spec.cached) }
            : null,
        };
      } catch (error) {
        stream = { ready: false, hasBinding: false, connectionId: '', reason: String((error && error.message) || error) };
      }
    }
    const mcpStatus = (() => {
      try {
        const status = mcpRegister.status();
        return { registered: status.registered, file: status.file || '' };
      } catch {
        return { registered: false, file: '' };
      }
    })();
    const config = readDeepseekConfig();
    return {
      mcp: mcpStatus,
      accio: {
        stream,
        configured: Boolean(bridge.configured),
        running: Boolean(bridge.running),
        reachable: Boolean(bridge.lastProbe?.reachable || inference.available),
        tools: bridge.lastProbe?.tools || 0,
        appVersion: bridge.lastProbe?.appVersion || '',
        // 对话通道握手成功即视为「可对话」：/chat 是回显接口，但 send-query 这条路是通的
        inference: Boolean(stream.ready && stream.hasBinding) || Boolean(inference.available),
        route: inference.available ? inference.route || '' : 'chat/send-query',
        reason: inference.reason || '',
      },
      deepseek: { hasKey: Boolean(decryptSecret(config.apiKey)), model: config.model || DEEPSEEK_MODELS[0] },
    };
  });

  // 非流式提问：Accio 有推理路由就用 Accio，否则用 DeepSeek
  ipcMain.handle('ai:ask', async (event, payload = {}) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const messages = sanitizeMessages(payload?.messages);
    if (!messages.length) return { ok: false, reason: '消息为空', engine: 'none' };
    try {
      const bridge = accioBridge.status();
      if (bridge.configured) {
        const last = [...messages].reverse().find((message) => message.role === 'user');
        const accio = await askAccio((last && last.content) || '', { conversationId: payload?.conversationId });
        if (accio.ok && String(accio.text || '').trim()) {
          return {
            ok: true,
            text: accio.text,
            engine: 'Accio',
            conversationId: accio.conversationId,
            usage: accio.usage || null,
            credit: accio.credit || null,
          };
        }
        if (accio.error && !/超时/.test(accio.error)) {
          // 网关在但这次没成，说明原因，别吞掉
          return { ok: false, engine: 'none', code: 'ACCIO_TURN_FAILED', reason: accio.error };
        }
      }
      const config = readDeepseekConfig();
      if (!config.fallbackToDeepseek) {
        return {
          ok: false,
          code: 'NO_ACCIO_INFERENCE',
          engine: 'none',
          reason: 'Accio 对话通道没有返回结果。如果允许自费使用 DeepSeek，请在设置里打开「允许 DeepSeek 兜底」。',
        };
      }
      const apiKey = config.disconnected ? '' : decryptSecret(config.apiKey);
      if (config.disconnected) {
        return { ok: false, reason: '已断开 DeepSeek 连接（Key 仍保存在本机，可点「重新连接」）', engine: 'none' };
      }
      if (!apiKey) return { ok: false, reason: '已允许 DeepSeek 兜底，但本机还没保存 Key', engine: 'none' };
      const text = await callDeepseekText(messages, { maxTokens: Number(payload?.maxTokens) || 2048 });
      return { ok: true, text, engine: 'DeepSeek' };
    } catch (error) {
      return { ok: false, reason: String((error && error.message) || error), engine: 'none' };
    }
  });

  // 检查单据：本地规则已在渲染进程跑过，这里只做 AI 复核
  ipcMain.handle('ai:check', async (event, payload = {}) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const messages = buildReviewPrompt(payload);
    try {
      const bridge = accioBridge.status();
      if (bridge.configured) {
        const last = [...messages].reverse().find((message) => message.role === 'user');
        const accio = await askAccio((last && last.content) || '', { conversationId: payload?.conversationId });
        if (accio.ok && String(accio.text || '').trim()) {
          return {
            ok: true,
            engine: 'Accio',
            conversationId: accio.conversationId,
            credit: accio.credit || null,
            usage: accio.usage || null,
            issues: normalizeIssues(accio.text),
          };
        }
        if (accio.error && !/超时/.test(accio.error)) {
          return { ok: false, engine: 'none', reason: accio.error };
        }
      }
      const config = readDeepseekConfig();
      if (!config.fallbackToDeepseek) {
        return {
          ok: false,
          engine: 'none',
          reason: 'Accio 通道不提供推理，AI 复核未执行（可在设置里允许 DeepSeek 兜底）',
        };
      }
      const apiKey = decryptSecret(config.apiKey);
      if (!apiKey) {
        return { ok: false, engine: 'none', reason: '已允许 DeepSeek 兜底，但本机还没保存 Key' };
      }
      const text = await callDeepseekText(messages, { maxTokens: 1200, temperature: 0.2 });
      return { ok: true, engine: 'DeepSeek', issues: normalizeIssues(text) };
    } catch (error) {
      return { ok: false, engine: 'none', reason: String((error && error.message) || error) };
    }
  });
}

/* 把随包的 MCP 脚本释放到用户数据目录，并自动登记到 Accio；
   换机器 / 换账号 / Accio 升级后都会在启动时重跑一次，缺了就补、路径变了就更新 */
function isEphemeralPath(target) {
  const value = String(target || '').toLowerCase();
  if (!value) return false;
  const temp = String(os.tmpdir() || '').toLowerCase();
  if (temp && value.startsWith(temp)) return true;
  return value.includes('\\dist\\win-unpacked\\') || value.includes('/dist/win-unpacked/');
}

function ensureYanjieMcp() {
  try {
    const source = path.join(__dirname, 'yanjie-mcp.js');
    const dir = path.join(USER_DATA_DIR, 'mcp');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'yanjie-mcp.js');
    fs.copyFileSync(source, target);
    const result = mcpRegister.ensure({
      scriptPath: target,
      command: process.execPath,
      environment: { ELECTRON_RUN_AS_NODE: '1' },
      // dist\win-unpacked 与便携版解压目录都是临时的，不能拿它们覆盖用户已有的登记
      ephemeral: isEphemeralPath(process.execPath),
    });
    console.log('[mcp] 言界 MCP 登记：', JSON.stringify({ ok: result.ok, changed: result.changed, file: result.file }));
    return { ...result, scriptPath: target };
  } catch (error) {
    console.warn('[mcp] 自动登记失败：', (error && error.message) || error);
    return { ok: false, changed: false, reason: String((error && error.message) || error) };
  }
}

/* 取当前可用的帧配置：指纹没变用缓存，变了或强制时跑探针矩阵重新认 */
async function currentAccioSpec(force = false) {
  const endpoint = await accioBridge.gatewayEndpoint();
  const auth = await accioBridge.authHeader();
  const appVersion = (accioBridge.status().lastProbe || {}).appVersion || '';
  const spec = await accioProtocol.ensureProfile({
    userDataDir: USER_DATA_DIR,
    connect: (url, headers) => new MiniSocket(url, headers),
    endpoint,
    authHeader: auth,
    appVersion,
    force,
  });
  return { spec, endpoint, auth, appVersion };
}

/* 走 Accio 自己那条对话通道（WS 握手拿绑定令牌 → /chat/send-query → 观察会话流）
   注意：每次都是一次完整 agent 运行，扣 Accio 积分 */
async function askAccio(question, options = {}) {
  try {
    const first = await currentAccioSpec();
    accioChat.configure({
      endpoint: first.endpoint,
      token: first.auth,
      version: first.appVersion,
      spec: first.spec,
    });
    const question2 = question;
    const context = options.conversationId || accioChat.status().conversationId || '';
    let out = await accioChat.ask({ question: question2, conversationId: context });
    // 握手类失败说明帧结构可能变了：强制重探一次再试
    if (!out.ok && /握手|STREAM_BINDING|WebSocket 被拒绝|超时/.test(String(out.error || ''))) {
      const retry = await currentAccioSpec(true);
      accioChat.configure({
        endpoint: retry.endpoint,
        token: retry.auth,
        version: retry.appVersion,
        spec: retry.spec,
      });
      out = await accioChat.ask({ question: question2, conversationId: context });
    }
    return out;
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  }
}

/* 非流式补全，给「检查单据」和 Accio 兜底用 */
async function callDeepseekText(messages, options = {}) {
  const config = readDeepseekConfig();
  const apiKey = decryptSecret(config.apiKey);
  if (!apiKey) throw new Error('未配置 DeepSeek API Key');
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const response = await net.fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: pickModel(config.model, DEEPSEEK_MODELS[0]),
      messages,
      temperature: Number.isFinite(Number(options.temperature)) ? Number(options.temperature) : 0.3,
      max_tokens: Math.min(4096, Math.max(256, Number(options.maxTokens) || 1200)),
      stream: false,
    }),
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(describeDeepseekError(response.status, body));
  }
  const data = await response.json().catch(() => null);
  const text = data?.choices?.[0]?.message?.content || '';
  if (!String(text).trim()) throw new Error('DeepSeek 返回空内容');
  return String(text);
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

  /* 草稿镜像：渲染进程存在 localStorage，外部 MCP / 脚本读不到；
     这里同步落一份 JSON，让「言界 MCP」这类外部通道能拿到同一份数据 */
  ipcMain.handle('draft:sync', (event, payload = {}) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const kind = String(payload.kind || '').replace(/[^a-z0-9_-]/gi, '');
    if (!kind) return { ok: false, message: '缺少单据类型' };
    const dir = path.join(USER_DATA_DIR, 'drafts');
    try {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${kind}.json`);
      fs.writeFileSync(
        file,
        JSON.stringify({ kind, savedAt: new Date().toISOString(), data: payload.data || {} }, null, 2),
        'utf8'
      );
      return { ok: true, file };
    } catch (error) {
      return { ok: false, message: String((error && error.message) || error) };
    }
  });

  ipcMain.handle('template:parse', async (_event, filePath) => {
    try {
      if (!filePath || !fs.existsSync(filePath)) return { ok: false, message: '文件不存在' };
      const ext = path.extname(filePath).toLowerCase();
      const name = path.basename(filePath, ext);
      // 图片走「图生模板」：拆版式 + OCR 猜字段，不抽纯文本
      if (['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif'].includes(ext)) {
        return await parseImageTemplate(filePath);
      }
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

  ipcMain.handle('accio:status', () => accioBridge.status());

  ipcMain.handle('accio:configure', async (_event, patch) => {
    const result = await accioBridge.configure(patch || {});
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('accio:changed', result);
    }
    return result;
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

  ipcMain.handle('pack:save', async (_event, payload) => {
    try {
      const name = String((payload && payload.name) || '言界模板包.json').replace(/[\\/:*?"<>|]/g, '_');
      const dir = loadExportDirectory();
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, name);
      fs.writeFileSync(file, String((payload && payload.text) || ''), 'utf8');
      return { ok: true, path: file };
    } catch (error) {
      return { ok: false, message: String((error && error.message) || error) };
    }
  });

  ipcMain.handle('pack:open', async () => {
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      title: '选择言界模板包',
      filters: [{ name: '言界模板包', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true };
    try {
      const text = fs.readFileSync(result.filePaths[0], 'utf8');
      return { ok: true, text, path: result.filePaths[0] };
    } catch (error) {
      return { ok: false, message: String((error && error.message) || error) };
    }
  });

  ipcMain.handle('export:dir:get', () => {
    const dir = loadExportDirectory();
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      /* 目录暂时不可写也不阻塞设置页展示 */
    }
    return { dir };
  });

  ipcMain.handle('export:dir:choose', async () => {
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      title: '选择单据导出文件夹',
      defaultPath: loadExportDirectory(),
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '使用此文件夹',
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true, dir: loadExportDirectory() };
    try {
      return { dir: setExportDirectory(result.filePaths[0]) };
    } catch (error) {
      return { dir: loadExportDirectory(), message: String((error && error.message) || error) };
    }
  });

  ipcMain.handle('export:dir:open', async () => {
    const dir = loadExportDirectory();
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      /* 交给 openPath 报错 */
    }
    const error = await shell.openPath(dir);
    return { ok: !error, path: dir, message: error || '' };
  });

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
      const next = ['quote', 'chat', 'time', 'currency', 'translate'];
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
      api.setNavOrder(['translate', 'currency', 'time', 'chat', 'quote']);
      return { ok: api.stats().navOrder[0] === 'translate', order: api.stats().navOrder };
    })()`
  );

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
         // 这一条只验定金/余款和大写金额；用 FOB 把运费/保险这两项排除在外，
         // 免得上一轮草稿里的 CIF 费用把总额带偏
         tradeTerm: 'FOB',
         freight: 0,
         insurance: 0,
         insuranceMode: 'manual',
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
          text.indexOf('30% · $432.00') >= 0 &&
          text.indexOf('70% · $1,008.00') >= 0 &&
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
      // 导出这一条自带完整数据，不依赖上一条用例留下的结算方式与费用
      window.PIApp.setData({
        buyer: 'Al Noor Trading LLC',
        portDestination: 'Lagos, Nigeria',
        tradeTerm: 'CIF',
        freight: 2500,
        insurance: 120,
        insuranceMode: 'manual',
      });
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
      // 翻译接口不可达时（内网 / 代理网关限制），界面必须明确标出「N 处未翻译」。
      // 断言因此接受两种合格结果：全翻干净，或者残留被显式提示——不允许静默输出中英混排。
      const hint = (document.getElementById('quoteI18nHint') || {}).textContent || '';
      const flagged = residue.length > 0 && /未翻译/.test(hint);
      return {
        ok: residue.length === 0 ? /[\\u4e00-\\u9fff]/.test(text) === false : flagged,
        machineSize: window.QuoteI18n.machineSize(), entries: window.QuoteI18n.machineEntries(),
        residue: residue,
        flagged: flagged,
        hint: hint,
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

  // 真实 PI 的 xlsx 能被当成模板投喂（字段识别 + 文本抽取）
  {
    const sample = path.join(__dirname, '..', 'assets', 'templates', 'sample-pi-isuzu.xlsx');
    try {
      const parsed = await win.webContents.executeJavaScript(
        `window.desktop.parseTemplateFile(${JSON.stringify(sample)})`
      );
      const fields = (parsed && parsed.fields) || {};
      assertions.push({
        name: 'tpl-parse-xlsx',
        ok: Boolean(parsed && parsed.ok && parsed.chars > 200),
        value: { chars: parsed && parsed.chars, fields: Object.keys(fields) },
      });
      console.log('[smoke] check tpl-parse-xlsx: ' + JSON.stringify({ ok: parsed && parsed.ok, chars: parsed && parsed.chars }));
    } catch (error) {
      assertions.push({ name: 'tpl-parse-xlsx', ok: false, error: String(error && error.message) });
    }
  }

  // 图生模板：一张单据照片 → 版式块 + 字段绑定 → 能真的铺到纸面上
  {
    // 样张随包放在 assets 里，asar 内的路径 PowerShell 读不到（OCR 会空），先落到临时目录
    const sampleSource = path.join(__dirname, '..', 'assets', 'templates', 'sample-quotation.png');
    const sample = path.join(os.tmpdir(), 'yanjie-smoke-quotation.png');
    try {
      fs.copyFileSync(sampleSource, sample);
    } catch (error) {
      console.error('[smoke] 复制样张失败:', error.message);
    }
    try {
      const parsed = await parseImageTemplate(sample);
      assertions.push({
        name: 'tpl-parse-image',
        ok: Boolean(parsed && parsed.ok && (parsed.blocks || []).length >= 15),
        value: {
          blocks: parsed && parsed.blocks ? parsed.blocks.length : 0,
          recognised: parsed && parsed.recognised,
          ocrWords: parsed && parsed.ocr,
          size: parsed && parsed.width ? `${parsed.width}x${parsed.height}` : '',
        },
      });
      console.log(
        '[smoke] check tpl-parse-image: ' +
          JSON.stringify({ ok: parsed && parsed.ok, blocks: parsed && parsed.blocks && parsed.blocks.length })
      );

      if (parsed && parsed.ok) {
        const smallBlocks = (parsed.blocks || [])
          .filter((block) => block.label || block.field)
          .slice(0, 6)
          .map((block, index) => ({ ...block, field: index === 0 ? 'docNo' : '' }));
        const imageDataUrl = `data:image/png;base64,${fs.readFileSync(sample).toString('base64')}`;
        const payload = {
          name: '图片样张',
          layout: {
            image: imageDataUrl,
            width: parsed.width,
            height: parsed.height,
            accent: parsed.accent || '#ffffff',
            blocks: smallBlocks,
            hash: 'smoke-image-sample',
          },
        };
        const check = await win.webContents.executeJavaScript(
          `(function () {
            const lib = window.YanJieTemplates;
            const payload = ${JSON.stringify(payload)};
            const before = lib.activeFor('quote');
            const id = lib.addImageTemplate(payload);
            lib.setActive('quote', id);
            window.YanJieImageTpl.paint('quote');
            const paper = document.getElementById('quotePaper');
            const stage = paper.querySelector('.imgtpl-stage');
            const bound = paper.querySelector('.imgtpl-block');
            const text = bound ? bound.textContent.trim() : '';
            const quoteNo = (document.getElementById('quoteNo') || {}).value || '';
            window.__YJ_IMGTPL_ID__ = id;
            lib.removeTemplate(id);
            delete window.__YJ_IMGTPL_ID__;
            lib.setActive('quote', before);
            window.YanJieImageTpl.paint('quote');
            const cleared = !document.querySelector('.quote-paper .imgtpl-stage');
            return {
              ok: Boolean(stage && bound && text && text === quoteNo && cleared),
              blocks: document.querySelectorAll('.imgtpl-block').length,
              boundText: text,
              quoteNo: quoteNo,
              cleared: cleared,
            };
          })()`
        );
        assertions.push({ name: 'imgtpl-render', ok: Boolean(check && check.ok), value: check });
        console.log('[smoke] check imgtpl-render: ' + JSON.stringify(check));

        // 把图片模板真正铺到纸面上截一张图，作为验收证据
        try {
          await win.webContents.executeJavaScript(
            `(function () {
              const lib = window.YanJieTemplates;
              if (window.PIApp && window.PIApp.setTab) window.PIApp.setTab('quote');
              const id = lib.addImageTemplate(${JSON.stringify(payload)});
              lib.setActive('quote', id);
              window.YanJieImageTpl.paint('quote');
              return true;
            })()`
          );
          await delay(400);
          const shot = await win.webContents.capturePage();
          fs.writeFileSync(path.join(SMOKE_DIR, 'imgtpl-quote.png'), shot.toPNG());
          await win.webContents.executeJavaScript(
            `(function () {
              const lib = window.YanJieTemplates;
              lib.removeTemplate(lib.activeFor('quote'));
              lib.setActive('quote', 'classic');
              window.YanJieImageTpl.paint('quote');
              return true;
            })()`
          );
          console.log('[smoke] imgtpl screenshot written');
        } catch (error) {
          console.error('[smoke] imgtpl screenshot failed:', error.message);
        }
      }
    } catch (error) {
      assertions.push({ name: 'tpl-parse-image', ok: false, error: String(error && error.message) });
      console.error('[smoke] tpl-parse-image failed:', error.message);
    }
  }

  // LOGO 必须出现在报价单 / PI / 出口单据抬头
  await runCheck(
    'brand-logo',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const lib = window.YanJieLogos;
      if (!lib) return { ok: false, error: 'no logo module' };
      window.__YJ_TEST__.activate('quote');
      window.PIApp.setTab('quote');
      await wait(250);
      const quote = document.querySelector('#quotePaper .paper-logo');
      window.PIApp.setTab('pi');
      await wait(250);
      const pi = document.querySelector('#piPaper .paper-logo');
      window.PIApp.setTab('doc');
      await wait(250);
      const doc = document.querySelector('#docPaper .paper-logo');
      return { ok: Boolean(quote && pi && doc), quote: Boolean(quote), pi: Boolean(pi), doc: Boolean(doc), id: lib.activeId() };
    })()`
  );

  // 模板包必须能落盘（同事之间互传用）
  {
    const packName = 'smoke-template-pack.json';
    try {
      const res = await win.webContents.executeJavaScript(
        `window.desktop.savePack({ name: ${JSON.stringify(packName)}, text: JSON.stringify({ app: 'YanJieDesk', kind: 'template-pack', version: 1, templates: [] }) })`
      );
      let ok = false;
      let size = 0;
      if (res && res.ok && res.path) {
        ok = fs.existsSync(res.path);
        size = ok ? fs.statSync(res.path).size : 0;
        if (ok) fs.unlinkSync(res.path);
      }
      assertions.push({ name: 'tpl-pack-save', ok: Boolean(ok && size > 20), value: { path: res && res.path, size } });
      console.log('[smoke] check tpl-pack-save: ' + JSON.stringify({ ok, size }));
    } catch (error) {
      assertions.push({ name: 'tpl-pack-save', ok: false, error: String(error && error.message) });
    }
  }

  // 预览缩放：按钮 + Ctrl 滚轮 + 快捷键都要能改纸张 zoom，并记住比例
  await runCheck(
    'preview-zoom',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      window.__YJ_TEST__.activate('quote');
      window.PIApp.setTab('quote');
      try { window.localStorage.removeItem('yanjie:preview:zoom'); } catch (e) {}
      await wait(300);

      const pane = document.querySelector('[data-quote-pane="quote"]');
      const plus = pane.querySelector('[data-zoom="in"]');
      const minus = pane.querySelector('[data-zoom="out"]');
      const labelFor = function () { return pane.querySelector('[id^="previewZoomLabel"]').textContent; };
      const paperZoom = function () { var p = pane.querySelector('.quote-paper'); return p ? p.style.zoom : ''; };

      if (!plus || !minus) return { ok: false, error: 'no zoom buttons' };
      plus.click();
      await wait(150);
      const afterPlus = { zoom: paperZoom(), label: labelFor() };
      plus.click();
      await wait(150);
      const afterTwo = paperZoom();
      minus.click();
      minus.click();
      await wait(150);
      const afterReset = { zoom: paperZoom(), label: labelFor() };

      // Ctrl + 滚轮（走 document 捕获监听）
      const area = pane.querySelector('.quote-paper-scroll');
      const rect = area.getBoundingClientRect();
      const wheel = new WheelEvent('wheel', {
        deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true,
        clientX: Math.round(rect.x + rect.width / 2), clientY: Math.round(rect.y + rect.height / 2),
      });
      area.dispatchEvent(wheel);
      await wait(150);
      const afterWheel = { zoom: paperZoom(), label: labelFor(), saved: window.localStorage.getItem('yanjie:preview:zoom') || '' };

      try { window.localStorage.removeItem('yanjie:preview:zoom'); } catch (e) {}
      var paper = pane.querySelector('.quote-paper');
      if (paper) paper.style.zoom = '';

      return {
        ok:
          afterPlus.zoom === '1.1' && afterPlus.label === '110%' &&
          afterTwo === '1.2' && afterReset.zoom === '' && afterReset.label === '100%' &&
          afterWheel.zoom === '1.1' && afterWheel.saved === '1.10',
        afterPlus: afterPlus,
        afterTwo: afterTwo,
        afterReset: afterReset,
        afterWheel: afterWheel,
      };
    })()`
  );

  // 银行信息粘贴解析：万驰农商行 + 摩根大通香港两段真实资料都要能拆对
  await runCheck(
    'bank-paste-parse',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      window.__YJ_TEST__.openSettings();
      await wait(500);
      const read = function () {
        return {
          beneficiary: document.getElementById('settingsBankBeneficiary').value,
          bankName: document.getElementById('settingsBankName').value,
          accountNo: document.getElementById('settingsBankAccount').value,
          swift: document.getElementById('settingsBankSwift').value,
          bankAddress: document.getElementById('settingsBankAddress').value,
        };
      };
      const before = read();
      const rc = [
        'Beneficiary Number:6812000011808',
        'Beneficiary Name:Shandong Wanchi Group Co., Ltd.',
        'Bank Name:Shanghai Rural Commercial Bank Co., Ltd.',
        'SWIFT/BIC Code:SHRCCNSHXXX',
        'Bank Address:No. 70, ZHONGSHAN Road(East-2), Huangpu District, Shanghai, China',
        'Country/Region:China',
      ].join('\\n');
      const jp = [
        'SWIFT/BIC Code: CHASHKHH (CHASHKHHXXX * If 11 characters are required)',
        'Account Number: 63007971917',
        'Account Name:Shandong Wanchi Group Co., Ltd.',
        'Bank Name: JPMorgan Chase Bank N.A., Hong Kong Branch',
        'Bank Address: 18/F, 20/F, 22-29/F, CHATER HOUSE, 8 CONNAUGHT ROAD CENTRAL, HONG KONG',
        'Country/Region: Hong Kong',
        'Type of Account: Business Account',
        'Bank Code: 007',
        'Branch Code: 863* If paying from Hong Kong banks',
      ].join('\\n');

      const paste = document.getElementById('bankPaste');
      const btn = document.getElementById('bankParse');
      paste.value = rc;
      btn.click();
      await wait(200);
      const a = read();
      paste.value = jp;
      btn.click();
      await wait(200);
      const b = read();

      const okA = a.accountNo === '6812000011808'
        && a.beneficiary.indexOf('Shandong Wanchi Group') === 0
        && a.bankName.indexOf('Shanghai Rural Commercial') === 0
        && a.swift === 'SHRCCNSHXXX'
        && a.bankAddress.indexOf('ZHONGSHAN') >= 0;
      const okB = b.accountNo === '63007971917'
        && b.beneficiary.indexOf('Shandong Wanchi Group') === 0
        && b.bankName.indexOf('JPMorgan') === 0
        && b.swift === 'CHASHKHH'
        && b.bankAddress.indexOf('CHATER HOUSE') >= 0;

      // 保存后收款账户可选：关掉开关，PI 上就不该再有银行块
      const showBox = document.getElementById('settingsBankShow');
      showBox.checked = false;
      document.getElementById('settingsSaveSeller').click();
      await wait(400);
      window.PIApp.setTab('pi');
      await wait(300);
      const paperText = function () { return (document.getElementById('piPaper') || {}).textContent || ''; };
      const hiddenOnOff = paperText().indexOf('CHASHKHH') < 0;
      showBox.checked = true;
      document.getElementById('settingsSaveSeller').click();
      await wait(400);
      window.PIApp.setTab('pi');
      await wait(300);
      const shownOnOn = paperText().indexOf('CHASHKHH') >= 0 && paperText().split('Beneficiary').length <= 2;
      window.__YJ_TEST__.closeSettings();

      // 还原测试前填的内容
      const set = function (id, value) { const el = document.getElementById(id); if (el) el.value = value || ''; };
      set('settingsBankBeneficiary', before.beneficiary);
      set('settingsBankName', before.bankName);
      set('settingsBankAccount', before.accountNo);
      set('settingsBankSwift', before.swift);
      set('settingsBankAddress', before.bankAddress);

      return { ok: okA && okB && hiddenOnOff && shownOnOn, rc: a, jp: b, hiddenOnOff: hiddenOnOff, shownOnOn: shownOnOn };
    })()`
  );

  // 导出目录必须默认就绪：设置页读得到、目录真实存在，导出不再依赖弹窗。
  await runCheck(
    'export-default-dir',
    `(async function () {
      const info = await window.desktop.getExportDir();
      const dir = (info && info.dir) || '';
      window.__YJ_TEST__.openSettings();
      await new Promise(function (r) { setTimeout(r, 500); });
      const field = document.getElementById('settingsExportDir');
      const shown = field ? field.value : '';
      const rowVisible = Boolean(field && field.offsetParent !== null);
      window.__YJ_TEST__.closeSettings();
      return { ok: Boolean(dir) && rowVisible && shown === dir, dir: dir, shown: shown, rowVisible: rowVisible };
    })()`
  );
  {
    const record = assertions[assertions.length - 1];
    const value = record.value || {};
    let exists = false;
    try {
      exists = fs.statSync(value.dir).isDirectory();
    } catch {
      exists = false;
    }
    assertions.push({ name: 'export-dir-exists', ok: Boolean(exists), value: { dir: value.dir, exists } });
    console.log('[smoke] check export-dir-exists: ' + JSON.stringify({ dir: value.dir, exists }));
  }

  // 出口单据（POCIB 口径）：8 种出口方单据都要能按同一份 PI 数据出图。
  await runCheck(
    'export-docs-render',
    `(async function () {
      const api = window.__YJ_TEST__;
      api.activate('quote');
      window.PIApp.setData({
        buyer: 'SMOKE BUYER LTD',
        buyerAddress: '12 Marina Road, Lagos, Nigeria',
        buyerContact: 'ADE',
        buyerPhone: '+234 801 000 0000',
        buyerEmail: 'buyer@example.com',
        piNo: 'PI-SMOKE-0001',
        date: '2026-12-02',
        tradeTerm: 'CIF',
        currency: 'USD',
        portLoading: 'Qingdao, China',
        portDestination: 'Lagos, Nigeria',
        payment: '30% T/T deposit, balance before shipment',
        delivery: 'Within 30 days after deposit',
        packages: 4,
        grossWeight: 12000,
        volume: 28,
        freight: 2500,
        insurance: 110,
        items: [{ description: 'Hot-rolled Steel Plate Q235B', spec: '3.0mm x 1500mm', hsCode: '7208.51', qty: 20, unit: '吨', unitPrice: 520 }],
      });
      window.PIApp.setTab('doc');
      await new Promise(function (r) { setTimeout(r, 600); });

      const expect = {
        ci: 'COMMERCIAL INVOICE',
        pl: 'PACKING LIST',
        sc: 'SALES CONTRACT',
        sa: 'SHIPPING ADVICE',
        draft: 'BILL OF EXCHANGE',
      };
      const chips = document.querySelectorAll('#docChips [data-doc-id]');
      const results = {};
      let allOk = chips.length === 5;
      for (const id of Object.keys(expect)) {
        const ok = window.DocApp.setDoc(id);
        await new Promise(function (r) { setTimeout(r, 60); });
        const text = (document.getElementById('docPaper') || {}).innerText || '';
        const hit = text.indexOf(expect[id]) >= 0 && text.indexOf('SMOKE BUYER LTD') >= 0;
        results[id] = hit;
        if (!ok || !hit) allOk = false;
      }
      const text = (document.getElementById('docPaper') || {}).innerText || '';
      const computed = window.PIApp.getComputed();
      const expected = Number(computed.total).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const totalOk = text.indexOf(expected) >= 0;
      const brief = window.DocApp.briefText();
      const briefOk = brief.indexOf('SHIPPER:') >= 0 && brief.indexOf('GOODS:') >= 0 && brief.indexOf('TOTAL:') >= 0 && brief.indexOf('PACKAGES:') >= 0;
      return {
        ok: allOk && chips.length === 5 && totalOk && briefOk,
        chips: chips.length,
        results: results,
        total: totalOk,
        expected: expected,
        briefOk: briefOk,
      };
    })()`
  );

  {
    const docDir = path.join(SMOKE_DIR, 'doc-exports');
    const previousDir = process.env.YANJIE_TEST_EXPORT_DIR;
    process.env.YANJIE_TEST_EXPORT_DIR = docDir;
    try {
      await win.webContents.executeJavaScript('window.DocApp.setDoc("ci")');
      await delay(300);
      const exported = await win.webContents.executeJavaScript('window.DocApp.exportPdf()');
      await delay(600);
      let files = [];
      try {
        files = fs.readdirSync(docDir).filter((name) => /\.pdf$/i.test(name));
      } catch {
        files = [];
      }
      const pdfOk = files.length > 0 && fs.statSync(path.join(docDir, files[0])).size > 4000;
      assertions.push({
        name: 'export-docs-pdf',
        ok: Boolean(exported && pdfOk),
        value: { exported, files: files.slice(0, 3), size: pdfOk ? fs.statSync(path.join(docDir, files[0])).size : 0 },
      });
      console.log('[smoke] check export-docs-pdf: ' + JSON.stringify({ exported, files: files.slice(0, 3) }));
    } catch (error) {
      assertions.push({ name: 'export-docs-pdf', ok: false, error: String(error && error.message) });
    } finally {
      if (previousDir === undefined) delete process.env.YANJIE_TEST_EXPORT_DIR;
      else process.env.YANJIE_TEST_EXPORT_DIR = previousDir;
    }
  }

  // 换模板不能丢数据
  await runCheck(
    'export-docs-template',
    `(async function () {
      window.PIApp.setTab('doc');
      window.DocApp.setDoc('ci');
      await new Promise(function (r) { setTimeout(r, 120); });
      const before = (document.getElementById('docPaper') || {}).innerText || '';
      window.YanJieTemplates.setActive('doc', 'ocean');
      window.DocApp.render();
      await new Promise(function (r) { setTimeout(r, 120); });
      const paper = document.getElementById('docPaper');
      const after = (paper || {}).innerText || '';
      const tpl = paper ? paper.getAttribute('data-tpl') : null;
      window.YanJieTemplates.setActive('doc', 'classic');
      window.DocApp.render();
      return {
        ok: tpl === 'ocean' && before.length > 200 && after.indexOf('SMOKE BUYER LTD') >= 0 && after.indexOf('COMMERCIAL INVOICE') >= 0,
        tpl: tpl,
      };
    })()`
  );

  // 单据链：后面的单据默认继承前面已填的字段，手工改过的固定，重新生成回到继承值。
  await win.webContents.executeJavaScript(
    `(function () {
      window.PIApp.setTab('doc');
      window.PIApp.setData({ buyer: 'SMOKE BUYER LTD', piNo: 'PI-SMOKE-0001', date: '2026-12-02' });
    })()`
  );
  await delay(400);
  await runCheck(
    'export-docs-chain',
    `(async function () {
      const app = window.DocApp;
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      app.setDoc('sc');
      await wait(80);
      app.setField('sc', 'contractNo', 'SC-CHAIN-001');
      app.setDoc('ci');
      await wait(80);
      const inherited = app.getEffective().contractNo;
      const inheritedSource = app.getSource('contractNo');

      app.setField('ci', 'contractNo', 'CI-OVERRIDE-9');
      const manualValue = app.getEffective().contractNo;
      const manualSource = app.getSource('contractNo');

      app.setDoc('sc');
      await wait(60);
      app.setField('sc', 'contractNo', 'SC-CHAIN-002');
      app.setDoc('ci');
      await wait(60);
      const keepOverride = app.getEffective().contractNo;

      app.regenerate('ci');
      await wait(80);
      const regenerated = app.getEffective().contractNo;
      const regenSource = app.getSource('contractNo');

      // 还原，别把测试数据留在用户目录
      app.setDoc('sc');
      app.regenerate('sc');
      await wait(60);
      return {
        ok:
          inherited === 'SC-CHAIN-001' &&
          inheritedSource === '商业合同' &&
          manualValue === 'CI-OVERRIDE-9' &&
          manualSource === 'manual' &&
          keepOverride === 'CI-OVERRIDE-9' &&
          regenerated === 'SC-CHAIN-002' &&
          regenSource === '商业合同',
        inherited: inherited,
        inheritedSource: inheritedSource,
        manualValue: manualValue,
        manualSource: manualSource,
        keepOverride: keepOverride,
        regenerated: regenerated,
        regenSource: regenSource,
      };
    })()`
  );

  // 印章：默认盖上万驰公章，切换后单据签字处的图要跟着换
  await runCheck(
    'seal-active',
    `(async function () {
      const seals = window.YanJieSeals;
      if (!seals) return { ok: false, error: 'no seal module' };
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const activeId = seals.activeId();
      const html = seals.html();

      window.PIApp.setTab('pi');
      await wait(300);
      const piSeal = document.querySelector('#piPaper .paper-seal');

      window.PIApp.setTab('doc');
      await wait(300);
      const docSeal = document.querySelector('#docPaper .paper-seal');

      window.__YJ_TEST__.activate('quote');
      window.PIApp.setTab('quote');
      await wait(300);
      const quoteSeal = document.querySelector('#quotePaper .paper-seal');

      // 换一枚临时章，确认预览跟着换
      const tiny = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const added = seals.add({ name: 'SMOKE SEAL', data: tiny });
      if (added) seals.setActive(added.id);
      window.DocApp.render();
      await wait(250);
      const switched = document.querySelector('#docPaper .paper-seal');
      const switchedSrc = switched ? switched.getAttribute('src') : '';
      const switchOk = switchedSrc === tiny;

      // 还原
      if (added) {
        seals.setActive('wanchi');
        seals.remove(added.id);
      }
      window.DocApp.render();

      return {
        ok: Boolean(activeId) && html.indexOf('data:image') >= 0 && Boolean(piSeal) && Boolean(docSeal) && Boolean(quoteSeal) && switchOk,
        activeId: activeId,
        pi: Boolean(piSeal),
        doc: Boolean(docSeal),
        quote: Boolean(quoteSeal),
        switchOk: switchOk,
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

  // 模板弹窗必须能被真实鼠标点开、点关。element.click() 会绕过命中测试，
  // 之前 ✕ 与「添加模板」点了没反应就是这样漏掉的，这里改用 sendInputEvent 打真实坐标。
  try {
    const tplClick = async (selector) => {
      const rect = await win.webContents.executeJavaScript(
        `(function () {
          var el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return null;
          var r = el.getBoundingClientRect();
          if (!r.width || !r.height) return { missing: true };
          var cx = Math.round(r.x + r.width / 2);
          var cy = Math.round(r.y + r.height / 2);
          var top = document.elementFromPoint(cx, cy);
          return {
            x: cx, y: cy,
            hit: Boolean(top && (top === el || el.contains(top))),
            top: top ? (top.id || String(top.className)) : '',
          };
        })()`
      );
      if (!rect || rect.missing || !rect.hit) return { ok: false, rect };
      win.webContents.sendInputEvent({ type: 'mouseMove', x: rect.x, y: rect.y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      await delay(550);
      return { ok: true, rect };
    };
    const tplOpen = () =>
      win.webContents.executeJavaScript(
        `(function () {
          var modal = document.getElementById('tplModal');
          var add = document.getElementById('tplAddModal');
          return {
            open: modal ? !modal.hidden : null,
            add: add ? !add.hidden : null,
            cards: document.querySelectorAll('#tplGrid .tpl-card').length,
          };
        })()`
      );

    await win.webContents.executeJavaScript(
      `(function () {
        window.__YJ_TEST__.activate('quote');
        var tab = document.querySelector('[data-quote-tab="pi"]');
        if (tab) tab.click();
      })()`
    );
    await delay(700);

    const open1 = await tplClick('#piTplChange');
    const s1 = await tplOpen();
    const close1 = await tplClick('#tplClose');
    const s2 = await tplOpen();
    const open2 = await tplClick('#piTplAdd');
    const s3 = await tplOpen();
    const close2 = await tplClick('#tplAddClose');
    const s4 = await tplOpen();

    assertions.push({
      name: 'tpl-realclick',
      ok: Boolean(
        open1.ok && s1.open && s1.cards >= 4 &&
        close1.ok && s2.open === false &&
        open2.ok && s3.add === true &&
        close2.ok && s4.add === false
      ),
      value: { open1, s1, close1, s2, open2, s3, close2, s4 },
    });
    console.log('[smoke] check tpl-realclick: ' + JSON.stringify({ s1, s2, s3, s4 }));
  } catch (error) {
    assertions.push({ name: 'tpl-realclick', ok: false, error: String(error && error.message) });
  }

  // 添加模板的完整链路：投喂文件 → 出表单 → 保存并应用 → 存进模板库且立刻生效。
  // 跑完把测试模板删掉，不给真实用户目录留垃圾。
  await runCheck(
    'tpl-add-save',
    `(async function () {
      const api = window.__YJ_TEST__;
      const lib = window.YanJieTemplates;
      if (!lib) return { ok: false, error: 'no template library' };
      api.activate('quote');
      await new Promise(function (r) { setTimeout(r, 400); });
      const piTab = document.querySelector('[data-quote-tab="pi"]');
      if (piTab) piTab.click();
      await new Promise(function (r) { setTimeout(r, 400); });

      const prevPi = lib.activeFor('pi');
      const beforeTotal = lib.all().length;

      document.getElementById('piTplAdd').click();
      await new Promise(function (r) { setTimeout(r, 300); });
      const addOpened = !document.getElementById('tplAddModal').hidden;

      const input = document.getElementById('tplFile');
      const file = new File(['PROFORMA INVOICE\\nBuyer: SMOKE BUYER\\nTotal: USD 1200'], 'smoke-pi.csv', { type: 'text/csv' });
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(function (r) { setTimeout(r, 900); });
      const formOpened = !document.getElementById('tplForm').hidden;

      document.getElementById('tplName').value = 'SMOKE TPL';
      document.getElementById('tplAccent').value = '#1f6feb';
      document.getElementById('tplTable').value = 'grid';
      document.getElementById('tplSave').click();
      await new Promise(function (r) { setTimeout(r, 700); });

      const afterTotal = lib.all().length;
      const created = lib.all().filter(function (t) { return t.name === 'SMOKE TPL'; })[0] || null;
      const paper = document.getElementById('piPaper');
      const applied = Boolean(created) && paper.getAttribute('data-tpl') === created.id;
      const closed = document.getElementById('tplAddModal').hidden;

      if (created) {
        lib.removeTemplate(created.id);
        lib.setActive('pi', prevPi === created.id ? 'classic' : prevPi);
      }
      const restored = lib.all().length === beforeTotal;

      return {
        ok: addOpened && formOpened && Boolean(created) && afterTotal === beforeTotal + 1 && applied && closed && restored,
        addOpened: addOpened,
        formOpened: formOpened,
        created: Boolean(created),
        beforeTotal: beforeTotal,
        afterTotal: afterTotal,
        applied: applied,
        closed: closed,
        restored: restored,
      };
    })()`
  );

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

      // 直接落数据，避免逐字段敲 DOM 时被重渲染打断（断言只关心金额勾稽与条款裁剪）
      window.PIApp.setData({
        buyer: 'CIF Test Buyer Ltd',
        portDestination: 'Lagos, Nigeria',
        countryDestination: 'Nigeria (NG)',
        tradeTerm: 'CIF',
        currency: 'USD',
        insuranceMode: 'manual',
        freight: 1200,
        insurance: 300,
        items: [{ description: 'HOWO 371 dump truck 6x4', qty: 2, unitPrice: 1000, unit: 'UNIT' }],
      });
      await new Promise(function (r) { setTimeout(r, 600); });

      const freightInput = document.getElementById('piFreight');
      const insuranceInput = document.getElementById('piInsurance');
      const enabledOnCif = !freightInput.disabled && !insuranceInput.disabled;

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

  // ---- v1.12.0：Accio 默认引擎、带入单据、保险费自动算、字段校验、检查单据 ----

  await runCheck(
    'chat-accio-default',
    `(function () {
      const tabs = Array.from(document.querySelectorAll('[data-chat-mode]')).map(function (b) { return b.dataset.chatMode; });
      const prompts = document.getElementById('chatPrompts');
      window.ChatApp.setMode('accio');
      const active = document.querySelector('[data-chat-mode].is-active');
      const menu = document.getElementById('chatDocMenu');
      return {
        ok: tabs[0] === 'accio' && tabs.length === 3 && !prompts && Boolean(active && active.dataset.chatMode === 'accio') && Boolean(menu),
        tabs: tabs,
        active: active ? active.dataset.chatMode : '',
        hasPrompts: Boolean(prompts),
      };
    })()`
  );

  // Accio 在言界里到底能不能用：状态、工具数、有没有推理路由，全部拿真实探测结果
  await runCheck(
    'chat-accio-engine',
    `(async function () {
      const info = await window.desktop.aiEngine();
      await window.ChatApp.__test.refreshEngine();
      await new Promise(function (r) { setTimeout(r, 300); });
      const badge = document.getElementById('chatKeyState').textContent.trim();
      const accio = (info && info.accio) || {};
      return {
        ok: Boolean(info && typeof accio.inference === 'boolean' && info.deepseek),
        accio: accio,
        deepseek: info ? info.deepseek : null,
        badge: badge,
      };
    })()`
  );

  await runCheck(
    'chat-doc-context',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      window.PIApp.setData({
        buyer: 'Al Noor Trading LLC',
        buyerAddress: 'Plot 12, Jebel Ali Free Zone, Dubai, UAE',
        piNo: 'PI-20261202-229',
        date: '2026-12-02',
        tradeTerm: 'CIF',
        currency: 'USD',
        portLoading: 'Qingdao, China',
        portDestination: 'Lagos, Nigeria',
        payment: '30% T/T deposit, balance before shipment',
        delivery: 'Within 30 days after deposit',
        packages: 2,
        grossWeight: 24000,
        volume: 96,
        freight: 2600,
        insuranceMode: 'auto',
        items: [{ description: 'HOWO 6x4 Dump Truck', spec: '371hp / 20CBM', hsCode: '8704.23', qty: 2, unit: 'UNIT', unitPrice: 52000 }],
      });
      await wait(350);
      const ci = window.ChatApp.__test.docContextText('ci');
      const pi = window.ChatApp.__test.docContextText('pi');
      const quote = window.ChatApp.__test.docContextText('quote');
      window.ChatApp.__test.setDocContext('ci');
      const label = document.getElementById('chatDocLabel').textContent;
      document.getElementById('chatDocContext').click();
      await wait(200);
      const opts = document.querySelectorAll('#chatDocMenu [data-doc]');
      const menuOpen = !document.getElementById('chatDocMenu').hidden;
      document.getElementById('chatDocContext').click();
      return {
        ok: /商业发票/.test(ci) && /Al Noor Trading/.test(ci) && /106714\.4|106,714\.40/.test(ci)
          && /PI 形式发票/.test(pi) && label.indexOf('商业发票') >= 0 && opts.length === 7 && menuOpen,
        label: label,
        options: opts.length,
        menuOpen: menuOpen,
        hasQuote: Boolean(quote),
        ciHead: ci.slice(0, 160),
      };
    })()`
  );

  await runCheck(
    'pi-insurance-auto',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      window.__YJ_TEST__.activate('quote');
      window.PIApp.setTab('pi');
      window.PIApp.setData({
        tradeTerm: 'CIF',
        currency: 'USD',
        freight: 2600,
        insuranceMode: 'auto',
        items: [{ description: 'HOWO 6x4 Dump Truck', qty: 2, unit: 'UNIT', unitPrice: 52000 }],
      });
      await wait(350);
      const autoModel = window.PIApp.getComputed();
      const shown = document.getElementById('piInsurance').value;
      const hint = (document.getElementById('piInsuranceHint') || {}).textContent || '';
      const autoActive = document.querySelector('[data-ins-mode="auto"]').classList.contains('is-active');

      document.querySelector('[data-ins-mode="manual"]').click();
      await wait(200);
      const box = document.getElementById('piInsurance');
      box.value = '120';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(300);
      const manualModel = window.PIApp.getComputed();
      const manualActive = document.querySelector('[data-ins-mode="manual"]').classList.contains('is-active');

      return {
        ok: autoModel.insurance === 114.4 && autoModel.total === 106714.4 && shown === '114.4'
          && autoActive && /0\.1%/.test(hint)
          && manualModel.insurance === 120 && manualModel.total === 106720 && manualActive,
        autoInsurance: autoModel.insurance,
        autoTotal: autoModel.total,
        shown: shown,
        hint: hint,
        manualInsurance: manualModel.insurance,
        manualTotal: manualModel.total,
      };
    })()`
  );

  await runCheck(
    'field-format-validation',
    `(function () {
      function fire(node, type) { node.dispatchEvent(new Event(type, { bubbles: true })); }
      const email = document.getElementById('piBuyerEmail');
      const field = email.closest('.quote-field');
      email.value = 'al noor@@example';
      fire(email, 'input');
      fire(email, 'blur');
      const badEmail = {
        invalid: field.classList.contains('is-invalid'),
        warn: (field.querySelector('.field-warn') || {}).textContent || '',
      };
      email.value = 'ahmed@alnoor.example';
      fire(email, 'input');
      fire(email, 'blur');
      const goodEmail = { invalid: field.classList.contains('is-invalid') };

      const phone = document.getElementById('piBuyerPhone');
      const phoneField = phone.closest('.quote-field');
      phone.value = '12';
      fire(phone, 'blur');
      const badPhone = phoneField.classList.contains('is-invalid');
      phone.value = '+971 50 123 4567';
      fire(phone, 'blur');
      const goodPhone = phoneField.classList.contains('is-invalid');

      return {
        ok: badEmail.invalid && /邮箱/.test(badEmail.warn) && !goodEmail.invalid && badPhone && !goodPhone,
        badEmail: badEmail,
        goodEmailInvalid: goodEmail.invalid,
        badPhone: badPhone,
        goodPhoneInvalid: goodPhone,
      };
    })()`
  );

  await runCheck(
    'doc-check-rules',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      window.PIApp.setData({
        buyer: 'Al Noor Trading LLC',
        buyerAddress: 'Plot 12, Jebel Ali Free Zone, Dubai, UAE',
        buyerContact: 'Ahmed Al Noor',
        buyerPhone: '+971 50 123 4567',
        buyerEmail: 'ahmed@alnoor.example',
        piNo: 'PI-20261202-229',
        date: '2026-12-02',
        validityDays: 15,
        tradeTerm: 'CIF',
        currency: 'USD',
        portLoading: 'Qingdao, China',
        portDestination: 'Lagos, Nigeria',
        payment: '30% T/T deposit, balance before shipment',
        delivery: 'Within 30 days after deposit',
        packages: 2,
        grossWeight: 24000,
        volume: 96,
        freight: 2600,
        insuranceMode: 'auto',
        items: [{ description: 'HOWO 6x4 Dump Truck', spec: '371hp / 20CBM', hsCode: '8704.23', qty: 2, unit: 'UNIT', unitPrice: 52000 }],
      });
      window.PIApp.setTab('doc');
      await wait(600);
      window.DocApp.setDoc('ci');
      window.DocApp.regenerate('ci');
      await wait(300);
      const result = await window.DocCheck.run('doc');
      const titles = result.issues.map(function (row) { return row.title; });
      const panel = document.getElementById('docCheckResult');
      return {
        ok: Array.isArray(result.issues) && result.issues.length > 0
          && titles.some(function (t) { return /收货人|通知人|船名|开船日|件数/.test(t); })
          && !panel.hidden && Boolean(panel.querySelector('.doc-check-badge')),
        count: result.issues.length,
        titles: titles.slice(0, 8),
        aiOk: result.ai ? result.ai.ok : null,
        engine: result.ai ? result.ai.engine : '',
        reason: result.ai ? String(result.ai.reason || '').slice(0, 120) : '',
      };
    })()`
  );

  await runCheck(
    'doc-check-ai-fallback',
    `(async function () {
      const result = await window.DocCheck.run('pi');
      const panel = document.getElementById('piCheckResult');
      const badge = (panel.querySelector('.doc-check-badge') || {}).textContent || '';
      return {
        ok: Boolean(result.ai && typeof result.ai.ok === 'boolean') && !panel.hidden && Boolean(badge),
        aiOk: result.ai ? result.ai.ok : null,
        engine: result.ai ? result.ai.engine : '',
        reason: result.ai ? String(result.ai.reason || '').slice(0, 160) : '',
        badge: badge,
        issues: result.issues.length,
      };
    })()`
  );

  // Accio 对话通道：握手拿到的 connectionId / 绑定令牌是 /chat/send-query 的前置条件
  await runCheck(
    'accio-chat-bind',
    `(async function () {
      const engine = await window.desktop.aiEngine();
      const stream = (engine && engine.accio && engine.accio.stream) || {};
      return {
        ok: Boolean(stream.ready && stream.hasBinding && String(stream.connectionId || '').length > 4),
        ready: stream.ready,
        hasBinding: stream.hasBinding,
        connectionId: String(stream.connectionId || '').slice(0, 18),
        reason: stream.reason || '',
      };
    })()`
  );

  // 可选：真的发一条问 Accio（会扣积分、要 10–60 秒），只在我显式打开时才跑
  if (process.env.YANJIE_SMOKE_ACCIO === '1') {
    await runCheck(
      'accio-chat-answer',
      `(async function () {
        const out = await window.desktop.aiAsk({
          messages: [{ role: 'user', content: '只回一句话：言界接入成功。不要调用任何工具。' }],
        });
        return {
          ok: Boolean(out && out.ok && /接入成功/.test(String(out.text || ''))),
          engine: out && out.engine,
          text: String((out && out.text) || '').slice(0, 80),
          conversationId: String((out && out.conversationId) || '').slice(0, 30),
          reason: (out && out.reason) || '',
        };
      })()`
    );
  }

  // 真跑一次单据 AI 复核，确认积分消耗能回读并显示（会花一次积分，默认跳过）
  if (process.env.YANJIE_SMOKE_ACCIO === '1') {
    await runCheck(
      'doc-check-credit',
      `(async function () {
        const res = await window.DocCheck.run('pi');
        const node = document.querySelector('#piCheckResult .doc-check-cost');
        const credit = res && res.ai && res.ai.credit;
        return {
          ok: Boolean(res && res.ai && res.ai.ok && credit && Number.isFinite(credit.consumed) && node),
          engine: res && res.ai && res.ai.engine,
          consumed: credit ? credit.consumed : null,
          net: credit ? credit.net : null,
          shown: node ? node.textContent.trim() : '',
        };
      })()`
    );
  }

  // 报价单也能自检：走 UI 路径跑一遍，并直接验两条规则（有效期 / 单号格式），
  // 同时确认报价单不会误报只有出口单据才有的 ETD、收货人这类条目
  await runCheck(
    'doc-check-quote',
    `(async function () {
      if (window.PIApp && window.PIApp.setTab) window.PIApp.setTab('quote');
      const btn = document.getElementById('quoteCheckDoc');
      const bound = Boolean(btn && btn.dataset.bound === '1');
      const res = await window.DocCheck.run('quote');
      const box = document.getElementById('quoteCheckResult');
      const titles = (res.issues || []).map(function (row) { return row.title; });
      const rendered = Boolean(box && !box.hidden && box.innerHTML.length > 40);
      const docOnly = titles.some(function (title) {
        return title.indexOf('ETD') >= 0 || title.indexOf('收货人') >= 0 || title.indexOf('毛重') >= 0;
      });
      const model = window.DocCheck.quoteModel();
      const zeroValidity = window.DocCheck.rulesFor(Object.assign({}, model, { validityDays: 0 })).some(
        function (row) { return row.title.indexOf('有效期天数为 0') >= 0; }
      );
      const badNo = window.DocCheck.rulesFor(Object.assign({}, model, { quoteNo: 'YJ-001' })).some(
        function (row) { return row.title.indexOf('报价单号不是标准格式') >= 0; }
      );
      return {
        ok: bound && rendered && !docOnly && zeroValidity && badNo,
        bound: bound,
        rendered: rendered,
        docOnly: docOnly,
        zeroValidity: zeroValidity,
        badNo: badNo,
        count: titles.length,
        titles: titles.slice(0, 5),
        label: res && res.issues ? 'quote' : '',
      };
    })()`
  );

  // 报价单有 FCA、PI 之前没有：两个页签的术语表必须一致
  await runCheck(
    'pi-term-fca',
    `(async function () {
      if (window.PIApp && window.PIApp.setTab) window.PIApp.setTab('pi');
      const sel = document.getElementById('piTradeTerm');
      const options = sel ? Array.from(sel.options).map(function (o) { return o.value; }) : [];
      const quoteSel = document.getElementById('quoteTradeTerm');
      const quoteOptions = quoteSel ? Array.from(quoteSel.options).map(function (o) { return o.value; }) : [];
      window.PIApp.setData({ tradeTerm: 'FCA' });
      const data = window.PIApp.getData();
      const computed = window.PIApp.getComputed();
      const hint = (document.getElementById('piTermHint') || {}).textContent || '';
      const paper = (document.getElementById('piPaper') || {}).textContent || '';
      return {
        ok:
          options.indexOf('FCA') >= 0 &&
          quoteOptions.indexOf('FCA') >= 0 &&
          data.tradeTerm === 'FCA' &&
          /货交承运人/.test(hint) &&
          /FCA/.test(paper),
        options: options,
        quoteOptions: quoteOptions,
        freight: computed.freight,
        hint: hint.slice(0, 40),
      };
    })()`
  );

  // 唛头要从「包装与装运」里独立出来，能单独勾选
  await runCheck(
    'pi-marks-toggle',
    `(async function () {
      if (window.PIApp && window.PIApp.setTab) window.PIApp.setTab('pi');
      const box = document.querySelector('[data-pi-show="showMarks"]');
      const paper = document.getElementById('piPaper');
      window.PIApp.setData({ showMarks: true, marks: 'N/M' });
      const shownOn = /Shipping marks|唛头/.test(paper.textContent);
      window.PIApp.setData({ showMarks: false });
      const hiddenOn = !/Shipping marks|唛头/.test(paper.textContent);
      const packingKept = /Packing|包装/.test(paper.textContent);
      window.PIApp.setData({ showMarks: true });
      return {
        ok: Boolean(box) && box.checked === true && shownOn && hiddenOn && packingKept,
        hasToggle: Boolean(box),
        defaultOn: box ? box.checked : null,
        shownOn: shownOn,
        hiddenOn: hiddenOn,
        packingKept: packingKept,
      };
    })()`
  );

  // 单据要有标准分区标题，不能把值直接摊在纸上
  await runCheck(
    'doc-section-labels',
    `(async function () {
      const pi = window.PIApp;
      pi.setTab('pi');
      pi.setPreviewLanguage('en');
      const piText = (document.getElementById('piPaper') || {}).textContent || '';
      pi.setTab('quote');
      const quoteApp = window.QuoteApp || {};
      if (quoteApp.setPreviewLanguage) quoteApp.setPreviewLanguage('en');
      const quoteText = (document.getElementById('quotePaper') || {}).textContent || '';
      const piNeed = ['The Seller', 'The Buyer', 'Proforma Invoice No.', 'Country of Origin', 'Country of Destination', 'Declaration', 'SIGNATURE & DATE'];
      const quoteNeed = ['From', 'To', 'Reference No.', 'Terms of Delivery', 'Remark and Declaration'];
      const missingPi = piNeed.filter(function (t) { return piText.indexOf(t) < 0; });
      const missingQuote = quoteNeed.filter(function (t) { return quoteText.indexOf(t) < 0; });
      return {
        ok: missingPi.length === 0 && missingQuote.length === 0 && piText.length > 200,
        missingPi: missingPi,
        missingQuote: missingQuote,
      };
    })()`
  );

  // 国家 / 港口可搜索下拉：输入「尼」要能筛出尼日利亚和尼泊尔
  await runCheck(
    'combo-search',
    `(async function () {
      const pi = window.PIApp;
      pi.setTab('quote');
      const input = document.getElementById('quoteCountry');
      function rowsFor(text) {
        input.focus();
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const pop = document.querySelector('.combo-pop[data-combo-for="quoteCountry"]');
        if (!pop || pop.hidden) return [];
        return Array.from(pop.querySelectorAll('.combo-row')).map(function (row) { return row.textContent || ''; });
      }
      const zhRows = rowsFor('尼');
      const enRows = rowsFor('niger');
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const hasNigeria = zhRows.some(function (t) { return t.indexOf('尼日利亚') >= 0; });
      const hasNepal = zhRows.some(function (t) { return t.indexOf('尼泊尔') >= 0; });
      const hasEnglish = enRows.some(function (t) { return /Nigeria/i.test(t); });
      return {
        ok: hasNigeria && hasNepal && hasEnglish,
        hasNigeria: hasNigeria,
        hasNepal: hasNepal,
        hasEnglish: hasEnglish,
        sample: zhRows.slice(0, 4),
      };
    })()`
  );

  // 港口跟着国家走 + 货币下拉也被增强
  await runCheck(
    'combo-port-link',
    `(async function () {
      const geo = window.YanJieGeo || {};
      const ng = geo.portsOf ? geo.portsOf('尼日利亚') : [];
      const cn = geo.portsOf ? geo.portsOf('China') : [];
      const enhanced = Array.from(document.querySelectorAll('input.combo-input')).map(function (el) {
        return el.getAttribute('data-combo-for') || '';
      });
      const hasCurrency = enhanced.indexOf('quoteCurrency') >= 0 || enhanced.indexOf('piCurrency') >= 0;
      return {
        ok: ng.length >= 3 && ng.indexOf('Lagos (Apapa)') >= 0 && cn.indexOf('Qingdao') >= 0 && hasCurrency,
        ngPorts: ng.slice(0, 4),
        cnHasQingdao: cn.indexOf('Qingdao') >= 0,
        enhanced: enhanced,
      };
    })()`
  );

  // 公司资料：多套、可切换、新建单据能带出，且清空单据不影响档案
  await runCheck(
    'company-profiles',
    `(async function () {
      const C = window.YanJieCompanies;
      C.save({ company: '测试甲', companyEn: 'Alpha Co', phone: '+86 1' });
      const second = C.add('测试乙');
      C.save({ company: '测试乙', phone: '+86 2' });
      const list = C.list();
      const keep = list.filter(function (p) { return p.id !== second.id; });
      const phoneOfSecond = (list.find(function (p) { return p.id === second.id; }) || {}).phone;
      C.setActive(keep[0].id);
      const auto = C.forDocument();
      return {
        ok: list.length >= 2 && phoneOfSecond === '+86 2' && auto.phone === '+86 1',
        count: list.length,
        phoneOfSecond: phoneOfSecond,
        autofillPhone: auto.phone,
      };
    })()`
  );

  // 单号：前缀、连字符、位数都按设置生成
  await runCheck(
    'docno-config',
    `(async function () {
      const D = window.YanJieDocNo;
      D.save({ prefix: 'ABC', dash: false, padding: 4, autoSerial: false });
      const noDash = D.build('Q');
      D.save({ prefix: 'WANCHI', dash: true, padding: 3, autoSerial: false });
      const dash = D.build('PI');
      return {
        ok: noDash === 'ABCQ' + D.dateKey() + '0001' && dash === 'WANCHI-PI-' + D.dateKey() + '-001',
        noDash: noDash,
        dash: dash,
      };
    })()`
  );

  // 排版与样式分离：属性落到纸上，单列排版改变分区布局
  await runCheck(
    'doc-layout-style',
    `(async function () {
      const S = window.YanJieSettingsExt;
      S.applyStyle({ layout: 'stack', grid: 'none', theme: 'ocean' });
      const paper = document.getElementById('quotePaper');
      const cell = paper.querySelector('.paper-grid td');
      const stacked = cell ? getComputedStyle(cell).display : '';
      S.applyStyle({ layout: 'grid', grid: 'line', theme: 'classic' });
      const restored = getComputedStyle(paper.querySelector('.paper-grid td')).display;
      return {
        ok: paper.dataset.layout === 'grid' && stacked === 'block' && restored === 'table-cell',
        stackedDisplay: stacked,
        restoredDisplay: restored,
      };
    })()`
  );

  // 真实缺陷回归：Electron 45 没有 File.path，模板选择必须经 webUtils 才能拿到路径
  await runCheck(
    'tpl-file-path',
    `(async function () {
       const sample = ${JSON.stringify(path.join(__dirname, '..', 'assets', 'templates', 'sample-pi-isuzu.xlsx'))};
      const hasBridge = typeof window.desktop.pathForFile === 'function';
      const probe = new File(['x'], 'PI_G20261125-A_Tanzania One Food.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      probe.path = sample;
      window.YanJieTplUI.add('quote');
      await new Promise(function (r) { setTimeout(r, 200); });
      await window.YanJieTplUI.handleFile(probe);
      await new Promise(function (r) { setTimeout(r, 400); });
      const note = (document.getElementById('tplParseNote') || {}).textContent || '';
      const named = (document.getElementById('tplName') || {}).value || '';
      document.getElementById('tplAddModal').hidden = true;
      return {
        ok: hasBridge && /已读取/.test(note) && !/文件不存在/.test(note) && named.length > 0,
        hasBridge: hasBridge,
        note: note.slice(0, 90),
        name: named.slice(0, 40),
      };
    })()`
  );

  // 默认不许偷偷用 DeepSeek 额度
  await runCheck(
    'chat-no-silent-deepseek',
    `(async function () {
      const cfg = await window.deepseekApi.getConfig();
      if (cfg.fallback) await window.deepseekApi.setFallback(false);
      // 空消息是唯一不花钱还能验证「不会静默吞掉」的入口
      const reply = await window.desktop.aiAsk({ messages: [] });
      const after = await window.deepseekApi.getConfig();
      return {
        ok: Boolean(reply && reply.ok === false && String(reply.reason || '').length > 0 && !after.fallback),
        keptFallbackOff: !after.fallback,
        code: reply ? reply.code || '' : '',
        reason: String((reply && reply.reason) || '').slice(0, 90),
      };
    })()`
  );

  // 点发送后必须立刻看到「正在思考」，失败也要落成气泡，不能白屏卡住
  await runCheck(
    'chat-thinking-feedback',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      window.__YJ_TEST__.activate('chat');
      window.ChatApp.setMode('accio');
      await wait(200);
      const live = ${process.env.YANJIE_SMOKE_ACCIO === '1'};
      const send = document.getElementById('chatSend');
      const stop = document.getElementById('chatStop');
      if (!live) {
        // 不花钱版本：控件在位、停止按钮默认收起、能从 Accio 模式切到 API 模式
        window.ChatApp.setMode('api');
        const apiMode = document.querySelector('[data-chat-mode="api"]').classList.contains('is-active');
        window.ChatApp.setMode('accio');
        return {
          ok: Boolean(send && stop && stop.hidden && apiMode),
          modeSwitch: apiMode,
          stopHidden: Boolean(stop && stop.hidden),
          live: false,
        };
      }
      const input = document.getElementById('chatInput');
      input.value = '测试一下有没有反应';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('chatSend').click();
      await wait(60);
      const thinking = document.querySelector('.chat-thinking [data-elapsed]');
      const stopVisible = !document.getElementById('chatStop').hidden;
      const thinkingText = thinking ? thinking.textContent : '';
      const userBubble = Boolean(document.querySelector('.chat-msg.is-user'));
      // 最多等 20 秒，等这条请求落成气泡
      let errorText = '';
      for (let i = 0; i < 40; i += 1) {
        const err = document.querySelector('.chat-msg.is-assistant .chat-error');
        if (err) { errorText = err.textContent.trim(); break; }
        await wait(500);
      }
      const stopAfter = !document.getElementById('chatStop').hidden;
      return {
        ok: userBubble && (Boolean(thinkingText) || Boolean(errorText))
          && /兜底|没有发送/.test(errorText) && !stopAfter,
        userBubble: userBubble,
        thinkingText: thinkingText.slice(0, 30),
        stopVisible: stopVisible,
        errorText: errorText.slice(0, 80),
        stopAfter: stopAfter,
      };
    })()`
  );

  // ---- v1.12.1：去掉拖动分栏、聊天可用性、DeepSeek 可断开 ----

  await runCheck(
    'splitter-removed',
    `(function () {
      const bars = document.querySelectorAll('.quote-splitter');
      const panes = Array.from(document.querySelectorAll('[data-quote-pane]'));
      const inlineLeft = panes.map(function (p) { return p.style.gridTemplateColumns || ''; }).filter(Boolean);
      const saved = window.localStorage.getItem('yanjie:quote:split');
      // 用离屏探针读 CSS 默认列数：不受当前停在哪个页签影响
      const probe = document.createElement('div');
      probe.className = 'quote-workspace';
      probe.style.cssText = 'position:fixed;left:-9999px;top:0;width:1200px;height:600px';
      document.body.appendChild(probe);
      const cols = getComputedStyle(probe).gridTemplateColumns.split(/\s+/).filter(Boolean).length;
      probe.remove();
      return {
        ok: bars.length === 0 && inlineLeft.length === 0 && !saved,
        bars: bars.length,
        inlineLeft: inlineLeft,
        cols: cols,
        saved: saved,
      };
    })()`
  );

  // 真发一条最小请求，确认聊天链路端到端可用，并看清是谁在算、扣谁的额度
  await runCheck(
    'chat-accio-send',
    `(async function () {
      const engine = await window.desktop.aiEngine();
      const stream = (engine && engine.accio && engine.accio.stream) || {};
      const live = ${process.env.YANJIE_SMOKE_ACCIO === '1'};
      if (!live) {
        // 不花钱版本：通道绑好了就说明这条路通，真答一句留给 YANJIE_SMOKE_ACCIO=1
        return {
          ok: Boolean(stream.ready && stream.hasBinding),
          mode: 'bound-only',
          engine: 'Accio',
          route: stream.connectionId || '',
          text: '',
          reason: '',
        };
      }
      const reply = await window.desktop.aiAsk({
        messages: [{ role: 'user', content: '只回一句话：言界接入成功。不要调用任何工具。' }],
      });
      const text = String((reply && reply.text) || '').trim();
      return {
        ok: Boolean(reply && reply.ok && text.length > 0 && reply.engine === 'Accio'),
        mode: 'answered',
        engine: reply ? reply.engine : '',
        route: String((reply && reply.conversationId) || '').slice(0, 30),
        text: text.slice(0, 30),
        reason: String((reply && reply.reason) || '').slice(0, 200),
      };
    })()`
  );

  await runCheck(
    'deepseek-disconnect',
    `(async function () {
      const api = window.deepseekApi;
      const hasApi = typeof api?.disconnectKey === 'function'
        && typeof api?.reconnectKey === 'function'
        && typeof api?.forgetKey === 'function';
      const btn = document.getElementById('settingsClearKey');
      const label = btn ? btn.textContent.trim() : '';
      let seeded = false;
      if (!(await api.getConfig()).hasKey) {
        await api.saveConfig({ apiKey: 'sk-smoke-0000000000000000' });
        seeded = true;
      }
      const before = await api.getConfig();
      const off = await api.disconnectKey();
      const kept = { hasKey: Boolean(off.hasKey), disconnected: Boolean(off.disconnected) };
      // 断开期间不能偷偷用 Key 回答
      const blocked = await window.desktop.aiAsk({ messages: [{ role: 'user', content: 'hi' }] });
      const back = await api.reconnectKey();
      const after = { hasKey: Boolean(back.hasKey), disconnected: Boolean(back.disconnected) };
      if (seeded) await api.forgetKey();
      // 断开期间要么整体不回答，要么由 Accio 回答；绝不允许 engine 变成 DeepSeek
      const notLeakingToDeepseek = !blocked.ok || blocked.engine !== 'DeepSeek';
      return {
        ok: hasApi && Boolean(btn) && label.indexOf('断开') >= 0
          && before.hasKey && kept.hasKey && kept.disconnected
          && after.hasKey && !after.disconnected
          && notLeakingToDeepseek,
        hasApi: hasApi,
        blockedEngine: blocked.engine || '',
        blockedOk: Boolean(blocked.ok),
        label: label,
        seeded: seeded,
        keptAfterDisconnect: kept,
        afterReconnect: after,
        blockedReason: String(blocked.reason || '').slice(0, 60),
      };
    })()`
  );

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
  // t 属性必须从开标签里单独取：写成可选组时，只要 <c> 还有别的属性就匹配不到，
  // 结果所有单元格都被当成数字下标，把 sharedStrings 的索引原样吐出来。
  const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
  while ((m = cellRe.exec(sheet)) !== null) {
    const type = (m[1].match(/\bt="([^"]*)"/) || [])[1];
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
  ensureYanjieMcp();
  if (!gotSingleInstanceLock) return;
  Menu.setApplicationMenu(null);
  configureSession();
  migrateDeepseekSecret();
  registerIpc();
  registerDeepseekIpc();
  createWindow();

  // 本地通道：只绑 127.0.0.1，把 Accio 的 MCP 工具目录开放给本机的 MCP 客户端；失败不影响主流程
  try {
    const bridge = await accioBridge.start({});
    console.log('[accio-bridge] ' + JSON.stringify(bridge));
  } catch (error) {
    console.error('[accio-bridge] start failed:', error && error.message);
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


