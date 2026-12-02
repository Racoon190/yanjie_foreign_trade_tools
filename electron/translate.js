'use strict';

/*
 * 机器翻译（免费 Google 翻译端点，无需 Key）。
 * 术语表负责常见外贸写法，术语表漏掉的中文交给这里补翻，结果按原文缓存。
 * 网络不可用时返回 null，渲染层会保留术语表结果，绝不编造译文。
 */

const { net } = require('electron');

const CACHE = new Map();
const CACHE_LIMIT = 1200;
let lastError = '';

function buildUrl(text, target) {
  const params = new URLSearchParams({
    client: 'gtx',
    sl: 'auto',
    tl: target,
    dt: 't',
    q: text,
  });
  return `https://translate.googleapis.com/translate_a/single?${params.toString()}`;
}

let lastRequestAt = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 全局最小间隔：gtx 端点连发会被限流，1.2 秒一条最稳。
async function throttle() {
  const wait = Math.max(0, 1200 - (Date.now() - lastRequestAt));
  if (wait) await sleep(wait);
  lastRequestAt = Date.now();
}

async function translateOne(text, target) {
  await throttle();
  const response = await net.fetch(buildUrl(text, target), {
    method: 'GET',
    headers: {
      'user-agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      accept: 'application/json,text/plain,*/*',
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  const segments = Array.isArray(data && data[0]) ? data[0] : [];
  const text2 = segments
    .filter((segment) => Array.isArray(segment) && typeof segment[0] === 'string')
    .map((segment) => segment[0])
    .join('');
  return text2.trim();
}

async function myMemoryTranslate(text, target) {
  const langpair = target === 'en' ? 'zh-CN|en' : 'en|zh-CN';
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(langpair)}`;
  const response = await net.fetch(url, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  const value = data && data.responseData && data.responseData.translatedText;
  if (!value || /MYMEMORY WARNING/i.test(value)) throw new Error('empty translation');
  return String(value).trim();
}

// 先免费 Google 端点，失败再退 MyMemory；两家都不可用就返回 null，由界面保留术语表结果。
async function translateWithFallback(text, target) {
  try {
    return await translateOne(text, target);
  } catch (primaryError) {
    try {
      return await myMemoryTranslate(text, target);
    } catch (fallbackError) {
      throw new Error(`${primaryError.message} / ${fallbackError.message}`);
    }
  }
}

async function translateTexts(texts, target = 'en') {
  const list = Array.isArray(texts)
    ? Array.from(new Set(texts.filter((text) => typeof text === 'string' && text.trim())))
    : [];
  const translations = {};
  lastError = '';

  // 逐条串行 + 失败重试：gtx 端点对并发很敏感，串行反而更稳。
  for (const text of list) {
    if (CACHE.has(text)) {
      translations[text] = CACHE.get(text);
      continue;
    }
    let value = null;
    for (let attempt = 0; attempt < 3 && !value; attempt += 1) {
      try {
        value = await translateWithFallback(text, target);
      } catch (error) {
        lastError = error && error.message ? error.message : 'translate failed';
        await new Promise((resolve) => setTimeout(resolve, 250 + attempt * 350));
      }
    }
    translations[text] = value || null;
    if (value) {
      CACHE.set(text, value);
      if (CACHE.size > CACHE_LIMIT) CACHE.delete(CACHE.keys().next().value);
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  return { translations, error: lastError, count: list.length };
}

module.exports = { translateTexts };

