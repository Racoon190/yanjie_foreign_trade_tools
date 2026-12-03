'use strict';

/*
 * 自动登记「言界」MCP 服务到本机 Accio。
 *
 * 为什么需要：Accio 的自定义 MCP 服务写在
 *   %USERPROFILE%\.accio\accounts\<账号>\mcp-servers\custom.json
 * 换机器、换账号、或者重装 Accio 后这份配置就没了，之前得手工跑一次
 * `accio-mcp-cli server add`。这里改成启动时自己检查、缺了就补、路径变了就更新。
 *
 * 只碰 `servers.yanjie` 这一个键，写之前先备份 custom.json。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SERVER_NAME = 'yanjie';

function accountConfigs() {
  const root = path.join(os.homedir(), '.accio', 'accounts');
  if (!fs.existsSync(root)) return [];
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(root, entry.name, 'mcp-servers', 'custom.json');
    if (!fs.existsSync(file)) continue;
    let mtime = 0;
    try {
      mtime = fs.statSync(file).mtimeMs;
    } catch {
      /* 忽略 */
    }
    out.push({ file, account: entry.name, mtime });
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

function readConfig(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    /* 落到空对象 */
  }
  return { servers: {} };
}

/**
 * 保证 servers.yanjie 存在且指向当前脚本。
 * @param {object} input {scriptPath, command, args}
 * @returns {{ok:boolean, changed:boolean, file?:string, reason?:string, entry?:object}}
 */
function stillValid(entry) {
  const slots = [].concat(entry.command || [], entry.args || []);
  if (!slots.length) return false;
  return slots.every((item) => {
    if (!item || typeof item !== 'string') return false;
    if (!/[\\/]/.test(item)) return true; // 裸命令名（node）交给 PATH，不算失效
    try {
      return fs.existsSync(item);
    } catch {
      return false;
    }
  });
}

function ensure(input = {}) {
  const scriptPath = input.scriptPath;
  if (!scriptPath) return { ok: false, changed: false, reason: '缺少脚本路径' };
  const configs = accountConfigs();
  if (!configs.length) return { ok: false, changed: false, reason: '没找到 Accio 的 mcp-servers/custom.json（Accio 是否装过？）' };

  const { file } = configs[0];
  const data = readConfig(file);
  if (!data.servers || typeof data.servers !== 'object') data.servers = {};

  const desired = {
    type: 'local',
    enabled: true,
    timeout: 120000,
    register_mode: 'gateway',
    command: [input.command || 'node'],
    args: [scriptPath],
    environment: input.environment || {},
    transport: 'streamable-http',
  };

  const current = data.servers[SERVER_NAME];

  // 便携版每次解压到临时目录、冒烟跑在 dist\win-unpacked 下：这些路径下次就没了。
  // 已有登记若本身指向仍然存在的文件，就别用临时路径覆盖它。
  if (input.ephemeral && current && stillValid(current)) {
    return {
      ok: true,
      changed: false,
      file,
      reason: '当前运行在临时/构建目录，保留已有登记',
      entry: current,
    };
  }

  const same =
    current &&
    JSON.stringify(current.command) === JSON.stringify(desired.command) &&
    JSON.stringify(current.args) === JSON.stringify(desired.args);
  if (same) return { ok: true, changed: false, file, entry: current };

  try {
    fs.copyFileSync(file, `${file}.yanjie-bak`);
  } catch {
    /* 备份失败不影响主流程 */
  }
  data.servers[SERVER_NAME] = desired;
  try {
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  } catch (error) {
    return { ok: false, changed: false, file, reason: String((error && error.message) || error) };
  }
  return { ok: true, changed: true, file, entry: desired };
}

function status() {
  const configs = accountConfigs();
  if (!configs.length) return { registered: false, file: '' };
  const { file } = configs[0];
  const data = readConfig(file);
  const entry = data.servers && data.servers[SERVER_NAME];
  return { registered: Boolean(entry), file, entry: entry || null };
}

module.exports = { ensure, status, SERVER_NAME };
