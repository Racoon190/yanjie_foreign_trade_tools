import io

# ---------- main.js：把草稿镜像到 <userData>/drafts/*.json ----------
p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()
anchor = "  ipcMain.handle('template:parse', async (_event, filePath) => {"
block = """  /* 草稿镜像：渲染进程存在 localStorage，外部 MCP / 脚本读不到；
     这里同步落一份 JSON，让「言界 MCP」这类外部通道能拿到同一份数据 */
  ipcMain.handle('draft:sync', (event, payload = {}) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('Unauthorized');
    const kind = String(payload.kind || '').replace(/[^a-z0-9_-]/gi, '');
    if (!kind) return { ok: false, message: '缺少单据类型' };
    const dir = path.join(USER_DATA_DIR, 'drafts');
    try {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${kind}.json`);
      fs.writeFileSync(
        file,
        JSON.stringify({ kind, savedAt: new Date().toISOString(), data: payload.data || {} }, null, 2),
        'utf8'
      );
      return { ok: true, file };
    } catch (error) {
      return { ok: false, message: String((error && error.message) || error) };
    }
  });

"""
assert anchor in s
s = s.replace(anchor, block + anchor, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

# ---------- preload：暴露 syncDraft ----------
p = 'electron/preload.js'
s = io.open(p, encoding='utf-8').read()
anchor = "  pathForFile: (file) => {"
block = "  // 草稿镜像给外部 MCP 用；失败不抛，避免影响保存\n  syncDraft: (kind, data) => ipcRenderer.invoke('draft:sync', { kind, data }).catch(() => ({ ok: false })),\n"
assert anchor in s
s = s.replace(anchor, block + anchor, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

# ---------- pi.js ----------
p = 'src/pi.js'
s = io.open(p, encoding='utf-8').read()
old = """      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(piState));"""
new = """      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(piState));
      window.desktop?.syncDraft?.('pi', piState);"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

# ---------- quote.js ----------
p = 'src/quote.js'
s = io.open(p, encoding='utf-8').read()
old = """      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(quoteState));"""
new = """      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(quoteState));
      window.desktop?.syncDraft?.('quote', quoteState);"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

print('draft sync wired')
