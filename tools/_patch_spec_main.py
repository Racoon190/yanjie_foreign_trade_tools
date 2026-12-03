import io
p='electron/main.js'
s=io.open(p,encoding='utf-8').read()

s=s.replace("const { accioChat } = require('./accio-chat');",
            "const { accioChat, MiniSocket } = require('./accio-chat');\nconst accioProtocol = require('./accio-protocol');",1)

old="""/* 走 Accio 自己那条对话通道"""
new="""/* 取当前可用的帧配置：指纹没变用缓存，变了或强制时跑探针矩阵重新认 */
async function currentAccioSpec(force = false) {
  const endpoint = await accioBridge.gatewayEndpoint();
  const auth = await accioBridge.authHeader();
  const appVersion = (accioBridge.status().lastProbe || {}).appVersion || '';
  const spec = await accioProtocol.ensureProfile({
    userDataDir: USER_DATA_DIR,
    connect: (url, headers) => new MiniSocket(url, headers),
    endpoint,
    authHeader: auth,
    appVersion,
    force,
  });
  return { spec, endpoint, auth, appVersion };
}

/* 走 Accio 自己那条对话通道"""
assert old in s
s=s.replace(old,new,1)

old="""    accioChat.configure({
      endpoint: await accioBridge.gatewayEndpoint(),
      token: await accioBridge.authHeader(),
      version: (accioBridge.status().lastProbe || {}).appVersion || '',
    });
    const out = await accioChat.ask({
      question,
      conversationId: options.conversationId || accioChat.status().conversationId || '',
    });
    return out;"""
new="""    const first = await currentAccioSpec();
    accioChat.configure({
      endpoint: first.endpoint,
      token: first.auth,
      version: first.appVersion,
      spec: first.spec,
    });
    const question2 = question;
    const context = options.conversationId || accioChat.status().conversationId || '';
    let out = await accioChat.ask({ question: question2, conversationId: context });
    // 握手类失败说明帧结构可能变了：强制重探一次再试
    if (!out.ok && /握手|STREAM_BINDING|WebSocket 被拒绝|超时/.test(String(out.error || ''))) {
      const retry = await currentAccioSpec(true);
      accioChat.configure({
        endpoint: retry.endpoint,
        token: retry.auth,
        version: retry.appVersion,
        spec: retry.spec,
      });
      out = await accioChat.ask({ question: question2, conversationId: context });
    }
    return out;"""
assert old in s
s=s.replace(old,new,1)

old="""        accioChat.configure({
          endpoint: await accioBridge.gatewayEndpoint(),
          token: await accioBridge.authHeader(),
          version: (bridge.lastProbe && bridge.lastProbe.appVersion) || '',
        });"""
new="""        const specInfo = await currentAccioSpec();
        accioChat.configure({
          endpoint: specInfo.endpoint,
          token: specInfo.auth,
          version: specInfo.appVersion,
          spec: specInfo.spec,
        });"""
assert old in s
s=s.replace(old,new,1)

old="""        stream = {
          ready: Boolean(state.ready),
          hasBinding: Boolean(state.hasBinding),
          connectionId: state.connectionId || '',
        };"""
new="""        stream = {
          ready: Boolean(state.ready),
          hasBinding: Boolean(state.hasBinding),
          connectionId: state.connectionId || '',
          spec: specInfo.spec
            ? { method: specInfo.spec.method, mode: specInfo.spec.mode, cached: Boolean(specInfo.spec.cached) }
            : null,
        };"""
assert old in s
s=s.replace(old,new,1)
io.open(p,'w',encoding='utf-8',newline='\n').write(s)
print('main wired to protocol spec')
