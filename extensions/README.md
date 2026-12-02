# 内置浏览器的扩展目录

言界会把这个目录下**每个含 `manifest.json` 的子目录**当作 Chrome 扩展加载，挂在
`persist:yanjie` 会话上。也就是说，Facebook / LinkedIn / WhatsApp 三个页签共用同一份
扩展实例和登录态。

加载顺序：

1. `YANJIE_EXTENSION_DIR` 环境变量（多个目录用 `;` 分隔）
2. 本目录（打包后在 `resources/extensions`）
3. `<userData>/extensions`，默认 `%APPDATA%\YanJieDesk\extensions`，可在「设置 → 浏览器扩展」
   点「打开扩展目录」直达

## 已内置：猫头鹰实时翻译 1.0.0 🦉

- 目录：`extensions/owl-translate/`（本仓库自研，随包分发，无需联网安装）
- 作用：WhatsApp 网页版内联双语、自动翻译、输入框先译后发、划词翻译
- 引擎：Google 翻译（免费，无需 Key），术语表保护 HOWO / SHACMAN / CIF / FOB / 6x4 等
- 装进谷歌浏览器：`chrome://extensions` → 打开「开发者模式」→「加载已解压的扩展程序」→ 选本目录
- 装进言界：放本目录即可，启动后自动加载；也可以在「设置 → 浏览器扩展」点「打开」看它的弹窗

## 已安装：小满助手 3.2.94

- 来源：Chrome 应用商店，扩展 ID `lkacpincnpeaopanmojlgibodfibghjc`
- 作用：把 WhatsApp 聊天记录同步到小满 CRM、阿里国际站多账号切换等
- 安装方式：解包到 `extensions/xiaoman-helper/`

扩展本体（约 62 MB）不进版本库，原因有二：体积，以及厂商版权。换机器或重新打包时按下面
两步补回：

```powershell
# 1. 从商店下载 CRX
$id = 'lkacpincnpeaopanmojlgibodfibghjc'
$url = "https://clients2.google.com/service/update2/crx?response=redirect&prodversion=136.0.0.0&acceptformat=crx2,crx3&x=id%3D$id%26uc"
Invoke-WebRequest -Uri $url -OutFile xiaoman.crx
```

2. 去掉 CRX 头解包（ZIP 从偏移 `PK\x03\x04` 开始），再把公钥写进 `manifest.json` 的
   `key` 字段——否则 Electron 会按目录路径另算 ID，扩展服务端会认不出来。公钥取自 CRX3
   头的 `sha256_with_rsa.public_key`，校验方式：`sha256(pubkey)` 前 16 字节转 `a-p` 应等于
   上面的扩展 ID。

## 添加其它扩展

把解包后的扩展目录整个复制进来（目录内直接有 `manifest.json`），重启应用即可。加载失败的
扩展不会影响应用启动，失败原因会在「设置 → 浏览器扩展」里列出来。

注意：Electron 的扩展支持不完整，依赖 `chrome.identity`、原生消息（native messaging）或
`declarativeNetRequest` 静态规则集的扩展可能只部分可用。
