const fs = require('fs');
const p = 'electron/translate.js';
let s = fs.readFileSync(p, 'utf8');

if (!s.includes('lastRequestAt')) {
  const anchor = 'async function translateOne(text, target) {';
  if (!s.includes(anchor)) throw new Error('anchor missing');
  const block = [
    'let lastRequestAt = 0;',
    'const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));',
    '',
    '// 全局最小间隔：gtx 端点连发会被限流，1.2 秒一条最稳。',
    'async function throttle() {',
    '  const wait = Math.max(0, 1200 - (Date.now() - lastRequestAt));',
    '  if (wait) await sleep(wait);',
    '  lastRequestAt = Date.now();',
    '}',
    '',
    'async function translateOne(text, target) {',
    '  await throttle();',
  ].join('\n');
  s = s.replace(anchor, block);
  fs.writeFileSync(p, s);
}

console.log('throttle:', fs.readFileSync(p, 'utf8').includes('lastRequestAt'));
