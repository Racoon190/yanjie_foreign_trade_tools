# 卡车 / 工程机械部版：标签六语定稿 + 公式口径问题

**task #109 · 2026-12-07 · 言界·外贸单据口径**
下游：#94（引擎）、#108（版式）。本文件只给词与键名，不含 CSS、不定像素。

---

## 一、六语标签（16 条，已入 `terms.json` → `groups.卡车版`）

| 用途 | 键名 | zh | en | es | fr | ru | ar |
|---|---|---|---|---|---|---|---|
| 采购价来源·工厂 | `truckSrcWorks` | **工厂价 / 出厂价** | Ex-Works Price | Precio de Fábrica | Prix Départ Usine | Цена с завода | سعر أرض المصنع |
| 采购价来源·FOB | `truckSrcFob` | **FOB 价** | FOB Price | Precio FOB | Prix FOB | Цена FOB | سعر FOB |
| 含税 | `truckTaxIncluded` | **含税** | Tax Included | Impuesto Incluido | Taxes Incluses | С НДС | شامل الضريبة |
| 含证书 | `truckCertIncluded` | **含证书** | Certificate Included | Certificado Incluido | Certificat Inclus | С сертификатом | شامل الشهادة |
| 数量 | `truckQty` | **数量** | Quantity | Cantidad | Quantité | Количество | الكمية |
| 国内陆地运输费用 | `truckInland` | **国内陆地运输费用** | Inland Haulage | Transporte Terrestre Nacional | Transport Terrestre National | Внутренняя наземная перевозка | النقل البري المحلي |
| 出口报关费 | `truckCustoms` | **出口报关费** | Export Customs Clearance | Despacho de Aduana de Exportación | Dédouanement à l'Exportation | Экспортное таможенное оформление | التخليص الجمركي للتصدير |
| 许可证费 | `truckLicence` | **许可证费** | Export Licence Fee | Tasa de Licencia de Exportación | Redevance de Licence d'Exportation | Сбор за экспортную лицензию | رسوم رخصة التصدير |
| 港杂 | `truckLocalCharges` | **港杂** | Local Charges | Gastos Locales | Frais Locaux | Местные расходы | المصاريف المحلية |
| 港杂·明细一 | `truckLcThc` | **码头作业费** | Terminal Handling Charge (THC) | Tasa de Manipulación en Terminal (THC) | Redevance de Manutention Portuaire (THC) | Терминальная обработка (THC) | رسوم المناولة في المحطة (THC) |
| 港杂·明细二 | `truckLcHandling` | **递载费** | Handling Charge (per B/L) | Gastos de Manipulación (por B/L) | Frais de Manutention (par B/L) | Расходы на обработку (за коносамент) | رسوم المناولة (لكل بوليصة) |
| 港杂·明细三 | `truckLcCustoms` | **报关费** | Customs Declaration | Declaración en Aduana | Déclaration en Douane | Таможенное декларирование | البيان الجمركي |
| 计费单位 | `truckBasisRt` | **计费吨（RT）** | Revenue Ton (RT) | Tonelada de Flete (RT) | Tonne de Fret (RT) | Расчётная тонна (RT) | طن الإيراد (RT) |
| 保险档一 | `truckInsRate11` | **出厂价 × 1.1‰（默认）** | Ex-Works Value × 1.1‰ (default) | Valor de Fábrica × 1,1‰ (por defecto) | Valeur Départ Usine × 1,1‰ (par défaut) | Цена с завода × 1,1‰ (по умолчанию) | قيمة أرض المصنع × 1.1‰ (افتراضي) |
| 保险档二 | `truckInsRate10` | **出厂价 × 千分之十（10‰）** | Ex-Works Value × 10‰ | Valor de Fábrica × 10‰ | Valeur Départ Usine × 10‰ | Цена с завода × 10‰ | قيمة أرض المصنع × 10‰ |
| 免责标注 | `truckDisclaimer` | **本计算口径仅适用于卡车 / 工程机械部** | This calculation method applies only to the Truck & Construction Machinery Division. | Este método de cálculo se aplica únicamente a la División de Camiones y Maquinaria de Construcción. | Cette méthode de calcul ne s'applique qu'à la Division Camions et Engins de Construction. | Данная методика расчёта применяется только для подразделения грузовых автомобилей и строительной техники. | تنطبق طريقة الحساب هذه على قسم الشاحنات وآلات الإنشاء فقط. |

### 「数量」为什么不复用现成的 `qty`（实测踩到的）

`商品表.qty` 的值是 `数量 / Quantity`，看着正好能用。但 `paperLabel` **按 key 名查词、组名不参与**，而 quote 桶里的 `qty` 已经被表头缩写占了：

```
取 qty → QTY / CANT. / QTÉ / КОЛ-ВО     ← 表头缩写，不是 Quantity
取 truckQty → Quantity / Cantidad / Quantité / Количество   ✓
```

所以新建 `truckQty`。**这类遮蔽不报错**：界面照常显示，只是显示的是缩写——和之前几类哑弹一样，只能靠逐键取词验出来。

### 六级术语代码：**不译**

`EXW / FCA / FOB / CIF / CFR / DDP` 是 Incoterms 2020 的官方三字母代码，ICC 不提供译版，各国海关与银行一律按英文代码核对。**纸面只印代码**，任何语种都不加译名。

界面上的中文说明（「工厂交货」「装运港船上交货」等）沿用 `quote.js:TERM_RULES[].note` 现值，本轮不新增 6×6=36 条词条——设置面板界面目前只有中英，为它铺六语是浪费；将来界面多语时再补，届时词条一次补齐即可。

---

## 二、三个判断题

### 1. `递载费` 的英文 —— 用 `Handling Charge (per B/L)`，**不敢写成 THC**

**结论：`Handling Charge (per B/L)`。**

理由与保留意见：

- Racyn 的公式里港杂有两项按票收的钱：`550 RMB 递载费/BL` 和 `100 RMB 报关费/票`。而 `30 RMB/RT` 那一项已经是我判定的 **THC（码头作业费）**——按计费吨收，正是 THC 的标准计费方式。
- 因此 550/BL 这一项**不能再叫 THC**，否则同一张单上两项都叫 THC，客户与货代都会问「到底哪项是码头费」。英文只能给一个中性的、按票计收的操作费名：`Handling Charge (per B/L)`。
- **「递载费」不是行业标准词**，我从 550/BL 这个价位反推不出它确切是什么（文件费 Disbursement/Document Fee 通常 300–500/票、订舱费 Booking Fee 常见 500/票、操作费 550/票，三者都可能）。**这是猜测，不是结论。**

标 **待 Racyn 确认**：550/BL 到底是文件费、订舱费还是操作费。确认后我把英文换成该项目的行业词（`Document Fee per B/L` / `Booking Fee per B/L` / `Handling Charge per B/L`），中文仍保留「递载费」不变。

**中文不改成「码头操作费」**——那是他的原词，改了他自己会对不上自己的成本表。

### 2. `港杂` 的英文 —— **`Local Charges`**

三个候选的实际含义：

| 候选 | 实际含义 | 是否适用 |
|---|---|---|
| `Port Charges` | 港口使费（港务局收的港建费、靠泊费等），范围窄 | ✗ 装不下报关费与文件费 |
| `Origin Charges` | 起运地费用，与目的地费用相对 | △ 对，但通常出现在运费报价表里，与 Destination 成对 |
| **`Local Charges`** | **起运港本地各杂费的总称，货代报价单的标准栏名** | **✓** |

Racyn 的港杂 = 码头作业费 + 递载费 + 报关费，是典型的**起运港本地费用打包**，正是 `Local Charges` 的定义。选它。

`Origin Charges` 也能用，但它与 `Destination Charges` 成对出现，单独印会让客户问「目的地的呢」。`Local Charges` 更中性且是货代行业默认说法。

`Port Charges` 明确排除：它不含报关服务。

### 3. `RT` 要不要解释 —— **要，中文写「计费吨（RT）」**

RT = Revenue Ton（计费吨），运费计费单位，**取体积吨（CBM）与重量吨（MT）中较大者**。

中文必须解释，两个原因：
1. `30 RMB/RT` 单看 RT，国内客户容易读成「吨」而与实际重量混；
2. 本套公式里海运费就是「体积或重量取大 × 单位运费」，与 RT 定义**完全同源**——写清「计费吨」能让客户看懂这两处是同一个口径，不会问「为什么运费按重量、港杂按体积」。

英文用 `Revenue Ton (RT)` 全称带缩写，其余语种同理（Tonelada de Flete / Tonne de Fret / Расчётная тонна / طن الإيراد）。

---

## 三、免责标注：**只进界面，绝不进纸面**

| 位置 | 定稿 |
|---|---|
| 界面顶栏（中文） | 本计算口径仅适用于卡车 / 工程机械部 |
| 界面顶栏（英） | This calculation method applies only to the Truck & Construction Machinery Division. |
| **客户纸面** | **不印** |

**为什么不进纸面**：这句话是给填单的人看的，防止把卡车版口径套到钢材、光伏等其他品类上。印到给客户的报价单上，客户会读到「这家公司还有别的口径」，进而怀疑本单价格是不是也套错了算法。**对内是免责，对外是自曝其短。**

若 Racyn 要纸面也有免责，那应是另一句针对价格条件的（如「报价有效期与条件见备注」），不能是这句内部分工说明。

---

## 四、公式口径问题（六条，前三条会直接影响金额）

### ⚠ 问题 1：CFR 公式与你的手写笔记矛盾，文字版会重复计海运费

| 来源 | 写法 |
|---|---|
| 你手写的那张纸 | **`CFR: CIF - 保险`** |
| 本轮文字消息 | **`CFR＝CIF+海运费+利润`** |

**文字版是错的**，两个理由：

1. **CFR 不含保险**。Incoterms 2020：CFR = Cost and Freight（成本加运费），**保险由买方投保**；CIF = CFR + Insurance。所以 `CFR = CIF − 保险费`。写成 `CIF + …` 等于倒扣了保险，客户付了保险却拿的是 CFR 单——银行一查就是不符点。
2. **CIF 已含海运费**。CIF = FOB + 保险费 + 海运费。再 `+ 海运费` 是**收第二遍**。

**正确写法（与手写笔记一致）**：

```
CFR = FOB + 海运费           （= CIF − 保险费）
```

标 **待 Racyn 确认**。这条不确认就实现，出来的 CFR 报价会比 CIF 还高，而 CFR 本应比 CIF 便宜（不含保险）。

### ⚠ 问题 2：每层都「+利润」会变成利润复利

你的公式里 EXW / FCA / FOB / CFR / DDP 五层各自都有「+利润（可选填，也可选按率加）」。

按字面实现，利润会被反复加成。举例：工厂价 100,000，利润率 10%

```
EXW = 100,000 × 1.1            = 110,000
FCA = (110,000 + 5,000 + 100) × 1.1 = 126,610
FOB = (126,610 + 13,000 + 5,000 + 3,000) × 1.1 = 162,371
CFR = … 再 × 1.1
DDP = … 再 × 1.1
```

最终约 **196,000**，而「成本合计 + 一次 10%」（约 126,000 × 1.1 = 139,000）差出一大截。**客户会问为什么 DDP 比成本高 96%。**

**建议口径（唯一结论）**：利润**只在最终报价层加一次**，各中间层只累计成本。「可选填」= 填固定金额，「按率加」=「成本合计 × (1 + 利润率)」，都只作用一次。

标 **待 Racyn 确认**。如果他确实要每层加，那是他的商业定价策略，但必须让他知道这是复利，界面应显示实际加成倍数。

### ⚠ 问题 3：港杂默认 3000 与明细 680 对不上

```
港杂 = 30 RMB/RT × RT数 + 550 RMB/BL × 票数 + 100 RMB/票 × 票数
1 台起重机、1 RT、1 票：30 + 550 + 100 = 680
你的默认值：3000        差额 2,320，无归属
```

两种可能，必须选一个：

- **A. 3000 是覆盖值**（明细只是参考，实际按客户/港口不同填 3000）→ 明细改费率不影响总额，界面要明说「港杂为总额，可展开看参考构成」。
- **B. 3000 是明细之和的预估**（按多台车、多票算出来的）→ 那就该由明细自动算出，而不是硬编码 3000，否则改明细不改总额，账又是错的。

**我建议 A**（与现有「默认值可改」的做法一致，且明细仅供理解构成），但**必须界面标清「总额以下方输入为准，明细为参考」**，否则客户/填单人按明细加总发现不等于港杂，会以为算错。

标 **待 Racyn 确认**。

### 问题 4：保险基数用出厂价，在 CIF 下属于不足额投保

你要求「保险 = 货值 × 1.1/1000」，且明确货值取**出厂价 / 工厂价**。

这与 Incoterms 2020 CIF A5 有冲突：CIF 要求卖方投保，**保额不低于合同价款的 110%**，而 CIF 合同价款含运费与保险费。

具体差额（假设出厂价 100,000、运费+保险 45,000）：

| 投保基数 | 保险金额（×110%） |
|---|---|
| 出厂价 100,000 | 110,000 |
| CIF 价 145,000 | 159,500 |
| **差额** | **49,500（保额少 31%）** |

出险时按 `赔款 = 损失 × 保险金额 ÷ 保险价值` 比例赔付，**差额由货方自己承担**。

这是**商业选择**（按出厂价投保，保费低，客户接受就行），不是代码错误。所以我不会强行改，但要求：**保险档位旁标黄提示「按出厂价投保低于 CIF 合同价款 110%，出险可能赔不满」**。

标 **待 Racyn 审定**。

### 问题 5：两档保险的基数口径可能不一致

- 档一 `货值 × 1.1/1000` = 货值 × 1.1‰ —— 这等于「保险金额 = 货值 × 110%，费率 1‰」，与现有 `pi.js` 的 `subtotal × 1.1 / 1000` 完全一致。
- 档二 `货值 × 千分之十` = 货值 × 10‰ —— 若直接乘，是**纯费率 1%**，不含 110% 加成。

两档差 9 倍，而且一档含加成、一档可能不含。**要么档二也是「货值 × 110% × 10‰」，要么界面标明「档二为纯费率、不含 110% 加成」。**

标 **待 Racyn 确认**。

### 问题 6：FCA 的 100 报关费与港杂里的 100 报关费是同一项（不是 bug，但要守住）

- `FCA = EXW + 陆运 + 出口报关费 100 + 利润`——FCA 不含港杂，所以这 100 单独列。
- `FOB = 工厂价 + 许可证 + 陆运 + 港杂 3000`——港杂明细里已含「100 报关费/票」。

两条路径**互斥**（FCA 不含港杂、FOB 含港杂），所以不会重复。但如果实现时把「出口报关费」做成全局费用项，FOB 单里就会「报关费 100 + 港杂里的报关费 100」各算一遍。

**口径：出口报关费只属于 FCA 路径；FOB 及以上的报关费一律含在港杂里，不单列。** 这条要写进 #94 的断言。

---

## 五、键名清单（可直接接线）

```js
const L_T = {
  srcWorks:   paperLabel(['truckSrcWorks'],      'Ex-Works Price', '工厂价 / 出厂价'),
  srcFob:     paperLabel(['truckSrcFob'],        'FOB Price',      'FOB 价'),
  taxIncl:    paperLabel(['truckTaxIncluded'],   'Tax Included',   '含税'),
  certIncl:   paperLabel(['truckCertIncluded'],  'Certificate Included', '含证书'),
  qty:        paperLabel(['truckQty'],           'Quantity',       '数量'),
  inland:     paperLabel(['truckInland'],        'Inland Haulage', '国内陆地运输费用'),
  customs:    paperLabel(['truckCustoms'],       'Export Customs Clearance', '出口报关费'),
  licence:    paperLabel(['truckLicence'],       'Export Licence Fee', '许可证费'),
  local:      paperLabel(['truckLocalCharges'],  'Local Charges',  '港杂'),
  lcThc:      paperLabel(['truckLcThc'],         'Terminal Handling Charge (THC)', '码头作业费'),
  lcHandling: paperLabel(['truckLcHandling'],    'Handling Charge (per B/L)', '递载费'),
  lcCustoms:  paperLabel(['truckLcCustoms'],     'Customs Declaration', '报关费'),
  rt:         paperLabel(['truckBasisRt'],       'Revenue Ton (RT)', '计费吨（RT）'),
  ins11:      paperLabel(['truckInsRate11'],     'Ex-Works Value × 1.1‰ (default)', '出厂价 × 1.1‰（默认）'),
  ins10:      paperLabel(['truckInsRate10'],     'Ex-Works Value × 10‰', '出厂价 × 千分之十（10‰）'),
  disclaimer: paperLabel(['truckDisclaimer'],    'This calculation method applies only to the Truck & Construction Machinery Division.', '本计算口径仅适用于卡车 / 工程机械部'),
};
```

**零额外接线**：16 条已加 map（`src/quote.js:PHRASES.truck* → 卡车版.truck*`），`paperLabel` 直接取。

---

## 六、待 Racyn 审定（6 条）

| # | 事项 | 我的结论 | 影响 |
|---|---|---|---|
| 1 | **CFR 公式**：`CIF−保险`（手写）还是 `CIF+海运费+利润`（文字） | 按手写：`CFR = FOB + 海运费` | 文字版会让 CFR 比 CIF 还贵，且银行审单不符 |
| 2 | **利润**是否每层都加 | 只在最终层加一次 | 每层加 = 复利，DDP 会比成本高近一倍 |
| 3 | **港杂 3000** 是覆盖值还是明细之和 | 覆盖值，明细仅参考，界面标清 | 不标清客户加明细会发现对不上 |
| 4 | **保险基数用出厂价**（低于 CIF 合同价 110%） | 可用，但必须标黄提示赔付风险 | 出险按比例赔不满，差额自担 |
| 5 | **档二「千分之十」**是否也含 110% 加成 | 需明确，否则两档口径不一 | 差 9 倍，客户会以为填错 |
| 6 | **550/BL 究竟是什么费** | 暂写 Handling Charge (per B/L) | 确认后换行业词，中文「递载费」不变 |

---

## 七、实测（可复核）

```
卡车版 16 条 · 六语齐全（自检 问题 0）
map 150（+16）· 词条 201 · terms.json 与 terms.js 一致
gate  quote es/fr/ru/ar = OK      pi es/fr/ru/ar = OK（未带红）
16 标签 × 六语取词：取不到 0 处
「数量」实测 = Quantity / Cantidad / Quantité / Количество / الكمية（不是缩写）
node --check src/terms.js = 0
```

复演脚本：`audit/run109-check.js`。生成脚本：`audit/fill-page-keys.js`。
