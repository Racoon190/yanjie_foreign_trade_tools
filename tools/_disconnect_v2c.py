# -*- coding: utf-8 -*-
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
"""  return {
    hasKey: Boolean(key),
    keyMask: maskSecret(key),""",
"""  return {
    hasKey: Boolean(key),
    disconnected: Boolean(config.disconnected),
    connected: Boolean(key) && !config.disconnected,
    keyMask: maskSecret(key),""",
    'public config fields')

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
    return { ...publicDeepseekConfig(), kept: true };
  });

  ipcMain.handle('deepseek:reconnect', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const config = readDeepseekConfig();
    writeDeepseekConfig({ ...config, disconnected: false });
    return { ...publicDeepseekConfig() };
  });

  // 真正删除 Key 才写空，必须显式调用
  ipcMain.handle('deepseek:forget', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const config = readDeepseekConfig();
    writeDeepseekConfig({ ...config, apiKey: '', disconnected: false });
    abortAllDeepseek();
    return { ...publicDeepseekConfig(), removed: true };
  });""",
    'disconnect handlers')

io.open(p, 'w', encoding='utf-8').write(s)
print('handlers written')
