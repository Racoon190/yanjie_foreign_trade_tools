'use strict';

/*
 * 言界 ⇄ Accio Work 本地通道
 *
 * Accio Work 桌面端在 127.0.0.1:4097 起了 gateway，用 Basic(phoenix:<gatewayToken>)
 * 鉴权后可以：
 *   GET  /mcp/proxy/tools          —— 工具目录（实测 1450 个）
 *   GET  /mcp/proxy/search?keyword —— 按关键词找工具
 *   POST /mcp/proxy                —— 调用工具 {name, arguments}
 * 本模块把这套能力包装成一个只绑回环地址的小 HTTP 服务，供本机的 MCP 客户端
 * 以及言界自己的「Accio 通道」面板调用。
 *
 * 必须说清的事实：这套通道开放的是「MCP 工具」，不是「模型推理」。
 * Accio 没有对外提供可用积分结算的通用 LLM 接口，因此 /v1/translate 会明确
 * 返回 501 NO_LLM_ROUTE，由调用方回退到 Google 翻译，而不是假装翻译成功。
 */

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_PORT = 47821;
const MAX_PORT_TRIES = 6;

const state = {
  gatewayUrl: 'http://127.0.0.1:4097',
  customUrl: false,
  token: '',
  tokenSource: 'auto',
  port: DEFAULT_PORT,
  actualPort: null,
  server: null,
  lastProbe: null,
};

/* 口令从哪来：Accio 桌面端每次启动会把网关口令写在自己账号目录下
 *   %USERPROFILE%\.accio\accounts\<账号>\.accio\runtime\gateway-cli.json
 * 其中 password 就是网关口令（Basic 用户名固定 phoenix）。
 *
 * 同事的电脑不需要配：每台机器、每个账号各有一份，程序运行时扫描全部候选文件，
 * 逐个拿 /health 试，谁通过就用谁——口令只在运行时读进内存，不写配置、不打包、不外传。
 */
let detected = { at: 0, list: [] };
let workingToken = null;

function readdirSafe(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/* 不同版本/不同安装位置都可能放这个文件，这里把常见位置都收进来 */
function candidateFiles() {
  const home = os.homedir();
  const list = [];
  const push = (file) => {
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile()) return;
      if (!list.some((item) => item.file === file)) list.push({ file, mtimeMs: stat.mtimeMs });
    } catch {
      /* 没有就算了 */
    }
  };

  push(path.join(home, '.accio', 'gateway-cli.json'));
  const accounts = path.join(home, '.accio', 'accounts');
  for (const account of readdirSafe(accounts)) {
    push(path.join(accounts, account, '.accio', 'runtime', 'gateway-cli.json'));
    push(path.join(accounts, account, 'runtime', 'gateway-cli.json'));
    push(path.join(accounts, account, 'gateway-cli.json'));
  }
  for (const root of [process.env.APPDATA, process.env.LOCALAPPDATA]) {
    if (!root) continue;
    push(path.join(root, 'Accio', 'gateway-cli.json'));
    push(path.join(root, 'Accio', 'runtime', 'gateway-cli.json'));
  }
  return list.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function readTokenFile(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const token = String(raw.password || raw.token || '').trim();
    if (!token) return null;
    return { token, url: String(raw.url || ''), username: String(raw.username || 'phoenix'), file };
  } catch {
    return null;
  }
}

/* 本机所有可用口令候选（15 秒内缓存，别每次请求都扫盘） */
function localCredentials() {
  const now = Date.now();
  if (detected.at && now - detected.at < 15000) return detected.list;
  const seen = new Set();
  const list = [];
  for (const item of candidateFiles()) {
    const cred = readTokenFile(item.file);
    if (!cred || seen.has(cred.token)) continue;
    seen.add(cred.token);
    list.push(cred);
  }
  detected = { at: now, list };
  return list;
}

function basicHeader(cred) {
  return 'Basic ' + Buffer.from((cred.username || 'phoenix') + ':' + cred.token).toString('base64');
}

async function testCredential(cred) {
  try {
    const res = await fetch(gatewayBase() + '/health', {
      headers: { Authorization: basicHeader(cred) },
      signal: AbortSignal.timeout(4000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/* 优先级：设置页手填 > 环境变量 > 本机候选（逐个试到通为止） */
async function resolveAuth() {
  if (state.token) return { token: state.token, username: 'phoenix', source: 'settings' };
  if (process.env.ACCIO_GATEWAY_TOKEN) {
    return { token: process.env.ACCIO_GATEWAY_TOKEN, username: 'phoenix', source: 'env' };
  }
  if (workingToken && Date.now() - workingToken.at < 120000) {
    return { ...workingToken, source: 'local' };
  }
  for (const cred of localCredentials()) {
    if (await testCredential(cred)) {
      workingToken = { ...cred, at: Date.now() };
      return { ...cred, source: 'local' };
    }
  }
  return null;
}

function tokenState() {
  if (state.token) return { configured: true, source: 'settings', file: '' };
  if (process.env.ACCIO_GATEWAY_TOKEN) return { configured: true, source: 'env', file: '' };
  const list = localCredentials();
  if (workingToken) return { configured: true, source: 'local', file: workingToken.file };
  if (list.length) return { configured: true, source: 'local', file: list[0].file };
  return { configured: false, source: 'none', file: '' };
}

function gatewayBase() {
  return String(state.gatewayUrl || '').replace(/\/+$/, '');
}

async function gwFetch(pathname, options = {}, retried) {
  const local = localCredentials()[0];
  if (!state.customUrl && local && local.url) state.gatewayUrl = local.url;
  const auth = await resolveAuth();
  const headers = { ...(options.headers || {}) };
  if (auth) headers.Authorization = basicHeader(auth);
  const res = await fetch(gatewayBase() + pathname, {
    ...options,
    headers,
    signal: AbortSignal.timeout(options.timeoutMs || 12000),
  });
  // 本机口令可能在 Accio 重启后换掉了：清缓存重试一次
  if (res.status === 401 && !retried && auth && auth.source === 'local') {
    workingToken = null;
    detected = { at: 0, list: [] };
    return gwFetch(pathname, options, true);
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text.slice(0, 800) };
  }
  return { ok: res.ok, status: res.status, data };
}

async function probe() {
  if (!tokenState().configured) {
    state.lastProbe = {
      configured: false,
      reachable: false,
      tools: 0,
      error: '本机没找到 Accio 口令：确认 Accio Work 已安装并登录运行过，或在上面手动粘贴',
    };
    return state.lastProbe;
  }
  try {
    const health = await gwFetch('/health', { timeoutMs: 5000 });
    const tools = await gwFetch('/mcp/proxy/tools', { timeoutMs: 20000 });
    const total = tools.ok && tools.data && tools.data.data ? tools.data.data.total : 0;
    state.lastProbe = {
      configured: true,
      reachable: health.ok || tools.ok,
      appVersion: (health.data && health.data.appVersion) || '',
      tools: Number(total) || 0,
      error: tools.ok
        ? ''
        : health.status === 401
          ? '网关口令被拒绝（Accio 可能刚重启，点「自动读取本机口令」重试）'
          : (tools.data && (tools.data.message || tools.data.error)) || `HTTP ${tools.status}`,
    };
  } catch (error) {
    state.lastProbe = {
      configured: true,
      reachable: false,
      tools: 0,
      error: String((error && error.message) || error),
    };
  }
  return state.lastProbe;
}

/* ---------------- 推理能力探测 ----------------
 *
 * 言界的对话与「检查单据」默认走 Accio 通道，但必须先确认这个网关
 * 到底有没有推理能力，而不是假设它有。实测（Accio 0.40.1）：
 *   POST /v1/chat/completions → 404 Route not found
 *   POST /chat                → 200，但把入参原样回显（echo）
 * 所以这里做两层判定：先试 OpenAI 兼容路由，再试 /chat 并比对是否回显。
 * 结果只说明「有没有」，不做任何伪造。
 */
let inferenceCache = { at: 0, value: null };

async function inferenceProbe(force) {
  const now = Date.now();
  if (!force && inferenceCache.value && now - inferenceCache.at < 60000) return inferenceCache.value;

  const marker = 'yj-probe-' + now;
  let openaiDetail = '';
  try {
    const openai = await gwFetch('/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: marker }], max_tokens: 8 }),
      timeoutMs: 8000,
    });
    if (openai.ok && openai.data && (openai.data.choices || openai.data.message)) {
      inferenceCache = { at: now, value: { available: true, route: '/v1/chat/completions', reason: '' } };
      return inferenceCache.value;
    }
    openaiDetail = openai.status === 404 ? '/v1/chat/completions 不存在' : `HTTP ${openai.status}`;
  } catch (error) {
    openaiDetail = String((error && error.message) || error);
  }

  try {
    const chat = await gwFetch('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: marker }),
      timeoutMs: 8000,
    });
    const reply = chat.ok && chat.data && typeof chat.data.message === 'string' ? chat.data.message : '';
    if (reply && reply.trim() && reply.trim() !== marker) {
      inferenceCache = { at: now, value: { available: true, route: '/chat', reason: '' } };
      return inferenceCache.value;
    }
    inferenceCache = {
      at: now,
      value: {
        available: false,
        route: '',
        reason: chat.ok
          ? `/chat 是回显接口（原样返回发送内容），没有推理能力；${openaiDetail}`
          : `推理路由不可用：${openaiDetail}`,
      },
    };
    return inferenceCache.value;
  } catch (error) {
    inferenceCache = {
      at: now,
      value: { available: false, route: '', reason: `连接网关失败：${String((error && error.message) || error)}` },
    };
    return inferenceCache.value;
  }
}

/* 有推理路由时按它对话；没有就明确返回不可用，不编答案 */
async function chat(messages) {
  const probe = await inferenceProbe();
  if (!probe.available) return { ok: false, reason: probe.reason };
  const lastUser = [...(messages || [])].reverse().find((m) => m.role === 'user');
  const system = (messages || []).find((m) => m.role === 'system');
  if (!lastUser) return { ok: false, reason: '没有用户消息' };

  if (probe.route === '/v1/chat/completions') {
    const out = await gwFetch('/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'auto', messages, temperature: 0.4 }),
      timeoutMs: 120000,
    });
    if (!out.ok) return { ok: false, reason: `网关返回 HTTP ${out.status}` };
    const text =
      out.data?.choices?.[0]?.message?.content || out.data?.message || out.data?.data?.message || '';
    return String(text).trim() ? { ok: true, text: String(text).trim(), route: probe.route } : { ok: false, reason: '网关返回空内容' };
  }

  const prompt = [system ? system.content : '', lastUser.content].filter(Boolean).join('\n\n');
  const out = await gwFetch('/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: prompt }),
    timeoutMs: 120000,
  });
  if (!out.ok) return { ok: false, reason: `网关返回 HTTP ${out.status}` };
  const text = typeof out.data?.message === 'string' ? out.data.message : '';
  return text.trim() ? { ok: true, text: text.trim(), route: probe.route } : { ok: false, reason: '网关返回空内容' };
}

/* ---------------- HTTP 服务 ---------------- */

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  // Chromium 私有网络访问（PNA）：扩展从公网/安全上下文请求 127.0.0.1 必须显式允许
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  cors(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        req.destroy();
        reject(new Error('body_too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('bad_json'));
      }
    });
    req.on('error', reject);
  });
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const route = url.pathname;

  if (req.method === 'OPTIONS') {
    cors(res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' && route === '/health') {
    const last = state.lastProbe || (state.token ? await probe() : { configured: false, reachable: false, tools: 0 });
    json(res, 200, {
      ok: true,
      bridge: '1.0.0',
      app: 'YanJie Desk',
      port: state.actualPort,
      gateway: {
        url: gatewayBase(),
        configured: tokenState().configured,
        tokenSource: tokenState().source,
        reachable: !!last.reachable,
        tools: last.tools || 0,
        appVersion: last.appVersion || '',
        error: last.error || '',
      },
    });
    return;
  }

  if (req.method === 'GET' && route === '/v1/tools') {
    if (!tokenState().configured) return json(res, 401, { ok: false, reason: 'NO_TOKEN' });
    const keyword = url.searchParams.get('keyword') || '';
    const qs = keyword ? `?keyword=${encodeURIComponent(keyword)}` : '';
    const out = await gwFetch('/mcp/proxy/search' + qs, { timeoutMs: 20000 });
    if (!out.ok) return json(res, out.status, { ok: false, reason: 'GATEWAY_ERROR', detail: out.data });
    const data = (out.data && out.data.data) || {};
    return json(res, 200, {
      ok: true,
      total: data.total || 0,
      tools: Array.isArray(data.tools)
        ? data.tools.slice(0, 200).map((t) => ({ name: t.name, description: t.description || '', server: t.serverName || '' }))
        : [],
    });
  }

  if (req.method === 'POST' && route === '/v1/tool') {
    if (!tokenState().configured) return json(res, 401, { ok: false, reason: 'NO_TOKEN' });
    let body;
    try {
      body = await readBody(req);
    } catch (error) {
      return json(res, 400, { ok: false, reason: 'BAD_BODY', detail: String(error.message || error) });
    }
    const name = String(body.name || '').trim();
    if (!name) return json(res, 400, { ok: false, reason: 'MISSING_TOOL_NAME' });
    const envelope = {
      name,
      arguments: body.arguments && typeof body.arguments === 'object' ? body.arguments : {},
    };
    if (body.server) envelope.server = String(body.server);
    if (process.env.ACCIO_MCP_STORE_SELECTION_TOKEN) {
      envelope.store_selection_token = process.env.ACCIO_MCP_STORE_SELECTION_TOKEN;
    }
    const out = await gwFetch('/mcp/proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(envelope),
      timeoutMs: 90000,
    });
    return json(res, out.ok ? 200 : out.status, out.ok ? { ok: true, data: out.data } : { ok: false, reason: 'GATEWAY_ERROR', detail: out.data });
  }

  // 老实说：这条通道没有可用的 LLM 计费接口，不要伪造翻译结果
  if (req.method === 'POST' && route === '/v1/translate') {
    return json(res, 501, {
      ok: false,
      reason: 'NO_LLM_ROUTE',
      message: 'Accio 本地通道只开放 MCP 工具目录，没有按积分结算的通用 LLM 接口；请回退 Google 翻译或使用 DeepSeek Key。',
    });
  }

  json(res, 404, { ok: false, reason: 'NOT_FOUND', route });
}

function listen(port, attempt = 0) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      handler(req, res).catch((error) => json(res, 500, { ok: false, reason: 'INTERNAL', detail: String(error && error.message) }));
    });
    server.once('error', (error) => {
      if (error && error.code === 'EADDRINUSE' && attempt < MAX_PORT_TRIES) {
        listen(port + 1, attempt + 1).then(resolve);
        return;
      }
      resolve({ ok: false, error: String((error && error.message) || error) });
    });
    server.listen(port, '127.0.0.1', () => {
      state.server = server;
      state.actualPort = server.address().port;
      resolve({ ok: true, port: state.actualPort });
    });
  });
}

async function start(options = {}) {
  if (state.server) return { ok: true, port: state.actualPort, already: true };
  state.port = Number(options.port) || DEFAULT_PORT;
  if (options.gatewayUrl) state.gatewayUrl = options.gatewayUrl;
  if (typeof options.token === 'string' && options.token.trim()) {
    state.token = options.token.trim();
    state.tokenSource = 'settings';
  }
  if (process.env.ACCIO_LOCAL_GATEWAY_URL) {
    state.gatewayUrl = process.env.ACCIO_LOCAL_GATEWAY_URL;
    state.customUrl = true;
  }
  const started = await listen(state.port);
  if (started.ok && tokenState().configured) probe().catch(() => {});
  return started;
}

async function configure(patch = {}) {
  if (typeof patch.gatewayUrl === 'string' && patch.gatewayUrl.trim()) {
    state.gatewayUrl = patch.gatewayUrl.trim();
    state.customUrl = true;
  }
  if (typeof patch.token === 'string') {
    state.token = patch.token.trim();
    state.tokenSource = state.token ? 'settings' : 'auto';
  }
  state.lastProbe = null;
  const result = await probe();
  return { ok: true, port: state.actualPort, gateway: result };
}

function status() {
  return {
    running: !!state.server,
    port: state.actualPort,
    gatewayUrl: gatewayBase(),
    configured: tokenState().configured,
    tokenSource: tokenState().source,
    tokenFile: tokenState().file || (localCredentials()[0] && localCredentials()[0].file) || '',
    tokenCandidates: localCredentials().length,
    lastProbe: state.lastProbe,
  };
}

function stop() {
  if (state.server) {
    state.server.close();
    state.server = null;
  }
}

// 供 accio-chat 复用：直接拿现成的 Basic 头，避免重复扫描凭据文件
// 凭据文件里如果带 url，就以它为准（换机器时网关端口可能不是 4097）
async function gatewayEndpoint() {
  try {
    const cred = await resolveAuth();
    if (cred && cred.url && /^https?:\/\//i.test(cred.url)) return cred.url.replace(/\/+$/, '');
  } catch {
    /* 落到默认地址 */
  }
  return gatewayBase();
}

async function authHeader() {
  const cred = await resolveAuth();
  return cred ? basicHeader(cred) : '';
}

module.exports = {
  start,
  stop,
  configure,
  status,
  probe,
  inferenceProbe,
  chat,
  authHeader,
  gatewayBase,
  gatewayEndpoint,
};

