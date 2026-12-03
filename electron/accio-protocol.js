'use strict';

/*
 * Accio 协议自适应
 *
 * 背景：言界接 Accio 对话，用的是从 Accio 安装包（app.asar）里逆出来的帧结构。
 * Accio 一升级，帧名/字段就可能变。这里做两件事，让它升级后能自己跟上：
 *
 *   1. 静态体检：直接读当前安装的 app.asar，确认关键符号还在（/websocket/connect、
 *      hello、sendQuery、observeConversation、/chat/send-query、streamBindingToken），
 *      指纹 = asar 大小 + mtime + 网关自报版本；
 *   2. 动态探针：指纹变了（或握手失败）就实测一组候选帧（方法名 / 参数放 root 还是
 *      payload / clientType），谁先拿到 hello_ack 里的 streamBindingToken 就用谁，
 *      结果按指纹缓存到 userData/accio-protocol.json。
 *
 * 说明：这是「字段级自适应」，不是「无限兼容」。若 Accio 把整条链路重做（不再有
 * send-query 或绑定令牌），体检会明确报出来，聊天退回 DeepSeek，不会假装能用。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PROFILE_FILE = 'accio-protocol.json';

const CANDIDATE_METHODS = ['hello', 'handshake', 'init'];
const CANDIDATE_CLIENT_TYPES = ['desktop', 'web'];

function candidateAsars() {
  const roots = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Accio'),
    path.join(process.env.ProgramFiles || '', 'Accio'),
    path.join(process.env['ProgramFiles(x86)'] || '', 'Accio'),
    'E:\\Program Files\\Accio',
    'D:\\Program Files\\Accio',
  ].filter(Boolean);
  const out = [];
  for (const root of roots) {
    const versions = path.join(root, 'versions');
    if (fs.existsSync(versions)) {
      for (const entry of fs.readdirSync(versions, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const asar = path.join(versions, entry.name, 'resources', 'app.asar');
        if (fs.existsSync(asar)) out.push({ asar, version: entry.name });
      }
    }
    const direct = path.join(root, 'resources', 'app.asar');
    if (fs.existsSync(direct)) out.push({ asar: direct, version: '' });
  }
  return out;
}

function pickAsar(runningVersion = '') {
  const list = candidateAsars();
  if (!list.length) return null;
  // 装了多个版本/版本共存时，必须挑「正在跑的那个」的 asar，否则会拿别的版本误判协议
  if (runningVersion) {
    const exact = list.find((item) => item.version === runningVersion);
    if (exact) return exact;
  }
  list.sort((a, b) => {
    try {
      return fs.statSync(b.asar).mtimeMs - fs.statSync(a.asar).mtimeMs;
    } catch {
      return 0;
    }
  });
  return list[0];
}

// 只扫 asar 的尾部窗口 + 头部：路由表与 WS 方法定义通常集中在中后段，
// 全量扫 190MB 每次都要几秒，这里按窗口扫够用且快
function scanSymbols(asarPath) {
  const symbols = {
    wsPath: '',
    helloMethod: '',
    sendQueryMethod: '',
    observeMethod: '',
    sendQueryRoute: '',
    hasBindingToken: false,
    wsMethods: [],
  };
  let size = 0;
  try {
    const stat = fs.statSync(asarPath);
    // 有的安装是解包形态：app.asar 是目录不是文件，静态扫描跳过，交给动态探针
    if (!stat.isFile()) return { symbols: null, size: 0, unpacked: true };
    size = stat.size;
  } catch {
    return { symbols: null, size: 0, unpacked: true };
  }
  const fd = fs.openSync(asarPath, 'r');
  const windowSize = 6 * 1024 * 1024;
  const starts = [];
  for (let offset = 0; offset < size; offset += windowSize) starts.push(offset);

  const methodSet = new Set();
  for (const start of starts) {
    const length = Math.min(windowSize, size - start);
    const buffer = Buffer.alloc(length);
    try {
      fs.readSync(fd, buffer, 0, length, start);
    } catch {
      continue;
    }
    const text = buffer.toString('utf8');
    if (!symbols.wsPath && text.includes('/websocket/connect')) symbols.wsPath = '/websocket/connect';
    if (!symbols.sendQueryRoute && text.includes('path:"/chat/send-query"')) {
      symbols.sendQueryRoute = '/chat/send-query';
    }
    if (text.includes('streamBindingToken')) symbols.hasBindingToken = true;
    const methods = text.match(/method:\s*[`'"]([A-Za-z][A-Za-z0-9_.]*)[`'"]/g) || [];
    for (const raw of methods) {
      const name = raw.replace(/method:\s*[`'"]/, '').replace(/[`'"]$/, '');
      methodSet.add(name);
    }
  }
  try {
    fs.closeSync(fd);
  } catch {
    /* 忽略 */
  }

  symbols.wsMethods = Array.from(methodSet).slice(0, 200);
  if (methodSet.has('hello')) symbols.helloMethod = 'hello';
  if (methodSet.has('sendQuery')) symbols.sendQueryMethod = 'sendQuery';
  if (methodSet.has('observeConversation')) symbols.observeMethod = 'observeConversation';
  return { symbols, size };
}

function inspect(runningVersion = '') {
  const found = pickAsar(runningVersion);
  if (!found) {
    return { ok: false, reason: '没找到 Accio 安装包（app.asar）', symbols: null };
  }
  const scanned = scanSymbols(found.asar);
  const symbols = scanned.symbols;
  const size = scanned.size;
  const unknown = Boolean(scanned.unpacked) || !symbols;
  const healthy = unknown
    ? true // 静态扫不了不算失败，动态探针说了算
    : Boolean(symbols.wsPath && symbols.sendQueryRoute && symbols.hasBindingToken && symbols.helloMethod);
  let mtime = 0;
  try {
    mtime = Math.round(fs.statSync(found.asar).mtimeMs);
  } catch {
    /* 忽略 */
  }
  return {
    ok: healthy,
    asar: found.asar,
    installedVersion: found.version,
    size,
    mtime,
    fingerprint: `${found.version || 'x'}:${size}:${mtime}`,
    unpacked: unknown,
    symbols,
    reason: healthy ? '' : '关键符号缺失，Accio 可能改了协议',
  };
}

function readProfile(userDataDir) {
  try {
    const file = path.join(userDataDir, PROFILE_FILE);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeProfile(userDataDir, profile) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(path.join(userDataDir, PROFILE_FILE), JSON.stringify(profile, null, 2), 'utf8');
  } catch {
    /* 写不了就算了，下次重探 */
  }
}

/**
 * 拿到当前可用的帧配置：指纹一致直接用缓存，否则跑一遍探针矩阵。
 * @param {object} input {userDataDir, connect(url, headers) => MiniSocket, endpoint, authHeader, appVersion, force}
 */
async function ensureProfile(input) {
  const info = inspect(input.appVersion || '');
  const cached = readProfile(input.userDataDir);
  const versionKey = `${info.fingerprint}|${input.appVersion || ''}`;
  if (!input.force && cached && cached.key === versionKey && cached.probe?.ok) {
    return { ...cached.probe, cached: true, inspect: info };
  }
  if (!info.ok) {
    return { ok: false, reason: info.reason, inspect: info, cached: false };
  }

  if (!input.force && !cached) {
    return {
      ok: true,
      provisional: true,
      wsPath: '/websocket/connect',
      method: 'hello',
      mode: 'root',
      clientType: 'desktop',
      version: input.appVersion || info.installedVersion || '',
      cached: false,
      inspect: info,
    };
  }

  const probe = await probeMatrix({
    endpoint: input.endpoint,
    authHeader: input.authHeader,
    appVersion: input.appVersion || info.installedVersion || '',
    connect: input.connect,
    methods: (() => {
      const first = (info.symbols && info.symbols.helloMethod) || 'hello';
      return [first, ...CANDIDATE_METHODS.filter((m) => m !== first)];
    })(),
  });

  const record = { key: versionKey, at: new Date().toISOString(), inspect: { asar: info.asar, version: info.installedVersion }, probe };
  if (probe.ok) writeProfile(input.userDataDir, record);
  return { ...probe, cached: false, inspect: info };
}

function probeMatrix({ endpoint, authHeader, appVersion, fallbackVersion, connect, methods }) {
  return new Promise((resolve) => {
    const attempts = [];
    for (const method of methods.slice(0, 2)) {
      for (const mode of ['root', 'payload']) {
        attempts.push({ method, mode, clientType: 'desktop' });
      }
    }
    // 前 4 组都不行，再换 clientType 试一轮
    for (const method of methods.slice(0, 2)) {
      attempts.push({ method, mode: 'root', clientType: 'web' });
    }
    let index = 0;

    const next = () => {
      if (index >= attempts.length) {
        resolve({ ok: false, reason: '所有候选帧都没拿到绑定令牌', attempted: attempts.length });
        return;
      }
      const attempt = attempts[index];
      index += 1;
      const clientId = `yanjie-probe-${Date.now()}-${index}`;
      const url = `${endpoint.replace(/^http/, 'ws')}/websocket/connect?clientId=${clientId}`;
      let socket;
      try {
        socket = connect(url, { Authorization: authHeader });
      } catch (error) {
        resolve({ ok: false, reason: String((error && error.message) || error) });
        return;
      }
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          socket.close();
        } catch {
          /* 忽略 */
        }
        if (result.ok) resolve({ ...result, method: attempt.method, mode: attempt.mode, clientType: attempt.clientType });
        else next();
      };
      const timer = setTimeout(() => done({ ok: false }), 2500);
      socket.on('error', () => done({ ok: false }));
      socket.on('message', (raw) => {
        let msg = null;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        if (msg.type !== 'hello_ack') return;
        if (!msg.success) {
          done({ ok: false, error: msg.error || '' });
          return;
        }
        done({
          ok: Boolean(msg.streamBindingToken),
          wsPath: '/websocket/connect',
          method: attempt.method,
          mode: attempt.mode,
          clientType: attempt.clientType,
          version: appVersion,
          hasToken: Boolean(msg.streamBindingToken),
        });
      });
      socket.on('open', () => {
        const payload = { clientId, clientType: attempt.clientType };
        // version 必须给：网关对缺版本的 hello 是静默丢弃，不报错
        const version = appVersion || fallbackVersion;
        if (version) payload.version = version;
        const frame =
          attempt.mode === 'payload'
            ? { type: attempt.method, payload }
            : { type: attempt.method, ...payload };
        socket.send(JSON.stringify(frame));
      });
      socket.connect();
    };

    next();
  });
}

module.exports = { ensureProfile, inspect, readProfile };
