'use strict';

/*
 * 外部数据层：落盘缓存。
 *
 * 为什么不放内存：/api/ports 单次 2.8MB、裁剪后仍有 ~200KB，四个消费方同时读会白占；
 * 而第三方站点的数据并不需要秒级新鲜。落盘后重启即命中，也不再重复消耗对方带宽。
 *
 * 文件名 = <url 的 sha1 前 16 位>@<YYYYMMDD>.json
 *   —— 满足"按 URL + 日期分文件"，同时靠 TTL 判定新鲜度（HS 30 天、ports 24 小时）。
 *   读的时候取该 URL 最新的、仍在 TTL 内的那一份；全部过期则回退"最新的一份"并标 stale，
 *   这样断网时界面还能显示上次的数据，而不是一片空白。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEMA_VERSION = 1;

function hashKey(url) {
  return crypto.createHash('sha1').update(String(url)).digest('hex').slice(0, 16);
}

function dayBucket(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

function createCache(options = {}) {
  const dir = options.dir;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  let listing = null;
  let listingAt = 0;
  const LISTING_TTL_MS = 5000;

  function ensureDir() {
    if (!dir) return false;
    try {
      fs.mkdirSync(dir, { recursive: true });
      return true;
    } catch {
      return false;
    }
  }

  function list() {
    const t = now();
    if (listing && t - listingAt < LISTING_TTL_MS) return listing;
    listing = [];
    try {
      if (dir && fs.existsSync(dir)) listing = fs.readdirSync(dir);
    } catch {
      listing = [];
    }
    listingAt = t;
    return listing;
  }

  function invalidate() {
    listing = null;
  }

  function filesFor(url) {
    const prefix = `${hashKey(url)}@`;
    return list()
      .filter((name) => name.startsWith(prefix) && name.endsWith('.json'))
      .map((name) => {
        const bucket = name.slice(prefix.length, name.length - '.json'.length);
        return { name, bucket, file: path.join(dir, name) };
      })
      .sort((a, b) => (a.bucket < b.bucket ? 1 : a.bucket > b.bucket ? -1 : 0));
  }

  function readFile(file) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!raw || raw.v !== SCHEMA_VERSION) return null;
      return raw;
    } catch {
      return null;
    }
  }

  /**
   * @param {string} url
   * @param {number} ttlMs
   * @returns {{hit:boolean, data:any, fetchedAt:number, ageMs:number, stale:boolean, reason?:string}}
   */
  function read(url, ttlMs) {
    if (!dir) return { hit: false, data: null, fetchedAt: 0, ageMs: 0, stale: false, reason: 'NO_DIR' };
    const files = filesFor(url);
    if (!files.length) return { hit: false, data: null, fetchedAt: 0, ageMs: 0, stale: false, reason: 'MISS' };
    const t = now();
    let newest = null;
    for (const item of files) {
      const raw = readFile(item.file);
      if (!raw) continue;
      const fetchedAt = Number(raw.fetchedAt) || 0;
      const ageMs = Math.max(0, t - fetchedAt);
      const entry = { data: raw.data, fetchedAt, ageMs, file: item.file };
      if (!newest || fetchedAt > newest.fetchedAt) newest = entry;
      if (ttlMs > 0 && ageMs <= ttlMs) {
        return { hit: true, data: raw.data, fetchedAt, ageMs, stale: false };
      }
    }
    if (newest) {
      return { hit: false, data: newest.data, fetchedAt: newest.fetchedAt, ageMs: newest.ageMs, stale: true, reason: 'EXPIRED' };
    }
    return { hit: false, data: null, fetchedAt: 0, ageMs: 0, stale: false, reason: 'UNREADABLE' };
  }

  function write(url, data, meta = {}) {
    if (!ensureDir()) return { ok: false, reason: 'NO_DIR' };
    const t = now();
    const name = `${hashKey(url)}@${dayBucket(t)}.json`;
    const file = path.join(dir, name);
    const payload = {
      v: SCHEMA_VERSION,
      url,
      fetchedAt: t,
      bucket: dayBucket(t),
      meta: meta && typeof meta === 'object' ? meta : {},
      data,
    };
    const tmp = `${file}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(payload));
      fs.renameSync(tmp, file);
      invalidate();
      return { ok: true, file, bytes: Buffer.byteLength(JSON.stringify(payload)) };
    } catch (error) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        /* 临时文件清不掉不影响主流程 */
      }
      return { ok: false, reason: error && error.code ? String(error.code) : 'WRITE_FAIL' };
    }
  }

  /** 只保留最近 maxFiles 个文件，防止目录无限膨胀。 */
  function prune(maxFiles = 60) {
    if (!dir) return { ok: false, removed: 0 };
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
    } catch {
      return { ok: false, removed: 0 };
    }
    if (names.length <= maxFiles) return { ok: true, removed: 0 };
    const withTime = names.map((n) => {
      let mtime = 0;
      try {
        mtime = fs.statSync(path.join(dir, n)).mtimeMs;
      } catch {
        mtime = 0;
      }
      return { n, mtime };
    });
    withTime.sort((a, b) => b.mtime - a.mtime);
    let removed = 0;
    for (const item of withTime.slice(maxFiles)) {
      try {
        fs.unlinkSync(path.join(dir, item.n));
        removed += 1;
      } catch {
        /* 占用中则留到下次 */
      }
    }
    invalidate();
    return { ok: true, removed };
  }

  return { read, write, prune, dir: () => dir, hashKey, filesFor };
}

module.exports = { createCache, hashKey, dayBucket, SCHEMA_VERSION };
