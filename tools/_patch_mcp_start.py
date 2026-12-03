import io
p='electron/main.js'
s=io.open(p,encoding='utf-8').read()
s=s.replace("scriptPath: mcpMcpPath()","scriptPath: path.join(USER_DATA_DIR, 'mcp', 'yanjie-mcp.js')",1)
old="app.whenReady().then(async () => {"
assert old in s
s=s.replace(old, old+"\n  ensureYanjieMcp();", 1)
io.open(p,'w',encoding='utf-8',newline='\n').write(s)
print('wired startup')
