'use strict';

/*
 * 言界 ⇄ Accio Work 本地通道
 *
 * Accio Work 桌面端在 127.0.0.1:4097 起了 gateway，用 Basic(phoenix:<gatewayToken>)
 * 鉴权后可以：
 *   GET  /mcp/proxy/tools          —— 工具目录（实测 1450 个）
 *   GET  /mcp/proxy/search?keyword —— 按关键词找工具
 *   POST /mcp/proxy                —— 调用工具 {name, arguments}
 * 本模块把这套能力包装成一个只绑回环地址的小 HTTP 服务，供页签里的浏览器扩展
 * （猫头鹰实时翻译 / 小满助手等）调用。
 *
 * 必须说清的事实：这套通道开放的是「MCP 工具」，不是「模型推理」。
 * Accio 没有对外提供可用积分结算的通用 LLM 接口，因此 /v1/translate 会明确
 * 返回 501 NO_LLM_ROUTE，由调用方回退到 Google 翻译，而不是假装翻译成功。
 */

const http = require('http');
const fs = require('fs');

const DEFAULT_PORT = 47821;
const MAX_PORT_TRIES = 6;

// 猫头鹰扩展的设置：言界设置页写，扩展轮询读取，避免再开独立窗口
const OWL_KEYS = ['enabled', 'autoIncoming', 'incomingTarget', 'outgoingTarget', 'engine', 'bridgeUrl', 'showOriginal', 'showLocalTime', 'outgoingAuto', 'clearAt'];
const OWL_DEFAULTS = {
  enabled: true,
  autoIncoming: true,
  incomingTarget: 'zh-CN',
  outgoingTarget: 'en',
  engine: 'google',
  bridgeUrl: 'http://127.0.0.1:47821',
  showOriginal: true,
  showLocalTime: true,
  outgoingAuto: true,
};
let owlSettings = { ...OWL_DEFAULTS };
let owlFile = null;

const state = {
  gatewayUrl: 'http://127.0.0.1:4097',
  token: '',
  port: DEFAULT_PORT,
  actualPort: null,
  server: null,
  lastProbe: null,
};

function authHeader() {
  if (!state.token) return {};
  return { Authorization: 'Basic ' + Buffer.from('phoenix:' + state.token).toString('base64') };
}

function gatewayBase() {
  return String(state.gatewayUrl || '').replace(/\/+$/, '');
}

function setOwlFile(filePath) {
  owlFile = filePath;
  try {
    if (fs.existsSync(filePath)) {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      for (const key of OWL_KEYS) {
        if (raw && raw[key] !== undefined) owlSettings[key] = raw[key];
      }
    }
  } catch {
    /* 读不到就用默认值 */
  }
}

function getOwlSettings() {
  return { ...owlSettings };
}

function setOwlSettings(patch) {
  for (const key of OWL_KEYS) {
    if (patch && patch[key] !== undefined) owlSettings[key] = patch[key];
  }
  try {
    if (owlFile) fs.writeFileSync(owlFile, JSON.stringify(owlSettings, null, 2), 'utf8');
  } catch {
    /* 落盘失败不影响本次生效 */
  }
  return { ...owlSettings };
}

async function gwFetch(pathname, options = {}) {
  const res = await fetch(gatewayBase() + pathname, {
    ...options,
    headers: { ...(options.headers || {}), ...authHeader() },
    signal: AbortSignal.timeout(options.timeoutMs || 12000),
  });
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
  if (!state.token) {
    state.lastProbe = { configured: false, reachable: false, tools: 0, error: '未填写 Accio 访问口令' };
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
      error: tools.ok ? '' : (tools.data && (tools.data.message || tools.data.error)) || `HTTP ${tools.status}`,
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

  if (route === '/v1/owl/settings') {
    if (req.method === 'GET') {
      json(res, 200, { ok: true, settings: getOwlSettings() });
      return;
    }
    if (req.method === 'POST' || req.method === 'PUT') {
      let body;
      try {
        body = await readBody(req);
      } catch (error) {
        json(res, 400, { ok: false, reason: 'BAD_BODY' });
        return;
      }
      json(res, 200, { ok: true, settings: setOwlSettings(body || {}) });
      return;
    }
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
        configured: !!state.token,
        reachable: !!last.reachable,
        tools: last.tools || 0,
        appVersion: last.appVersion || '',
        error: last.error || '',
      },
    });
    return;
  }

  if (req.method === 'GET' && route === '/v1/tools') {
    if (!state.token) return json(res, 401, { ok: false, reason: 'NO_TOKEN' });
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
    if (!state.token) return json(res, 401, { ok: false, reason: 'NO_TOKEN' });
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
  if (typeof options.token === 'string') state.token = options.token.trim();
  if (!state.token && process.env.ACCIO_GATEWAY_TOKEN) state.token = process.env.ACCIO_GATEWAY_TOKEN;
  if (process.env.ACCIO_LOCAL_GATEWAY_URL) state.gatewayUrl = process.env.ACCIO_LOCAL_GATEWAY_URL;
  const started = await listen(state.port);
  if (started.ok && state.token) probe().catch(() => {});
  return started;
}

async function configure(patch = {}) {
  if (typeof patch.gatewayUrl === 'string' && patch.gatewayUrl.trim()) {
    state.gatewayUrl = patch.gatewayUrl.trim();
  }
  if (typeof patch.token === 'string') {
    state.token = patch.token.trim();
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
    configured: !!state.token,
    lastProbe: state.lastProbe,
  };
}

function stop() {
  if (state.server) {
    state.server.close();
    state.server = null;
  }
}

module.exports = { start, stop, configure, status, probe, getOwlSettings, setOwlSettings, setOwlFile };
