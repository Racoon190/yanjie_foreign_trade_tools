import io
p='CHANGELOG.md'
s=io.open(p,encoding='utf-8').read()
old="- 冒烟新增 `doc-check-quote`"
new="""- **草稿镜像 + 言界 MCP**：每次自动保存把草稿同步一份 JSON 到 `<userData>/drafts/`，
  并新增 `tools/yanjie-mcp.js`（stdio，零依赖）暴露 `yanjie_list_documents` / `yanjie_get_document`，
  外部 MCP 客户端（Accio Work 等）因此能读到言界里正在做的单据，再做逐条复核。
- 冒烟新增 `doc-check-quote`"""
assert old in s
s=s.replace(old,new,1)
io.open(p,'w',encoding='utf-8',newline='\n').write(s)
print('changelog ok')
