# -*- coding: utf-8 -*-
"""断开保留 Key：设置页三态按钮（断开/重新连接/删除 Key）+ 聊天侧提示。"""
import io, sys

def sub(path, old, new, label):
    s = io.open(path, encoding='utf-8').read()
    if old not in s:
        print('MISS', path, label)
        sys.exit(1)
    io.open(path, 'w', encoding='utf-8').write(s.replace(old, new, 1))
    print('ok  ', label)

# 1) preload
sub('electron/preload.js',
    "  clearKey: () => ipcRenderer.invoke('deepseek:clear'),",
    """  disconnectKey: () => ipcRenderer.invoke('deepseek:disconnect'),
  reconnectKey: () => ipcRenderer.invoke('deepseek:reconnect'),
  forgetKey: () => ipcRenderer.invoke('deepseek:forget'),""",
    'preload methods')

# 2) 设置页按钮
sub('src/index.html',
    '<button class="ghost-btn" id="settingsClearKey" type="button">断开连接</button>',
    """<button class="ghost-btn" id="settingsReconnect" type="button" hidden>重新连接</button>
              <button class="ghost-btn" id="settingsClearKey" type="button">断开连接</button>
              <button class="ghost-btn is-danger" id="settingsForgetKey" type="button">删除 Key</button>""",
    'settings buttons')

# 3) app.js
sub('src/app.js',
    "  settingsClearKey: document.getElementById('settingsClearKey'),",
    """  settingsClearKey: document.getElementById('settingsClearKey'),
  settingsReconnect: document.getElementById('settingsReconnect'),
  settingsForgetKey: document.getElementById('settingsForgetKey'),""",
    'element cache')

sub('src/app.js',
    "  elements.settingsClearKey?.addEventListener('click', disconnectApi);",
    """  elements.settingsClearKey?.addEventListener('click', disconnectApi);
  elements.settingsReconnect?.addEventListener('click', reconnectApi);
  elements.settingsForgetKey?.addEventListener('click', forgetApi);""",
    'bind buttons')

sub('src/app.js',
    """async function disconnectApi() {
  const confirmed = window.confirm('断开后本机不再保存 DeepSeek Key，聊天会回到未配置状态。确认断开？');
  if (!confirmed) return;
  try {
    await window.deepseekApi?.clearKey?.();
    if (elements.settingsApiKey) {
      elements.settingsApiKey.value = '';
      elements.settingsApiKey.placeholder = '未配置 · 填入 sk- 开头的 Key';
    }
    setSettingsStatus(elements.settingsApiStatus, '已断开：本机 Key 已清除');
    window.dispatchEvent(new Event('yanjie:deepseek-cleared'));
  } catch (error) {
    setSettingsStatus(elements.settingsApiStatus, '断开失败：' + String((error && error.message) || error));
  }
}""",
    """function renderKeyButtons(config) {
  const hasKey = Boolean(config && config.hasKey);
  const off = Boolean(config && config.disconnected);
  if (elements.settingsClearKey) elements.settingsClearKey.hidden = !hasKey || off;
  if (elements.settingsReconnect) elements.settingsReconnect.hidden = !hasKey || !off;
  if (elements.settingsForgetKey) elements.settingsForgetKey.hidden = !hasKey;
  if (elements.settingsApiKey && hasKey) {
    elements.settingsApiKey.placeholder = config.keyMask
      ? `已保存 ${config.keyMask} · 留空则保持不变`
      : '已保存 · 留空则保持不变';
  }
}

async function disconnectApi() {
  const confirmed = window.confirm('断开后聊天暂停使用 DeepSeek，Key 仍保存在本机，随时可以「重新连接」。确认断开？');
  if (!confirmed) return;
  try {
    const config = await window.deepseekApi?.disconnectKey?.();
    renderKeyButtons(config);
    setSettingsStatus(elements.settingsApiStatus, '已断开：Key 仍保存在本机，可随时重新连接');
    window.dispatchEvent(new Event('yanjie:deepseek-changed'));
  } catch (error) {
    setSettingsStatus(elements.settingsApiStatus, '断开失败：' + String((error && error.message) || error));
  }
}

async function reconnectApi() {
  try {
    const config = await window.deepseekApi?.reconnectKey?.();
    renderKeyButtons(config);
    setSettingsStatus(elements.settingsApiStatus, '已重新连接');
    window.dispatchEvent(new Event('yanjie:deepseek-changed'));
  } catch (error) {
    setSettingsStatus(elements.settingsApiStatus, '重连失败：' + String((error && error.message) || error));
  }
}

async function forgetApi() {
  const confirmed = window.confirm('这会从本机永久删除已保存的 DeepSeek Key，下次需要重新粘贴。确认删除？');
  if (!confirmed) return;
  try {
    const config = await window.deepseekApi?.forgetKey?.();
    if (elements.settingsApiKey) {
      elements.settingsApiKey.value = '';
      elements.settingsApiKey.placeholder = '未配置 · 填入 sk- 开头的 Key';
    }
    renderKeyButtons(config);
    setSettingsStatus(elements.settingsApiStatus, '已删除本机保存的 Key');
    window.dispatchEvent(new Event('yanjie:deepseek-changed'));
  } catch (error) {
    setSettingsStatus(elements.settingsApiStatus, '删除失败：' + String((error && error.message) || error));
  }
}""",
    'disconnect fns')

# 打开设置时按状态渲染按钮
sub('src/app.js',
    "  fillSellerForm();\n  renderMcpList();",
    "  fillSellerForm();\n  window.deepseekApi?.getConfig?.().then(renderKeyButtons).catch(() => {});\n  renderMcpList();",
    'render buttons on open')

# 4) chat.js 监听与断开提示
sub('src/chat.js',
    "    window.addEventListener('yanjie:deepseek-cleared', async () => {",
    "    window.addEventListener('yanjie:deepseek-changed', async () => {",
    'chat listener name')

sub('src/chat.js',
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
    'chat disconnected badge')

sub('src/chat.js',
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
    'chat api-mode gate')
print('done')
