# -*- coding: utf-8 -*-
import io, sys

p = 'src/app.js'
s = io.open(p, encoding='utf-8').read()

def sub(old, new, label):
    global s
    if old not in s:
        print('MISS:', label)
        sys.exit(1)
    s = s.replace(old, new, 1)
    print('ok  :', label)

sub(
    "  settingsTestKey: document.getElementById('settingsTestKey'),",
    "  settingsTestKey: document.getElementById('settingsTestKey'),\n  settingsClearKey: document.getElementById('settingsClearKey'),",
    'element cache',
)

sub(
    "  elements.settingsTestKey?.addEventListener('click', testApiSettings);",
    "  elements.settingsTestKey?.addEventListener('click', testApiSettings);\n  elements.settingsClearKey?.addEventListener('click', disconnectApi);",
    'bind clear',
)

sub(
    "async function testApiSettings() {",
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
}

async function testApiSettings() {""",
    'disconnectApi fn',
)

io.open(p, 'w', encoding='utf-8').write(s)
print('app.js disconnect wired')
