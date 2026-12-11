# #186 回执：插件三处接口对齐 + `b1f3a12` 取证

日期：2026-12-11　执行：言界·全栈架构　口径：不打包、不 bump、不 push

---

## 一、`b1f3a12` 取证（先报，不动）

`b1f3a12` 是我推上去的那个提交：**18 个文件、+3274 / −173，全部在 `src/` 与 `electron/`**。
没有 `audit/`、没有 `fixtures/`、没有 `dist/`、没有 `YanJieData/`。以下按你给的三类逐条答。

### 1. 客户与业务数据

| 检查 | 结论 |
|---|---|
| `b1f3a12` 本身是否带客户数据 | **没有**。18 个文件里没有 `RECEIPT-229.md` / `probe*.json` / `smoke-*.json` 这类快照 |
| `audit/` 下 19 个已跟踪文件 | 全是脚本与 `before/after` 数字夹具（`q94.js`、`t94.test.js`、`run104/before-cost.json` 等），**不含客户名、真实 PI 单号、真实邮箱电话** |
| 全仓 213 个已跟踪文件的邮箱扫描 | 18 个字符串 / 10 个文件：`info@wanchigroup.com`（自家）、`@example.com`（占位）、**`karen@u2bridge.com`（真实第三方，1 处）** |
| 真实第三个公司块 | `tools/make-sample-quote.js` L35-39：`BEIJING U2BRIDGE INTERNATIONAL CO.,LTD` / `karen@u2bridge.com` / `TEL: 86-010-85731405`，收货方 `AL NOOR TRADING LLC, 12 MARINA ROAD, LAGOS, NIGERIA` |
| WANCHI 单号出现处 | `CHANGELOG.md`、`FEATURES.md`、`HANDOVER-1.12.20.md`、`REGRESSION-1.12.20.md`、`electron/main.js`、`src/index.html`、`screenshots/smoke-*.json`、`tools/make-sample-quote.js` |

**关键判定：以上全部是仓库里原本就有的，不是我这个提交带上去的。**
`b1f3a12` 只搬了未入库的 4 个渲染脚本 + 既有文件的现场改动，没有新增任何客户资料。

### 2. 凭据

**没有真凭据。** 两类命中都是明显的假值：

- `sk-xxxxxxxxxxxxxxxx`（5 个文件）——文档里的占位串；
- `apiKey: 'sk-smoke-0000000000000000'`（`electron/main.js`）——冒烟用的假 key。

仓库内无 token / cookie / 密码字面量的真实值。`deepseek-config.json` 从未入库（`.gitignore` 已有）。

### 3. 本机绝对路径

- `C:\Users\Administrator` 出现在 `screenshots/smoke-assertions.json` 与 `screenshots/smoke-result.json`（两处，均为历史冒烟结果，**不含用户名以外的信息**）；
- `F:\公司业务素材库` 与素材库目录结构、客户档案命名：**未入库**，全仓 0 处命中；
- 提交里新增的内容没有引入任何本机路径。

### 建议（**我不动，等你/Racyn 拍**）

1. `karen@u2bridge.com` / U2BRIDGE / AL NOOR 这块是**真实第三方信息，且已在公开远端**（早于 `b1f3a12`）。要清就得写脚本改写历史——**不 rebase、不 force push**，会把别人的工作树一起搅烂。可行做法是「新提交把 `tools/make-sample-quote.js` 换成纯占位样本」，历史里那份继续保持原样，风险已知可控（只有一家对外的商务联系方式）。
2. `C:\Users\Administrator` 两处截图 JSON：建议新提交里替换成 `<USER>`。
3. 这两件都属"删/改公开历史"级别，**等你回话再动**。

---

## 二、#186 本体：接口收敛（已落地）

### 2.1 只留一种桥：`desktop.plugin.invoke(channel, payload)`

| 文件 | 改动 | 为什么 |
|---|---|---|
| `electron/preload.js` | 新增 `PLUGIN_CHANNELS`（9 条白名单）；新增 `desktop.plugin = { invoke, onChanged }`；**删除 `window.pluginApi` 整块** | 之前暴露的是 `pluginApi`，而两个消费方都在找 `desktop.plugin`，三处探测全部落空 → 插件页"看着正常、其实一次没调通" |
| `src/plugin-ui.js` | 删 `DIRECT` 表（7 条 camelCase 直挂）与 `plugin[短名]` 退路；`call()` 只走 `invoke`；`subscribeChanged` 只认 `plugin.onChanged`；删死通道 `plugin:uiSource` | 退路留着就会有两条同样好用的路，接手的人必然踩错 |
| `src/plugin-loader.js` | `hostInvoke()` 同上收口；`api.storage.get/set/remove` **按契约解包** | 不解包时插件拿到的是信封对象，`parseInt(raw)` 恒 NaN（见 2.3） |
| `electron/plugin-host.js` | `publicOf()` 补 `ui`（相对路径）；新增 `uiUrl(id)` | 加载器判的是 `entry.ui` 有没有值，之前只给布尔 `hasUi` → 每个插件都被判"没有面板" |
| `electron/main.js` | 新增 `plugin:uiUrl` handler（第 9 条） | 通道此前只有 `audit/probe179.js` 的桩，主进程无处理器 |

### 2.2 grep 证明（区分大小写，排除 `node_modules` / `dist`）

```
pluginApi 残留（src + electron）: 3 处，全部是我写的注释（preload.js L74/L79、plugin-ui.js L14）
DIRECT 表残留: 0 处（仅注释里提到历史）
plugin[短名] / desktop.pluginXxx 探测路由: 0 处
audit/run178ipc.js: 26 处调用点已全部改写成 invoke（脚本本身也要跟着改，否则留着一条测死 API 的探针）
```

### 2.3 `plugin:uiUrl` 实际返回值（真 Electron）

```json
{"ok":true,
 "url":"file:///C:/Users/ADMINI~1/AppData/Local/Temp/yj-186-.../userdata/plugins/com.example.panel/ui.js?v=1796966577447",
 "entry":"ui.js",
 "mtimeMs":1796966577447}
```

`?v=<mtimeMs>` 不是装饰：热更新后 mtime 变，URL 跟着变，`import()` 才会重新取模块。

### 2.4 五步端到端（真 Electron + 真 preload + 真 IPC，23 条断言 **0 失败**）

脚本 `audit/run186.js`，独立 `YANJIE_USER_DATA`（`%TEMP%\yj-186-*`），跑完整目录删除。

| 步 | 断言 | 实测值 |
|---|---|---|
| 0 | `window.pluginApi` 已不存在 | `"undefined"` |
| 0 | `desktop.plugin` 只有两个键 | `["invoke","onChanged"]` |
| 0 | 白名单外通道 | `{ok:false, code:"CHANNEL_NOT_ALLOWED", reason:"channel-not-allowed"}` |
| 0 | 越权到真通道 `app:copy-text` | 同样 `channel-not-allowed` |
| 1 | 装示例插件 | `{ok:true, id:"com.example.panel", status:"enabled", hasUi:true}` |
| 2 | 设置页列表出现（读 DOM 不看回包） | 卡片 `示例面板（模块式）` / `v1.0.0` / 徽标 `已启用` / `slotInsideCard:true` |
| 3 | ui.js 真跑起来 | 面板文本 `已挂载：com.example.panel v1.0.0` + `挂载次数：1` |
| 3 | 走的是 module 路线 | `route:"module"`、`evalAllowed:false` |
| 3 | 插槽 DOM 有内容 | `boxChildren:1`、`boxTextLen:36` |
| 3 | storage 真写进主进程 `data/` | `plugin:storage get panel.mounts` → `"1"` |
| 4 | 关开关 → 插槽清空 + registry 删干净 | `slotChildren:0`、`stillRegistered:false` |
| 4 | 卡片徽标 | `已停用`、`checked:false` |
| 5 | 重开 → 面板恢复 | `route:"module"`、`uiState:"mounted"`、`挂载次数：3`（跨挂载留住旧值并递增） |
| 6 | 卸载 → 无残留 | `slotGone:true`、`stillRegistered:false` |

**过程中修掉的三处真缺陷（都不是断言写错，是实现错）**

1. `publicOf()` 不给 `ui` 相对路径 → `currentEntry()` 判 `no-ui` → **每个插件的面板都被跳过**，插槽永远空。
2. `mountAll()` 只在"有启用项"时被调用 → 关掉最后一个插件/卸载后加载器收不到通知 → registry 条目留着、`dispose` 不跑、监听不摘。修法：列表重绘后**无条件**调 `mountAll`（它自己会判"已挂保持、禁用摘掉"）。
3. `api.storage.get` 把宿主信封 `{ok, value}` 原样交给插件，违反 CALIBER §3.1 的 `Promise<string|null>` → 插件侧 `parseInt` 恒 NaN，计数重开就退回 1。已在加载器侧解包（失败 reject 带 `code`）。

### 2.5 回归证据：`audit/run178ipc.js` 25 条全绿

`TOTAL=25 PASSED=25 FAILED=0` —— 装/更新/降级/启停/权限拒绝/`plugin:changed`/storage/卸载保留数据，全部经**新桥**跑通，证明删掉 `pluginApi` 没有削掉任何一条既有能力。

---

## 三、与 CALIBER 不一致项，逐条判「改实现 / 改契约」

| # | 不一致 | 判定 | 落地 |
|---|---|---|---|
| 1 | 渲染侧桥：`window.pluginApi`（9 个平铺方法） | **改实现** | ✅ 已删，改 `desktop.plugin.invoke` + 白名单 |
| 2 | `plugin-ui.js` 的 `DIRECT` 表（`desktop.pluginList` 等 7 条） | **改实现** | ✅ 已删 |
| 3 | `plugin:storage` 契约 §4 无条目（代码已有） | **改契约** | ✅ §4 补第 9 条 |
| 4 | `plugin:uiUrl` 只有桩、无处理器、契约无条目 | **改契约 + 改实现** | ✅ 主进程新增 handler，§4 补第 10 条 |
| 5 | `publicOf()` 无 `ui` 字段 | **改实现** | ✅ 补相对路径 |
| 6 | `api.storage.*` 不解包信封 | **改实现**（契约 §3.1 是对的） | ✅ 已解包 |
| 7 | 列表重绘后不调 `mountAll` | **改实现** | ✅ 无条件调 |
| 8 | 死通道 `plugin:uiSource`（无实体，无人用） | **改实现** | ✅ 从 `CH` 表删除 |
| 9 | **ui 容器：契约要 iframe 隔离，实现是宿主页内挂载** | **改实现**（契约这条是对的，不能改契约） | ❌ **未收口，见下** |

第 9 条必须单独说清楚：这不是"风格不一致"，是**信任边界被让掉了**。父页 CSP `script-src 'self'` 禁 eval，
加载器就改用 `import()` 把 ui.js 挂进设置页——**插件因此能读到 `window`、`localStorage`、报价表单 DOM**，
与 §5「插件碰不到报价、单号与公司档案」直接冲突。

现已把它如实写进 CALIBER §3.4.1 差异登记（**判"改实现"，并把「当前是受信本地代码、不是隔离第三方代码」写明**），
但**没有**在 #186 里擅自改：回到 iframe + 引导页内联源码要重做挂载/热替换/回滚三条链路，
属 #179 的遗留缺陷，且等于动整个信任边界——**需要 Racyn 点头才动**。
`plugin:uiUrl` 保留，改成"存在性 + 缓存戳"的诊断通道，不是执行路线。

**现阶段给他的实话**：这个版本装插件 = 装一个能读你草稿的本地程序。只装自己写的或自己审过的。

---

## 四、未验证 / 出界的事

- 没有跑全量 83 条源码态门禁（本条只动插件面，动了 `preload.js`/`main.js` 的**插件段**；`run186` 23 条 + `run178ipc` 25 条已覆盖插件面，但整页其它功能未在本轮重跑）。
- 未打包、未 bump 版本、未 push —— 按卡面约束。
- `src/pi.js` 未碰（#230 在改）；`src/index.html` 未碰。
