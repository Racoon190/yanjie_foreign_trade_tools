# 言界 1.12.20 开发交接（截至 2026-12-04）

> 交接人：Accio（主 Agent）。接手方：言界开发群（总设计师 / 版式 / Electron / 测试 / 全栈架构 / 口径 / 流程审核）。
> 仓库：`C:\Users\Administrator\AccioWork\2026-12-02-11-17-52-734-121b6da7\repo`
> git 基线：`ca1a0ee`（v1.12.19 已发布），当前 9 个文件改动**未提交**。

---

## 一、当前真实状态

| 项 | 状态 |
|---|---|
| `package.json` 版本 | 1.12.20（已改） |
| `CHANGELOG.md` | 已写入 v1.12.20 条目 |
| 源码改动 | 9 文件、+342 / −79 行，**未提交** |
| 安装包 | 仍是 1.12.19，**1.12.20 未打包** |
| 打包态断言 | **未跑**（上一版 55 条全绿） |
| 已发 release | v1.12.19（setup / portable / SHA256SUMS 三资产齐全） |

---

## 二、这一批修了什么（都已真机验证过）

### 1. 根因：一个未定义变量同时弄坏四个功能

`src/pi.js` 的 `attachGeoCombos()` 里用了 `els`，但 `els` 只是 `bindEvents()` 的局部变量。
结果整个 `bindEvents` 在这一行抛 `ReferenceError`，**后面所有监听器都没绑上**：

- 国家 / 港口下拉没候选
- 保险费「自动 ↔ 手填」点了没反应
- 定金比例改了付款方式不同步
- 「PI 库」点了没反应

修法：函数内改用 `elementCache`；并把 `attachGeoCombos()` **挪到 `bindEvents()` 末尾**，外加 `try/catch`，
保证以后下拉初始化失败也不会带走其他监听。

> 这是本项目最高频的事故模式：**先看控制台报错，再判断是 UI 还是逻辑。** 看到"点了没反应"，先收 `window.onerror`。

### 2. 单号按设置规则重排

`src/docno.js`

- `build(kind, date, serial)` 新增第三参：传了序号就复用，不传才消耗新流水号。前缀 / 位数 / 连字符全部生效。
- 新增 `signature()`：`前缀|dash/plain|位数`，作为规则指纹。
- 新增 `announce()`：`document.dispatchEvent('yanjie:docno-changed')`。
- 导出 `nextSerial` 供单据面板自行申请流水号。

`src/pi.js` / `src/quote.js`

- 状态新增 `docNoSig` / `docNoSerial` / `docNoManual`。
- `ensurePiNo(force)` / `ensureQuoteNo(force)`：规则指纹变了就按**同一个流水号**重新拼装（不烧号）；
  改开立日期则重置流水、换日期段；`docNoManual` 为真时一律不动。
- 手动编辑单号 → 置 `docNoManual = true`；从 PI 库 / 报价库载入 → 也置真（历史单号不改名）。
- 监听 `yanjie:docno-changed`，收到就重排并刷新输入框。

`src/settings-ext.js` + `src/index.html`

- 示例行改为**读表单实时值**，不再读旧存档（之前"填了 WANCHI，示例里却没有前缀"就是这个）。
- 每次改动 `announce()`，单据面板即时跟着变。
- 新增「恢复默认 WANCHI」按钮 + 一句"改完立即生效 / 手改过的单号不会被覆盖"的说明。

### 3. 定金比例联动付款方式

`syncPaymentPct()`：只替换付款方式**开头的百分比**，保留客户惯用措辞；
用户手写过付款方式（`paymentManual`）就不再自动覆盖。

### 4. PI 抬头按客户模板重排

原来是"标签在上、值在下"的自由网格，标签被挤成两行。现在照客户给的标准 PI：

- `.paper-seller-strip`：卖方一行（公司 · 地址 · TEL · 邮箱）
- `.paper-idbox`：左侧 `Invoice to` 竖标 + 买方名与地址；
  中间五行 `Contact / Number / Email address / Place of Shipment / Destination`；
  右侧 `PI NO. / DATE / VALIDITY / TERMS OF DELIVERY / COUNTRY OF ORIGIN`
- `.paper-band`：`PI COMMENT` 横条，仅当填了备注才出现（避免空横条）
- 合计区补 `N% DEPOSIT` / `N% FINAL PAYMENT` 两行
- 唛头不再在"装运与包装"和备注区重复出现

### 5. 首页从翻译改成报价

`src/app.js` 有三处写死翻译，只改 `state.activeTab` 不够：

- `state.activeTab: 'translate'` → `'quote'`
- `init()` 里 `activateTab('translate')` → `activateTab('quote')`
- 首屏加载 `startModule('translate', 0)` → `startModule('quote', 0)`，翻译/汇率/时间退到 450/900/1350ms
- `src/index.html`：`body[data-tab]`、导航 `is-active`、`view is-active` 一并挪到 quote

---

## 三、验证证据（可直接复跑）

| 验证项 | 结果 | 复跑方式 |
|---|---|---|
| 语法 | 5 个改动文件 `node --check` 全过 | `node --check src/pi.js` 等 |
| 控制台错误 | 空 | `audit/run14.js`（注入 onerror 收集器后 reload） |
| 国家/港口下拉 | 弹层 `hidden:false`，60 行候选 | `audit/run14.js` FOCUS_POP |
| PI 库 | `hidden:true → false`，列表 1 行 | `audit/run14.js` LIBRARY |
| 保险切换 | auto→manual：`inputDisabled:false`、hint「按保单实际金额填写」；手填 888 保留；切回 auto 正常 | `audit/run15.js` |
| 定金联动 | 20 → 「20% T/T 定金，余款发货前付清」 | `audit/run15.js` PAYMENT |
| 单号重排 | `WANCHI-PI-20261204-001` → 去连字符 2 位 → `WANCHIPI2026120401` → 恢复原样（不烧号） | `audit/run15.js` RENUMBER |
| 抬头结构 | `.paper-idbox` 6 行、`PI COMMENT`、卖方条、DEPOSIT/FINAL PAYMENT 行齐全 | `audit/run15.js` METRICS |
| PDF 页数 | **中英文各 1 页**（真实导出后数页，不是 scrollHeight 推测） | `audit/run20.js` + `_pdfpages.py` |
| 首页 | `bodyTab: quote`、`activeNav: quote`、标题「报价计算器」，切翻译再切回正常 | `audit/run21.js` |

跑法示例（免弹窗导出）：

```powershell
$env:YANJIE_USER_DATA = 'C:\Users\Administrator\AppData\Local\Temp\yj-audit20'
$env:YANJIE_TEST_EXPORT_DIR = 'C:\Users\Administrator\AccioWork\2026-12-02-11-17-52-734-121b6da7\pdf-out'
npx electron . --remote-debugging-port=9333
node ..\audit\run20.js
python ..\_pdfpages.py ..\pdf-out\probe-en.pdf ..\pdf-out\probe-zh.pdf
```

---

## 四、必须先解决的三个问题

### P0-1 `CHANGELOG.md` 与代码说法冲突

CHANGELOG 写"1.12.20 首次打开时**先认下现有单号**再记指纹"，但代码实际是
**老草稿（有单号、无 `docNoSig`）会在首次打开时按新规则重排**。

Racyn 的原始诉求是"设置完无效"，所以重排是对的。**建议改 CHANGELOG 措辞，而不是改代码**；
但这是产品决策，需 Racyn 拍板：老草稿要不要静默换号。

### P0-2 未打包 = 未验证

55 条打包态断言一次都没在 1.12.20 上跑过。本批改了 `pi.js`（+179 行）和 `paper-css.js`，
都是三张单共用路径，回归面很大。**没跑断言不许发版。**

### P0-3 报价单面板未做视觉回归

单号逻辑是 `quote.js` 与 `pi.js` 共用的，但报价单面板只做了 `node --check`，
没在界面上点过、没导出过 PDF。

---

## 五、已知坑（新人必读）

1. **源码态通过 ≠ 打包态通过。** 判定标准只有一个：对 `dist\win-unpacked\YanJie Desk.exe` 跑 `--smoke-test`，读 `smoke-assertions.json`。
2. **打印稿与预览必须同一份 DOM + 同一份 CSS。** 历史上为 PDF 另写过一套 HTML，结果导出与预览分叉、右侧被裁。
3. **一页限制只能靠真实导出 PDF 数页数。** 预览有缩放，`scrollHeight` 会骗人（实测预览 1245px、实际打印 746px）。
4. **改版本号只改两处**（`package.json` + 页脚版本串），改完读回确认。曾因引号被吞导致按旧版本号重打一次包。
5. **导出同名覆盖**，被占用才退 `(n)`。别回到无限加序号把用户目录灌满 160 个文件的老路。
6. **打包前先杀残留进程**，否则文件被占用。
7. **PowerShell 里的内联 python 一律落 `.py` 文件再跑**，引号会被吞（本文档里所有脚本都遵循这条）。
8. 调试 CDP 固定 `9333` + 独立 `YANJIE_USER_DATA`，**不要动用户真实数据**，也不要新开其他浏览器实例。

---

## 六、接手后建议的第一批任务

| # | 任务 | 归属 | 完成判据 |
|---|---|---|---|
| 1 | 打 1.12.20 并跑打包态断言 | Electron 与发布 | `smoke-assertions.json` total/failed 数字贴出来 |
| 2 | 报价单面板视觉与导出回归 | 版式与单据渲染 | 报价单 PDF 1 页 + 截图 |
| 3 | 老草稿换号策略定稿并同步 CHANGELOG | 总设计师 + Racyn | 二者说法一致 |
| 4 | 清 dist 历史产物，只留当前版本 | Electron 与发布 | `Get-ChildItem dist` 输出 |
| 5 | pi.js / quote.js 拆分方案（先动最小一块） | 全栈架构 | 行为不变的证据 |

---

## 七、没做但不该忘

- **模块位置可排序**（银行信息挪左栏、声明挪页脚右侧）——现在只支持整体两列 / 单列，未做自由排序。
- **`machine-translate` 降级**已能在断网时提示「N 处未翻译」，但只覆盖报价单 / PI，出口单据未接。
- **dist 里的历史目录**：`dist-release-*` 十几个、`smoke-*` 几十个，都是残留，没人清。
