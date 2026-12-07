# 言界 Desk 1.12.20 回归汇总

> 版本：`1.12.20`（`package.json:3`、`src/index.html` 的 `#appVersion`）
> git 基线：`ca1a0ee`（v1.12.19 已发）；当前 10 个文件改动未提交
> 汇总人：言界·测试与真机体检　日期：2026-12-04
> 一句话结论：**源码态 56 条断言全绿**；**打包态未验证**（`dist` 内两个 1.12.20 exe 早于本批修复，已作废，等 #19 重打后重跑）。

---

## 一、结论

| 口径 | 结果 | 说明 |
|---|---|---|
| 源码态断言 | **56 / 56 通过，failed 0，退出码 0** | `electron . --smoke-test`，独立 `YANJIE_USER_DATA` / `YANJIE_SMOKE_DIR`；留档 `audit/smoke-18b-56assertions.log` |
| 打包态断言 | **待 #19** | 不许用源码态数字代替。上一份 1.12.20 载荷（10:57 portable / 11:05 setup）不含 `pi.js` 11:12 抬头修复与 `main.js` 11:20 新增断言，其 55/1 结果只作历史记录，不作本批验收 |
| 三张单导出页数 | 报价单 1 页 / PI 1 页 / 出口单据 1 页 | 均为**真实导出**后数页数，非 `scrollHeight` 推测 |
| 已知缺陷 | 3 条 | 见第五节，本批不修 |

## 二、回归汇总表

| # | 项目 | 证据类型 | 实测值 | 来源 | 复跑方式 |
|---|---|---|---|---|---|
| 1 | 全量断言（源码态） | `--smoke-test` 56 条 | total=56，failed=0，`SMOKE_EXIT=0`；日志 43,126 B / 11:23:18 | `audit/smoke-18b-56assertions.log` | 命令 A |
| 2 | 全量断言（打包态） | `--smoke-test` 56 条 | **待 #19** | — | 命令 B |
| 3 | `doc-section-labels` | 断言 | 现在 ok=true；改前（11:02 打包态）为 false，`missingPi=['The Buyer','Country of Destination']` | 断言 `main.js:3993-4019`；`audit/smoke-18b-56assertions.log` | 命令 A |
| 4 | 别名判断自证（5 场景） | CDP 真实渲染 + 抽取真实断言体 | 5/5 通过：real ✓、oldOnReal 恰缺 `The Buyer` ✓、pre15 恰缺 `Country of Destination` ✓、去掉 `Invoice to` 报 `The Buyer\|Invoice to` ✓、旧标签 `The Buyer` 兼容 ✓ | `audit/run22.js` | 命令 C |
| 5 | `docno-legacy-draft` | 断言（整页重载，7 子判据） | 7/7 true：老号 `WANCHI-Q-20260105-007` 逐字保留；打开不烧号（计数器 0→0）；改前缀 → `WANCHI2-Q-20260105-001`（0→1）；再改 → `WANCHI3-Q-20260105-001`（仍 1） | 断言 `main.js` 末尾；`audit/smoke-18b-56assertions.log` | 命令 A |
| 6 | `dateKey` 日期段 | Node 真值探针 11 例 | 11/11：`'2026-12-10'`→`20261210`；`'2026-01-05'`→`20260105`；`build('Q','2026-12-10')`→`WANCHI-Q-20261210-001`；不同日期各从 001 起算；今天计数器未被污染 | #14 交付（一次性探针，未留脚本） | 同族行为现由 `docno-config`、`docno-legacy-draft` 守着 |
| 7 | 报价单导出 | 真实 PDF，数页数 | 中文 1 页（255 KB）、英文 1 页（193 KB） | #11：`harness/run-final/export/` | 命令 D |
| 8 | PI 导出 | 真实 PDF，数页数 | 中英各 1 页；纸高 1087 / 1075 px；箭头拼接残留 0；横向溢出 0 | #15：`harness15/out15/pi-dest-{nigeria,empty}-{zh,en}.pdf` | 命令 D |
| 9 | 出口单据导出 | 真实 PDF，数页数 | 5 类单据 × 中英 = 10 份各 1 页；另加一轮带银行资料 5 份各 1 页 | #2：`harness/run-docs-cur2/export/`、`harness/run-docs-bank2/export/` | 命令 D |
| 10 | 首页默认页 | DOM 实测 | `bodyTab=quote`，导航 `quote` 为 `is-active`，标题「报价计算器」 | #11 / `audit/run21.js` | 命令 E |
| 11 | EPIPE 不弹框 | 日志扫描（`EPIPE\|broken pipe\|Uncaught`） | 源码态两份日志命中 **0**；打包态旧日志命中 **0** | `audit/smoke-18a-*.log`、`audit/smoke-18b-*.log`、`repo/smoke-1.12.20.log` | 命令 F |
| 12 | 单号重排（报价单，UI 实测） | 真机点验 | 默认 `WANCHI-Q-20261204-001`；改前缀 `WANCHI1` → 仍 001；改 4 位 → 0001；关连字符 → 无分隔；手改 `MANUAL-2026-001` 后改位数不被覆盖 | #11 | 命令 E |
| 13 | 下拉 / 保险 / 定金 / PI 库 | 断言 + 交接实测 | `combo-search` 命中 尼日利亚+尼泊尔+英文；`pi-insurance-auto` 自动 114.4 / 手填 120 与合计同步；定金 20 同步付款方式（交接）；PI 库可弹（交接） | 断言 + `HANDOVER-1.12.20.md` | 命令 A |
| 14 | 出口单据字段继承 | 断言 | `export-docs-chain` ok=true（本单 → 上游 → 补录 → PI 四级来源） | `audit/smoke-18b-56assertions.log` | 命令 A |
| 15 | 单据体检（规则 + AI 兜底） | 断言 | `doc-check-rules`、`doc-check-quote`、`doc-check-ai-fallback` 均 ok=true | 同上 | 命令 A |

## 三、本批**不计分**的板块（翻译 / 汇率 / 世界时间）

按 Racyn 口径，这三块单列、不阻塞发布，也不计入上面的通过率。

| 板块 | 本批状态 | 证据 |
|---|---|---|
| 翻译 | 相关断言 `machine-translate`、`quote-english-translation` 为 ok=true，但**不计分**；通道侧实测 `translateStatus=501`、`translateReason=NO_LLM_ROUTE`（即没有可用的 LLM 路由，能力未真正验证） | `accio-bridge` 断言 value；`audit/smoke-18b-56assertions.log` |
| 汇率 | **未验证**：`quote.js:refreshFxRates` 无断言覆盖。报价里的汇率只作为手填参数被计算侧用到（`incoterm-costing` 覆盖），与「自动拉取汇率」不是一回事 | 静态阅读；无断言 |
| 世界时间 | **未验证**：`app.js:updateClock` 无断言覆盖 | 静态阅读；无断言 |

## 四、打包态待回填（不留空、不估算）

| 待填项 | 归属 | 现状 |
|---|---|---|
| 打包态 total / failed | #19 | **待 #19**（重打双资产后对最终 `win-unpacked` 跑 56 条） |
| `YanJie-Desk-1.12.20-portable.exe` SHA256 | #21 | **待 #21** |
| `YanJie-Desk-1.12.20-setup.exe` SHA256 | #21 | **待 #21** |

> 作废说明：`dist` 现有两个 1.12.20 exe 生成于 10:57:32 / 11:05:29，早于 `src/pi.js`（11:12:49）与 `electron/main.js`（11:20:23）的最后修改，**不含本批抬头修复与第 56 条断言**，不得作为交付物或验收证据。

## 五、已知缺陷（本批不修，记入 1.12.21）

| # | 缺陷 | 代码位置 | 实测表现 | 影响 |
|---|---|---|---|---|
| 1 | 同一天内反复改日期仍烧流水 | `src/quote.js:1733`、`src/pi.js:1473`（`docNoSerial = 0` 后强制重排） | 同日把开立日期改两次 → `001`→`002`→`003`，都记在同一天计数器上 | 只跳号、不出错单。跨日期已修好（#14：不同日期各从 001 起算） |
| 2 | 出口单据银行块全不打印 | `src/docs.js:332`（`bank: seller.bank \|\| {}`）与 `docs.js:471`（读 `beneficiary/bankName/accountNo/swift`）字段名不匹配设置侧 `bankAccount/bank/swift/bankAddr`（`src/settings-ext.js:58/60`） | #2 实测 10 份出口单据 PDF **全部没有 Bank 行**；PI 纸面正常 | 银行审单缺受益人/账号/SWIFT，客户与银行看不懂收款路径 |
| 3 | 中英切换对出口单据纸面无效 | `src/docs.js:768` 只把 `state.language` 用在文件名；`setLanguage`（1019）无纸面重渲染；面板也无 `#docLangZh/#docLangEn` 按钮 | #2 实测 5 组中英 PDF **字节数完全相同**（如 CI 均 190,763 B） | 交不出英文版出口单据，只能靠文件名区分 |

## 六、复跑命令

```powershell
# A. 源码态全量断言（56 条）
cd C:\Users\Administrator\AccioWork\2026-12-02-11-17-52-734-121b6da7\repo
$env:YANJIE_USER_DATA = "$env:TEMP\yj-smoke-ud"; $env:YANJIE_SMOKE_DIR = "$env:TEMP\yj-smoke-out"
.\node_modules\.bin\electron.cmd . --smoke-test
$j = Get-Content "$env:TEMP\yj-smoke-out\smoke-assertions.json" -Raw -Encoding UTF8 | ConvertFrom-Json
"total=$($j.Count) failed=$(@($j | Where-Object { $_.ok -ne $true }).Count)"

# B. 打包态全量断言（#19 出包后）
$env:YANJIE_USER_DATA = "$env:TEMP\yj-smoke-pkg-ud"; $env:YANJIE_SMOKE_DIR = "$env:TEMP\yj-smoke-pkg-out"
& ".\dist\win-unpacked\YanJie Desk.exe" --smoke-test
Get-Content "$env:TEMP\yj-smoke-pkg-out\smoke-assertions.json" -Raw -Encoding UTF8 | ConvertFrom-Json |
  ForEach-Object { "$($_.name)=$($_.ok)" }

# C. 断言逻辑自证（doc-section-labels 五场景）
cd C:\Users\Administrator\AccioWork\2026-12-02-11-17-52-734-121b6da7\repo
$env:YANJIE_USER_DATA = "$env:TEMP\yj-run22-ud"
Start-Process .\node_modules\.bin\electron.cmd -ArgumentList '.','--remote-debugging-port=9345'
cd ..; $env:CDP_PORT = "9345"; node audit/run22.js; Stop-Process -Name electron -Force

# D. 三张单真实导出数页数：界面「导出 PDF」→ 打开产物看 1/1
# E. 首页默认页：node audit/run21.js（同上起实例、CDP 9345）
# F. EPIPE 扫描
Select-String -Path "C:\Users\Administrator\AccioWork\2026-12-02-11-17-52-734-121b6da7\audit\*.log" -Pattern 'EPIPE|broken pipe|Uncaught'
```

---

## 七、与 `FEATURES.md` 的分工

- `FEATURES.md`：描述**实现了什么**（功能 → 文件/函数 → 证据）。
- 本文件：描述**验证到什么程度**（实测值、复跑方式、未验证项、已知缺陷）。

两份文档都随版本更新；已知缺陷只在本文维护，不进功能表。
