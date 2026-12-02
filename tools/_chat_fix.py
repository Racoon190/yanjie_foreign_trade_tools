# -*- coding: utf-8 -*-
import io, sys

p = 'src/chat.js'
s = io.open(p, encoding='utf-8').read()

def sub(old, new, label):
    global s
    if old not in s:
        print('MISS:', label)
        sys.exit(1)
    s = s.replace(old, new, 1)
    print('ok  :', label)

sub(
"""    els.docMenu.innerHTML =
      '<div class="chat-doc-group">' +
      rows.slice(0, 0) +
      rows +
      '</div>' +
      '<p class="chat-doc-tip">只带入数据摘要，不发送附件</p>';""",
"""    els.docMenu.innerHTML =
      '<div class="chat-doc-group">' + rows + '</div>' +
      '<p class="chat-doc-tip">只带入数据摘要，不发送附件</p>';""",
    'doc menu markup')

sub(
"""    const metaHtml = isUser || message.streaming""",
"""    const engineBadge =
      !isUser && message.engineNote && !message.streaming
        ? `<div class="chat-engine-note">${escapeHtml(message.engineNote)}</div>`
        : '';
    const metaHtml = isUser || message.streaming""",
    'engine badge var')

sub(
"""           ${textBlock}
           ${errorHtml}
           ${metaHtml}""",
"""           ${textBlock}
           ${errorHtml}
           ${engineBadge}
           ${metaHtml}""",
    'engine badge markup')

io.open(p, 'w', encoding='utf-8').write(s)
print('chat.js fixed')
