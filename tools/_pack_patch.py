import io

root = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/'


def patch(path, pairs):
    p = root + path
    s = io.open(p, encoding='utf-8').read()
    for old, new, label in pairs:
        if old not in s:
            raise SystemExit('missing in %s: %s' % (path, label))
        s = s.replace(old, new, 1)
    io.open(p, 'w', encoding='utf-8', newline='').write(s)
    print('patched', path)


# ---------- index.html：模板包按钮 + 标识分区 ----------
patch('src/index.html', [
    ("""            <button class="quote-tertiary-btn tpl-add-inline" id="tplAddInline" type="button">＋ 添加模板</button>""",
     """            <button class="quote-tertiary-btn tpl-add-inline" id="tplImportPack" type="button">导入模板包</button>
            <button class="quote-tertiary-btn tpl-add-inline" id="tplExportPack" type="button">导出模板包</button>
            <button class="quote-tertiary-btn tpl-add-inline" id="tplAddInline" type="button">＋ 添加模板</button>""",
     'pack buttons'),
    ("""          <section class="settings-section">
            <header>
              <h3>印章</h3>""",
     """          <section class="settings-section">
            <header>
              <h3>公司标识 LOGO</h3>
              <p>单据抬头用这枚 LOGO。不同公司或部门各存一个，点「设为当前」切换。</p>
            </header>
            <div class="seal-grid" id="logoGrid"></div>
            <p class="settings-status" id="logoStatus">LOGO 只存本机。</p>
            <div class="settings-actions">
              <input type="file" id="logoFile" accept="image/png,image/jpeg,image/webp" hidden />
              <button class="ghost-btn" id="logoUpload" type="button">上传新 LOGO</button>
            </div>
          </section>

          <section class="settings-section">
            <header>
              <h3>印章</h3>""",
     'logo section'),
])

# ---------- preload ----------
patch('electron/preload.js', [
    ("  openExportDir: () => ipcRenderer.invoke('export:dir:open'),",
     "  openExportDir: () => ipcRenderer.invoke('export:dir:open'),\n  savePack: (payload) => ipcRenderer.invoke('pack:save', payload),\n  openPack: () => ipcRenderer.invoke('pack:open'),",
     'preload pack'),
])

# ---------- main.js：模板包读写 ----------
patch('electron/main.js', [
    ("""  ipcMain.handle('export:dir:get', () => {""",
     """  ipcMain.handle('pack:save', async (_event, payload) => {
    try {
      const name = String((payload && payload.name) || '言界模板包.json').replace(/[\\\\/:*?"<>|]/g, '_');
      const dir = loadExportDirectory();
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, name);
      fs.writeFileSync(file, String((payload && payload.text) || ''), 'utf8');
      return { ok: true, path: file };
    } catch (error) {
      return { ok: false, message: String((error && error.message) || error) };
    }
  });

  ipcMain.handle('pack:open', async () => {
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      title: '选择言界模板包',
      filters: [{ name: '言界模板包', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true };
    try {
      const text = fs.readFileSync(result.filePaths[0], 'utf8');
      return { ok: true, text, path: result.filePaths[0] };
    } catch (error) {
      return { ok: false, message: String((error && error.message) || error) };
    }
  });

  ipcMain.handle('export:dir:get', () => {""",
     'pack ipc'),
])
