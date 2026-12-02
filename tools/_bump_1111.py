import io
import json

root = 'C:/Users/Administrator/AccioWork/2026-12-02-11-17-52-734-121b6da7/repo/'

# package.json
p = root + 'package.json'
data = json.load(io.open(p, encoding='utf-8'))
data['version'] = '1.11.1'
io.open(p, 'w', encoding='utf-8', newline='').write(json.dumps(data, ensure_ascii=False, indent=2) + '\n')

# 界面里的版本号
p = root + 'src/index.html'
s = io.open(p, encoding='utf-8').read()
s = s.replace('v1.11.0', 'v1.11.1').replace('言界 1.11.0', '言界 1.11.1')
io.open(p, 'w', encoding='utf-8', newline='').write(s)

# CHANGELOG
p = root + 'CHANGELOG.md'
s = io.open(p, encoding='utf-8').read()
entry = '''## v1.11.1 — 2026-12-02

**修复与体验**

- 设置页「印章」分区重复出现、第二个不可用：删掉重复块；`escapeHtml` 未定义改为 `escapeAttribute`，并把 `renderLogos()` 补进打开设置的流程，LOGO 卡片和印章卡片都能正常显示。
- 银行信息粘贴解析只留在**设置 → 报价方信息 → 收款账户**里，报价页不再重复出现；按钮改成「解析并保存」，识别后直接落盘，不用再点一次保存。
- 报价页左右两栏之间加**可拖动分隔条**：拖动调宽窄、双击恢复默认，宽度记在本机；右侧预览太窄拖一下就行。
- 预览区支持**缩放**：Ctrl + 滚轮、右上角 − / ＋ 按钮、Ctrl +/- / 0 三种方式，比例记在本机（50%–200%）。
- 单据排版统一为一份 `paper-css.js`（屏幕与 PDF 同一套样式），修掉标签与值粘连、列不对齐、金额大写重复等问题。

'''
anchor = '## v1.11.0 — 2026-12-02'
if anchor not in s:
    raise SystemExit('changelog anchor missing')
s = s.replace(anchor, entry + anchor, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('bumped to 1.11.1')
