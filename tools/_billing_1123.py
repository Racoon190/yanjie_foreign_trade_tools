# -*- coding: utf-8 -*-
"""1) 默认不用 DeepSeek 兜底，只有用户显式同意才走；2) 发送后必须有「正在思考」反馈。"""
import io, sys

def sub(path, old, new, label):
    s = io.open(path, encoding='utf-8').read()
    if old not in s:
        print('MISS', path, label)
        sys.exit(1)
    io.open(path, 'w', encoding='utf-8').write(s.replace(old, new, 1))
    print('ok  ', label)

# ---------------- main.js ----------------
sub('electron/main.js',
"""    hasKey: Boolean(key),
    disconnected: Boolean(config.disconnected),""",
"""    hasKey: Boolean(key),
    disconnected: Boolean(config.disconnected),
    fallback: Boolean(config.fallbackToDeepseek),""",
    'public fallback flag')

sub('electron/main.js',
"""  ipcMain.handle('deepseek:reconnect', (event) => {""",
"""  // 是否允许用 DeepSeek 兜底：默认关闭，避免在用户不知情时消耗他的额度
  ipcMain.handle('deepseek:set-fallback', (event, enabled) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const config = readDeepseekConfig();
    writeDeepseekConfig({ ...config, fallbackToDeepseek: enabled === true });
    return { ...publicDeepseekConfig() };
  });

  ipcMain.handle('deepseek:reconnect', (event) => {""",
    'set-fallback ipc')

sub('electron/main.js',
"""      const config = readDeepseekConfig();
      const apiKey = config.disconnected ? '' : decryptSecret(config.apiKey);
      if (config.disconnected) {
        return { ok: false, reason: '已断开 DeepSeek 连接（Key 仍保存在本机，可点「重新连接」）', engine: 'none' };
      }
      if (!apiKey) return { ok: false, reason: 'Accio 网关没有推理接口，且未配置 DeepSeek Key', engine: 'none' };""",
"""      const config = readDeepseekConfig();
      if (!config.fallbackToDeepseek) {
        return {
          ok: false,
          code: 'NO_ACCIO_INFERENCE',
          engine: 'none',
          reason: 'Accio 通道当前不提供对话推理，这条没有发送。如果允许自费使用 DeepSeek，请在设置里打开「允许 DeepSeek 兜底」。',
        };
      }
      const apiKey = config.disconnected ? '' : decryptSecret(config.apiKey);
      if (config.disconnected) {
        return { ok: false, reason: '已断开 DeepSeek 连接（Key 仍保存在本机，可点「重新连接」）', engine: 'none' };
      }
      if (!apiKey) return { ok: false, reason: '已允许 DeepSeek 兜底，但本机还没保存 Key', engine: 'none' };""",
    'ai:ask fallback gate')

sub('electron/main.js',
"""      const config = readDeepseekConfig();
      const apiKey = decryptSecret(config.apiKey);
      if (!apiKey) {
        return {
          ok: false,
          engine: 'none',
          reason: probe.available ? 'Accio 返回内容无法解析' : `Accio 网关${probe.reason || '没有推理接口'}；也没配置 DeepSeek Key`,
        };
      }""",
"""      const config = readDeepseekConfig();
      if (!config.fallbackToDeepseek) {
        return {
          ok: false,
          engine: 'none',
          reason: 'Accio 通道不提供推理，AI 复核未执行（可在设置里允许 DeepSeek 兜底）',
        };
      }
      const apiKey = decryptSecret(config.apiKey);
      if (!apiKey) {
        return { ok: false, engine: 'none', reason: '已允许 DeepSeek 兜底，但本机还没保存 Key' };
      }""",
    'ai:check fallback gate')

# ---------------- preload ----------------
sub('electron/preload.js',
"  reconnectKey: () => ipcRenderer.invoke('deepseek:reconnect'),",
"  reconnectKey: () => ipcRenderer.invoke('deepseek:reconnect'),\n  setFallback: (enabled) => ipcRenderer.invoke('deepseek:set-fallback', enabled),",
    'preload setFallback')

print('backend done')
