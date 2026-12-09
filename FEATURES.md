# 言界 Desk 1.12.20 功能表（当前版本具体实现）

> 版本：`package.json` → `"version": "1.12.20"`；`src/index.html` → `<span id="appVersion">v1.12.20</span>`
> 仓库：`C:\Users\Administrator\AccioWork\2026-12-02-11-17-52-734-121b6da7\repo`
> 用途：每个开发批次随版本更新一次，指明「功能 → 代码位置 → 本批证据」。**表的最后一列只有两种取值**：本批跑过的断言名/证据编号，或「静态阅读」——后者表示代码在，但没有独立断言守着。
>
> 界面组织（`src/index.html:203-424`）：左侧导航 5 个页签 `translate / currency / time / chat / quote`；`quote` 页签内含 3 个子单据页签 `data-quote-tab="quote|pi|doc"`（报价单 / PI 形式发票 / 出口单据）。首页默认落在 `quote` 页签的「报价单」子页签。

---

## 一、报价单（`src/quote.js`，1967 行）

| 功能 | 实现位置 | 行为要点 | 本批证据 |
|---|---|---|---|
| 单号按设置生成 | `quote.js:createQuoteNo` → `docno.js:build('Q')` | 前缀/分隔符/位数取自「设置 → 单据编号」，日期段 `YYYYMMDD` | `docno-config` |
| 单号懒分配（打开不领号） | `quote.js:ensureQuoteNo`（173-193） | 只打开面板不消耗流水号 | `docno-legacy-draft` |
| 老草稿认号（升级不静默改名） | `quote.js:ensureQuoteNo` 第 182-185 行 | 有号无指纹 → 认下当前规则、原号不动；只有 `announce(force)` 才重排 | `docno-legacy-draft` |
| 手改单号锁定 | `quote.js:bindEvents`（`path === 'quoteNo'` → `docNoManual = true`） | 手改过的号不再被规则重排覆盖 | 静态阅读（#11 真机点验过改位数后仍保留 `MANUAL-2026-001`） |
| 改规则重排 | `quote.js:bindEvents` 监听 `yanjie:docno-changed`（1742-1746） | 未定稿单号按新规则重排、复用同一流水 | `docno-legacy-draft` |
| 成本加成测算 | `quote.js:computeQuote` | `mode='cost'` 按成本+费用分摊+利润反推单价；`mode='price'` 用固定单价；尾差由最后一行吸收 | `incoterm-costing`、`pi-calculations` |
| 贸易术语费用开关 | `quote.js:TERM_RULES` / `updateTermUi` | EXW/FOB/CFR/CIF/DDP 等决定内陆运输、海运费、保险、关税是否计入 | `incoterm-costing` |
| 有效期计算 | `quote.js:addDaysISO` / `updateValidUntil` | 开立日期 + 有效天数 → 到期日 | `doc-check-quote` |
| 币种与汇率 | `quote.js:currentRate` / `updateCurrencyUi` / `refreshFxRates` | 币种切换实时换算；汇率可手填 | `pi-cif-breakdown` 覆盖计算侧；汇率刷新本身**不计分**（见回归汇总） |
| 表单 ↔ 状态 ↔ 本地草稿 | `makeDefaultState` / `hydrate` / `loadState` / `saveNow` / `scheduleSave` | 改动自动落 `localStorage['yanjie:quote:current:v1']`，卸载前再存一次（`beforeunload`） | `docno-legacy-draft`（含卸载覆盖行为的实测） |
| 国家 / 港口 / 货币可搜索下拉 | `quote.js:attachGeoCombos` + `combo.js:attach` + `data-geo.js` | 输入「尼」同时命中尼日利亚与尼泊尔；港口跟国家联动 | `combo-search`、`combo-port-link`、`company-profiles` |
| 报价方资料带出 | `mergeProfileIntoState` / `applySellerProfile` / `readStoredProfile` | 与「设置 → 报价方信息」共用一份档案 | `company-profiles` |
| 明细行增删 | `newItem` / `addItem` / `removeItem` / `renderItems` | 支持多行、单位复数显示 | `pi-calculations` |
| 中英预览与残留检测 | `renderPreview` / `i18nResidue` / `updateI18nHint` + `quote-i18n.js` | 英文预览；检测未翻译中文并提示 | `quote-english-translation`（本批**不计分**） |
| 导出前校验 | `validateExport` | 缺报价方公司名等会被拦下并给提示 | 静态阅读 |
| 导出 PDF / Excel | `exportPdf` / `buildPdfHtml` / `modelToExcel` / `exportDocuments` / `exportBaseName` | 主进程 `printToPDF`；同名覆盖；中英各一份 | `quote-export-files`、`export-default-dir`、`export-dir-exists` |
| 报价库 | `saveToLibrary` / `loadFromLibrary` / `deleteFromLibrary` / `renderLibrary` | 本地保留多版本；载入时锁定单号 | `pi-bank-profile` 同族；报价库本身静态阅读 |
| 摘要复制 | `buildSummaryText` / `copySummary` | 生成可直接粘贴到 WhatsApp/邮件的纯文本 | 静态阅读 |
| 预览缩放 / 左右分栏 | `app.js:mountZoomControls` / `applyPreviewZoom` / `initQuoteSplitter` / `applyQuoteSplit` | 自适应缩放、分栏宽度记忆 | `preview-zoom`、`splitter-removed` |

## 二、PI 形式发票（`src/pi.js`，1762 行）

| 功能 | 实现位置 | 行为要点 | 本批证据 |
|---|---|---|---|
| 单号按设置生成 / 懒分配 / 老草稿认号 | `pi.js:createPiNo` / `ensurePiNo`（449-470） | 与报价单同一套 `docno.js` 规则，流水独立（`seq:PI:*`） | `docno-config`（`WANCHI-PI-20261204-001`） |
| 金额测算 | `computePi` | 货值、运费、保险费、关税、合计；CIF 分解 | `pi-calculations`、`pi-cif-breakdown` |
| 保险费自动测算 | `computePi` 内 `insuranceAuto`（**483 行**：`(subtotal * 1.1) / 1000`） | 货值 × 110% × 0.1%，即按 CIF 最低保额口径 | `pi-insurance-auto` |
| 保险自动 ↔ 手填切换 | `computePi` / `bindEvents`（`insuranceManual`） | 手填后不再被自动值覆盖 | `pi-insurance-auto` |
| 贸易术语与费用包含关系 | `TERM_INCLUDES` / `termIncludes`（46-62 行） | 术语决定运费/保险是否计入；下拉 6 项 FOB/FCA/CIF/CFR/EXW/DDP | `pi-term-fca` |
| 定金比例联动付款方式 | `syncPaymentPct`（1429 起） | 改定金百分比 → 付款条款首段百分比跟着变；手改过付款文本则不覆盖 | 本批**未单独断言**（交接实测：定金 20 → 付款方式同步） |
| 买方抬头按标准 PI 模板排 | `buildPaperHtml` 里 `buyerIdentity`（`paper-idbox` 表，845-881） | 左列 `Invoice to` 竖标签 + 买方名/地址；中列 Contact / Number / Email / Place of Shipment / Destination；右列 PI NO. / DATE / VALIDITY / TERMS / 原产国 / 目的国（**原产国与目的国各自带标签，不再用箭头串一格**） | `doc-section-labels`、#15 真机导出 |
| 金额大写 | `amountInWords` / `integerToWords` / `chunkToWords` | 合计下印 SAY 大写行 | `pi-export` |
| 银行信息块 | `updateBankSummary` / `readSellerProfile` | 从报价方档案带出受益人/银行/账号/SWIFT | `pi-bank-profile` |
| 唛头开关 | `renderPreview`（`showMarks`） | 关掉后纸面不印唛头，包装信息保留 | `pi-marks-toggle` |
| 声明与签章区 | `buildPaperHtml` + `doc-sections.js:declaration` + `seals.js:html` | 声明条目、签字栏、印章落位 | `pi-layout`、`seal-active` |
| 纸面版式与打印样式 | `paper-css.js`（`.paper` / `.paper-idbox` / `.paper-seller-strip` / `.paper-band`） | 基础类三张单共用；抬头新增类仅 PI 使用 | #15 纸高 1087/1075 px；`pi-layout` |
| PI 库 | `saveToLibrary` / `loadLibraryEntry` / `deleteLibraryEntry` / `renderLibraryList` | 弹出库列表、载入/删除 | `tpl-realclick` 同族；PI 库本身交接实测「能弹」 |
| 导出 PDF / 校验 | `validateForExport` / `buildPdfHtml` / `pdfStyles` / `exportBaseName` | 中英各一份 | `pi-export` |
| 摘要复制 | `buildSummaryText` | 纯文本摘要 | 静态阅读 |

## 三、出口单据（`src/docs.js`，1077 行）

| 功能 | 实现位置 | 行为要点 | 本批证据 |
|---|---|---|---|
| 五类单据 | `buildCI` / `buildPL` / `buildSC` / `buildSA` / `buildDraft`（+ `renderChips` 切换） | 商业发票 / 装箱单 / 商业合同 / 装船通知 / 汇票 | `export-docs-render`、#2 真机 10 份 PDF |
| 字段继承链 | `CHAIN` / `effective`（202）/ `sourceOf`（215）/ `ownValue`（194） | 本单改过 → 上游改过 → 全局补录 → PI 推导；界面标注来源 | `export-docs-chain` |
| PI 快照与兜底 | `piSnap`（159）/ `snapshot` / `fallback` | 从 `PIApp.getData()` 取数；缺项按单据类型兜底 | `export-docs-chain` |
| 发票号继承 PI | `loadState` / `effective('ci','invoiceNo')` | 默认取 PI 单号，可本单覆盖 | `export-docs-template` |
| 逐单重新生成 | `regenerate`（255） | 丢弃本单改动，回到继承值 | 静态阅读 |
| 打印样式（独立于 paper-css） | `injectCss` / `DOC_CSS`（614）/ `DOC_PDF_CSS`（682） | PDF 只注入 `DOC_CSS + DOC_PDF_CSS`；`.doc-paper X` 特异性高于 `paper-css` | #2 类名级影响面结论 |
| 一页版式与分页 | `pdfPage` | printToPDF 出纸 | #2：10 份各 1 页 |
| 表单与预览渲染 | `renderForm` / `fillForm` / `renderPreview` / `renderMetrics` | 5 个 chip 切换、字段可填、预览实时 | `export-docs-render` |
| 导出与文件命名 | `exportPdf` / `fileName`（768） | 文件名含单号/买方/语言 | `export-docs-pdf`、`export-docs-template` |
| 摘要复制 | `briefText` / `copyBrief` | SHIPPER / GOODS / TOTAL / PACKAGES 简报送 AI 或聊天 | `doc-check-ai-fallback` 同族 |
| 中英切换 | `setLanguage`（1019） | **当前只影响导出文件名，纸面内容不切换**（缺陷，见回归汇总） | #2 实测：5 组中英 PDF 字节数完全相同 |

## 四、设置与基础能力

| 功能 | 实现位置 | 行为要点 | 本批证据 |
|---|---|---|---|
| 公司资料多套存档 | `company-store.js`（`list` / `save` / `setActive` / `forDocument` / `migrate`） | 多套公司抬头，单据自动带出当前启用的一套 | `company-profiles` |
| 单据编号设置 | `settings-ext.js:docNoForm` / `docNoExample` / `renderDocNo` / `bindDocNo` + `docno.js:save` / `signature` / `announce` | 前缀/连字符/位数实时预览；改完广播重排当前单号 | `docno-config`、`docno-legacy-draft` |
| 单据编号日期段 | `docno.js:dateKey`（37-52） | `'YYYY-MM-DD'` 直接切分，不经 `Date`；非法输入回落今天 | #14 真值探针 11 例 |
| 版式设置 | `settings-ext.js:readStyle` / `saveStyle` / `applyStyle` + `paper-css.js` | 两列/单列、主题、网格 | `doc-layout-style` |
| 纸面样式注入 | `paper-css.js`（全局 `style#paperStyles`） | 基础类三张单共用；新增抬头类仅 PI 用 | #2 影响面结论 |
| 印章管理 | `app.js:renderSeals` / `uploadSeal` / `shrinkImage` + `seals.js`（`add` / `remove` / `setActive` / `html`） | 内置 + 自定义印章，压图后注入纸面 | `seal-active` |
| Logo 管理 | `app.js:renderLogos` / `uploadLogo` + `logos.js` | 多套 logo 切换 | `brand-logo` |
| 版式模板库 | `templates.js`（`all` / `apply` / `applyAll` / `addTemplate` / `addImageTemplate`）+ `app.js:renderTplGrid` / `openTplModal` / `openTplAdd` / `handleTplFile` / `saveTplFromForm` | 模板可整套套用；支持图片模板 | `doc-templates`、`tpl-add-save`、`tpl-realclick`、`imgtpl-render` |
| 模板文件解析 | 主进程 `template:parse`（csv/txt/xlsx/pdf/图片）+ `image-template.js`（Windows OCR + 版式块） | 从客户给的模板文件里抽字段 | `tpl-parse-xlsx`、`tpl-parse-image`、`tpl-file-path` |
| 模板包导入导出 | `app.js:templatePack` / `exportTplPack` / `importTplPack` | 整包迁移到别的机器 | `tpl-pack-save` |
| 银行资料粘贴解析 | `app.js:parseBankIntoForm` + `bank-parse.js:parseBankText` | 粘贴一段银行信息自动分字段 | `bank-paste-parse` |
| 导出目录设置 | `app.js:renderExportDir` / `chooseExportDir` / `openExportDir` + 主进程 `export:dir` | 默认目录可改、导出前校验存在 | `export-default-dir`、`export-dir-exists` |
| 单据体检（规则） | `doc-check.js:rulesFor` / `checkMoney` / `checkItems` / `checkTermCosts` / `checkParties` / `checkDates` / `checkPacking` / `checkDocNumbers` / `checkPayment` / `checkConsistency` / `checkQuoteExtras` | 金额、品名、术语费用、主体、日期、包装、单号、付款、一致性 | `doc-check-rules`、`doc-check-quote` |
| 单据体检（AI 复核兜底） | `doc-check.js:aiReview` + `electron/ai-review.js` + `accio-bridge` | 规则干净时走 AI 复核；不可用时降级不阻塞 | `doc-check-ai-fallback` |
| Accio 通道 / 聊天 | `app.js:loadAccioChannel` / `saveAccioChannelSettings` / `testAccioChannel` + `electron/accio-bridge.js` / `accio-chat.js` / `accio-protocol.js` | 绑定、发送、深度思考反馈、断连保护 | `accio-chat-bind`、`chat-accio-send`、`accio-bridge`、`deepseek-disconnect`、`chat-thinking-feedback` |
| MCP 服务器管理 | `app.js:loadMcpServers` / `readMcpRows` / `addMcpServer` / `saveMcpServers` / `probeMcpServer` + `electron/mcp-register.js` | 增删服务器、探测连通、登记到宿主 | `mcp-add-row` |
| 模板字段手工映射 | `app.js:renderTplMap` / `bindTplMap` / `tplMapRow` | 解析不出时人工指定字段坐标 | 静态阅读 |
| 导航排序与页签 | `app.js:readStoredNavOrder` / `applyNavOrder` / `bindNavDrag` / `activateTab` | 拖动排序持久化；首页默认报价 | `nav-reorder`、`nav-reorder-restore` |
| 层级缩放 | `app.js:readStoredZoom` / `zoomActive` / `resetZoom` | 全局缩放与每页记忆 | `preview-zoom` |
| 崩溃兜底（stdio guard） | `electron/main.js` `// >>> stdio-guard` 段（`safeWrite` / `safeLog` / `safeError` / `isBrokenPipe`） | 管道断开会话不弹错误框；非 EPIPE 异常落 `userData\main-crash.log` | 打包态日志 `EPIPE` 0 命中（#6 / #10） |
| 冒烟自检 | `electron/main.js:runSmokeTest`（`--smoke-test`） | 56 条断言写 `smoke-assertions.json` | 源码态 56/0（`audit/smoke-18b-56assertions.log`）；打包态待 #19 |
| 单据分区渲染组件 | `doc-sections.js`（`grid` / `declaration` / `cell`） | 报价单与 PI 共用的分区网格与声明块 | `doc-section-labels` |
| 字段格式校验 | `validate.js`（`check` / `attach` / `bindAll` / `collect`） | 单号、日期、金额等按类型校验并给提示 | `field-format-validation` |

---

## 五、本批**未**实现（已归档到 1.12.21，不要按「已有」对外说）

代码里搜不到对应符号，可复核：

| 需求 | 检索证据 |
|---|---|
| 保险加成 / 费率做成可配置项 | `insuranceUplift` 在 `src/*.js` 命中 **0** 处 |
| 余款节点下拉（发货前 / 见提单副本 / 到港前 7 天） | `balanceTrigger` 命中 **0** 处 |
| 报价单折扣行开关 | `showDiscount` 命中 **0** 处 |
| 付款条款块移到合计之后 | 当前仍在货物表之前（`pi.js` `sections` 组在总计之前渲染） |

> 复核命令：`Select-String -Path src\*.js -Pattern 'insuranceUplift|balanceTrigger|showDiscount'`

## 六、维护约定

1. 每个批次发布前更新本表：新增功能加行，删除功能删行，改名的同时改「实现位置」。
2. 「本批证据」只写真实跑过的断言名或证据编号；没断言守着的写「静态阅读」，不要写成已验证。
3. 已知缺陷不进本表（本表描述「实现了什么」），统一记在 `REGRESSION-<版本>.md` 的「已知缺陷（本批不修）」。

## 七、发版门禁：包内文件一致性（#125）

发版成功的前提从「三对齐」（`package.json` 版本 = release tag = 安装包文件名，SHA256 重算）**扩到四条**：

1. `package.json` 版本 = release tag = 安装包文件名；
2. `SHA256SUMS` 在最终产物上重算；
3. **包内文件一致**：`node tools/asar-gate.js dist` 退出 0，且打印「比对 N 个文件，不一致 0 个」；
4. 打包态 83 条断言全部通过。

第 3 条是补位不是替代：它只回答「`app.asar` 里的是不是源码那批字节」，业务行为仍归断言。
由来是 2026-12-07 的 `dist-t122`：包内 `src/tpl-fields.js` 被撕裂（同长度、不同内容），
App 起不来，83 条断言连跑的机会都没有。`build:win` 已把这道门禁串在打包之后，红了就停在发版前。
