# -*- coding: utf-8 -*-
"""设置页：允许 DeepSeek 兜底（默认关闭）。"""
import io, sys

def sub(path, old, new, label):
    s = io.open(path, encoding='utf-8').read()
    if old not in s:
        print('MISS', path, label)
        sys.exit(1)
    io.open(path, 'w', encoding='utf-8').write(s.replace(old, new, 1))
    print('ok  ', label)

sub('src/index.html',
"""            <div class="settings-actions">
              <button class="ghost-btn" id="settingsReconnect" type="button" hidden>重新连接</button>""",
"""            <label class="settings-check">
              <input type="checkbox" id="settingsFallback" />
              <span>允许用 DeepSeek 兜底<em>默认关闭。Accio 通道目前不提供对话推理；打开后聊天会消耗你自己的 DeepSeek 额度。</em></span>
            </label>
            <div class="settings-actions">
              <button class="ghost-btn" id="settingsReconnect" type="button" hidden>重新连接</button>""",
    'fallback checkbox')

sub('src/app.js',
"  settingsForgetKey: document.getElementById('settingsForgetKey'),",
"  settingsForgetKey: document.getElementById('settingsForgetKey'),\n  settingsFallback: document.getElementById('settingsFallback'),",
    'fallback element')

sub('src/app.js',
"  elements.settingsForgetKey?.addEventListener('click', forgetApi);",
"""  elements.settingsForgetKey?.addEventListener('click', forgetApi);
  elements.settingsFallback?.addEventListener('change', async () => {
    try {
      const config = await window.deepseekApi.setFallback(elements.settingsFallback.checked);
      renderKeyButtons(config);
      setSettingsStatus(
        elements.settingsApiStatus,
        config.fallback ? '已允许 DeepSeek 兜底：聊天会消耗你的 DeepSeek 额度' : '已关闭兜底：聊天只用 Accio 通道'
      );
      window.dispatchEvent(new Event('yanjie:deepseek-changed'));
    } catch (error) {
      setSettingsStatus(elements.settingsApiStatus, '切换失败：' + String((error && error.message) || error));
    }
  });""",
    'fallback binding')

sub('src/app.js',
"""function renderKeyButtons(config) {
  const hasKey = Boolean(config && config.hasKey);""",
"""function renderKeyButtons(config) {
  if (elements.settingsFallback) elements.settingsFallback.checked = Boolean(config && config.fallback);
  const hasKey = Boolean(config && config.hasKey);""",
    'fallback state')

io.open('src/chat.css', 'a', encoding='utf-8').write("""
.chat-thinking {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #6d7f77;
}

.chat-thinking em {
  font-style: normal;
  font-size: 11.5px;
}

.settings-check {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 10px 0 4px;
  font-size: 12px;
  color: #3d4c45;
  cursor: pointer;
}

.settings-check input {
  margin-top: 2px;
}

.settings-check em {
  display: block;
  margin-top: 2px;
  font-style: normal;
  font-size: 11px;
  color: #93a09a;
  line-height: 1.5;
}
""")
print('css appended')
