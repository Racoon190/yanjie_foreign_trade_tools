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

# 断开状态徽标（放在 Accio 分支前，任何模式都先报断开）
sub(
"""    // Accio 模式
    const online = Boolean(accio.reachable || accio.configured);""",
"""    if (state.config && state.config.hasKey && state.config.disconnected) {
      els.keyState.classList.remove('is-ready');
      els.keyState.classList.add('is-warn');
      els.keyState.innerHTML = '<i></i>DeepSeek 已断开 · Key 已保存';
      els.keyState.title = '在设置里点「重新连接」即可恢复，不用重新粘贴 Key';
      return;
    }
    // Accio 模式
    const online = Boolean(accio.reachable || accio.configured);""",
    'disconnected badge')

# API 模式发送前拦住
sub(
"""    if (!state.config?.hasKey) {
      openSettings();
      setSettingsStatus('请先填写 DeepSeek API Key。', 'error');
      return;
    }""",
"""    if (state.config?.hasKey && state.config.disconnected) {
      openSettings();
      setSettingsStatus('DeepSeek 已断开，点「重新连接」即可恢复。', 'error');
      return;
    }
    if (!state.config?.hasKey) {
      openSettings();
      setSettingsStatus('请先填写 DeepSeek API Key。', 'error');
      return;
    }""",
    'api-mode gate')

# 设置里断开/重连后聊天立即刷新
sub(
"""    await loadConfig();
    await refreshEngine();
  }""",
"""    await loadConfig();
    await refreshEngine();
    window.addEventListener('yanjie:deepseek-changed', async () => {
      await loadConfig();
      renderConfigState();
      renderEngineState();
      updateHint();
      await refreshEngine();
    });
  }""",
    'config change listener')

io.open(p, 'w', encoding='utf-8').write(s)
print('chat.js patched')
