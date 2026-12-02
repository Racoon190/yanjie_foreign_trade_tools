'use strict';

/*
 * 把 Chrome 扩展装进内置浏览器的会话里。
 *
 * 加载顺序：
 *   1. 随包分发的 <resources>/extensions（开发时为仓库根目录 extensions/）
 *   2. 用户目录 <userData>/extensions —— 想临时加插件，把解包目录丢进来即可
 *
 * 扩展挂在 persist:yanjie 会话上，所以 Facebook / LinkedIn / WhatsApp 三个页签
 * 共用同一份扩展实例与登录态。加载失败只记录，不影响应用启动。
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

function extensionRoots() {
  const roots = [];
  roots.push(app.isPackaged ? path.join(process.resourcesPath, 'extensions') : path.join(__dirname, '..', 'extensions'));
  roots.push(path.join(app.getPath('userData'), 'extensions'));
  const custom = (process.env.YANJIE_EXTENSION_DIR || '')
    .split(path.delimiter)
    .map((item) => item.trim())
    .filter(Boolean);
  roots.unshift(...custom);
  const seen = new Set();
  return roots.filter((root) => {
    if (!root || seen.has(root)) return false;
    seen.add(root);
    return true;
  });
}

async function loadExtensions(ses) {
  const loaded = [];
  const failed = [];
  const skipped = [];
  const roots = extensionRoots();
  const loadedIds = new Set();

  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = path.join(root, entry.name);
      if (!fs.existsSync(path.join(dir, 'manifest.json'))) continue;
      try {
        const extension = await ses.loadExtension(dir, { allowFileAccess: true });
        if (loadedIds.has(extension.id)) {
          skipped.push({ name: extension.name, dir, reason: 'duplicate' });
          continue;
        }
        loadedIds.add(extension.id);
        loaded.push({
          id: extension.id,
          name: extension.name,
          version: extension.version,
          directory: dir,
        });
      } catch (error) {
        failed.push({ directory: dir, message: error && error.message });
      }
    }
  }

  return { loaded, failed, skipped, roots };
}

module.exports = { loadExtensions, extensionRoots };
