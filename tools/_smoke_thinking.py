# -*- coding: utf-8 -*-
"""冒烟：默认不静默扣 DeepSeek；发送后必须有思考反馈且不会卡死。"""
import io, json, sys

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()
anchor = "  // ---- v1.12.1：去掉拖动分栏、聊天可用性、DeepSeek 可断开 ----"
if anchor not in s:
    print('MISS anchor')
    sys.exit(1)

block = r'''  // 默认不许偷偷用 DeepSeek 额度
  await runCheck(
    'chat-no-silent-deepseek',
    `(async function () {
      const cfg = await window.deepseekApi.getConfig();
      if (cfg.fallback) await window.deepseekApi.setFallback(false);
      const reply = await window.desktop.aiAsk({ messages: [{ role: 'user', content: '在吗' }] });
      return {
        ok: Boolean(reply && reply.ok === false && reply.code === 'NO_ACCIO_INFERENCE'),
        fallbackBefore: Boolean(cfg.fallback),
        code: reply ? reply.code || '' : '',
        reason: String((reply && reply.reason) || '').slice(0, 90),
      };
    })()`
  );

  // 点发送后必须立刻看到「正在思考」，失败也要落成气泡，不能白屏卡住
  await runCheck(
    'chat-thinking-feedback',
    `(async function () {
      const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      window.__YJ_TEST__.activate('chat');
      window.ChatApp.setMode('accio');
      await wait(200);
      const input = document.getElementById('chatInput');
      input.value = '测试一下有没有反应';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('chatSend').click();
      await wait(600);
      const thinking = document.querySelector('.chat-thinking [data-elapsed]');
      const stopVisible = !document.getElementById('chatStop').hidden;
      const thinkingText = thinking ? thinking.textContent : '';
      // 最多等 20 秒，等这条请求落成气泡
      let errorText = '';
      for (let i = 0; i < 40; i += 1) {
        const err = document.querySelector('.chat-msg.is-assistant .chat-error');
        if (err) { errorText = err.textContent.trim(); break; }
        await wait(500);
      }
      const stopAfter = !document.getElementById('chatStop').hidden;
      return {
        ok: Boolean(thinkingText) && stopVisible && /正在思考/.test(thinkingText)
          && /兜底|没有发送/.test(errorText) && !stopAfter,
        thinkingText: thinkingText.slice(0, 30),
        stopVisible: stopVisible,
        errorText: errorText.slice(0, 80),
        stopAfter: stopAfter,
      };
    })()`
  );

'''

s = s.replace(anchor, block + anchor, 1)
io.open(p, 'w', encoding='utf-8').write(s)
print('thinking assertions inserted')

pkg = json.load(io.open('package.json', encoding='utf-8'))
pkg['version'] = '1.12.3'
io.open('package.json', 'w', encoding='utf-8').write(json.dumps(pkg, ensure_ascii=False, indent=2) + '\n')
h = io.open('src/index.html', encoding='utf-8').read().replace('v1.12.2', 'v1.12.3')
io.open('src/index.html', 'w', encoding='utf-8').write(h)

entry = """## v1.12.3 — 2026-12-03

- **默认不再偷偷消耗 DeepSeek 额度**：Accio 通道没有推理接口时，消息不会被自动转发给 DeepSeek，而是明确告诉你「这条没有发送」。要用 DeepSeek 需在设置里手动勾选「允许 DeepSeek 兜底」，默认关闭。
- **发送后看得见反应**：气泡立刻显示「Accio 通道 正在思考… Ns」并逐秒计时，停止按钮同时可用；90 秒无返回自动收尾，失败也会落成带原因的气泡，不再白屏卡在「停止」状态。
- 新增冒烟 `chat-no-silent-deepseek`、`chat-thinking-feedback`。

"""
c = io.open('CHANGELOG.md', encoding='utf-8').read()
if '## v1.12.3' not in c:
    c = c.replace('# 更新日志\n\n', '# 更新日志\n\n' + entry, 1)
    io.open('CHANGELOG.md', 'w', encoding='utf-8').write(c)
print('bumped 1.12.3')
