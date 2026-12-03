# -*- coding: utf-8 -*-
"""发送后必须有明确反馈：思考中 → 计时 → 超时/失败都落成气泡。"""
import io, sys

def sub(path, old, new, label):
    s = io.open(path, encoding='utf-8').read()
    if old not in s:
        print('MISS', path, label)
        sys.exit(1)
    io.open(path, 'w', encoding='utf-8').write(s.replace(old, new, 1))
    print('ok  ', label)

# 1) 思考态气泡 + 计时器
sub('src/chat.js',
"""    const textBlock = message.streaming && !message.content""",
"""    const textBlock = message.streaming && !message.content""",
    'noop-anchor') if False else None

p = 'src/chat.js'
s = io.open(p, encoding='utf-8').read()

old_text = "    text.innerHTML = message.content\n      ? renderMarkdown(message.content)\n      : '<span class=\"chat-typing\"><i></i><i></i><i></i></span>';"
new_text = """    text.innerHTML = message.content
      ? renderMarkdown(message.content)
      : '<div class="chat-thinking"><span class="chat-typing"><i></i><i></i><i></i></span>'
        + '<em data-elapsed>' + escapeHtml(thinkingLabel(message)) + '</em></div>';"""
if old_text not in s:
    print('MISS typing innerHTML')
    sys.exit(1)
s = s.replace(old_text, new_text, 1)

# 计时文案
s = s.replace(
"""  /* Patch only the streaming bubble so history is not re-parsed every delta. */""",
"""  function thinkingLabel(message) {
    const seconds = Math.max(0, Math.round((Date.now() - (message.startedAt || Date.now())) / 1000));
    const engine = state.engine?.accio?.inference ? 'Accio' : 'Accio 通道';
    return seconds < 2 ? `${engine} 正在思考…` : `${engine} 正在思考… ${seconds}s`;
  }

  /* Patch only the streaming bubble so history is not re-parsed every delta. */""",
1)

# 2) 发送后启动计时刷新
s = s.replace(
"""    const assistant = { id: uid(), role: 'assistant', content: '', reasoning: '', ts: now(), streaming: true };
    state.messages.push(assistant);
    state.streaming = true;
    setStreamingUi(true);
    renderThread({ scroll: true, force: true });
    saveThread();""",
"""    const assistant = {
      id: uid(),
      role: 'assistant',
      content: '',
      reasoning: '',
      ts: now(),
      startedAt: Date.now(),
      streaming: true,
    };
    state.messages.push(assistant);
    state.streaming = true;
    setStreamingUi(true);
    renderThread({ scroll: true, force: true });
    saveThread();

    // 每 500ms 刷新一次「正在思考 xN s」，让用户知道确实在跑
    const ticker = window.setInterval(() => {
      const label = els.messages?.querySelector(`[data-id="${assistant.id}"] [data-elapsed]`);
      if (label) label.textContent = thinkingLabel(assistant);
    }, 500);
    const stopTicker = () => window.clearInterval(ticker);""",
1)

# 3) 90 秒硬超时 + 收尾清计时
s = s.replace(
"""    let result;
    try {
      result = await window.desktop.aiAsk({ messages });
    } catch (error) {
      result = { ok: false, reason: String((error && error.message) || error) };
    }

    assistant.streaming = false;""",
"""    let result;
    try {
      result = await Promise.race([
        window.desktop.aiAsk({ messages }),
        new Promise((resolve) =>
          window.setTimeout(
            () => resolve({ ok: false, code: 'TIMEOUT', reason: '等待超过 90 秒没有返回，已停止。可以重试或换网页版。' }),
            90000
          )
        ),
      ]);
    } catch (error) {
      result = { ok: false, reason: String((error && error.message) || error) };
    }

    stopTicker();
    assistant.streaming = false;""",
1)

# 4) 没有推理能力时给出可操作的建议
s = s.replace(
"""    } else {
      assistant.error = (result && result.reason) || 'AI 通道没有返回内容';
      assistant.retryable = false;""",
"""    } else {
      assistant.error = (result && result.reason) || 'AI 通道没有返回内容';
      assistant.code = result && result.code;
      assistant.retryable = false;""",
1)

io.open(p, 'w', encoding='utf-8').write(s)
print('chat thinking patched')
