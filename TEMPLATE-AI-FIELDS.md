# 模板 AI 解析：字段 Schema 与置信度规则

版本 1.0 ｜ 2026-12-04 ｜ 供 #34 落地实现 ｜ 只出规则，不含代码
现有基线：`electron/image-template.js` 的 19 条 `FIELD_RULES`（图片）、`electron/main.js` 的 12 条 `detectDocFields`（PDF/Excel/CSV）

---

## 〇、三条总原则（先定这个，后面才有意义）

### 原则 1：AI 只出「指针」，不出「值」

AI 的输出**只有** `field → blockId + conf`，**没有任何字段值**。字段值一律由程序从那个 block 的原文里截取。

理由：只要允许模型输出值，就会出现「原文没有、模型补上了」的情况——PN 多一位、金额多一个零、原产国写成中国。而这类错误在单据上是**不可撤销**的：客户按错的 PI 付了款，改单要重开信用证。让 AI 返回 blockId，等于强制每个值都能回指到纸面上的某一行字，编造在结构上就不可能。

**唯一例外**：需要归一化的（日期格式、金额数字、术语枚举、币种代码）由程序按写死的规则转换，AI 无权参与。

### 原则 2：置信度不是唯一判据，结构校验有否决权

即使 `conf = 0.99`，只要结构校验不过，一律降级（见第三节）。典型：`qty × unitPrice ≠ amount`、CIF 却缺目的港、日期在 2020 年之前。分数是概率，算术是事实，事实优先。

### 原则 3：法律与合规字段永远要人工点头

原产国、声明条款、HS 编码、银行账号四类，**无论置信度多高都不自动填**，最多预填并强制标黄（见第六节）。

---

## 一、三类单据字段清单

「取值形态」列决定程序怎么从原文截值；「提取策略」列决定 AI 能不能碰。

### 1.1 抬头字段（报价单 + PI 共用）

| key | 中文名 | 必填 | 取值形态 | 同义写法（喂给 AI 的标签词） | 提取策略 |
|---|---|---|---|---|---|
| `docNo` | 单号 | 是 | 字母数字串，含 `-` | PI No. / Proforma Invoice No. / Invoice No. / Invoice # / Ref. No. / Reference / Our Ref. / Quotation No. / Quote No. / 单据号 / 报价单号 / 发票号 | **原文提取，禁止按规则重排**（单号一旦发给客户不能变，见 #3 结论） |
| `date` | 开立日期 / 报价日期 | 是 | 日期 | Date / Date of Issue / Invoice Date / Issue Date / Dated / 日期 / 开立日期 / 报价日期 | 原文提取 → 程序归一化 |
| `validity` | 有效期 | 是 | **日期 或 天数**（两种形态） | Valid until / Valid to / Validity / Expiry Date / 有效期 / 有效期至 | 原文提取；程序判断是日期还是 `30 days`，天数由程序加成到期日 |
| `seller` | 卖方 | 是 | 多行文本（公司名+地址+电话） | Seller / Exporter / Shipper / From / 卖方 / 供方 / 出口商 | 原文提取（区域） |
| `buyer` | 买方 | 是 | 多行文本 | Buyer / Importer / Messrs / To / 买方 / 需方 / 客户 | 原文提取（区域） |
| `buyerContact` | 联系人 | 建议 | 文本 | Contact / Contact Person / Attn / 联系人 | 原文提取 |
| `buyerPhone` | 电话 / WhatsApp | 建议 | 文本 | Tel / Phone / Mobile / WhatsApp / Number / 电话 | 原文提取 |
| `buyerEmail` | 邮箱 | 建议 | 邮箱 | Email / E-mail / 邮箱 | 原文提取 |
| `portLoading` | 装运港 | 条件必填（FOB/CFR/CIF/DDP） | 港口名 | Port of Loading / Loading Port / POL / Port of Shipment / 装运港 / 启运港 | 原文提取 |
| `placeOfShipment` | 装运地 | 条件必填（FCA/EXW） | 地点 | Place of Shipment / Place of Delivery / 装运地 / 交货地 | 原文提取 |
| `portDestination` | 目的港 | 条件必填（CFR/CIF/DDP） | 港口名 | Port of Destination / Port of Discharge / POD / Destination / 目的港 / 卸货港 | 原文提取 |
| `countryDestination` | 目的国 | 建议 | 国家名 | Country of Destination / Final Destination / 目的国 | 原文提取（**不得**由目的港推国家） |
| `tradeTerm` | 贸易术语 | 是 | **枚举**：EXW / FCA / FOB / CFR / CIF / DDP | Trade Term / Price Term / Delivery Term / Incoterm / Incoterms 2020 / 贸易术语 / 成交方式 | 原文提取 → 程序归一化到枚举；出现 CPT/CIP/DAP/DPU/FAS 标「不在支持列表」，**不得**就近映射 |
| `currency` | 币种 | 是 | **ISO 4217 三字母** | Currency / CCY / 币种 | 原文提取三字母直接采用；**只出现 `$` `€` `¥` 时置信度上限 0.6**（`$` 可能是 USD/CAD/AUD/MXN） |
| `payment` | 付款方式 | 是 | 长文本 | Payment / Payment Terms / Terms of Payment / 付款方式 / 付款条件 | 原文提取（整段，**不拆分不重组**） |
| `delivery` | 交货期 | 建议 | 文本 | Delivery Time / Delivery / Shipment Time / Lead Time / 交货期 / 装运期 | 原文提取 |
| `remarks` | 备注 | 否 | 长文本 | Remarks / Notes / 备注 / 说明 | 原文提取 |
| `buyerPO` | 买方订单号 | 条件必填（启用声明第 3 条时） | 文本 | Buyer's PO No. / Customer PO / Order No. / Your Order Ref. / 客户订单号 / 订单号 | 原文提取。**不得用 PI 号填充**（现 `pi.js` 即用 PI 号自证，属缺陷） |
| `countryOrigin` | 原产国 | 是 | 国家名 | Country of Origin / Origin / Made in / 原产国 / 产地 | **仅原文提取，缺失即留空**（见第六节） |
| `beneficiary` | 受益人（收款人） | 建议 | 文本 | Beneficiary / Beneficiary Name / Payee / 收款人 / 受益人 | 原文提取；**银行段落里的 Beneficiary 不得当作卖方** |

### 1.2 商品表字段（三张单共用）

| key | 中文名 | 必填 | 取值形态 | 同义写法 | 提取策略 |
|---|---|---|---|---|---|
| `items[].no` | 序号 | 否 | 整数 | No. / Item / S/N / 序号 | 原文提取 |
| `items[].description` | 品名 | 是 | 文本 | Description / Commodity / Goods / Product / Item / 品名 / 货物名称 / 产品 | 原文提取 |
| `items[].specification` | 规格型号 | 重卡/挂车必填 | 文本 | Specification / Spec / Model / Type / 规格 / 型号 / 配置 | 原文提取 |
| `items[].hsCode` | HS 编码 | 条件必填（报关用） | **6–10 位数字**（可带点） | HS Code / H.S. Code / Tariff Code / Commodity Code / 商品编码 / 税则号 | **仅原文提取，缺失即留空**（见第六节） |
| `items[].qty` | 数量 | 是 | 数字 | Qty / Quantity / Pcs / 数量 | 原文提取 |
| `items[].unit` | 单位 | 是 | 枚举：台/辆/套/件/吨 | Unit / UOM / 单位 | 原文提取 → 程序映射到枚举 |
| `items[].unitPrice` | 单价 | 是 | 金额（2 位小数） | Unit Price / Price / Rate / 单价 | 原文提取 |
| `items[].amount` | 金额 | 是 | 金额（2 位小数） | Amount / Total / Value / 金额 / 小计 | 原文提取 + **强制校验 `qty × unitPrice = amount`** |

### 1.3 报价单专有

| key | 中文名 | 必填 | 说明 |
|---|---|---|---|
| `quoteNo` | 报价单号 | 是 | 同 `docNo`，标题区常见 `QUOTATION` |
| `destination` | 目的港 | 是 | 报价单只有一个目的港，无装运港概念 |
| `discount` | 折扣 / 让价 | 否 | 只在开关打开时提取；**默认不提取**（对外不单列折扣） |
| `notes` | 备注 | 否 | 对应 `quote.js` 的 `notes` |

报价单**不需要**：HS 编码、银行信息、原产国、声明条款、受益人。解析器不要为这几项浪费算力。

### 1.4 出口单据（CI / PL / SC / SA / DR）

共性核心（CI 最全，其余为子集）：

| 组 | 字段 | 说明 |
|---|---|---|
| 抬头 | `invoiceNo`（默认取 PI 号）、`date`、`contractNo`、`lcNo`、`blNo` | `contractNo` 不得由 PI 号 `replace(/^PI/,'SC')` 生成（现 `docs.js` 的做法对 `WANCHI-PI-…` 无效） |
| 运输 | `vessel`、`voyage`、`etd`、`portLoading`、`portDestination` | |
| 当事方 | `shipper`、`consignee`、`notifyParty` | 三者**不得互相填充**：中间商贸易里 consignee ≠ buyer |
| 商品 | 同 1.2 | PL 额外需要 `packages`、`grossWeight`、`netWeight`、`measurement` |
| 保险 | `insurer`、`insuranceNo`、`coverage`、`insuranceRate`、`eta` | `coverage` 如 `ICC(A) + WAR RISK` 属险别，原文提取 |
| 原产地 | `coNo`、`coIssuer`、`originCountry` | 同上，仅原文提取 |
| 汇票 | `draftNo`、`draftTenor`、`draftPayee` | `AT SIGHT` / `30 DAYS AFTER SIGHT` 原文提取 |

---

## 二、置信度分级

总设计师定的 0.8 / 0.6 三档作为**默认基线**，我不改。但要**按字段加严**，理由：同样是 0.85 的置信度，错在 `remarks` 上是措辞问题，错在 `docNo` 上是废单。

| 档位 | 字段 | 自动填 | 标黄待确认 | 只给候选块 |
|---|---|---|---|---|
| **A 级：一字错即废单** | `docNo` `hsCode` `unitPrice` `amount` `qty` `currency` `tradeTerm` `date` `accountNo` `swift` `buyerPO` | ≥ 0.95 | 0.80 – 0.95 | < 0.80 |
| **B 级：错字需改单** | `seller` `buyer` `portLoading` `portDestination` `countryOrigin` `countryDestination` `payment` `validity` | ≥ 0.90 | 0.65 – 0.90 | < 0.65 |
| **C 级：措辞层** | `description` `specification` `unit` `delivery` `remarks` `notes` | ≥ 0.80 | 0.60 – 0.80 | < 0.60 |

补充三条：

1. **A 级字段一律不接受 OCR 糊字的"高置信"**。若该 block 的 OCR 文本含 `cleanLabel()` 会判为 junk 的字符，`conf` 直接乘 0.7。
2. **货币符号**（`$` `€` `¥`）作为币种来源时 `conf` 上限 0.60 —— 必然落进候选。
3. **声明条款**无视置信度，永远标黄（第六节）。

---

## 三、结构校验的否决权

以下任一条不通过，该字段**强制降一级**（自动填→标黄，标黄→候选）：

| 校验 | 判据 | 为什么 |
|---|---|---|
| 金额勾稽 | `qty × unitPrice` 与 `amount` 差的绝对值 > 0.02 | 审单最核心的不符点；差一分钱都要改单 |
| 合计勾稽 | `Σ items.amount` 与 `total` 不一致 | 同上 |
| 术语—港口匹配 | `FOB/CFR/CIF/DDP` 却无 `portLoading`；`CFR/CIF/DDP` 却无 `portDestination` | 交货点不明，银行会问 |
| 术语白名单 | `tradeTerm` 不在六值枚举内 | 出现 DAP/DPU 说明是别的模板，不能硬套 |
| 日期合理区间 | 早于 2020-01-01 或晚于今日 + 2 年 | 典型 OCR 误读（2026→2006） |
| 单号形态 | 长度 < 4 或不含任何数字 | 严重误读 |
| SWIFT 形态 | 不是 8 或 11 位、含数字开头的银行码 | 见第六节，只提示不修正 |
| 必填联动 | 有 `deposit` 比例但 `payment` 为空 | 付款条件不完整 |

---

## 四、优先级：分两层，不要混在一起比

总设计师建议「高置信 AI > 正则 > 低置信 AI」。方向对，但把两件事混在一个序里了——**绑定**（这段文字是什么字段）和**取值**（这个字段的值是什么）应该分开排。

### 4.1 绑定层（field → blockId）

| 序 | 来源 | 依据 |
|---|---|---|
| 1 | **人工确认过的绑定** | 用户点过一次就是事实，永不被覆盖 |
| 2 | **原文标签精确匹配** | 文本层/单元格里出现 `PI No.` 且紧邻值是代码串——这是无损信息，不是猜测 |
| 3 | **高置信 AI（≥ 该字段阈值）** | OCR 糊字时只有模型能靠上下文判断「Proforma lnvoice」是标签 |
| 4 | **正则弱匹配**（现 `FIELD_RULES`） | 只认关键词，词表外的同义写法会漏；作为兜底 |
| 5 | **低置信 AI** | 只进候选面板，不进字段 |

为什么"原文精确匹配"压在高置信 AI 之上：文本层是源文件字节，AI 是概率模型。同样的结论，前者可复现、后者不可复现；能可复现的就不该让位给不可复现的。

### 4.2 取值层

只允许一条链路：**原文 span →（可选）确定性归一化 → 字段值**。

- AI 不参与取值，只提供 blockId。
- 归一化只做四类：日期格式、金额数字（去千分位/去货币词）、术语枚举匹配、币种代码提取。规则写死在程序里。
- **禁止反算**：只有 `total` 与 `qty` 时不得倒推 `unitPrice`；只有 `qty × unitPrice` 时不得生成 `amount`（可以生成"建议值"并标黄，但必须明确标注是计算值，不是原文值）。

### 4.3 冲突处置

同一字段被绑定到多个 block：

| 情形 | 处置 |
|---|---|
| 两个 block 文本相同 | 取坐标靠上的，`conf` 不变 |
| 文本不同、来自同一来源 | 取 `conf` 高者，另一个进 `conflicts` 供人工看 |
| `Buyer` 与 `Consignee` 同时存在且不同 | **取 Buyer**，`consignee` 单独存，`conflicts` 里写明「中间商贸易可能不同」 |
| `Beneficiary` 同时出现在抬头与银行段 | 抬头段的按 `seller` 处理，银行段的按收款人处理，**分别绑定**，不得合并 |

---

## 五、人工订正与缓存

### 5.1 缓存键：两级，缺一不可

```
L1 = SHA256(文件字节) + schemaVersion + parserVersion      ← 同一份文件重复解析
L2 = 版式指纹 + schemaVersion                              ← 同一客户模板、不同数据的复用
```

**L2 是命中率的关键。** 客户每周发来的 PI 版式完全一样、数据不一样，按文件 hash 缓存等于每次都调 AI，token 白烧。版式指纹建议：

```
fingerprint = SHA256( blocks.map(b => `${b.text}|${round(b.x)}|${round(b.y)}`).join('\n') )
```

坐标取整到 1%（同版式的轻微扫描偏移不会破坏指纹），文本取 OCR 结果。**`schemaVersion` 必须参与两级键**——否则改字段定义后老的绑定会被套到新字段上，这是最隐蔽的一类错。

### 5.2 回写什么

| 用户动作 | 回写内容 | 效果 |
|---|---|---|
| 改字段**值** | `fieldLocks[key] = { manual: true, value, at }` | 下次同指纹不再覆盖该字段 |
| 改**绑定**（把某块指定为某字段） | `bindings[key] = { blockId, manual: true }` | 下次同指纹直接按块绑定，不问 AI |
| 整块丢弃（"这块不是字段"） | `rejectedBlocks[blockId] = true` | 下次不再把这块送进候选 |
| 整份模板确认 | `reviewed = true` | 该指纹下所有字段视为人工确认，永久锁定 |

### 5.3 「人工确认」的标记

三重表示，缺一不可：

1. 数据层：`fieldLocks[key].manual = true`
2. 界面层：字段旁显示「人工确认」小标，与「AI 识别 0.92」区分
3. 导出层：`doc-check` 的检查项里增加一条——**存在 `manual=false 且 conf < 阈值` 的字段时，导出前置提示**。理由：AI 认的字段会直接进报价与 PI，必须让用户在导出那一刻知道哪些数字没人看过。

### 5.4 缓存失效

- `schemaVersion` 变更 → 全部 L1/L2 失效，`fieldLocks` 保留（值还有效）但 `bindings` 作废（块可能变了）。
- 文件 SHA256 相同但 `parserVersion` 变了 → 重跑。
- 缓存按 `sha256` 存本地目录，单文件上限 512 KB，总容量超 50 MB 按最近最少使用淘汰。

---

## 六、禁止推断清单（硬约束，写进 prompt 与校验两头）

| 字段 | 允许 | 禁止 | 违反后果 |
|---|---|---|---|
| `countryOrigin` | 原文出现 `Country of Origin: China` / `Made in China` / `原产国：中国` 才取值 | 由卖方地址、公司名、语言、电话区号推断；缺省填 `China` | 构成虚构资质。现 `pi.js` 缺省兜底 `'China (CN)'`、`docs.js:184` 直接 `return 'CHINA'`，两处都要改 |
| 声明条款 | 整段原样提取，一字不改 | 改写、补全、翻译、按模板生成 | 法律文本，改写即篡改 |
| `hsCode` | 原文有数字才取 | 按车型猜（重卡 8704、挂车 8716 虽是常识，但常识不能进单据）；补位到 6/10 位 | 报关归类错误，罚款 |
| `accountNo` / `swift` | 原文提取 | 自动修 OCR 的 `0/O`、`1/l`、`5/S` | 钱打到错的账号，不可追回 |
| `unitPrice` / `amount` | 原文提取 | 反算、按折扣后总额倒挤 | 与明细勾稽不上，必被挑不符点 |
| `docNo` | 原文提取 | 按当前单号规则重新生成 | 已发客户的单号被改，对不上账 |
| `tradeTerm` | 六值枚举内的原文 | CPT/CIP/DAP/DPU/FAS 就近映射成 CIF/DDP | 交货责任划分错，争议时无法援引 Incoterms |
| `buyer` / `seller` | 原文提取 | 从邮箱域名、电话区号推公司或个人身份 | 主体错误，合同无效 |
| `validity` | 原文的日期或天数 | 用 `date + 30` 猜一个有效期 | 有效期是承诺，不能默认 |

**SWIFT 的特殊处理**：OCR 常把 `0` 认成 `O`。规则是**只校验不修正**——形态不符（非 8/11 位、首位是数字）时标黄并要求人工核对，绝不自动替换字符。理由是修正看起来对、实际上是在替客户改银行信息。

---

## 七、给 #34 的接口契约

请求只传文本块与归一化坐标，**不传文件、不传图像、不传整段 OCR 原文**：

```json
{
  "schemaVersion": "1.0",
  "docKind": "pi",
  "blocks": [
    { "id": "b7", "text": "PI No.", "x": 6.3, "y": 12.1, "w": 18.0, "h": 2.4 }
  ]
}
```

响应严格 JSON，**没有 value 字段**：

```json
{
  "schemaVersion": "1.0",
  "regions": [
    { "role": "header",     "x": 0, "y": 0,  "w": 100, "h": 34, "conf": 0.94 },
    { "role": "items",      "x": 0, "y": 34, "w": 100, "h": 40, "conf": 0.91 },
    { "role": "totals",     "x": 55, "y": 74, "w": 45, "h": 12, "conf": 0.88 },
    { "role": "declaration","x": 0, "y": 86, "w": 100, "h": 14, "conf": 0.83 }
  ],
  "bindings": [
    { "field": "docNo", "blockId": "b7",  "conf": 0.97, "reason": "label 'PI No.' with adjacent code" },
    { "field": "date",  "blockId": "b12", "conf": 0.93, "reason": "label 'Date'" }
  ],
  "conflicts": [
    { "field": "buyer", "blockIds": ["b20","b26"], "why": "Buyer 与 Consignee 文本不同" }
  ],
  "unsupported": [
    { "field": "tradeTerm", "value": "DAP", "why": "术语不在支持列表" }
  ]
}
```

约束：

- 20s 超时、失败不弹框、回落本地并**明示「本次为本地识别」**（不要静默降级让用户以为 AI 跑过了）。
- 同一 `conflicts` / `unsupported` 非空时，界面上必须出现，不能只写日志。
- `regions` 用于限定搜索域：`docNo`/`date` 只在 `header` 找，`amount` 只在 `items`/`totals` 找。字段落在域外即降一级。

---

## 八、待 Racyn 审定

1. **A 级字段的 0.95 阈值**是否接受（总设计师原定 0.8）。加严的理由是「一字错即废单」，但代价是更多字段需要人工点一下。
2. **`buyerPO` 是否列为必填**。列了才能修声明第 3 条的「用 PI 号自证」，但客户单据上不一定有 PO 号。
3. **`specification` 对重卡是否必填**。马力/驱动/排放是报价的核心，缺了客户看不懂；但有些模板把它写在品名里（如 `OMANEST-A6 系列重型卡车 6×4`），强行分列会造成重复。
4. **版式指纹的坐标精度 1%** 是否够。扫描件有倾斜时可能不稳，可放宽到 2%，但会降低区分度。
