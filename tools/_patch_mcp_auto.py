import io

p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()

old = "const { accioChat } = require('./accio-chat');"
new = "const { accioChat } = require('./accio-chat');\nconst mcpRegister = require('./mcp-register');"
assert old in s
s = s.replace(old, new, 1)

# 启动时把 MCP 脚本落盘并自动登记
old = "/* 走 Accio 自己那条对话通道"
new = """/* 把随包的 MCP 脚本释放到用户数据目录，并自动登记到 Accio；
   换机器 / 换账号 / Accio 升级后都会在启动时重跑一次，缺了就补、路径变了就更新 */
function ensureYanjieMcp() {
  try {
    const source = path.join(__dirname, 'yanjie-mcp.js');
    const dir = path.join(USER_DATA_DIR, 'mcp');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'yanjie-mcp.js');
    fs.copyFileSync(source, target);
    const result = mcpRegister.ensure({
      scriptPath: target,
      command: process.execPath,
      environment: { ELECTRON_RUN_AS_NODE: '1' },
    });
    console.log('[mcp] 言界 MCP 登记：', JSON.stringify({ ok: result.ok, changed: result.changed, file: result.file }));
    return { ...result, scriptPath: target };
  } catch (error) {
    console.warn('[mcp] 自动登记失败：', (error && error.message) || error);
    return { ok: false, changed: false, reason: String((error && error.message) || error) };
  }
}

/* 走 Accio 自己那条对话通道"""
assert old in s
s = s.replace(old, new, 1)

# IPC + 引擎状态里带上 MCP 登记情况
old = """  ipcMain.handle('ai:engine', async (event) => {"""
new = """  ipcMain.handle('mcp:status', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const status = mcpRegister.status();
    return { ...status, scriptPath: mcpMcpPath() };
  });

  ipcMain.handle('mcp:register', (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    return ensureYanjieMcp();
  });

  ipcMain.handle('ai:engine', async (event) => {"""
assert old in s
s = s.replace(old, new, 1)

old = """    const config = readDeepseekConfig();
    return {
      accio: {
        stream,"""
new = """    const mcpStatus = (() => {
      try {
        const status = mcpRegister.status();
        return { registered: status.registered, file: status.file || '' };
      } catch {
        return { registered: false, file: '' };
      }
    })();
    const config = readDeepseekConfig();
    return {
      mcp: mcpStatus,
      accio: {
        stream,"""
assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('mcp auto-register wired')
