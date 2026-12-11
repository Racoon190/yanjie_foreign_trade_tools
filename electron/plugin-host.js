'use strict';

/**
 * 言界插件宿主 · 主进程侧（#178）
 *
 * 契约唯一事实源：`audit/caliber-plugin/CALIBER.md`（#177 定稿）。
 * 本文件只做四件事：发现 → 校验 → 加载/卸载 → 安装/更新/卸载落盘。
 * 设置页（#180）与渲染侧加载器（#179）按 `plugin:*` 通道调它，不自己读磁盘。
 *
 * 三条不可让步的边界（契约 §5）：
 *   1. 校验在**加载之前**：`permissions` 含白名单外任意项、`apiVersion !== 1`、
 *      `main`/`ui` 逃出插件目录、入口文件不存在 —— 一律拒绝，且**不执行插件任何代码**，
 *      连 `vm.Script` 都不编译。
 *   2. 主进程侧跑在 `node:vm` 新上下文里，**不注入 require / process / Buffer / fs /
 *      net / http / fetch / shell / webContents**。能力只能从 `host` 拿，v1 只有
 *      `host.storage` 与 `host.log`，没有第三个。
 *   3. 单插件出错只影响它自己：所有插件代码调用点都包在 try/catch 里，
 *      记 `[plugin:<id>]` 到 console，宿主与其余插件照常。
 *
 * 关于隔离强度的实话（契约 §5 也这么写）：`node:vm` 是「不注入能力」的实用隔离，
 * **不是强安全边界**。威胁模型是「自家或信任方写的轻插件，挡误用不挡敌意代码」。
 * 真要对敌意代码得进程级/OS 级 sandbox，那是 v2，本文件不承诺。
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');

/** v1 只认这一个。将来上 v2 时改成 [1, 2]，老插件继续按 1 跑（契约 §7②）。 */
const SUPPORTED_API = [1];
/** 契约 §3：v1 只有三个能力，没有第四个。加能力必须改契约 + 抬 apiVersion。 */
const PERMISSION_WHITELIST = ['storage', 'ui.panel', 'notify'];
const PERMISSION_HINT = {
  net: '插件不能联网',
  fs: '插件不能读写插件目录之外的文件',
  documents: '插件不能读报价、单号与公司档案',
  export: '插件不能用导出与外发通道',
  shell: '插件不能起进程或调用系统 shell',
};
const ID_RE = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const KV_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const MAX_MANIFEST_BYTES = 64 * 1024;
/** 解包总量上限：一个「轻量化」插件不该超过 20 MB（超了多半是把安装包塞进来了）。 */
const MAX_PLUGIN_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2000;
const KV_MAX_VALUE = 64 * 1024;
const KV_MAX_TOTAL = 1024 * 1024;
/** 连续失败到 10 次就停掉该插件（契约 §6.1）；文件与 data/ 保留。 */
const ERROR_LIMIT = 10;
const ACTIVATE_TIMEOUT_MS = 3000;
const DEACTIVATE_TIMEOUT_MS = 1500;

/* ---------------- 小工具 ---------------- */

function fail(code, reason) {
  return { ok: false, code, reason };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readJson(filePath, maxBytes) {
  const stat = fs.statSync(filePath);
  if (stat.size > maxBytes) return { ok: false, code: 'TOO_LARGE', reason: `manifest 超过 ${Math.round(maxBytes / 1024)} KB` };
  const text = fs.readFileSync(filePath, 'utf8');
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, code: 'INVALID_MANIFEST', reason: 'plugin.json 不是合法 JSON：' + String((error && error.message) || error) };
  }
}

/** 原子写：先写同名 .tmp 再 rename，断电/崩溃不会留下半个文件。 */
function writeJsonAtomic(filePath, value) {
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

/** 目录整体移动；跨卷时 rename 会 EXDEV，退回复制+删。 */
function moveDir(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (error) {
    if (!error || error.code !== 'EXDEV') throw error;
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function compareVersion(a, b) {
  const pa = SEMVER_RE.exec(String(a || ''));
  const pb = SEMVER_RE.exec(String(b || ''));
  if (!pa || !pb) return 0;
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(pa[i]) - Number(pb[i]);
    if (diff) return diff > 0 ? 1 : -1;
  }
  /* 预发布版低于正式版：1.0.0-rc.1 < 1.0.0（契约 §2③ 允许带 -prerelease） */
  const ra = pa[4] || '';
  const rb = pb[4] || '';
  if (ra === rb) return 0;
  if (!ra) return 1;
  if (!rb) return -1;
  return ra > rb ? 1 : -1;
}

function clampText(value, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length > max ? text.slice(0, max) : text;
}

/* ---------------- manifest 校验（契约 §2 + §5 十步） ---------------- */

/**
 * 十步逐条走，命中即停。**不读 entry 文件内容**，只 stat —— 校验阶段绝不执行插件代码。
 * @param {string} dir 插件目录绝对路径
 * @param {boolean} enforceDirName true = 扫描磁盘时必须目录名 === id（§1 硬判据 1）
 */
function validatePluginDir(dir, enforceDirName) {
  const warnings = [];
  const manifestPath = path.join(dir, 'plugin.json');
  let stat = null;
  try {
    stat = fs.statSync(manifestPath);
  } catch {
    return { ...fail('INVALID_MANIFEST', '目录里没有 plugin.json'), warnings };
  }
  if (!stat.isFile()) return { ...fail('INVALID_MANIFEST', 'plugin.json 不是文件'), warnings };

  const raw = readJson(manifestPath, MAX_MANIFEST_BYTES);
  if (!raw.ok) return { ...raw, warnings };

  const src = raw.value;
  if (!isPlainObject(src)) return { ...fail('INVALID_MANIFEST', 'plugin.json 顶层必须是对象'), warnings };

  /* 未知字段忽略并留痕，不拒绝：留扩展余地，但忽略不等于采纳（契约 §2 抬头）。 */
  const known = ['id', 'name', 'version', 'description', 'author', 'apiVersion', 'main', 'ui', 'permissions', 'enabled'];
  for (const key of Object.keys(src)) {
    if (!known.includes(key)) warnings.push('UNKNOWN_FIELD:' + key);
  }

  /* ③ id */
  if (typeof src.id !== 'string' || !src.id) return { ...fail('INVALID_MANIFEST', '缺少 id'), warnings };
  /* ④ id 正则 */
  if (!ID_RE.test(src.id)) {
    return { ...fail('INVALID_MANIFEST', `id「${src.id}」不合规：只允许小写字母/数字及 . _ -，3–64 位，且以字母或数字开头`), warnings };
  }

  /* ③ version */
  if (typeof src.version !== 'string' || !SEMVER_RE.test(src.version)) {
    return { ...fail('INVALID_MANIFEST', 'version 必须是 semver（形如 1.0.0）'), warnings };
  }

  /* ③ apiVersion */
  if (!Number.isInteger(src.apiVersion)) {
    return { ...fail('API_VERSION_MISMATCH', '缺少 apiVersion，本版本支持 apiVersion 1'), warnings };
  }
  /* ⑥ apiVersion 判定 */
  if (!SUPPORTED_API.includes(src.apiVersion)) {
    return {
      ...fail('API_VERSION_MISMATCH', `本版本支持 apiVersion ${SUPPORTED_API.join('/')}，该插件要求 ${src.apiVersion}。请升级言界，或改用面向 apiVersion 1 的插件版本。`),
      warnings,
    };
  }

  /* ⑤ 目录名 === id */
  const dirName = path.basename(dir);
  if (enforceDirName && dirName !== src.id) {
    return { ...fail('ID_MISMATCH', `目录名「${dirName}」与 manifest id「${src.id}」不一致（疑似重复安装，请卸载后重装）`), warnings };
  }

  /* ⑦ permissions ⊆ 白名单 —— 整插件拒绝，不是忽略该项 */
  const perms = src.permissions == null ? [] : src.permissions;
  if (!Array.isArray(perms)) return { ...fail('INVALID_MANIFEST', 'permissions 必须是字符串数组'), warnings };
  const permissions = [];
  for (const item of perms) {
    if (typeof item !== 'string') return { ...fail('INVALID_MANIFEST', 'permissions 里含非字符串项'), warnings };
    if (!PERMISSION_WHITELIST.includes(item)) {
      const hint = PERMISSION_HINT[item] ? `：${PERMISSION_HINT[item]}` : '';
      return {
        ...fail('UNKNOWN_PERMISSION', `权限「${item}」不在 v1 白名单（storage / ui.panel / notify）内${hint}`),
        warnings,
      };
    }
    if (!permissions.includes(item)) permissions.push(item);
  }

  /* main / ui：缺失或空串 = 没有这一侧，不算错 */
  const entries = {};
  for (const key of ['main', 'ui']) {
    const value = src[key];
    if (value == null || value === '') {
      entries[key] = '';
      continue;
    }
    if (typeof value !== 'string') return { ...fail('INVALID_MANIFEST', `${key} 必须是相对路径字符串`), warnings };
    /* ⑧ 逃出插件目录 */
    const resolved = path.resolve(dir, value);
    const rel = path.relative(dir, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return { ...fail('PATH_ESCAPE', `${key} 指向插件目录之外：${value}`), warnings };
    }
    /* ⑨ 入口存在 */
    let entryStat = null;
    try {
      entryStat = fs.statSync(resolved);
    } catch {
      entryStat = null;
    }
    if (!entryStat || !entryStat.isFile()) return { ...fail('ENTRY_NOT_FOUND', `${key} 指向的文件不存在：${value}`), warnings };
    entries[key] = { abs: resolved, rel: value };
  }

  /* §2 一致性：ui.panel 必须配 ui 文件才生效；有 ui 文件没写 ui.panel 则不挂面板（权限优先于文件） */
  if (permissions.includes('ui.panel') && !entries.ui) warnings.push('PERMISSION_UNUSED:ui.panel');
  if (entries.ui && !permissions.includes('ui.panel')) warnings.push('UI_FILE_WITHOUT_PERMISSION');

  const enabled = typeof src.enabled === 'boolean' ? src.enabled : true;
  if (src.enabled != null && typeof src.enabled !== 'boolean') warnings.push('FIELD_TYPE_FIXED:enabled');

  return {
    ok: true,
    warnings,
    manifest: {
      id: src.id,
      name: clampText(src.name, 64) || src.id,
      version: src.version,
      description: clampText(src.description, 200),
      author: clampText(src.author, 64),
      apiVersion: src.apiVersion,
      main: entries.main,
      ui: entries.ui,
      permissions,
      enabled,
    },
  };
}

/* ---------------- zip 解包（不引三方库、不调 shell） ---------------- */

/**
 * 只吃 install / update 传进来的插件包：stored(0) 与 deflate(8) 两种方法就够。
 * 不依赖中央目录之外的启发式（Bit3 数据描述符的尺寸中央目录里已经写全）。
 */
function extractZip(buffer, destDir) {
  const EOCD = 0x06054b50;
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 65535); i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return fail('BAD_SOURCE', '不是有效的 zip（找不到目录结尾标记）');

  const count = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (count > MAX_ZIP_ENTRIES) return fail('TOO_LARGE', `zip 内文件数 ${count} 超过上限 ${MAX_ZIP_ENTRIES}`);
  if (count === 0xffff || cdOffset === 0xffffffff) return fail('BAD_SOURCE', '不支持 zip64，请改用普通 zip 或目录安装');

  let p = cdOffset;
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(p) !== 0x02014b50) return fail('BAD_SOURCE', 'zip 中央目录损坏');
    const method = buffer.readUInt16LE(p + 10);
    const compSize = buffer.readUInt32LE(p + 20);
    const uncompSize = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOffset = buffer.readUInt32LE(p + 42);
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;

    if (!name || name.endsWith('/') || name.endsWith('\\')) continue;

    /* 路径逃逸：zip 里写 ../../ 就能把文件摊到插件目录之外 */
    const target = path.resolve(destDir, name);
    const rel = path.relative(destDir, target);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return fail('PATH_ESCAPE', `zip 内含逃逸路径：${name}`);

    total += uncompSize;
    if (total > MAX_PLUGIN_BYTES) return fail('TOO_LARGE', `解包后超过 ${Math.round(MAX_PLUGIN_BYTES / 1024 / 1024)} MB`);

    const lhNameLen = buffer.readUInt16LE(localOffset + 26);
    const lhExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lhNameLen + lhExtraLen;
    const chunk = buffer.subarray(dataStart, dataStart + compSize);
    let out;
    if (method === 0) out = chunk;
    else if (method === 8) out = zlib.inflateRawSync(chunk);
    else return fail('BAD_SOURCE', `不支持的压缩方法 ${method}（${name}）`);

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, out);
  }
  return { ok: true };
}

/* ---------------- 宿主本体 ---------------- */

function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function statTimes(dir) {
  try {
    const stat = fs.statSync(dir);
    return {
      installedAt: Math.round(stat.birthtimeMs || stat.ctimeMs || 0),
      updatedAt: Math.round(stat.mtimeMs || 0),
    };
  } catch {
    return { installedAt: 0, updatedAt: 0 };
  }
}

class PluginHost {
  /**
   * @param {{pluginsDir:string, onChanged?:(p:{id:string,status:string})=>void, dialog?:object}} options
   *   dialog 由调用方注入（设置页「选择插件文件/文件夹」用），本模块不 require electron，
   *   这样宿主可以在纯 Node 探针里被真实驱动，不用起一个 Electron。
   */
  constructor(options) {
    const opts = options || {};
    if (!opts.pluginsDir) throw new Error('PluginHost 需要 pluginsDir');
    this.pluginsDir = path.resolve(opts.pluginsDir);
    this.onChanged = typeof opts.onChanged === 'function' ? opts.onChanged : () => {};
    this.dialog = opts.dialog || null;
    /** @type {Map<string, object>} key = manifest id（manifest 坏掉时退化为目录名） */
    this.records = new Map();
    this.ready = false;
  }

  /* ---- 路径 ---- */
  dirOf(id) {
    return path.join(this.pluginsDir, id);
  }
  stagingRoot() {
    return path.join(this.pluginsDir, '.staging');
  }
  backupRoot() {
    return path.join(this.pluginsDir, '.backup');
  }
  orphanRoot() {
    return path.join(this.pluginsDir, '.orphan-data');
  }

  /* ---- 启动：建目录、清中转、扫描、按 enabled 加载 ---- */
  async init() {
    fs.mkdirSync(this.pluginsDir, { recursive: true });
    /* .staging 里只会有「上次装到一半被打断」的残档，启动时一律清掉：
     * 留着既不会被加载（点开头目录不扫），又白占磁盘。 */
    removeDir(this.stagingRoot());
    fs.mkdirSync(this.stagingRoot(), { recursive: true });
    this.scan();
    for (const rec of this.records.values()) {
      if (rec.status === 'error') continue; // 坏插件只陈列，绝不执行
      if (!rec.manifest.enabled) {
        rec.status = 'disabled';
        continue;
      }
      await this.load(rec); // load 自己兜异常，不会把 init 打断
    }
    this.ready = true;
    return this.list();
  }

  /** 只扫 `<pluginsDir>/<id>/plugin.json`：不递归、不扫点开头目录（契约 §1 硬判据 2）。 */
  scan() {
    let entries = [];
    try {
      entries = fs.readdirSync(this.pluginsDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    const seen = new Set();
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.')) continue;
      const dir = path.join(this.pluginsDir, entry.name);
      const rec = this.makeRecord(dir, entry.name);
      seen.add(rec.key);
      this.records.set(rec.key, rec);
    }
    for (const key of [...this.records.keys()]) {
      if (!seen.has(key)) this.records.delete(key);
    }
    return this.list();
  }

  /**
   * 建一条记录。@param enforceDirName 扫描磁盘时必须 true（目录名 === id）；
   * install/update 的中转目录名是 `<id>-<ts>`，此时传 false——最终落盘名由宿主按 manifest id 定。
   */
  makeRecord(dir, dirName) {
    const times = statTimes(dir);
    const result = validatePluginDir(dir, Boolean(dirName));
    if (!result.ok) {
      return {
        key: dirName,
        id: dirName,
        dirName,
        dir,
        manifest: null,
        status: 'error',
        error: `${result.code}: ${result.reason}`,
        errorCount: 0,
        rolledBack: false,
        warnings: result.warnings || [],
        runtime: null,
        api: null,
        ...times,
      };
    }
    return {
      key: result.manifest.id,
      id: result.manifest.id,
      dirName,
      dir,
      manifest: result.manifest,
      status: 'disabled',
      error: '',
      errorCount: 0,
      rolledBack: false,
      warnings: result.warnings || [],
      runtime: null,
      api: null,
      ...times,
    };
  }

  /* ---- 对外形状 ---- */
  publicOf(rec) {
    const m = rec.manifest || {};
    return {
      id: rec.id,
      name: m.name || rec.id,
      version: m.version || '',
      description: m.description || '',
      author: m.author || '',
      apiVersion: m.apiVersion || 0,
      enabled: m.enabled !== false,
      status: rec.status,
      error: rec.error || '',
      errorCount: rec.errorCount || 0,
      installedAt: rec.installedAt || 0,
      updatedAt: rec.updatedAt || 0,
      rolledBack: Boolean(rec.rolledBack),
      /* 以下项契约 §4 没列，但设置页要显示权限、加载器要判断能不能挂面板/有没有主进程侧，
       * 都不影响契约既有字段的语义（只增不改）。
       *
       * `ui` 是 #186 补的：加载器 `currentEntry()` 判的是 `entry.ui` 有没有值（缺了直接
       * `skipped / no-ui`），而这里此前只给布尔 `hasUi` —— 于是**每个插件都被判成"没有面板"**，
       * 插槽永远空着。只给相对路径，不给绝对路径（宿主目录不外泄）。 */
      permissions: Array.isArray(m.permissions) ? m.permissions.slice() : [],
      hasMain: Boolean(m.main),
      hasUi: Boolean(m.ui),
      ui: (m.ui && m.ui.rel) || '',
      dir: rec.dir,
      warnings: rec.warnings || [],
    };
  }

  /**
   * @param {{withSource?:boolean}} options withSource=true 时额外回 ui.js 源码，
   *   供渲染侧加载器塞进 iframe。默认不返回——列表页不需要，别让每次 list 都读磁盘。
   */
  list(options) {
    const withSource = Boolean(options && options.withSource);
    const plugins = [];
    for (const rec of this.records.values()) {
      const item = this.publicOf(rec);
      if (withSource && item.hasUi && rec.manifest && rec.manifest.ui) {
        try {
          item.uiSource = fs.readFileSync(rec.manifest.ui.abs, 'utf8');
          item.uiEntry = rec.manifest.ui.rel;
        } catch (error) {
          item.uiSource = '';
          item.uiEntry = '';
          item.error = item.error || `IO_ERROR: 读不到 ${rec.manifest.ui.rel}：${String((error && error.message) || error)}`;
        }
      }
      plugins.push(item);
    }
    /* 稳定排序：启用的排前面，其余按 id。列表页不该每次刷新都换位置。 */
    plugins.sort((a, b) => {
      const rank = (x) => (x.status === 'enabled' ? 0 : x.status === 'disabled' ? 1 : 2);
      return rank(a) - rank(b) || String(a.id).localeCompare(String(b.id));
    });
    return { ok: true, plugins };
  }

  find(id) {
    const rec = this.records.get(String(id || ''));
    return rec || null;
  }

  /**
   * 取插件 ui.js 的**可加载 URL**（#186）。
   *
   * 为什么必须有这条通道：CSP 是 `script-src 'self'`，禁 eval，渲染侧只能靠 `import()` 执行 ui.js，
   * 而 `import()` 要的是 URL，不是源码文本。`list({withSource:true})` 回的是源码字符串，
   * 加载器 `resolveUrl()` 拿到它也没法执行，只能判 `no-executable-route` —— 面板永远挂不上。
   *
   * 为什么带 `?v=<mtimeMs>`：热更新后文件 mtime 变了，URL 跟着变，`import()` 才会重新取；
   * 不带版本串的话，同一个 URL 会被 ES 模块缓存住，换了新 ui.js 也还是旧代码。
   *
   * 只回插件目录内的 `file://` 地址，不接受任何外部 URL，也不读 `ui.abs` 之外的路径。
   */
  uiUrl(id) {
    const rec = this.find(id);
    if (!rec) return fail('NOT_FOUND', `没有找到插件 ${id}`);
    if (rec.status !== 'enabled') return fail('DISABLED', `插件 ${rec.id} 当前未启用，不给可加载地址`);
    const ui = rec.manifest && rec.manifest.ui;
    if (!ui || !ui.abs) return fail('NO_UI', `插件 ${rec.id} 没有 ui 入口`);
    let stat = null;
    try {
      stat = fs.statSync(ui.abs);
    } catch (error) {
      return fail('IO_ERROR', `读不到 ${ui.rel}：${String((error && error.message) || error)}`);
    }
    if (!stat.isFile()) return fail('IO_ERROR', `${ui.rel} 不是文件`);
    return {
      ok: true,
      url: pathToFileURL(ui.abs).href + '?v=' + Math.round(stat.mtimeMs),
      entry: ui.rel,
      mtimeMs: Math.round(stat.mtimeMs),
    };
  }

  emit(rec) {
    try {
      this.onChanged({ id: rec.id, status: rec.status });
    } catch (error) {
      console.error('[plugin] onChanged 抛错：' + String((error && error.message) || error));
    }
  }

  noteError(rec, where, error) {
    rec.errorCount = (rec.errorCount || 0) + 1;
    const text = String((error && error.message) || error);
    console.error(`[plugin:${rec.id}] ${where}: ${text}`);
    if (rec.errorCount >= ERROR_LIMIT) {
      rec.status = 'error';
      rec.error = `RUNTIME_ERROR: 连续失败 ${rec.errorCount} 次，已停用运行时（文件与 data/ 保留）`;
      void this.unload(rec).catch(() => {});
      this.emit(rec);
    }
    return text;
  }

  /* ---- 加载 / 卸载 ---- */
  hasPermission(rec, permission) {
    return Boolean(rec.manifest && rec.manifest.permissions.includes(permission));
  }

  makeStorageApi(rec) {
    if (!this.hasPermission(rec, 'storage')) {
      const deny = () =>
        Promise.reject(Object.assign(new Error('未授予 storage 权限'), { code: 'UNKNOWN_PERMISSION' }));
      return { get: deny, set: deny, remove: deny, keys: deny };
    }
    return {
      get: (key) => this.storageOp(rec, 'get', key).then((r) => (r.ok ? r.value : Promise.reject(Object.assign(new Error(r.reason), { code: r.code })))),
      set: (key, value) => this.storageOp(rec, 'set', key, value).then((r) => (r.ok ? undefined : Promise.reject(Object.assign(new Error(r.reason), { code: r.code })))),
      remove: (key) => this.storageOp(rec, 'remove', key).then((r) => (r.ok ? undefined : Promise.reject(Object.assign(new Error(r.reason), { code: r.code })))),
      keys: () => this.storageOp(rec, 'keys').then((r) => (r.ok ? r.value : Promise.reject(Object.assign(new Error(r.reason), { code: r.code })))),
    };
  }

  /**
   * 建 vm 沙箱。**这里就是「不许联网 / 不许读文件」的实现处**：
   * 只放 module / exports / plugin / host / console / 计时器，一个 Node 能力都不放。
   */
  makeSandbox(rec, runtime) {
    const id = rec.id;
    const sandbox = {};
    sandbox.module = { exports: {} };
    sandbox.exports = sandbox.module.exports;
    sandbox.plugin = Object.freeze({ id, version: rec.manifest.version, dir: rec.dir });
    sandbox.host = Object.freeze({
      storage: this.makeStorageApi(rec),
      log: Object.freeze({
        info: (msg) => console.log(`[plugin:${id}]`, String(msg)),
        warn: (msg) => console.warn(`[plugin:${id}]`, String(msg)),
        error: (msg) => console.error(`[plugin:${id}]`, String(msg)),
      }),
    });
    sandbox.console = Object.freeze({
      log: (...args) => console.log(`[plugin:${id}]`, ...args),
      info: (...args) => console.info(`[plugin:${id}]`, ...args),
      warn: (...args) => console.warn(`[plugin:${id}]`, ...args),
      error: (...args) => console.error(`[plugin:${id}]`, ...args),
    });
    const guard = (fn) => (...args) => {
      try {
        const out = fn(...args);
        if (out && typeof out.then === 'function') out.then(undefined, (e) => this.noteError(rec, 'async', e));
        return out;
      } catch (error) {
        this.noteError(rec, 'timer', error);
        return undefined;
      }
    };
    sandbox.setTimeout = (fn, ms, ...args) => {
      const handle = setTimeout(guard(fn), ms, ...args);
      runtime.timers.add(handle);
      return handle;
    };
    sandbox.setInterval = (fn, ms, ...args) => {
      const handle = setInterval(guard(fn), ms, ...args);
      runtime.timers.add(handle);
      return handle;
    };
    sandbox.clearTimeout = (handle) => {
      runtime.timers.delete(handle);
      clearTimeout(handle);
    };
    sandbox.clearInterval = (handle) => {
      runtime.timers.delete(handle);
      clearInterval(handle);
    };
    return sandbox;
  }

  async load(rec) {
    await this.unload(rec);
    if (!rec.manifest) {
      rec.status = 'error';
      return fail('INVALID_MANIFEST', rec.error || 'manifest 无效');
    }
    if (!rec.manifest.enabled) {
      rec.status = 'disabled';
      this.emit(rec);
      return { ok: true, plugin: this.publicOf(rec) };
    }
    rec.errorCount = 0;
    rec.error = '';
    if (rec.manifest.main) {
      const runtime = { timers: new Set(), context: null };
      rec.runtime = runtime;
      try {
        const sandbox = this.makeSandbox(rec, runtime);
        runtime.sandbox = sandbox;
        /* codeGeneration 关掉：插件不能用 eval / new Function 现场拼代码绕过本文件的注入边界。 */
        runtime.context = vm.createContext(sandbox, {
          name: 'plugin:' + rec.id,
          codeGeneration: { strings: false, wasm: false },
        });
        const code = fs.readFileSync(rec.manifest.main.abs, 'utf8');
        const script = new vm.Script(code, { filename: rec.manifest.main.abs });
        script.runInContext(runtime.context, { displayErrors: true, timeout: 5000 });
        const api = sandbox.module.exports;
        rec.api = isPlainObject(api) || typeof api === 'function' ? api : null;
        if (rec.api && typeof rec.api.activate === 'function') {
          await withTimeout(Promise.resolve().then(() => rec.api.activate(sandbox.host)), ACTIVATE_TIMEOUT_MS, 'activate 超时（3 秒）');
        }
      } catch (error) {
        const text = this.noteError(rec, 'load', error);
        rec.status = 'error';
        rec.error = `LOAD_ERROR: ${text}`;
        await this.unload(rec);
        this.emit(rec);
        return fail('INTERNAL', `插件 ${rec.id} 加载失败：${text}`);
      }
    }
    rec.status = 'enabled';
    this.emit(rec);
    return { ok: true, plugin: this.publicOf(rec) };
  }

  async unload(rec) {
    const runtime = rec.runtime;
    const api = rec.api;
    rec.runtime = null;
    rec.api = null;
    if (!runtime) return;
    for (const handle of runtime.timers || []) {
      try {
        clearTimeout(handle);
        clearInterval(handle);
      } catch {
        /* 句柄已失效 */
      }
    }
    if (runtime.timers) runtime.timers.clear();
    if (api && typeof api.deactivate === 'function') {
      try {
        await withTimeout(Promise.resolve().then(() => api.deactivate()), DEACTIVATE_TIMEOUT_MS, 'deactivate 超时');
      } catch (error) {
        /* 清理失败只记日志：它不该挡住禁用/卸载（契约 §6.1） */
        console.error(`[plugin:${rec.id}] deactivate: ${String((error && error.message) || error)}`);
      }
    }
  }

  /* ---- storage（契约 §3.1：落点由宿主拼，插件只能传 key） ---- */
  async storageOp(rec, op, key, value) {
    if (!rec || !rec.manifest) return fail('INVALID_MANIFEST', (rec && rec.error) || 'manifest 无效');
    /* 权限必须在这一层判，不能只判 vm 注入层：`plugin:storage` 是渲染侧 iframe 桥进来的，
     * 它直接调这个方法，绕过 makeStorageApi 就等于绕过权限。 */
    if (!this.hasPermission(rec, 'storage')) {
      return fail('UNKNOWN_PERMISSION', '该插件未声明 storage 权限');
    }
    const dataDir = path.join(rec.dir, 'data');
    try {
      fs.mkdirSync(dataDir, { recursive: true });
    } catch (error) {
      return fail('IO_ERROR', `建不了 data/：${String((error && error.message) || error)}`);
    }
    const listKeys = () => {
      try {
        return fs.readdirSync(dataDir).filter((name) => KV_KEY_RE.test(name));
      } catch {
        return [];
      }
    };

    if (op === 'keys') return { ok: true, value: listKeys().sort() };

    const name = String(key == null ? '' : key);
    if (!KV_KEY_RE.test(name)) {
      return fail('BAD_ARGS', '存储 key 不合规：只允许小写字母/数字及 . _ -，1–64 位，以字母或数字开头');
    }
    const file = path.join(dataDir, name);

    if (op === 'get') {
      try {
        return { ok: true, value: fs.readFileSync(file, 'utf8') };
      } catch (error) {
        if (error && error.code === 'ENOENT') return { ok: true, value: null };
        return fail('IO_ERROR', String((error && error.message) || error));
      }
    }
    if (op === 'remove') {
      try {
        fs.rmSync(file, { force: true });
        return { ok: true };
      } catch (error) {
        return fail('IO_ERROR', String((error && error.message) || error));
      }
    }
    if (op === 'set') {
      if (typeof value !== 'string') return fail('BAD_ARGS', 'storage.set 的 value 必须是字符串');
      const bytes = Buffer.byteLength(value, 'utf8');
      if (bytes > KV_MAX_VALUE) {
        return fail('KV_TOO_LARGE', `单键 ${bytes} 字节，超过上限 ${KV_MAX_VALUE} 字节（不静默截断）`);
      }
      let total = 0;
      for (const other of listKeys()) {
        if (other === name) continue;
        try {
          total += fs.statSync(path.join(dataDir, other)).size;
        } catch {
          /* 并发删掉的键不计入 */
        }
      }
      if (total + bytes > KV_MAX_TOTAL) {
        return fail('KV_QUOTA_EXCEEDED', `本插件存储已用 ${total} 字节，再加 ${bytes} 会超过 ${KV_MAX_TOTAL} 字节上限`);
      }
      try {
        const tmp = file + '.tmp';
        fs.writeFileSync(tmp, value, 'utf8');
        fs.renameSync(tmp, file);
        return { ok: true };
      } catch (error) {
        return fail('IO_ERROR', String((error && error.message) || error));
      }
    }
    return fail('BAD_ARGS', '未知存储操作：' + op);
  }

  /* ---- 开关 / 重载 ---- */
  async toggle(id, enabled) {
    const rec = this.find(id);
    if (!rec) return fail('NOT_FOUND', `没有找到插件 ${id}`);
    if (!rec.manifest) return fail('INVALID_MANIFEST', rec.error || 'manifest 无效，无法开关');
    const want = Boolean(enabled);
    const manifestPath = path.join(rec.dir, 'plugin.json');
    /* enabled 落在 manifest 里（契约 §2⑩）。保留未知字段，只改这一个键——
     * 手写 manifest 里的自定义字段不能被宿主开关一次就洗掉。 */
    try {
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      raw.enabled = want;
      writeJsonAtomic(manifestPath, raw);
    } catch (error) {
      return fail('IO_ERROR', `写入 plugin.json 失败：${String((error && error.message) || error)}`);
    }
    rec.manifest.enabled = want;
    rec.rolledBack = false;
    if (!want) {
      await this.unload(rec);
      rec.status = 'disabled';
      rec.error = '';
      this.emit(rec);
    } else {
      const loaded = await this.load(rec);
      if (!loaded.ok) return { ...loaded, plugin: this.publicOf(rec) };
    }
    const times = statTimes(rec.dir);
    rec.installedAt = times.installedAt;
    rec.updatedAt = times.updatedAt;
    return { ok: true, plugin: this.publicOf(rec) };
  }

  async reload(id) {
    const rec = this.find(id);
    if (!rec) return fail('NOT_FOUND', `没有找到插件 ${id}`);
    if (!rec.manifest) return fail('INVALID_MANIFEST', rec.error || 'manifest 无效');
    const loaded = await this.load(rec);
    if (!loaded.ok) return { ...loaded, plugin: this.publicOf(rec) };
    return { ok: true, plugin: this.publicOf(rec) };
  }

  /* ---- 安装 / 更新 ---- */

  /** 把来源（目录或 zip）摊到 .staging，校验通过才返回；任何失败都当场清干净中转目录。 */
  async prepareSource(sourcePath) {
    const src = typeof sourcePath === 'string' ? sourcePath.trim() : '';
    if (!src) return fail('BAD_ARGS', '缺少插件来源路径');
    let stat = null;
    try {
      stat = fs.statSync(src);
    } catch {
      return fail('BAD_SOURCE', '路径不存在：' + src);
    }
    fs.mkdirSync(this.stagingRoot(), { recursive: true });
    const stagingDir = path.join(
      this.stagingRoot(),
      `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    );
    const bail = (result) => {
      removeDir(stagingDir);
      return result;
    };
    try {
      if (stat.isDirectory()) {
        fs.cpSync(src, stagingDir, {
          recursive: true,
          filter: (from) => {
            const base = path.basename(from);
            /* .git 与 node_modules 对插件毫无用处（拿不到 require），别把几十 MB 搬进来 */
            return base !== '.git' && base !== 'node_modules';
          },
        });
      } else if (stat.isFile()) {
        const ext = path.extname(src).toLowerCase();
        if (ext !== '.zip') return bail(fail('BAD_SOURCE', '只支持 .zip 插件包或插件目录'));
        if (stat.size > MAX_PLUGIN_BYTES) {
          return bail(fail('TOO_LARGE', `插件包 ${stat.size} 字节，超过上限 ${MAX_PLUGIN_BYTES}`));
        }
        const out = extractZip(fs.readFileSync(src), stagingDir);
        if (!out.ok) return bail(out);
      } else {
        return bail(fail('BAD_SOURCE', '来源既不是文件也不是目录'));
      }

      const root = resolveManifestRoot(stagingDir);
      if (!root) return bail(fail('INVALID_MANIFEST', '插件包根目录没有 plugin.json'));
      /* 中转目录名是 p-xxx，不可能等于 id，所以这里不校验目录名；
       * 落盘名由宿主按 manifest id 定，扫描时才按「目录名 === id」判 ID_MISMATCH。 */
      const validated = validatePluginDir(root, false);
      if (!validated.ok) return bail(validated);
      return { ok: true, stagingDir, root, manifest: validated.manifest, warnings: validated.warnings || [] };
    } catch (error) {
      return bail(fail('IO_ERROR', String((error && error.message) || error)));
    }
  }

  async install(sourcePath) {
    const prep = await this.prepareSource(sourcePath);
    if (!prep.ok) return prep;
    const id = prep.manifest.id;
    if (this.records.has(id) || fs.existsSync(this.dirOf(id))) {
      removeDir(prep.stagingDir);
      return fail('ID_CONFLICT', `插件 ${id} 已经装过了；升级请用「更新」`);
    }
    try {
      moveDir(prep.root, this.dirOf(id));
    } catch (error) {
      removeDir(prep.stagingDir);
      return fail('IO_ERROR', `落盘失败：${String((error && error.message) || error)}`);
    }
    removeDir(prep.stagingDir);
    const rec = this.makeRecord(this.dirOf(id), id);
    this.records.set(rec.key, rec);
    /* 加载失败也不回滚安装：契约 §5④ 要求坏插件留在 list 里可见可卸，
     * 而 install 的失败码表里没有「装上了但加载失败」这一项。 */
    const loaded = await this.load(rec);
    return {
      ok: true,
      plugin: this.publicOf(rec),
      warnings: prep.warnings,
      loadError: loaded.ok ? '' : loaded.reason,
    };
  }

  async update(sourcePath) {
    const prep = await this.prepareSource(sourcePath);
    if (!prep.ok) return prep;
    const id = prep.manifest.id;
    const targetDir = this.dirOf(id);
    const existing = this.records.get(id);
    if (!existing || !fs.existsSync(targetDir)) {
      removeDir(prep.stagingDir);
      return fail('NOT_FOUND', `插件 ${id} 还没装过；首次安装请用「安装」`);
    }
    const oldVersion = (existing.manifest && existing.manifest.version) || '';
    if (oldVersion && compareVersion(prep.manifest.version, oldVersion) <= 0) {
      removeDir(prep.stagingDir);
      return fail(
        'VERSION_NOT_NEWER',
        `新版本 ${prep.manifest.version} 不高于当前 ${oldVersion}（v1 只接受更高版本，要回退请卸载重装）`
      );
    }

    const stamp = Date.now();
    const backupDir = path.join(this.backupRoot(), id, `${oldVersion || '0.0.0'}-${stamp}`);
    /* 顺序照契约 §6.2：先卸运行时 → 旧目录整目录进 .backup → 新目录就位 → 重载。 */
    try {
      await this.unload(existing);
      this.records.delete(id);
      moveDir(targetDir, backupDir);
      moveDir(prep.root, targetDir);
      removeDir(prep.stagingDir);
      /* **data/ 必须跨版本带过来**。旧目录整目录进了 .backup，新目录里没有 data/ ——
       * 不补这一步，升一次级用户的存储就全丢（面板计数归零、配置清空），
       * 而契约 §6.2 判定②要求「旧版 data/ 里旧键还能读到」，回滚要以它为准。
       * 做法：把备份里的 data/ 拷进新目录（旧键覆盖同名键），备份里那份留着给回滚用。 */
      const oldData = path.join(backupDir, 'data');
      if (fs.existsSync(oldData)) {
        const newData = path.join(targetDir, 'data');
        fs.mkdirSync(newData, { recursive: true });
        fs.cpSync(oldData, newData, { recursive: true, force: true });
      }
    } catch (error) {
      const reason = `替换目录失败：${String((error && error.message) || error)}`;
      /* 能挪回去就挪回去，挪不回去也要让记录状态说真话 */
      const restored = this.restoreFromBackup(id, backupDir);
      if (!restored.ok) return fail('ROLLBACK_FAILED', `${reason}；${restored.reason}，需人工处理`);
      return fail('IO_ERROR', `${reason}；${restored.reason}`);
    }

    const rec = this.makeRecord(targetDir, id);
    this.records.set(rec.key, rec);
    const loaded = await this.load(rec);
    if (!loaded.ok) {
      const rolled = await this.rollback(id, backupDir, oldVersion);
      if (!rolled.ok) {
        return fail('ROLLBACK_FAILED', `${loaded.reason}；${rolled.reason}，需人工处理`);
      }
      return {
        ok: false,
        code: loaded.code || 'INTERNAL',
        reason: `${loaded.reason}；已回滚到 ${oldVersion}`,
        plugin: rolled.plugin,
      };
    }
    this.pruneBackups(id);
    const times = statTimes(targetDir);
    rec.installedAt = times.installedAt;
    rec.updatedAt = times.updatedAt;
    return { ok: true, plugin: this.publicOf(rec), warnings: prep.warnings };
  }

  restoreFromBackup(id, backupDir) {
    const targetDir = this.dirOf(id);
    try {
      if (!fs.existsSync(backupDir)) return fail('ROLLBACK_FAILED', '备份目录不在了');
      removeDir(targetDir);
      moveDir(backupDir, targetDir);
      const rec = this.makeRecord(targetDir, id);
      this.records.set(rec.key, rec);
      rec.status = 'disabled';
      return { ok: true, reason: '已退回上一版目录（需重新启用）' };
    } catch (error) {
      return fail('ROLLBACK_FAILED', String((error && error.message) || error));
    }
  }

  async rollback(id, backupDir, oldVersion) {
    const targetDir = this.dirOf(id);
    try {
      removeDir(targetDir);
      moveDir(backupDir, targetDir);
    } catch (error) {
      return fail('ROLLBACK_FAILED', `回滚搬目录失败：${String((error && error.message) || error)}`);
    }
    this.records.delete(id);
    const rec = this.makeRecord(targetDir, id);
    this.records.set(rec.key, rec);
    rec.rolledBack = true;
    const loaded = await this.load(rec);
    if (!loaded.ok) {
      return fail('ROLLBACK_FAILED', `旧版回到磁盘但加载失败：${loaded.reason}`);
    }
    rec.rolledBack = true;
    return { ok: true, plugin: this.publicOf(rec) };
  }

  /** .backup/<id>/ 只留最近一份：留多份既占地方，又让人分不清「该回滚到哪一版」。 */
  pruneBackups(id) {
    const root = path.join(this.backupRoot(), id);
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {
      return;
    }
    if (entries.length <= 1) return;
    entries
      .map((e) => ({ name: e.name, at: fs.statSync(path.join(root, e.name)).mtimeMs }))
      .sort((a, b) => b.at - a.at)
      .slice(1)
      .forEach((e) => removeDir(path.join(root, e.name)));
  }

  /* ---- 卸载 ---- */
  async uninstall(id, keepData) {
    const rec = this.find(id);
    if (!rec) return fail('NOT_FOUND', `没有找到插件 ${id}`);
    await this.unload(rec);
    this.records.delete(rec.key);
    try {
      if (keepData) {
        const dataDir = path.join(rec.dir, 'data');
        if (fs.existsSync(dataDir)) {
          /* 必须搬出去：插件目录要删，data/ 留在原地等于让目录名与 manifest 脱钩，
           * 下次同 id 重装会静默「继承」旧数据（契约 §6.1）。 */
          const dest = path.join(this.orphanRoot(), rec.id, 'data');
          removeDir(path.dirname(dest));
          moveDir(dataDir, dest);
        }
      }
      removeDir(rec.dir);
    } catch (error) {
      return fail('IO_ERROR', `删目录失败：${String((error && error.message) || error)}`);
    }
    this.emit({ id: rec.id, status: 'uninstalled' });
    return { ok: true, id: rec.id };
  }

  /* ---- 选择来源（取消不是失败：path='' 且 ok:true，契约 §4#7） ---- */
  async pickSource(mode) {
    const kind = mode === 'dir' ? 'dir' : 'zip';
    if (!this.dialog || typeof this.dialog.showOpenDialog !== 'function') {
      return fail('INTERNAL', '宿主没有注入文件选择器');
    }
    try {
      const result =
        kind === 'dir'
          ? await this.dialog.showOpenDialog({ title: '选择插件文件夹', properties: ['openDirectory'] })
          : await this.dialog.showOpenDialog({
              title: '选择言界插件包',
              filters: [{ name: '言界插件包', extensions: ['zip'] }],
              properties: ['openFile'],
            });
      const picked = result && !result.canceled && Array.isArray(result.filePaths) ? result.filePaths[0] : '';
      return { ok: true, path: picked ? String(picked) : '' };
    } catch (error) {
      return fail('INTERNAL', String((error && error.message) || error));
    }
  }

  /** 退出前把所有运行时收干净，别让插件的定时器跟着进程一起被强杀。 */
  async shutdown() {
    for (const rec of this.records.values()) {
      await this.unload(rec);
    }
    this.ready = false;
  }
}

/** 插件包可能是「目录里再套一层」，只认一种情况：根没有 plugin.json，且恰好一个子目录有。 */
function resolveManifestRoot(dir) {
  if (fs.existsSync(path.join(dir, 'plugin.json'))) return dir;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.'));
  } catch {
    return null;
  }
  const hits = entries
    .map((e) => path.join(dir, e.name))
    .filter((sub) => fs.existsSync(path.join(sub, 'plugin.json')));
  return hits.length === 1 ? hits[0] : null;
}

module.exports = {
  PluginHost,
  PERMISSION_WHITELIST,
  SUPPORTED_API,
  validatePluginDir,
  compareVersion,
  extractZip,
  readJson,
  writeJsonAtomic,
  moveDir,
  removeDir,
  fail,
};
