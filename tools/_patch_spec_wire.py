import io
p='electron/accio-chat.js'
s=io.open(p,encoding='utf-8').read()

s=s.replace("""  configure({ endpoint, token, version }) {""",
"""  configure({ endpoint, token, version, spec }) {""",1)
s=s.replace("""    if (version) this.version = version;""",
"""    if (version) this.version = version;
    if (spec && spec.ok) this.spec = spec;""",1)

old="""        socket.send({ type: 'hello', version: this.version, clientId, clientType: 'desktop' });"""
new="""        // 帧结构来自 accio-protocol 的实测结果；拿不到就用默认（hello / root / desktop）
        const spec = this.spec || { method: 'hello', mode: 'root', clientType: 'desktop' };
        const body = { clientId, clientType: spec.clientType || 'desktop' };
        if (this.version) body.version = this.version;
        socket.send(
          JSON.stringify(spec.mode === 'payload' ? { type: spec.method, payload: body } : { type: spec.method, ...body })
        );"""
assert old in s
s=s.replace(old,new,1)

s=s.replace("module.exports = { accioChat, AccioChat };","module.exports = { accioChat, AccioChat, MiniSocket };",1)
io.open(p,'w',encoding='utf-8',newline='\n').write(s)
print('accio-chat spec wired')
