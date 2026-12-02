const LANGS = [
  ['zh-CN', '中文（简体）'],
  ['zh-TW', '中文（繁體）'],
  ['en', 'English'],
  ['es', 'Español'],
  ['fr', 'Français'],
  ['ru', 'Русский'],
  ['ar', 'العربية'],
  ['pt', 'Português'],
  ['id', 'Bahasa Indonesia'],
  ['tr', 'Türkçe'],
  ['vi', 'Tiếng Việt'],
  ['ja', '日本語'],
  ['ko', '한국어'],
  ['th', 'ไทย'],
  ['hi', 'हिन्दी'],
  ['fa', 'فارسی']
];

const $ = (id) => document.getElementById(id);

function send(msg) {
  return new Promise((resolve) => chrome.runtime.sendMessage(msg, (res) => resolve(res)));
}

async function load() {
  const options = LANGS.map(([c, n]) => `<option value="${c}">${n}</option>`).join('');
  $('incomingTarget').innerHTML = options;
  $('outgoingTarget').innerHTML = options;

  const res = await send({ type: 'owl:getSettings' });
  const s = (res && res.settings) || {};
  $('enabled').checked = s.enabled !== false;
  $('auto').checked = s.autoIncoming !== false;
  $('orig').checked = s.showOriginal !== false;
  $('incomingTarget').value = s.incomingTarget || s.target || 'zh-CN';
  $('outgoingTarget').value = s.outgoingTarget || 'en';
  $('engine').value = s.engine || 'google';
  $('bridge').value = s.bridgeUrl || 'http://127.0.0.1:47821';

  const stats = await send({ type: 'owl:stats' });
  $('cache').textContent = `${(stats && stats.size) || 0} 条`;
}

function patch(part) {
  return send({ type: 'owl:setSettings', patch: part });
}

$('enabled').addEventListener('change', (e) => patch({ enabled: e.target.checked }));
$('auto').addEventListener('change', (e) => patch({ autoIncoming: e.target.checked }));
$('orig').addEventListener('change', (e) => patch({ showOriginal: e.target.checked }));
$('incomingTarget').addEventListener('change', (e) => patch({ incomingTarget: e.target.value }));
$('outgoingTarget').addEventListener('change', (e) => patch({ outgoingTarget: e.target.value }));
$('engine').addEventListener('change', (e) => patch({ engine: e.target.value }));
$('bridge').addEventListener('change', (e) => patch({ bridgeUrl: e.target.value.trim() }));

$('ping').addEventListener('click', async () => {
  const note = $('bridgeNote');
  note.textContent = '正在连接…';
  const res = await send({ type: 'owl:bridgeHealth', bridgeUrl: $('bridge').value.trim() });
  if (res && res.ok) {
    const tools = res.data && res.data.gateway && res.data.gateway.tools;
    note.textContent = `桥接可用${tools ? ` · Accio 工具 ${tools}` : ''}。翻译仍走 Google，桥接负责工具通道。`;
  } else if (res && res.status) {
    note.textContent = `桥接有响应但状态异常：HTTP ${res.status}`;
  } else {
    note.textContent = `桥接连不上（${(res && res.error) || '网络被拦截'}）。确认言界在运行，端口 47821 可访问。`;
  }
});

$('clear').addEventListener('click', async () => {
  const res = await send({ type: 'owl:clearCache' });
  $('cache').textContent = '0 条';
  $('bridgeNote').textContent = `已清空 ${(res && res.removed) || 0} 条缓存`;
});

load();
