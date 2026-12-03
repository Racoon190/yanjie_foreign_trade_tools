# -*- coding: utf-8 -*-
"""给 DeepSeek API 加「断开连接」：清 Key + 立即生效。"""
import io, sys

def sub(path, old, new, label):
    s = io.open(path, encoding='utf-8').read()
    if old not in s:
        print('MISS', path, label)
        sys.exit(1)
    io.open(path, 'w', encoding='utf-8').write(s.replace(old, new, 1))
    print('ok  ', path, label)

# 1) preload
sub('electron/preload.js',
    "  testConnection: () => ipcRenderer.invoke('deepseek:test'),",
    "  testConnection: () => ipcRenderer.invoke('deepseek:test'),\n  clearKey: () => ipcRenderer.invoke('deepseek:clear'),",
    'preload clearKey')

# 2) 设置页按钮
sub('src/index.html',
    '<button class="ghost-btn" id="settingsTestKey" type="button">测试连接</button>',
    '<button class="ghost-btn" id="settingsClearKey" type="button">断开连接</button>\n              <button class="ghost-btn" id="settingsTestKey" type="button">测试连接</button>',
    'settings disconnect button')

# 3) app.js 绑定
sub('src/app.js',
    "  elements.settingsTestKey?.addEventListener('click', async () => {",
    """  elements.settingsClearKey?.addEventListener('click', async () => {
    const ok = window.confirm('断开后本机不再保存 DeepSeek Key，聊天会回到未配置状态。确认断开？');
    if (!ok) return;
    try {
      await window.deepseekApi?.clearKey?.();
      const input = document.getElementById('settingsApiKey');
      if (input) {
        input.value = '';
        input.placeholder = '未配置 · 填入 sk- 开头的 Key';
      }
      const status = document.getElementById('settingsApiStatus');
      if (status) status.textContent = '已断开：本机 Key 已清除';
      window.dispatchEvent(new Event('yanjie:deepseek-cleared'));
    } catch (error) {
      const status = document.getElementById('settingsApiStatus');
      if (status) status.textContent = '断开失败：' + String((error && error.message) || error);
    }
  });

  elements.settingsTestKey?.addEventListener('click', async () => {""",
    'app clear handler')

# 4) chat.js 立即刷新
sub('src/chat.js',
    "    await refreshEngine();",
    """    await refreshEngine();
    window.addEventListener('yanjie:deepseek-cleared', async () => {
      await loadConfig();
      renderConfigState();
      renderEngineState();
      updateHint();
      await refreshEngine();
    });""",
    'chat cleared listener')
print('done')
