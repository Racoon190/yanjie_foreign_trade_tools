import io, json, os
base = 'plugin/yanjie-mcp'
os.makedirs(base + '/skills/yanjie-documents', exist_ok=True)
os.makedirs(base + '/server', exist_ok=True)

manifest = {
  "id": "yanjie-mcp",
  "name": "言界单据",
  "version": "1.0.0",
  "description": "读取言界（YanJie Desk）里的报价单/PI/发票/装箱单草稿，供 Agent 逐条复核，并在言界内输出检查结论。",
  "author": "Racoon190",
  "skills": [{"id": "yanjie-documents", "path": "skills/yanjie-documents"}],
  "mcpServers": {
    "yanjie": {
      "type": "local",
      "command": ["node"],
      "args": ["${PLUGIN_ROOT}/server/yanjie-mcp.js"],
      "transport": "stdio"
    }
  }
}
io.open(base + '/plugin.json', 'w', encoding='utf-8', newline='\n').write(json.dumps(manifest, ensure_ascii=False, indent=2))

skill = """---
name: yanjie-documents
description: 当用户要核对言界里正在制作的报价单、PI、商业发票、装箱单、合同、装船通知或汇票时使用；调用 yanjie_list_documents 找到单据，再用 yanjie_get_document 取全文逐条复核。
---

# 言界单据复核

## 什么时候用

用户提到「言界里的那张 PI」「刚做的报价单」「帮我按出口单据口径挑错」这类请求时用本技能。
本技能只读，不改言界里的数据。

## 工具

| 工具 | 用途 |
|---|---|
| `yanjie_list_documents` | 列出草稿：类型、单号、客户、贸易术语、行数、货值 |
| `yanjie_get_document {kind}` | 取完整 JSON：买卖双方、明细行、费用、付款条款、银行信息 |

`kind` 取值：`quote` 报价单、`pi` 形式发票、`ci` 商业发票、`pl` 装箱单、`sc` 商业合同、`sa` 装船通知、`draft` 汇票。

## 复核口径（按顺序）

1. **金额勾稽**：行金额 = 数量 × 单价；总额 = 货值 + 运费 + 保险（CIF/CFR）；定金比例与定金金额一致。
2. **条款自洽**：FOB/FCA 只到装运港，不该只填目的港；CIF/CFR 必须有目的港与保险；DDP 才含关税。
3. **要素完整**：买方名称与地址、目的港、付款方式与节点、交货期、有效期、银行受益人/SWIFT/账号。
4. **日期**：报价日期与有效期是否已过期；PI 的交货期是否与付款条件矛盾。
5. **口径统一**：币种与金额前缀一致；英文大写金额与数字一致；HS 编码位数合理。

## 输出

按「问题 / 依据 / 建议改法」三段列出，按严重程度排序；没有问题的项不要凑数。
只陈述单据里能看到的事实，不推测客户意图，不建议未经用户确认的价格。
"""
io.open(base + '/skills/yanjie-documents/SKILL.md', 'w', encoding='utf-8', newline='\n').write(skill)
print('plugin skeleton written')
