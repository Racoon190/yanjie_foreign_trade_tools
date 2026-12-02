import io

p = 'electron/accio-bridge.js'
s = io.open(p, encoding='utf-8').read()


def rep(old, new, label):
    global s
    if old not in s:
        raise SystemExit('missing: ' + label)
    s = s.replace(old, new, 1)


rep("""const http = require('http');
const fs = require('fs');""",
    """const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');""",
    'requires')

rep("""const state = {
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
}""",
    """const state = {
  gatewayUrl: 'http://127.0.0.1:4097',
  token: '',
  tokenSource: 'auto',
  port: DEFAULT_PORT,
  actualPort: null,
  server: null,
  lastProbe: null,
};

/* 口令从哪来：Accio 桌面端每次启动会把网关口令写进
 *   %USERPROFILE%\\.accio\\accounts\\<账号>\\.accio\\runtime\\gateway-cli.json
 * 这里的 password 就是网关口令（Basic 用户名固定 phoenix）。
 * 所以默认不需要用户手填——留空即自动读取本机最新那份。 */
let detected = { token: '', url: '', username: 'phoenix', at: 0, file: '' };

function readGatewayCli() {
  const now = Date.now();
  if (detected.at && now - detected.at < 15000) return detected;
  let best = null;
  try {
    const root = path.join(os.homedir(), '.accio', 'accounts');
    for (const account of fs.readdirSync(root)) {
      const file = path.join(root, account, '.accio', 'runtime', 'gateway-cli.json');
      try {
        const stat = fs.statSync(file);
        if (!best || stat.mtimeMs > best.mtimeMs) best = { file, mtimeMs: stat.mtimeMs };
      } catch {
        /* 这个账号没有运行时文件 */
      }
    }
  } catch {
    /* 没装 Accio 或路径不同 */
  }
  const result = { token: '', url: '', username: 'phoenix', at: now, file: best ? best.file : '' };
  if (best) {
    try {
      const raw = JSON.parse(fs.readFileSync(best.file, 'utf8'));
      result.token = String(raw.password || raw.token || '');
      result.url = String(raw.url || '');
      result.username = String(raw.username || 'phoenix');
    } catch {
      /* 文件正在被写，下次再读 */
    }
  }
  detected = result;
  return detected;
}

/* 手动填的优先，其次环境变量，最后自动读本机 */
function effectiveToken() {
  if (state.token) return { token: state.token, source: state.tokenSource };
  if (process.env.ACCIO_GATEWAY_TOKEN) return { token: process.env.ACCIO_GATEWAY_TOKEN, source: 'env' };
  const local = readGatewayCli();
  if (local.token) return { token: local.token, source: 'local' };
  return { token: '', source: 'none' };
}

function authHeader() {
  const effective = effectiveToken();
  if (!effective.token) return {};
  const user = readGatewayCli().username || 'phoenix';
  return { Authorization: 'Basic ' + Buffer.from(user + ':' + effective.token).toString('base64') };
}""",
    'state+auth')

rep("""async function gwFetch(pathname, options = {}) {
  const res = await fetch(gatewayBase() + pathname, {""",
    """async function gwFetch(pathname, options = {}) {
  const local = readGatewayCli();
  if (!state.customUrl && local.url) state.gatewayUrl = local.url;
  const res = await fetch(gatewayBase() + pathname, {""",
    'gwFetch url')

rep("""  gatewayUrl: 'http://127.0.0.1:4097',
  token: '',""",
    """  gatewayUrl: 'http://127.0.0.1:4097',
  customUrl: false,
  token: '',""",
    'customUrl flag')

s = s.replace("    state.gatewayUrl = patch.gatewayUrl.trim();",
              "    state.gatewayUrl = patch.gatewayUrl.trim();\n    state.customUrl = true;")
s = s.replace("  if (process.env.ACCIO_LOCAL_GATEWAY_URL) state.gatewayUrl = process.env.ACCIO_LOCAL_GATEWAY_URL;",
              "  if (process.env.ACCIO_LOCAL_GATEWAY_URL) {\n    state.gatewayUrl = process.env.ACCIO_LOCAL_GATEWAY_URL;\n    state.customUrl = true;\n  }")

rep("""  if (typeof options.token === 'string') state.token = options.token.trim();
  if (!state.token && process.env.ACCIO_GATEWAY_TOKEN) state.token = process.env.ACCIO_GATEWAY_TOKEN;""",
    """  if (typeof options.token === 'string' && options.token.trim()) {
    state.token = options.token.trim();
    state.tokenSource = 'settings';
  }""",
    'start token')

rep("""  if (typeof patch.token === 'string') {
    state.token = patch.token.trim();
  }""",
    """  if (typeof patch.token === 'string') {
    state.token = patch.token.trim();
    state.tokenSource = state.token ? 'settings' : 'auto';
  }""",
    'configure token')

# probe / handler 里的 token 判断
s = s.replace("  if (!state.token) {\n    state.lastProbe = { configured: false, reachable: false, tools: 0, error: '未填写 Accio 访问口令' };",
              "  if (!effectiveToken().token) {\n    state.lastProbe = { configured: false, reachable: false, tools: 0, error: '没有可用的 Accio 口令（本机未找到 gateway-cli.json，也没手填）' };")
s = s.replace("      const last = state.lastProbe || (state.token ? await probe() : { configured: false, reachable: false, tools: 0 });",
              "      const last = state.lastProbe || (effectiveToken().token ? await probe() : { configured: false, reachable: false, tools: 0 });")
s = s.replace("        configured: !!state.token,", "        configured: !!effectiveToken().token,\n        tokenSource: effectiveToken().source,")
s = s.replace("    if (!state.token) return json(res, 401, { ok: false, reason: 'NO_TOKEN' });",
              "    if (!effectiveToken().token) return json(res, 401, { ok: false, reason: 'NO_TOKEN' });")

rep("""    gatewayUrl: gatewayBase(),
    configured: !!state.token,
    lastProbe: state.lastProbe,""",
    """    gatewayUrl: gatewayBase(),
    configured: !!effectiveToken().token,
    tokenSource: effectiveToken().source,
    tokenFile: detected.file || readGatewayCli().file,
    lastProbe: state.lastProbe,""",
    'status')

rep("  if (started.ok && state.token) probe().catch(() => {});",
    "  if (started.ok && effectiveToken().token) probe().catch(() => {});",
    'start probe')

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
