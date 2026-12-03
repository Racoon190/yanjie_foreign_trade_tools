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
