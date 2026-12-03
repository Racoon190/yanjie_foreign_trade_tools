import io

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

# 1) require
old = "const { parseImageTemplate } = require('./image-template');"
new = "const { parseImageTemplate } = require('./image-template');\nconst { accioChat } = require('./accio-chat');"
assert old in s
s = s.replace(old, new, 1)

# 2) 统一的「用 Accio 问一句」封装
old = "/* 非流式补全，给「检查单据」和 Accio 兜底用 */"
new = """/* 走 Accio 自己那条对话通道（WS 握手拿绑定令牌 → /chat/send-query → 观察会话流）
   注意：每次都是一次完整 agent 运行，扣 Accio 积分 */
async function askAccio(question, options = {}) {
  try {
    accioChat.configure({ endpoint: accioBridge.gatewayBase(), token: accioBridge.authHeader() });
    const out = await accioChat.ask({
      question,
      conversationId: options.conversationId || accioChat.status().conversationId || '',
    });
    return out;
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  }
}

/* 非流式补全，给「检查单据」和 Accio 兜底用 */"""
assert old in s
s = s.replace(old, new, 1)

# 3) ai:ask 改走 Accio 对话
old = """    try {
      const probe = await accioBridge.inferenceProbe();
      if (probe.available) {
        const out = await accioBridge.chat(messages);
        if (out.ok) return { ok: true, text: out.text, engine: 'Accio', route: out.route };
      }
      const config = readDeepseekConfig();
      if (!config.fallbackToDeepseek) {
        return {
          ok: false,
          code: 'NO_ACCIO_INFERENCE',
          engine: 'none',
          reason: 'Accio 通道当前不提供对话推理，这条没有发送。如果允许自费使用 DeepSeek，请在设置里打开「允许 DeepSeek 兜底」。',
        };
      }"""
new = """    try {
      const bridge = accioBridge.status();
      if (bridge.configured) {
        const last = [...messages].reverse().find((message) => message.role === 'user');
        const accio = await askAccio((last && last.content) || '', { conversationId: payload?.conversationId });
        if (accio.ok && String(accio.text || '').trim()) {
          return {
            ok: true,
            text: accio.text,
            engine: 'Accio',
            conversationId: accio.conversationId,
            usage: accio.usage || null,
          };
        }
        if (accio.error && !/超时/.test(accio.error)) {
          // 网关在但这次没成，说明原因，别吞掉
          return { ok: false, engine: 'none', code: 'ACCIO_TURN_FAILED', reason: accio.error };
        }
      }
      const config = readDeepseekConfig();
      if (!config.fallbackToDeepseek) {
        return {
          ok: false,
          code: 'NO_ACCIO_INFERENCE',
          engine: 'none',
          reason: 'Accio 对话通道没有返回结果。如果允许自费使用 DeepSeek，请在设置里打开「允许 DeepSeek 兜底」。',
        };
      }"""
assert old in s
s = s.replace(old, new, 1)

# 4) ai:check 也走 Accio
old = """    const messages = buildReviewPrompt(payload);
    try {
      const probe = await accioBridge.inferenceProbe();
      if (probe.available) {
        const out = await accioBridge.chat(messages);
        if (out.ok) {
          return { ok: true, engine: 'Accio', route: out.route, issues: normalizeIssues(out.text) };
        }
      }"""
new = """    const messages = buildReviewPrompt(payload);
    try {
      const bridge = accioBridge.status();
      if (bridge.configured) {
        const last = [...messages].reverse().find((message) => message.role === 'user');
        const accio = await askAccio((last && last.content) || '', { conversationId: payload?.conversationId });
        if (accio.ok && String(accio.text || '').trim()) {
          return {
            ok: true,
            engine: 'Accio',
            conversationId: accio.conversationId,
            issues: normalizeIssues(accio.text),
          };
        }
        if (accio.error && !/超时/.test(accio.error)) {
          return { ok: false, engine: 'none', reason: accio.error };
        }
      }"""
assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('main.js wired to accio chat')
