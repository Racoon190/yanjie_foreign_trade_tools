import io
p='electron/accio-bridge.js'
s=io.open(p,encoding='utf-8').read()
old="""function authHeader() {
  const cred = tokenState();
  if (!cred || !cred.token) return '';
  return basicHeader({ username: cred.username || 'phoenix', token: cred.token });
}"""
new="""async function authHeader() {
  const cred = await resolveAuth();
  return cred ? basicHeader(cred) : '';
}"""
assert old in s
s=s.replace(old,new,1)
io.open(p,'w',encoding='utf-8',newline='\n').write(s)

p='electron/main.js'
s=io.open(p,encoding='utf-8').read()
s=s.replace("accioChat.configure({ endpoint: accioBridge.gatewayBase(), token: accioBridge.authHeader() });",
            "accioChat.configure({ endpoint: accioBridge.gatewayBase(), token: await accioBridge.authHeader() });")
io.open(p,'w',encoding='utf-8',newline='\n').write(s)
print('auth header fixed')
