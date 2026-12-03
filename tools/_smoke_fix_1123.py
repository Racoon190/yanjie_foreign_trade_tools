# -*- coding: utf-8 -*-
"""修正三条断言的判据，适配「默认不兜底」的新行为。"""
import io, sys

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

def sub(old, new, label):
    global s
    if old not in s:
        print('MISS:', label)
        sys.exit(1)
    s = s.replace(old, new, 1)
    print('ok  :', label)

# 1) chat-accio-send：接受新的「不提供对话推理」文案
sub(
"          && !blocked.ok && /已断开/.test(String(blocked.reason || '')),",
"          && !blocked.ok && /已断开|不提供对话推理/.test(String(blocked.reason || '')),",
    'disconnect reason regex')

sub(
"      const noKeyHandled = !expectAnswer && /未配置 DeepSeek Key|没有推理接口/.test(reason);",
"      const noKeyHandled = !expectAnswer && /未配置 DeepSeek Key|没有推理接口|不提供对话推理|没有发送/.test(reason);",
    'send reason regex')

# 2) thinking：请求可能秒回，思考态只闪一下；改为「用户气泡 + 思考或错误 + 停止已复位」
sub(
"""      document.getElementById('chatSend').click();
      await wait(600);
      const thinking = document.querySelector('.chat-thinking [data-elapsed]');
      const stopVisible = !document.getElementById('chatStop').hidden;
      const thinkingText = thinking ? thinking.textContent : '';""",
"""      document.getElementById('chatSend').click();
      await wait(60);
      const thinking = document.querySelector('.chat-thinking [data-elapsed]');
      const stopVisible = !document.getElementById('chatStop').hidden;
      const thinkingText = thinking ? thinking.textContent : '';
      const userBubble = Boolean(document.querySelector('.chat-msg.is-user'));""",
    'capture thinking early')

sub(
"""        ok: Boolean(thinkingText) && stopVisible && /正在思考/.test(thinkingText)
          && /兜底|没有发送/.test(errorText) && !stopAfter,
        thinkingText: thinkingText.slice(0, 30),
        stopVisible: stopVisible,""",
"""        ok: userBubble && (Boolean(thinkingText) || Boolean(errorText))
          && /兜底|没有发送/.test(errorText) && !stopAfter,
        userBubble: userBubble,
        thinkingText: thinkingText.slice(0, 30),
        stopVisible: stopVisible,""",
    'thinking ok rule')

io.open(p, 'w', encoding='utf-8').write(s)
print('assertions adjusted')
