import io

p = 'src/app.js'
s = io.open(p, encoding='utf-8').read()


def rep(old, new, label):
    global s
    if old not in s:
        raise SystemExit('missing: ' + label)
    s = s.replace(old, new, 1)


rep("  settingsAccioCopy: document.getElementById('settingsAccioCopy'),",
    "  settingsAccioCopy: document.getElementById('settingsAccioCopy'),\n  settingsAccioAuto: document.getElementById('settingsAccioAuto'),",
    'elements')

rep("""  elements.settingsAccioToken.value = '';
  elements.settingsAccioToken.placeholder = cfg.token ? '已保存口令 · 留空则保持不变' : '粘贴 Accio 网关口令';""",
    """  elements.settingsAccioToken.value = '';
  elements.settingsAccioToken.placeholder = '留空即自动读取本机 Accio 口令，也可手动粘贴覆盖';""",
    'placeholder')

rep("""    const desc = info.running
      ? `桥接已启动 127.0.0.1:${port}${gw.reachable ? ` · Accio ${gw.appVersion || ''} · 工具 ${gw.tools || 0}` : ' · Accio 网关未连通'}`
      : '桥接未启动';""",
    """    const sourceLabel = {
      settings: '手动填写',
      local: '本机自动读取',
      env: '环境变量',
      none: '未找到',
    }[info.tokenSource || gw.tokenSource || 'none'] || '未知';
    const desc = info.running
      ? `桥接已启动 127.0.0.1:${port}${gw.reachable ? ` · Accio ${gw.appVersion || ''} · 工具 ${gw.tools || 0}` : ' · Accio 网关未连通'} · 口令${sourceLabel}`
      : '桥接未启动';""",
    'status desc')

rep("  elements.settingsAccioTest?.addEventListener('click', testAccioChannel);",
    "  elements.settingsAccioTest?.addEventListener('click', testAccioChannel);\n  elements.settingsAccioAuto?.addEventListener('click', useLocalAccioToken);",
    'listener')

helper = """
/* 口令不用用户去找：Accio 每次启动都把它写在本机 gateway-cli.json 里，
 * 这里清掉手动值，让桥接自动读取，再探一次。 */
async function useLocalAccioToken() {
  const gateway = elements.settingsAccioGateway?.value.trim() || 'http://127.0.0.1:4097';
  saveAccioChannel({ gateway, token: '' });
  if (elements.settingsAccioToken) elements.settingsAccioToken.value = '';
  setSettingsStatus(elements.settingsAccioStatus, '正在读取本机 Accio 口令…');
  try {
    const result = await window.desktop?.accioConfigure?.({ gatewayUrl: gateway, token: '' });
    const gw = (result && result.gateway) || {};
    if (gw.reachable) {
      setSettingsStatus(
        elements.settingsAccioStatus,
        `已用本机口令连上 Accio ${gw.appVersion || ''} · 工具 ${gw.tools || 0}`,
        'ok'
      );
    } else {
      setSettingsStatus(
        elements.settingsAccioStatus,
        (gw.error || '没读到本机口令') + '（确认 Accio Work 正在运行）',
        'error'
      );
    }
    await renderAccioChannel();
  } catch (error) {
    setSettingsStatus(elements.settingsAccioStatus, '读取失败：' + (error.message || error), 'error');
  }
}

async function saveAccioChannelSettings() {"""
rep("async function saveAccioChannelSettings() {", helper, 'helper')

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok')
