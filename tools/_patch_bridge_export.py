import io
p = 'electron/accio-bridge.js'
s = io.open(p, encoding='utf-8').read()
old = "module.exports = { start, stop, configure, status, probe, inferenceProbe, chat };"
new = """// 供 accio-chat 复用：直接拿现成的 Basic 头，避免重复扫描凭据文件
function authHeader() {
  const cred = tokenState();
  if (!cred || !cred.token) return '';
  return basicHeader({ username: cred.username || 'phoenix', token: cred.token });
}

module.exports = { start, stop, configure, status, probe, inferenceProbe, chat, authHeader, gatewayBase };"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('bridge exported authHeader')
