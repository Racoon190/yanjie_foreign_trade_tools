# -*- coding: utf-8 -*-
"""修正两条断言的判据：看真实布局结果，而不是数栅格轨道。"""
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

sub(
"""      const cols = pane ? getComputedStyle(pane).gridTemplateColumns.split(' ').length : 0;
      const saved = window.localStorage.getItem('yanjie:quote:split');
      return {
        ok: bars.length === 0 && inline === '' && cols === 2 && !saved,
        bars: bars.length,
        inline: inline,
        cols: cols,
        saved: saved,
      };""",
"""      const cols = pane ? getComputedStyle(pane).gridTemplateColumns.split(/\\s+/).filter(Boolean).length : 0;
      const saved = window.localStorage.getItem('yanjie:quote:split');
      // 真正要保证的是预览区有正常宽度，而不是轨道数目
      const preview = document.querySelector('[data-quote-pane="quote"] .quote-preview-pane');
      const previewWidth = preview ? Math.round(preview.getBoundingClientRect().width) : 0;
      return {
        ok: bars.length === 0 && inline === '' && !saved && cols === 2 && previewWidth > 320,
        bars: bars.length,
        inline: inline,
        cols: cols,
        previewWidth: previewWidth,
        saved: saved,
      };""",
    'splitter assertion',
)

sub(
"""      const text = String((reply && reply.text) || '').trim();
      return {
        ok: Boolean(reply && reply.ok && text.length > 0),
        engine: reply ? reply.engine : '',
        route: reply ? reply.route || '' : '',
        text: text.slice(0, 20),
        reason: String((reply && reply.reason) || '').slice(0, 200),
      };""",
"""      const text = String((reply && reply.text) || '').trim();
      const reason = String((reply && reply.reason) || '');
      // 有 Key 就必须真答出来；没有 Key 时要求「明确告知缺 Key」而不是静默失败
      const configured = await window.deepseekApi.getConfig();
      const expectAnswer = Boolean(configured && configured.hasKey);
      const noKeyHandled = !expectAnswer && /未配置 DeepSeek Key|没有推理接口/.test(reason);
      return {
        ok: expectAnswer ? Boolean(reply && reply.ok && text.length > 0) : noKeyHandled,
        mode: expectAnswer ? 'answered' : 'no-key',
        engine: reply ? reply.engine : '',
        route: reply ? reply.route || '' : '',
        text: text.slice(0, 20),
        reason: reason.slice(0, 200),
      };""",
    'chat send assertion',
)

io.open(p, 'w', encoding='utf-8').write(s)
print('assertions adjusted')
