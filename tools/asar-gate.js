/* 发版硬门禁：打包后 app.asar 内容逐字节校验（#125）。
 *
 * 为什么需要这道门禁：
 *   83 条断言全部跑在「能起来的应用」里。包内文件被撕裂、恰好没崩在启动路径上时，
 *   断言一条都发现不了。2026-12-07 就出过这样的事：
 *   `dist-t122` 里 `src/tpl-fields.js` 撕裂成「别的文件的一段 JSON + 断在 aiKeys() 中间」，
 *   同长度、不同内容，App 直接起不来。断言没机会跑，包差点当成品交付。
 *
 * ---- #139：比对基准从「工作树」改成「git ref」 ----
 *
 * 原来比对源读的是**工作树**。2026-12-08 在 1.12.26 候选包上就翻车了一次：
 * 包是 16:33 打的（HEAD=890897b），而 16:44 之后版式在同一个工作树里给报价单补买家三字段
 * （`buyerAddress`/`buyerPhone`/`buyerEmail`，未提交）。包内不可能有那三个键，
 * 于是门禁报 BROKEN——**包没坏，是基准漂移**。测试和总设计师各自逐文件复核过：
 * 包内 `src/quote.js`/`src/index.html`/`electron/main.js` 与 `git cat-file -p HEAD:` 归一化行尾后
 * sha256 完全相同，包内 `buyerAddress` 命中 0 次、工作树 `quote.js` 命中 11 次。
 *
 * 假红的代价不是一次误报，而是让人习惯性忽略门禁——那比红一次危险得多。
 * 所以现在默认按 ref（默认 HEAD）取基准，工作树脏只提示、不改判；
 * 想确认「包是否等于当前工作树」时显式加 `--worktree`。
 *
 * 行尾为什么要归一化：
 *   本仓库 `core.autocrlf` 打开，blob 里存 LF、工作树是 CRLF，打包打进 asar 的是工作树的 CRLF。
 *   直接拿 blob 的 LF 字节比包内 CRLF 字节，57 个文件会全红——那是装置差异，不是包坏。
 *   两边都归一成 LF 再比；内容有任何增减仍会红（负样本已验）。
 *
 * 为什么不用 @electron/asar 的 extractFile 取内容（这是本脚本最重要的一条注释）：
 *   在本机 Windows 上 `statFile()` / `extractFile()` 对**深度 ≥3** 的路径一律报
 *   `"…" was not found in this archive`，而条目和 size 明明都在 `getRawHeader()` 里。
 *   实测对照（同一包）：statFile('electron/main.js') 正常，statFile('electron/extern/index.js') 失败。
 *   照直觉用 extractFile 遍历，`electron/extern` 的 11 个文件会全部误报为红项，
 *   门禁第一次跑就失去可信度，最后只能被关掉——那种门禁等于没有。
 *   所以这里**自己按归档原始字节读**：解析 asar 头拿到每个条目的 offset/size，
 *   再用 fs.readSync 从 app.asar 直接读，绕开库函数。
 *
 * 门禁自身的正确性怎么保证：
 *   读偏移是硬编码公式，公式错了会把「读错位置」误判成「包坏了」。
 *   所以先做一道自检：拿 `electron/main.js` 按公式读出来，
 *   同时与 ① 包内 integrity.hash ② 基线字节 三方对齐。
 *
 * 比什么：
 *   ① 包内 = 基线（ref 的 blob，或 --worktree 时的工作树）。范围：src/** 与 electron/** 的 .js 与 .css，
 *      外加 `src/index.html`（UI 入口，撕裂了断言也未必发现）。
 *      .css 是 #238 补进来的：样式撕裂不会让断言变红，只会让纸面走形或印到第二页，
 *      而「一页」正是本产品对客户的承诺 —— 这种静默走形正是门禁该挡的。
 *      node_modules 不比：electron-builder 会裁测试/示例、重写 package.json、
 *      剔除未引用文件，逐字节必然一片红，那是打包器行为，不是缺陷。
 *   ② 包内 = 包内自身 integrity.hash（asar 自带，用来证明「我读的位置就是文件本身」）。
 *   ③ 每个第一方 .js 用 vm.Script 编译一遍：专治「字节一致但源码本身写坏」。
 *   ④ 取不到 = 失败。不许当跳过算过，否则门禁会被一次工具 bug 静默掏空。
 *   ⑤ package.json 单独按字段核（name/version/main）：electron-builder 会裁掉
 *      devDependencies/scripts/build，整文件比必然红，那是例行裁剪，不是私货。
 *
 * 用法：
 *   node tools/asar-gate.js                          # 默认 dist，基准 HEAD
 *   node tools/asar-gate.js dist-cand126             # 指定产物目录（目录名或绝对路径）
 *   node tools/asar-gate.js dist-cand126 --ref 890897b
 *   node tools/asar-gate.js dist-cand126 --ref=v1.12.25
 *   node tools/asar-gate.js dist-cand126 --worktree  # 显式按当前工作树比（旧行为）
 *
 * 退出码（#139 固定语义）：
 *   0 = 全部一致
 *   2 = 真不一致（包内与基线不符 / 归档 integrity 不符 / 编译失败 / 取不到包内条目 / 基线有而包内没有）
 *   4 = 基准取不到（git ref 或 blob 不存在、asar 不存在或清单不可读、参数非法）
 *   3 = 门禁自检失败（偏移公式在本机对不上）→ 先修脚本，不要据此判包
 *
 * 它是补位，不是替代：本门禁只回答「包内文件是不是基线那批字节」，
 * 业务行为仍归 83 条打包态断言。两个都过才算可发。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const REPO = path.join(__dirname, '..');

/* ---------------- ① 参数 ---------------- */
const argv = process.argv.slice(2);
let DIST_ARG = 'dist';
let REF = 'HEAD';
let USE_WORKTREE = false;
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === '--ref') {
    REF = String(argv[i + 1] || '').trim();
    i += 1;
    if (!REF) {
      console.log('[门禁] --ref 后面少了 rev');
      console.log('RESULT=BAD_ARGS (exit 4)');
      process.exit(4);
    }
  } else if (a.startsWith('--ref=')) {
    REF = a.slice('--ref='.length).trim();
  } else if (a === '--worktree') {
    USE_WORKTREE = true;
  } else if (a.startsWith('--')) {
    console.log(`[门禁] 未知参数: ${a}`);
    console.log('RESULT=BAD_ARGS (exit 4)');
    process.exit(4);
  } else {
    DIST_ARG = a;
  }
}

const DIST_DIR = path.isAbsolute(DIST_ARG) ? DIST_ARG : path.join(REPO, DIST_ARG);
const ASAR = path.join(DIST_DIR, 'win-unpacked', 'resources', 'app.asar');
const UNPACKED_DIR = path.join(DIST_DIR, 'win-unpacked', 'resources', 'app.asar.unpacked');

/* #238：原来只认 .js 与 src/index.html，`src/quote.css` 从来没进过比对。
 * 1.12.30 复核时抓到的：工作树 7 个脏文件，门禁只报 6 个 DIFF，缺的正是 quote.css
 * —— 那天包里的 css 恰好与工作树相同（按偏移公式解出 `0cee8138666e9e1d` / 105,130B 复核过），
 * 所以是**覆盖盲区**不是事故。但哪天样式改动没进包，门禁照样 PASS，那道门禁就等于没有。
 * #125 立这道门的起因就是「坏包差点当成品交付」，css 撕裂同样能让纸面走形而断言全绿。 */
const FIRST_PARTY_RE = /^(?:src|electron)\/.+\.(?:js|css)$|^src\/index\.html$/;
const SELF_CHECK_FILE = 'electron/main.js';
/* 证据里点名要看的文件（打印一行对照，不额外改判定）
 * #238：加入 src/quote.css —— 以前它连比对都不进，也就没有对照行可看。 */
const SPOTLIGHT = ['src/quote.js', 'src/index.html', 'src/quote.css', 'electron/main.js', 'package.json'];

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const die = (code, message, labelOverride) => {
  if (message) console.log(message);
  const label = labelOverride
    || { 2: 'BROKEN', 3: 'GATE_SELFCHECK_FAILED', 4: 'BASELINE_UNAVAILABLE' }[code]
    || 'FAILED';
  console.log(`RESULT=${label} (exit ${code})`);
  process.exit(code);
};

/* 行尾归一：blob 存 LF、打包进 asar 的是工作树 CRLF，不归一化会全红（装置差异） */
const normalizeEol = (buf) => Buffer.from(String(buf.toString('utf8')).replace(/\r\n/g, '\n'), 'utf8');

/* ---------------- ② 基线：git ref 或工作树 ---------------- */
function git(args, opts = {}) {
  try {
    return execFileSync('git', args, {
      cwd: REPO,
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...opts,
    });
  } catch (error) {
    const stderr = error && error.stderr ? String(error.stderr).trim() : '';
    die(4, `[门禁] git ${args.join(' ')} 失败: ${stderr || (error && error.message) || 'unknown'}`);
  }
}

function resolveRef() {
  const out = git(['rev-parse', '--verify', `${REF}^{commit}`], { encoding: 'utf8' }).trim();
  if (!out) die(4, `[门禁] 取不到 ref: ${REF}`);
  return out;
}

function listRefFirstParty(sha) {
  const out = git(['ls-tree', '-r', '--name-only', sha], { encoding: 'utf8' });
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((rel) => FIRST_PARTY_RE.test(rel))
    .sort();
}

function readRefBlob(sha, rel) {
  try {
    return execFileSync('git', ['cat-file', 'blob', `${sha}:${rel}`], {
      cwd: REPO,
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (error) {
    const stderr = error && error.stderr ? String(error.stderr).trim() : '';
    die(4, `[门禁] 取不到基线对象 ${sha}:${rel} —— ${stderr || (error && error.message) || 'unknown'}`);
  }
}

function dirtyFiles() {
  const out = git(['status', '--porcelain', '--', 'src', 'electron', 'package.json'], { encoding: 'utf8' });
  /* 不能先 trim：porcelain 第一列是暂存位，' M' 与 'M ' 语义不同，
   * trim 掉前导空格会让 slice(3) 多吃掉路径首字母（'src/quote.js' → 'rc/quote.js'）。 */
  return out
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => `${line.slice(0, 2).trim() || '??'} ${line.slice(3).trim()}`);
}

/* ---------------- ③ 读头：自己解析 pickle，不借库 ---------------- */

/**
 * asar 头结构（Chromium Pickle，两层长度前缀，字节可对）：
 *   [0..4)   u32 = 4                       —— 下面那个 u32 字段自身的长度
 *   [4..8)   u32 = headerSize              —— 头部 pickle 的 payload 长度
 *   [8..12)  u32 = headerSize - 4          —— 内层 pickle 的 payload 长度
 *   [12..16) u32 = jsonLen                 —— JSON 字符串字节数
 *   [16..16+jsonLen)  JSON 清单
 *   [16+jsonLen .. 8+headerSize)  尾部填充（0~3 字节，把数据区抬到 4 字节对齐）
 *   文件数据区起点 base = 8 + headerSize
 *
 * #161：此处原写 `base = 16 + jsonLen`，注释还标着「实测 1261152，4 字节对齐」——
 * 那是把某一次「jsonLen 恰好是 4 的倍数、没有填充」的特例当成了通例。
 * 两式只在 jsonLen % 4 === 0 时巧合相等；一旦 JSON 长度不是 4 的倍数，
 * 16 + jsonLen 就落在填充区中间，于是「未 4 字节对齐」触发 exit 4，
 * 把一个好包报成 PACKAGE_UNAVAILABLE。1.12.28 就是这样被误报的：
 *   headerSize = 1261920、jsonLen = 1261909（%4 = 1）
 *   16 + jsonLen  = 1261925（%4 = 1）← 落在 3 字节填充里
 *   8  + headerSize = 1261928（%4 = 0）← 真实数据区起点
 * 对齐检查本身保留（它是「包被截断/撕裂」的有效信号），只是起点必须算对。
 */
function readArchiveHeader(asarPath) {
  let fd;
  try {
    fd = fs.openSync(asarPath, 'r');
  } catch (error) {
    die(4, `[门禁] asar 打不开: ${asarPath}\n[门禁] 原因: ${error.message}`, 'PACKAGE_UNAVAILABLE');
  }
  try {
    const total = fs.fstatSync(fd).size;
    const sizeBuf = Buffer.alloc(8);
    if (fs.readSync(fd, sizeBuf, 0, 8, 0) !== 8) throw new Error('头长度字段读不满 8 字节');
    const marker = sizeBuf.readUInt32LE(0);
    const headerSize = sizeBuf.readUInt32LE(4);
    if (marker !== 4) throw new Error(`头标记不是 4（读到 ${marker}），不是 asar 归档`);
    if (headerSize <= 0 || 8 + headerSize > total) {
      throw new Error(`头长度 ${headerSize} 越界（归档 ${total}B）`);
    }

    const head = Buffer.alloc(headerSize);
    if (fs.readSync(fd, head, 0, headerSize, 8) !== headerSize) throw new Error('头区读不满');
    const payload = head.readUInt32LE(0);
    const jsonLen = head.readUInt32LE(4);
    if (payload !== headerSize - 4) {
      throw new Error(`pickle 长度自相矛盾：payload=${payload} / headerSize=${headerSize}`);
    }
    if (jsonLen <= 0 || 8 + jsonLen > headerSize) throw new Error(`JSON 长度 ${jsonLen} 越界`);

    const jsonText = head.toString('utf8', 8, 8 + jsonLen);
    let manifest;
    try {
      manifest = JSON.parse(jsonText);
    } catch (error) {
      throw new Error(`清单 JSON 解析失败（撕裂包的典型症状）：${error.message}`);
    }
    if (!manifest || typeof manifest.files !== 'object' || !manifest.files) {
      throw new Error('清单里没有 files 树');
    }

    /* #161：起点由 pickle 长度算，不能用 16 + jsonLen（漏算 JSON 之后的尾部填充）。
     * 对齐检查保留 —— 它查的是「包被截断/撕裂」，不是格式偏好。 */
    const base = 8 + headerSize;
    if (base % 4 !== 0) throw new Error(`数据区起点 ${base} 未 4 字节对齐`);
    if (base >= total) throw new Error(`数据区起点 ${base} 已到归档尾 ${total}`);

    return { fd, total, base, headerSize, jsonLen, manifest };
  } catch (error) {
    try { fs.closeSync(fd); } catch {}
    die(4, `[门禁] asar 不可读: ${asarPath}\n[门禁] 原因: ${error.message}`, 'PACKAGE_UNAVAILABLE');
  }
}

/* 把清单里的文件树摊平成 { 相对路径 -> 条目 } */
function flatten(node, prefix, out) {
  for (const [name, entry] of Object.entries(node.files || {})) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (entry && entry.files) {
      flatten(entry, rel, out);
      continue;
    }
    out.push({ rel, entry });
  }
  return out;
}

/* ---------------- ④ 取一个文件的原始字节 ---------------- */

function readEntry(ctx, item) {
  const { rel, entry } = item;
  const size = Number(entry.size);
  if (!Number.isFinite(size) || size < 0) throw new Error('清单里没有合法 size');

  if (entry.unpacked) {
    const diskPath = path.join(UNPACKED_DIR, rel.split('/').join(path.sep));
    if (!fs.existsSync(diskPath)) throw new Error('标记 unpacked 但 app.asar.unpacked 里没有');
    const buf = fs.readFileSync(diskPath);
    if (buf.length !== size) throw new Error(`unpacked 字节数不符：${buf.length} != ${size}`);
    return buf;
  }

  const offset = Number(entry.offset);
  if (!Number.isFinite(offset) || offset < 0) throw new Error('清单里没有合法 offset');
  const pos = ctx.base + offset;
  if (pos + size > ctx.total) {
    throw new Error(`越界：offset ${offset} + size ${size} 超出归档（数据区 ${ctx.total - ctx.base}B）`);
  }
  /* readSync 偶尔会短读，循环取满，短读本身就是撕裂信号 */
  const buf = Buffer.alloc(size);
  let got = 0;
  while (got < size) {
    const n = fs.readSync(ctx.fd, buf, got, size - got, pos + got);
    if (n <= 0) throw new Error(`短读：只取到 ${got}/${size}B（归档被截断）`);
    got += n;
  }
  return buf;
}

/* ---------------- ⑤ 主流程 ---------------- */

function main() {
  if (!fs.existsSync(ASAR)) {
    die(4, `[门禁] asar 不存在: ${ASAR}\n[门禁] 先在 ${DIST_ARG} 里跑完打包`, 'PACKAGE_UNAVAILABLE');
  }

  /* 基准 */
  let baseSha = '';
  let baselineLabel = '';
  let baselineFiles = [];
  let baselineSource = null; // (rel) => Buffer

  if (USE_WORKTREE) {
    baselineLabel = '工作树（--worktree）';
    const walked = [];
    for (const dir of ['src', 'electron']) {
      const root = path.join(REPO, dir);
      if (!fs.existsSync(root)) continue;
      const walk = (abs) => {
        for (const d of fs.readdirSync(abs, { withFileTypes: true })) {
          const p = path.join(abs, d.name);
          if (d.isDirectory()) { walk(p); continue; }
          const rel = path.relative(REPO, p).split(path.sep).join('/');
          if (FIRST_PARTY_RE.test(rel)) walked.push(rel);
        }
      };
      walk(root);
    }
    baselineFiles = walked.sort();
    baselineSource = (rel) => {
      const abs = path.join(REPO, rel.split('/').join(path.sep));
      return fs.readFileSync(abs);
    };
  } else {
    baseSha = resolveRef();
    baselineLabel = `${REF}（${baseSha.slice(0, 12)}）`;
    baselineFiles = listRefFirstParty(baseSha);
    baselineSource = (rel) => readRefBlob(baseSha, rel);
  }

  const ctx = readArchiveHeader(ASAR);
  const all = flatten(ctx.manifest, '', []);
  console.log(`[门禁] 包: ${path.relative(REPO, DIST_DIR) || DIST_DIR}`);
  console.log(`[门禁] asar: ${ASAR}  ${ctx.total}B`);
  console.log(`[门禁] 基准: ${baselineLabel}${USE_WORKTREE ? '' : '  ← 不用工作树当基准（脏树不再误报，见文件头 #139 说明）'}`);
  console.log(`[门禁] 头: 清单可读，条目 ${all.length} 个，JSON ${ctx.jsonLen}B，数据区起点 ${ctx.base}`);

  /* 工作树脏：明确提示，但不改判（除非 --worktree） */
  if (!USE_WORKTREE) {
    const dirty = dirtyFiles();
    if (dirty.length) {
      console.error(`[门禁] 工作树有未提交改动，本次按 ${REF} 比对（不是按工作树，故不改判）：`);
      dirty.forEach((line) => console.error(`[门禁]   脏 ${line}`));
    } else {
      console.log('[门禁] 工作树干净：src/ electron/ package.json 与 HEAD 一致');
    }
  }

  /* 收集包内第一方条目 */
  const packedFirstParty = all.filter((it) => FIRST_PARTY_RE.test(it.rel));
  const packedSet = new Set(packedFirstParty.map((it) => it.rel));
  const baselineSet = new Set(baselineFiles);

  const mismatched = [];
  let integrityChecked = 0;
  let integrityOk = 0;
  const unreadable = [];
  const notCompiling = [];
  const integrityBad = [];
  const missingInPack = [...baselineSet].filter((rel) => !packedSet.has(rel)).sort();
  const extraInPack = [];
  const spotlight = {};
  let compared = 0;
  let bytesTotal = 0;

  for (const item of packedFirstParty.sort((a, b) => (a.rel < b.rel ? -1 : 1))) {
    const { rel, entry } = item;
    if (!baselineSet.has(rel)) {
      /* 包内有、基线无：要么是历史残留（危险），要么是构建期生成（不该出现在第一方目录） */
      extraInPack.push(rel);
      continue;
    }

    let packed;
    try {
      packed = readEntry(ctx, item);
    } catch (error) {
      /* 「取不到」必须算失败，不许当跳过 */
      unreadable.push(`${rel}  取不到: ${error.message}`);
      continue;
    }

    const baseRaw = baselineSource(rel);
    const packedN = normalizeEol(packed);
    const baseN = normalizeEol(baseRaw);
    compared += 1;
    bytesTotal += packed.length;

    if (entry.integrity && entry.integrity.hash) {
      integrityChecked += 1;
      if (sha256(packed) !== String(entry.integrity.hash).toLowerCase()) {
        integrityBad.push(`${rel}  包内字节与清单 integrity 不符（归档内部不一致）`);
      } else {
        integrityOk += 1;
      }
    }
    if (!packedN.equals(baseN)) {
      mismatched.push(
        `${rel}  包内 ${packed.length}B / 基线 ${baseRaw.length}B`
          + `  sha 包=${sha256(packedN).slice(0, 16)} 基=${sha256(baseN).slice(0, 16)}`
      );
    }
    if (SPOTLIGHT.includes(rel)) {
      spotlight[rel] = {
        pkg: sha256(packedN).slice(0, 16),
        base: sha256(baseN).slice(0, 16),
        same: packedN.equals(baseN),
      };
    }

    /* 编译检查：字节一致也要能编过；用包内那份字节编，才算验的是交付物 */
    if (rel.endsWith('.js')) {
      try {
        new vm.Script(packed.toString('utf8'), { filename: rel });
      } catch (error) {
        notCompiling.push(`${rel}  ${String(error.message).slice(0, 120)}`);
      }
    }
  }

  /* package.json 单独按字段核：electron-builder 会裁 devDependencies/scripts/build */
  const pkgItem = all.find((it) => it.rel === 'package.json');
  let pkgLine = '[门禁] package.json: 基线里没有，跳过字段核对';
  if (pkgItem) {
    try {
      const packedPkg = JSON.parse(readEntry(ctx, pkgItem).toString('utf8'));
      let basePkg = null;
      if (USE_WORKTREE) {
        basePkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
      } else {
        basePkg = JSON.parse(readRefBlob(baseSha, 'package.json').toString('utf8'));
      }
      const fields = ['name', 'version', 'main'];
      const diffs = fields.filter((f) => String(packedPkg[f] ?? '') !== String(basePkg[f] ?? ''));
      const packedPkgSha = sha256(readEntry(ctx, pkgItem));
      const basePkgSha = USE_WORKTREE
        ? sha256(fs.readFileSync(path.join(REPO, 'package.json')))
        : sha256(readRefBlob(baseSha, 'package.json'));
      spotlight['package.json'] = {
        pkg: packedPkgSha.slice(0, 16),
        base: basePkgSha.slice(0, 16),
        same: packedPkgSha === basePkgSha,
      };
      const keptKeys = Object.keys(packedPkg).length;
      pkgLine = `[门禁] package.json: ${diffs.length ? `字段不一致 ${diffs.join(',')}` : 'name/version/main 一致'}`
        + `（包内 ${keptKeys} 键，整文件 sha 包=${packedPkgSha.slice(0, 16)} 基=${basePkgSha.slice(0, 16)}`
        + `；devDependencies/scripts/build 被 electron-builder 裁剪，属例行裁剪，不判红）`;
      if (diffs.length) {
        mismatched.push(`package.json  字段不一致: ${diffs.map((f) => `${f} 包=${packedPkg[f]} 基=${basePkg[f]}`).join(' / ')}`);
      }
    } catch (error) {
      unreadable.push(`package.json  取不到/解析失败: ${error.message}`);
    }
  }

  /* 偏移公式自检的判据，为什么不是「拿 electron/main.js 对基线」：
   * 如果被撕裂的正好是 main.js，用它对基线会得出「脚本读错了」→ exit 3，
   * 把一个真缺陷说成工具 bug，反例 torn 就这么被放过过一次。
   * 能区分「读错位置」与「归档被改坏」的是整体一致性：
   *   公式错 → 几乎 0 个文件能对上清单里的 integrity；
   *   归档个别文件坏 → 绝大多数仍然对得上。
   * 所以判据取整体：integrityOk === 0 且 integrityChecked > 0 才算脚本可疑（exit 3）。
   * main.js 仍然单独打印一行，作为「我读的位置就是那个文件」的证据。 */
  const selfItem = all.find((it) => it.rel === SELF_CHECK_FILE);
  if (!selfItem) {
    return die(3, `[门禁] 自检失败：清单里没有 ${SELF_CHECK_FILE}，偏移公式无从校验`);
  }
  const selfHashOk = !integrityBad.some((line) => line.startsWith(SELF_CHECK_FILE + ' '));
  const selfMismatch = mismatched.some((line) => line.startsWith(SELF_CHECK_FILE + ' '));
  console.log(
    `[门禁] 偏移公式自检: ${SELF_CHECK_FILE} 包内 ${Number(selfItem.entry.size)}B`
      + ` sha256=${String((selfItem.entry.integrity || {}).hash || '').slice(0, 16)}…`
      + ` 与清单 integrity ${selfHashOk ? '一致' : '不符'}`
      + `${selfMismatch ? '、与基线不一致（下面判红）' : ''}`
  );
  if (integrityChecked > 0 && integrityOk === 0) {
    console.log('');
    console.log(`[门禁] 自检失败：${integrityChecked} 个文件没有一个对上清单 integrity`);
    return die(3, '[门禁] 这说明「我读的位置」不是文件本身（偏移公式在本机对不上），先修脚本，不要据此判包');
  }

  /* 四个重点文件对照（#139 证据要求） */
  console.log('');
  console.log('[门禁] 重点文件 包内 sha256(归一化) vs 基线 sha256(归一化)：');
  for (const rel of SPOTLIGHT) {
    const hit = spotlight[rel];
    if (!hit) {
      console.log(`  ${rel.padEnd(20)} （未参与比对）`);
      continue;
    }
    console.log(`  ${rel.padEnd(20)} pkg=${hit.pkg} base=${hit.base} ${hit.same ? 'IDENTICAL' : 'DIFF'}`);
  }
  console.log(pkgLine);

  const failures = [].concat(
    unreadable.map((line) => `取不到        ${line}`),
    integrityBad.map((line) => `归档不一致    ${line}`),
    mismatched.map((line) => `与基线不一致  ${line}`),
    notCompiling.map((line) => `编译失败      ${line}`),
    missingInPack.map((rel) => `包内缺失      ${rel}（基线有，包内没有）`),
    extraInPack.map((rel) => `包内多出      ${rel}（包内有，基线没有）`)
  );

  console.log('');
  console.log(`[门禁] 第一方文件: 包内 ${packedFirstParty.length} 个 / 基线 ${baselineFiles.length} 个`);
  console.log(`[门禁] 归一化行尾后逐字节比对 ${compared} 个文件，不一致 ${mismatched.length} 个，共 ${bytesTotal}B`);
  console.log(`[门禁] 清单 integrity 复核 ${compared} 个，不符 ${integrityBad.length} 个`);
  console.log(`[门禁] vm.Script 编译 ${compared} 个，失败 ${notCompiling.length} 个`);

  if (failures.length) {
    console.log('');
    console.log('=== 门禁失败清单 ===');
    failures.forEach((line) => console.log('  ' + line));
    try { fs.closeSync(ctx.fd); } catch {}
    /* 计数行单独打；RESULT= 行只出现一次，避免重复行让 grep/CI 重复计数 */
    console.log(`[门禁] 比对 ${compared} 个文件，不一致 ${mismatched.length + integrityBad.length + unreadable.length} 个`);
    console.log('RESULT=BROKEN (exit 2)');
    process.exit(2);
  }

  console.log(`RESULT=PASS  比对 ${compared} 个文件，不一致 0 个 (exit 0)`);
  try { fs.closeSync(ctx.fd); } catch {}
  process.exit(0);
}


main();
