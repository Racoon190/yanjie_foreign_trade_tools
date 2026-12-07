'use strict';

/*
 * 自由文本翻译通道（主进程）。
 *
 * 顺序是硬性的，别调换：
 *   ① 磁盘缓存命中（确定性、零成本、零网络）
 *   ② DeepSeek（用户已在设置里配好的 key；国内可达）
 *   ③ 免费 Google 端点 → ④ MyMemory（国外可用，国内多半不通，仅作兜底）
 *   ⑤ 全失败 → 返回 null，渲染层保留原文并继续计「N 处未翻译」
 *
 * 为什么要有 ②：2026-12-07 之前的实现只有 ③④，在国内基本取不到译文，
 * 于是中文备注在英文预览里原样出现、右上角永远挂着「4 处未翻译」。
 * 不是没接线，是**接的那条线在国内不通**。
 *
 * 边界（不许越）：
 *   - 渲染进程不直连外网，key 不上页面，全部走 IPC 到这里；
 *   - 单条片段有字符上限与超时，避免一次输入把额度烧光；
 *   - 缓存落 userData（按 文本+目标语言 的哈希），**不塞 localStorage**。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/* 单条上限：一句话备注/规格足够；再长的交给人工，不烧额度 */
const MAX_CHARS = 500;
/* 单次请求超时：到点就放弃，宁可回退原文也不长时间挂住预览 */
const TIMEOUT_MS = 15000;
const CACHE_VERSION = 1;

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/;

let cacheDir = '';
let getDeepseek = () => ({ baseUrl: '', model: '', apiKey: '' });
let netFetch = null;

/* 内存层只做加速，权威副本在磁盘 */
const mem = new Map();
/* 统计：给断言与排障用，不参与业务 */
const stats = { requests: 0, diskHit: 0, deepseek: 0, google: 0, mymemory: 0, failed: 0, skipped: 0 };

/** 由 main.js 在 app ready 后调用一次 */
function configureTranslation(options = {}) {
  cacheDir = options.cacheDir || '';
  if (typeof options.getDeepseek === 'function') getDeepseek = options.getDeepseek;
  if (typeof options.fetch === 'function') netFetch = options.fetch;
  if (cacheDir) {
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
    } catch {
      /* 建不出目录就退化为纯内存缓存，不影响功能 */
    }
  }
  return { ok: true, cacheDir };
}

function hashKey(source, target) {
  return crypto.createHash('sha1').update(`${target}\u0000${source}`, 'utf8').digest('hex').slice(0, 20);
}

function cachePath(source, target) {
  if (!cacheDir) return '';
  return path.join(cacheDir, `${hashKey(source, target)}.json`);
}

function readCache(source, target) {
  const key = hashKey(source, target);
  if (mem.has(key)) return mem.get(key);
  const file = cachePath(source, target);
  if (!file) return null;
  try {
    const row = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!row || row.v !== CACHE_VERSION || typeof row.text !== 'string' || !row.text) return null;
    mem.set(key, row);
    return row;
  } catch {
    return null;
  }
}

function writeCache(source, target, text, provider) {
  const key = hashKey(source, target);
  const row = { v: CACHE_VERSION, source, target, text, provider, at: new Date().toISOString() };
  mem.set(key, row);
  const file = cachePath(source, target);
  if (!file) return;
  try {
    fs.writeFileSync(file, JSON.stringify(row), 'utf8');
  } catch {
    /* 写不进去只影响下次是否重翻，不影响本次结果 */
  }
}

function fetchImpl() {
  if (netFetch) return netFetch;
  // eslint-disable-next-line global-require
  return require('electron').net.fetch;
}

/* ---------------- 各通道 ---------------- */

async function withTimeout(promise, label) {
  let timer = null;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时`)), TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * DeepSeek：用户设置里的 key。只把待译片段发出去，不发整份单据。
 * temperature 0，要求「只输出译文」，避免模型加解释。
 */
async function deepseekTranslate(source, target) {
  const conf = getDeepseek() || {};
  const apiKey = String(conf.apiKey || '');
  if (!apiKey) return null;
  const baseUrl = String(conf.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
  const model = String(conf.model || 'deepseek-chat');
  const langName = target === 'en' ? 'English' : target;

  const body = {
    model,
    temperature: 0,
    stream: false,
    messages: [
      {
        role: 'system',
        content:
          `你是外贸单据翻译。把用户给出的中文片段译成${langName}。` +
          '要求：只输出译文本身，不加引号、不加解释、不保留中文；' +
          '专业术语按国际贸易惯例（Incoterms、单证用语）处理；' +
          '货品型号、品牌、港口英文名保持原样不译。',
      },
      { role: 'user', content: source },
    ],
  };

  const response = await withTimeout(
    fetchImpl()(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    }),
    'deepseek'
  );
  if (!response.ok) throw new Error(`deepseek HTTP ${response.status}`);
  const data = await response.json();
  const text = data && data.choices && data.choices[0] && data.choices[0].message
    ? String(data.choices[0].message.content || '')
    : '';
  return text.trim();
}

async function googleTranslate(source, target) {
  const params = new URLSearchParams({ client: 'gtx', sl: 'auto', tl: target, dt: 't', q: source });
  const response = await withTimeout(
    fetchImpl()(`https://translate.googleapis.com/translate_a/single?${params.toString()}`, {
      method: 'GET',
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
        accept: 'application/json,text/plain,*/*',
      },
    }),
    'google'
  );
  if (!response.ok) throw new Error(`google HTTP ${response.status}`);
  const data = await response.json();
  const segments = Array.isArray(data && data[0]) ? data[0] : [];
  return segments
    .filter((segment) => Array.isArray(segment) && typeof segment[0] === 'string')
    .map((segment) => segment[0])
    .join('')
    .trim();
}

async function myMemoryTranslate(source, target) {
  /* #124：语言对原来写成 `target === 'en' ? 'zh-CN|en' : 'en|zh-CN'`，
   * 也就是**只要目标不是英文就一律要求「英译中」**。
   * 目标 es/fr/ru/ar 时它问 MyMemory 要中文，结果回来必然含 CJK，
   * 被 usable() 判掉，这一级对西/法/俄/阿**永远不可能成功**。
   * 这一段是兜底通道，平时被 Google 抢先，所以一直没人发现；
   * 一旦 Google 在国内被墙，四语就彻底没有兜底。这里按目标语言拼语言对。 */
  const langpair = target === 'zh' ? 'en|zh-CN' : `zh-CN|${target}`;
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(source)}&langpair=${encodeURIComponent(langpair)}`;
  const response = await withTimeout(fetchImpl()(url, { headers: { accept: 'application/json' } }), 'mymemory');
  if (!response.ok) throw new Error(`mymemory HTTP ${response.status}`);
  const data = await response.json();
  const value = data && data.responseData && data.responseData.translatedText;
  if (!value || /MYMEMORY WARNING/i.test(value)) throw new Error('mymemory empty');
  return String(value).trim();
}

/* 结果可用性：非空、且真的把中文消化掉了（否则等于没翻） */
function usable(text) {
  if (typeof text !== 'string') return false;
  const value = text.trim();
  if (!value) return false;
  if (CJK_RE.test(value)) return false;
  return true;
}

/**
 * 单条：缓存 → DeepSeek → Google → MyMemory。
 * 返回 { text, provider } 或 { text: null, reason }。
 */
async function translateOne(source, target) {
  const hit = readCache(source, target);
  if (hit) {
    stats.diskHit += 1;
    return { text: hit.text, provider: 'cache', origin: hit.provider || '' };
  }

  const chain = [
    ['deepseek', deepseekTranslate],
    ['google', googleTranslate],
    ['mymemory', myMemoryTranslate],
  ];
  let lastReason = '';
  for (const [name, fn] of chain) {
    try {
      const text = await fn(source, target);
      if (usable(text)) {
        stats[name] = (stats[name] || 0) + 1;
        writeCache(source, target, text, name);
        return { text, provider: name };
      }
      lastReason = `${name}: 结果为空或仍含中文`;
    } catch (error) {
      lastReason = `${name}: ${(error && error.message) || 'failed'}`;
    }
  }
  stats.failed += 1;
  return { text: null, reason: lastReason || 'all providers failed' };
}

/**
 * 批量翻译。
 * 兼容旧返回形状（translations/error/count），并补充 providers/cached/missed 供界面区分来源。
 */
async function translateTexts(texts, target = 'en') {
  const list = Array.isArray(texts)
    ? Array.from(new Set(texts.filter((text) => typeof text === 'string' && text.trim())))
    : [];
  const translations = {};
  const providers = {};
  let error = '';

  for (const raw of list) {
    const source = raw.trim();
    if (!source) continue;
    if (!CJK_RE.test(source)) {
      // 已经是目标语言：直出，不打网络
      translations[raw] = source;
      providers[raw] = 'passthrough';
      continue;
    }
    if (source.length > MAX_CHARS) {
      stats.skipped += 1;
      translations[raw] = null;
      providers[raw] = 'too-long';
      error = error || `片段过长（>${MAX_CHARS} 字），未提交翻译`;
      continue;
    }
    stats.requests += 1;
    const result = await translateOne(source, target);
    translations[raw] = result.text;
    providers[raw] = result.provider || 'fallback';
    if (!result.text) error = error || result.reason || 'translate failed';
  }

  return {
    translations,
    providers,
    error,
    count: list.length,
    cached: Object.values(providers).filter((p) => p === 'cache').length,
    missed: Object.values(translations).filter((v) => !v).length,
    stats: { ...stats },
  };
}

function translationStats() {
  return { ...stats, cacheDir };
}

module.exports = { configureTranslation, translateTexts, translationStats, MAX_CHARS };
