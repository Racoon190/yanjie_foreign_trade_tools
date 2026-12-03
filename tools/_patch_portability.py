import io

# 1) accio-chat：版本号从网关读到的 appVersion 走，别写死
p = 'electron/accio-chat.js'
s = io.open(p, encoding='utf-8').read()
s = s.replace(
"""  configure({ endpoint, token }) {
    const changed = endpoint !== this.endpoint || token !== this.token;
    this.endpoint = endpoint || '';
    this.token = token || '';""",
"""  configure({ endpoint, token, version }) {
    const changed = endpoint !== this.endpoint || token !== this.token;
    this.endpoint = endpoint || '';
    this.token = token || '';
    if (version) this.version = version;""", 1)

s = s.replace("""    this.listening = new Set();
    this.conversationId = '';""",
"""    this.listening = new Set();
    this.conversationId = '';
    // 握手里的 version 用网关自报的应用版本，换机器/升级后不会因为写死而失配
    this.version = '0.39.3';""", 1)

s = s.replace("""        socket.send({ type: 'hello', version: '0.39.3', clientId, clientType: 'desktop' });""",
"""        socket.send({ type: 'hello', version: this.version, clientId, clientType: 'desktop' });""", 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

# 2) accio-bridge：暴露「凭据文件里自带的网关地址」与「网关自报版本」
p = 'electron/accio-bridge.js'
s = io.open(p, encoding='utf-8').read()
s = s.replace("""async function authHeader() {""",
"""// 凭据文件里如果带 url，就以它为准（换机器时网关端口可能不是 4097）
async function gatewayEndpoint() {
  try {
    const cred = await resolveAuth();
    if (cred && cred.url && /^https?:\\/\\//i.test(cred.url)) return cred.url.replace(/\\/+$/, '');
  } catch {
    /* 落到默认地址 */
  }
  return gatewayBase();
}

async function authHeader() {""", 1)
s = s.replace("""module.exports = { start, stop, configure, status, probe, inferenceProbe, chat, authHeader, gatewayBase };""",
"""module.exports = {
  start,
  stop,
  configure,
  status,
  probe,
  inferenceProbe,
  chat,
  authHeader,
  gatewayBase,
  gatewayEndpoint,
};""", 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

# 3) main.js：把地址与版本传进对话通道
p = 'electron/main.js'
s = io.open(p, encoding='utf-8').read()
old = """    accioChat.configure({ endpoint: accioBridge.gatewayBase(), token: await accioBridge.authHeader() });"""
new = """    accioChat.configure({
      endpoint: await accioBridge.gatewayEndpoint(),
      token: await accioBridge.authHeader(),
      version: (bridge && bridge.lastProbe && bridge.lastProbe.appVersion) || '',
    });"""
assert old in s
s = s.replace(old, new, 1)

old = """        accioChat.configure({ endpoint: accioBridge.gatewayBase(), token: await accioBridge.authHeader() });"""
new = """        accioChat.configure({
          endpoint: await accioBridge.gatewayEndpoint(),
          token: await accioBridge.authHeader(),
          version: bridge.appVersion || '',
        });"""
assert old in s
s = s.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('portability patch applied')
