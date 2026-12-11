# 言界插件契约 v1（CALIBER · #177）

定稿日 2026-12-10。适用：设置页「插件」功能的宿主、加载器、面板与验证。
本文只定口径与骨架，**不改 `src/` / `electron/` 一行**。#178（主进程宿主）、#179（渲染侧加载器）、#180（设置页）、#181（最小验证）按此实现，不许各自发明字段。

---

## 0 一页速览

| 项 | v1 定死 |
|---|---|
| 一个插件 | 一个目录，目录名 = manifest 的 `id` |
| 权限 | 只有三个：`storage` / `ui.panel` / `notify`。**没有 net、没有 fs、没有文档读写、没有外发** |
| 隔离方式 | 渲染侧跑在**无 `allow-same-origin` 的 iframe**；主进程侧跑在**不注入 `require`/`process` 的 vm 上下文** |
| 同 id 多版本 | **不并存**，一 id 一目录；更新＝替换 + 备份 |
| 拒绝时机 | **加载前**（不 require、不注入、不执行任何插件代码），`status=error` 且 `plugin:list` 可见 |
| 失败影响面 | 只影响该插件；其余插件与主功能照常 |
| 热更新失败 | **必须回滚到上一版**，`version` 回到更新前的值 |

一条判断先摆出来：**「不许联网」写在文档里不算数，得靠不注入能力来实现**。所以下面 §5 给的是机制，不是口号。

---

## 1 目录布局与文件角色

```
<userData>/plugins/
  <pluginId>/
    plugin.json      # 必需，manifest，< 64 KB
    index.js         # 可选，主进程侧（在 vm 里跑，拿不到 require）
    ui.js            # 可选，渲染侧（在 iframe 里跑，拿不到宿主 document）
    data/            # 可选，插件私有存储，只由 storage 权限读写
  .staging/<id>-<ts>/        # 安装/更新中转，加载器不扫
  .backup/<id>/<ver>-<ts>/   # 热更新回滚用，加载器不扫
  .orphan-data/<id>/         # 卸载时 keepData:true 的 data 留档，加载器不扫
```

**三条硬判据**（实现方逐条照做）：

1. **目录名必须逐字等于 manifest `id`**，不等即拒绝（`ID_MISMATCH`）。理由：目录名是加载器唯一的索引来源，允许不等就等于允许两个目录冒充同一个插件。
2. **加载器只扫 `<userData>/plugins/*/plugin.json`**，不递归、不扫点开头目录。`.staging` / `.backup` / `.orphan-data` 因此天然不可加载。
3. `plugin.json` 与 `index.js` / `ui.js` 允许跨平台大小写差异，但**匹配时按逐字字符串比较**（Windows 不区分大小写，不能靠文件系统兜底）。

`<userData>` = `app.getPath('userData')`，与草稿、模板缓存同一根，不进安装目录——这样卸载/重装言界不连带用户的插件。

---

## 2 manifest 字段表

`plugin.json` 顶层必须是对象。**未知字段一律忽略并记 `UNKNOWN_FIELD` 警告，不拒绝**（留扩展余地），但忽略不等于采纳：插件不能靠自定义字段影响宿主行为。

| # | 字段 | 类型 | 必填 | 约束 | 默认值 | 缺失/非法时的行为 |
|---|---|---|---|---|---|---|
| 1 | `id` | string | **是** | `^[a-z0-9][a-z0-9._-]{2,63}$`，全局唯一，且 `=== 目录名` | 无 | 缺失或不合正则 → 拒绝 `INVALID_MANIFEST`；与目录名不等 → 拒绝 `ID_MISMATCH` |
| 2 | `name` | string | 否 | 1–64 字符，纯文本（禁 HTML） | `id` | 缺失 → 用 `id`；超长 → 截断到 64 并记 `FIELD_TRUNCATED` |
| 3 | `version` | string | **是** | semver `MAJOR.MINOR.PATCH`，可带 `-prerelease` | 无 | 缺失或不是 semver → 拒绝 `INVALID_MANIFEST` |
| 4 | `description` | string | 否 | 0–200 字符，纯文本 | `''` | 缺失 → 列表显示「无说明」，**不阻塞加载** |
| 5 | `author` | string | 否 | 0–64 字符 | `''` | 缺失 → 列表该列留空 |
| 6 | `apiVersion` | number | **是** | 必须 `=== 1`（整数） | 无 | 缺失或 ≠1 → 拒绝 `API_VERSION_MISMATCH` |
| 7 | `main` | string | 否 | 相对路径，不得逃出插件目录 | `''`（无主进程侧） | 缺失/空串 → 跳过主进程侧；指向不存在的文件 → 拒绝 `ENTRY_NOT_FOUND` |
| 8 | `ui` | string | 否 | 同上 | `''`（无面板） | 缺失/空串 → 不挂面板；文件不存在 → 拒绝 `ENTRY_NOT_FOUND` |
| 9 | `permissions` | string[] | 否 | 每项必须 ∈ `{storage, ui.panel, notify}`；去重 | `[]` | 含白名单外任意一项 → **拒绝 `UNKNOWN_PERMISSION`**（整插件不加载，不是忽略该项） |
| 10 | `enabled` | boolean | 否 | 必须是布尔 | `true` | 缺失 → `true`；类型非布尔 → 按 `true` 处理并记 `FIELD_TYPE_FIXED`（不让一个手抖的字符串把插件误关掉） |

**派生字段（不由 manifest 写，由宿主回填，`plugin:list` 输出）**：`status` / `error` / `installedAt` / `updatedAt` / `errorCount` / `rolledBack`。

**一致性要求**：`permissions` 里的 `ui.panel` 必须与 `ui` 同时存在才生效——只写 `ui.panel` 不给 `ui` 文件 → 记 `PERMISSION_UNUSED` 警告（不拒绝）；只给 `ui` 文件不写 `ui.panel` → **不挂面板**（权限优先于文件，防止"塞个 ui.js 就自动上屏"）。

---

## 3 权限白名单与 API 面

v1 只给三样能力，每一项都写明调用方式与上限。**没有第四样**；要加必须改契约、改 `apiVersion`。

### 3.1 `storage` —— 只读写自己的 `data/`

```js
storage.get(key)      -> Promise<string|null>
storage.set(key, val) -> Promise<void>
storage.remove(key)   -> Promise<void>
storage.keys()        -> Promise<string[]>
```

| 约束 | 值 |
|---|---|
| key 命名 | `^[a-z0-9][a-z0-9._-]{0,63}$` |
| value 类型 | string（插件自己序列化 JSON） |
| 单键上限 | 64 KB |
| 单插件总量 | 1 MB |
| 落点 | `<插件目录>/data/<key>`，路径由宿主拼接，**插件不能传路径** |

超限一律 reject 并给码（`KV_TOO_LARGE` / `KV_QUOTA_EXCEEDED`），不静默截断。

### 3.2 `ui.panel` —— 在设置页挂一块面板

**隔离方式（这条决定 `ui.js` 能干什么）**：`ui.js` 在 `<iframe sandbox="allow-scripts">` 里执行（**不给 `allow-same-origin`**），CSP `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'`，只通过 `postMessage` 桥接。

后果（正是我们要的）：
- 拿不到宿主的 `document`、`localStorage`、`QuoteApp`、`PIApp`——**读不到报价、单号、公司档案**；
- opaque origin 导致 `localStorage`/`indexedDB` 不可用，也就没有第二套存储；
- `connect-src` 被 CSP 关死，**发不出网络请求**。

桥只开两个方向的最小面：
```
插件 → 宿主  {type:'storage.get'|'storage.set'|'storage.remove'|'storage.keys', id, key, value}
宿主 → 插件  {type:'storage.result', id, ok, value?, code?}
插件 → 宿主  {type:'notify', level, text}
```
宿主对每条消息**校验 `event.source === 该 iframe 的 contentWindow`** 且 `type` 在白名单内，其余丢弃并记 `BRIDGE_REJECTED`。面板高度由插件上报 `{type:'resize', height}`，宿主钳制在 120–600 px。

### 3.3 `notify` —— 一条界面提示

```js
notify({ level: 'info'|'warn'|'error', text: string /* 1–200 字符，纯文本 */ })
```
- 纯文本，**禁 HTML/链接**（`<`、`>`、`http` 一律按字面显示）；
- 频率上限 **10 条/分钟**，超出丢弃并记 `NOTIFY_RATE_LIMITED`（防插件把界面刷死）；
- 通知**不得**带「报价」「单价」「发客户」这类字样的外发入口——v1 没有任何外发通道，提示只是提示。

### 3.4 两侧入口的调用约定（#178 / #179 都不许自己另定一套）

| 侧 | 文件 | 宿主给它什么 | 它必须导出什么 |
|---|---|---|---|
| 主进程 | `main` | vm 上下文：`module` / `exports` / `plugin: {id,version,dir}`（冻结）/ `host: {storage, log}`（冻结）/ 定时器 / `JSON` | `module.exports = { activate(host)?, deactivate()? }` |
| 渲染 | `ui` | `<iframe sandbox="allow-scripts">` + 引导页的 `<div id="root">` + `window.YanJie`（`storage` / `notify` / `resize`） | 无导出；加载即执行 |

四条判定：
1. `activate` 在加载成功后调用一次，**3 秒内返回**（允许 Promise），超时或抛错 → `status=error`；
2. `deactivate` 在禁用 / 卸载 / 重载 / 退出前调用一次，抛错只记日志、**不阻断**卸载；
3. 两个钩子都不写是合法的（纯 `ui.panel` 插件）；
4. 主进程侧**没有** `notify`（提示属界面），渲染侧**没有** `log`（日志走宿主捕获）——少一个口子就少一条误用路径。

**夹具已按此写好**，见 §8。`ui.js` 只经 `window.YanJie` 说话，**不裸调 `postMessage`**——把消息封包与 id 配对留给引导页，插件就不可能伪造 `type` 绕过白名单。

### 3.4.1 差异登记（#186 实测，**未收口，必须有人收**）

上表「渲染 | ui」那一行**当前实现不符合**，如实登记如下，不当成"已隔离"：

| 项 | 契约要求（§3.4 / §5） | 当前实现（`src/plugin-loader.js`） | 影响 |
|---|---|---|---|
| ui 容器 | `<iframe sandbox="allow-scripts">`（无 `allow-same-origin`） | 直接挂进设置页的 `[data-plugin-slot]`，**同页执行** | 插件能读宿主 `window`、`localStorage`、报价表单 DOM |
| 入口形态 | 无导出、加载即执行、只经 `window.YanJie` | ES 模块 `export function mount(el, api)`，能力面是 `api.storage/notify/log/on` | 插件写法与 §8 夹具不一致 |

为什么当时会走成同页：父页 CSP 是 `script-src 'self'`、禁 eval，iframe 内联方案当时没做，
加载器就用了 `import()` 挂模块——**技术上能跑，但把 §5 的红线让掉了**。
后果必须说白：**本版安装的插件是"受信本地代码"，不是被隔离的第三方代码**；
在收口前只应安装自己写或自己审过的插件。

收口方向（**判 `改实现`，不是改契约**）：ui 回到 iframe + 引导页内联源码
（`plugin:list{withSource:true}` 已经能拿到源码，`plugin:uiUrl` 保留作存在性/缓存戳诊断），
挂载/热替换/回滚都改走 `postMessage` 桥。这是一张独立卡的工作量，属 #179 的遗留缺陷，
不在 #186 的接口对齐范围内擅自改——改它等于动整个信任边界，需要 Racyn 点头。

---

## 4 IPC 契约（八条 + 两条补充）

**统一形状**：成功 `{ok:true, ...}`；失败 `{ok:false, code, reason}`。`code` 必须是下表枚举内的值，`reason` 是给人看的中文短句（≤120 字）。

**统一前置校验**：每条 handler 第一行都校验 `event.sender === mainWindow.webContents`，否则 `throw new Error('Unauthorized')`——沿用 `electron/main.js:1813` 既有做法，不新造一套。

| # | 通道 | 入参 | 成功出参 | 失败码 |
|---|---|---|---|---|
| 1 | `plugin:list` | — | `{ok, plugins:[{id,name,version,description,author,apiVersion,enabled,status,error,errorCount,installedAt,updatedAt,rolledBack}]}`；`status ∈ enabled/disabled/error` | `INTERNAL` |
| 2 | `plugin:toggle` | `{id, enabled}` | `{ok, plugin}`（同 list 单项）；**立即生效，不重启** | `NOT_FOUND` / `INVALID_MANIFEST` / `INTERNAL` |
| 3 | `plugin:install` | `{sourcePath}`（zip 或目录） | `{ok, plugin}`；落盘后立刻加载＝热插拔 | `BAD_SOURCE` / `INVALID_MANIFEST` / `UNKNOWN_PERMISSION` / `API_VERSION_MISMATCH` / `ID_CONFLICT`（同 id 已存在，install 不覆盖）/ `ID_MISMATCH` / `PATH_ESCAPE` / `TOO_LARGE` / `IO_ERROR` |
| 4 | `plugin:update` | `{sourcePath}` | `{ok, plugin}`；复用 install 的校验，额外要求版本更高 | 同 install，另加 `VERSION_NOT_NEWER`（含相等）与 `NOT_FOUND`（manifest 的 id 尚未安装——更新不负责首装，别拿 update 当 install） |
| 5 | `plugin:reload` | `{id}` | `{ok, plugin}`；热重载当前磁盘内容 | `NOT_FOUND` / `INVALID_MANIFEST` / `INTERNAL` |
| 6 | `plugin:uninstall` | `{id, keepData}` | `{ok}` | `NOT_FOUND` / `IO_ERROR` |
| 7 | `plugin:pickSource` | `{mode:'zip'\|'dir'}` | `{ok, path}`；`path=''` 表示用户取消（**不是失败**，`ok:true`） | `BAD_ARGS` / `INTERNAL` |
| 8 | `plugin:changed` | main→renderer 事件 `{id, status}` | 无返回（事件） | — |
| 9 | `plugin:storage` | `{id, op:'get'\|'set'\|'remove'\|'keys', key, value}` | `{ok, value}`；`value=null` 表示没这个键 | `BAD_ARGS` / `UNKNOWN_PERMISSION` / `KV_TOO_LARGE` / `KV_QUOTA_EXCEEDED` / `IO_ERROR` |
| 10 | `plugin:uiUrl` | `{id}` | `{ok, url, entry, mtimeMs}`；`url` 是插件目录内 `ui.js` 的 `file://` 地址，带 `?v=<mtimeMs>` 做缓存戳 | `NOT_FOUND` / `DISABLED` / `NO_UI` / `IO_ERROR` |

**渲染侧只有一种调法（#186 定）**：`window.desktop.plugin.invoke(channel, payload)`，通道名限上表 1–7、9、10 九条；
白名单之外的通道（含 `app:*`、`file:*` 这类主进程真通道）一律回
`{ok:false, code:'CHANNEL_NOT_ALLOWED', reason:'channel-not-allowed'}`，**不抛异常**。
理由：渲染页若能拼任意通道名，等于拿到全量主进程 IPC。`window.pluginApi` 与
`desktop.plugin<通道短名>` 两种旧形态**已删**（`#186`），不要再加回来。

`plugin:storage` 与 `plugin:uiUrl` 原属「八条」之外的补充通道：前者早已实装（`#178`），
只是本表漏记，现补；后者是 `#186` 新增，用于渲染侧判断"这个插件的 ui 到底能不能执行"
（存在性 + mtime 缓存戳），见 §3.4 的差异登记。

**完成码枚举（全量，实现方直接用）**：
`INVALID_MANIFEST` `ID_MISMATCH` `ID_CONFLICT` `API_VERSION_MISMATCH` `UNKNOWN_PERMISSION` `ENTRY_NOT_FOUND` `PATH_ESCAPE` `VERSION_NOT_NEWER` `NOT_NEWER` `NOT_FOUND` `BAD_SOURCE` `BAD_ARGS` `TOO_LARGE` `IO_ERROR` `KV_TOO_LARGE` `KV_QUOTA_EXCEEDED` `BRIDGE_REJECTED` `NOTIFY_RATE_LIMITED` `ROLLBACK_FAILED` `INTERNAL`
（`NOT_NEWER` 与 `VERSION_NOT_NEWER` 同义，保留旧名兼容；新代码只用后者。）

---

## 5 隔离机制：为什么「红线」能被执行

这一节是本契约里最容易被写成口号的地方，所以写成机制。

| 禁止项 | v1 用什么挡 | 挡不住的部分（诚实说明） |
|---|---|---|
| 发起网络请求 | 渲染侧：iframe `sandbox` 无 `allow-same-origin` + CSP `connect-src 'none'`；主进程侧：**vm 上下文不注入 `fetch`/`net`/`http`**，也不注入 `require` | 若将来允许插件 `require`，则等于把 Node 全套能力给它，联网无法阻止。**v1 因此不注入 `require`** |
| 读写插件目录之外的文件 | vm 里不注入 `fs`/`path`/`process`；`data/` 的路径由宿主拼接，插件只能传 key | 同上 |
| 访问报价 / 单号 / 公司档案 | iframe 跨源（opaque origin），拿不到宿主 `document`、`window.QuoteApp`、`localStorage` | 若改成同源 iframe 或直接注入 DOM，立刻失守——**这条是版式与加载器的硬约束** |
| 碰导出与外发通道 | 桥的消息类型是白名单（`storage.*` / `notify` / `resize`），**不转发任何 IPC 名** | 桥若被扩成「转发任意 IPC」，等于开总闸。**禁止** |

**vm 隔离的真实强度，我不吹**：`node:vm` 是「不注入能力」的实用隔离，不是强安全边界（历史上存在逃逸手法）。v1 的威胁模型是**自家或信任方写的轻插件，挡误用不挡敌意代码**。真要对敌意代码，必须上进程级/OS 级 sandbox，那是 v2 的事，不在本卡承诺范围内。

**加载前校验顺序（可判定，命中即停）**：

```
1 读 plugin.json（>64KB → TOO_LARGE；不是 JSON → INVALID_MANIFEST）
2 顶层是对象
3 字段类型逐个校验（§2 表）→ INVALID_MANIFEST
4 id 正则 → INVALID_MANIFEST
5 目录名 === id → ID_MISMATCH
6 apiVersion === 1 → API_VERSION_MISMATCH
7 permissions ⊆ 白名单 → UNKNOWN_PERMISSION
8 main/ui 路径 resolve 后在插件目录内 → PATH_ESCAPE
9 main/ui 文件存在 → ENTRY_NOT_FOUND
10 通过 → 才注入 iframe / 建 vm 上下文
```

**拒绝时的具体行为（四条，缺一不可）**：

1. 该插件 `status = 'error'`，`error = '<CODE>: <detail>'`（码在前，便于断言与用户搜索）；
2. **不执行任何插件代码**——连 `require(main)`、`new Function(ui)` 都不做；
3. 其余插件照常加载，主窗口照常可用，**不弹窗、不阻塞启动**；
4. **被拒的插件不进 `plugin:list`**；`install` / `update` 当场返回 `{ok:false, code, reason}`，`reason` 里写明是哪一条不过，界面把这段原文显示给用户。

> 第 4 条按 TL 2026-12-10 裁定改过一次（原稿要求"仍出现在列表里"）。改的理由是 #181 实测：被拒时插件目录根本没建（`plugins/` 下查无此目录），列表里挂一条不存在的东西，用户点卸载反而撞 `NOT_FOUND`——那是把一个失败变成两个失败。失败原因通过 `reason` 直达界面，可见性不丢。

---

## 6 降级四条与热更新回滚

### 6.1 四条降级（逐条可判）

| 情形 | 行为 | 判定（断言直接照抄） |
|---|---|---|
| **加载失败** | 该插件 `status=error` + `error` 文本；不执行代码；其余不动 | `plugin:list` 里该 id 的 `status==='error'` 且 `error` 非空；同一次 list 中其他插件 `status` 与失败前一致；主窗口 `main-start-clean` 不受影响 |
| **运行抛错** | 捕获 → `console.error('[plugin:<id>] ...')` → `errorCount += 1` → **不中断宿主**；连续失败达 **10 次**自动 `status=error` 并卸载运行时（文件与人保留） | 抛错后宿主功能全在；`errorCount` 递增；到 10 时 `status==='error'` 且 `enabled` 仍为 `true`（不偷偷改用户开关） |
| **禁用（toggle=false）** | 卸载运行时（iframe 移除、vm 销毁、定时器清空），**保留文件与 `data/`**；`status='disabled'`；再开立即恢复＝热插拔 | 关闭后 `status==='disabled'`、面板消失、`data/` 文件字节不变；再开 `status==='enabled'`、面板回来、`data/` 仍可读到原值 |
| **卸载（uninstall）** | 删插件目录；`keepData=false`（默认）连 `data/` 一起删；`keepData=true` 时把 `data/` **移到** `.orphan-data/<id>/` 再删目录 | `keepData:false` → 目录不存在；`keepData:true` → 插件目录不存在、`.orphan-data/<id>/data` 存在；两种情况下 `plugin:list` 都不再有该 id |

> `keepData:true` 为什么必须**移出去**而不是"少删一点"：插件目录被删后 `data/` 无处安放；留在原地等于让目录名与 manifest 脱钩，下次同 id 重装会静默"继承"旧数据——那是跨安装的数据串门。

### 6.2 热更新回滚（原子替换）

```
① 校验新包（§5 全部步骤 + version > 当前 version，否则 VERSION_NOT_NEWER）
② 解到 .staging/<id>-<ts>/   ← 失败：清 staging，磁盘零改动
③ 当前 <id> 整目录移到 .backup/<id>/<oldVer>-<ts>/
④ .staging/<id>-<ts> 改名到 <id>
⑤ 重新加载（iframe 重建 / vm 重建）
⑥ 成功 → 保留最近 1 份 backup，删更早的；失败 → 回滚（见下）
```

**回滚（⑤ 失败时，必须执行完再报错）**：
```
删 <id>；把 .backup/<id>/<oldVer>-<ts> 移回 <id>；重新加载旧版
回滚成功 → {ok:false, code:'<原失败码>', reason:'…已回滚到 <oldVer>'}，plugin.rolledBack=true
回滚自身失败 → {ok:false, code:'ROLLBACK_FAILED', reason:'…需人工处理'}
```

**判定（三条，缺一不算通过）**：
1. 更新失败后，`plugin:list` 里该 id 的 `version` **逐字等于**更新前的版本；
2. 旧版功能可用（面板能挂回、`data/` 里旧键还能读到）；
3. `.staging` 不留残目录；`.backup/<id>/` 里保留的那份版本号 = 更新前版本。

---

## 7 TL 要我额外回答的三件

### ① 同 id 不同版本并存怎么处理

**不并存。** 一 id 一目录（§1 硬判据 2：目录名 === id），版本只体现在 manifest 的 `version` 与 `.backup/<id>/` 里。

- 正常路径：`plugin:update` 替换 + 备份最近 1 份，旧版**不参与加载**；
- 手放两份（如 `<id>` 与 `<id>@1.0.1`）：后者目录名 ≠ 其 manifest `id` → `ID_MISMATCH`，`status=error`，`reason` 写「疑似重复安装，请卸载后重装」；
- 故意改 `id` 装两份：按契约就是**两个插件**，互不影响、各有 `data/`。这不是漏洞，是明确定义。

**为什么不并存**：并存就要定"加载哪一份"的优先级，而优先级一旦存在，"我改了却不生效"就会变成常驻故障；且同一 id 两份会共享读者认知、不共享 `data/`，必然出现"数据看不到"的误报。

### ② `apiVersion` 升级的兼容策略

- 宿主内置 `SUPPORTED_API = [1]`（v1 只有 1）；manifest 的 `apiVersion` 取**交集判定**，不在集合内 → `API_VERSION_MISMATCH`。
- 未来 v2：`SUPPORTED_API = [1,2]`，**老插件继续用 1 跑**（这是单向兼容：宿主向上兼容旧插件）。
- **不做**「同一插件多 apiVersion 并存」——一个 id 只有一份，插件升级 apiVersion 必须同时抬 `version`，走 §6.2 的更新流程。
- **不做降级**：v1 规则「只接受更高 version」（`VERSION_NOT_NEWER`，相等也算不更高）。要回退只能卸载重装。
- 拒绝文案必须写清怎么办：「本版本支持 apiVersion 1，该插件要求 2。请升级言界，或改用面向 apiVersion 1 的插件版本。」

### ③ 插件是否随安装包内置

**默认不内置。** 三条理由，都是会咬人的：

1. **会和用户装的重名**：插件活在 `<userData>`，内置的必须先解包到那儿。用户自己装过同 id 的，解包就会覆盖他的版本或冲突——而"我的插件被软件更新悄悄换掉"是没法解释的。
2. **内置＝绕过安装校验**：安装路径有一整套 §5 校验与用户确认。内置的没人看过 manifest，等于给发行包开一个"不经权限校验就进渲染进程"的口子——这正是本契约要堵的门。
3. **热更新的语义会被污染**：内置插件用户卸载后，下次启动又出现（因为解包逻辑会重建），等于用户无法摆脱它。而"要不要内置"一旦可配，就得再定一套「内置只读、不可卸载」的语义，v1 不背这个复杂度。

若将来确要内置：必须单独定 `builtin: true` 标记 + 「只读、不可卸载、不可更新」三态语义 + 与用户安装同 id 时的优先级，属 v2。

---

## 8 最小示例插件（可直接当夹具）

路径：`fixtures/plugins/com.example.sample/`（**已按 TL 裁定迁出 `audit/`**，进版本库，别的克隆也能用）
功能：一个面板，显示「已点击 N 次」并提供 `+1` 按钮；用 `storage` 计数，用 `notify` 提示；**不联网、不碰单据**。

```
fixtures/plugins/                    # ← 已入版本库
  com.example.sample/                # 正样本：可加载、可点、可存储
    plugin.json
    index.js                         # 主进程侧：只用 host.storage，不 require
    ui.js                            # 渲染侧：只经 window.YanJie，不裸调 postMessage
  neg/                               # 五个负样本，一个目录只坏一处
    com.example.bad-a/plugin.json    # 缺 id              → INVALID_MANIFEST
    com.example.bad-b/plugin.json    # permissions 含 net → UNKNOWN_PERMISSION
    com.example.bad-c/plugin.json    # apiVersion 2       → API_VERSION_MISMATCH
    com.example.bad-d/plugin.json    # main 逃出目录       → PATH_ESCAPE
    com.example.bad-e/plugin.json    # 目录名 ≠ id         → ID_MISMATCH
audit/caliber-plugin/
  CALIBER.md                         # 本文（audit/ 仍被 .gitignore 忽略）
  check-contract.js                  # §5 九步的可执行参照实现 + 断言（指向 ../../fixtures/plugins）
```

**已跑过**（我这一侧，源码态，`node audit/caliber-plugin/check-contract.js`）：

```
PASS 正样本 … 预期=null 实得=null
PASS 缺 id / net / apiVersion 2 / PATH_ESCAPE / ID_MISMATCH 各一条
PASS 白名单仍是 storage / ui.panel / notify
TOTAL=6+1  FAILED=0      # node --check 三个 .js 全 0
```

**它不是 #178 可以照抄的实现**：`check-contract.js` 是给契约对表用的参照，落地必须按 `electron/main.js` 既有 IPC 风格重写，并且每条 handler 首行校验 `event.sender`（§4 前置校验）。

作为夹具的用法：

| 卡 | 怎么用它 |
|---|---|
| #178 主进程宿主 | `plugin:install {sourcePath: fixtures/plugins/com.example.sample}` → 期望 `ok:true`、`status='enabled'`；再拿 `fixtures/plugins/neg/*` 五个逐个 install，应分别回 §8 表里的码，且**装不进去、不影响正样本** |
| #179 渲染侧加载器 | 挂出面板后点 3 次 `+1`，重载言界仍显示 3（`storage` 生效）；`YanJie.notify` 在点到 5 次时弹一条；面板高度按 `resize` 上报 |
| #180 设置页 | 列表应显示 `name`/`version`/`description`/`author`/开关/卸载；坏插件要能看见 `error` 码而不是消失 |
| #181 最小验证 | 负样本已现成，不用再造；热更新回滚的样本需自造：把正样本 `version` 改成 `1.0.1` 且让 `ui.js` 首行抛错 → 更新应失败且 `version` 回到 `1.0.0` |

**位置已定**：夹具在 `fixtures/plugins/`（TL 2026-12-10 裁定），**不在** `audit/` 下，所以它进版本库、别的克隆也拿得到；`CALIBER.md` 与 `check-contract.js` 仍留在 `audit/`（`audit/` 被 `.gitignore:58` 忽略，属过程材料）。校验器已改为指向 `../../fixtures/plugins`，改完重跑仍是 6+1 / 0。

---

## 9 缺失 / 不规范 / 建议改法（三栏）

| 缺失项 | 不规范项 | 建议改法（+ 依据） |
|---|---|---|
| 无插件机制 | 当前所有功能都编在 `quote.js` / `pi.js` / `main.js` 里 | 按 §1–§4 建宿主与契约。依据：Racyn 要「小功能快速产出、不耽误使用、轻量化」 |
| 无权限概念 | 现有 `preload` 无条件 `exposeInMainWorld('desktop', …)`，渲染侧什么都能调 | 插件侧**不暴露 `desktop`**，只给 iframe 桥的三个消息类型（§3.2）。依据：`preload.js` 现在是全量暴露，插件复用等于把 IPC 总闸给插件 |
| 无隔离机制 | 若 `ui.js` 直接注入设置页 DOM，插件可读 `QuoteApp`/`localStorage` | iframe 无 `allow-same-origin` + CSP（§5）。依据：这是「不许访问报价与单号」唯一可执行的实现 |
| 无版本/回滚 | 现有模板包 `pack:save` 是覆盖写，无备份 | `.staging` + `.backup` 两段式替换（§6.2）。依据：#162 已暴露"覆盖写失败就丢原件"的风险 |
| 无失败可见性 | 加载失败若只 console，用户看不到 | `status=error` + `error` 码；被拒时不入列表、失败原因走 `reason` 直达界面（§5）。依据：#168 的降级留痕同理——不显示原因等于没解释 |
| 单插件无资源上限 | 无键值上限概念 | §3.1 的 64 KB / 1 MB / 10 条每分钟（**已定稿**，见 §10） | 

---

## 10 待 Racyn 审定（我不代定）

**已由 TL 2026-12-10 裁定、不挂账的两项**：① 资源上限按建议值**定稿**——单键 64 KB、单插件 1 MB、通知 10 条/分、面板高 120–600 px；② 主进程侧 v1 **不注入 `require`**（`node:vm` 只给 `module`/`exports`/`plugin`/`host` 与定时器）。

| # | 事项 | 我的建议 | 不定的后果 |
|---|---|---|---|
| ③ | 插件是否需要**签名/来源标识** | v1 不做，只在列表显示 `author` | 不做签名就无法区分"谁写的"，但本机自用场景下可接受 |
| ④ | 是否需要"停用全部插件"一键开关（排障用） | 建议 v2 加 | 出问题时要一个个关 |

价格、费率、条款类结论一律**待 Racyn 审定**；本文不涉及任何报价与金额。
