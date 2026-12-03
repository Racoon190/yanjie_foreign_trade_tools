import io

# package.json
p = 'package.json'
s = io.open(p, encoding='utf-8').read()
assert '"version": "1.12.4"' in s
s = s.replace('"version": "1.12.4"', '"version": "1.12.5"', 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

# index.html
p = 'src/index.html'
s = io.open(p, encoding='utf-8').read()
assert 'v1.12.4' in s
s = s.replace('v1.12.4', 'v1.12.5')
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

# CHANGELOG
p = 'CHANGELOG.md'
s = io.open(p, encoding='utf-8').read()
entry = """## v1.12.5 — 2026-12-03

- **图生模板（真的做了）**：添加模板现在收 jpg / jpeg / png / webp / bmp。图片先在本机拆版式（
  `nativeImage` 取像素 → 抹掉表格长线 → 行投影切文字行 → 行内按空白切块），再用 Windows 自带 OCR
  识别每块文字并猜绑定字段；识别不出来的块留空让用户自己指定，绝不编造字段名。
- **保存后就是可用模板**：原图当底版，绑定字段按识别出的坐标盖上去（字段空着时显示灰色提示），
  版式 100% 保真；换单据、改数据都实时跟着变，PDF 导出走同一张 DOM。
- **字段映射面板**：添加模板弹窗里新增预览图 + 逐块下拉（单号 / 日期 / 买方 / 合计 / 商品明细…），
  点一行高亮对应方块，填错可以直接改。
- **聊天报错可直接改道**：Accio 通道没有对话推理时，气泡里多一个「这次改用 DeepSeek 回答」按钮，
  一键打开兜底并重发，不用再翻设置页。
- 冒烟新增 `tpl-parse-image`、`imgtpl-render` 两条断言（样张 59 个文字块，绑定字段回显正确、
  模板删除后纸面能还原），全部 45 条通过。

"""
marker = '## v1.12.4'
idx = s.index(marker)
s = s[:idx] + entry + s[idx:]
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('bumped to 1.12.5')
