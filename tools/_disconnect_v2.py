# -*- coding: utf-8 -*-
"""断开 = 只断连接，Key 继续留在本机；删除 Key 是独立动作。"""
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

# 1) 公开配置带 disconnected
sub(
"""  return {
    hasKey: Boolean(key),
    keyMask: maskSecret(key),""",
"""  return {
    hasKey: Boolean(key),
    disconnected: Boolean(config.disconnected),
    connected: Boolean(key) && !config.disconnected,
    keyMask: maskSecret(key),""",
    'public config fields')

# 2) 断开不再删 Key
sub(
"""  // 主动断开：清掉本机保存的 Key，聊天立刻回到「未配置」状态
  ipcMain.handle('deepseek:clear', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const config = readDeepseekConfig();
    writeDeepseekConfig({ ...config, apiKey: '' });
    for (const controller of deepseekRequests.values()) {
      try {
        controller.abort();
      } catch {
        /* 忽略 */
      }
    }
    deepseekRequests.clear();
    return { ...publicDeepseekConfig(), hasKey: false, cleared: true };
  });""",
"""  // 断开 = 停连接，Key 仍留在本机；下次点「重新连接」即可，不用重新粘贴
  ipcMain.handle('deepseek:disconnect', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const config = readDeepseekConfig();
    writeDeepseekConfig({ ...config, disconnected: true });
    abortAllDeepseek();
    return { ...publicDeepseekConfig(), disconnected: true, kept: true };
  });

  ipcMain.handle('deepseek:reconnect', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const config = readDeepseekConfig();
    writeDeepseekConfig({ ...config, disconnected: false });
    return { ...publicDeepseekConfig(), disconnected: false };
  });

  // 真正删除 Key 才写空，必须显式调用
  ipcMain.handle('deepseek:forget', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const config = readDeepseekConfig();
    writeDeepseekConfig({ ...config, apiKey: '', disconnected: false });
    abortAllDeepseek();
    return { ...publicDeepseekConfig(), hasKey: false, removed: true };
  });""",
    'disconnect handlers')

# 3) 保存配置视为重新连接
sub(
"""  ipcMain.handle('deepseek:save-config', (event, payload) => {""",
"""  ipcMain.handle('deepseek:save-config', (event, payload) => {
    // 重新保存即视为重新连接""",
    'save config comment')

# 4) 中止全部请求的公共函数
sub(
"""function registerDeepseekIpc() {""",
"""function abortAllDeepseek() {
  for (const controller of deepseekRequests.values()) {
    try {
      controller.abort();
    } catch {
      /* 忽略 */
    }
  }
  deepseekRequests.clear();
}

function registerDeepseekIpc() {""",
    'abortAllDeepseek helper')

# 5) 已断开时不要偷偷用 Key 回答
sub(
"""      const config = readDeepseekConfig();
      const apiKey = decryptSecret(config.apiKey);
      if (!apiKey) return { ok: false, reason: 'Accio 网关没有推理接口，且未配置 DeepSeek Key', engine: 'none' };""",
"""      const config = readDeepseekConfig();
      const apiKey = config.disconnected ? '' : decryptSecret(config.apiKey);
      if (config.disconnected) {
        return { ok: false, reason: '已断开 DeepSeek 连接（Key 仍保存在本机，可点「重新连接」）', engine: 'none' };
      }
      if (!apiKey) return { ok: false, reason: 'Accio 网关没有推理接口，且未配置 DeepSeek Key', engine: 'none' };""",
    'ai:ask gate')

io.open(p, 'w', encoding='utf-8').write(s)
print('main.js disconnect semantics updated')
