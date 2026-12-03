import io

p = 'package.json'
s = io.open(p, encoding='utf-8').read()
assert '"version": "1.12.6"' in s
s = s.replace('"version": "1.12.6"', '"version": "1.12.7"', 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

p = 'src/index.html'
s = io.open(p, encoding='utf-8').read()
assert 'v1.12.6' in s
s = s.replace('v1.12.6', 'v1.12.7')
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

p = 'CHANGELOG.md'
s = io.open(p, encoding='utf-8').read()
entry = """## v1.12.7 — 2026-12-03

- **打通 Accio 对话通道（逆向结果落地）**：`electron/accio-chat.js`。链路是
  WS `ws://127.0.0.1:4097/websocket/connect?clientId=` → `{type:'hello'}` →
  `hello_ack{connectionId, streamBindingToken}` → `POST /chat/send-query`（带这两个字段）→
  `observeConversation` → 收 `finalize.payload.finalContent`。
  文档里写着「测试用回显」的 `POST /chat` 不是这条路，真正的入口是 `send-query`。
- **聊天与「检查单据」都改走 Accio**：`ai:ask` / `ai:check` 先走 Accio 对话通道，失败再按
  「允许 DeepSeek 兜底」开关决定是否用 DeepSeek；每条消息都会消耗 Accio 积分，并复用同一会话。
- 冒烟新增 `accio-chat-bind`（握手必须拿到 connectionId 与 ≥32 位绑定令牌）与
  `accio-chat-answer`（真发一条问，只在 `YANJIE_SMOKE_ACCIO=1` 时跑，避免日常冒烟烧积分）。
- 修掉 `authHeader()` 返回空导致 `/chat/send-query` 401 的问题（改为异步解析凭据）。

"""
marker = '## v1.12.6'
idx = s.index(marker)
s = s[:idx] + entry + s[idx:]
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('bumped to 1.12.7')
