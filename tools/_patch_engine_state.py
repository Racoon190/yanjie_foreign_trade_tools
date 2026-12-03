import io
p='electron/main.js'
s=io.open(p,encoding='utf-8').read()
old="""        inference: Boolean(inference.available),
        route: inference.route || '',
        reason: inference.reason || '',"""
new="""        // 对话通道握手成功即视为「可对话」：/chat 是回显接口，但 send-query 这条路是通的
        inference: Boolean(stream.ready && stream.hasBinding) || Boolean(inference.available),
        route: inference.available ? inference.route || '' : 'chat/send-query',
        reason: inference.reason || '',"""
assert old in s
s=s.replace(old,new,1)
io.open(p,'w',encoding='utf-8',newline='\n').write(s)

p='src/chat.js'
s=io.open(p,encoding='utf-8').read()
old="""      els.keyState.innerHTML = `<i></i>Accio 积分 · 网关直接回答${
        accio.tools ? ` · ${accio.tools} 个工具` : ''
      }`;"""
new="""      els.keyState.innerHTML = `<i></i>Accio 积分 · 网关直接回答${
        accio.tools ? ` · ${accio.tools} 个工具` : ''
      }`;"""
assert old in s
s=s.replace(old,new,1)
io.open(p,'w',encoding='utf-8',newline='\n').write(s)
print('engine state patched')
