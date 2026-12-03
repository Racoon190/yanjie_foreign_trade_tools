import io

p = 'src/chat.js'
s = io.open(p, encoding='utf-8').read()

# 1) 报错气泡里给出「一键改用 DeepSeek」按钮
old = """    const errorHtml = message.error
      ? `<div class="chat-error">${escapeHtml(message.error)}
           ${message.retryable ? '<button type="button" data-retry="1">重试</button>' : ''}
         </div>`
      : '';"""
new = """    const errorHtml = message.error
      ? `<div class="chat-error">${escapeHtml(message.error)}
           ${message.retryable ? '<button type="button" data-retry="1">重试</button>' : ''}
           ${
             message.action === 'use-deepseek'
               ? '<button type="button" class="chat-error-action" data-use-deepseek="1">这次改用 DeepSeek 回答</button>'
               : ''
           }
         </div>`
      : '';"""
assert old in s
s = s.replace(old, new, 1)

# 2) Accio 无推理路由时挂上这个动作
old = """      assistant.retryable = false;
      if (state.engine?.accio && !state.engine.accio.inference && !state.engine.deepseek?.hasKey) {"""
new = """      assistant.retryable = false;
      if (result && result.code === 'NO_ACCIO_INFERENCE') assistant.action = 'use-deepseek';
      if (state.engine?.accio && !state.engine.accio.inference && !state.engine.deepseek?.hasKey) {"""
assert old in s
s = s.replace(old, new, 1)

# 3) 一键切换：打开兜底 + 重连 + 重发这一条
old = """  /* Accio 模式：一次请求拿到整段回答；引擎由主进程决定并回报 */"""
new = """  /* Accio 网关只开工具不开推理；给用户一个「这次改用 DeepSeek」的直通按钮，
     省得他再去设置页里翻开关 */
  async function useDeepseekAndRetry() {
    try {
      await window.desktop?.setFallback?.(true);
      await window.desktop?.reconnectKey?.();
      await refreshEngine();
    } catch (error) {
      console.warn('[chat] 切换 DeepSeek 失败', error);
    }
    const lastError = [...state.messages].reverse().find((message) => message.role === 'assistant' && message.error);
    const index = lastError ? state.messages.indexOf(lastError) : -1;
    const previous = index > 0 ? state.messages[index - 1] : null;
    if (!previous || previous.role !== 'user') {
      renderThread({ scroll: true, force: true });
      return;
    }
    const text = previous.content;
    state.messages.splice(index - 1, 2);
    renderThread({ scroll: true, force: true });
    saveThread();
    sendViaAccio(text);
  }

  /* Accio 模式：一次请求拿到整段回答；引擎由主进程决定并回报 */"""
assert old in s
s = s.replace(old, new, 1)

# 4) 点击委托
old = """      const retryButton = event.target.closest('[data-retry]');
      if (retryButton) {
        retryLast();
      }"""
new = """      const retryButton = event.target.closest('[data-retry]');
      if (retryButton) {
        retryLast();
        return;
      }
      if (event.target.closest('[data-use-deepseek]')) {
        useDeepseekAndRetry();
      }"""
assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('chat.js patched')
