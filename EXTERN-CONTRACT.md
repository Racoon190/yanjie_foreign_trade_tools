# 外部数据接入契约（EXTERN-CONTRACT）

> 交付：#54。数据层在 `electron/extern/`，对外只暴露 `window.Extern`。
> 消费者：#55（HS 反查）、#56（港口红绿灯 / 事件提示 / 船期）、#57（断言）。
> **按这份写，别各自发明形状。** 形状要改，先改这里。

---

## 〇、三十秒版

```js
// 渲染层（无需引任何脚本，preload 已注入）
const meta = await window.Extern.ports.meta();               // {ok, count, congestionMerged, stale}
const st   = await window.Extern.ports.status('Shekou');     // {ok, level:'red', code:'CNSHK', nameCn, detail…}
const evs  = await window.Extern.incidents.forPort('Qingdao');// [{title, severity, pending, note…}]
const codes= await window.Extern.hs.lookup('挖掘机');         // [{code, name, unit, rebate, expired…}]
const eta  = await window.Extern.eta.estimate('Tianjin','Callao'); // {nm, seaDays, totalDays, durationText, basis…}
const road = await window.Extern.road.estimate({lat:36.65,lng:117.12,label:'济南'},{lat:52.24,lng:16.85,label:'Mosina'}); // {method:'local', km, drivingMinutes, drivingHuman…}
```

全部 `async`、统一信封 `{ok:boolean, data?, reason?, cached?, stale?}`、**永不 throw**、**永不因为取数失败阻断单据操作**。

---

## 一、接线（已落，别再改）

| 位置 | 内容 |
|---|---|
| `electron/main.js` | `const externLayer = require('./extern')` + 在 `app.whenReady()` 里 `externLayer.register(ipcMain)`（必须在 ready 之后：要 `app.getPath('userData')`） |
| `electron/preload.js` | `contextBridge.exposeInMainWorld('Extern', {...})`，嵌套 `ports/incidents/hs/eta/road/routes/refresh/health` |
| `electron/extern/index.js` | 所有 `ipcMain.handle('extern:*')` 都在这里 |

通道清单（渲染层不要直接 `invoke`，走 `window.Extern`）：

```
extern:health            extern:ports-status        extern:ports-bulk
extern:ports-meta        extern:incidents-list      extern:incidents-port
extern:incidents-route   extern:hs-lookup           extern:eta
extern:road-estimate     extern:routes-list         extern:refresh
```

**断网开关**：`--smoke-test` 或 `YANJIE_EXTERN_OFF=1` 时整个数据层 offline，所有调用返回 `{ok:false, reason:'OFFLINE_MODE'}`（或读旧缓存并带 `stale:true`），**一个网络请求都不发**。所以冒烟断言可以安全地调这些接口。

---

## 二、契约（逐字段）

### 2.1 `ports`

```ts
status(key: string): Promise<{
  ok: boolean
  level: 'green'|'yellow'|'red'|'unknown'   // 永远有值，取不到就是 'unknown'
  code?: string        // UN/LOCODE
  nameCn?: string; nameEn?: string; country?: string
  detail?: string      // 来源原文（中文），不要改写
  updatedAt?: string   // 来源 updated_at，ISO
  lat?: number; lng?: number
  terminals?: number   // 同码多码头被聚合时 >1
  matchedBy?: 'code'|'name'|'compact'|'cjk'|'city-cn'|'alias'|'token'|'loose'
  normalizedFrom?: string   // 原始写法（如 "Qingdao, China"）
  normalizedTo?: string     // 归一后（"Qingdao"）
  candidates?: Array<{code,nameCn,nameEn,country,level}>   // ok:false 且能给出候选时
  reason?: 'NOT_FOUND'|'AMBIGUOUS'|'EMPTY_KEY'|'NO_DATA'|'OFFLINE_MODE'|'TIMEOUT'|…
  source?: string; fetchedAt?: number
}>
```

- `bulk(keys[])` → `{ok, data: { [key]: statusObj }, fetchedAt}`；**每个 key 的失败不影响其它 key**。
- `meta()` → `{ok, source, fetchedAt, count, totalRaw, congestionMerged, stale, reason?}`。

**红绿灯语义**（#58 起以拥堵源为主）：

| 来源 | 取值 | 说明 |
|---|---|---|
| `levelSource:'congestion-points'` | 终端最重等级 | 主源。214 个海港终端里 **黄 148 / 红 69 / 绿 0** |
| `levelSource:'ports'` | `/api/ports` 的 `congestion_status` | 兜底；**绿色只可能来自这里**（`"0"`，实测 7 条） |
| `levelSource:'none'` | `unknown` | 两个源都没有它的状态 |

`unknown` **不是绿色**，UI 必须显示成灰色/无数据，不许拿绿色兜底。
「没出现在拥堵列表」本身**不产生绿色**——因为拥堵源里一条绿色都没有，凭空发绿就是造数据。

`terminals` 是**拥堵终端条数**（青岛 3、天津 6、宁波 5），`terminalRows[]` 给悬停用（`{name, level, detail}`）。
`entries` 是同 UN/LOCODE 的码头记录数，仅供排障，UI 不需要展示。

### 2.2 `incidents`

```ts
forPort(key, opts?: {radiusNm?: number}): Promise<{
  ok, data: Incident[], port?: {code,nameCn,coordSource}, radiusNm
}>
forRoute(a, b, opts?: {radiusNm?: number}): Promise<{
  ok, data: Incident[], from, to, radiusNm, basis: string
}>
list(): Promise<{ok, data: Incident[]}>

type Incident = {
  id, title, desc, region, categoryLabel,
  severity: 'high'|'normal',
  effectiveFrom: string,      // ISO；来源原文另存 effectiveFromRaw
  createdDaysAgo: number|null,
  pending: boolean,           // 来源生效日晚于现在
  stale: boolean,             // created_at 超过 30 天（降权用）
  dateSuspect: boolean,       // 生效日比创建日晚 1 年以上，疑为结束日期误填
  note: string,               // 必须原样显示给用户的一句话（见下）
  danger: boolean,            // severity==='high' && !pending
  lat, lng,
  matchedBy?: 'region'|'nearby'|'region+nearby',
  distanceNm?: number,
  matchConfidence?: 'high'|'low'   // 仅 forRoute
}
```

**`note` 必须显示，不许自己另写一句。** 它有两种：

- 正常：`来源未提供结束时间，仅按来源生效日陈述`
- 异常：`来源「生效日」晚于创建日一年以上，疑把结束日期填进了生效日；请以原文描述为准`

> 数据源**没有 `effective_to`**。所以任何地方都不许写「持续中」「正在进行」「已解除」。
> 只能说「来源生效日 2026-10-21」。这条是硬约束，实测数据里没有结束时间。

### 2.3 `hs`

```ts
lookup(productName): Promise<{
  ok, data: Array<{code, name, unit, rebate, control, inspection, expired:boolean}>,
  query, empty?, cached?, stale?, source:'hsbianma.com',
  reason?: 'EMPTY_NAME'|'NAME_TOO_LONG'|'TIMEOUT'|…
}>
```

- **多码全返回，不自动选第一条**：`挖掘机` 实测 8 条（含整机与配件），`excavator` 2 条。
- `expired:true` 表示来源标了「[过期]」，UI 必须显式标出，**不许静默当有效码**。
- 用户手填过的码**永不被自动覆盖**（这条是消费方 #55 的责任，数据层不写字段）。

### 2.4 `eta`

```ts
estimate(a, b, opts?: {assumedKnots?, portDays?, bufferDays?, departAt?}): Promise<{
  ok, nm, seaDays, portDays, bufferDays, totalDays,
  method: 'polyline'|'greatcircle',
  basis: string,            // 含「本机估算，非船公司班期」
  confidence: 'low'|'medium',
  assumedKnots, etaDate, departDate, from, to, route,
  durationText: string,     // 「约 35 天（海上航行约 30 天 + 港口作业 2 天 + 缓冲 2 天）」
  totalMinutes: number, durationHuman: string,   // 与陆运同一套「分钟→天/小时」口径
  reason?: 'PORT_NOT_FOUND'|'NO_GEOMETRY'|'EMPTY_ENDPOINT',
  missing?: Array<{key, reason, candidates}>
}>
```

**`durationText` 是必须显示的那一句。** 用户问的是「天津到卡亚俄一般走多少天」，
所以界面要直接回答这句话，不能只丢一个 `totalDays: 35` 让人自己拼。

**数据源不提供船期。** `/api/routes` 只有折线坐标。所以：

- `method='polyline'`：起讫港名字能对上一条已发布航线时，沿折线量距（实测仅 3 条示范航线，几乎不会命中）；
- `method='greatcircle'`：否则大圆距离 × 绕航系数 1.12；
- `confidence` 最高只到 `medium`（polyline 且两端都是海港坐标时），其余一律 `low`；
- `basis` 必须整句展示给用户，它包含航速、作业天数、缓冲天数与「非船公司班期」。

### 2.4b `road`（陆运驾车，本地估算）

```ts
estimate(from, to, opts?: {assumedKmh?, roadFactor?, hoursPerDay?}): Promise<{
  ok, method: 'local',     // 恒为 local
  km, straightKm, drivingMinutes: number, drivingHuman: string,   // '4 天 9 小时'
  daysOnRoad, daysHuman, hoursPerDay, assumedKmh, roadFactor,
  basis: string,           // 含「本机估算，非真实路况」
  confidence: 'low',
  roadmap: string,         // 说明接真实路况需自申请 token
  from, to, source, reason?: 'POINT_NOT_FOUND'|'NO_GEOMETRY', missing?
}>
```

`from` / `to` 可以是**港口名**（走已缓存目录，支持 `Qingdao, China` 这种带国家写法），
也可以是 **`{lat, lng, label}`**——陆运从厂门口或仓库起算，不能只认港口。

**合规红线（写死，别绕）**：源站点的驾车规划走 `api.mapbox.com/directions` 并带**他们自己的 token**。
复用等于偷配额、违反 ToS，被限流是我们背锅。所以本模块：

1. `method` 恒为 `'local'`；
2. 全程**不发任何网络请求**；
3. `confidence` 恒为 `'low'`，`basis` 必含「本机估算，非真实路况」与「未计入实时路况、通关排队、轮渡班次与装卸等待」；
4. 接口返回里**不许出现** `access_token` / `pk.` 令牌 / `directions/v5`（离线自检有一条守这个）。

算法：`km = 大圆公里 × 1.25`、`drivingMinutes = km ÷ 65 × 60`、
`daysOnRoad = ceil(drivingMinutes ÷ (9 × 60))`——司机要休息，不按 24 小时连开。
真实路况要不要接（自申请免费 token，约 10 万次/月）待 Racyn 定；他没定之前这里只做本地估算。

**分钟换算**（`minutesToHuman`，海陆共用）：

| 输入 | 输出 | 规则 |
|---|---|---|
| 45 | `45 分钟` | 不足 1 小时 |
| 150 | `2 小时 30 分` | 不足 1 天 |
| 6306 | `4 天 9 小时` | **绝不输出 4.375 天** |
| 1440 | `1 天` | 零小时不写「1 天 0 小时」 |
| 57600 | `40 天（约 1.3 个月）` | 超 30 天才加月概览，按 30 天/月折算 |

天数永远准的，月只是量级概览——不要拿「约几个月」写进单据。

### 2.5 `refresh` / `health`

```ts
refresh(scope: 'all'|'ports'|'incidents'|'routes'|'cache')  // 强制重取，用于"刷新数据"按钮
health()  // {ok, offline, cacheDir, http:{calls,offline,timeoutMs}, providers, eta:{assumedKnots,portDays,bufferDays,detourFactor}}
```

---

## 三、数据源实测事实（别照文档想当然）

| 端点 | 实测 | 要点 |
|---|---|---|
| `/api/ports` | 2,843,487 B / 2848 条 | 海港 1000；`name_cn`/`name_en` **全空**，名字只在 `port_name_cn`/`port_name_en` |
| `/api/congestion-points` | 65,650 B / **数组 217 条**（214 条 port，1 railway、2 highway） | **拥堵等级主源**，按终端更新；`details` 最全；**无 code / 无英文名 / 无国别**；**零绿色** |
| `/api/incidents` | 4,196 B / **仅 6 条** | `{data,page,pages,per_page,total}`，无 `effective_to` |
| `/api/routes` | 8,848 B / **3 条** | 全是用户自建示范线（"测试路线1"/"中国-美西航线"/"cosco越南直航"），**无船期字段** |
| `/api/routes/geojson` | 8,503 B / 33 features | 线的坐标点只有 11~16 个，跨洋段是几段大直线 |
| `hsbianma.com/search` | 44,145 B（挖掘机） | 服务端 HTML 表格，21 个 `<tr>`，编码列可能带 `[过期]` |

目录规模（实测，`ports.meta()`）：**1003 条** = 海港 1000 + **仅拥堵港区 3**（青岛港前湾港区、南京港龙潭、达米埃塔）；
其中 **191 条**挂上了拥堵终端，共 **214 个**终端；绿色条目 **7** 条（全部来自 `/api/ports`）。

**覆盖率**：应用内置 415 个港口名，命中 **327（78.8%）**，等级分布 `green 4 / yellow 107 / red 62 / unknown 154`。
未命中的 88 个里，中国侧只剩 `Lianyungang / Yantai / Rizhao / Dalian`（两个源都没有），
其余是中东/非洲中小港（`Khalifa Port / Yanbu / Duqm / Umm Qasr…`）——拥堵源只给中文名，没有 code 可桥。

> `#66` 收紧宽松匹配后，覆盖从 330 降到 327。掉的 3 个逐个核过：`Calabar`、`Hambantota`、`Ho Chi Minh (transit)`
> **两个源里根本没有**（原来靠字符子串撞上的，是假命中）；`Manzanillo (Panama)` 的基点同名两港
> （`MANZANILLO,PA` / `MANZANILLO,MX`），按规则应给候选而不是替用户选。
> 同时用"音译尾部差异"把 `Aqaba→AQABAH`、`Malmo→MALMOE` 两个**真**港口捞了回来。
> 所以这不是覆盖率退步，是把 3 个错配换成了 0 个错配。

> 校准一条早先的错判：**青岛现在有数据了**（黄，3 个终端）。它是"只有终端、没有海港记录"的港，
> 靠"仅拥堵港区"进目录 + 英文名→中文城名桥接（`Qingdao → 青岛`）才查得到。
> 但**大连仍然没有**——拥堵源里真的没有大连，UI 必须写「该港口无拥堵数据」，不许显示成畅通。

---

## 四、匹配规则（可复现，按此顺序）

港口 key 可以是 UN/LOCODE、英文名或中文名：

0. **剥尾部「, 国家」再匹配**：应用里的港口值是对外写法（`Qingdao, China`、`Lagos, Nigeria`），
   纸面 `Port of loading` 直接印这串，所以不能改默认值，只能在查询时归一化。
   只剥逗号/分号后最后一段，**括号一律不动**（`Lagos (Apapa)` 的括号是区分码头的关键）。
   归一化成功时返回带 `normalizedFrom` / `normalizedTo`；剥完仍有多个不同 LOCODE 则照旧 `AMBIGUOUS`。
1. `code` 精确（大写、去非字母数字）
2. 英文名/中文名归一后**精确**
3. **紧凑形式**精确：`Lagos (Apapa)` 与 `LAGOS--APAPA` 都得 `lagosapapa`
4. 中文名/简称包含（key 含 CJK 时）
5. **英文/拼音 → 中文城名桥**（`CN_CITY`：`qingdao→青岛`、`dalian→大连`…）：拼音查不到海港时，按中文城名找"仅拥堵港区"。**青岛靠这一步才不至于永远灰灯**
6. 人工别名表（只收无歧义项：`tincanisland→NGTIN`、`shekou→CNSHK`…）
7. 词元（≥4 字符）全部命中：**唯一**才采用
8. **词元序列包含**（最后一道宽松匹配）：按词边界、连续、被短的一方 ≥4 字符；
   容忍音译尾部差异（`Aqaba↔AQABAH`、`Malmo↔MALMOE`：长度 ≥5、差 ≤2）。
   **不做字符级子串**——那会让假港名 `Zzqq Not A Real Port 999` 因为含 `ota` 命中日本「太田」。
   命中多条时同样按 LOCODE 判断：同码聚合，不同码 `AMBIGUOUS` + `candidates`。

**同码补齐**：命中单条码头记录后，把它**同 UN/LOCODE** 的其它记录一并纳入再聚合
（`Ningbo` 原本只命中 `nameEn="Ningbo"` 那一条，而宁波 5 个码头是 5 条记录 → 补齐后 `terminals:5`）。
不同 LOCODE 绝不合并。

**收口规则**：

- 命中多条但**同一个 UN/LOCODE** → 按港聚合，`terminals:n`，等级取**最严重**（上海 2 个码头、宁波 5 个、USLGB 6 个）；
- 命中多条且**不同 LOCODE** → `ok:false, reason:'AMBIGUOUS'` + `candidates`，**不猜**；
- 一条都没命中 → `ok:false, level:'unknown', reason:'NOT_FOUND'`。

事件匹配：`region` 文本（只比对港名，**不比对国名**——否则「中国西藏」会挂到任何中国航线）+ 坐标邻近（港口 120nm / 航线 150nm）。
航线走廊是**起讫港大圆直线**，跨陆地会有假阳性，所以纯邻邻近命中的标 `matchConfidence:'low'`。

---

## 五、缓存

| 数据 | TTL | 说明 |
|---|---|---|
| ports | 24h | **落盘的是裁剪结果** `{ports:1000, others:1848}`，不是 2.8MB 原文 |
| congestion-points | 6h | 落盘的是**已过滤海港**的 214 条；读缓存时再过滤一次（老缓存里是 217 条，含 1 railway / 2 highway） |
| incidents | 1h | |
| routes | 7d | |
| HS | 30d | 空结果不缓存（可能是反爬页，缓存 30 天等于自锁） |

落盘 `app.getPath('userData')/extern-cache/<url sha1 前16位>@<YYYYMMDD>.json`。
读：取该 URL 最新且仍在 TTL 内的一份；全部过期则**回退最新一份并标 `stale:true`**，断网时界面仍有旧数据。
`refresh('cache')` 会 prune 到 80 个文件。

实测：首次 `ports.meta()` 11,977ms（2.8MB 下载），命中缓存后 2~3ms；第二轮 `Shekou/incidents/hs` 全部命中，**新增 HTTP 调用 0 次**。

---

## 六、硬约束（写进代码，不靠自觉）

1. **第三方数据一律不进纸面。** 导出 PDF 里不许出现拥堵、红绿灯、军事演习、ETA、船期。
   实测：PI 预览文本 2060 字符，检索 `拥堵/红绿灯/军事演习/实弹射击/ETA/船期` **0 命中**。
2. **不许把估算说成班期。** `eta.basis` 固定含「本机估算，非船公司班期」，UI 不要自己另写「预计船期 27 天」而不带这句。
3. **不许臆造时间状态。** 来源没有结束时间 → 不写「持续中」；`dateSuspect` → 不写「2028 年才生效」。
   免责句**不许互斥**：`note` 的第一句「来源未提供结束时间」每条都在，日期异常时把它追加在后面，不能顶掉。
4. **取数失败不阻断业务。** 任何 `ok:false` 都只影响提示区，不影响开单、算钱、导出。
5. **不接付费通道。** `platform.hsciq.com` 是套餐制，待 Racyn 审定；HS 只走公开页解析。

---

## 七、给 #55 / #56 / #57 的接口说明

**#55（HS 反查）**：把 UI 调用切换到 `window.Extern.hs.lookup(name)`。
当前存在两份实现需要收口（**这是已知重复，不是遗漏**）：

- `electron/extern-hs.js` + `main.js` 的 `ipcMain.handle('extern:hs:lookup')`（临时方案）
- `src/extern-shim.js`（渲染层兜底，检测到 `window.Extern.hs.lookup` 已存在会自动让位，实测 `hs.__source` 未出现 → 原生生效）

切换完成后按下表删除，避免两套解析长期并存：

| 删除项 | 位置 |
|---|---|
| `require('./extern-hs')` | `electron/main.js:26` |
| `extern-hs` handler 注释块 + handler | `electron/main.js:2058-2068` |
| `externHsLookup` | `electron/preload.js:23` |
| `src/extern-shim.js` 及其 `<script>` | `src/index.html:1627` |

> 我没有在并发批次里动别人的文件。删的时候核对行号（本批 main.js 正被多人改，行号会漂）。

**#56（红绿灯 / 告警 / 船期）**：
`bulk()` 一次拿齐表格里所有港口的状态，别在循环里逐个 `status()`；
悬停详情的文本直接用 `detail`（来源原文），不要二次翻译或润色；
事件只能用 `note` + `effectiveFrom` 陈述，`pending` 的不要当"正在封海"，`dateSuspect` 的要提示以原文为准；
船期区必须整句展示 `basis`。

**#57（断言）**：`require('./electron/extern/selftest').run()` → `{total, failed, rows}`，**离线、无网络、不依赖 electron**，可以直接进 smoke（当前 50 条）。

---

## 八、交付证据（本批实测）

| 项 | 结果 |
|---|---|
| `node --check` | `extern/geo|http|cache|ports|incidents|routes|eta|hs|index|selftest.js`、`main.js`、`preload.js` **全部 0** |
| 船期显式化（#79） | `Tianjin → Callao`：`10083 nm / 海上 30 天 / 合计 35 天`，文案「约 35 天（海上航行约 30 天 + 港口作业 2 天 + 缓冲 2 天）」；`Tianjin, China → Callao, Peru` 同值（剥国家后缀生效）；青岛/上海 → 卡亚俄 35 天 |
| 分钟换算（#79） | `6306 → 4 天 9 小时`、`150 → 2 小时 30 分`、`1440 → 1 天`、`57600 → 40 天（约 1.3 个月）`、`306720 → 213 天（约 7.1 个月）` |
| 陆运本地估算（#79） | 济南→Mosina `9368 km / 8647 分钟 = 6 天 / 在途 17 天`（`method=local`、`confidence=low`）；天津→上海 `1194 km / 18 小时 22 分 / 在途 3 天`；全程无网络请求、无 token |
| 离线自检 | `TOTAL=69 FAILED=0`（匹配优先级、同码补齐、同港区红黄取最重、拥堵压过 ports 绿、不在拥堵列表不发绿、青岛只靠拥堵源可查、**假港名零误配**、音译差异、真歧义、时间语义、日期异常、缓存 TTL/落盘/剪枝、HS 解析、ETA 数值、HTTP 超时/断网） |
| 真机（`electron .` + CDP） | `window.Extern` 五个命名空间齐全；`health/ports.meta/status/bulk/incidents.forPort/forRoute/hs.lookup/eta.estimate` **全部 ok:true** |
| 港口四例（#58 验收） | `Qingdao → yellow / 3 终端`（city-cn）、`Shanghai → red / 3`、`Ningbo → yellow / 5`、`Lagos (Apapa) → red / 1`（name） |
| 默认写法归一（#69） | `Qingdao, China → yellow / 3`（`normalizedTo=Qingdao`）、`Shanghai, China → red / 3`、`Tianjin, China → yellow / 6`；`Lagos, Nigeria → AMBIGUOUS` 带 2 个候选（庭坎黄 / 阿帕帕红），拒绝猜；`Lagos (Apapa)` 括号不被剥、仍 red / 1 |
| 事件 | 6 条；`Qingdao` 命中「军事活动一鲁航警913/26」67nm（region+nearby）；`Los Angeles` 命中大桥封闭 0nm |
| HS | 挖掘机 8 条（含 1 条过期）、excavator 2 条、自卸车 13 条；`[过期]` 正确置 `expired:true` |
| ETA | 上海→拉各斯 7403nm / 航行 22 天 / 全程 27 天 / `greatcircle` / `low`；青岛→拉各斯 7214nm / 26 天（青岛坐标来自拥堵源，`basis` 已标注） |
| 缓存 | 第二轮全部命中，新增 HTTP 调用 **0** |
| 纸面 | `拥堵/红绿灯/军事演习/实弹射击/ETA/船期` 命中 **0** |

**未验证**：打包态（`dist` 里仍是 11:31 的旧包，不含本批）；#56 的 UI 尚未接入，所以"悬停显示详情""红绿灯圆点"本身还没有真机截图。

---

## 九、改动文件清单

**新增**

```
electron/extern/index.js       register(ipcMain) + createExtern（测试用）
electron/extern/ports.js       港口匹配 + 同码聚合 + congestion 合并
electron/extern/incidents.js   事件归一 + 港口/航线关联
electron/extern/eta.js         船期估算
electron/extern/hs.js          hsbianma 表格解析
electron/extern/routes.js      航线折线 + 距离
electron/extern/cache.js       落盘缓存（按 URL+日期分文件，TTL，剪枝）
electron/extern/http.js        取数（8s 超时、体积上限、永不 throw、可断网）
electron/extern/geo.js         大圆距离 / 点到折线 / 名称归一
electron/extern/selftest.js    50 条离线断言
EXTERN-CONTRACT.md             本文件
```

**修改（各 2~3 行，全部是可回滚的加法）**

| 文件 | 改动 |
|---|---|
| `electron/main.js` | `require('./extern')` + `app.whenReady()` 里 `externLayer.register(ipcMain)`（try/catch） |
| `electron/preload.js` | 新增 `contextBridge.exposeInMainWorld('Extern', …)` |

**未改**：`package.json`、任何 `src/*`、`paper-css`、`docno`、单据字段、纸面渲染。
