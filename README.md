# 言界 · YanJie Desk

把 [Google 翻译](https://translate.google.com/)、[DeepSeek](https://platform.deepseek.com/)、[Wise 实时汇率换算](https://wise.com/zh-cn/currency-converter/) 和 [World Clock 世界时间](https://world-clock.app/zh/) 装进一个桌面工作台，并内置可导出中英双语报价单的报价计算器。

> 源码版本 **v1.10.1** ｜ Windows 便携版 / 安装包 ｜ Electron 45
>
> v1.10.1 起言界只做本地工具：翻译、汇率、世界时间、DeepSeek 与报价单 / PI，
> 不再内置社媒与 WhatsApp 页签，也不再加载任何第三方浏览器扩展。
## 下载

前往 [**Releases · v1.9.1**](https://github.com/Racoon190/yanjie_foreign_trade_tools/releases/tag/v1.9.1)，两个包任选：

| 文件 | 体积 | SHA256 |
| --- | --- | --- |
| `YanJie-Desk-1.9.1-setup.exe` | 128.9 MB | `6eab8a4cdec056548b8a140fb754f0345bf593220c221d8524a4f4191bf785c5` |
| `YanJie-Desk-1.9.1-portable.exe` | 112.7 MB | `d0faeed056e5430c08e52295a71eae04fba799d7d90632cdad71aa50690713c1` |

- **安装包**：可选安装目录，自动创建桌面与开始菜单快捷方式，卸载时保留用户数据。
- **便携版**：免安装，双击即用；数据同样落在 `%APPDATA%\YanJieDesk`。
- 两个包都**没有代码签名**，首次运行如遇 SmartScreen 提示，点「更多信息 → 仍要运行」。
  要彻底消除提示需要 CA 签发的代码签名证书（OV / EV），拿到后把 PFX 放进 `CSC_LINK`、
  密码放进 `CSC_KEY_PASSWORD`，`npm run build:win` 会自动签名。

> v1.6.0 的 4 MB 分卷仍保留在旧 Release 里，新版本不再需要分卷。

## 功能

- **翻译**：Google 翻译完整页面，支持文字 / 图片 / 文档 / 网站翻译、语音输入、历史记录与登录。
- **DeepSeek**
  - **API 对话（默认）**：填入 API Key 即可直连官方接口，流式输出、可中断、多轮上下文、token 用量、思考过程折叠展示，对话记录保存在本机。
  - 模型切换 `deepseek-chat` / `deepseek-reasoner`，可自定义接口地址（自带中转或私有网关）。
  - 「带入报价摘要」把当前报价单附在问题中，让 AI 针对这份报价给建议。
  - **网页版**：一键切回 chat.deepseek.com 官方页面（保留登录状态）。
- **汇率**：Wise 实时中间市场汇率换算器，可直接修改金额与币种。
- **世界时间**：World Clock 全球时钟、3D 地球、时区转换与国家列表。
- **报价单 / PI**
  - 每行可选「成本加成」或「固定单价」两种定价方式。
  - 支持 10 种报价币种，国内费用按 CNY、海运/保险/其他费用按报价币种录入。
  - 成本占比分摊费用与目标利润，尾差自动对齐（单价 × 数量 = 金额，小计无偏差）。
  - 低于成本的行自动标红提示。
  - 中文 / English 实时预览，导出语言可选双语或单语；英文版会自动把中文产品名、条款、目的港译成英文，术语表未覆盖的词会在预览右上角提示。
  - 导出 PDF + Excel，导出目录自动记忆。
  - 「复制摘要」一键复制纯文本报价要点，方便发邮件或粘到聊天窗口。
  - 「报价库」本地保存最多 30 份报价版本，可载入或删除。
- **单据模板**：报价单与 PI 各有 4 套内置版式（经典商务 / 石墨极简 / 深海蓝 / 琥珀清关），预览右上角「更换模板」即时换外观、「添加模板」可投喂 PDF / Excel / CSV 生成自有模板；换模板只换外观，已填的客户、产品与金额不动。
- **产品明细通用**：产品行不绑定车型——重卡、随车吊、钢材、厢房、配件都用同一套字段（名称 / 规格材质尺寸 / 数量 / 单位 / HS 编码 / 单价），单位支持 台 件 套 吨 米 平方米 立方米 张 根 卷 箱 托 批。
- **PI 形式发票**：报价工作台第二个页签，按成交单价开票，含 PI 单号/有效期、买卖双方、装运港与目的港、HS 编码、包装与唛头、定金与余款拆分、英文大写金额、随货单据、收款账户与签字位；导出前校验买方/目的港/付款方式/产品行，PI 库最多 20 条。
  - 报价草稿自动保存。
- 五个工作台保持独立状态，切换时不刷新；DeepSeek 网页版按需加载，不占带宽。
- **侧边栏拖拽排序**：按住的导航项可直接上下拖动，顺序保存在本机，Ctrl + 1 … 5 跟随新顺序。
- **设置（Ctrl + ,）**：DeepSeek API Key、MCP 服务清单（含端点连通性检测与 JSON 导出）、报价方信息（中英文名、联系人、电话、邮箱、中英文地址）集中在一处；报价方信息保存后立即应用到报价单。
- 持久化 Cookie / 登录状态 / 缩放比例；下载文件自动保存到系统「下载」文件夹。
- 自定义无边框窗口、最小化 / 最大化 / 还原 / 关闭、拖动标题栏、双击最大化。

## 仓库结构

```text
electron/        Electron 主进程与 preload（窗口、Cookie、DPAPI 加密存储、PDF/Excel 导出 IPC）
src/             渲染层工作台：index.html、app.js、chat.js、quote.js、quote-i18n.js、pi.js、样式
assets/          应用图标资源
build/           打包用图标
使用说明.txt      面向用户的中文使用手册
```

> 本仓库的源码由发布包 `resources/app.asar` 解包得到（`node_modules` 已排除），
> 与 v1.6.0 便携版逐字节一致。

## DeepSeek API Key

1. 登录 [platform.deepseek.com](https://platform.deepseek.com/) → API keys → 创建 Key。
2. 应用内 DeepSeek 页右上角齿轮 → 粘贴 Key → 保存（可先「测试连接」）。
3. Key 通过 Electron `safeStorage`（Windows DPAPI）加密后存放在
   `%APPDATA%\YanJieData\deepseek-config.json`；渲染进程只能拿到掩码。

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 切换工作台 | `Ctrl + 1` … `5` |
| 重新加载当前页面 | `Ctrl + R` 或 `F5` |
| 后退 / 前进 | `Alt + ←` / `Alt + →` |
| 放大 / 缩小 / 重置 | `Ctrl + +` / `-` / `0` |
| 在默认浏览器中打开 | `Ctrl + Shift + O` |
| 全屏 | `F11` |

## 本地运行

```powershell
npm install
npx electron .
```

> 仓库里的 `package.json` 只保留运行依赖（`exceljs`），没有打包脚本；
> 需要用 electron-builder 之类的工具重新打包时请自行添加。

## 自检清单

仓库不附带自动化测试脚本。拿到发布包后可按下列顺序自检：

1. 双击 `言界.exe`，五个工作台（翻译 / 汇率 / 世界时间 / DeepSeek / 报价）都能加载。
2. DeepSeek 页右上角齿轮填入 API Key →「测试连接」通过 → 发一条消息，能看到流式输出与思考过程。
3. 报价计算器录入两行，切换「成本加成 / 固定单价」，检查「单价 × 数量 = 金额」、低于成本的行标红。
4. 导出 PDF 与 Excel，中文 / English 预览与导出一致；「复制摘要」能复制纯文本要点。
5. 报价预览点「更换模板」换一套版式，已填数据不变；点「添加模板」喂一个 PDF / Excel 能生成新模板。
6. 关闭程序后重新打开，登录状态、报价草稿与报价库仍在。

## 数据说明

用户数据（Cookie、登录状态、缓存、报价草稿、报价库、API 配置、窗口位置）保存在
`%APPDATA%\YanJieData`。翻译、汇率与时间数据由对应官方网站在联网状态下实时提供；
对话内容仅发往用户填写的 DeepSeek 接口地址。报价计算与 PDF / Excel 生成在本机完成。

## 第三方服务

本应用是 Google 翻译、DeepSeek、Wise 和 World Clock 的桌面封装。各网站的内容、
账号体系、对话数据、汇率数据和使用条款归其各自所有者所有。
本项目打包分发的 Electron / Chromium 组件遵循其各自许可证，见 `LICENSE.electron.txt`。

