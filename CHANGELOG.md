# 更新日志

## v1.8.1 — 2026-12-02

**修复**

- 报价计算不再无视贸易术语：之前不分 FOB / CIF / EXW，一律把国内费用、海运费、保险费全部加进报价，
  选 FOB 也会报出含运费的价。现在按 INCOTERMS 卖方成本口径分别计入：
  - **EXW** 产品成本（不含内陆运输与报关）
  - **FOB** 产品成本 + 国内费用
  - **CFR** FOB + 海运费
  - **CIF** CFR + 保险费
  - **DDP** CIF + 关税与目的港费用
- 新增「关税 / 目的港费用」输入项，仅 DDP 计入。
- 表单在贸易术语下显示当前口径说明；被该条款排除的费用项压暗并标注「FOB 不计海运费」这类原因。
- 复制摘要新增「计入费用」一行，内部核算时能看清这份报价包含哪些成本。
- 冒烟测试新增 incoterm-costing 断言：EXW→FOB 差额等于国内费用折算、FOB→CFR = 海运费、
  CFR→CIF = 保险费、CIF→DDP = 关税，且总额严格递增。

## v1.8.0 — 2026-12-02

**新增**

- 侧边栏新增 **WhatsApp** 工作台：内嵌 `https://web.whatsapp.com/`，按需加载（不点不连接），
  扫一次二维码后与会话一起保留在 `persist:yanjie`，可与社媒页签共用登录态。
- 内置浏览器支持 **Chrome 扩展**：`electron/extensions.js` 从 `extensions/`（打包后
  `resources/extensions`）与 `<userData>/extensions` 加载扩展，统一挂到 `persist:yanjie` 会话上，
  因此 Facebook / LinkedIn / WhatsApp 三个页签共用同一份扩展。
- 设置页新增「浏览器扩展」：列出已加载扩展的名称、版本、ID，标明失败原因，可一键打开扩展目录。
- 已装 **小满助手 3.2.94**（商店 ID `lkacpincnpeaopanmojlgibodfibghjc`）：解包后把 CRX3 公钥写回
  `manifest.key`，保证扩展 ID 与商店一致，WhatsApp 聊天同步等能力才能被服务端识别。

**说明**

- 扩展本体（约 62 MB）不入版本库，安装方式见 `extensions/README.md`。
- Electron 的扩展支持不完整：依赖 `chrome.identity`、原生消息或静态 DNR 规则的扩展可能只部分可用。

## v1.7.0 — 2026-12-02

**新增**

- 社媒工作台加入 LinkedIn：Facebook / LinkedIn 双页签共用 `persist:yanjie` 登录态，切换不重建页面，
  LinkedIn 首次点开才加载。
- 侧边栏支持拖拽排序：按住导航项上下拖动即可调整顺序，顺序写入本地存储并在重启后保留，
  `Ctrl + 1 … 6` 跟随当前顺序。
- 左下角新增「设置」（`Ctrl + ,`）：
  - DeepSeek API Key / 接口地址 / 默认模型 / 温度，复用系统密钥库加密存储；
  - MCP 服务清单：新增、删除、保存，HTTP / SSE 端点做 6 秒超时的连通性检测，一键复制
    `mcpServers` JSON 供外部客户端使用（不启动 stdio 进程）；
  - 报价方信息：公司中英文名、联系人、电话、邮箱、中英文地址，保存后立即应用到报价单。

**修复**

- 报价单切到 English 后，产品名、规格、付款方式、交货期、备注、目的港仍是中文输入原文。
  新增本地翻译层 `src/quote-i18n.js`（句式规则 + 约 400 条外贸术语），预览、PDF、Excel 统一走翻译；
  术语表未覆盖的中文会在预览右上角提示「N 处未翻译」，可用设置里的英文名 / 英文地址补齐。
- 报价方新增「公司英文名」「地址英文」两个可选字段，英文报价单优先使用。
- 彻底挡掉 Facebook / Meta / Instagram 登录页的通行密钥请求：改为逐帧注入守卫、关闭条件中介
  （conditional mediation）与平台验证器探测，未签名构建不再弹「Windows 安全中心 · 请将安全密钥插入 USB 端口」。
  冒烟测试不再预加载 Facebook，并新增 `passkey-guard` 断言验证守卫生效。

## v1.6.0 — 2026-10-28

首个发布到 GitHub Releases 的版本。Windows 便携版，解压即用。

**工作台**

- 翻译：Google 翻译完整页面，支持文字 / 图片 / 文档 / 网站翻译、语音输入、历史记录与登录。
- DeepSeek：API 对话为默认模式，支持流式输出、可中断、多轮上下文、token 用量与思考过程折叠；
  可切换 `deepseek-chat` / `deepseek-reasoner`，可自定义接口地址；「带入报价摘要」；
  一键切换到 chat.deepseek.com 网页版并保留登录状态。
- 汇率：Wise 实时中间市场汇率换算。
- 世界时间：World Clock 全球时钟、3D 地球、时区转换与国家列表。
- 社媒：内置 Facebook 主页 / Messenger / 广告后台，共享 `persist:yanjie` 会话，`Ctrl+6` 直达。
- 报价计算器：成本加成 / 固定单价双定价模式，10 种报价币种，费用按币种录入，
  尾差自动对齐，低于成本标红，中英双语预览与导出，PDF + Excel 导出，报价库最多 30 份，
  草稿自动保存。

**安全与数据**

- DeepSeek API Key 使用 Electron `safeStorage`（Windows DPAPI）加密存储于
  `%APPDATA%\YanJieData\deepseek-config.json`，渲染进程仅可见掩码。
- 用户数据目录支持自动回退：`%LOCALAPPDATA%\YanJieData` → `%APPDATA%\YanJieData` →
  程序同级 `YanJieData` → `%TEMP%`。
- GitHub 发布包已移除 `YanJieData` 目录，不包含任何预置 API Key 或用户数据。

**发布**

- `YanJie-1.6.0-portable.zip` — Windows x64 便携版。
- 未购买代码签名证书，首次运行需在 SmartScreen 中选择「仍要运行」。
