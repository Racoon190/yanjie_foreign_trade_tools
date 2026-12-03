# -*- coding: utf-8 -*-
"""把「谁在算、扣谁的额度」说清楚。"""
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
"""    if (canChat) {
      els.keyState.innerHTML = `<i></i>Accio 通道 · 推理可用${
        accio.tools ? ` · ${accio.tools} 个工具` : ''
      }`;
      els.keyState.title = '本条对话由 Accio 网关直接回答';
    } else if (online && deepseek.hasKey) {
      els.keyState.innerHTML = '<i></i>Accio 在线 · 推理走 DeepSeek';
      els.keyState.title = accio.reason || 'Accio 网关未开放推理接口';
    } else if (online) {""",
"""    if (canChat) {
      els.keyState.innerHTML = `<i></i>Accio 积分 · 网关直接回答${
        accio.tools ? ` · ${accio.tools} 个工具` : ''
      }`;
      els.keyState.title = '对话由 Accio 网关直接推理，消耗 Accio 积分';
    } else if (online && deepseek.hasKey) {
      els.keyState.innerHTML = '<i></i>Accio 在线 · 推理扣 DeepSeek 额度';
      els.keyState.title =
        'Accio 网关只开放工具、没有对话推理接口；消息由你自己的 DeepSeek API Key 生成，按 DeepSeek 官方价扣你的额度，不扣 Accio 积分';
    } else if (online) {""",
    'engine badge wording')

sub(
"""      if (assistant.engine !== 'Accio') {
        assistant.engineNote = 'Accio 网关未开放推理接口，本条由 DeepSeek 生成';
      }""",
"""      if (assistant.engine !== 'Accio') {
        assistant.engineNote = '本条由 DeepSeek API 生成，扣你的 DeepSeek 额度（Accio 网关只开工具，不扣积分）';
      }""",
    'engine note')

sub(
"""      if (accio && !accio.inference && !state.config?.hasKey) {
        els.hint.textContent = 'Accio 通道只开工具不开推理，请配置 DeepSeek Key 或切网页版';
      } else if (accio && !accio.inference) {
        els.hint.textContent = `Accio 通道 · 推理由 DeepSeek 完成${tail}`;
      } else if (accio && accio.inference) {
        els.hint.textContent = `Accio 通道 · 直接回答${tail}`;
      } else {""",
"""      if (accio && !accio.inference && !state.config?.hasKey) {
        els.hint.textContent = 'Accio 只开工具不开推理：填 DeepSeek Key 或切网页版';
      } else if (accio && !accio.inference) {
        els.hint.textContent = `计费：DeepSeek 额度${tail}`;
      } else if (accio && accio.inference) {
        els.hint.textContent = `计费：Accio 积分${tail}`;
      } else {""",
    'hint wording')

io.open(p, 'w', encoding='utf-8').write(s)
print('billing wording updated')
