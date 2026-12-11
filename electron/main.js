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
const templateAi = require('./template-ai');
const { translateTexts, configureTranslation } = require('./translate');
const externLayer = require('./extern'); // 港口拥堵 / 特殊事件 / HS / 船期估算，契约见 EXTERN-CONTRACT.md
const importParse = require('./import-parse'); // 导入来件 → 候选字段（#147），口径见 audit/caliber-rev-import/CALIBER.md
const pluginHostModule = require('./plugin-host'); // 插件宿主（#178），契约见 audit/caliber-plugin/CALIBER.md
const fs = require('node:fs');
const os = require('node:os');

// >>> stdio-guard
/* 主进程日志通道守卫（必须在 app ready 之前挂好）。
 * 打包版没有控制台、或调试终端被关掉后，stdout/stderr 的管道已经断了，
 * 再往上面写日志就会抛 EPIPE。若这个 EPIPE 恰好发生在 uncaughtException 处理器里，
 * 处理器自己再抛一次 EPIPE 就彻底失效，Electron 于是弹「A JavaScript error occurred in the main process」。
 * 处理：两个流各挂 error 监听吞掉断管错误；崩溃处理器一律走 safeLog/safeError。 */
const BROKEN_PIPE_CODES = new Set(['EPIPE', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_WRITE_AFTER_END']);

function isBrokenPipe(error) {
  if (!error) return false;
  if (BROKEN_PIPE_CODES.has(error.code)) return true;
  return /EPIPE|broken pipe|write after end/i.test(String(error.message || ''));
}

function guardStream(stream, label) {
  if (!stream || typeof stream.on !== 'function') return;
  stream.on('error', (error) => {
    // 输出目标已经消失，静默是这里唯一正确的动作
    if (isBrokenPipe(error)) return;
    try {
      process.stderr.write(`[main] ${label} stream error: ${(error && error.stack) || error}\n`);
    } catch {}
  });
}

/** 断管时控制台写不出去，非 EPIPE 的异常仍要留痕：落到 userData 下的 main-crash.log */
function writeCrashLog(text) {
  const line = `[${new Date().toISOString()}] ${text}\n`;
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'main-crash.log'), line, 'utf8');
    return;
  } catch {}
  try {
    fs.appendFileSync(path.join(os.tmpdir(), 'yanjie-main-crash.log'), line, 'utf8');
  } catch {}
}

function formatLogArgs(args) {
  return args.map((value) => (value instanceof Error ? value.stack || String(value) : String(value))).join(' ');
}

function safeWrite(kind, args) {
  try {
    console[kind](...args);
    return true;
  } catch (error) {
    if (!isBrokenPipe(error)) {
      // 非 EPIPE：控制台写失败也要留下证据
      try { writeCrashLog(`[console.${kind} failed] ${(error && error.stack) || error} :: ${formatLogArgs(args)}`); } catch {}
      return false;
    }
    // EPIPE：控制台已无接收方，但日志内容本身不能丢
    try { writeCrashLog(`[${kind}] ${formatLogArgs(args)}`); } catch {}
    return false;
  }
}

function safeLog(...args) {
  return safeWrite('log', args);
}

function safeError(...args) {
  return safeWrite('error', args);
}

guardStream(process.stdout, 'stdout');
guardStream(process.stderr, 'stderr');
// <<< stdio-guard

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

/* 主进程健康计数：给 main-start-clean 断言用（见 runSmokeTest 第一条）。
 * 之所以要在模块加载期就备好：主进程 require 阶段就抛的错（比如引用未定义函数）
 * 会让应用根本起不来，那时任何「界面断言」都跑不到，只有这里能留下痕迹。 */
const MAIN_UNCAUGHT = [];
let MAIN_DID_FINISH_LOAD = 0;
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

/* #144 冒烟隔离硬闸：把「靠人记得设环境变量」变成代码强制。
 *
 * 判定必须排在 mkdirSync(USER_DATA_DIR) 与 app.setPath('userData') **之前**：
 * resolveUserDataDir() 的回落链会真去建目录、写探针文件，一旦先调它，
 * 拒跑之前真实 profile 就已被创建，闸门等于没拦住。这里只用原始环境变量算。
 *
 * 判据缺一即拒：
 *   a) YANJIE_USER_DATA 未设置，或它不在 os.tmpdir() 下；
 *   b) YANJIE_TEST_EXPORT_DIR 未设置，或它不在 os.tmpdir() 下。
 * YANJIE_SMOKE_DIR 未设置**不**构成拒跑理由（开发态默认落 repo/screenshots 是既有用途）。
 *
 * 路径比较不能直接比字符串：os.tmpdir() 在 Windows 上常返回 8.3 短名
 * （C:\Users\ADMINI~1\AppData\Local\Temp），而环境变量里多是长名，直接 startsWith 会把
 * 合法的隔离目录判成未隔离，反过来卡死正常冒烟。所以逐段向上找到第一个存在的祖先做
 * realpath 归一，再把剩余段接回去。 */
function canonicalPathLoose(target) {
  const abs = path.resolve(String(target || ''));
  let current = abs;
  const tail = [];
  for (let i = 0; i < 40; i += 1) {
    try {
      const real = fs.realpathSync.native(current);
      return path.join(real, ...tail).toLowerCase();
    } catch {
      const parent = path.dirname(current);
      if (parent === current) break;
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
  return abs.toLowerCase();
}

function isUnderTmpDir(target) {
  try {
    if (!target) return false;
    const tmp = canonicalPathLoose(os.tmpdir());
    const resolved = canonicalPathLoose(target);
    if (!tmp || !resolved) return false;
    return resolved === tmp || resolved.startsWith(tmp + path.sep);
  } catch {
    return false;
  }
}

const SMOKE_ISOLATION = (() => {
  const userDataEnv = process.env.YANJIE_USER_DATA;
  const testExportEnv = process.env.YANJIE_TEST_EXPORT_DIR;
  const reasons = [];
  if (!userDataEnv) {
    reasons.push('YANJIE_USER_DATA 未设置（冒烟会读写真实 profile，可能污染真实草稿）');
  } else if (!isUnderTmpDir(userDataEnv)) {
    reasons.push('YANJIE_USER_DATA 不在系统临时目录下：' + path.resolve(userDataEnv));
  }
  if (!testExportEnv) {
    reasons.push('YANJIE_TEST_EXPORT_DIR 未设置（测试 PDF 会落进真实单据目录）');
  } else if (!isUnderTmpDir(testExportEnv)) {
    reasons.push('YANJIE_TEST_EXPORT_DIR 不在系统临时目录下：' + path.resolve(testExportEnv));
  }
  return {
    ok: reasons.length === 0,
    reasons,
    userDataDir: userDataEnv ? path.resolve(userDataEnv) : '',
    testExportDir: testExportEnv ? path.resolve(testExportEnv) : '',
  };
})();

/* 防伪绿：拒跑时先删掉上一轮留下的 smoke-assertions.json，
 * 否则有人会把陈旧的绿当成本轮结果。再写 smoke-refused.json 说明为什么没跑。 */
function refuseSmokeRun(reasons) {
  try {
    fs.mkdirSync(SMOKE_DIR, { recursive: true });
  } catch (error) {
    console.error('[smoke] 拒跑记录目录建不出来: ' + (error && error.message));
  }
  try {
    const stale = path.join(SMOKE_DIR, 'smoke-assertions.json');
    if (fs.existsSync(stale)) {
      fs.unlinkSync(stale);
      console.error('[smoke] 已删除上一轮陈旧结果: ' + stale);
    }
  } catch (error) {
    console.error('[smoke] 删除陈旧结果失败: ' + (error && error.message));
  }
  try {
    fs.writeFileSync(
      path.join(SMOKE_DIR, 'smoke-refused.json'),
      JSON.stringify(
        {
          refusedAt: new Date().toISOString(),
          exitCode: 4,
          reason: reasons,
          userDataDir: SMOKE_ISOLATION.userDataDir,
          testExportDir: SMOKE_ISOLATION.testExportDir,
        },
        null,
        2
      ),
      'utf8'
    );
  } catch (error) {
    console.error('[smoke] 写 smoke-refused.json 失败: ' + (error && error.message));
  }
}

if (IS_SMOKE_TEST && !SMOKE_ISOLATION.ok) {
  const sampleRoot = path.join(os.tmpdir(), 'yanjie-smoke');
  console.error('[smoke] 拒跑（退出码 4）：冒烟必须在隔离目录里跑，本次不满足以下条件 ——');
  for (const reason of SMOKE_ISOLATION.reasons) {
    console.error('  - ' + reason);
  }
  console.error('[smoke] 设好环境变量再重跑，可直接复制：');
  console.error('  $env:YANJIE_USER_DATA = "' + path.join(sampleRoot, 'userdata') + '"');
  console.error('  $env:YANJIE_TEST_EXPORT_DIR = "' + path.join(sampleRoot, 'export') + '"');
  console.error('  $env:YANJIE_SMOKE_DIR = "' + sampleRoot + '"');
  refuseSmokeRun(SMOKE_ISOLATION.reasons);
  console.error('[smoke] 一个断言都不会执行，也不建窗口。');
  app.exit(4);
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

/* 走到这里说明冒烟已通过隔离闸；非冒烟启动时该值只用于元数据记录，不参与任何分支。 */
const USER_DATA_ISOLATED = SMOKE_ISOLATION.ok;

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

    /* #122：maximized 必须原样带出来。
     * 这里原来两个 return 都只回 {x,y,width,height} / {width,height}，
     * 把 maximized 丢掉了；而启动时判的是 `if (savedState?.maximized)`，
     * 于是那个分支**永远是假**——上次退出时最大化的窗口，这次一定以普通尺寸重开。
     * 用户看到的就是「四周一圈 #0c1b18 的底」，也就是他说的缩放黑边。
     * saveWindowState 一直在老实写 maximized（最大化时存 getNormalBounds），
     * 丢的一直是读的这一侧。 */
    const maximized = state.maximized === true;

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
      if (visible) return { x, y, width, height, maximized };
    }
    return { width, height, maximized };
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
    /* #122：先 show() 再 maximize()。
     * 实测（打包态 v1.12.24）：上次退出最大化时，重开是 1834x920 的普通窗口，
     * isMaximized() 为 false —— 也就是说**这个分支当时根本没执行**，
     * 根因是 readWindowState() 把 maximized 丢了（见该函数注释）。
     * 顺序改成先显示再最大化是顺带加固：对尚未显示的窗口发 maximize()，
     * Windows 上存在只改状态不改内容尺寸的情形，先 show() 可以避开。
     * 这一层是预防，不是本次缺陷的实测成因。 */
    mainWindow.show();
    if (savedState?.maximized) mainWindow.maximize();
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

  /* 只记数，不做别的：main-start-clean 用它证明「页面真的装载成功过」，
   * 而不是「窗口对象建出来了但白屏」。 */
  mainWindow.webContents.on('did-finish-load', () => {
    MAIN_DID_FINISH_LOAD += 1;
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

/* 导出目录解析：**只解析，不弹窗**（#162）
 *
 * 这里是从 chooseQuoteExportDirectory() 抽出来的，唯一目的就是让 pack:save 这类
 * 「非 PDF 导出」的落盘点也走同一道隔离闸 —— 之前它直接调 loadExportDirectory()，
 * 那个函数只认设置文件和默认目录、**从不读 YANJIE_TEST_EXPORT_DIR**，于是冒烟探针
 * 把 smoke-template-pack.json 写进了用户真实的 Documents\言界单据（1.12.28 打包态
 * 冒烟的 tpl-pack-save 记的 path 就是这个真实路径，不是模拟）。
 *
 * 约定：全进程只有这一个地方读 YANJIE_TEST_EXPORT_DIR。新增落盘点请调本函数，
 * 不要再自己读环境变量，否则就又会漏一个口子。
 *
 * 返回 { dir, source, usable }：
 *   source = 'test'     冒烟隔离目录（YANJIE_TEST_EXPORT_DIR）
 *   source = 'settings' 正式运行的设置目录
 *   usable = false      设置目录不可写 —— 由调用方决定弹窗（选目录）还是直接失败
 * 不返回 null：路径永远给一个，弹不弹窗是调用方的事。 */
function resolveExportDirectory() {
  const testDirectory = process.env.YANJIE_TEST_EXPORT_DIR;
  if (testDirectory) {
    const directory = path.resolve(testDirectory);
    fs.mkdirSync(directory, { recursive: true });
    return { dir: directory, source: 'test', usable: true };
  }

  /* #144 第二层：启动期闸门只保证「进程不是在没有隔离变量的情况下被启动」，
   * 但冒烟过程中 export-docs-pdf 那类用例会临时改写/还原这个变量。还原后如果
   * 再发生一次导出，就会一路回落到真实 Documents\言界单据 —— 这里直接抛错，
   * 把「不该发生的导出」变成显式失败，而不是悄悄写进用户的真实目录。
   * 非冒烟的正式运行不受影响。 */
  if (IS_SMOKE_TEST) {
    throw new Error(
      '冒烟导出被拒：未设置 YANJIE_TEST_EXPORT_DIR；为避免污染真实单据目录，不回落到 Documents\\言界单据'
    );
  }

  const directory = loadExportDirectory();
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.accessSync(directory, fs.constants.W_OK);
    return { dir: directory, source: 'settings', usable: true };
  } catch (error) {
    console.error('[export] default directory unusable:', error && error.message);
    return { dir: directory, source: 'settings', usable: false };
  }
}

async function chooseQuoteExportDirectory(title) {
  const resolved = resolveExportDirectory();
  // 隔离目录与可写的设置目录都直接静默使用；只有目录不可写时才退回系统选择框。
  if (resolved.usable) return resolved.dir;

  const result = await dialog.showOpenDialog(mainWindow, {
    title,
    defaultPath: resolved.dir || app.getPath('documents'),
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
        /* #203（Racyn 裁定 D-3）：卖方未配置时**留白**，不印占位公司名。
         * 只停印，不加导出拦截——「卖方公司名未填要不要拦」另议。 */
        company: '',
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
        /* #203（D-3）：卖方未配置时留白，不印占位公司名 */
        company: '',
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

/* ------------------------------------------------------------------ *
 * 模板解析的 AI 兜底（字段语义映射 + 区域判定）
 * 只把 OCR 文本块发出去，20s 超时，任何失败都回落本地，不弹框。
 * ------------------------------------------------------------------ */

function templateCacheDir() {
  return path.join(app.getPath('userData'), 'template-cache');
}

function withTimeout(promise, ms, label) {
  let timer = null;
  const guard = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
  });
  return Promise.race([promise, guard]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function aiParseTemplate(filePath, local) {
  const started = Date.now();
  const blocks = (local && local.blocks) || [];
  if (!blocks.length) return { ok: false, reason: '没有可用的文本块', ms: 0 };
  // 有块但一个字都没认出来：OCR 没命中（常见于缺对应语言包），此时送 AI 等于空转，
  // 必须如实报失败，让界面显示「本次为本地识别」，不能装作识别成功。
  const readable = blocks.filter((block) => block && block.label && String(block.label).trim()).length;
  if (!readable) {
    return { ok: false, reason: 'OCR 未识别到文字（可能缺少该语言的 OCR 语言包）', ms: Date.now() - started };
  }

  let key = '';
  try {
    key = templateAi.fileSha256(filePath);
  } catch {
    key = '';
  }
  const dir = templateCacheDir();
  const finish = (normalized, extra) => ({
    ...templateAi.triage(templateAi.mergeWithLocal(normalized, blocks)),
    ...extra,
    ms: Date.now() - started,
  });

  // 同一份文件 + 同一 parserVersion 只烧一次额度；人工订正会回写覆盖这条缓存
  if (key) {
    const hit = templateAi.readCache(dir, key);
    if (hit && hit.reply) {
      const normalized = templateAi.normalizeReply(hit.reply, blocks);
      if (normalized.ok) {
        return finish(normalized, { ok: true, cached: true, engine: hit.engine || 'Accio' });
      }
    }
  }

  const bridge = accioBridge.status();
  if (!bridge.configured) return { ok: false, reason: 'Accio 通道未配置', ms: Date.now() - started };

  const messages = templateAi.buildPrompt(blocks);
  const question = messages.map((message) => message.content).join('\n\n');
  // Accio 通道的时延会波动（实测同一份输入 10.4s ~ >20s），20s 只是默认值，
  // 运维/排障可用环境变量放宽，不必改代码。
  const aiTimeout = Number(process.env.YANJIE_AI_TEMPLATE_TIMEOUT) > 0
    ? Number(process.env.YANJIE_AI_TEMPLATE_TIMEOUT)
    : 20000;
  const out = await withTimeout(askAccio(question, {}), aiTimeout, 'AI 超时');
  if (!out || !out.ok) {
    return { ok: false, reason: String((out && out.error) || 'Accio 没有返回结果'), ms: Date.now() - started };
  }
  const normalized = templateAi.normalizeReply(out.text, blocks);
  if (!normalized.ok) return { ok: false, reason: normalized.reason, ms: Date.now() - started };
  if (key) templateAi.writeCache(dir, key, { reply: out.text, engine: 'Accio' });
  return finish(normalized, { ok: true, cached: false, engine: 'Accio' });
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

/* ---------------- 插件宿主（#178） ----------------
 * 契约唯一事实源：audit/caliber-plugin/CALIBER.md（#177 定稿）。
 * 这一段只做「通道 → 宿主方法」的接线与入参护栏；校验、vm 加载、落盘、回滚全在
 * electron/plugin-host.js 里。别把校验逻辑抄到这里来——两份校验一定会漂移。
 */
let pluginHost = null;
let pluginReady = null;

function registerPluginIpc() {
  pluginHost = new pluginHostModule.PluginHost({
    pluginsDir: path.join(app.getPath('userData'), 'plugins'),
    onChanged: (payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('plugin:changed', payload);
    },
    dialog: { showOpenDialog: (options) => dialog.showOpenDialog(mainWindow || undefined, options) },
  });
  /* 启动加载不挡开窗：单插件 activate 最多等 3 秒，串起来能把开窗拖到十几秒。
   * plugin:list 会先 await 这个 promise，所以「列表暂时为空」不会被误读成「插件没装上」。 */
  pluginReady = pluginHost.init().catch((error) => {
    console.error('[plugin] init 失败：' + String((error && error.message) || error));
    return { ok: false, code: 'INTERNAL', reason: String((error && error.message) || error), plugins: [] };
  });

  /* 契约 §4「统一前置校验」：第一行校验来源，不合法直接抛，不静默返回空结果。
   * 入库参数错误一律 BAD_ARGS；宿主内部异常一律 INTERNAL + 原因原文。 */
  const handle = (channel, run) =>
    ipcMain.handle(channel, async (event, payload) => {
      if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
      try {
        return await run(payload && typeof payload === 'object' ? payload : {});
      } catch (error) {
        return pluginHostModule.fail('INTERNAL', String((error && error.message) || error));
      }
    });
  const needId = (payload) =>
    typeof payload.id === 'string' && payload.id ? '' : '缺少插件 id';

  handle('plugin:list', async (payload) => {
    await pluginReady;
    return pluginHost.list({ withSource: payload.withSource === true });
  });

  handle('plugin:toggle', async (payload) => {
    const bad = needId(payload);
    if (bad) return pluginHostModule.fail('BAD_ARGS', bad);
    if (typeof payload.enabled !== 'boolean') return pluginHostModule.fail('BAD_ARGS', 'enabled 必须是布尔');
    await pluginReady;
    return pluginHost.toggle(payload.id, payload.enabled);
  });

  handle('plugin:install', async (payload) => {
    if (typeof payload.sourcePath !== 'string' || !payload.sourcePath) {
      return pluginHostModule.fail('BAD_ARGS', '缺少插件来源路径');
    }
    await pluginReady;
    return pluginHost.install(payload.sourcePath);
  });

  handle('plugin:update', async (payload) => {
    if (typeof payload.sourcePath !== 'string' || !payload.sourcePath) {
      return pluginHostModule.fail('BAD_ARGS', '缺少插件来源路径');
    }
    await pluginReady;
    return pluginHost.update(payload.sourcePath);
  });

  handle('plugin:reload', async (payload) => {
    const bad = needId(payload);
    if (bad) return pluginHostModule.fail('BAD_ARGS', bad);
    await pluginReady;
    return pluginHost.reload(payload.id);
  });

  handle('plugin:uninstall', async (payload) => {
    const bad = needId(payload);
    if (bad) return pluginHostModule.fail('BAD_ARGS', bad);
    await pluginReady;
    return pluginHost.uninstall(payload.id, payload.keepData === true);
  });

  handle('plugin:pickSource', async (payload) => {
    await pluginReady;
    return pluginHost.pickSource(payload.mode === 'dir' ? 'dir' : 'zip');
  });

  /* 契约 §4 只有八条，但 §3.1 的 storage 落点在主进程（`<插件目录>/data/`）——
   * 渲染侧 iframe 里的 ui.js 要把键值送过来必须有传输通道，否则 storage 权限无法实现。
   * 这是第 9 条，语义与其余通道一致（{ok, code, reason}），只做 storage 四件事，不转发任何 IPC 名。 */
  handle('plugin:storage', async (payload) => {
    const bad = needId(payload);
    if (bad) return pluginHostModule.fail('BAD_ARGS', bad);
    const op = String(payload.op || '');
    if (!['get', 'set', 'remove', 'keys'].includes(op)) {
      return pluginHostModule.fail('BAD_ARGS', '未知存储操作：' + op);
    }
    await pluginReady;
    const record = pluginHost.find(payload.id);
    if (!record) return pluginHostModule.fail('NOT_FOUND', `没有找到插件 ${payload.id}`);
    return pluginHost.storageOp(record, op, payload.key, payload.value);
  });

  /* #186：ui.js 的**可加载 URL**。与 plugin:storage 同属契约 §4 之外的补充通道，语义一致
   * （{ok, code, reason}）。为什么不能复用 plugin:list：list 回的是源码文本，而 CSP 禁 eval，
   * 渲染侧只能 import() 一个 URL —— 少这一条，插件面板永远挂不上（加载器判 no-executable-route）。 */
  handle('plugin:uiUrl', async (payload) => {
    const bad = needId(payload);
    if (bad) return pluginHostModule.fail('BAD_ARGS', bad);
    await pluginReady;
    return pluginHost.uiUrl(payload.id);
  });
}

function registerIpc() {
  registerPluginIpc();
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
    // 点号是「版本后缀」用的（quote.trade / quote.truck），斜杠与 .. 一律剔掉，防路径穿越
    const kind = String(payload.kind || '').replace(/\.\./g, '').replace(/[^a-z0-9_.-]/gi, '');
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

  /* 导入来件解析通道（#147）。与 template:parse **并列且独立**：
   * template:parse 产「版面模板」（背景图 + 文字块 + 字段绑定，模板面板在用），
   * 本通道产「可编辑字段候选」（{ok, kind, fields, confidence, warnings, ignored, source}）。
   * 不共享状态、不改对方契约。
   * 异常隔离两层：import-parse.js 内部已兜住所有解析器异常；这里再兜一层，
   * 保证无论传进来什么，IPC 都不把异常冒到主进程顶层。 */
  /* #168 导入的 AI 结构化调用器。
   * 与 ai:ask（:1812）走**同一条**通道，但这里要拿到「通道名 + 积分 + 原始错误」三者，
   * 所以单独收一次，而不是复用 ai:ask 的返回值形状（它把 credit 塞在同一个对象里，
   * 且 DeepSeek 分支没有 credit 键——正好符合 H3，直接透传即可）。
   * 两条硬边界：
   *   - 冒烟测试不烧额度：IS_SMOKE_TEST 时直接回 ok:false，让上层降级为本地，并标 smoke-test；
   *   - 自费兜底只看设置里现有的「允许 DeepSeek 兜底」，不为导入新开开关、不默认打开。 */
  async function callImportAi(question) {
    if (IS_SMOKE_TEST) return { ok: false, error: '冒烟测试不调用 AI（不烧额度）', engine: 'none' };
    try {
      const bridge = accioBridge.status();
      if (bridge.configured) {
        /* #168 实测（真实 PI，Accio 通道，prompt 78,828 tokens / 77,568 命中缓存）：
         * 一次导入抽取耗时 **33.29 s**。沿用模板那条的 20 s 会让每次真实导入都超时降级，
         * 功能等于没接上。故导入这条默认放到 60 s；仍可用 YANJIE_AI_IMPORT_TIMEOUT 收窄或放宽。
         * 注意：超时也是**显式降级**（degraded + 原因原文），不会静默只解析半份。 */
        const timeout = Number(process.env.YANJIE_AI_IMPORT_TIMEOUT) > 0
          ? Number(process.env.YANJIE_AI_IMPORT_TIMEOUT)
          : 60000;
        const accio = await withTimeout(askAccio(question, {}), timeout, 'AI 超时');
        if (accio && accio.ok && String(accio.text || '').trim()) {
          return { ok: true, text: accio.text, engine: 'Accio', credit: accio.credit || null, usage: accio.usage || null };
        }
        if (accio && accio.error && !/超时/.test(String(accio.error))) {
          return { ok: false, error: String(accio.error), engine: 'none' };
        }
        if (accio && accio.error) return { ok: false, error: String(accio.error), engine: 'none' };
      }
      const config = readDeepseekConfig();
      if (!config.fallbackToDeepseek) {
        return {
          ok: false,
          engine: 'none',
          error: 'Accio 通道没有返回结果，且未允许 DeepSeek 自费兜底（可在设置里打开「允许 DeepSeek 兜底」）',
        };
      }
      if (config.disconnected) return { ok: false, engine: 'none', error: '已断开 DeepSeek 连接' };
      const apiKey = decryptSecret(config.apiKey);
      if (!apiKey) return { ok: false, engine: 'none', error: '已允许 DeepSeek 兜底，但本机还没保存 Key' };
      /* 导入要**完整 JSON**，2048 tokens 会把多行明细截断成半截对象，
       * 这里给到接口上限 4096（callDeepseekText 内部还会再夹一次）。 */
      const text = await callDeepseekText([{ role: 'user', content: question }], { maxTokens: 4096, temperature: 0.1 });
      /* H3：DeepSeek 没有 credit，这里**不造** credit，交由上层让面板印「不适用（自费通道）」 */
      return { ok: true, text, engine: 'DeepSeek' };
    } catch (error) {
      return { ok: false, engine: 'none', error: String((error && error.message) || error) };
    }
  }

  /* #206 图片来件：把「图片 → OCR 文字块」这一步**注入**给 import-parse，
   * 而不是让它自己 require Electron —— 那边是纯 Node，能直接 node audit/xxx.js 跑。
   * 这里复用 image-template.js 已有的 Windows OCR（不引新依赖、不打包外挂）。
   * 永不抛错：读不出来就回 ok:false + 中文原因，由 import-parse 变成结构化空结果。 */
  async function readImportImageText(filePath) {
    const out = await parseImageTemplate(filePath);
    if (!out || !out.ok) {
      return {
        ok: false,
        code: 'IMAGE_UNREADABLE',
        reason: '图片读不出来',
        message: (out && out.message) || '这张图片读不出来，换一张或先转成 jpg / png。',
      };
    }
    return {
      ok: true,
      blocks: out.blocks || [],
      width: out.width,
      height: out.height,
      ocr: out.ocr,
      recognised: out.recognised,
    };
  }

  ipcMain.handle('import:parse', async (_event, payload) => {
    const req = typeof payload === 'string' ? { filePath: payload } : payload || {};
    const filePath = typeof req.filePath === 'string' ? req.filePath : '';
    const docType = req.docType === 'pi' ? 'pi' : 'quote';
    try {
      /* #168：本地抽文本 → AI 结构化 → 置信度本地算 → 任何一步失败都降级为本地。
       * parseImportFileWithAi 内部已兜住所有异常并保留 #147 的老字段，面板不必改。
       * #206：多带一个 deps，图片靠它拿 OCR；非图片格式完全不碰这个参数。 */
      return await importParse.parseImportFileWithAi(filePath, docType, callImportAi, {
        readImageText: readImportImageText,
      });
    } catch (error) {
      return {
        ok: false,
        code: 'IPC_ERROR',
        reason: '解析失败',
        message: `解析通道出错：${String((error && error.message) || error)}`,
        docType,
        fields: {},
        confidence: {},
        sources: {},
        warnings: [],
        ignored: [],
        unmapped: [],
        channel: 'local',
        channelLabel: '本地解析',
        credit: null,
        degraded: true,
        degradeReason: 'IPC 出错，已退回本地结果',
      };
    }
  });

  ipcMain.handle('template:parse', async (_event, filePath) => {
    try {
      if (!filePath || !fs.existsSync(filePath)) return { ok: false, message: '文件不存在' };
      const ext = path.extname(filePath).toLowerCase();
      const name = path.basename(filePath, ext);
      // 图片走「图生模板」：拆版式 + OCR 猜字段，不抽纯文本
      if (['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif'].includes(ext)) {
        const local = await parseImageTemplate(filePath);
        if (!local.ok) return local;
        // 冒烟测试不烧额度，也避免把 20s 超时带进断言
        if (IS_SMOKE_TEST) return { ...local, ai: { ok: false, reason: 'smoke-test' } };
        // AI 只补字段语义，失败不阻断：本地结果照常返回，前端据 ai.ok 提示「本次为本地识别」
        let ai;
        try {
          ai = await aiParseTemplate(filePath, local);
        } catch (error) {
          ai = { ok: false, reason: String((error && error.message) || error) };
        }
        return { ...local, ai };
      }
      let text = '';
      /* xlsx 额外带回坐标表：第 2 步铺版式块直接用，不再二次解包。
       * 文本解析这条路仍然不走 Accio（AI 只补字段语义，不生成版式、不上传整份文件）。 */
      let sheet = null;
      if (ext === '.csv' || ext === '.txt') text = fs.readFileSync(filePath, 'utf8');
      else if (ext === '.xlsx') {
        sheet = await readXlsxSheet(filePath);
        if (!sheet.ok) return sheet;
        text = sheet.text;
      } else if (ext === '.pdf') text = readPdfText(filePath);
      else if (ext === '.xls') return { ok: false, message: '旧版 .xls 需要先另存为 .xlsx' };
      else return { ok: false, message: '暂不支持 ' + ext };
      return {
        ok: true,
        chars: text.length,
        text: text.slice(0, 4000),
        fields: detectDocFields(text, sheet && sheet.rows),
        name,
        ...(sheet
          ? {
              rows: sheet.rows,
              cells: sheet.cells,
              merges: sheet.merges,
              colWidths: sheet.colWidths,
              rowHeights: sheet.rowHeights,
              dimension: sheet.dimension,
              sheet: sheet.sheet,
              /* 第 2 步：坐标 → 版式块。渲染侧拿它铺纸面，不用再解一次包。
               * xlsx 这条路仍然不经过 Accio（AI 只补语义，不生成版式）。 */
              layout: buildSheetLayout(sheet),
            }
          : {}),
      };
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
      /* #162：改走 resolveExportDirectory()，与 PDF 导出共用同一道隔离闸。
       * 原来直接调 loadExportDirectory()，那个函数不读 YANJIE_TEST_EXPORT_DIR，
       * 冒烟就会把模板包写进用户真实的 Documents\言界单据。正常运行时两者等价
       * （都返回设置目录），所以保存行为不变。 */
      const dir = resolveExportDirectory().dir;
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
  /* main-start-clean 的基线：本轮开始前 main-crash.log 有多少字节。
   * 断言要求它一分不长 —— 崩过就该红，不管是 require 阶段崩还是运行期崩。 */
  const crashLogPath = path.join(app.getPath('userData'), 'main-crash.log');
  const crashLogBaseline = (() => {
    try {
      return fs.statSync(crashLogPath).size;
    } catch (error) {
      return 0;
    }
  })();
  win.show();
  win.moveTop();
  win.focus();
  /* 渲染进程被杀时，后面所有断言会连锁报「frame disposed」，但根因不会留在日志里。
   * 这三行就是把根因留下来 —— 否则「断言红了」和「进程崩了」分不开。 */
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[smoke] render-process-gone: ' + JSON.stringify(details || {}));
  });
  win.webContents.on('unresponsive', () => {
    console.error('[smoke] renderer unresponsive');
  });
  win.webContents.on('did-fail-load', (_event, code, desc, url) => {
    console.error('[smoke] did-fail-load: ' + code + ' ' + desc + ' ' + String(url || ''));
  });
  /* 主进程取渲染器的命名空间键：当前模式存在渲染器 localStorage 里，主进程没有 window。
   * #93 把 DRAFT_KEY 直接写成 window.YanJieMode…… → ReferenceError: window is not defined，
   * 断言从第 63 条起整段没执行（completed=false）。统一改成问渲染器要一次键，
   * 问不到才退回老键——绝不能让整轮冒烟陪葬。 */
  const rendererKey = async (name, fallback) => {
    try {
      const k = await win.webContents.executeJavaScript(
        `(window.YanJieMode ? window.YanJieMode.key(${JSON.stringify(name)}) : null)`
      );
      if (typeof k === 'string' && k) return k;
    } catch (ignored) { /* 渲染器未就绪：退回老键 */ }
    return fallback;
  };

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
  /* 增量落盘：整跑被撞断（渲染进程崩溃、页面导航）时，已经跑过的断言必须还在盘上。
   * 历史上出过「进程退出码 0、断言 JSON 不存在」，等于没有任何可复核证据。 */
  const flushAssertions = () => {
    try {
      fs.writeFileSync(path.join(SMOKE_DIR, 'smoke-assertions.json'), JSON.stringify(assertions, null, 2), 'utf8');
    } catch (error) {
      /* 写盘失败不打断断言本身 */
    }
  };
  const flushTimer = setInterval(flushAssertions, 3000);

  /* 运行元数据：区分「跑完了」和「被外部杀掉」。
   * 只看 smoke-assertions.json 分不出来 —— 进程被 taskkill / Stop-Process 按名杀掉时，
   * 断言文件是完整的，但剩下的一段根本没跑。completed=false 才是实话。 */
  const startedAt = new Date().toISOString();
  let smokeCompleted = false;
  const writeRunMeta = (extra) => {
    try {
      fs.writeFileSync(
        path.join(SMOKE_DIR, 'smoke-run-meta.json'),
        JSON.stringify(
          Object.assign(
            {
              pid: process.pid,
              startedAt,
              updatedAt: new Date().toISOString(),
              assertions: assertions.length,
              failed: assertions.filter((a) => a.ok !== true).length,
              completed: smokeCompleted,
              userDataDir: USER_DATA_DIR,
              userDataIsolated: USER_DATA_ISOLATED,
            },
            extra || {}
          ),
          null,
          2
        ),
        'utf8'
      );
    } catch (error) {
      /* 元数据写不了不影响断言 */
    }
  };
  process.once('exit', (code) => {
    writeRunMeta({ terminatedBeforeCompletion: !smokeCompleted, exitCode: code });
    console.error('[smoke] process exit code=' + code + ' completed=' + smokeCompleted + ' assertions=' + assertions.length);
  });

  /* 逐用例前置体检：帧是在**上一个用例**里被弄没的，事后补救来不及（重载的是已经失效的窗口）。
   * 每跑一条之前先探一次；探不到就先 reload，还不行就重建窗口，重建后**继续跑剩下的**，不终止整轮。 */
  const probeRenderer = async () => {
    try {
      if (!win || win.isDestroyed()) return false;
      const wc = win.webContents;
      if (!wc || wc.isDestroyed()) return false;
      return (await wc.executeJavaScript('1')) === 1;
    } catch (error) {
      return false;
    }
  };
  const ensureRenderer = async () => {
    if (await probeRenderer()) return { ok: true, recovered: '' };
    console.error('[smoke] renderer probe failed, attempting recovery');
    try {
      const wc = win.webContents;
      const loaded = new Promise((resolve) => wc.once('did-finish-load', resolve));
      wc.reload();
      await Promise.race([loaded, new Promise((resolve) => setTimeout(resolve, 15000))]);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      if (await probeRenderer()) return { ok: true, recovered: 'reload' };
    } catch (error) {
      console.error('[smoke] reload recovery failed: ' + (error && error.message));
    }
    try {
      if (win && !win.isDestroyed()) win.destroy();
      createWindow();
      win = mainWindow;
      await waitForRendererApi(win).catch(() => false);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (await probeRenderer()) return { ok: true, recovered: 'recreate' };
    } catch (error) {
      console.error('[smoke] window recreate failed: ' + (error && error.message));
    }
    return { ok: false, recovered: '' };
  };

  const runCheck = async (name, script) => {
    let record;
    const health = await ensureRenderer();
    if (!health.ok) {
      record = { name, ok: false, error: 'renderer_unavailable' };
      assertions.push(record);
      flushAssertions();
      console.log('[smoke] check ' + name + ': ' + JSON.stringify(record));
      return record;
    }
    try {
      const value = await win.webContents.executeJavaScript(script);
      record = { name, ok: Boolean(value && value.ok !== false), value };
      /* #126：断言若带回整份纸面文本（dump），一律落盘成文件，JSON 里只留路径。
       * 起因：打包态那条红项只留了 lenDelta 40/36，隔天已经没人知道差的是哪一句。
       * 文件名 <name>-before-<lang>.txt / <name>-after-<lang>.txt，落在 SMOKE_DIR。 */
      if (value && value.dump && typeof value.dump === 'object') {
        /* 默认落在 SMOKE_DIR，但打包态那次 SMOKE_DIR 在 %TEMP%，跑完就被清掉，
         * 于是又回到「知道差多少字、不知道差哪句」。改成允许外部指定落点。 */
        const dumpDir = process.env.YANJIE_SMOKE_DUMP_DIR || SMOKE_DIR;
        try {
          fs.mkdirSync(dumpDir, { recursive: true });
        } catch (error) {
          /* 建不出来就退回 SMOKE_DIR，别让断言本身挂掉 */
        }
        const files = {};
        const perLang = {};
        for (const side of ['before', 'after']) {
          const bag = value.dump[side];
          if (!bag || typeof bag !== 'object') continue;
          const langs = Object.keys(bag);
          /* 合并版：<name>-before.txt / <name>-after.txt，一份看全六语 */
          const merged = langs
            .map((lang) => '===== [' + lang + '] len=' + String(bag[lang] == null ? '' : bag[lang]).length + ' =====\n' + String(bag[lang] == null ? '' : bag[lang]))
            .join('\n\n');
          const mainFile = path.join(dumpDir, name + '-' + side + '.txt');
          try {
            fs.writeFileSync(mainFile, merged, 'utf8');
            files[side] = mainFile;
          } catch (error) {
            files[side] = 'write-failed: ' + (error && error.message);
          }
          for (const lang of langs) {
            const one = path.join(dumpDir, name + '-' + side + '-' + lang + '.txt');
            try {
              fs.writeFileSync(one, String(bag[lang] == null ? '' : bag[lang]), 'utf8');
              perLang[side + '.' + lang] = one;
            } catch (error) {
              perLang[side + '.' + lang] = 'write-failed: ' + (error && error.message);
            }
          }
        }
        value.dumpFiles = Object.assign({}, files, { perLang: perLang, dumpDir: dumpDir });
        delete value.dump;
      }
    } catch (error) {
      record = { name, ok: false, error: String(error && error.message) };
    }
    if (health.recovered) record.recovered = health.recovered;
    assertions.push(record);
    flushAssertions();
    console.log('[smoke] check ' + name + ': ' + JSON.stringify(record));
    return record;
  };

  /* ==== 第 0 条：主进程能不能干净起来 ==========================================
   * 为什么必须排最前：主进程在 require 阶段就抛错时（真实发生过
   * `ReferenceError: stripCountrySuffix is not defined`），应用只有一个报错弹窗、没有界面。
   * 如果这条排在后面，现场看到的是「几十条突然全红」，分不清是功能坏了还是根本没起来。
   * 起不来就没有后面的事，所以先给一个明确的结论。 */
  {
    const NAME = 'main-start-clean';
    let ns = { error: 'renderer_unavailable' };
    try {
      if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
        ns = await win.webContents.executeJavaScript(`(() => ({
          quoteApp: typeof window.QuoteApp,
          piApp: typeof window.PIApp,
          docApp: typeof window.DocApp,
          docNo: typeof window.YanJieDocNo,
          extern: typeof window.Extern,
          testApi: typeof window.__YJ_TEST__,
          readyState: document.readyState,
          title: document.title,
          bodyChars: (document.body && document.body.innerText || '').length,
        }))()`);
      }
    } catch (error) {
      ns = { error: String(error && error.message) };
    }

    let crashBytes = 0;
    try {
      crashBytes = fs.statSync(crashLogPath).size;
    } catch (error) {
      crashBytes = 0;
    }

    /* 任务书里写的是 window.YanJieQuote —— 仓库里**没有**这个全局（实测 src 全量检索 0 命中），
     * 真正存在的是 QuoteApp / PIApp / DocApp / YanJieDocNo。按真实名字判，否则会假红。 */
    const checks = {
      noUncaughtException: MAIN_UNCAUGHT.length === 0,
      crashLogUnchanged: crashBytes === crashLogBaseline,
      didFinishLoad: MAIN_DID_FINISH_LOAD >= 1,
      quoteNamespace: ns && ns.quoteApp === 'object',
      piNamespace: ns && ns.piApp === 'object',
      docNoNamespace: ns && ns.docNo === 'object',
      externNamespace: ns && ns.extern === 'object',
      testApiPresent: ns && ns.testApi === 'object',
      pageRendered: ns && ns.bodyChars > 200 && ns.readyState === 'complete',
    };
    const ok = Object.keys(checks).every((key) => checks[key] === true);
    assertions.push({
      name: NAME,
      ok,
      value: {
        ok,
        checks,
        appVersion: app.getVersion(),
        electronVersion: process.versions.electron,
        chromeVersion: process.versions.chrome,
        nodeVersion: process.versions.node,
        packaged: app.isPackaged,
        userDataDir: USER_DATA_DIR,
        uncaught: MAIN_UNCAUGHT.slice(0, 5),
        crashLog: { path: crashLogPath, baseline: crashLogBaseline, now: crashBytes },
        didFinishLoadCount: MAIN_DID_FINISH_LOAD,
        namespaces: ns,
      },
    });
    flushAssertions();
    console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok, checks, appVersion: app.getVersion(), electron: process.versions.electron }));
  }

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
           // 1.12.21 起「尾款」统一译为 final payment（纸面合计行本来就是 FINAL PAYMENT），
           // 旧译 balance 保留兼容，但两者都不到才算失败
           /deposit, (?:balance|final payment) before shipment/i.test(text) &&
          /within 30 days after receipt of deposit/i.test(text) &&
          text.indexOf('Lagos') >= 0 &&
          pdfHtml.indexOf('Dump Truck') >= 0 &&
          pdfHtml.indexOf('自卸车') < 0 &&
          excelText.indexOf('Dump Truck') >= 0 &&
          excelText.indexOf('自卸车') < 0,
         residue: window.QuoteApp.getI18nResidue(),
         // 判据按口径改词后仍要能看出实际用的是哪个译法
         paymentPhrase: (text.match(/deposit, (?:balance|final payment) before shipment/i) || [''])[0],
         hasOldBalanceWord: /deposit, balance before shipment/i.test(text),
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

  /* #91：固定单价（mode='price'）的行不承接费用池，CIF 总额只剩车钱。
   * 车价 97,090 + 运费 13,500 + 保险 14.93 = 110,604.93。
   * 这条断言在改代码前必须为红、改后为绿，用来锁住「总额 = 车价×数量」不再回来。 */
  await runCheck(
    'quote-cif-total-includes-fees',
    `(async function () {
      const setValue = function (selector, value) {
        const el = document.querySelector(selector);
        if (!el) throw new Error('missing ' + selector);
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const priceBtn = document.querySelector('[data-item-mode="price"]');
      if (!priceBtn) throw new Error('missing [data-item-mode=price]');
      priceBtn.click();
      await new Promise(function (r) { setTimeout(r, 250); });
      setValue('[data-item-field="qty"]', '1');
      setValue('[data-item-field="price"]', '97090');
      setValue('#quoteDomesticFee', '0');
      setValue('#quoteFreight', '13500');
      setValue('#quoteInsurance', '14.93');
      setValue('#quoteDuty', '0');
      setValue('#quoteOther', '0');
      setValue('#quoteProfit', '0');
      setValue('#quoteDiscount', '0');
      const term = document.getElementById('quoteTradeTerm');
      term.value = 'CIF';
      term.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(function (r) { setTimeout(r, 300); });
      const m = window.QuoteApp.getComputed();
      const expect = 110604.93;
      const result = {
        ok: Math.abs(m.total - expect) < 0.02,
        subtotal: m.subtotal,
        total: m.total,
        expect: expect,
        delta: Math.round((m.total - expect) * 100) / 100,
        fixedUnitPrice: m.items.length ? m.items[0].unitPrice : null,
      };
      /* 收尾复原：这些断言共用一个 app 实例，留在「固定单价」会把后面的用例带偏 */
      const costBtn = document.querySelector('[data-item-mode="cost"]');
      if (costBtn) costBtn.click();
      await new Promise(function (r) { setTimeout(r, 150); });
      return result;
    })()`
  );

  /* ==== #98 费用单独列行（三条，口径 FEE-LINES-SPEC.md）=========================
   * 共同前提：这几条共用一个 app 实例，**每条都自带收尾复原**（关开关、回固定单价），
   * 否则会把后面的 freight / deposit 用例带偏——#91 就是靠 costBtn.click() 复原才没串。
   * 注入脚本里一律不用反斜杠（换行用 String.fromCharCode(10)），
   * 模板字符串会把 \n 解析成真换行，历史上因此出现过 "Script failed to execute"。 */

  // ① 开：每一行都要印出来，且 Σ(行) 恒等于 feeNotInSubtotal，合计仍由算法给
  await runCheck(
    'quote-fee-lines-sum',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const setV = function (sel, v) {
        const el = document.querySelector(sel);
        if (!el) throw new Error('missing ' + sel);
        el.value = String(v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const Q = window.QuoteApp;
      window.__YJ_TEST__.activate('quote');
      await wait(200);
      const priceBtn = document.querySelector('[data-item-mode="price"]');
      if (priceBtn) priceBtn.click();
      await wait(250);
      setV('[data-item-field="qty"]', '1');
      setV('[data-item-field="price"]', '161500');
      setV('#quoteDomesticFee', '0');
      setV('#quoteFreight', '13500');
      setV('#quoteInsurance', '14.93');
      setV('#quoteDuty', '0');
      setV('#quoteOther', '200');
      setV('#quoteProfit', '0');
      setV('#quoteDiscount', '0');
      const term = document.getElementById('quoteTradeTerm');
      if (term) { term.value = 'CIF'; term.dispatchEvent(new Event('change', { bubbles: true })); }
      Q.setPreviewLanguage('zh');
      await wait(350);

      const toggle = document.getElementById('quoteFeesItemized');
      if (!toggle) throw new Error('missing #quoteFeesItemized');
      if (toggle.getAttribute('aria-pressed') !== 'true') { toggle.click(); await wait(400); }

      const info = Q.getFeesItemized();
      const m = Q.getComputed();
      const lines = (m.feeLines || []).map(function (l) { return { key: l.key, amount: l.amount }; });
      const sum = Math.round(lines.reduce(function (s, l) { return s + l.amount; }, 0) * 100) / 100;
      const fee = Math.round(Number(m.feeNotInSubtotal) * 100) / 100;
      const paper = Q.getPreviewText();
      const labelMap = {
        freight: ['海运费', 'Freight'],
        insurance: ['保险费', 'Insurance'],
        domestic: ['内陆及报关费用', 'Inland & Customs Charges'],
        other: ['其他费用', 'Other Charges'],
        duty: ['进口关税', 'Import Duty'],
      };
      const missingOnPaper = [];
      lines.forEach(function (l) {
        const cands = labelMap[l.key] || [];
        if (!cands.length) return;
        const hit = cands.some(function (t) { return paper.indexOf(t) >= 0; });
        if (!hit) missingOnPaper.push(l.key);
      });
      let shownTotal = false;
      lines.forEach(function (l) {
        const money = Number(l.amount).toFixed(2);
        if (paper.split(',').join('').indexOf(money) >= 0) shownTotal = true;
      });
      const totalClean = paper.split(',').join('');
      const totalPrinted = totalClean.indexOf(Number(m.total).toFixed(2)) >= 0;
      const identityOk = Math.abs(Number(m.total) - (Number(m.subtotal) + fee - Number(m.discount || 0))) <= 0.01;

      if (toggle.getAttribute('aria-pressed') === 'true') { toggle.click(); await wait(300); }
      const restored = Q.getFeesItemized();

      return {
        ok:
          info.enabled === true &&
          lines.length >= 3 &&
          Math.abs(sum - fee) <= 0.01 &&
          identityOk &&
          missingOnPaper.length === 0 &&
          shownTotal === true &&
          totalPrinted === true &&
          restored.enabled === false,
        enabled: info.enabled,
        feeNotInSubtotal: fee,
        lineSum: sum,
        sumDelta: Math.round((sum - fee) * 100) / 100,
        lineCount: lines.length,
        lines: lines,
        subtotal: m.subtotal,
        discount: m.discount,
        total: m.total,
        totalIdentityOk: identityOk,
        missingOnPaper: missingOnPaper,
        lineAmountOnPaper: shownTotal,
        totalOnPaper: totalPrinted,
        restoredEnabled: restored.enabled,
      };
    })()`
  );

  // ② 关：六语纸面与「开→关」往返后逐字相等，且一个字都不出现费用行名
  /* #126 取样确定化（判定一个字没放宽：same 六语全 true、lenDelta 全 0）。
   *
   * 为什么要改：这条在打包态红了两轮，lenDelta 分别为 es+40/fr+36 与 es+83/fr+47，
   * 每次数都不一样；版式冻结 prefetch 的对照实验（run126b）拿到六语 delta=0，
   * 说明开关本身干净，红的是「两次取样之间机翻落地」——原实现第一趟只等 250ms 就采，
   * 而备注句大约 3 秒后才变成译文（版式实测 unresolved 3→0）。
   *
   * 两条路为什么选「等静默」而不是「冻结 prefetch」：
   *   冻结 prefetch 快且稳，但它测的是一个用户永远看不到的状态——把「渲染完自己又改字」
   *   这类真缺陷一并冻掉，正好掩盖了我们要防的东西。等静默采的是用户真正会导出的那一版。
   *   代价是慢（六语各等一次落定），所以下面加了暖场 + 最多 3 次整轮重采来摊薄。
   *
   * 静默判据：间隔 350ms 轮询，连续 4 次「纸面全文 + QuoteI18n.stats() + blocked/unresolved」完全不变
   * 才算静默；单语超时 7s 判 settled=false，并把当时 stats 原样带回。
   * 外加一道总闸：整轮采样首尾 stats 若有变化（说明机翻中途落地），整轮重采，最多 3 次。
   * 失败必留证：before/after 六语全文通过 dump 交给主进程写文件，路径回填 dumpFiles。 */
  await runCheck(
    'quote-fee-lines-off-identical',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const Q = window.QuoteApp;
      const I18N = window.QuoteI18n || null;
      window.__YJ_TEST__.activate('quote');
      await wait(200);
      const toggle = document.getElementById('quoteFeesItemized');
      if (!toggle) throw new Error('missing #quoteFeesItemized');
      if (toggle.getAttribute('aria-pressed') === 'true') { toggle.click(); await wait(320); }

      const langs = ['zh', 'en', 'es', 'fr', 'ru', 'ar'];
      const banned = ['海运费', 'Freight', 'Flete', 'Fret', 'Фрахт', 'أجرة الشحن',
                      '保险费', 'Insurance', 'Prima de Seguro', 'Prime d',
                      'Страховая премия', 'قسط التأمين'];
      const POLL_MS = 350;
      const STABLE_POLLS = 4;
      const TIMEOUT_MS = 7000;

      const statsOf = function () { try { return I18N && I18N.stats ? I18N.stats() : null; } catch (e) { return null; } };
      const statsKey = function () { var s = statsOf(); return s ? JSON.stringify(s) : 'no-stats'; };
      const langState = function (lang) {
        var blocked = [];
        var unresolved = [];
        try { blocked = I18N && I18N.blocked ? I18N.blocked() : []; } catch (e) {}
        try { unresolved = I18N && I18N.unresolvedTexts ? I18N.unresolvedTexts(lang) : []; } catch (e) {}
        return { blocked: blocked.slice ? blocked.slice() : [], unresolved: unresolved.length || 0 };
      };

      /* 切到该语种，等到纸面不再变：连续 STABLE_POLLS 次轮询签名相同 */
      const settle = async function (lang) {
        Q.setPreviewLanguage(lang);
        var started = Date.now();
        var last = null;
        var stable = 0;
        var polls = 0;
        var text = '';
        while (Date.now() - started < TIMEOUT_MS) {
          await wait(POLL_MS);
          polls += 1;
          text = Q.getPreviewText() || '';
          var sig = text.length + '|' + text + '|' + statsKey() + '|' + JSON.stringify(langState(lang));
          if (sig === last) {
            stable += 1;
            if (stable >= STABLE_POLLS) break;
          } else {
            last = sig;
            stable = 0;
          }
        }
        return {
          text: text,
          settled: stable >= STABLE_POLLS,
          polls: polls,
          elapsed: Date.now() - started,
          stats: statsOf(),
          state: langState(lang),
        };
      };

      /* 暖场：先把六语各跑一遍，让 prefetch 把要翻的串都发出去，
         后面正式采样才可能真的静默（否则第一次必然边采边翻）。 */
      for (var w = 0; w < langs.length; w += 1) { await settle(langs[w]); }
      Q.setPreviewLanguage('zh');
      await settle('zh');

      var attempts = [];
      var finalData = null;

      for (var attempt = 1; attempt <= 3; attempt += 1) {
        var statsStart = statsKey();
        var before = {};
        var after = {};
        var beforeMeta = {};
        var afterMeta = {};

        for (var b = 0; b < langs.length; b += 1) {
          var rb = await settle(langs[b]);
          before[langs[b]] = rb.text;
          beforeMeta[langs[b]] = { settled: rb.settled, polls: rb.polls, elapsed: rb.elapsed, stats: rb.stats, state: rb.state };
        }

        /* 开 → 关 往返 */
        Q.setPreviewLanguage('zh');
        await settle('zh');
        toggle.click();
        await wait(350);
        toggle.click();
        await wait(200);

        for (var a = 0; a < langs.length; a += 1) {
          var ra = await settle(langs[a]);
          after[langs[a]] = ra.text;
          afterMeta[langs[a]] = { settled: ra.settled, polls: ra.polls, elapsed: ra.elapsed, stats: ra.stats, state: ra.state };
        }
        Q.setPreviewLanguage('zh');
        await wait(150);

        var statsEnd = statsKey();
        var same = {};
        var lenDelta = {};
        langs.forEach(function (l) {
          same[l] = before[l] === after[l];
          lenDelta[l] = after[l].length - before[l].length;
        });
        var allSame = langs.every(function (l) { return same[l] === true; });
        var allSettled = langs.every(function (l) { return beforeMeta[l].settled && afterMeta[l].settled; });
        var statsChanged = statsStart !== statsEnd;

        attempts.push({
          attempt: attempt,
          allSame: allSame,
          allSettled: allSettled,
          statsChanged: statsChanged,
          lenDelta: lenDelta,
        });

        finalData = {
          before: before, after: after,
          beforeMeta: beforeMeta, afterMeta: afterMeta,
          same: same, lenDelta: lenDelta, allSame: allSame, allSettled: allSettled,
          statsStart: statsStart, statsEnd: statsEnd, statsChanged: statsChanged,
        };
        /* 纸面逐字相等就收工；只要不相等，就再来一轮（最多 3 轮）。
           第 3 轮仍不等，就用这一轮的原文作为失败证据。 */
        if (allSame && allSettled) break;
      }

      var hits = {};
      langs.forEach(function (l) {
        hits[l] = banned.filter(function (w) { return finalData.before[l].indexOf(w) >= 0; });
      });
      var info = Q.getFeesItemized();

      return {
        ok:
          langs.every(function (l) { return hits[l].length === 0 && finalData.same[l] === true; }) &&
          /* same===true 已蕴含 lenDelta===0，这里显式再写一遍，
             是为了让「六语全 true、delta 全 0」能逐项对上验收口径，不是额外放宽或收紧 */
          langs.every(function (l) { return finalData.lenDelta[l] === 0; }) &&
          /* 采样没等到静默就判红：这时候「恰好相等」不能算通过，
             因为我们根本没采到用户会导出的那一版 */
          finalData.allSettled === true &&
          info.enabled === false,
        hits: hits,
        same: finalData.same,
        lenDelta: finalData.lenDelta,
        restoredEnabled: info.enabled,
        sampling: {
          mode: 'quiescence',
          pollMs: POLL_MS,
          stablePolls: STABLE_POLLS,
          timeoutMs: TIMEOUT_MS,
          attempts: attempts,
          statsChangedInFinalPass: finalData.statsChanged,
        },
        settle: { before: finalData.beforeMeta, after: finalData.afterMeta },
        dump: { before: finalData.before, after: finalData.after },
      };
    })()`
  );

  // ③ 成本加成：费用已摊进单价 → 一行不印，但必须明说原因，不许静默
  await runCheck(
    'quote-fee-lines-cost-mode-empty',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const Q = window.QuoteApp;
      window.__YJ_TEST__.activate('quote');
      await wait(200);
      const toggle = document.getElementById('quoteFeesItemized');
      if (!toggle) throw new Error('missing #quoteFeesItemized');
      const costBtn = document.querySelector('[data-item-mode="cost"]');
      if (!costBtn) throw new Error('missing [data-item-mode=cost]');
      costBtn.click();
      await wait(350);
      if (toggle.getAttribute('aria-pressed') !== 'true') { toggle.click(); await wait(400); }

      const info = Q.getFeesItemized();
      const m = Q.getComputed();
      const note = document.getElementById('quoteFeeLinesNote');
      const noteShown = note ? note.hidden === false : false;
      const noteText = note ? String(note.textContent || '') : '';
      const paper = Q.getPreviewText();
      const banned = ['海运费', 'Freight', '保险费', 'Insurance'];
      const hits = banned.filter(function (w) { return paper.indexOf(w) >= 0; });

      if (toggle.getAttribute('aria-pressed') === 'true') { toggle.click(); await wait(280); }
      const priceBtn = document.querySelector('[data-item-mode="price"]');
      if (priceBtn) priceBtn.click();
      await wait(250);
      const restored = Q.getFeesItemized();

      return {
        ok:
          Number(m.feeNotInSubtotal) === 0 &&
          (m.feeLines || []).length === 0 &&
          info.spreadIntoUnit === true &&
          hits.length === 0 &&
          noteShown === true &&
          noteText.indexOf('已摊入单价') >= 0 &&
          restored.enabled === false,
        feeNotInSubtotal: m.feeNotInSubtotal,
        feeLinesCount: (m.feeLines || []).length,
        spreadIntoUnit: info.spreadIntoUnit,
        paperHits: hits,
        noteShown: noteShown,
        noteText: noteText,
        restoredEnabled: restored.enabled,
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
          // #111（Racyn 2026-12-07 拍板）：金额不再带货币符号，币种由表头 (USD) 承担。
          // 实测纸面：'DEPOSIT: 30% · 432.00' / 'FINAL PAYMENT: 70% · 1,008.00'
          text.indexOf('30% · 432.00') >= 0 &&
          text.indexOf('70% · 1,008.00') >= 0 &&
          text.indexOf('(USD)') >= 0 &&
          text.indexOf('$') < 0 &&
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
        /* #114 判据修正（只动这一行，真实漏译检查一个字没改）：
         * 原文是 residue.length === 0 ? CJK(text) === false : flagged 。
         * 问题在两边口径不一致——residue 是「纸面文本节点剥掉白名单之后还剩什么」
         * （src/quote.js:1218-1242 走 DOM，白名单 ['韩雪'] 在 :1203-1207），
         * 而 text 是 #quotePaper.innerText 原文、**没剥白名单**。
         * 于是纸面只剩「韩雪」（#123 定稿：人名故意不翻，翻了银行核不了）时，
         * residue=[] 而 text 含 CJK → 这条永远红，与"翻译不全"无关。
         *
         * 打包态实测（audit/run114b，把韩雪真的放进卖方联系人）：
         *   es/fr/ru/ar 纸面 cjk=4、全部是两处「韩雪」、residue=[] → oldOk=false，newOk=true
         *   en 纸面 residue=2（商品名/规格停在术语表半成品）→ 两种判据同为 true（有提示）
         * 负样本（塞入非白名单中文 + 把提示藏起来）→ oldOk=false、newOk=false，闸没被拆掉。
         *
         * 新写法：residue 为空即通过——它本身就是「纸面上没有未翻译中文」的权威口径；
         * 另外要求 #quotePaper 存在，免得纸面根本没渲染时被当成"干净"。 */
        ok: Boolean(document.getElementById('quotePaper')) && (residue.length === 0 ? true : flagged),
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

  /* #130 tpl-parse-xlsx：判据从「有返回就算过」改成「验真值」。
   *
   * 旧判据两个毛病：
   *   ① ok 只要求 parsed.ok && chars > 200——解析退化成半页也算过；
   *   ② value.fields 写的是 Object.keys(fields)，而 detectDocFields（:7224）返回的是
   *      **字符串数组**，Object.keys 拿到的是 ["0"…"9"] 下标，于是「10 个字段」恒成立、
   *      与真实字段名无关。1.12.25 上这条断言就这样一路绿灯，属假通过。
   *
   * 期望值来自真机实测（2026-12-08，dist 打包态 = origin/main 2bcc158，
   * 取证脚本 audit/run128-xlsx.js，结果 audit/run128-sample/xlsx-real.json）：
   *   被测文件 = 包内资产 assets/templates/sample-pi-isuzu.xlsx（543,910 B，sha256 6DB61858…）
   *   chars = 1672、fields = 10 条中文名、layout.blocks = 34 块
   *
   * 两处必须写清的口径：
   *   · 桌面真件 PI_G20261125_LightCargoTruck_1Unit_CIF_Tanga.xlsx（544,064 B，sha256 62DACA44…）
   *     与包内这份不是同一文件，真件 chars = 2096。断言只能读包内资产（audit/ 不进包），
   *     所以期望值按包内那份定，不按真件定。
   *   · 真字段数 10 与旧口径那 10 个下标数值相同，纯属巧合——只比条数拦不住假通过，
   *     真正杀死它的是「每条必须是非空字符串且不是纯数字」。
   *
   * 阈值只对这份 fixture 成立；换样张则 chars / fields / blocks 都要重取。 */
  const XLSX_EXPECT = { chars: 1672, fields: 10, blocks: 34 };
  const judgeXlsxParse = (parsed) => {
    const fields = parsed && parsed.fields;
    const layout = parsed && parsed.layout;
    const blocks = layout && Array.isArray(layout.blocks) ? layout.blocks : null;
    const first = blocks && blocks.length ? blocks[0] : null;
    const namesOk =
      Array.isArray(fields) &&
      fields.length === XLSX_EXPECT.fields &&
      fields.every((f) => typeof f === 'string' && f.trim() !== '' && !/^\d+$/.test(f));
    const charsOk = Boolean(parsed) && parsed.chars === XLSX_EXPECT.chars;
    const geomOk =
      Array.isArray(blocks) &&
      blocks.length === XLSX_EXPECT.blocks &&
      Boolean(first) &&
      ['id', 'zone', 'x', 'y', 'w', 'h'].every((k) => Object.prototype.hasOwnProperty.call(first, k)) &&
      ['x', 'y', 'w', 'h'].every((k) => typeof first[k] === 'number' && Number.isFinite(first[k]));
    return {
      ok: Boolean(parsed && parsed.ok && namesOk && charsOk && geomOk),
      namesOk: namesOk,
      charsOk: charsOk,
      geomOk: geomOk,
      fieldsLen: Array.isArray(fields) ? fields.length : -1,
      blocksLen: Array.isArray(blocks) ? blocks.length : -1,
    };
  };
  // 真实 PI 的 xlsx 能被当成模板投喂（字段识别 + 文本抽取 + 版式几何）
  {
    const sample = path.join(__dirname, '..', 'assets', 'templates', 'sample-pi-isuzu.xlsx');
    try {
      const parsed = await win.webContents.executeJavaScript(
        `window.desktop.parseTemplateFile(${JSON.stringify(sample)})`
      );
      const judged = judgeXlsxParse(parsed);
      assertions.push({
        name: 'tpl-parse-xlsx',
        ok: judged.ok,
        value: {
          ok: Boolean(parsed && parsed.ok),
          chars: parsed && parsed.chars,
          fields: Array.isArray(parsed && parsed.fields) ? parsed.fields.slice() : null,
          fieldsLen: judged.fieldsLen,
          blocksLen: judged.blocksLen,
          namesOk: judged.namesOk,
          charsOk: judged.charsOk,
          geomOk: judged.geomOk,
          expect: XLSX_EXPECT,
        },
      });
      console.log(
        '[smoke] check tpl-parse-xlsx: ' +
          JSON.stringify({
            ok: judged.ok,
            chars: parsed && parsed.chars,
            fieldsLen: judged.fieldsLen,
            blocksLen: judged.blocksLen,
            namesOk: judged.namesOk,
            charsOk: judged.charsOk,
            geomOk: judged.geomOk,
          })
      );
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
    /* #162：文件名带 pid + 时间戳，不再用固定名 smoke-template-pack.json。
     * 两个原因：① 固定名的崩溃残留会顶着用户可能真存的同名文件；② 旧代码清理是
     * unlinkSync 盲删 —— 用户真存过同名模板包，冒烟就会把它删掉，这是数据丢失。
     * 现在只删「读回内容确实是本轮写的」那一份，其余一律不碰。 */
    const stamp = `${process.pid}-${Date.now()}`;
    const packName = `smoke-template-pack-${stamp}.json`;
    const packBody = JSON.stringify({
      app: 'YanJieDesk',
      kind: 'template-pack',
      version: 1,
      templates: [],
      smoke: stamp,
    });
    try {
      const res = await win.webContents.executeJavaScript(
        `window.desktop.savePack({ name: ${JSON.stringify(packName)}, text: ${JSON.stringify(packBody)} })`
      );
      let ok = false;
      let size = 0;
      let owned = false; // 读回校验：确认是本轮写的那一份，才允许删
      let removed = false;
      if (res && res.ok && res.path) {
        ok = fs.existsSync(res.path);
        if (ok) {
          size = fs.statSync(res.path).size;
          let back = '';
          try {
            back = fs.readFileSync(res.path, 'utf8');
          } catch {
            back = '';
          }
          owned = path.basename(res.path) === packName && back === packBody;
          if (owned) {
            try {
              fs.unlinkSync(res.path);
              removed = !fs.existsSync(res.path);
            } catch {
              removed = false;
            }
          }
        }
      }
      const testRoot = process.env.YANJIE_TEST_EXPORT_DIR
        ? path.resolve(process.env.YANJIE_TEST_EXPORT_DIR)
        : '';
      const inTestDir = Boolean(
        testRoot && res && res.path && path.resolve(res.path).startsWith(testRoot + path.sep)
      );
      assertions.push({
        name: 'tpl-pack-save',
        ok: Boolean(ok && size > 20),
        value: { path: res && res.path, size, owned, removed, inTestDir },
      });
      console.log('[smoke] check tpl-pack-save: ' + JSON.stringify({ ok, size, owned, removed, inTestDir }));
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
            /* 合计随 #83 保费基数一起变：104000 + 2600 + 117.26 = 106717.26。
             * 旧值 106,714.40 是保费仍按纯货值算时的合计。 */
            ok: /商业发票/.test(ci) && /Al Noor Trading/.test(ci) && /106717\.26|106,717\.26/.test(ci)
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
            /* 期望值按 #83 修正后的口径：保费基数 = 货值 + 运费。
             * CIF 合同价本身含运费（Incoterms 2020 CIF A5），保额不得低于合同价 110%，
             * 所以基数必须是 104000 + 2600 = 106600，保费 106600 × 110% × 0.1% = 117.26。
             * 旧值 114.4 是把基数当成纯货值 104000 算出来的，少投保 2.44%。
             * 合计不变式：104000 + 2600 + 117.26 = 106717.26（manual 侧 120 / 106720 仍须通过，
             * 用来证明运费一直在合计里、只有保费基数改过）。 */
            ok: autoModel.insurance === 117.26 && autoModel.total === 106717.26 && shown === '117.26'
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
      // 1.12.21 起原产国改为可选项：留空则抬头该行与声明第 4 条整条不打印。
      // 所以先给一个值，确认「有值时分区标签在」；再清空确认「留空时整行消失」——两态都守，
      // 免得把一个可选项当成必填项去卡。
      pi.setData({ countryOrigin: 'China (CN)' });
      await new Promise(function (r) { setTimeout(r, 180); });
      const piText = (document.getElementById('piPaper') || {}).textContent || '';
      pi.setData({ countryOrigin: '' });
      await new Promise(function (r) { setTimeout(r, 180); });
      const piTextEmptyOrigin = (document.getElementById('piPaper') || {}).textContent || '';
      pi.setTab('quote');
      const quoteApp = window.QuoteApp || {};
      if (quoteApp.setPreviewLanguage) quoteApp.setPreviewLanguage('en');
      const quoteText = (document.getElementById('quotePaper') || {}).textContent || '';
       const piNeed = ['The Seller', 'Proforma Invoice No.', 'Country of Origin', 'Country of Destination', 'Declaration', 'SIGNATURE & DATE'];
       const quoteNeed = ['From', 'To', 'Reference No.', 'Terms of Delivery', 'Remark and Declaration'];
       const missingPi = piNeed.filter(function (t) { return piText.indexOf(t) < 0; });
       const missingQuote = quoteNeed.filter(function (t) { return quoteText.indexOf(t) < 0; });
       // 1.12.20 起 PI 抬头的买方区按客户模板改称「Invoice to」（pi.js:219），旧标签「The Buyer」不再打印。
       // 两种叫法任一出现即算买方区标题在场；其余 6 项（含 Country of Destination）仍严格逐字比对，不放宽。
       const buyerLabelOk = piText.indexOf('Invoice to') >= 0 || piText.indexOf('The Buyer') >= 0;
       if (!buyerLabelOk) missingPi.push('The Buyer|Invoice to');
       const originOptionalOk = piTextEmptyOrigin.indexOf('Country of Origin') < 0;
       return {
         ok: missingPi.length === 0 && missingQuote.length === 0 && piText.length > 200 && originOptionalOk,
         missingPi: missingPi,
         missingQuote: missingQuote,
         buyerLabelOk: buyerLabelOk,
         originOptionalOk: originOptionalOk,
         piLenWithOrigin: piText.length,
         piLenWithoutOrigin: piTextEmptyOrigin.length,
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

  /* ---- 散杂 / 滚装运费计算器：公式、实时联动、关闭不生效、删行不串、FOB 不写入、纸面零残留、持久化 ----
   * 全程走真实 DOM（点开关、派发 input/change），不直接调内部算钱函数，避免「断言测的是自己」。
   * 逐行计费吨 = max(体积, 重量)（或单一口径）；行金额 = round2(数量 × 计费吨 × 运价)；合计 = Σ行金额。 */
  await runCheck(
    'freight-calc-formula',
    `(async function () {
      const fire = function (el, type) { el.dispatchEvent(new Event(type, { bubbles: true })); };
      const setVal = function (el, v) { if (!el) return false; el.value = String(v); fire(el, 'input'); return true; };
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const A = window.QuoteApp;
      const near = function (a, b) { return Math.abs(Number(a) - Number(b)) < 0.005; };
      const trOf = function (id) {
        const list = document.querySelectorAll('#quoteFreightRows tr');
        for (let i = 0; i < list.length; i += 1) if (list[i].dataset.productId === id) return list[i];
        return null;
      };
      const setRow = function (id, field, value) {
        const tr = trOf(id);
        if (!tr) return false;
        return setVal(tr.querySelector('[data-qf-field="' + field + '"]'), value);
      };
      const clickMode = function (name) {
        const b = document.querySelector('[data-freight-mode="' + name + '"]');
        if (b) b.click();
      };
      const qtyInput = function () {
        return document.querySelector('#quoteItems .quote-item [data-item-field="qty"]');
      };
      const read = function (id) {
        const m = A.getComputed().freightCalc;
        const row = (m.rows || []).filter(function (r) { return r.productId === id; })[0] || {};
        return {
          billable: row.billable,
          amount: row.amount,
          total: m.total,
          mode: m.mode,
          fee: A.getData().fees.freight,
          sumAmount: (document.getElementById('quoteFreightSumAmount') || {}).textContent || '',
          sumBillable: (document.getElementById('quoteFreightSumBillable') || {}).textContent || '',
        };
      };

      const term = document.getElementById('quoteTradeTerm');
      term.value = 'CIF'; fire(term, 'change');
      const cur = document.getElementById('quoteCurrency');
      cur.value = 'USD'; fire(cur, 'change');
      await wait(350);

      const toggle = document.getElementById('quoteFreightToggle');
      if (toggle.getAttribute('aria-pressed') !== 'true') { toggle.click(); await wait(300); }

      const id = document.querySelector('#quoteItems .quote-item').getAttribute('data-id');
      setVal(qtyInput(), 2);
      await wait(300);

      // 1) W/M 取大：2 × max(1.8, 2.4) × 120 = 576
      setRow(id, 'vol', 1.8); setRow(id, 'wt', 2.4); setRow(id, 'rate', 120);
      await wait(350);
      clickMode('wm'); await wait(250);
      const wm = read(id);

      // 2) 仅体积 2 × 1.8 × 120 = 432；仅重量 2 × 2.4 × 120 = 576
      clickMode('volume'); await wait(300);
      const onlyVol = read(id);
      clickMode('weight'); await wait(300);
      const onlyWt = read(id);
      clickMode('wm'); await wait(250);

      // 3) 实时联动：全程不点任何按钮，只派发 input
      setVal(qtyInput(), 3);
      await wait(350);
      const afterQty = read(id);
      setRow(id, 'rate', 100);
      await wait(350);
      const afterRate = read(id);
      setRow(id, 'vol', 3.5);
      await wait(350);
      const afterVol = read(id);

      // 复位基准：qty 2 / vol 1.8 / wt 2.4 / rate 120 → 576
      setVal(qtyInput(), 2);
      setRow(id, 'vol', 1.8); setRow(id, 'rate', 120);
      await wait(350);
      const base = read(id);

      const checks = {
        wmAmount: near(wm.amount, 576),
        wmFeeWritten: near(wm.fee, 576),
        wmSumText: wm.sumAmount.indexOf('576.00') >= 0,
        onlyVolume: near(onlyVol.amount, 432) && near(onlyVol.fee, 432),
        onlyWeight: near(onlyWt.amount, 576) && near(onlyWt.fee, 576),
        liveQty: near(afterQty.fee, 864),
        liveRate: near(afterRate.fee, 720),
        liveVolume: near(afterVol.fee, 1050) && near(afterVol.billable, 3.5),
        backToBase: near(base.fee, 576) && near(base.total, 576),
      };
      return {
        ok: Object.keys(checks).every(function (k) { return checks[k]; }),
        productId: id,
        wm: wm, onlyVolume: onlyVol, onlyWeight: onlyWt,
        afterQty: afterQty, afterRate: afterRate, afterVol: afterVol, base: base,
        checks: checks,
      };
    })()`
  );

  await runCheck(
    'freight-calc-toggle',
    `(async function () {
      const fire = function (el, type) { el.dispatchEvent(new Event(type, { bubbles: true })); };
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const A = window.QuoteApp;
      const near = function (a, b) { return Math.abs(Number(a) - Number(b)) < 0.005; };
      const fee = function () { return A.getData().fees.freight; };
      const panel = document.getElementById('quoteFreightCalc');
      const toggle = document.getElementById('quoteFreightToggle');
      const input = document.getElementById('quoteFreight');
      const auto = document.getElementById('quoteFreightAuto');
      const sumRows = function () { return document.querySelectorAll('#quoteFreightRows tr').length; };
      const itemCount = function () { return document.querySelectorAll('#quoteItems .quote-item').length; };
      const qtyInput = function () { return document.querySelector('#quoteItems .quote-item [data-item-field="qty"]'); };
      const setQty = function (v) { const el = qtyInput(); if (!el) return; el.value = String(v); fire(el, 'input'); };

      const term = document.getElementById('quoteTradeTerm');
      term.value = 'CIF'; fire(term, 'change');
      await wait(300);
      if (toggle.getAttribute('aria-pressed') !== 'true') { toggle.click(); await wait(300); }

      const base = { fee: fee(), hidden: panel.hidden, rows: sumRows(), items: itemCount() };

      toggle.click(); await wait(350);
      const off = {
        fee: fee(), hidden: panel.hidden, rows: sumRows(),
        editable: input.readOnly === false, value: input.value,
        aria: toggle.getAttribute('aria-pressed'),
      };

      // 关掉后改数量：不得影响已保留的运费
      setQty(5);
      await wait(400);
      const offAfterQty = { fee: fee(), hidden: panel.hidden };

      // 关掉后手填：必须能落进去
      input.value = '888'; fire(input, 'input');
      await wait(300);
      const manual = { fee: fee() };

      // 再打开：按最新数量重算，手填值被覆盖（说明自动生效）
      toggle.click(); await wait(400);
      const onAgain = {
        fee: fee(), hidden: panel.hidden,
        readOnly: input.readOnly === true,
        autoHint: auto.hidden === false,
        rows: sumRows(),
      };

      setQty(2);
      await wait(400);
      const restored = { fee: fee(), value: input.value };

      const checks = {
        baseOn: base.hidden === false && base.rows === base.items && base.items > 0 && near(base.fee, 576),
        offHidden: off.hidden === true && off.rows === 0 && off.aria === 'false',
        offKeptValue: near(off.fee, 576) && String(off.value) === '576',
        offEditable: off.editable === true,
        offNoEffect: near(offAfterQty.fee, 576) && offAfterQty.hidden === true,
        offManualWorks: near(manual.fee, 888),
        onAgainApplies: near(onAgain.fee, 1440) && onAgain.readOnly === true && onAgain.autoHint === true && onAgain.hidden === false,
        restored: near(restored.fee, 576),
      };
      return {
        ok: Object.keys(checks).every(function (k) { return checks[k]; }),
        base: base, off: off, offAfterQty: offAfterQty, manual: manual, onAgain: onAgain, restored: restored,
        checks: checks,
      };
    })()`
  );

  await runCheck(
    'freight-calc-rows',
    `(async function () {
      const fire = function (el, type) { el.dispatchEvent(new Event(type, { bubbles: true })); };
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const A = window.QuoteApp;
      const near = function (a, b) { return Math.abs(Number(a) - Number(b)) < 0.005; };
      const itemsEl = document.getElementById('quoteItems');
      const rowsList = function () { return Array.prototype.slice.call(document.querySelectorAll('#quoteItems .quote-item')); };
      const setItem = function (idx, field, value) {
        const row = rowsList()[idx];
        if (!row) return false;
        const el = row.querySelector('[data-item-field="' + field + '"]');
        if (!el) return false;
        el.value = String(value); fire(el, 'input'); return true;
      };
      const trOf = function (id) {
        const list = document.querySelectorAll('#quoteFreightRows tr');
        for (let i = 0; i < list.length; i += 1) if (list[i].dataset.productId === id) return list[i];
        return null;
      };
      const setRow = function (id, field, value) {
        const tr = trOf(id);
        if (!tr) return false;
        const el = tr.querySelector('[data-qf-field="' + field + '"]');
        if (!el) return false;
        el.value = String(value); fire(el, 'input'); return true;
      };
      const saved = function (id) {
        const rows = A.getFreightCalc().rows || {};
        return rows[id] || null;
      };

      const term = document.getElementById('quoteTradeTerm');
      term.value = 'CIF'; fire(term, 'change');
      await wait(300);
      const toggle = document.getElementById('quoteFreightToggle');
      if (toggle.getAttribute('aria-pressed') !== 'true') { toggle.click(); await wait(300); }

      const add = document.getElementById('quoteAddItem');
      while (itemsEl.querySelectorAll('.quote-item').length < 3) { add.click(); await wait(250); }

      await wait(200);
      const ids = rowsList().slice(0, 3).map(function (r) { return r.getAttribute('data-id'); });

      setItem(0, 'name', 'SMOKE-FREIGHT-A'); setItem(0, 'qty', 2);
      await wait(200);
      setItem(1, 'name', 'SMOKE-FREIGHT-B'); setItem(1, 'qty', 3);
      await wait(200);
      setItem(2, 'name', 'SMOKE-FREIGHT-C'); setItem(2, 'qty', 1);
      await wait(300);

      setRow(ids[0], 'vol', 1.8); setRow(ids[0], 'wt', 2.4); setRow(ids[0], 'rate', 120);
      setRow(ids[1], 'vol', 1.0); setRow(ids[1], 'wt', 0.5); setRow(ids[1], 'rate', 100);
      setRow(ids[2], 'vol', 2.0); setRow(ids[2], 'wt', 0);   setRow(ids[2], 'rate', 50);
      await wait(400);

      const beforeDelete = {
        rows: document.querySelectorAll('#quoteFreightRows tr').length,
        total: A.getComputed().freightCalc.total,
        a: saved(ids[0]), b: saved(ids[1]), c: saved(ids[2]),
      };

      // 删中间那一行（真实点 × 按钮）
      const middle = rowsList()[1];
      middle.querySelector('[data-remove-item]').click();
      await wait(500);

      const computedIds = A.getComputed().freightCalc.rows.map(function (r) { return r.productId; });
      const afterDelete = {
        rows: document.querySelectorAll('#quoteFreightRows tr').length,
        total: A.getComputed().freightCalc.total,
        fee: A.getData().fees.freight,
        computedIds: computedIds,
        staleStateKey: Boolean(saved(ids[1])),
        a: saved(ids[0]), b: saved(ids[1]), c: saved(ids[2]),
        domA: (function () { const t = trOf(ids[0]); return t ? { vol: t.querySelector('[data-qf-field="vol"]').value, rate: t.querySelector('[data-qf-field="rate"]').value } : null; })(),
        domC: (function () { const t = trOf(ids[2]); return t ? { vol: t.querySelector('[data-qf-field="vol"]').value, rate: t.querySelector('[data-qf-field="rate"]').value } : null; })(),
        ids: rowsList().map(function (r) { return r.getAttribute('data-id'); }),
      };

      const checks = {
        // A 2×max(1.8,2.4)×120=576、B 3×1.0×100=300、C 1×2.0×50=100 → 976
        threeRows: beforeDelete.rows === 3 && near(beforeDelete.total, 976),
        // 只看真正参与计算的 rows；state 里残留已删商品的键不影响金额，单独记录不参与判定
        bGone: computedIds.indexOf(ids[1]) < 0 && afterDelete.ids.indexOf(ids[1]) < 0,
        aKept: Boolean(afterDelete.a) && near(afterDelete.a.vol, 1.8) && near(afterDelete.a.wt, 2.4) && near(afterDelete.a.rate, 120),
        cKept: Boolean(afterDelete.c) && near(afterDelete.c.vol, 2.0) && near(afterDelete.c.wt, 0) && near(afterDelete.c.rate, 50),
        domKept: Boolean(afterDelete.domA) && Boolean(afterDelete.domC) && afterDelete.domA.vol === '1.8' && afterDelete.domC.vol === '2',
        totalRecomputed: afterDelete.rows === 2 && near(afterDelete.total, 676),
        feeFollows: near(afterDelete.fee, 676),
      };
      return {
        ok: Object.keys(checks).every(function (k) { return checks[k]; }),
        ids: ids, beforeDelete: beforeDelete, afterDelete: afterDelete, checks: checks,
      };
    })()`
  );

  await runCheck(
    'freight-calc-term',
    `(async function () {
      const fire = function (el, type) { el.dispatchEvent(new Event(type, { bubbles: true })); };
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const A = window.QuoteApp;
      const near = function (a, b) { return Math.abs(Number(a) - Number(b)) < 0.005; };
      const term = document.getElementById('quoteTradeTerm');
      const note = document.getElementById('quoteFreightNote');
      const input = document.getElementById('quoteFreight');
      const toggle = document.getElementById('quoteFreightToggle');

      term.value = 'CIF'; fire(term, 'change');
      await wait(350);
      if (toggle.getAttribute('aria-pressed') !== 'true') { toggle.click(); await wait(300); }
      A.getComputed();
      const before = { fee: Number(A.getData().fees.freight), active: A.getComputed().freightCalc.active };

      term.value = 'FOB'; fire(term, 'change');
      await wait(400);
      const calc = A.getComputed().freightCalc;
      const after = {
        fee: Number(A.getData().fees.freight),
        active: calc.active,
        total: calc.total,
        noteHidden: note.hidden,
        noteText: note.textContent,
        editable: input.readOnly === false,
        panelHidden: document.getElementById('quoteFreightCalc').hidden,
      };

      term.value = 'CIF'; fire(term, 'change');
      await wait(400);
      const back = { fee: Number(A.getData().fees.freight), active: A.getComputed().freightCalc.active };

      const checks = {
        cifActive: before.active === true && near(before.fee, 676),
        fobInactive: after.active === false,
        fobNotWritten: near(after.fee, 676),
        fobNote: after.noteHidden === false && after.noteText.indexOf('未计入') >= 0 && after.noteText.indexOf('FOB') >= 0,
        fobEditable: after.editable === true,
        panelStillOpen: after.panelHidden === false,
        backToCif: back.active === true && near(back.fee, 676),
      };
      return {
        ok: Object.keys(checks).every(function (k) { return checks[k]; }),
        before: before, fob: after, backToCif: back, checks: checks,
      };
    })()`
  );

  await runCheck(
    'freight-calc-currency',
    `(async function () {
      const fire = function (el, type) { el.dispatchEvent(new Event(type, { bubbles: true })); };
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const A = window.QuoteApp;
      const near = function (a, b) { return Math.abs(Number(a) - Number(b)) < 0.005; };
      const term = document.getElementById('quoteTradeTerm');
      const cur = document.getElementById('quoteCurrency');
      const rate = document.getElementById('quoteRate');
      const input = document.getElementById('quoteFreight');
      const toggle = document.getElementById('quoteFreightToggle');
      const fxHint = document.getElementById('quoteFreightFx');
      const auto = document.getElementById('quoteFreightAuto');
      // 两处不是同一个元素：折合「USD x ≈ EUR y」在 tfoot 的 .qf-fx-row 里（运行时建行），
      // 而「已按 1 USD = … 折算 / 运价按 … 填写」是海运费框下方那段 #quoteFreightFx。
      const fxRow = function () {
        const tr = document.querySelector('.qf-fx-row');
        return tr ? { hidden: tr.hidden, text: (tr.textContent || '').trim() } : { hidden: true, text: '' };
      };
      const setRate = function (v) { rate.value = String(v); fire(rate, 'input'); };
      /* #231：海运费框的「录入币种」下拉与它的币种标签取词。 */
      const feeSel = document.getElementById('quoteFreightCurrency');
      const labelOf = function () {
        const el = document.getElementById('quoteFreightField');
        const code = el ? el.querySelector('[data-fx-code]') : null;
        return code ? code.textContent.trim() : '';
      };
      const setFeeCcy = function (code) { if (!feeSel) return; feeSel.value = code; fire(feeSel, 'change'); };

      term.value = 'CIF'; fire(term, 'change');
      await wait(300);
      if (toggle.getAttribute('aria-pressed') !== 'true') { toggle.click(); await wait(300); }

      // 先把两个币种汇率钉死，避免依赖联网汇率
      cur.value = 'USD'; fire(cur, 'change'); await wait(250);
      setRate(7.0); await wait(300);
      A.getComputed();
      const usdFee = Number(A.getData().fees.freight);
      const usdCalc = A.getComputed().freightCalc;

      cur.value = 'EUR'; fire(cur, 'change'); await wait(250);
      setRate(7.7); await wait(400);
      const eurModel = A.getComputed();
      const eurCalc = eurModel.freightCalc;
      const eurFee = Number(A.getData().fees.freight);
      const expected = Math.round(usdCalc.total * 7.0 / 7.7 * 100) / 100;
      const eur = {
        fee: eurFee, expected: expected,
        factor: Number(eurCalc.factor),
        totalUsd: Number(eurCalc.totalUsd),
        totalQuoted: Number(eurCalc.totalQuoted),
        fxRow: fxRow(),
        fxHintHidden: fxHint.hidden,
        fxHintText: fxHint.textContent,
        hintText: auto.textContent,
        /* #165：币种标签的选择器要跟着产品走。产品侧是「金额一律改用币种代码」(#111)
         * 之后的写法 —— 「[data-fx-code]」（src/index.html:678），由 src/quote.js:800
         * updateFxLabels() 按「录入币种」或报价币种回填。旧断言找的 「.quote-currency-code」
         * 这个 class 已经不存在，于是 label 恒为空、本项恒红 —— 是断言过时，不是产品缺陷。
         * 用 data 属性定位，不绑 class 名，下次改名不会再假红。 */
         label: labelOf(),
         /* #231：此刻录入币种下拉的选中值。'' = 跟随报价币种。 */
         selectValue: feeSel ? feeSel.value : '(无下拉)',
       };

      // 抽掉 EUR 汇率：不得写入、不得出现「已同步」、输入框要解锁
      const feeBeforeMissing = Number(A.getData().fees.freight);
      setRate(0); await wait(400);
      const noRateModel = A.getComputed();
      const noRate = {
        ok: noRateModel.freightCalc.ok,
        warn: noRateModel.freightCalc.warn,
        fee: Number(A.getData().fees.freight),
        feeBefore: feeBeforeMissing,
        editable: input.readOnly === false,
        autoHidden: auto.hidden === true,
        fxRow: fxRow(),
        hasSynced: (fxRow().text + fxHint.textContent + auto.textContent).indexOf('已同步') >= 0,
      };

      // 复位：EUR 汇率回 7.7，再回 USD 原汇率
      setRate(7.7); await wait(300);
      cur.value = 'USD'; fire(cur, 'change'); await wait(300);
      setRate(7.0); await wait(400);
      const back = { fee: Number(A.getData().fees.freight), currency: A.getData().currency };

      /* #231 跟随分支（Racyn 裁定 C：三框补录入币种下拉，标签恒随录入币种，不跟报价币种）。
       * 放最后做、做完复位：这一段会改报价币种和录入币种，不能污染上面任何一条。 */
      cur.value = 'EUR'; fire(cur, 'change'); await wait(250);
      setRate(7.7); await wait(300);
      setFeeCcy(''); await wait(400);
      const followLabel = labelOf();
      setFeeCcy('USD'); await wait(400);
      const inputCcyLabel = labelOf();
      cur.value = 'USD'; fire(cur, 'change'); await wait(250);
      setRate(7.0); await wait(400);
      const restored = {
        fee: Number(A.getData().fees.freight),
        currency: A.getData().currency,
        label: labelOf(),
      };

      const checks = {
        usdFactor: near(usdCalc.factor, 1) && near(usdFee, usdCalc.total),
        eurConverted: near(eurFee, expected) && near(eur.totalQuoted, expected),
        eurFactor: near(eur.factor, 7 / 7.7),
        /* #231：标签印「这个框声明的录入币种」，不印报价币种。录入币种是 USD 时，把报价币种
         * 切到 EUR，标签必须仍是 USD —— 框里那 676 就是美元，与运费表 USD/计费吨一致。
          * 原来那条「label === 'EUR'」等于要求录入币种跟着报价币种走，与 #164 §1 矩阵冲突。 */
        eurLabelIsInputCcy: eur.label === 'USD' && eur.selectValue === 'USD',
        feeCcyDropdown: Boolean(feeSel) && feeSel.options.length > 1,
        followLabelFollowsQuote: followLabel === 'EUR',
        labelBackToInputCcy: inputCcyLabel === 'USD',
        restoredAfterCcyProbe: near(restored.fee, usdCalc.total)
          && restored.currency === 'USD' && restored.label === 'USD',
        eurFxShown: eur.fxRow.hidden === false && eur.fxRow.text.indexOf('≈') >= 0 && eur.fxRow.text.indexOf('EUR') >= 0,
        eurHintShown: eur.fxHintHidden === false && eur.fxHintText.indexOf('折算') >= 0,
        noRateWarnRow: noRate.fxRow.hidden === false && noRate.fxRow.text.indexOf('缺少汇率') >= 0,
        noRateBlocked: noRate.ok === false && noRate.warn === 'NO_RATE',
        noRateNotWritten: near(noRate.fee, noRate.feeBefore),
        noRateEditable: noRate.editable === true && noRate.autoHidden === true,
        noRateNoSynced: noRate.hasSynced === false,
        backToUsd: near(back.fee, usdCalc.total) && back.currency === 'USD',
      };
      return {
        ok: Object.keys(checks).every(function (k) { return checks[k]; }),
        usd: { fee: usdFee, total: usdCalc.total, factor: usdCalc.factor },
         eur: eur, noRate: noRate, back: back, checks: checks,
         ccyProbe: {
           followLabel: followLabel, inputCcyLabel: inputCcyLabel,
           restored: restored,
           hasDropdown: Boolean(feeSel), optionCount: feeSel ? feeSel.options.length : 0,
         },
       };
     })()`
  );

  /* 真实 PDF 数页数：printToPDF 输出里每页一个 /Type /Page 对象，页树 /Count 给总页数。
   * 两个值互相印证；只读文件，不改产物。 */
  const countPdfPages = (file) => {
    try {
      const raw = fs.readFileSync(file).toString('latin1');
      const pages = (raw.match(/\/Type\s*\/Page[^s]/g) || []).length;
      const counts = (raw.match(/\/Count\s+(\d+)/g) || []).map((m) => Number(m.split(/\s+/)[1]));
      return { pages, count: counts.length ? Math.max.apply(null, counts) : 0 };
    } catch (error) {
      return { pages: -1, count: -1, error: String(error && error.message) };
    }
  };

  /* 计算器只能活在面板里：纸面（buildPdfHtml 的真实产物）不得出现它的任何字样，
   * 同时真实导出的中英 PDF 各 1 页——多出来的那块会把它顶到第二页。 */
  {
    const NAME = 'freight-calc-paper';
    try {
      const stage = await win.webContents.executeJavaScript(`(async function () {
        const fire = function (el, type) { el.dispatchEvent(new Event(type, { bubbles: true })); };
        const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
        const A = window.QuoteApp;
        const banned = ['计费吨', '单件体积', '散杂', '折合', '≈', 'qf-', 'quoteFreight'];
        const plain = function (html) { return String(html || '').replace(/<[^>]*>/g, ' '); };
        const hits = function (text) {
          return banned.filter(function (word) { return text.indexOf(word) >= 0; });
        };

        const term = document.getElementById('quoteTradeTerm');
        term.value = 'CIF'; fire(term, 'change');
        await wait(300);
        const toggle = document.getElementById('quoteFreightToggle');
        if (toggle.getAttribute('aria-pressed') !== 'true') { toggle.click(); await wait(350); }
        const scope = document.getElementById('quoteExportScope');
        if (scope) { scope.value = 'both'; fire(scope, 'change'); await wait(200); }

        const model = A.getComputed();
        const zhText = plain(A.__test.buildPdfHtml(model, 'zh'));
        const enText = plain(A.__test.buildPdfHtml(model, 'en'));
        let exported = null;
        try { exported = await A.exportPdf(); } catch (error) { exported = { ok: false, error: String(error && error.message) }; }

        return {
          totals: {
            totalUsd: model.freightCalc.totalUsd,
            totalQuoted: model.freightCalc.totalQuoted,
            fee: A.getData().fees.freight,
          },
          zhHits: hits(zhText),
          enHits: hits(enText),
          zhLength: zhText.length,
          enLength: enText.length,
          exportOk: Boolean(exported && exported.ok),
          exportError: (exported && exported.error) || '',
          files: (exported && exported.files) || [],
        };
      })()`);

      // exportQuotePdf 回的是 { path, name } 对象（1.12.21 起），不是裸字符串
      const files = (stage.files || []).map((entry) => {
        const file = typeof entry === 'string' ? entry : (entry && (entry.path || entry.file)) || '';
        if (!file) return { name: '', pages: -1, count: -1, error: 'no path in export result' };
        return { name: entry.name || path.basename(file), ...countPdfPages(file) };
      });
      const allOnePage = files.length >= 2 && files.every((f) => f.pages === 1 && f.count === 1);
      const checks = {
        calculatorActive: Number(stage.totals.totalUsd) > 0 && Math.abs(Number(stage.totals.fee) - Number(stage.totals.totalQuoted)) < 0.005,
        noBannedInZh: stage.zhHits.length === 0,
        noBannedInEn: stage.enHits.length === 0,
        paperNonEmpty: stage.zhLength > 300 && stage.enLength > 300,
        exported: stage.exportOk === true,
        twoFiles: files.length >= 2,
        onePageEach: allOnePage,
      };
      const ok = Object.keys(checks).every((key) => checks[key]);
      assertions.push({
        name: NAME,
        ok,
        value: { ok, checks, files, exportError: stage.exportError, zhHits: stage.zhHits, enHits: stage.enHits, totals: stage.totals },
      });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok, checks, files }));
    } catch (error) {
      assertions.push({ name: NAME, ok: false, error: String(error && error.message) });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok: false, error: String(error && error.message) }));
    }
  }

  /* 持久化：重载后开关/口径/逐行数值都还在；老草稿没有 freightCalc 时按默认（关闭）载入且不报错。 */
  {
    const NAME = 'freight-calc-persist';
    const DRAFT_KEY = await rendererKey('quote:current', 'yanjie:quote:current:v1');
    const BACKUP_KEY = 'yanjie:__smoke_freight_backup';
    const reloadRenderer = async () => {
      const loaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
      win.webContents.reload();
      await Promise.race([loaded, delay(20000)]);
      const ready = await waitForRendererApi(win, 30000);
      await delay(500);
      return ready;
    };
    // beforeunload 的 saveNow 会把内存状态写回草稿，测「落盘的草稿」前先封住这个键
    const guardScript = `(function () {
      const KEY = ${JSON.stringify(DRAFT_KEY)};
      const nativeSet = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === KEY) return;
        return nativeSet.call(this, k, v);
      };
      return true;
    })()`;
    try {
      // 1) 真机改一遍：开关打开、口径只按重量、两行不同数值，等它自己落盘
      const seeded = await win.webContents.executeJavaScript(`(async function () {
        const fire = function (el, type) { el.dispatchEvent(new Event(type, { bubbles: true })); };
        const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
        const A = window.QuoteApp;
        const raw = window.localStorage.getItem(${JSON.stringify(DRAFT_KEY)});
        window.localStorage.setItem(${JSON.stringify(BACKUP_KEY)}, JSON.stringify({ draft: raw }));

        const term = document.getElementById('quoteTradeTerm');
        term.value = 'CIF'; fire(term, 'change');
        await wait(250);
        const ids = Array.prototype.slice.call(document.querySelectorAll('#quoteItems .quote-item')).map(function (r) { return r.dataset.id; });
        A.setFreightCalc({ enabled: true, mode: 'weight' });
        A.setFreightCalcRow(ids[0], 'vol', 1.8);
        A.setFreightCalcRow(ids[0], 'wt', 2.4);
        A.setFreightCalcRow(ids[0], 'rate', 120);
        if (ids[1]) {
          A.setFreightCalcRow(ids[1], 'vol', 3);
          A.setFreightCalcRow(ids[1], 'wt', 1);
          A.setFreightCalcRow(ids[1], 'rate', 90);
        }
        await wait(700);
        const draft = window.localStorage.getItem(${JSON.stringify(DRAFT_KEY)}) || '';
        const parsed = draft ? JSON.parse(draft) : {};
        return {
          ids: ids.slice(0, 2),
          allIds: ids,
          before: A.getFreightCalc(),
          savedInDraft: Boolean(parsed.freightCalc),
          savedEnabled: Boolean(parsed.freightCalc && parsed.freightCalc.enabled),
          draftFees: parsed.fees || null,
          fee: A.getData().fees.freight,
        };
      })()`);

      const reloadedOnce = await reloadRenderer();
      const afterReload = await win.webContents.executeJavaScript(`(async function () {
        const A = window.QuoteApp;
        const calc = A.getFreightCalc();
        const panel = document.getElementById('quoteFreightCalc');
        A.getComputed();
        return {
          calc: calc,
          panelHidden: panel ? panel.hidden : null,
          aria: (document.getElementById('quoteFreightToggle') || {}).getAttribute
            ? document.getElementById('quoteFreightToggle').getAttribute('aria-pressed') : null,
          fee: A.getData().fees.freight,
          rows: document.querySelectorAll('#quoteFreightRows tr').length,
          itemIds: A.getData().items.map(function (i) { return i.id; }),
          rowDetail: (A.getComputed().freightCalc.rows || []).map(function (r) {
            return { id: r.productId, vol: r.vol, wt: r.wt, rate: r.rate, amount: r.amount };
          }),
        };
      })()`);

      // 2) 老草稿：把落盘草稿里的 freightCalc 抹掉，重载后必须是默认（关闭）且不抛错
      await win.webContents.executeJavaScript(`(function () {
        const key = ${JSON.stringify(DRAFT_KEY)};
        const raw = window.localStorage.getItem(key);
        const draft = raw ? JSON.parse(raw) : {};
        delete draft.freightCalc;
        window.localStorage.setItem(key, JSON.stringify(draft));
        return true;
      })()`);
      await win.webContents.executeJavaScript(guardScript);
      const reloadedTwice = await reloadRenderer();
      const legacy = await win.webContents.executeJavaScript(`(async function () {
        const A = window.QuoteApp;
        const calc = A.getFreightCalc();
        const panel = document.getElementById('quoteFreightCalc');
        A.getComputed();
        return {
          calc: calc,
          panelHidden: panel ? panel.hidden : null,
          fee: A.getData().fees.freight,
        };
      })()`);

      // 3) 还原原草稿
      const restored = await win.webContents.executeJavaScript(`(function () {
        const key = ${JSON.stringify(DRAFT_KEY)};
        const bk = ${JSON.stringify(BACKUP_KEY)};
        const raw = window.localStorage.getItem(bk);
        if (!raw) return { restored: false };
        const data = JSON.parse(raw);
        if (data.draft == null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, data.draft);
        window.localStorage.removeItem(bk);
        return { restored: true };
      })()`);
      await win.webContents.executeJavaScript(guardScript);
      const reloadedThird = await reloadRenderer();

      const savedRows = (seeded.before && seeded.before.rows) || {};
      const reloadedRows = (afterReload.calc && afterReload.calc.rows) || {};
      const row0 = reloadedRows[seeded.ids[0]] || {};
      const checks = {
        draftSaved: seeded.savedInDraft === true && seeded.savedEnabled === true,
        reloadEnabled: afterReload.calc && afterReload.calc.enabled === true,
        reloadMode: afterReload.calc && afterReload.calc.mode === 'weight',
        reloadRows: Math.abs(Number(row0.vol) - 1.8) < 0.005 && Math.abs(Number(row0.wt) - 2.4) < 0.005 && Math.abs(Number(row0.rate) - 120) < 0.005,
        reloadPanelVisible: afterReload.panelHidden === false && afterReload.aria === 'true' && afterReload.rows === seeded.ids.length,
        // 商品 id 必须跨重载稳定，否则以 productId 为键的逐行数值会全部落空（见 rowDetail）
        itemIdsStable: Array.isArray(afterReload.itemIds) &&
          JSON.stringify(afterReload.itemIds) === JSON.stringify(seeded.allIds),
        rowValuesSurvive: (afterReload.rowDetail || []).some(function (r) {
          return Number(r.vol) > 0 || Number(r.wt) > 0 || Number(r.rate) > 0;
        }),
        reloadFee: Math.abs(Number(afterReload.fee) - Number(seeded.fee)) < 0.005,
        legacyDefaultsOff: legacy.calc && legacy.calc.enabled === false && legacy.calc.mode === 'wm' && Object.keys(legacy.calc.rows || {}).length === 0,
        legacyPanelHidden: legacy.panelHidden === true,
        legacyNoError: Number.isFinite(Number(legacy.fee)),
        reloadsOk: reloadedOnce === true && reloadedTwice === true && reloadedThird === true,
        restoredDraft: restored && restored.restored !== false,
      };
      const ok = Object.keys(checks).every((key) => checks[key]);
      assertions.push({
        name: NAME,
        ok,
        value: {
          ok, checks,
          seeded: {
            ids: seeded.ids,
            allIds: seeded.allIds,
            fee: seeded.fee,
            draftFees: seeded.draftFees,
            savedInDraft: seeded.savedInDraft,
            before: seeded.before,
          },
          afterReload: afterReload,
          legacy: legacy,
          savedRowsKeys: Object.keys(savedRows),
        },
      });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok, checks }));
    } catch (error) {
      try {
        await win.webContents.executeJavaScript(guardScript);
        await reloadRenderer();
      } catch (ignored) { /* 还原失败不掩盖原始错误 */ }
      assertions.push({ name: NAME, ok: false, error: String(error && error.message) });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok: false, error: String(error && error.message) }));
    }
  }

  /* ---- 定金「可退 / 不可退」开关（1.12.21）：默认不可退；切可退整套换词、期限上纸面、上限告警消失 ----
   * 判据只读纸面（PIApp.getPreviewText()，与 printToPDF 同源）与公开接口（getDepositCapWarn / auditDepositMode）。
   * 注意 PI 的全局对象是 window.PIApp，不是 YanJiePi。 */
  await runCheck(
    'deposit-mode-default',
    `(async function () {
      const P = window.PIApp;
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const paperOf = function (lang) { P.setPreviewLanguage(lang); return String(P.getPreviewText() || ''); };
      const count = function (text, word) { return text.split(word).length - 1; };

      P.setData({
        buyer: 'SMOKE BUYER LLC',
        portDestination: 'Lagos (Apapa)',
        payment: '30% T/T 定金，尾款发货前付清',
        tradeTerm: 'CIF',
        freight: 500,
        insurance: 100,
        depositPct: 30,
        items: [{ description: 'SMOKE QUOTED ITEM', qty: 2, unitPrice: 1000 }],
      });
      P.setDepositRefundable(false);
      P.setDepositReturnDays(0);
      await wait(300);
      const zh = paperOf('zh');
      const en = paperOf('en');
      const capWarn = P.getDepositCapWarn();
      const audit = P.auditDepositMode();
      const refundable = P.getDepositRefundable();
      const zhDeposit = count(zh, '定金');
      const zhBooking = count(zh, '订金');
      const enDeposit = count(en, 'DEPOSIT');
      const enPrepayment = count(en, 'PREPAYMENT');
      const checks = {
        defaultNotRefundable: refundable === false,
        zhHasDeposit: zhDeposit >= 1,
        zhNoBooking: zhBooking === 0,
        enHasDeposit: enDeposit >= 1,
        enNoPrepayment: enPrepayment === 0,
        capWarnAt30: capWarn.indexOf('30%') >= 0 && capWarn.indexOf('20%') >= 0,
        auditClean: Array.isArray(audit) && audit.length === 0,
      };
      return {
        ok: Object.keys(checks).every(function (k) { return checks[k]; }),
        refundable: refundable,
        zhDeposit: zhDeposit,
        zhBooking: zhBooking,
        enDeposit: enDeposit,
        enPrepayment: enPrepayment,
        // 罚则句（双倍返还）目前不在纸面上：Racyn 尚未定是否上纸，这里只如实记录，不参与判定
        penaltyOnPaper: zh.indexOf('双倍') >= 0,
        capWarn: capWarn,
        audit: audit,
        checks: checks,
      };
    })()`
  );

  await runCheck(
    'deposit-mode-refundable',
    `(async function () {
      const P = window.PIApp;
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const count = function (text, word) { return text.split(word).length - 1; };
      const paperOf = function (lang) { P.setPreviewLanguage(lang); return String(P.getPreviewText() || ''); };

      P.setData({ depositPct: 30 });
      P.setDepositRefundable(true);
      P.setDepositReturnDays(7);
      await wait(300);
      const zh = paperOf('zh');
      const en = paperOf('en');

      const refundable = P.getDepositRefundable();
      // 「不适用定金罚则」是口径要求的否定式表述，本身含「定金」二字；先剥否定句再数，
      // 否则合规纸面会被算成「可退单上仍写定金」。
      const stripNeg = function (text) { return String(text).replace(/不适用[^。；]*/g, ' '); };
      const zhBooking = count(zh, '订金');
      const zhDeposit = count(stripNeg(zh), '定金');
      const zhDouble = count(zh, '双倍');
      const zhForfeit = count(zh, '无权请求返还');
      const zhMixedCoin = count(zh, '可退定金');
      const enPrepayment = count(en, 'PREPAYMENT');
      const enDouble = count(en, 'twice the amount') + count(en, 'double the deposit');
      const capWarn = P.getDepositCapWarn();
      const audit = P.auditDepositMode();
      const checks = {
        isRefundable: refundable === true,
        zhUsesBooking: zhBooking >= 1,
        zhNoDepositWord: zhDeposit === 0,
        zhNoPenaltyPhrase: zhDouble === 0 && zhForfeit === 0,
        noMixedCoinage: zhMixedCoin === 0,
        enUsesPrepayment: enPrepayment >= 1,
        enNoDoubleClause: enDouble === 0,
        capWarnCleared: capWarn === '',
        auditClean: Array.isArray(audit) && audit.length === 0,
      };
      return {
        ok: Object.keys(checks).every(function (k) { return checks[k]; }),
        refundable: refundable,
        zhBooking: zhBooking, zhDeposit: zhDeposit, zhDouble: zhDouble, zhForfeit: zhForfeit, zhMixedCoin: zhMixedCoin,
        enPrepayment: enPrepayment, enDouble: enDouble,
        capWarn: capWarn, audit: audit, checks: checks,
        zhPaper: zh.slice(0, 500),
      };
    })()`
  );

  await runCheck(
    'deposit-days-paper',
    `(async function () {
      const P = window.PIApp;
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const paperOf = function (lang) { P.setPreviewLanguage(lang); return String(P.getPreviewText() || ''); };

      // 可退 + 7 天：期限必须出现在纸面
      P.setDepositRefundable(true);
      P.setDepositReturnDays(7);
      await wait(250);
      const zh7 = paperOf('zh');
      const en7 = paperOf('en');
      const scope = document.getElementById('piExportScope');
      if (scope) { scope.value = 'both'; scope.dispatchEvent(new Event('change', { bubbles: true })); }
      const exported7 = await P.exportPdf();

      // 可退 + 0 天：不留占位、且导出被拦
      P.setDepositReturnDays(0);
      await wait(250);
      const zh0 = paperOf('zh');
      const en0 = paperOf('en');
      const exported0 = await P.exportPdf();

      // 不可退：纸面不得出现任何期限字样
      P.setDepositRefundable(false);
      await wait(250);
      const zhOff = paperOf('zh');
      const enOff = paperOf('en');

      const checks = {
        zh7HasDays: zh7.indexOf('7 个工作日') >= 0,
        en7HasDays: en7.indexOf('7 working days') >= 0,
        noPlaceholder7: zh7.indexOf('{days}') < 0 && en7.indexOf('{days}') < 0,
        export7Ok: Boolean(exported7 && exported7.ok),
        zh0NoDays: zh0.indexOf('个工作日') < 0,
        zh0NoZero: zh0.indexOf('0 个工作日') < 0,
        zh0NoPlaceholder: zh0.indexOf('{days}') < 0,
        en0NoDays: en0.indexOf('working days') < 0,
        en0NoPlaceholder: en0.indexOf('{days}') < 0,
        export0Blocked: (exported0 && exported0.reason) === 'DEPOSIT_DAYS_REQUIRED' && !exported0.ok,
        offNoDaysZh: zhOff.indexOf('工作日') < 0,
        offNoDaysEn: enOff.indexOf('working days') < 0,
      };
      return {
        ok: Object.keys(checks).every(function (k) { return checks[k]; }),
        zh7HasDays: checks.zh7HasDays,
        en7HasDays: checks.en7HasDays,
        export7Ok: checks.export7Ok,
        files7: ((exported7 && exported7.files) || []).map(function (f) { return f && (f.name || f.path); }),
        zh0NoDays: checks.zh0NoDays,
        export0Reason: (exported0 && exported0.reason) || '',
        export0Ok: Boolean(exported0 && exported0.ok),
        zh0PaperHasDaysWord: zh0.indexOf('工作日') >= 0,
        checks: checks,
        zh7Paper: zh7.slice(0, 400),
      };
    })()`
  );

  await runCheck(
    'deposit-rows-boundary',
    `(async function () {
      const P = window.PIApp;
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const paperOf = function (lang) { P.setPreviewLanguage(lang); return String(P.getPreviewText() || ''); };
      // 只数合计区的行元素：全文文本里还有付款说明「30% T/T 定金，尾款发货前付清」，
      // 那是用户写的条款原文，不是合计行——按全文计数会把正确的抑制判成没生效。
      const rowsOf = function () {
        return Array.prototype.slice.call(document.querySelectorAll('#piPaper .paper-total-row'))
          .map(function (el) { return (el.textContent || '').trim(); });
      };
      const probe = function (pct, refundable) {
        P.setDepositRefundable(refundable);
        P.setDepositReturnDays(7);
        P.setData({ depositPct: pct });
        paperOf('zh');
        const zhRows = rowsOf();
        paperOf('en');
        const enRows = rowsOf();
        const has = function (list, re) { return list.some(function (t) { return re.test(t); }); };
        return {
          pct: pct, refundable: refundable,
          zhRows: zhRows,
          depositRow: has(zhRows, /定金|订金/),
          balanceRow: has(zhRows, /尾款/),
          enBalanceRow: has(enRows, /FINAL PAYMENT/),
        };
      };
      const r100ir = probe(100, false);
      await wait(200);
      const r0ir = probe(0, false);
      await wait(200);
      const r100ref = probe(100, true);
      await wait(200);
      const r0ref = probe(0, true);
      await wait(200);
      P.setData({ depositPct: 30 });
      P.setDepositRefundable(false);
      const checks = {
        // 100% 不打尾款行、0 不打定金行——两种模式都要成立
        ir100DepositOnly: r100ir.depositRow === true && r100ir.balanceRow === false && r100ir.enBalanceRow === false,
        ir0BalanceOnly: r0ir.depositRow === false && r0ir.balanceRow === true,
        ref100DepositOnly: r100ref.depositRow === true && r100ref.balanceRow === false && r100ref.enBalanceRow === false,
        ref0BalanceOnly: r0ref.depositRow === false && r0ref.balanceRow === true,
      };
      return {
        ok: Object.keys(checks).every(function (k) { return checks[k]; }),
        r100ir: r100ir, r0ir: r0ir, r100ref: r100ref, r0ref: r0ref, checks: checks,
      };
    })()`
  );

  await runCheck(
    'deposit-six-langs',
    `(async function () {
      const P = window.PIApp;
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      const paperOf = function (lang) { P.setPreviewLanguage(lang); return String(P.getPreviewText() || ''); };
      const want = { zh: ['定金', '订金'], en: ['DEPOSIT', 'PREPAYMENT'], ru: ['ЗАДАТОК', 'АВАНС'],
        es: ['ANTICIPO NO REEMBOLSABLE', 'ANTICIPO REEMBOLSABLE'],
        fr: ['ACOMPTE NON REMBOURSABLE', 'ACOMPTE REMBOURSABLE'],
        ar: ['الدفعة المقدمة غير قابلة للاسترداد', 'دفعة مقدمة قابلة للاسترداد'] };
      const clause = {
        zh: '7 个工作日内可全额返还；不适用定金罚则',
        en: 'Refundable within 7 working days; not subject to any deposit forfeiture rule',
        ru: 'Возврат в течение 7 рабочих дней; правила о задатке не применяются',
        es: 'Reembolsable en 7 días hábiles; no sujeto a la regla de pérdida del anticipo',
        fr: 'Remboursable sous 7 jours ouvrés ; non soumis à la règle de perte de l’acompte',
        ar: 'قابلة للاسترداد خلال 7 أيام عمل؛ لا تنطبق عليها قواعد مصادرة الدفعة المقدمة',
      };
      P.setData({ depositPct: 30 });
      P.setDepositReturnDays(7);
      const out = {};
      const keys = ['zh', 'en', 'ru', 'es', 'fr', 'ar'];
      for (let i = 0; i < keys.length; i += 1) {
        const lang = keys[i];
        P.setDepositRefundable(false);
        await wait(120);
        const ir = paperOf(lang);
        P.setDepositRefundable(true);
        await wait(120);
        const ref = paperOf(lang);
        out[lang] = {
          irHasLabel: ir.indexOf(want[lang][0]) >= 0,
          refHasLabel: ref.indexOf(want[lang][1]) >= 0,
          refHasClause: ref.indexOf(clause[lang]) >= 0,
          // 可退态不该再出现不可退专有词（阿语「غير」、俄语 ЗАДАТОК、中文定金）
          // 中文同样要先剥「不适用定金罚则」这句否定表述，否则合规纸面会被判泄漏
          refLeaksIr: (lang === 'zh' && ref.replace(/不适用[^。；]*/g, ' ').indexOf('定金') >= 0) ||
            (lang === 'ru' && ref.indexOf('ЗАДАТОК') >= 0) ||
            (lang === 'ar' && ref.indexOf('غير قابلة للاسترداد') >= 0),
        };
      }
      P.setDepositRefundable(false);
      P.setPreviewLanguage('zh');
      const checks = {};
      for (let i = 0; i < keys.length; i += 1) {
        const lang = keys[i];
        const row = out[lang];
        checks['lang_' + lang] = row.irHasLabel && row.refHasLabel && row.refHasClause && row.refLeaksIr === false;
      }
      return {
        ok: Object.keys(checks).every(function (k) { return checks[k]; }),
        langs: out, checks: checks,
        want: want, clause: clause,
      };
    })()`
  );

  /* 页数：不可退 / 可退 各出中英两份，四份都必须 1 页（真导出后数 PDF 页对象，不用 scrollHeight 推）。 */
  {
    const NAME = 'deposit-export-pages';
    try {
      const stage = await win.webContents.executeJavaScript(`(async function () {
        const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
        const P = window.PIApp;
        const scope = document.getElementById('piExportScope');
        if (scope) { scope.value = 'both'; scope.dispatchEvent(new Event('change', { bubbles: true })); }
        const run = async function (refundable) {
          P.setData({ depositPct: 30 });
          P.setDepositRefundable(refundable);
          P.setDepositReturnDays(7);
          await wait(350);
          const result = await P.exportPdf();
          return {
            refundable: refundable,
            ok: Boolean(result && result.ok),
            reason: (result && result.reason) || '',
            files: ((result && result.files) || []).map(function (f) { return { name: f && f.name, path: f && f.path }; }),
          };
        };
        const ir = await run(false);
        const ref = await run(true);
        P.setDepositRefundable(false);
        P.setDepositReturnDays(0);
        return { ir: ir, ref: ref };
      })()`);

      const measure = (group) => (group.files || []).map((file) => ({
        name: file.name || '',
        mode: group.refundable ? 'refundable' : 'irrevocable',
        ...countPdfPages(file.path || ''),
      }));
      const files = [...measure(stage.ir), ...measure(stage.ref)];
      const checks = {
        irrevocableExported: stage.ir.ok === true && stage.ir.files.length >= 2,
        refundableExported: stage.ref.ok === true && stage.ref.files.length >= 2,
        fourFiles: files.length >= 4,
        allOnePage: files.length >= 4 && files.every((f) => f.pages === 1 && f.count === 1),
        namesDiffer: new Set(files.map((f) => f.name)).size === files.length,
      };
      const ok = Object.keys(checks).every((key) => checks[key]);
      assertions.push({ name: NAME, ok, value: { ok, checks, files, irReason: stage.ir.reason, refReason: stage.ref.reason } });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok, checks, files }));
    } catch (error) {
      assertions.push({ name: NAME, ok: false, error: String(error && error.message) });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok: false, error: String(error && error.message) }));
    }
  }

  /* 词表与纸面对账：口径要求「与 terms.json 逐字一致」。这条只读文件，不改词表。 */
  {
    const NAME = 'deposit-terms-alignment';
    try {
      const raw = fs.readFileSync(path.join(__dirname, '..', 'i18n', 'terms.json'), 'utf8');
      const words = [
        '定金', '订金', 'DEPOSIT', 'PREPAYMENT', 'ЗАДАТОК', 'АВАНС',
        'ANTICIPO NO REEMBOLSABLE', 'ANTICIPO REEMBOLSABLE',
        'ACOMPTE NON REMBOURSABLE', 'ACOMPTE REMBOURSABLE',
        'الدفعة المقدمة غير قابلة للاسترداد', 'دفعة مقدمة قابلة للاسترداد',
      ];
      const missing = words.filter((word) => raw.indexOf(word) < 0);
      const checks = { allPresent: missing.length === 0 };
      const ok = checks.allPresent;
      assertions.push({ name: NAME, ok, value: { ok, checks, missing, total: words.length } });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok, missing }));
    } catch (error) {
      assertions.push({ name: NAME, ok: false, error: String(error && error.message) });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok: false, error: String(error && error.message) }));
    }
  }

  /* 持久化：开关 + 天数 + 比例重载后一致；老草稿无这三个字段按「不可退 / 0 天」载入且不报错。 */
  {
    const NAME = 'deposit-persist';
    const DRAFT_KEY = await rendererKey('pi:current', 'yanjie:pi:current:v1');
    const BACKUP_KEY = 'yanjie:__smoke_deposit_backup';
    const reloadRenderer = async () => {
      const loaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
      win.webContents.reload();
      await Promise.race([loaded, delay(20000)]);
      const ready = await waitForRendererApi(win, 30000);
      await delay(500);
      return ready;
    };
    const guardScript = `(function () {
      const KEY = ${JSON.stringify(DRAFT_KEY)};
      const nativeSet = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === KEY) return;
        return nativeSet.call(this, k, v);
      };
      return true;
    })()`;
    try {
      const seeded = await win.webContents.executeJavaScript(`(async function () {
        const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
        const P = window.PIApp;
        const raw = window.localStorage.getItem(${JSON.stringify(DRAFT_KEY)});
        window.localStorage.setItem(${JSON.stringify(BACKUP_KEY)}, JSON.stringify({ draft: raw }));
        P.setData({ depositPct: 15 });
        P.setDepositRefundable(true);
        P.setDepositReturnDays(5);
        await wait(600);
        const draft = window.localStorage.getItem(${JSON.stringify(DRAFT_KEY)}) || '';
        const parsed = draft ? JSON.parse(draft) : {};
        return {
          refundable: P.getDepositRefundable(),
          days: P.getDepositReturnDays(),
          pct: P.getData().depositPct,
          saved: {
            refundable: parsed.depositRefundable,
            days: parsed.depositReturnDays,
            pct: parsed.depositPct,
          },
        };
      })()`);
      const reloadedOnce = await reloadRenderer();
      const after = await win.webContents.executeJavaScript(`(function () {
        const P = window.PIApp;
        return {
          refundable: P.getDepositRefundable(),
          days: P.getDepositReturnDays(),
          pct: P.getData().depositPct,
          capWarn: P.getDepositCapWarn(),
          audit: P.auditDepositMode(),
          paperHasDays: String(P.getPreviewText() || '').indexOf(String(P.getDepositReturnDays()) + ' 个工作日') >= 0,
        };
      })()`);
      // 老草稿：抹掉三个字段后重载
      await win.webContents.executeJavaScript(`(function () {
        const key = ${JSON.stringify(DRAFT_KEY)};
        const raw = window.localStorage.getItem(key);
        const draft = raw ? JSON.parse(raw) : {};
        delete draft.depositRefundable;
        delete draft.depositReturnDays;
        delete draft.depositPct;
        window.localStorage.setItem(key, JSON.stringify(draft));
        return true;
      })()`);
      await win.webContents.executeJavaScript(guardScript);
      const reloadedTwice = await reloadRenderer();
      const legacy = await win.webContents.executeJavaScript(`(function () {
        const P = window.PIApp;
        return { refundable: P.getDepositRefundable(), days: P.getDepositReturnDays(), capWarn: P.getDepositCapWarn() };
      })()`);
      const restored = await win.webContents.executeJavaScript(`(function () {
        const key = ${JSON.stringify(DRAFT_KEY)};
        const bk = ${JSON.stringify(BACKUP_KEY)};
        const raw = window.localStorage.getItem(bk);
        if (!raw) return { restored: false };
        const data = JSON.parse(raw);
        if (data.draft == null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, data.draft);
        window.localStorage.removeItem(bk);
        return { restored: true };
      })()`);
      await win.webContents.executeJavaScript(guardScript);
      const reloadedThird = await reloadRenderer();

      const checks = {
        savedToDraft: seeded.saved.refundable === true && Number(seeded.saved.days) === 5 && Number(seeded.saved.pct) === 15,
        reloadRefundable: after.refundable === true,
        reloadDays: Number(after.days) === 5,
        reloadPct: Number(after.pct) === 15,
        reloadCapWarnEmpty: after.capWarn === '',
        reloadAuditClean: Array.isArray(after.audit) && after.audit.length === 0,
        reloadDaysOnPaper: after.paperHasDays === true,
        legacyRefundableFalse: legacy.refundable === false,
        legacyDaysZero: Number(legacy.days) === 0,
        reloadsOk: reloadedOnce === true && reloadedTwice === true && reloadedThird === true,
        restoredDraft: restored && restored.restored !== false,
      };
      const ok = Object.keys(checks).every((key) => checks[key]);
      assertions.push({
        name: NAME,
        ok,
        value: { ok, checks, seeded: seeded, after: after, legacy: legacy },
      });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok, checks }));
    } catch (error) {
      try {
        await win.webContents.executeJavaScript(guardScript);
        await reloadRenderer();
      } catch (ignored) { /* 还原失败不掩盖原始错误 */ }
      assertions.push({ name: NAME, ok: false, error: String(error && error.message) });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok: false, error: String(error && error.message) }));
    }
  }

  /* ---- 老草稿换号（1.12.20 P0-1）：有单号、无规则指纹 → 打开不换号；改规则 → 按新规则重排、不额外烧流水 ----
   * 这条只有走「整页重载」才真跑到 init() → loadState() → ensureQuoteNo() 的老草稿分支（quote.js:182-185），
   * 而 executeJavaScript 在页面导航时会被销毁，所以不复用 runCheck：分三段执行，只记一条断言。
   * 2) 的「改规则」走的是设置面板同一条代码路径：YanJieDocNo.save(conf) + announce()（settings-ext.js:172-176）。 */
  {
    const NAME = 'docno-legacy-draft';
    const DRAFT_KEY = await rendererKey('quote:current', 'yanjie:quote:current:v1');
    const DOCNO_KEY = 'yanjie:docno:v1';
    const BACKUP_KEY = 'yanjie:__smoke_docno_backup';
    const LEGACY_NO = 'WANCHI-Q-20260105-007';
    const LEGACY_DAY = '2026-01-05';

    /* quote.js:1868 注册了 beforeunload → saveNow，重载时旧页面会把内存里的当前草稿写回去，
     * 正好把测试塞进去的状态冲掉。所以凡是要靠重载换草稿，先封住对这个键的写入。 */
    const guardScript = `(function () {
      const KEY = ${JSON.stringify(DRAFT_KEY)};
      const nativeSet = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === KEY) return;
        return nativeSet.call(this, k, v);
      };
      return true;
    })()`;

    /* 还原脚本：把测试前备份的草稿、单号设置、当天计数器原样放回，别把真实用户的草稿留成测试件 */
    const restoreScript = `(function () {
      const BK = ${JSON.stringify(BACKUP_KEY)};
      const raw = window.localStorage.getItem(BK);
      if (!raw) return { restored: false, reason: 'no backup' };
      const bk = JSON.parse(raw);
      if (bk.draft == null) window.localStorage.removeItem(${JSON.stringify(DRAFT_KEY)});
      else window.localStorage.setItem(${JSON.stringify(DRAFT_KEY)}, bk.draft);
      if (bk.docno == null) window.localStorage.removeItem(${JSON.stringify(DOCNO_KEY)});
      else window.localStorage.setItem(${JSON.stringify(DOCNO_KEY)}, bk.docno);
      const day = window.YanJieDocNo ? window.YanJieDocNo.dateKey(${JSON.stringify(LEGACY_DAY)}) : '';
       if (day) window.localStorage.setItem(window.YanJieMode ? window.YanJieMode.key('docno:seq:Q:' + day) : 'yanjie:docno:seq:Q:' + day, String(bk.counterBefore || 0));
      window.localStorage.removeItem(BK);
      return { restored: true, draftBack: bk.draft != null, docnoBack: bk.docno != null };
    })()`;

    const reloadRenderer = async () => {
      const loaded = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
      win.webContents.reload();
      await Promise.race([loaded, delay(20000)]);
      const ready = await waitForRendererApi(win, 30000);
      await delay(500);
      return Boolean(ready);
    };

    try {
      // 1) 造老草稿：只有单号，没有 docNoSig / docNoSerial / docNoManual（1.12.19 及更早存档的形状）
      const seed = await win.webContents.executeJavaScript(`(function () {
        const KEY = ${JSON.stringify(DRAFT_KEY)};
        const BK = ${JSON.stringify(BACKUP_KEY)};
        const day = window.YanJieDocNo.dateKey(${JSON.stringify(LEGACY_DAY)});
        const counterKey = (window.YanJieMode ? window.YanJieMode.key('docno:seq:Q:' + day) : 'yanjie:docno:seq:Q:' + day);
        const raw = window.localStorage.getItem(KEY);
        window.localStorage.setItem(BK, JSON.stringify({
          draft: raw,
          docno: window.localStorage.getItem(${JSON.stringify(DOCNO_KEY)}),
          counterBefore: Number(window.localStorage.getItem(counterKey) || 0),
        }));
        const draft = raw ? JSON.parse(raw) : {};
        const legacy = Object.assign({}, draft, {
          quoteNo: ${JSON.stringify(LEGACY_NO)},
          date: ${JSON.stringify(LEGACY_DAY)},
          customer: 'SMOKE LEGACY DRAFT',
        });
         delete legacy.docNoSig;
         delete legacy.docNoSerial;
         delete legacy.docNoManual;
         /* #160 补：1.12.19 及更早的存档没有 docNoIssued 这个键，但本装配流程前面的
          * 导出类断言（deposit-export-pages / quote-export-files ...）已经把导出快照写进
          * 那份草稿了。不删就不是「老草稿」而是「已导出的单」，冻结分支会按设计把号钉死，
          * 这条断言会假红。夹具必须构造出它声称要测的形状。 */
         delete legacy.docNoIssued;
        window.localStorage.setItem(KEY, JSON.stringify(legacy));
        return { seeded: true, legacyNo: legacy.quoteNo, day: day, counterBefore: Number(window.localStorage.getItem(counterKey) || 0) };
      })()`);

      await win.webContents.executeJavaScript(guardScript);
      const reloadedOnce = await reloadRenderer();

      // 2)+3) 真实 init 之后：读回单号 → 改一次规则 → 再改一次规则，看流水有没有被重复消耗
      const stage = await win.webContents.executeJavaScript(`(async function () {
        const app = window.QuoteApp;
        const D = window.YanJieDocNo;
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const bk = JSON.parse(window.localStorage.getItem(${JSON.stringify(BACKUP_KEY)}) || '{}');
        const s0 = app.getData();
        const day = D.dateKey(s0.date);
        const counterKey = (window.YanJieMode ? window.YanJieMode.key('docno:seq:Q:' + day) : 'yanjie:docno:seq:Q:' + day);
        const tail = (no) => String(no || '').split('-').pop();
        const loadedNo = s0.quoteNo;
        const adoptedSig = s0.docNoSig || '';
        const sigNow = D.signature();
        const counterAfterLoad = Number(window.localStorage.getItem(counterKey) || 0);
        // 设置面板改前缀走的就是这两行
        D.save({ prefix: 'WANCHI2' });
        D.announce();
        await wait(250);
        const s1 = app.getData();
        const c1 = Number(window.localStorage.getItem(counterKey) || 0);
        D.save({ prefix: 'WANCHI3' });
        D.announce();
        await wait(250);
        const s2 = app.getData();
        const c2 = Number(window.localStorage.getItem(counterKey) || 0);
        return {
          counterBefore: bk.counterBefore,
          day: day,
          loadedDate: s0.date,
          loadedCustomer: s0.customer,
          loadedNo: loadedNo,
          loadedNoSig: s0.docNoSig || '',
          adoptedSig: adoptedSig,
          sigNow: sigNow,
          counterAfterLoad: counterAfterLoad,
          reissuedNo: s1.quoteNo,
          reissuedSerial: tail(s1.quoteNo),
          counterAfterFirstChange: c1,
          secondNo: s2.quoteNo,
          secondSerial: tail(s2.quoteNo),
          counterAfterSecondChange: c2,
        };
      })()`);

      // 4) 还原并重载，把环境交回测试前的状态
      const restored = await win.webContents.executeJavaScript(restoreScript);
      await win.webContents.executeJavaScript(guardScript);
      const reloadedTwice = await reloadRenderer();

      const v = stage || {};
      const before = Number(v.counterBefore);
      const checks = {
        // 先自证「载入的确实是那条老草稿」：否则下面全是在测另一份状态
        loadedSeededDraft: v.loadedDate === LEGACY_DAY && v.loadedCustomer === 'SMOKE LEGACY DRAFT',
        loadedNoUnchanged: v.loadedNo === LEGACY_NO,
        sigAdopted: Boolean(v.adoptedSig) && v.adoptedSig === v.sigNow,
        loadBurnedNoSerial: v.counterAfterLoad === before,
        reissuedByNewRule:
          String(v.reissuedNo).indexOf('WANCHI2-Q-') === 0 && Number(v.reissuedSerial) === Number(v.counterAfterFirstChange),
        reissuedConsumedOne: v.counterAfterFirstChange === before + 1,
        secondChangeReusedSerial:
          String(v.secondNo).indexOf('WANCHI3-Q-') === 0 &&
          String(v.secondSerial) === String(v.reissuedSerial) &&
          v.counterAfterSecondChange === v.counterAfterFirstChange,
      };
      const ok = Object.keys(checks).every((k) => checks[k] === true) && reloadedOnce && reloadedTwice;
      assertions.push({
        name: NAME,
        ok: ok,
        value: {
          ok: ok,
          legacyNo: LEGACY_NO,
          loadedDate: v.loadedDate,
          loadedCustomer: v.loadedCustomer,
          afterLoadNo: v.loadedNo,
          afterLoadSig: v.loadedNoSig,
          signatureNow: v.sigNow,
          counterBefore: v.counterBefore,
          counterAfterLoad: v.counterAfterLoad,
          reissuedNo: v.reissuedNo,
          reissuedSerial: v.reissuedSerial,
          counterAfterFirstChange: v.counterAfterFirstChange,
          secondNo: v.secondNo,
          secondSerial: v.secondSerial,
          counterAfterSecondChange: v.counterAfterSecondChange,
          checks: checks,
          restored: restored && restored.restored !== false,
          reloaded: reloadedOnce && reloadedTwice,
          seeded: seed && seed.seeded === true,
        },
      });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify(assertions[assertions.length - 1]));
    } catch (error) {
      // 失败也要把草稿还原，别把真实用户的草稿留成测试件
      try {
        await win.webContents.executeJavaScript(restoreScript);
        await win.webContents.executeJavaScript(guardScript);
        await reloadRenderer();
      } catch {}
      assertions.push({ name: NAME, ok: false, error: String(error && error.message) });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify(assertions[assertions.length - 1]));
    }
  }

  /* ==== 外部数据层（任务 #60，重建原 #57）========================================
   * 数据源：map.huodaitianyan.com（港口拥堵 / 特殊事件 / 航线折线）、hsbianma.com（HS 反查）。
   * 冒烟态整体 offline，数据来自 app.whenReady 之前铺进缓存目录的 assets/extern-cache 实测快照。
   * 所以这里判的是**解析、匹配、降级、口径**；网络与新鲜度由 audit/run60.js 的真机阶段覆盖。
   * 快照缺失一律判红并写明原因 —— 断网不能等于通过。 */
  const externFixture = (() => {
    try {
      return externLayer.createExtern({
        offline: true,
        cacheDir: path.join(app.getPath('userData'), 'extern-cache'),
      });
    } catch (error) {
      return null;
    }
  })();

  /* 1) 港口匹配：默认装运港青岛必须能查到（#58 之前它一直是灰灯）、同城多码头聚合、查不到必须 unknown */
  {
    const NAME = 'extern-ports-match';
    try {
      if (!externFixture) throw new Error('extern layer unavailable');
      const want = [
        ['Qingdao', 'yellow', 3],
        ['Shanghai', 'red', 3],
        ['Ningbo', 'yellow', 5],
        ['Lagos (Apapa)', 'red', 1],
      ];
      const rows = {};
      const checks = {};
      for (const row of want) {
        const key = row[0];
        const st = await externFixture.ports.status(key);
        rows[key] = {
          ok: st.ok,
          level: st.level,
          terminals: st.terminals,
          levelSource: st.levelSource,
          matchedBy: st.matchedBy,
          nameCn: st.nameCn,
          reason: st.reason,
        };
        checks['match:' + key] = Boolean(st.ok) && st.level === row[1] && Number(st.terminals) === row[2];
      }
      checks['levelSource:congestion-points'] = want.every(
        (row) => rows[row[0]].levelSource === 'congestion-points'
      );
      /* 故意不存在港名：任务口径是「必须 unknown」。等级 unknown 是硬要求。
       * 另外单独锁一件事：垃圾输入不许被松散匹配解析成某个**真实港口**
       * （实测 'Zzqq Not A Real Port 999' 会命中 太田/OTA —— 因为 "nOTArealport" 里含 "OTA"）。
       * 灯虽然是灰的，但浮层会显示错误港口名，属于误导。 */
      const miss = await externFixture.ports.status('Zzqq Not A Real Port 999');
      rows.miss = {
        ok: miss.ok,
        level: miss.level,
        reason: miss.reason,
        matchedBy: miss.matchedBy || '',
        nameCn: miss.nameCn || '',
        nameEn: miss.nameEn || '',
        code: miss.code || '',
        candidates: (miss.candidates || []).length,
      };
      checks['unmatched:unknown'] = miss.level === 'unknown';
      checks['unmatched:noFalseMatch'] = !(miss.ok === true && String(miss.nameCn || '').trim() !== '');
      const ok = Object.keys(checks).every((key) => checks[key]);
      assertions.push({ name: NAME, ok, value: { ok, checks, rows } });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok, checks }));
    } catch (error) {
      assertions.push({ name: NAME, ok: false, error: String(error && error.message) });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok: false, error: String(error && error.message) }));
    }
  }

  /* 2) 红绿灯取值：状态→颜色映射；**拥堵源没有绿**，不在拥堵列表绝不等于畅通；两源都没有必须 unknown */
  {
    const NAME = 'extern-ports-levels';
    try {
      if (!externFixture) throw new Error('extern layer unavailable');
      const portsModule = require('./extern/ports');
      const map = {
        s0green: portsModule.statusToLevel('0') === 'green',
        s1yellow: portsModule.statusToLevel('1') === 'yellow',
        s2red: portsModule.statusToLevel('2') === 'red',
        blankUnknown: portsModule.statusToLevel('') === 'unknown',
        nullUnknown: portsModule.statusToLevel(null) === 'unknown',
        oddUnknown: portsModule.statusToLevel('9') === 'unknown',
        worstRed: portsModule.worstLevel(['green', 'red', 'yellow']) === 'red',
      };

      const loaded = await externFixture.ports.load();
      if (!loaded || !loaded.ok) throw new Error('ports dataset unavailable: ' + (loaded && loaded.reason));
      const list = loaded.list || [];

      // 2a 拥堵终端里一条绿都不该有（源站实测 148 黄 / 69 红 / 绿 0）。若出现绿，说明映射或源用法被改坏。
      const greenTerminals = [];
      for (const entry of list) {
        for (const term of entry.terminals || []) if (term.level === 'green') greenTerminals.push(term.name);
      }
      // 2b 绿只能来自 /api/ports 自带的 congestion_status="0"，且条目不能挂着拥堵终端
      const greenEntries = list.filter(
        (entry) => !(entry.terminals && entry.terminals.length) && String(entry.portStatus == null ? '' : entry.portStatus) === '0'
      );
      const meta = await externFixture.ports.meta();
      const greenViaPortsOnly = greenEntries.length === Number(meta.greenFromPorts) && greenEntries.length > 0;

      // 2c 不在拥堵列表也没有 ports 状态的港：必须 unknown，且不许被就近匹配到别的港
      const absent = ['Dalian', 'Lianyungang', 'Yantai', 'Rizhao'];
      const absentRows = {};
      for (const key of absent) {
        const st = await externFixture.ports.status(key);
        absentRows[key] = { ok: st.ok, level: st.level, nameCn: st.nameCn || '', reason: st.reason || '' };
      }
      const absentNeverGreen = absent.every((key) => absentRows[key].level !== 'green');
      const absentNoCrossMatch = absent.every((key) => {
        const row = absentRows[key];
        if (row.ok !== true) return true; // 没查到就是没查到，这是允许的降级
        return row.nameCn.indexOf(key === 'Lianyungang' ? '连云' : key === 'Dalian' ? '大连' : key) >= 0 ||
          row.nameCn === (key === 'Dalian' ? '大连' : key === 'Lianyungang' ? '连云港' : key === 'Yantai' ? '烟台' : '日照');
      });

      const checks = Object.assign({}, map, {
        noGreenTerminals: greenTerminals.length === 0,
        greenOnlyFromPorts: greenViaPortsOnly,
        absentNeverGreen,
        absentNoCrossMatch,
      });
      const ok = Object.keys(checks).every((key) => checks[key] === true);
      assertions.push({
        name: NAME,
        ok,
        value: {
          ok,
          checks,
          entries: list.length,
          greenTerminals: greenTerminals.slice(0, 5),
          greenFromPorts: meta.greenFromPorts,
          greenEntries: greenEntries.length,
          entriesWithCongestion: meta.entriesWithCongestion,
          absent: absentRows,
        },
      });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok, checks, entries: list.length }));
    } catch (error) {
      assertions.push({ name: NAME, ok: false, error: String(error && error.message) });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok: false, error: String(error && error.message) }));
    }
  }

  /* 3) 特殊事件口径：来源没有结束时间 → 不许出现「持续中 / 预计解除」，也不许造 endsAt 字段 */
  {
    const NAME = 'extern-incidents-shape';
    try {
      if (!externFixture) throw new Error('extern layer unavailable');
      const res = await externFixture.incidents.list();
      if (!res || !res.ok) throw new Error('incidents unavailable: ' + (res && res.reason));
      const items = res.data || [];
      const badShape = items.filter(
        (it) => !String(it.title || '').trim() || !String(it.region || '').trim() || !String(it.effectiveFromRaw || '').trim()
      );
      const inventedEnd = items.filter(
        (it) => Object.prototype.hasOwnProperty.call(it, 'effectiveTo') ||
          Object.prototype.hasOwnProperty.call(it, 'endsAt') ||
          Object.prototype.hasOwnProperty.call(it, 'durationDays')
      );
      const noDisclaimer = items.filter((it) => String(it.note || '').indexOf('未提供结束时间') < 0);
      const badSeverity = items.filter((it) => ['high', 'normal'].indexOf(it.severity) < 0);

      // 我们自己写的界面文案：来源没给的推断词一个都不许有
      const banned = ['持续中', '预计解除', '预计结束', '结束时间待定'];
      const uiFiles = ['port-ui.js', 'pi.js', 'quote.js', 'docs.js'];
      const wordHits = [];
      /* 只查**会进界面的字符串**：注释里正大光明写着「不许写持续中」是约束说明，不是文案。
       * 第一版没剥注释，把自己写的禁令当成了违规（判据错，已修）。 */
      const stripComments = (text) =>
        String(text)
          .replace(/\/\*[\s\S]*?\*\//g, ' ')
          .replace(/(^|[^:"'])\/\/[^\n]*/g, '$1 ');
      for (const file of uiFiles) {
        let raw = '';
        try {
          raw = stripComments(fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8'));
        } catch {
          continue;
        }
        for (const word of banned) {
          if (raw.indexOf(word) >= 0) wordHits.push(file + ':' + word);
        }
      }

      const checks = {
        hasItems: items.length > 0,
        allHaveTitleRegionDate: badShape.length === 0,
        noInventedEnd: inventedEnd.length === 0,
        disclaimerOnEveryItem: noDisclaimer.length === 0,
        severityEnum: badSeverity.length === 0,
        noInferenceWordsInUi: wordHits.length === 0,
      };
      const ok = Object.keys(checks).every((key) => checks[key] === true);
      assertions.push({
        name: NAME,
        ok,
        value: {
          ok,
          checks,
          count: items.length,
          sample: items.slice(0, 3).map((it) => ({ title: it.title, region: it.region, from: it.effectiveFromRaw, severity: it.severity, pending: it.pending, dateSuspect: it.dateSuspect })),
          badShape: badShape.map((it) => it.title),
          inventedEnd: inventedEnd.map((it) => it.title),
          wordHits,
        },
      });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok, checks, count: items.length }));
    } catch (error) {
      assertions.push({ name: NAME, ok: false, error: String(error && error.message) });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok: false, error: String(error && error.message) }));
    }
  }

  /* 4) 船期口径：必须带 basis，且写明「本机估算，非船公司班期」——来源根本没有班期数据 */
  {
    const NAME = 'extern-eta-basis';
    try {
      if (!externFixture) throw new Error('extern layer unavailable');
      const eta = await externFixture.eta.estimate('Qingdao', 'Lagos (Apapa)');
      if (!eta || !eta.ok) throw new Error('eta failed: ' + (eta && eta.reason));
      const basis = String(eta.basis || '');
      const checks = {
        hasBasis: basis.length > 0,
        nonCarrierDisclaimer: basis.indexOf('非船公司班期') >= 0,
        distanceSane: Number(eta.nm) > 6000 && Number(eta.nm) < 8500,
        totalDaysSane: Number(eta.totalDays) >= 22 && Number(eta.totalDays) <= 32,
        confidenceCapped: eta.confidence === 'medium' || eta.confidence === 'low',
      };
      const ok = Object.keys(checks).every((key) => checks[key] === true);
      assertions.push({
        name: NAME,
        ok,
        value: { ok, checks, nm: eta.nm, seaDays: eta.seaDays, totalDays: eta.totalDays, method: eta.method, confidence: eta.confidence, basis, etaDate: eta.etaDate, from: eta.from && eta.from.nameCn, to: eta.to && eta.to.nameCn, coordSource: [eta.from && eta.from.coordSource, eta.to && eta.to.coordSource] },
      });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok, checks, nm: eta.nm, totalDays: eta.totalDays }));
    } catch (error) {
      assertions.push({ name: NAME, ok: false, error: String(error && error.message) });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok: false, error: String(error && error.message) }));
    }
  }

  /* 5) HS 反查：excavator 必须是 2 个码（整机 8429521200[过期] + 配件 8431499900）、truck 8 个码；
   *    人工已填的码点候选只弹「是否替换」，绝不自动覆盖。 */
  {
    const NAME = 'hs-lookup-multi';
    try {
      if (!externFixture) throw new Error('extern layer unavailable');
      const hsHealth = await ensureRenderer();
      if (!hsHealth.ok) throw new Error('renderer_unavailable');
      const exc = await externFixture.hs.lookup('excavator');
      const truck = await externFixture.hs.lookup('truck');
      const excCodes = ((exc && exc.data) || []).map((it) => ({ code: it.code, expired: it.expired }));
      const truckCodes = ((truck && truck.data) || []).map((it) => it.code);
      const whole = excCodes.find((it) => it.code === '8429521200');
      const parts = excCodes.find((it) => it.code === '8431499900');

      const ui = await win.webContents.executeJavaScript(
        `(async function () {
          const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
          window.__YJ_TEST__.activate('quote');
          const P = window.PIApp;
          P.setTab('quote');
          P.setData({
            buyer: 'SMOKE BUYER LLC',
            piNo: 'PI-SMOKE-HS',
            date: '2026-12-02',
            tradeTerm: 'FOB',
            currency: 'USD',
            portLoading: 'Qingdao, China',
            portDestination: 'Lagos, Nigeria',
            payment: '30% T/T deposit, balance before shipment',
            delivery: 'Within 30 days after deposit',
            items: [{ description: 'Excavator', spec: '-', hsCode: '7208.51', qty: 1, unit: 'set', unitPrice: 100 }],
          });
          await wait(350);
          const host = document.getElementById('piItems');
          const row = host ? host.querySelector('.quote-item') : null;
          if (!row) return { ok: false, error: 'no item row' };
          const hsInput = row.querySelector('input[data-item-field="hsCode"]');
          const lookupBtn = row.querySelector('[data-hs-lookup]');
          if (!hsInput || !lookupBtn) return { ok: false, error: 'hs ui missing' };
          const manualBefore = hsInput.value;
          lookupBtn.click();
          await wait(250);
          const q = row.querySelector('[data-hs-query]');
          if (!q) return { ok: false, error: 'no query input' };
          q.value = 'excavator';
          q.dispatchEvent(new Event('input', { bubbles: true }));
          const searchBtn = row.querySelector('[data-hs-search]');
          if (!searchBtn) return { ok: false, error: 'no search button' };
          searchBtn.click();
          let picks = [];
          for (let i = 0; i < 25; i++) {
            await wait(200);
            picks = Array.prototype.slice.call(row.querySelectorAll('[data-hs-pick]')).map(function (el) {
              return el.getAttribute('data-hs-pick');
            });
            if (picks.length) break;
          }
          const manualAfterSearch = hsInput.value;
          let pendingShown = false;
          let confirmBtn = null;
          const first = row.querySelector('[data-hs-pick]');
          if (first) {
            first.click();
            await wait(200);
            confirmBtn = row.querySelector('[data-hs-replace]');
            pendingShown = Boolean(confirmBtn);
          }
          const afterPick = hsInput.value;
          if (confirmBtn) {
            confirmBtn.click();
            await wait(200);
          }
          return {
            ok: true,
            picks: picks,
            manualBefore: manualBefore,
            manualAfterSearch: manualAfterSearch,
            pendingShown: pendingShown,
            afterPick: afterPick,
            afterConfirm: hsInput.value,
            panelText: (row.querySelector('[data-hs-panel]') || {}).innerText || '',
          };
        })()`
      );

      const checks = {
        excavatorTwoCodes: excCodes.length === 2,
        excavatorWholeExpired: Boolean(whole) && whole.expired === true,
        excavatorPartsNotExpired: Boolean(parts) && parts.expired === false,
        truckEightCodes: truckCodes.length === 8,
        uiLoaded: Boolean(ui && ui.ok),
        uiTwoCandidates: Boolean(ui && ui.picks && ui.picks.length === 2),
        manualNotTouchedBySearch: Boolean(ui) && ui.manualAfterSearch === '7208.51',
        manualNotOverwrittenByPick: Boolean(ui) && ui.afterPick === '7208.51',
        replaceConfirmedExplicitly: Boolean(ui) && ui.afterConfirm !== '7208.51' && ui.afterConfirm !== '',
        keepPromptShown: Boolean(ui) && ui.pendingShown === true,
      };
      const ok = Object.keys(checks).every((key) => checks[key] === true);
      assertions.push({
        name: NAME,
        ok,
        value: { ok, checks, excavator: excCodes, truckCount: truckCodes.length, truckSample: truckCodes.slice(0, 3), query: exc && exc.query, uiError: (ui && ui.error) || '' , ui: ui && { manualBefore: ui.manualBefore, manualAfterSearch: ui.manualAfterSearch, afterPick: ui.afterPick, afterConfirm: ui.afterConfirm, picks: ui.picks } },
      });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok, checks }));
    } catch (error) {
      assertions.push({ name: NAME, ok: false, error: String(error && error.message) });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok: false, error: String(error && error.message) }));
    }
  }

  /* 6) 降级：外部数据整体不可用时，港口字段仍能填、能存、能导出；界面显「无数据」，绝不发绿 */
  {
    const NAME = 'extern-degrade';
    try {
      const degHealth = await ensureRenderer();
      if (!degHealth.ok) throw new Error('renderer_unavailable');
      const value = await win.webContents.executeJavaScript(
        `(async function () {
          const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
          window.__YJ_TEST__.activate('quote');
          const P = window.PIApp;
          P.setTab('quote');
          const errors = [];
          const onError = function (event) { errors.push(String((event && event.message) || 'error')); };
          window.addEventListener('error', onError);
          const onReject = function (event) { errors.push('unhandledrejection: ' + String((event && event.reason) || '')); };
          window.addEventListener('unhandledrejection', onReject);

          P.setData({
            buyer: 'SMOKE BUYER LLC',
            piNo: 'PI-SMOKE-DEGRADE',
            date: '2026-12-02',
            tradeTerm: 'FOB',
            currency: 'USD',
            portLoading: 'Qingdao, China',
            portDestination: 'Dalian, China',
            payment: '30% T/T deposit, balance before shipment',
            delivery: 'Within 30 days after deposit',
            items: [{ description: 'Steel Plate', spec: '3.0mm', hsCode: '', qty: 2, unit: 'ton', unitPrice: 100 }],
          });
          await wait(300);

          // 硬失败：把取数通道打成 reject，界面不许因此崩，也不许把港口当成畅通
          const api = window.Extern;
          const backup = api && api.ports ? api.ports.status : null;
          if (api && api.ports) api.ports.status = function () { return Promise.reject(new Error('FORCED_DOWN')); };
          if (window.PortUI) await window.PortUI.refresh();
          await wait(600);
          const stateDown = window.PortUI ? window.PortUI.getState() : null;
          if (api && api.ports && backup) api.ports.status = backup;
          if (window.PortUI) await window.PortUI.refresh();
          await wait(600);
          const stateBack = window.PortUI ? window.PortUI.getState() : null;

          const loadingValue = document.getElementById('piPortLoading').value;
          const destValue = document.getElementById('piPortDestination').value;
          const preview = P.getPreviewText();
          const exported = await P.exportPdf();
          window.removeEventListener('error', onError);
          window.removeEventListener('unhandledrejection', onReject);
          return {
            ok: true,
            errors: errors,
            stateDown: stateDown,
            stateBack: stateBack,
            loadingValue: loadingValue,
            destValue: destValue,
            paperHasPorts: preview.indexOf('Dalian') >= 0 && preview.indexOf('Qingdao') >= 0,
            /* exportPdf 的返回形状有两种：单份 {path,name}、多份 {files:[{path,name}]}。
             * 第一版只认 {name}，把「真的导出了两份 PDF」判成失败（判据错，已修）。 */
            exportResult: (function (r) {
              if (!r) return { present: false };
              const list = Array.isArray(r.files) ? r.files : [];
              const files = list
                .map(function (f) {
                  if (typeof f === 'string') return { name: f, path: f };
                  return { name: (f && f.name) || '', path: (f && f.path) || '' };
                })
                .filter(function (f) { return f.name || f.path; });
              if (!files.length && (r.name || r.path)) files.push({ name: r.name || '', path: r.path || '' });
              return {
                present: true,
                canceled: Boolean(r.canceled),
                problems: r.problems || [],
                files: files,
              };
            })(exported),
          };
        })()`
      );

      /* 「返回了」不等于「落盘了」：导出对象好看、文件不存在的情况必须能判出来。
       * 所以逐份 stat 一遍，只有真实存在且 >4KB 的 PDF 才算导出成功。 */
      const exportFiles = (((value && value.exportResult && value.exportResult.files) || []))
        .map((f) => {
          let size = 0;
          try {
            size = fs.statSync(f.path || f.name).size;
          } catch (error) {
            size = 0;
          }
          return { name: f.name, path: f.path, size };
        });
      const filesOnDisk = exportFiles.filter((f) => f.size > 4000).length;

      const downLevel = (value && value.stateDown && value.stateDown.destination && value.stateDown.destination.level) || 'unknown';
      const downChip = (value && value.stateDown && value.stateDown.destination && value.stateDown.destination.chipText) || '';
      const downTip = (value && value.stateDown && value.stateDown.destination && value.stateDown.destination.tooltip) || '';
      const checks = {
        noRuntimeErrors: Boolean(value) && (value.errors || []).length === 0,
        fieldKeepsValue: Boolean(value) && value.destValue === 'Dalian, China' && value.loadingValue === 'Qingdao, China',
        notGreenWhenDown: downLevel === 'unknown',
        chipSaysNoData: downChip.indexOf('数据') >= 0 || downChip.indexOf('未查询') >= 0 || downChip.indexOf('无') >= 0,
        tipWarnsNotClear: downTip.indexOf('不能据此判断') >= 0 || downTip.indexOf('无数据') >= 0,
        paperKeepsPorts: Boolean(value) && value.paperHasPorts === true,
        exportStillWorks: Boolean(value) &&
          Boolean(value.exportResult && value.exportResult.present) &&
          value.exportResult.canceled !== true &&
          filesOnDisk >= 1,
        backAfterRecovery: Boolean(value && value.stateBack && value.stateBack.destination),
      };
      const ok = Object.keys(checks).every((key) => checks[key] === true);
      assertions.push({
        name: NAME,
        ok,
        value: {
          ok,
          checks,
          errors: (value && value.errors) || [],
          down: { level: downLevel, chipText: downChip, tooltip: downTip },
          back: value && value.stateBack && value.stateBack.destination ? { level: value.stateBack.destination.level, chipText: value.stateBack.destination.chipText } : null,
          exportResult: value && value.exportResult,
          exportFiles,
          filesOnDisk,
        },
      });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok, checks }));
    } catch (error) {
      assertions.push({ name: NAME, ok: false, error: String(error && error.message) });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok: false, error: String(error && error.message) }));
    }
  }

  /* 7) 第三方数据不上纸面：PI 中英 + 报价单全文检索，一个词都不许有 */
  {
    const NAME = 'extern-not-on-paper';
    try {
      const paperHealth = await ensureRenderer();
      if (!paperHealth.ok) throw new Error('renderer_unavailable');
      const value = await win.webContents.executeJavaScript(
        `(async function () {
          const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
          window.__YJ_TEST__.activate('quote');
          const P = window.PIApp;
          const Q = window.QuoteApp;
          const data = {
            buyer: 'SMOKE BUYER LLC',
            piNo: 'PI-SMOKE-PAPER',
            date: '2026-12-02',
            tradeTerm: 'CIF',
            currency: 'USD',
            portLoading: 'Qingdao, China',
            portDestination: 'Lagos, Nigeria',
            payment: '30% T/T deposit, balance before shipment',
            delivery: 'Within 30 days after deposit',
            freight: 2500,
            insurance: 110,
            items: [{ description: 'Excavator', spec: '-', hsCode: '8429521200', qty: 1, unit: 'set', unitPrice: 100 }],
          };
          P.setTab('quote');
          P.setData(data);
          await wait(300);
          if (window.PortUI) await window.PortUI.refresh();
          await wait(600);
          const zh = P.getPreviewText();
          P.setPreviewLanguage && P.setPreviewLanguage('en');
          await wait(400);
          const en = P.getPreviewText();
          P.setPreviewLanguage && P.setPreviewLanguage('zh');

          /* 报价单没有 setData（那是 PI 的接口），只能像用户一样改输入框。
           * 第一版直接调 Q.setData 报 'not a function'——断言写错，不是产品缺接口。 */
          let quoteText = '';
          const setVal = function (id, v) {
            const el = document.getElementById(id);
            if (!el) return false;
            el.value = String(v);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
          };
          if (Q) {
            setVal('quoteCustomer', 'SMOKE BUYER LLC');
            setVal('quoteDestination', 'Lagos, Nigeria');
            await wait(600);
            quoteText = Q.getPreviewText ? Q.getPreviewText() : '';
          }
          /* 灯能不能亮，要用**目录里真有的港名**去验（组合框选出来的就是这种写法）；
           * 再单独验一件事：应用自己的默认装运港写法 'Qingdao, China'（pi.js:540）能不能解析。
           * 两者分开判，红的时候能直接指到是「灯没渲染」还是「写法没归一化」。 */
          const readChip = function () {
            const st = window.PortUI ? window.PortUI.getState() : null;
            return {
              chip: st && st.destination ? st.destination.chipText : '',
              level: st && st.destination ? st.destination.level : '',
            };
          };
          setVal('piPortDestination', 'Lagos (Apapa)');
          await wait(1200);
          const canonical = readChip();
          setVal('piPortDestination', 'Lagos, Nigeria');
          await wait(1200);
          const commaForm = readChip();

          const exLevels = {};
          try {
            if (window.Extern && window.Extern.ports) {
              const probes = ['Lagos (Apapa)', 'Qingdao', 'Qingdao, China'];
              for (let i = 0; i < probes.length; i += 1) {
                const st = await window.Extern.ports.status(probes[i]);
                exLevels[probes[i]] = { ok: st.ok, level: st.level, reason: st.reason || '' };
              }
            }
          } catch (error) {
            exLevels.error = String(error && error.message);
          }

          return {
            ok: true,
            zhLen: zh.length,
            enLen: en.length,
            quoteLen: quoteText.length,
            zh: zh,
            en: en,
            quote: quoteText,
            canonical: canonical,
            commaForm: commaForm,
            exLevels: exLevels,
          };
        })()`
      );

      const banned = ['拥堵', '塞港', '压港', '红绿灯', '军事演习', '实弹射击', '船期', 'congestion', 'ETA'];
      const hits = { zh: [], en: [], quote: [] };
      for (const word of banned) {
        if (String((value && value.zh) || '').indexOf(word) >= 0) hits.zh.push(word);
        if (String((value && value.en) || '').indexOf(word) >= 0) hits.en.push(word);
        if (String((value && value.quote) || '').indexOf(word) >= 0) hits.quote.push(word);
      }
      /* 三份都要出、都要扫过：PI 中文 / PI 英文 / 报价单。
       * 光看「长度 > 200」不够——纸面若是空的或没带上刚填的数据，扫出来当然 0 命中。
       * 所以再要求三份里都能看到这次填的买方名，确认扫的是真纸面。 */
      const buyerToken = 'SMOKE BUYER LLC';
      const checks = {
        piZhRendered: Boolean(value) && value.zhLen > 200,
        piEnRendered: Boolean(value) && value.enLen > 200,
        quoteRendered: Boolean(value) && value.quoteLen > 100,
        piZhHasData: Boolean(value) && String(value.zh || '').indexOf(buyerToken) >= 0,
        piEnHasData: Boolean(value) && String(value.en || '').indexOf(buyerToken) >= 0,
        quoteHasData: Boolean(value) && String(value.quote || '').indexOf(buyerToken) >= 0,
        threeDocsScanned: Boolean(value) && value.zhLen > 200 && value.enLen > 200 && value.quoteLen > 100,
        noThirdPartyWords: hits.zh.length === 0 && hits.en.length === 0 && hits.quote.length === 0,
        // 界面上确实有红绿灯（用目录里真有的写法验，避免"没接功能"的假绿）
        uiHasLevel: Boolean(value) && Boolean(value.canonical) && ['green', 'yellow', 'red'].indexOf(value.canonical.level) >= 0,
        /* 应用自己的默认装运港写法（pi.js:540 'Qingdao, China'）必须能解析出灯。
         * 实测 status('Qingdao, China') → NOT_FOUND，而 status('Qingdao') → yellow/3；
         * 也就是默认新建的 PI 上，装运港会显示「无数据」。这是真缺陷，不放宽。 */
        uiDefaultPortResolves: Boolean(value) &&
          Boolean(value.exLevels) &&
          Boolean(value.exLevels['Qingdao, China']) &&
          value.exLevels['Qingdao, China'].level !== 'unknown',
      };
      const ok = Object.keys(checks).every((key) => checks[key] === true);
      assertions.push({
        name: NAME,
        ok,
        value: {
          ok,
          checks,
          hits,
          lengths: { zh: value && value.zhLen, en: value && value.enLen, quote: value && value.quoteLen },
          ui: {
            canonical: value && value.canonical,
            commaForm: value && value.commaForm,
            exLevels: value && value.exLevels,
          },
        },
      });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok, checks, hits }));
    } catch (error) {
      assertions.push({ name: NAME, ok: false, error: String(error && error.message) });
      console.log('[smoke] check ' + NAME + ': ' + JSON.stringify({ ok: false, error: String(error && error.message) }));
    }
  }

  smokeCompleted = true;
  clearInterval(flushTimer);
  writeRunMeta();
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

/**
 * 从单据文本里认字段。
 * rows 可选：传了才做「抬头块 = 卖方」的位置判定，没有就只按标签认。
 * 规则里补的变体全是真实单据上确实存在的写法（Invoice to / Place of Shipment / Sold to 等），
 * 不是为了凑数加的同义词——每一条都能在客户来单上找到出处。
 */
function detectDocFields(text, rows) {
  const t = String(text || '');
  const rules = [
    ['PI 单号', /(proforma\s*invoice|commercial\s*invoice|\bPI\b)\s*(no\.?|number|#)?/i],
    // 买方块：Invoice to / Sold to / Consignee / Messrs / Applicant 都是买方栏的标法
    ['买方', /(invoice\s*to|sold\s*to|buyer|consignee|messrs|applicant|买方)/i],
    // 卖方块：有标签的先按标签认；SHANDONG WANCHI GROUP 这类无标记抬头由下面的位置判定兜底
    ['卖方', /(seller|exporter|beneficiary|shipper|manufacturer|supplier|卖方)/i],
    ['贸易术语', /\b(EXW|FCA|FOB|CFR|CIF|CPT|CIP|DAP|DPU|DDP)\b/],
    // 装运港：Place of Shipment / Port of Loading / Shipment from 是同一件事的不同写法
    ['装运港', /(port\s*of\s*loading|loading\s*port|place\s*of\s*shipment|port\s*of\s*shipment|shipment\s*from|装运港)/i],
    ['目的港', /(port\s*of\s*discharge|destination|discharge\s*port|目的港)/i],
    ['付款方式', /(payment\s*terms?|\bT\/T\b|\bL\/C\b|deposit|付款)/i],
    ['金额合计', /(total|amount|合计|总计)/i],
    ['HS 编码', /(hs\s*code|commodity\s*code|商品编码)/i],
    ['箱单信息', /(packing|gross\s*weight|net\s*weight|CBM|件数|毛重|净重)/i],
    ['银行信息', /(bank|swift|account\s*no|开户行|账号)/i],
    ['有效期', /(validity|valid\s*until|有效期)/i],
  ];
  const hit = new Set(rules.filter(([, re]) => re.test(t)).map(([name]) => name));

  /* 位置判定（只在没认出卖方标签时用）：外贸单据的抬头块就是卖方/出口方。
   * 判据两条同时成立，避免把客户的「Invoice to」块误判成卖方：
   *   ① 出现在买方块之前；② 该行含公司后缀（CO.,LTD / LIMITED / GROUP / GMBH / LLC…）。 */
  if (!hit.has('卖方') && Array.isArray(rows) && rows.length) {
    const companyRe = /(co\.?,?\s*ltd|company\s+limited|\blimited\b|\bgroup\b|\binc\b|gmbh|\bl\.?l\.?c\b|\bs\.?a\.?\b|\bcorp)/i;
    const buyerRe = /(invoice\s*to|sold\s*to|buyer|consignee|messrs|applicant)/i;
    for (const line of rows.slice(0, 4)) {
      const lineText = (line || []).join(' ');
      if (buyerRe.test(lineText)) break; // 已经走到买方块了，抬头区结束
      if (companyRe.test(lineText)) {
        hit.add('卖方');
        break;
      }
    }
  }
  return rules.map(([name]) => name).filter((name) => hit.has(name));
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

/* ---------------- xlsx 解包与单元格抽取 ----------------
 *
 * 这里原来是一把抓：/<c\b([^>]*)>([\s\S]*?)<\/c>/g。
 * 病根是**自闭合的空单元格**——<c r="B1" s="4"/> 没有 </c>，于是它会从自己的 <c
 * 一路吃到下一个真实单元格的 </c>：m[1] 里没有 t="s"，type !== 's'，
 * 就把 <v> 里的 sharedStrings **索引**当内容吐出来。
 * 真实客户 PI（G20261125，119 个 <c> 里 85 个自闭合）因此丢掉
 * Proforma / PI NO. / G20261125 / VALIDITY / CIF Price / CIF Total / 30% DEPOSIT /
 * REMARKS / Bank Information / SWIFT / Tanga，只剩一个 DESCRIPTION，
 * 12 条字段规则只中 1 条，抽出来 654 字符。
 *
 * 现在的做法，四点缺一不可：
 *   1) 先认**开标签**，再看它是不是以 "/>" 收尾：自闭合即空单元格，只记坐标、不取值；
 *   2) 非自闭合才向后找最近的 </c>，绝不跨单元格；
 *   3) 坐标 r="A1" 一律保留——合并区、列宽、版式块全靠它，丢了就只剩无坐标扁平串；
 *   4) XML 实体要解码（&#10; &amp; 等），否则单元格里的换行和 & 全是字面量。
 */

/** 解码 XML 实体。&amp; 必须放最后，否则 "&amp;lt;" 会被二次解码成 "<"。 */
function decodeXmlEntities(value) {
  const cp = (code) => {
    try {
      return String.fromCodePoint(code);
    } catch {
      return '';
    }
  };
  return String(value == null ? '' : value)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => cp(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => cp(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** "A"→0 "Z"→25 "AA"→26；越界返回 -1。 */
function colIndexOf(letters) {
  const text = String(letters || '').toUpperCase();
  if (!/^[A-Z]+$/.test(text)) return -1;
  let n = 0;
  for (const ch of text) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/**
 * 解包 xlsx 并抽出**保留行结构**的二维数组 + 带坐标的单元格表。
 * 返回 { ok, text, chars, rows, cells, merges, colWidths, dimension, sheet }。
 * rows 是 grid[行-1][列]，列号从 0 起；空格子补空串，不改变列位置。
 */
async function readXlsxSheet(filePath) {
  const os = require('os');
  const { execFile } = require('child_process');
  const tmp = path.join(os.tmpdir(), 'yanjie-xlsx-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
  fs.mkdirSync(tmp, { recursive: true });
  try {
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

    // sharedStrings：t="s" 的单元格存的是这里的下标，不是内容
    const shared = readIf(path.join(unzipDir, 'xl', 'sharedStrings.xml'));
    const strings = [];
    const si = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = si.exec(shared)) !== null) {
      const runs = m[1].match(/<t[^>]*>([\s\S]*?)<\/t>/g) || [];
      strings.push(decodeXmlEntities(runs.map((t) => t.replace(/<[^>]+>/g, '')).join('')));
    }

    // 工作表：不是所有 xlsx 都叫 sheet1.xml，按文件名里的序号取第一张
    const sheetDir = path.join(unzipDir, 'xl', 'worksheets');
    let sheetFile = path.join(sheetDir, 'sheet1.xml');
    if (!fs.existsSync(sheetFile) && fs.existsSync(sheetDir)) {
      const candidates = fs
        .readdirSync(sheetDir)
        .filter((name) => /^sheet\d+\.xml$/i.test(name))
        .sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')));
      if (candidates.length) sheetFile = path.join(sheetDir, candidates[0]);
    }
    const sheet = readIf(sheetFile);
    if (!sheet) return { ok: false, message: 'xlsx 里没有可读的工作表（xl/worksheets 为空）' };

    const rows = []; // rows[行-1][列] = 文本，保留行结构
    const cells = []; // 带坐标的单元格，版式块要用
    let maxRow = 0;
    let maxCol = -1;

    // 只认开标签：/<c ...> 或 /<c ... />，自闭合即空单元格
    const tagRe = /<c\b([^>]*?)(\/?)>/g;
    while ((m = tagRe.exec(sheet)) !== null) {
      const attrs = m[1] || '';
      const selfClosing = m[2] === '/';
      const refMatch = attrs.match(/\br="([A-Za-z]+)(\d+)"/);
      const rowNo = refMatch ? Number(refMatch[2]) : 0;
      const colNo = refMatch ? colIndexOf(refMatch[1]) : -1;

      const type = selfClosing ? '' : (attrs.match(/\bt="([^"]*)"/) || [])[1] || '';
      let value = '';
      if (!selfClosing) {
        // 不跨单元格：从开标签之后找最近的 </c>
        const close = sheet.indexOf('</c>', tagRe.lastIndex);
        if (close < 0) break;
        const inner = sheet.slice(tagRe.lastIndex, close);
        tagRe.lastIndex = close + 4;
        if (type === 'inlineStr') {
          value = decodeXmlEntities((inner.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1] || '');
        } else {
          const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
          if (v != null) value = type === 's' ? strings[Number(v)] || '' : decodeXmlEntities(v);
          // 极少数文件把内联串写在 <is><t> 里却没写 t="inlineStr"
          else value = decodeXmlEntities((inner.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1] || '');
        }
      }

      if (rowNo > 0 && colNo >= 0) {
        if (!rows[rowNo - 1]) rows[rowNo - 1] = [];
        rows[rowNo - 1][colNo] = value;
        // type 一并留着：'s'=共享串、''=数字、'inlineStr'=内联串。
        // 旧 bug 的特征就是「type 丢了」，所以这一个字段本身就能当泄漏判据。
        cells.push({ ref: String(refMatch[1]).toUpperCase() + rowNo, row: rowNo - 1, col: colNo, type, value });
        if (rowNo > maxRow) maxRow = rowNo;
        if (colNo > maxCol) maxCol = colNo;
      }
    }

    // 补空洞成规整二维数组：列位置不能因为空格子被挤掉
    const grid = [];
    for (let r = 0; r < maxRow; r += 1) {
      const line = [];
      for (let c = 0; c <= maxCol; c += 1) line.push((rows[r] && rows[r][c]) || '');
      grid.push(line);
    }

    // 合并区与列宽：第 2 步铺版式块时要，随解析结果一起返回，避免二次解包
    const merges = [];
    const mergeRe = /<mergeCell\s+ref="([^"]+)"/g;
    while ((m = mergeRe.exec(sheet)) !== null) {
      const parts = String(m[1]).split(':');
      const a = (parts[0] || '').match(/^([A-Za-z]+)(\d+)$/);
      const b = (parts[1] || parts[0] || '').match(/^([A-Za-z]+)(\d+)$/);
      if (!a || !b) continue;
      const colA = colIndexOf(a[1]);
      const colB = colIndexOf(b[1]);
      if (colA < 0 || colB < 0) continue;
      merges.push({
        ref: m[1],
        row: Number(a[2]) - 1,
        col: colA,
        rowSpan: Math.max(1, Number(b[2]) - Number(a[2]) + 1),
        colSpan: Math.max(1, colB - colA + 1),
      });
    }

    const colWidths = [];
    const colRe = /<col\b([^>]*?)\/?>/g;
    while ((m = colRe.exec(sheet)) !== null) {
      const attrs = m[1] || '';
      const min = Number((attrs.match(/\bmin="(\d+)"/) || [])[1]);
      const max = Number((attrs.match(/\bmax="(\d+)"/) || [])[1] || min);
      const width = Number((attrs.match(/\bwidth="([\d.]+)"/) || [])[1]);
      if (!(min > 0) || !(width > 0)) continue;
      for (let c = min; c <= Math.max(min, max); c += 1) colWidths[c - 1] = width;
    }

    /* 行高：只有列宽没有行高，版式块的 y/h 就只能靠默认值猜，
     * 而这份 PI 的抬头、明细区、条款区行高明显不一样（有 hr=高的行）。
     * ht 单位是磅（pt），换算成 px 时按 96dpi 乘 4/3。 */
    const rowHeights = [];
    const rowRe = /<row\b([^>]*?)>/g;
    while ((m = rowRe.exec(sheet)) !== null) {
      const attrs = m[1] || '';
      const r = Number((attrs.match(/\br="(\d+)"/) || [])[1]);
      const ht = Number((attrs.match(/\bht="([\d.]+)"/) || [])[1]);
      if (r > 0 && ht > 0) rowHeights[r - 1] = ht;
    }

    // 纸面上一个单元格常靠换行排版，拼扁平文本时压成空格；真实换行留在 rows 里
    const flat = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const text = grid
      .map((line) => line.map(flat).filter(Boolean).join(' | '))
      .filter(Boolean)
      .join('\n');

    return {
      ok: true,
      text,
      chars: text.length,
      rows: grid,
      cells,
      merges,
      colWidths,
      rowHeights,
      dimension: { rows: maxRow, cols: maxCol + 1 },
      sheet: path.basename(sheetFile),
      sharedCount: strings.length,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/* ---------------- #120 第 2 步：xlsx 坐标 → layout.blocks ----------------
 *
 * 为什么不用 OCR / 不让 AI 生成版式：xlsx 自带精确的 r="A1" 坐标、mergeCells 与 cols/row ht，
 * 比猜坐标准得多，也更符合 template-ai.js 那条边界（不生成版式、不上传整份文件）。
 *
 * 坐标口径与图片模板的 block 完全一致：x/y/w/h 都是 0~100 的百分比，
 * 所以渲染侧不需要为 xlsx 另写一套定位。
 *
 * 唯一的前提差异：xlsx 没有「底图」。layout.image 留 null，由渲染侧按 sheet 分支处理。
 */

/* 只认 tpl-fields 里存在的字段键，避免这里长出第二套字段名 */
const SHEET_FIELD_RULES = [
  [/\bPI\s*NO|\bINVOICE\s*NO|\bQUOTATION\s*NO|单号/i, 'docNo'],
  [/VALIDITY|有效期/i, 'validity'],
  [/^\s*DATE\b|报价日期|单据日期/i, 'date'],
  [/INVOICE\s*TO|SOLD\s*TO|MESSRS|\bBUYER\b|客户名称|买方/i, 'buyer'],
  [/PLACE\s*OF\s*SHIPMENT|PORT\s*OF\s*LOADING|\bPOL\b|装运港/i, 'portLoading'],
  [/PORT\s*OF\s*DESTINATION|\bDESTINATION\b|目的港|目的口岸/i, 'destination'],
  [/\bTOTAL\b|AMOUNT|金额合计|合计/i, 'total'],
  [/CURRENCY|币种|报价币种/i, 'currency'],
  [/DEPOSIT|BALANCE|定金|尾款|余款/i, 'payment'],
  [/PAYMENT\s*TERMS?|付款方式/i, 'payment'],
  [/TERMS?\s*OF\s*(PRICE|DELIVERY)|TRADE\s*TERM|INCOTERM|\bCIF\b|\bFOB\b|\bCFR\b|\bEXW\b|\bDDP\b|\bFCA\b|贸易术语/i, 'tradeTerm'],
  [/REMARK|备注/i, 'remarks'],
  [/BANK|SWIFT|ACCOUNT\s*NUMBER|BENEFICIARY|开户行|账号/i, 'bank'],
];

/* 九个分区：验收里点名的那九块，按行文顺序给出，认不出就如实标 false */
const SHEET_SECTIONS = [
  { key: 'seller', name: '抬头（卖方）', zone: 'header', test: /WANCHI|CO\.,?\s*LTD|COMPANY|卖方|公司名/i },
  { key: 'buyer', name: 'Invoice to（买方）', zone: 'header', test: /INVOICE\s*TO|SOLD\s*TO|MESSRS|BUYER/i },
  { key: 'docMeta', name: '右侧单号 / 日期 / 有效期', zone: 'header', test: /PI\s*NO|INVOICE\s*NO|VALIDITY|DATE/i },
  { key: 'items', name: '明细表', zone: 'items', test: /DESCRIPTION|ITEM|QTY|QUANTITY|UNIT\s*PRICE|AMOUNT/i },
  { key: 'total', name: 'CIF Total（金额合计）', zone: 'totals', test: /\bTOTAL\b/i },
  { key: 'payment', name: '定金 / 尾款', zone: 'other', test: /DEPOSIT|FINAL\s*PAYMENT|BALANCE/i },
  { key: 'remarks', name: 'REMARKS（备注）', zone: 'other', test: /REMARK/i },
  { key: 'bank', name: '银行信息', zone: 'other', test: /BANK|SWIFT|ACCOUNT\s*NUMBER/i },
  { key: 'signature', name: '签字 / 盖章', zone: 'signature', test: /SIGNATURE|AUTHORIZED|SEAL|盖章|签字/i },
];

function buildSheetLayout(sheet) {
  if (!sheet || !sheet.ok || !Array.isArray(sheet.cells)) return null;
  const cols = Math.max(1, (sheet.dimension && sheet.dimension.cols) || 1);
  const rows = Math.max(1, (sheet.dimension && sheet.dimension.rows) || 1);

  /* 列宽单位是「字符数」，行高单位是磅。换成 px 只为算比例，绝对值不重要。 */
  const colPx = [];
  for (let c = 0; c < cols; c += 1) {
    const w = Array.isArray(sheet.colWidths) ? sheet.colWidths[c] : 0;
    colPx[c] = Math.max(8, Math.round((w > 0 ? w : 8.43) * 7 + 5));
  }
  const rowPx = [];
  for (let r = 0; r < rows; r += 1) {
    const h = Array.isArray(sheet.rowHeights) ? sheet.rowHeights[r] : 0;
    rowPx[r] = Math.max(6, Math.round((h > 0 ? h : 15) * (4 / 3)));
  }
  const xOff = [];
  let acc = 0;
  for (let c = 0; c < cols; c += 1) { xOff[c] = acc; acc += colPx[c]; }
  const totalW = acc || 1;
  const yOff = [];
  acc = 0;
  for (let r = 0; r < rows; r += 1) { yOff[r] = acc; acc += rowPx[r]; }
  const totalH = acc || 1;

  const pct = (v, total) => Math.round((v / total) * 10000) / 100;

  const merges = Array.isArray(sheet.merges) ? sheet.merges : [];
  const anchorOf = new Map();
  const covered = new Set();
  for (const mg of merges) {
    const key = `${mg.row}:${mg.col}`;
    anchorOf.set(key, mg);
    for (let r = mg.row; r < mg.row + (mg.rowSpan || 1); r += 1) {
      for (let c = mg.col; c < mg.col + (mg.colSpan || 1); c += 1) {
        if (r !== mg.row || c !== mg.col) covered.add(`${r}:${c}`);
      }
    }
  }

  const blocks = [];
  let seq = 0;
  for (const cell of sheet.cells) {
    const label = String(cell.value == null ? '' : cell.value).trim();
    if (!label) continue;
    if (covered.has(`${cell.row}:${cell.col}`)) continue;

    const mg = anchorOf.get(`${cell.row}:${cell.col}`);
    const rowSpan = mg ? Math.max(1, mg.rowSpan || 1) : 1;
    const colSpan = mg ? Math.max(1, mg.colSpan || 1) : 1;

    let w = 0;
    for (let c = cell.col; c < Math.min(cols, cell.col + colSpan); c += 1) w += colPx[c] || 0;
    let h = 0;
    for (let r = cell.row; r < Math.min(rows, cell.row + rowSpan); r += 1) h += rowPx[r] || 0;

    let field = '';
    for (const [re, key] of SHEET_FIELD_RULES) {
      if (re.test(label)) { field = key; break; }
    }

    seq += 1;
    blocks.push({
      id: 's' + seq,
      label: label.slice(0, 200),
      x: pct(xOff[cell.col] || 0, totalW),
      y: pct(yOff[cell.row] || 0, totalH),
      w: pct(w || colPx[cell.col] || 0, totalW),
      h: pct(h || rowPx[cell.row] || 0, totalH),
      row: cell.row,
      col: cell.col,
      ref: cell.ref,
      field,
      zone: '',
    });
  }

  /* 明细表表头行：同时出现描述与数量/单价的那些行 */
  const rowTextOf = (r) => blocks.filter((b) => b.row === r).map((b) => b.label).join(' ');
  let itemsRow = -1;
  let totalRow = -1;
  let sigRow = -1;
  for (let r = 0; r < rows; r += 1) {
    const t = rowTextOf(r);
    if (!t) continue;
    if (itemsRow < 0 && /DESCRIPTION|ITEM/i.test(t) && /QTY|QUANTITY|UNIT\s*PRICE|AMOUNT/i.test(t)) itemsRow = r;
    if (totalRow < 0 && itemsRow >= 0 && r > itemsRow && /\bTOTAL\b/i.test(t)) totalRow = r;
    if (sigRow < 0 && /SIGNATURE|AUTHORIZED|SEAL/i.test(t)) sigRow = r;
  }

  /* zone 只用 template-ai.js 那五个词，别在这里发明新词 */
  for (const block of blocks) {
    if (sigRow >= 0 && block.row >= sigRow) block.zone = 'signature';
    else if (itemsRow < 0) block.zone = 'header';
    else if (block.row === itemsRow) block.zone = 'items';
    else if (block.row < itemsRow) block.zone = 'header';
    else if (totalRow >= 0 && block.row === totalRow) block.zone = 'totals';
    else if (totalRow >= 0 && block.row < totalRow) block.zone = 'items';
    else if (totalRow >= 0 && block.row > totalRow) block.zone = 'other';
    else block.zone = 'items';
  }

  /* 九个分区：命中就带上块 id，认不出就留 matched:false，不硬凑 */
  const sections = SHEET_SECTIONS.map((sec) => {
    const hit = blocks.filter((b) => b.zone === sec.zone && sec.test.test(b.label));
    return {
      key: sec.key,
      name: sec.name,
      zone: sec.zone,
      matched: hit.length > 0,
      blockIds: hit.map((b) => b.id),
    };
  });

  const fieldKeys = Array.from(new Set(blocks.map((b) => b.field).filter(Boolean)));

  return {
    kind: 'sheet',
    source: 'local',
    version: 1,
    /* xlsx 没有底图，渲染侧必须按 kind 分支，不能指望 image 存在 */
    image: null,
    sheet: {
      file: sheet.sheet || '',
      dimension: sheet.dimension,
      merges: merges.length,
      colWidths: sheet.colWidths || [],
      rowHeights: sheet.rowHeights || [],
    },
    blocks,
    sections,
    fields: fieldKeys,
    stats: {
      blocks: blocks.length,
      sectionsMatched: sections.filter((s) => s.matched).length,
      sectionsTotal: sections.length,
      fields: fieldKeys.length,
    },
  };
}

/** 只要纯文本的旧入口（保持既有调用点语义不变）。 */
async function readXlsxText(filePath) {
  const sheet = await readXlsxSheet(filePath);
  if (!sheet.ok) throw new Error(sheet.message || 'xlsx 解析失败');
  return sheet.text;
}

app.whenReady().then(async () => {
  ensureYanjieMcp();
  if (!gotSingleInstanceLock) return;
  Menu.setApplicationMenu(null);
  configureSession();
  migrateDeepseekSecret();
  registerIpc();
  registerDeepseekIpc();
  /* 冒烟：把 assets/extern-cache 里的**实测快照**铺进缓存目录。
   * 冒烟全程 offline（extern/index.js shouldBeOffline），没有这份快照就没有任何真数据可比对，
   * 断言会退化成"断网也算通过"。快照只用于测试，界面读到的 stale 标记是真实行为，不改写 fetchedAt。 */
  if (IS_SMOKE_TEST && USER_DATA_ISOLATED) {
    try {
      const fixtureDir = path.join(__dirname, '..', 'assets', 'extern-cache');
      const cacheTarget = path.join(app.getPath('userData'), 'extern-cache');
      fs.mkdirSync(cacheTarget, { recursive: true });
      let copied = 0;
      for (const name of fs.readdirSync(fixtureDir)) {
        if (!name.endsWith('.json')) continue;
        const dst = path.join(cacheTarget, name);
        if (fs.existsSync(dst)) continue;
        fs.copyFileSync(path.join(fixtureDir, name), dst);
        copied += 1;
      }
      console.log('[extern] smoke cache seeded: ' + copied + ' file(s) -> ' + cacheTarget);
    } catch (error) {
      console.error('[extern] smoke cache seed failed: ' + (error && error.message));
    }
  }

  /*
   * 自由文本翻译通道：缓存落 userData（按 文本+目标语言 哈希），
   * DeepSeek key 只在本进程解密后使用，绝不下发到页面。
   * 顺序：磁盘缓存 → DeepSeek → 免费 Google/MyMemory → 回退原文。
   */
  try {
    const configured = configureTranslation({
      cacheDir: path.join(app.getPath('userData'), 'translate-cache'),
      getDeepseek: () => {
        const conf = readDeepseekConfig();
        return {
          baseUrl: conf.baseUrl || DEEPSEEK_DEFAULT_BASE,
          model: conf.model || DEEPSEEK_MODELS[0],
          apiKey: decryptSecret(conf.apiKey),
        };
      },
    });
    console.log('[translate] ' + JSON.stringify(configured));
  } catch (error) {
    safeError('[translate] configure failed:', error);
  }

  // 外部数据层：必须在 app ready 之后注册（要 app.getPath('userData') 定缓存目录）
  try {
    externLayer.register(ipcMain);
  } catch (error) {
    safeError('[extern] register failed:', error);
  }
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
  /* 插件运行时（vm 里的定时器）要在进程被杀之前收干净，否则会跟着退出码一起消失，
   * 日志里看不出是谁没关。shutdown 自己兜异常，不挡退出。 */
  if (pluginHost) {
    void pluginHost.shutdown().catch((error) => {
      console.error('[plugin] shutdown 失败：' + String((error && error.message) || error));
    });
  }
});

process.on('uncaughtException', (error) => {
  // 断管不是业务异常：直接吞掉，不弹框、不退出
  if (isBrokenPipe(error)) return;
  MAIN_UNCAUGHT.push({ at: new Date().toISOString(), name: error && error.name, message: error && error.message, stack: String((error && error.stack) || '').split('\n').slice(0, 4).join(' | ') });
  safeError('[main] uncaught exception:', error);
});

process.on('unhandledRejection', (error) => {
  if (isBrokenPipe(error)) return;
  safeError('[main] unhandled rejection:', error);
});


