import io
p='package.json'; s=io.open(p,encoding='utf-8').read()
assert '"version": "1.12.7"' in s
s=s.replace('"version": "1.12.7"','"version": "1.12.8"',1); io.open(p,'w',encoding='utf-8',newline='\n').write(s)
p='src/index.html'; s=io.open(p,encoding='utf-8').read()
s=s.replace('v1.12.7','v1.12.8'); io.open(p,'w',encoding='utf-8',newline='\n').write(s)
p='CHANGELOG.md'; s=io.open(p,encoding='utf-8').read()
entry="""## v1.12.8 — 2026-12-03

- **换机器 / 换账号的可移植性**：WS 握手里的 `version` 改为读网关自报的 `appVersion`（原写死 0.39.3）；
  网关地址优先用凭据文件里的 `url`（换机器后端口不一定是 4097），取不到才回落默认地址。
- 凭据发现原本就会扫 `~/.accio/accounts/*/.accio/runtime/gateway-cli.json` 并按 mtime 排序、
  逐个用 `/health` 验通，所以同机换账号不会被旧账号的口令污染。

"""
i=s.index('## v1.12.7'); s=s[:i]+entry+s[i:]; io.open(p,'w',encoding='utf-8',newline='\n').write(s)
print('bumped')
