/**
 * 示例插件 · 渲染侧入口（#186 端到端验收用的最小合规样本）
 *
 * 与 #178 那份 iframe 版样本的区别：这份是 **ES 模块**，导出 `mount(el, api)`。
 * 原因：CSP 是 `script-src 'self'`、禁 eval，渲染侧只能 `import()` 一个 URL ——
 * 能被执行的前提就是「模块 + 导出 mount」。iframe 版在新契约下会被判
 * `ui.js 未导出 mount`，所以单独留一份，不改老样本（#178 的回执还引用它）。
 *
 * 挂载证据（断言靠它判"真挂上了"而不是"以为挂上了"）：
 *   1. 元素里长出 `[data-probe="mounted"]`，文本里带 version；
 *   2. `api.storage.set('panel.mounts', n)` 真写进主进程 data/；
 *   3. 返回 dispose，卸载时摘掉监听并把元素清空 —— 不留尾巴。
 */
'use strict';

const KEY = 'panel.mounts';

export function mount(el, api) {
  const box = document.createElement('div');
  box.setAttribute('data-probe', 'mounted');
  box.style.cssText = 'font:13px/1.6 system-ui,sans-serif;color:#1f2d26';

  const line = document.createElement('div');
  line.textContent = '已挂载：' + api.id + ' v' + api.version;
  box.appendChild(line);

  const counter = document.createElement('div');
  counter.setAttribute('data-probe', 'mounts');
  counter.textContent = '加载中…';
  box.appendChild(counter);

  const bump = document.createElement('button');
  bump.type = 'button';
  bump.setAttribute('data-probe', 'bump');
  bump.textContent = '+1';
  bump.style.cssText = 'margin-top:6px;padding:4px 12px;border:1px solid #cfd8d2;border-radius:6px;background:#fff';
  box.appendChild(bump);

  el.appendChild(box);

  let count = 0;
  const paint = () => {
    counter.textContent = '挂载次数：' + count;
  };

  api
    .storage
    .get(KEY)
    .then((raw) => {
      count = (parseInt(raw, 10) || 0) + 1;
      paint();
      return api.storage.set(KEY, String(count));
    })
    .catch(() => {
      /* 存储不可用不影响面板显示，绝不因此空白。 */
      count = count || 1;
      paint();
    });

  const onClick = () => {
    count += 1;
    paint();
    api.storage.set(KEY, String(count)).catch(() => {});
  };
  /* 只走 api.on：它内部会 addEventListener 并登记，卸载时由 loader 统一摘。
   * 这里**不能**再裸 addEventListener —— 那样一次点击会进两次（加两次）。 */
  const off = api.on(bump, 'click', onClick);

  return function dispose() {
    if (typeof off === 'function') off();
    el.textContent = '';
  };
}
