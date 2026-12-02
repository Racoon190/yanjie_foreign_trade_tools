import io

p = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/electron/accio-bridge.js'
s = io.open(p, encoding='utf-8').read()

start = s.find("/* 口令从哪来：Accio 桌面端每次启动会把网关口令写进")
end = s.find("async function probe() {")
if start < 0 or end < 0:
    raise SystemExit('markers missing')

new_block = '''/* 口令从哪来：Accio 桌面端每次启动会把网关口令写在自己账号目录下
 *   %USERPROFILE%\\.accio\\accounts\\<账号>\\.accio\\runtime\\gateway-cli.json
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
  return String(state.gatewayUrl || '').replace(/\\/+$/, '');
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

'''

s = s[:start] + new_block + s[end:]

# probe 里的口令前置判断换成候选判断
s = s.replace("""async function probe() {
  if (!effectiveToken().token) {
    state.lastProbe = { configured: false, reachable: false, tools: 0, error: '没有可用的 Accio 口令（本机未找到 gateway-cli.json，也没手填）' };
    return state.lastProbe;
  }""",
"""async function probe() {
  if (!tokenState().configured) {
    state.lastProbe = {
      configured: false,
      reachable: false,
      tools: 0,
      error: '本机没找到 Accio 口令：确认 Accio Work 已安装并登录运行过，或在上面手动粘贴',
    };
    return state.lastProbe;
  }""")

s = s.replace("    configured: true,\n      reachable: health.ok || tools.ok,",
              "    configured: true,\n      reachable: health.ok || tools.ok,")

s = s.replace("      error: tools.ok ? '' : (tools.data && (tools.data.message || tools.data.error)) || `HTTP ${tools.status}`,",
              "      error: tools.ok\n        ? ''\n        : health.status === 401\n          ? '网关口令被拒绝（Accio 可能刚重启，点「自动读取本机口令」重试）'\n          : (tools.data && (tools.data.message || tools.data.error)) || `HTTP ${tools.status}`,")

# 其余 effectiveToken 用法
s = s.replace("  if (started.ok && effectiveToken().token) probe().catch(() => {});",
              "  if (started.ok && tokenState().configured) probe().catch(() => {});")
s = s.replace("        configured: !!effectiveToken().token,\n        tokenSource: effectiveToken().source,",
              "        configured: tokenState().configured,\n        tokenSource: tokenState().source,")
s = s.replace("    if (!effectiveToken().token) return json(res, 401, { ok: false, reason: 'NO_TOKEN' });",
              "    if (!tokenState().configured) return json(res, 401, { ok: false, reason: 'NO_TOKEN' });")
s = s.replace("""    configured: !!effectiveToken().token,
    tokenSource: effectiveToken().source,
    tokenFile: detected.file || readGatewayCli().file,""",
"""    configured: tokenState().configured,
    tokenSource: tokenState().source,
    tokenFile: tokenState().file || (localCredentials()[0] && localCredentials()[0].file) || '',
    tokenCandidates: localCredentials().length,""")

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok', s.count('effectiveToken'), s.count('readGatewayCli'))
