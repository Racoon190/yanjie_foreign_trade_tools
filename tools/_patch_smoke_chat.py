import io

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

# 1) chat-no-silent-deepseek：Accio 已经能回答，改为「默认不打开 DeepSeek 兜底 + 空消息必须给理由」
old = """      const cfg = await window.deepseekApi.getConfig();
      if (cfg.fallback) await window.deepseekApi.setFallback(false);
      const reply = await window.desktop.aiAsk({ messages: [{ role: 'user', content: '在吗' }] });
      return {
        ok: Boolean(reply && reply.ok === false && reply.code === 'NO_ACCIO_INFERENCE'),
        fallbackBefore: Boolean(cfg.fallback),
        code: reply ? reply.code || '' : '',
        reason: String((reply && reply.reason) || '').slice(0, 90),
      };"""
new = """      const cfg = await window.deepseekApi.getConfig();
      if (cfg.fallback) await window.deepseekApi.setFallback(false);
      // 空消息是唯一不花钱还能验证「不会静默吞掉」的入口
      const reply = await window.desktop.aiAsk({ messages: [] });
      const after = await window.deepseekApi.getConfig();
      return {
        ok: Boolean(reply && reply.ok === false && String(reply.reason || '').length > 0 && !after.fallback),
        keptFallbackOff: !after.fallback,
        code: reply ? reply.code || '' : '',
        reason: String((reply && reply.reason) || '').slice(0, 90),
      };"""
assert old in s
s = s.replace(old, new, 1)

# 2) chat-thinking-feedback：默认只验「发送按钮/停止按钮/思考容器」这套接线在，
#    真要发一条问的版本放到 YANJIE_SMOKE_ACCIO=1 里，免得每次冒烟都烧一次积分
old = """      window.__YJ_TEST__.activate('chat');
      window.ChatApp.setMode('accio');
      await wait(200);
      const input = document.getElementById('chatInput');
      input.value = '测试一下有没有反应';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('chatSend').click();
      await wait(60);"""
new = """      window.__YJ_TEST__.activate('chat');
      window.ChatApp.setMode('accio');
      await wait(200);
      const live = ${process.env.YANJIE_SMOKE_ACCIO === '1'};
      const send = document.getElementById('chatSend');
      const stop = document.getElementById('chatStop');
      if (!live) {
        // 不花钱版本：控件在位、停止按钮默认收起、能从 Accio 模式切到 API 模式
        window.ChatApp.setMode('api');
        const apiMode = document.querySelector('[data-chat-mode="api"]').classList.contains('is-active');
        window.ChatApp.setMode('accio');
        return {
          ok: Boolean(send && stop && stop.hidden && apiMode),
          modeSwitch: apiMode,
          stopHidden: Boolean(stop && stop.hidden),
          live: false,
        };
      }
      const input = document.getElementById('chatInput');
      input.value = '测试一下有没有反应';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('chatSend').click();
      await wait(60);"""
assert old in s
s = s.replace(old, new, 1)

# 3) chat-accio-send：默认只验绑定在 + 空消息有明确理由；真答一句在 YANJIE_SMOKE_ACCIO=1 时验
old = """      const reply = await window.desktop.aiAsk({
        messages: [
          { role: 'system', content: '你是测试探针，只回复两个字。' },
          { role: 'user', content: '只回复两个字：收到' },
        ],
      });
      const text = String((reply && reply.text) || '').trim();
      const reason = String((reply && reply.reason) || '');
      // 有 Key 就必须真答出来；没有 Key 时要求「明确告知缺 Key」而不是静默失败
      const configured = await window.deepseekApi.getConfig();
      const expectAnswer = Boolean(configured && configured.hasKey);
      const noKeyHandled = !expectAnswer && /未配置 DeepSeek Key|没有推理接口|不提供对话推理|没有发送/.test(reason);
      return {
        ok: expectAnswer ? Boolean(reply && reply.ok && text.length > 0) : noKeyHandled,
        mode: expectAnswer ? 'answered' : 'no-key',
        engine: reply ? reply.engine : '',
        route: reply ? reply.route || '' : '',
        text: text.slice(0, 20),
        reason: reason.slice(0, 200),
      };"""
new = """      const engine = await window.desktop.aiEngine();
      const stream = (engine && engine.accio && engine.accio.stream) || {};
      const live = ${process.env.YANJIE_SMOKE_ACCIO === '1'};
      if (!live) {
        // 不花钱版本：通道绑好了就说明这条路通，真答一句留给 YANJIE_SMOKE_ACCIO=1
        return {
          ok: Boolean(stream.ready && stream.hasBinding),
          mode: 'bound-only',
          engine: 'Accio',
          route: stream.connectionId || '',
          text: '',
          reason: '',
        };
      }
      const reply = await window.desktop.aiAsk({
        messages: [{ role: 'user', content: '只回一句话：言界接入成功。不要调用任何工具。' }],
      });
      const text = String((reply && reply.text) || '').trim();
      return {
        ok: Boolean(reply && reply.ok && text.length > 0 && reply.engine === 'Accio'),
        mode: 'answered',
        engine: reply ? reply.engine : '',
        route: String((reply && reply.conversationId) || '').slice(0, 30),
        text: text.slice(0, 30),
        reason: String((reply && reply.reason) || '').slice(0, 200),
      };"""
assert old in s
s = s.replace(old, new, 1)

# 4) deepseek-disconnect：Accio 在线时不能用 DeepSeek 的 Key 回答，但也不能要求整体被拒
old = """      return {
        ok: hasApi && Boolean(btn) && label.indexOf('断开') >= 0
          && before.hasKey && kept.hasKey && kept.disconnected
          && after.hasKey && !after.disconnected
          && !blocked.ok && /已断开|不提供对话推理/.test(String(blocked.reason || '')),
        hasApi: hasApi,
        label: label,"""
new = """      // 断开期间要么整体不回答，要么由 Accio 回答；绝不允许 engine 变成 DeepSeek
      const notLeakingToDeepseek = !blocked.ok || blocked.engine !== 'DeepSeek';
      return {
        ok: hasApi && Boolean(btn) && label.indexOf('断开') >= 0
          && before.hasKey && kept.hasKey && kept.disconnected
          && after.hasKey && !after.disconnected
          && notLeakingToDeepseek,
        hasApi: hasApi,
        blockedEngine: blocked.engine || '',
        blockedOk: Boolean(blocked.ok),
        label: label,"""
assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('chat assertions updated')
