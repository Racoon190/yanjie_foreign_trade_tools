# 模拟客户测试数据

三套虚构客户数据，覆盖三种真实场景，用来测报价 → PI → 出口单据的排版、合计、模板与盖章。
公司名、人名、电话、邮箱全部虚构；金额只用于校验合计与排版。

| 场景 | 客户 | 条款 | 用途 |
|---|---|---|---|
| `ng-truck-cif` | Al Noor Trading LLC（尼日利亚/迪拜） | CIF Lagos，运费 + 保险 | 单车种、CIF 三段合计 |
| `tz-lighttruck-cif` | Tanzania One Food Products Ltd | CIF Tanga | 对应真实 ISUZU 厢式轻卡 PI 版式 |
| `ae-steel-fob` | Gulf Construct Supplies FZE | FOB Qingdao，钢材按吨 + 厢房按套 | 多行货描、不同单位、运费保险为 0 |

## 怎么用

**方式一：一键灌入（开发版）**

```powershell
npx electron tools/seed-mock.js 0   # 0/1/2 对应上面三套
```

会把买方、货描、条款、金额、单据补充信息一起写进界面，并导出 `mock-pi.png`、`mock-ci.png` 两张截图。

**方式二：手工填**

按 `customers.json` 里的 `pi` 字段逐项填「PI 形式发票」页签，`docs` 字段填「出口单据」页签的补充信息。

## 银行信息（可直接粘进 设置 → 报价方信息 → 收款账户）

**上海农商行**

```
Beneficiary Number:6812000011808
Beneficiary Name:Shandong Wanchi Group Co., Ltd.
Bank Name:Shanghai Rural Commercial Bank Co., Ltd.
SWIFT/BIC Code:SHRCCNSHXXX
Bank Address:No. 70, ZHONGSHAN Road(East-2), Huangpu District, Shanghai, China
Country/Region:China
(Note :Please include the following memo/message to receiver when making a payment: [Buyer Name] [Invoice/Contract Number] [Product])
```

**摩根大通香港**

```
SWIFT/BIC Code: CHASHKHH (CHASHKHHXXX * If 11 characters are required)
Account Number: 63007971917
Account Name:Shandong Wanchi Group Co., Ltd.
Bank Name: JPMorgan Chase Bank N.A., Hong Kong Branch
Bank Address: 18/F, 20/F, 22-29/F, CHATER HOUSE, 8 CONNAUGHT ROAD CENTRAL, HONG KONG
Country/Region: Hong Kong
Type of Account: Business Account
Bank Code: 007
Branch Code: 863* If paying from Hong Kong banks
```

粘进「粘贴银行信息自动解析」框，点「解析并保存」，会直接拆成收款人 / 开户行 / 账号 / SWIFT / 银行地址并落盘。
不想在这张单据上露账户，就在同一处关掉「在单据上显示收款账户」。

## 合计校验（用于人工核对）

| 场景 | 货值 | 运费 | 保险 | 合计 |
|---|---|---|---|---|
| ng-truck-cif | 104,000.00 | 2,600.00 | 120.00 | **106,720.00** |
| tz-lighttruck-cif | 18,500.00 | 1,450.00 | 58.00 | **20,008.00** |
| ae-steel-fob | 62,800.00 | 0 | 0 | **62,800.00** |
