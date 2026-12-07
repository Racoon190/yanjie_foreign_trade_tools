# pi.js / quote.js 拆分方案（SPLIT-PLAN）

> 对应交接文档 `HANDOVER-1.12.20.md` 第六节第 5 条。
> 出方案人：言界·全栈架构。**本文零代码改动**，所有结论标「建议」，由总设计师拍板后才开实现任务。
> 行号基线：当前工作区 1.12.20 未提交态（`src/pi.js` 1760 行 / `src/quote.js` 1967 行）。
> 1.12.20 提交后若行号漂移，以 git 基线重新核对，判定口径不变。

---

## 〇、先说结论

| 问题 | 结论 |
|---|---|
| 最安全的最小切片 | **不是**三候选中的任何一个，而是「**单号装配收敛**」：`ensurePiNo()` 与 `ensureQuoteNo()` 是字符级同构的两份拷贝（各 20 行），已有 11 例真值探针，且完全不碰渲染面 |
| 三候选怎么排 | 文案表 → 低风险低收益（可做，排第 3）；`computePi` → 中风险高收益（排第 2，须先冻结输出键）；`paper 渲染串` → 最高风险（排最后，用 HTML 逐字节快照守门） |
| 拆分前置条件 | **1.12.20 必须先提交**。在 9 个未提交改动之上拆文件，任何一个 diff 都无法回滚到"能跑的状态" |
| 拆分收益 | 现在这两个文件 70KB/73KB 全封在 IIFE 里，任何一行都只能靠 CDP 真机验证。拆完能让「钱怎么算」和「单号怎么排」脱离 DOM 直接跑断言 |
| 本批动作 | 只出本文件。**不改行为、不改字段、不动未提交改动** |

---

## 一、职责块盘点

### 1.1 `src/pi.js`（1760 行，IIFE 全封闭）

| 区块 | 行号 | 主要函数 / 内容 | 性质 | 建议去向 | 风险 |
|---|---|---|---|---|---|
| A 常量与文案表 | 13–237 | `STORAGE_KEY` 14、`CURRENCIES` 19–26、`UNITS`/`UNIT_EN` 29–34、`TERM_NOTES` 36–43、`TERM_INCLUDES` 46–58、`termIncludes()` 60–63、`LABELS.zh` 66–150、`LABELS.en` 151–235 | 纯数据 + 1 个纯函数 | `pi-labels.js` + `term-rules.js` | 低（缺键会直接印成 undefined） |
| B 模块私有状态 | 238–242 | `piState`、`elementCache`、`previewLanguage`、`itemCounter`、`saveTimer` | 闭包状态 | 留在 `pi.js` | 低 |
| C 基础工具 | 244–284 | `round2` 246、`numberOr` 247、`today` 251、`addDays` 252、`escapeHtml` 259、`formatNumber` 268、`formatMoney` 273、`tr` 279 | 纯函数 | `doc-kit.js` | 低（`formatMoney` 依赖 `CURRENCIES`） |
| D 金额大写 | 285–327 | `chunkToWords` 291、`integerToWords` 299、`amountInWords` 318 | 纯函数 | `doc-kit.js` | 低（`docs.js:436` 在用，签名不能动） |
| E 状态与持久化 | 328–471 | `newItem` 330、`defaultDocuments` 343、`defaultState` 349、`loadState` 398、`saveNow` 413、`scheduleSave` 425、`createPiNo` 430、`ensurePiNo` 449 | 状态 + 迁移 + 单号 | 状态留 `pi.js`；`ensurePiNo` → `docno.js` | 中（迁移逻辑动错就丢草稿） |
| F 计算 | 472–510 | `computePi()` 474–509（唯一） | 计算，但读闭包 `piState` | `pi-core.js` → `computePi(state)` | 中（输出键是 `docs.js` 契约） |
| G 表单元素引用 | 511–577 | `getElements()` 513–577（60+ 个 id） | DOM | 留 `pi.js` | 低 |
| H 表单渲染 | 579–681 | `fillForm` 579、`itemMarkup` 621、`renderItems` 657、`updateBankSummary` 662 | DOM 写 | 留 `pi.js` | 低 |
| I 单据渲染 | 683–1104 | `sellerDisplay` 685、`unitDisplay` 704、`buildPaperHtml` 735–984（250 行模板串）、`renderPreview` 985、`updateI18nHint` 1001、`renderComputed` 1033、`refreshAmounts` 1094 | HTML 字符串 + DOM 注入 | `pi-paper.js`（只出字符串） | **高**（直接进 PDF） |
| J 卖方资料 | 1106–1117 | `readSellerProfile` 1108 | 读 localStorage | `company-store` 复用面 | 低 |
| K 库与摘要 | 1118–1241 | `readLibrary` 1120、`saveToLibrary` 1129、`renderLibraryList` 1154、`openLibrary` 1187、`closeLibrary` 1192、`loadLibraryEntry` 1196、`deleteLibraryEntry` 1211、`buildSummaryText` 1222、`notify` 1238 | 存储 + 摘要 | `doc-library.js`（与报价库合并） | 中（库条目是整份 state，schema 漂移风险） |
| L 导出 | 1242–1376 | `pdfStyles` 1244、`buildPdfHtml` 1295、`exportBaseName` 1311、`validateForExport` 1319、`exportPdf` 1338、`copySummary` 1365 | 拼装 + IPC | 留 `pi.js`（只调 paper） | 中 |
| M 事件 | 1378–1652 | `attachGeoCombos` 1381、`syncPaymentPct` 1427、`bindEvents` 1440–1652 | DOM 绑定，200+ 行单体 | 留 `pi.js`，按表单分组拆函数 | 中（`els` 作用域事故就出在这里） |
| N 外观与激活 | 1654–1716 | `setTab` 1656、`startPiSweep` 1674、`init` 1698、`onActivate` 1712 | 生命周期 | 留 `pi.js` | 低 |
| O 对外接口 | 1718–1760 | `window.__YJ_PI__` 1720、`window.PIApp` 1722–1753、启动守卫 1755–1759 | 门面 | **留 `pi.js`，一字不改** | 低但不可破 |

### 1.2 `src/quote.js`（1967 行，IIFE 全封闭）

| 区块 | 行号 | 主要函数 / 内容 | 性质 | 建议去向 | 风险 |
|---|---|---|---|---|---|
| A 常量/文案 | 1–120 | 存储键 4–8、`CURRENCIES`（10 币种带汇率）11–22、`DEFAULT_RATES` 23–25、`LABELS` 26–87、`UNIT_EN` 88–106、私有状态 107–112、`round2`/`numberOr`/`clamp` 114–119 | 纯数据 | `quote-labels.js` | 低 |
| B 日期与单号 | 121–194 | `localDateKey` 121、`localDateISO` 127、`addDaysISO` 134、`createQuoteNo` 141、`readDocNoDash` 159、`ensureQuoteNo` 173 | 纯函数 + 单号 | 日期 → `doc-kit.js`；`ensureQuoteNo` → `docno.js` | 低（`ensureQuoteNo` 与 pi 同构） |
| C 状态模型 | 195–288 | `newItem` 195、`makeDefaultState` 209、`hydrate` 249、`loadState` 270、`currentRate` 280、`currencySymbol` 285 | 状态 + 迁移 | 状态留 `quote.js` | 中 |
| D 术语表 | 289–386 | 成本口径注释 289–310、`TERM_RULES` 311–354、`termRule` 356、`updateTermUi` 362 | 纯数据 + 1 纯函数 + 1 DOM 写 | 数据 → `term-rules.js`；`updateTermUi` 留 | 中（与 pi 的术语表**不一致**，见 §五-4） |
| E 计算 | 388–515 | `computeQuote()` 388–515 | 计算，读闭包 | `quote-core.js` → `computeQuote(state)` | 中（末行吸收尾差，改错就差几分钱） |
| F 格式化 / i18n | 517–638 | `escapeHtml` 517、`formatNumber` 530、`formatMoney` 538、`formatQty` 544、`displayUnit` 549、`tr` 571、`sellerField` 578、`i18nResidue` 587、`updateI18nHint` 607、`timestamp` 622、`notify` 631 | 纯函数（`sellerField` 除外） | `doc-kit.js` | 低 |
| G 表单元素引用 | 639–702 | `getElements()` 639 | DOM | 留 | 低 |
| H 表单渲染 | 703–1048 | `fillForm` 703、`updateCurrencyUi` 736、`updateRateHint` 755、`refreshFxRates` 771、`updateValidUntil` 826、`itemMarkup` 831、`renderItems` 878、`renderComputed` 882、`exportLanguages` 934、`updateExportLabels` 941、`sellerLine` 954、`readStoredProfile` 967、`mergeProfileIntoState` 976、`applySellerProfile` 987、`getSellerProfile` 1007、`attachGeoCombos` 1012 | DOM + 汇率网络 | 留（`refreshFxRates` 建议单列 `fx.js`） | 中 |
| I 单据渲染 | 1049–1219 | `renderPreview(model)` 1049–1219（读 `quoteState` 多处） | HTML 字符串 + DOM 注入 | `quote-paper.js` | **高** |
| J 导出 | 1220–1429 | `validateExport` 1220、`modelToExcel` 1232、`buildPdfHtml` 1273、`exportBaseName` 1306、`exportDocuments` 1316、`setExportBusy` 1323、`exportPdf` 1347、`exportExcel` 1379、`exportFolderHint` 1412、`rememberExport` 1420 | 拼装 + IPC | 留 | 中 |
| K 摘要/复制 | 1430–1500 | `buildSummaryText` 1432、`copyToClipboard` 1472、`fallbackCopy` 1480、`copySummary` 1496 | 文本 + 剪贴板 | `doc-kit.js`（文本部分） | 低 |
| L 库 | 1501–1618 | `readLibrary` 1503、`writeLibrary` 1513、`libraryCount` 1521、`saveToLibrary` 1527、`loadFromLibrary` 1551、`deleteFromLibrary` 1566、`renderLibrary` 1575、`openLibrary` 1609、`closeLibrary` 1615 | 存储 | `doc-library.js` | 中 |
| M 持久化/明细行 | 1619–1676 | `saveNow` 1619、`scheduleSave` 1644、`scheduleUpdate` 1649、`addItem` 1657、`removeItem` 1667 | 状态 + DOM | 留 | 低 |
| N 事件 | 1677–1872 | `bindEvents` 1677–1872（含 `setPath` 分隔符路由 1708–1726） | DOM 绑定 | 留，按分组拆 | 中 |
| O 补扫 | 1873–1891 | `startQuoteSweep` 1873 | 定时器 | 与 `startPiSweep` 合并 → `doc-i18n-sweep.js` | 低 |
| P 引导与接口 | 1892–1967 | `init` 1892、`window.QuoteApp` 1914–1964、模块末尾直接 `init()` 1966 | 门面 | 留 | 低但不可破 |

---

## 二、重复面：真正值得合并的部分

| 函数/数据 | pi.js | quote.js | 可合并？ | 说明 |
|---|---|---|---|---|
| `ensureXxxNo` | 449–470 | 173–193 | **可，且应最先做** | 除状态字段名与 `'PI'`/`'Q'` 外**逐字相同** |
| `createXxxNo` | 430–444 | 141–156 | 可 | 两者都含一段**不可达的死分支**（见 §五-5） |
| `escapeHtml` | 259 | 517 | 可 | 另有 5 个文件各写一份（见 §五-7），本系列只合并 pi/quote 两份 |
| `formatNumber` / `formatMoney` | 268 / 273 | 530 / 538 | 可 | `formatMoney` 的符号表两文件不同（pi 6 币种 / quote 10 币种），合并时必须**显式传符号表** |
| `tr` / `round2` / `numberOr` | 279 / 246 / 247 | 571 / 114 / 115 | 可 | 完全同义 |
| `buildPdfHtml` | 1295 | 1273 | 可 | 外壳完全一致（`<style>${pdfStyles()}${YANJIE_PAPER_CSS}`），差异只在标题与 body |
| `exportBaseName` | 1311 | 1306 | 可 | 文件名清洗规则重复 |
| 库读写 | 1120–1237 | 1503–1618 | 部分 | key 前缀不同，可参数化；**库条目 schema 不可动** |
| 术语表 | `TERM_INCLUDES` 46–58 / `TERM_NOTES` 36–43 | `TERM_RULES` 311–354 | **不可合并（本系列）** | 两套字段与覆盖范围都不同，合并=改行为，见 §五-4 |
| 币种表 | 19–26 | 11–22 | **不可合并** | 结构不同（words vs rate），合并必改行为 |
| `startXxxSweep` | 1674 | 1873 | 可 | 逻辑一致，2s 轮询 + `QuoteI18n.prefetch` |

---

## 三、先动哪一块：候选评估与推荐

### 3.1 三候选打分

| 候选 | 改动面 | 行为不变可证性 | 收益 | 结论 |
|---|---|---|---|---|
| 文案表 `LABELS` | 只把字面量换成 `window.YANJIE_LABELS_*`（1 行/文件），不动任何调用点 | 极强：JSON 深等即可 | 低：只减行数，反而新增一个全局与一条加载顺序依赖 | 可做，但不该是第一步的**目标** |
| `computePi` 纯化 | `computePi()` → `computePi(state)`，改 8 处调用点 | 强：同 fixture 深等；但**输出键被 `docs.js` 当契约**，漏一个键就破出口单据 | 高：钱算能脱离 DOM 测 | 排第 2 |
| `paper` 渲染串 | 250 行模板，读 20+ 状态字段 + 标签 + geo + seller | 最强也最脆：输出是纯字符串，可逐字节比对；但一次手术面太大 | 高：三单共用版式的根 | 排最后 |

### 3.2 推荐：第 1 步做「单号装配收敛」

`ensurePiNo()`（pi.js:449–470）与 `ensureQuoteNo()`（quote.js:173–193）除下列三处外**逐字相同**：

```
状态字段 piNo / quoteNo   ·   单号类型 'PI' / 'Q'   ·   兜底函数 createPiNo / createQuoteNo
```

为什么它是行为不变的最小切片：

1. **算法不动，只搬位置**。收进 `docno.js` 作为 `ensure(state, { kind, field, fallback })`，函数体逐行照抄，分支顺序不变，返回值语义不变（都是"算出号并写回 state、返回号"）。
2. **已有现成真值探针**。1.12.20 的 #1 已用 Node + localStorage 桩直接加载 `src/docno.js` 跑过 11 例（默认号 / 连续消耗 / 传序号复用不烧号 / 改前缀位数 / 关连字符 / 空前缀 / Q 与 PI 流水独立 / `dateKey` 本地日期），total=11 failed=0。收敛后**同一套探针改 3 行就能继续用**，不需要新造测试设施。
3. **完全不碰渲染面**。不进 `buildPaperHtml`、不动 `paper-css`、不产生 HTML 差异，因此三张单的 PDF 版式零风险。
4. **依赖方向天然正确**。`docno.js` 已在 `index.html:1555`，位于 `quote.js`(1559) 与 `pi.js`(1560) 之前，收敛后不新增文件、不改加载顺序——这一步连"白屏风险"都不存在。
5. **消除的是真实漂移源**。两份拷贝已经在漂：`createPiNo` 与 `createQuoteNo` 的兜底格式、死分支都不一样（§五-5），下次谁改一处就会分叉。

判据（三态都要过，缺一不算）：

| 用例 | 输入 | 期望 |
|---|---|---|
| 老草稿有号无指纹 | `piNo` 有值、`docNoSig=''`、`force` 不传 | 原号不变，且 `docNoSig` 被写成当前规则 |
| 手改锁定 | `docNoManual=true` 且规则已变 | 原号不变，不消耗流水 |
| 规则变更 | `force=true`、`docNoSerial` 已有值 | 按新规则重拼**同一个**流水号，不烧号 |
| 流水号不变性 | 上述 3 例前后对比 `nextSerial` 计数 | 只有"首次分配"那一支允许 +1 |

### 3.3 若总设计师只批一步、且要求 diff 最小

那就做文案表（pi 的 `LABELS` 66–235 → 独立文件；quote 的 `LABELS` 26–87 同理）。它 diff 最小、风险最低，但请接受它**不改善可测性**——只是把 170 行数据挪个位置。

---

## 四、拆分后的导出契约与依赖方向

### 4.1 目标依赖图（单向，不许回指）

```
paper-css.js  docno.js  data-geo.js  combo.js  quote-i18n.js      ← 现有基础设施，只做单一来源
        │
   doc-kit.js       纯函数：escapeHtml / formatNumber / formatMoney(sym) / round2 / numberOr
        │                   / 日期工具 / 单位显示 / amountInWords / buildPdfShell
        │
   pi-core.js   computePi(state)     quote-core.js  computeQuote(state)      ← 无 DOM、无 window、无 localStorage
        │
   pi-paper.js  buildPaperHtml(model, ctx)   quote-paper.js  renderPreviewHtml(model, ctx)   ← 只返回字符串
        │
   pi.js / quote.js   保留 IIFE + 状态 + DOM 绑定 + 库 + 导出编排 + PIApp/QuoteApp 门面（一字不改）
```

硬规则：

- `*-core.js` **禁止**出现 `document` / `window` / `localStorage`（单号除外，走 `docno.js`）。
- `*-paper.js` **禁止**读闭包状态，全部经参数（`state` / `model` / `labels` / `seller` / `location`）。
- `doc-kit.js` **禁止**依赖 core / paper。
- 加载顺序：`paper-css` → `docno` → `doc-kit` → `*-core` → `*-paper` → `quote.js` → `pi.js`，全部插在 `index.html:1553–1559` 区间内，且在每个使用方之前。

### 4.2 冻结的对外契约（拆分不得触碰）

| 消费者 | 位置 | 依赖 | 冻结内容 |
|---|---|---|---|
| 出口单据 | `docs.js:267` | `PIApp.getData()` | `items[].{description,spec,hsCode,qty,unit,unitPrice}`、`currency`、`piNo`、`date` |
| 出口单据 | `docs.js:268`、281–285 | `PIApp.getComputed()` | **`subtotal` / `freight` / `insurance` / `total` 四个键**（缺一个就退回按明细重算，金额可能与 PI 不一致） |
| 出口单据 | `docs.js:436` | `PIApp.amountInWords(value, currency)` | 签名与返回大写串 |
| 出口单据 / 设置 | `docs.js:125`、`settings-ext.js:95` | `QuoteApp.getSellerProfile()` / `applySellerProfile()` | seller profile 结构 |
| 主壳 | `app.js:411-412`、`1147`、`2041`、`2435` | `PIApp.onActivate/setData/getData/setTab`、`QuoteApp.onActivate` | 方法名与参数 |
| 打包态断言 | `electron/main.js:2368–4347` | `QuoteApp.__test.buildPdfHtml/modelToExcel/renderPreview`、`getComputed`、`getPreviewText`、`getI18nResidue`、`PIApp.setData/exportPdf/getPreviewText` | 这些是**事实上的测试契约**；形状一变 55 条断言集体失真 |

> 结论：`PIApp` / `QuoteApp` / `QuoteApp.__test` 三个门面在全部拆分步骤中**保持签名与返回形状不变**。任何"顺手重命名"都不允许。

### 4.3 `paper-css` 与 `docno` 的单一来源怎么保

| 共用件 | 现状 | 拆分要求 |
|---|---|---|
| `paper-css.js` | 自带 `inject()` 注入 `style#paperStyles`（148–160），导出 `window.YANJIE_PAPER_CSS`(146) 与 `window.YanJiePaper`(162)；`pi.js:1302`、`quote.js` 的 `buildPdfHtml` 都把它拼进导出 PDF 的 `<style>` | 拆分时**只允许**通过这两个全局取 CSS。`pi.js:1244 pdfStyles()` 里已有的个别覆盖（如 `.paper-foot-note`）属于版式债，登记给版式，**本系列不动**；`*-paper.js` 里禁止新写基础类 |
| `docno.js` | 75 行，导出 `read/save/build/signature/nextSerial/announce/dateKey` | 单号拼装**只此一处**。拆分后 `pi.js`/`quote.js` 只保留三个状态位 `docNoSig`/`docNoSerial`/`docNoManual` 与一个号值字段，不再持有 `build` 逻辑 |

---

## 五、顺带查到的缺陷（本批只登记，不改）

1. **`quote.js:1930-1931` 与 `1949-1950` 重复对象键**：`getData`、`getComputed` 在 `window.QuoteApp` 字面量里各定义两次，后者静默覆盖前者（对象字面量重复键不报错）。当前两处实现相同所以无症状，但这是拆分时门面收口必须顺手解决的点，否则拆完会出现"两个来源"。
2. **`index.html` 脚本双加载**：`seal-builtin.js` 在 1562 与 1568 各引一次，`bank-parse.js` 在 1563–1564 连续引两次。IIFE 会执行两遍，监听器与内存都是双份——正属"错误隔离"范畴。**建议单独立项**（要拍，因为撤掉一份可能触发既有的双重绑定行为）。
3. **两个模块的启动纪律不一致**：`pi.js:1755-1759` 有 `readyState` 守卫；`quote.js:1966` 在脚本解析末尾直接 `init()`。现在靠"脚本都在 `</body>` 之前（1573）"这条隐式约定成立。**拆分首要步骤必须先把 `quote.js` 也加上守卫**，否则一旦新增文件或调整顺序，`quote.js` 会在 DOM 未就绪时 `init()`，`getElements()` 全空 → 整页报价功能静默失效（等同本次 `els` 事故的放大版）。
4. **术语表三处不一致**：`pi.js` 的 `TERM_INCLUDES` 10 个术语（含 FAS/CPT/CIP/DAP/DPU）、`TERM_NOTES` 只有 6 个、`quote.js` 的 `TERM_RULES` 只有 6 个且 `FCA` 无 `note`。这不只是代码重复，是**口径分叉**——归外贸单据口径定，拆分期间**不许顺手统一**。
5. **死分支**：`createPiNo`(430–444) 与 `createQuoteNo`(141–156) 内部都有一段 `if (window.YanJieDocNo) return window.YanJieDocNo.build(...)`，但唯一调用点是 `if (!D) { ... createXxxNo() }`（`pi.js:452`、`quote.js:176`），此时该判断必为假 → **不可达**。收敛时可删，删除不影响任何执行路径（也正因如此，单号流水计数不会变）。
6. **币种表不可合并**：pi 的 `CURRENCIES` 只有符号 + 英文大写词（6 币种），quote 的带 `rate`/中文名（10 币种）。合并必然改行为（多出 4 个可选币种或丢掉大写词），**本系列不碰**。
7. **`escapeHtml` 在 7 个文件各一份**：`chat.js:47`、`combo.js:145`、`doc-check.js:527`、`doc-sections.js:8`、`image-tpl.js:96`、`pi.js:259`、`quote.js:517`。本次 `doc-kit` 只覆盖 pi/quote，其余 5 处属跨模块改动，另立项。

---

## 六、实施顺序与每步验收判据

> 每步独立可回滚：一步一个 commit，跑完判据再下一步。任一步判据不过，退回上一步。

### S0 前置：冻结行为基线（不改产品代码）

| 项 | 内容 |
|---|---|
| 动作 | ① 提交 1.12.20 的全部改动（交接记 9 个；本文写作时 `electron/main.js` 因 EPIPE 修复另加 1 个，实测 `git status` 为 10 个），拆分必须站在干净基线上；② 写 `audit/snapshot-paper.js`：对 6 个 fixture（空单 / 单行 / 多行 / CIF / 手填保险 / 100% 定金）× 2 语言，输出 `buildPaperHtml` 与 `buildPdfHtml` 的 SHA256 存成基线 JSON |
| 判据 | 基线 JSON 含 24 个 hash 且可复跑一致（连跑两次同值）；`git status` 干净 |
| 风险 | 无（只读 + 新增审计脚本） |

### S1 单号装配收敛（推荐的第一步）

| 项 | 内容 |
|---|---|
| 动作 | `docno.js` 增 `ensure(state, opts)`（逐行照抄 `ensurePiNo` 逻辑）；`pi.js:449-470`、`quote.js:173-193` 各缩成一次调用；删除两处不可达的 `YanJieDocNo` 分支 |
| 判据 | ① `node --check docno.js pi.js quote.js` 全过；② 真值探针 11 例 + §3.2 表中 4 例 = **15 例 failed=0**；③ 打包态 55 条断言 total=55 failed=0；④ S0 的 24 个 hash **逐字节不变**；⑤ `docs.js` 出口单据中英各 1 页 |
| 回滚点 | 单 commit 回退 |
| 预计 | 0.5 人日 + 1 次打包（8–12 分钟） |

### S2 `computePi` / `computeQuote` 纯化

| 项 | 内容 |
|---|---|
| 动作 | `pi-core.js` 出 `computePi(state)`、`quote-core.js` 出 `computeQuote(state)`（含 `TERM_RULES` 只读传入）；`pi.js`/`quote.js` 内改为 `computePi(piState)`；**返回对象的键一个不增不减** |
| 判据 | ① 6 fixture 下 `computePi(piState)` 与旧 `computePi()` 输出**深等**（键集合 + 数值，含 `round2` 精度）；② `docs.js:281-285` 消费的 4 个键存在且数值一致；③ 55 条断言全绿；④ 24 hash 不变（证明包装层没漏参）；⑤ 新断言 `pi-compute-pure`（同 state 连调两次结果深等且不改 state） |
| 风险 | 中。`computePi` 内 `formatMoney`/`amountInWords` 隐式读 `piState.currency`，纯化必须显式传 currency，否则大写金额币种会跟着当前 state 漂 |
| 预计 | 1 人日 + 1 次打包 |

### S3 文案表与共享工具上移

| 项 | 内容 |
|---|---|
| 动作 | `pi-labels.js` / `quote-labels.js` 承载 `LABELS`；`doc-kit.js` 承载 `escapeHtml`/`formatNumber`/`formatMoney`/`round2`/`numberOr`/日期工具/单位显示/`amountInWords`；`index.html` 按 §4.1 顺序插入 |
| 判据 | ① `LABELS` 深等（zh/en 键集合 + 每个值，函数值单独比对源码字符串）；② 24 hash 不变；③ 新断言 `labels-parity`（zh/en 键集合互相对齐，防移出后缺键）；④ 预览文本里 `undefined` 计数为 0 |
| 风险 | 低（纯数据搬运），唯一坑是加载顺序 |
| 预计 | 0.5 人日 + 1 次打包 |

### S4 `paper` 渲染串外移

| 项 | 内容 |
|---|---|
| 动作 | `pi-paper.js`：`buildPaperHtml(model, ctx)`，`ctx = { state, labels, seller, location, lang }`；`quote-paper.js`：`renderPreviewHtml(model, ctx)` 只返回字符串，DOM 注入留在原文件 |
| 判据 | ① **24 个 hash 逐字节不变**（这是本步唯一硬判据，比任何肉眼比对都可靠）；② 中英 PDF 各 1 页（真实导出数页）；③ 55 条断言全绿；④ `paper-css` 基础类无新增覆盖 |
| 风险 | 最高。这 250 行里 20+ 处读闭包，漏传一个字段就会印 `undefined` 或空行——而 hash 判据能抓住 |
| 预计 | 1.5–2 人日 + 2 次打包（首次大概率不过，需修参数遗漏） |

### S5（可选，另议）库、摘要、补扫合并

`doc-library.js` + `doc-i18n-sweep.js`。价值在减少两份整份-state 存档的 schema 漂移，但会碰 localStorage 键，**建议 1.12.21 之后再议**。

---

## 七、回归成本

### 7.1 现有 55 条断言里，直接压这两个文件的部分

源码中 `runCheck(...)` 显式 48 处，其余为分支内 `assertions.push`（交接记 55 条）。按断言名与脚本内实际调用的接口（`electron/main.js:2368–4347`），**名义直接相关**的约 18 条：

| 断言 | 行号 | 压的是 |
|---|---|---|
| `quote-english-translation` | 2380 | `QuoteApp.__test.buildPdfHtml` / `modelToExcel` |
| `incoterm-costing` | 2426 | `QuoteApp.getComputed().total` 逐术语 |
| `pi-calculations` | 2480 | `PIApp.setData` + `getComputed` |
| `pi-export` | 2527 | `PIApp.exportPdf` 校验分支 |
| `pi-bank-profile` | 2563 | `PIApp.onActivate` + 预览文本 |
| `pi-layout` | 2618 | `.paper-idbox` / 抬头结构 |
| `quote-export-files` | 2667 | `exportPdf` + `exportExcel` |
| `export-docs-chain` | 3151 | `PIApp.getData` 传出口单据（S2 直接相关） |
| `pi-cif-breakdown` | 3447 | CIF 分项 |
| `pi-insurance-auto` | 3707 | 保险 auto↔manual |
| `field-format-validation` | 3749 | 校验器 |
| `doc-check-rules` | 3786 | 校验规则 |
| `doc-check-quote` | 3906 | `QuoteApp.getData` 口径 |
| `pi-term-fca` | 3941 | 术语切换 |
| `pi-marks-toggle` | 3970 | 唛头开关 |
| `combo-search` / `combo-port-link` | 4018 / 4050 | 两个 `attachGeoCombos` |
| `docno-config` | 4092 | 单号规则（S1 直接相关） |

> 行号随 `electron/main.js` 的并发改动（EPIPE 修复）漂移过 1 行；以断言名为定位依据，不以行号为准。

即 **约 1/3 的断言面会受影响**。这就是"每步必跑 55 条"而不是"挑几条跑"的理由。

### 7.2 要补的断言

| 步骤 | 新断言 | 进 smoke？ | 理由 |
|---|---|---|---|
| S0 | —（改用 `audit/snapshot-paper.js` 基线 JSON） | 不进 | 它比的是"改前/改后"，不是绝对真值，不适合进 55 条 |
| S1 | `docno-ensure-legacy` / `docno-ensure-manual` / `docno-ensure-sig` | **进**（3 条） | 纯 JS 可经 `PIApp`/`QuoteApp` + localStorage 注入验证；这也是交接 P0-1「换号策略」缺的那条守门断言 |
| S2 | `pi-compute-pure`（两次调用深等 + 不改 state） | 进（1 条） | 纯化后必须证明无副作用 |
| S3 | `labels-parity`（zh/en 键对齐，两文件都查） | 进（1 条） | 防"移出后缺键印 undefined" |
| S4 | `paper-html-hash`（固定 fixture 的输出 hash） | 进（可把 S0 基线固化进来） | 让版式回归不依赖人眼 |

合计 **+5~6 条**，与现有 55 条同构（都是 `runCheck(name, script)`），不引入新测试设施。

### 7.3 每步固定成本

| 项 | 成本 |
|---|---|
| `node --check` | 秒级 |
| 打包 + 55 条断言 | 8–12 分钟/次 |
| 三张单中英真实 PDF | 中英各 1 页 + 数页数，约 5 分钟 |
| S0 hash 比对 | 秒级（最划算的一项） |
| 合计 | 每步 0.5–1 人日；S4 最高 2 人日 |

---

## 八、明确不做

1. **不改行为**：不改算钱规则、不改单号格式、不改任何文案措辞、不改 CSS 类名、不改 `PIApp`/`QuoteApp` 的签名与返回形状。
2. **不改字段**：不改 state 字段名、不改 localStorage 键、不改库条目 schema、不改 `computePi` 的返回键集合。
3. **不动未提交改动**：S0 之前不碰任何源码；拆分必须基于 1.12.20 提交后的干净基线。
4. **不引构建链**：不加 npm 依赖、不转 ESM、不上 bundler。继续 IIFE + `window` 全局 + `<script>` 直引。
5. **不合并两个模块**：`quote.js` 与 `pi.js` 的 UI 与业务不同，只抽共享件，不做"一个大文件"。
6. **不顺手修**：`index.html` 双加载（§五-2）、术语表口径（§五-4）、`paper-css` 里的覆盖样式，全部另立项，需 Racyn 拍。
7. **不在 1.12.20 发版窗口内动刀**：本批只交本文档。

---

## 九、待总设计师拍板

| # | 决策点 | 我的建议 |
|---|---|---|
| 1 | 第一步做 S1（单号收敛）还是三候选里的文案表？ | S1。同样零逻辑改动，但有现成 11 例探针 + 顺带补上 P0-1 缺的守门断言 |
| 2 | S0 是否接受"先提交 1.12.20 再拆"？ | 必须接受。否则回滚点不成立 |
| 3 | `quote.js:1966` 的启动守卫是否允许在 S0 一并加？ | 建议允许。它不是行为改动（正常路径结果相同），但是拆分的**安全前提** |
| 4 | S2 之后是否顺带把 `refreshFxRates` 单列 `fx.js`？ | 建议放到 S5。汇率板块本轮不验证，动它没有回归网 |
| 5 | S5（库/摘要/补扫合并）是否本批就排？ | 不排。碰 localStorage 键，风险与收益不匹配 |

---

## 十、文档自身的验证状态

| 项 | 状态 |
|---|---|
| 分块表行号 | 已逐块对照 `Select-String` 的函数起始行与两文件的分节注释（`pi.js:244/285/328/472/511/683/1106/1118/1242/1378/1654/1718`）核对，可复跑 |
| 代码改动 | **零**。本文件为唯一新增物（未跟踪文件），工作区 10 个已改源码文件（含并发队友的 `electron/main.js` EPIPE 修复）一律未触碰 |
| 未验证 | 未跑任何断言、未打包、未导出 PDF。本文所有判断基于静态阅读与既有证据（`HANDOVER-1.12.20.md` 第三节、#1 的单号探针结果），不是实测结论 |
| 建议置信度 | S1 高（同构性可逐字比对）；S2/S3 中（取决于契约键是否真的被全量消费，我只核到 `docs.js:281-285`）；S4 低（250 行模板的隐式依赖需实际拆过才知道） |
