import io

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

# 1) ai:engine 顺带报流通道绑定状态
old = """    const config = readDeepseekConfig();
    return {
      accio: {
        configured: Boolean(bridge.configured),"""
new = """    // 顺带把「对话通道」的绑定情况带出来：握手成功才有 connectionId + binding token
    let stream = { ready: false, hasBinding: false, connectionId: '' };
    if (bridge.configured) {
      try {
        accioChat.configure({ endpoint: accioBridge.gatewayBase(), token: accioBridge.authHeader() });
        const state = await accioChat.open();
        stream = {
          ready: Boolean(state.ready),
          hasBinding: Boolean(state.hasBinding),
          connectionId: state.connectionId || '',
        };
      } catch (error) {
        stream = { ready: false, hasBinding: false, connectionId: '', reason: String((error && error.message) || error) };
      }
    }
    const config = readDeepseekConfig();
    return {
      accio: {
        stream,
        configured: Boolean(bridge.configured),"""
assert old in s
s = s.replace(old, new, 1)

# 2) 冒烟：绑定断言（免费）+ 可选的真实问答断言（要花积分，默认跳过）
old = """  // 报价单也能自检："""
new = """  // Accio 对话通道：握手拿到的 connectionId / 绑定令牌是 /chat/send-query 的前置条件
  await runCheck(
    'accio-chat-bind',
    `(async function () {
      const engine = await window.desktop.aiEngine();
      const stream = (engine && engine.accio && engine.accio.stream) || {};
      return {
        ok: Boolean(stream.ready && stream.hasBinding && String(stream.connectionId || '').length > 4),
        ready: stream.ready,
        hasBinding: stream.hasBinding,
        connectionId: String(stream.connectionId || '').slice(0, 18),
        reason: stream.reason || '',
      };
    })()`
  );

  // 可选：真的发一条问 Accio（会扣积分、要 10–60 秒），只在我显式打开时才跑
  if (process.env.YANJIE_SMOKE_ACCIO === '1') {
    await runCheck(
      'accio-chat-answer',
      `(async function () {
        const out = await window.desktop.aiAsk({
          messages: [{ role: 'user', content: '只回一句话：言界接入成功。不要调用任何工具。' }],
        });
        return {
          ok: Boolean(out && out.ok && /接入成功/.test(String(out.text || ''))),
          engine: out && out.engine,
          text: String((out && out.text) || '').slice(0, 80),
          conversationId: String((out && out.conversationId) || '').slice(0, 30),
          reason: (out && out.reason) || '',
        };
      })()`
    );
  }

  // 报价单也能自检："""
assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('main.js smoke assertions added')
