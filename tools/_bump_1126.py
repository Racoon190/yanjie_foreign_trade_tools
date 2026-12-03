import io

p = 'package.json'
s = io.open(p, encoding='utf-8').read()
assert '"version": "1.12.5"' in s
s = s.replace('"version": "1.12.5"', '"version": "1.12.6"', 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

p = 'src/index.html'
s = io.open(p, encoding='utf-8').read()
assert 'v1.12.5' in s
s = s.replace('v1.12.5', 'v1.12.6')
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)

p = 'CHANGELOG.md'
s = io.open(p, encoding='utf-8').read()
entry = """## v1.12.6 — 2026-12-03

- **报价单也能自检**：报价单预览下面新增「检查报价单」，与 PI / 出口单据同一套规则引擎。
  校验客户与联系人、目的港、汇率是否为 0、有效期天数、低于成本的行数、整单毛利是否为负、单号格式。
- **规则补强（PI 与单据通用）**：
  - 定金比例与定金金额是否对得上（30% × 总额 ≠ 定金金额 直接报错）；
  - 每行计量单位缺失、HS 编码位数可疑、行金额 ≠ 数量 × 单价；
  - FOB / FCA / EXW 只填了目的港没填启运港，提示术语与港口口径冲突；
  - 单据类型分流修正：报价单不会再误报 ETD / ETA / 收货人 / 毛重这类只有出口单据才有的条目。
- **修掉一个真实误报**：PI 单号改成 `WANCHI-PI-YYYYMMDD-NNN` 之后，旧规则仍在按 `PI-YYYYMMDD-NNN`
  校验，导致每张 PI 都被提示「单号不是标准格式」；现在两种格式都认，报价单认 `WANCHI-Q-…`。
- 冒烟新增 `doc-check-quote`（走 UI 跑一遍 + 直接验有效期与单号两条规则 + 断言不误报单据专属条目），
  共 47 条全部通过。

"""
marker = '## v1.12.5'
idx = s.index(marker)
s = s[:idx] + entry + s[idx:]
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('bumped to 1.12.6')
