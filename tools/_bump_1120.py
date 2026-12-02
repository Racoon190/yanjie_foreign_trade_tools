# -*- coding: utf-8 -*-
"""v1.12.0 版本号与更新日志。"""
import io, json, re

# package.json
pkg = json.load(io.open('package.json', encoding='utf-8'))
pkg['version'] = '1.12.0'
io.open('package.json', 'w', encoding='utf-8').write(json.dumps(pkg, ensure_ascii=False, indent=2) + '\n')

# index.html 版本串
h = io.open('src/index.html', encoding='utf-8').read()
h = h.replace('v1.11.1', 'v1.12.0')
io.open('src/index.html', 'w', encoding='utf-8').write(h)

entry = """## v1.12.0 — 2026-12-02

**对话改成 Accio 优先**

- 对话页左上角改成三个入口：**Accio（默认）**、DeepSeek API、网页版。Accio 模式会先真实探测本机网关：报出连没连上、工具数、有没有推理路由，再把「这条是谁答的」写在气泡下方，不假装。
- 去掉首页四张快捷提示卡（翻译客户邮件 / 写报价邮件 / 还价谈判话术 / 检查报价合理性），只留纯聊天。
- 「带入报价摘要」换成**带入单据**：报价单、PI、商业发票、装箱单、商业合同、装船通知、汇票任选，带进去的是当前真实数据摘要（金额、件重尺、船期），不是模板。

**单据检查**

- PI 与出口单据的预览下方新增**检查单据**：先跑本地规则（金额勾稽、贸易术语与运费保险是否匹配、日期顺序、件重尺、单号与信用证要素、买方联系方式格式），再让 AI 补充业务判断。AI 默认走 Accio 通道，网关没有推理接口时自动用 DeepSeek，并在面板里注明是谁查的。
- 每条问题都能点，点一下跳到对应输入框并高亮。

**保险费与字段校验**

- 保险费默认**货值 × 110% × 0.1%** 自动算（和定金一样实时联动），也可以切「手填」；直接在输入框改数字会自动切到手填，不会和公式打架。
- 电话、邮箱、网址、SWIFT 等字段加了格式提醒：不符合格式时在字段下方给出示例，不拦着继续填。
- 设置页新增「公司网址」，会随公司名一起印在 PI 与出口单据抬头。

**其它**

- 去掉重复引入的 `seals.css` / `seals.js`。
- 冒烟新增 7 组断言：Accio 默认模式、Accio 引擎真实探测、带入单据、保险自动计算、字段格式校验、单据规则检查、AI 复核回退。

"""
c = io.open('CHANGELOG.md', encoding='utf-8').read()
if '## v1.12.0' not in c:
    c = c.replace('# 更新日志\n\n', '# 更新日志\n\n' + entry, 1)
    io.open('CHANGELOG.md', 'w', encoding='utf-8').write(c)
print('bumped to 1.12.0')
