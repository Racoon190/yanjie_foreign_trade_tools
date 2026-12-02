/* 用 Electron 的网络栈（与 Chrome 扩展同一套 Chromium 栈）验证 Google 翻译端点可达 */
const { app, net } = require('electron');

app.whenReady().then(async () => {
  const samples = ['Please confirm the destination port: Mombasa or Dar es Salaam.'];
  for (const text of samples) {
    const url =
      'https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=auto&tl=zh-CN&q=' +
      encodeURIComponent(text);
    try {
      const res = await net.fetch(url, { signal: AbortSignal.timeout(20000) });
      const data = await res.json();
      const out = (data[0] || []).map((seg) => seg[0] || '').join('').trim();
      console.log('NET_OK', res.status, '|', text, '=>', out);
    } catch (error) {
      console.log('NET_FAIL', String(error && error.message));
    }
  }
  app.quit();
});
