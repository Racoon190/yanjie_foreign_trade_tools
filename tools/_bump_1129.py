import io
p='package.json'; s=io.open(p,encoding='utf-8').read()
assert '"version": "1.12.8"' in s
s=s.replace('"version": "1.12.8"','"version": "1.12.9"',1); io.open(p,'w',encoding='utf-8',newline='\n').write(s)
p='src/index.html'; s=io.open(p,encoding='utf-8').read()
s=s.replace('v1.12.8','v1.12.9'); io.open(p,'w',encoding='utf-8',newline='\n').write(s)
p='CHANGELOG.md'; s=io.open(p,encoding='utf-8').read()
entry="""## v1.12.9 — 2026-12-03

- **每次 AI 复核后回读积分**：`finalize` 之后再打 `GET /subscription/message-credit`（messageId +
  conversationId），把 `consumedCredit / refundedCredit / netConsumedCredit` 显示在检查结果里，
  同时给出输入/输出 tokens。结算未落库时会重试 3 次（间隔 1.2 秒）。
- **MCP 自动登记**：启动时把随包的 `yanjie-mcp.js` 释放到 `<userData>/mcp/`，检查
  `~/.accio/accounts/*/mcp-servers/custom.json` 里有没有 `servers.yanjie`，缺了就补、路径变了就更新，
  写之前备份 `custom.json.yanjie-bak`；只碰这一个键。换机器 / 换账号 / Accio 升级后都自动跟上。
- 新增 IPC `mcp:status` / `mcp:register`，`ai:engine` 里带上 MCP 登记状态。

"""
i=s.index('## v1.12.8'); s=s[:i]+entry+s[i:]; io.open(p,'w',encoding='utf-8',newline='\n').write(s)
print('bumped 1.12.9')
