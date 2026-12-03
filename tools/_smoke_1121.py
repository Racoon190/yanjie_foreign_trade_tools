# -*- coding: utf-8 -*-
import io, sys

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()
anchor = "  // Accio 通道桥接必须起来；HTTP 从主进程直接打，避免渲染进程 CSP 干扰"
if anchor not in s:
    print('MISS anchor')
    sys.exit(1)

block = r'''  // ---- v1.12.1：去掉拖动分栏、聊天可用性、DeepSeek 可断开 ----

  await runCheck(
    'splitter-removed',
    `(function () {
      const pane = document.querySelector('[data-quote-pane="quote"]');
      const bars = document.querySelectorAll('.quote-splitter');
      const inline = pane ? pane.style.gridTemplateColumns : 'no-pane';
      const cols = pane ? getComputedStyle(pane).gridTemplateColumns.split(' ').length : 0;
      const saved = window.localStorage.getItem('yanjie:quote:split');
      return {
        ok: bars.length === 0 && inline === '' && cols === 2 && !saved,
        bars: bars.length,
        inline: inline,
        cols: cols,
        saved: saved,
      };
    })()`
  );

  // 真发一条最小请求，确认聊天链路端到端可用，并看清是谁在算、扣谁的额度
  await runCheck(
    'chat-accio-send',
    `(async function () {
      const reply = await window.desktop.aiAsk({
        messages: [
          { role: 'system', content: '你是测试探针，只回复两个字。' },
          { role: 'user', content: '只回复两个字：收到' },
        ],
      });
      const text = String((reply && reply.text) || '').trim();
      return {
        ok: Boolean(reply && reply.ok && text.length > 0),
        engine: reply ? reply.engine : '',
        route: reply ? reply.route || '' : '',
        text: text.slice(0, 20),
        reason: String((reply && reply.reason) || '').slice(0, 200),
      };
    })()`
  );

  await runCheck(
    'deepseek-disconnect',
    `(async function () {
      const hasApi = typeof window.deepseekApi?.clearKey === 'function';
      const btn = document.getElementById('settingsClearKey');
      const label = btn ? btn.textContent.trim() : '';
      const cfg = await window.deepseekApi.getConfig();
      return {
        ok: hasApi && Boolean(btn) && label.indexOf('断开') >= 0 && typeof cfg.hasKey === 'boolean',
        hasApi: hasApi,
        label: label,
        hasKey: cfg.hasKey,
      };
    })()`
  );

'''

s = s.replace(anchor, block + anchor, 1)
io.open(p, 'w', encoding='utf-8').write(s)
print('v1.12.1 assertions inserted')
