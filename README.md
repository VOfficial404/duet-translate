<div align="center">

<img src="store/logo-300.png" width="96" alt="Duet Translate">

# Duet Translate

**开源的双语对照网页翻译扩展，可以接入你自己的 AI API**

[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)
![Manifest V3](https://img.shields.io/badge/manifest-v3-4f6ef7)
![Chrome | Edge | Firefox](https://img.shields.io/badge/Chrome%20%7C%20Edge%20%7C%20Firefox-supported-success)
[![Edge Add-ons](https://img.shields.io/badge/Edge%20Add--ons-%E5%AE%89%E8%A3%85-0078d7)](https://microsoftedge.microsoft.com/addons/detail/elgmeeaglgkmgikeamdcafajifjnnegl)

</div>

译文显示在每段原文下方，滚动到哪翻译到哪。可以使用免费的微软、谷歌翻译，也可以接入 OpenAI、DeepSeek、Claude、Gemini、Ollama 等服务。代码零依赖、无需构建，下载后就能加载使用。

![双语对照](store/screenshot-1-bilingual.png)

| 只看译文 | 工具栏弹窗：进度、样式预览、本站规则 |
| --- | --- |
| ![只看译文](store/screenshot-2-translation-only.png) | ![工具栏弹窗](store/screenshot-3-popup.png) |
| **悬停翻译 + 划词翻译** | **设置：服务列表、预设、一键测试** |
| ![划词翻译](store/screenshot-4-selection.png) | ![设置页](store/screenshot-5-options.png) |

## 功能

- **双语对照**：自动识别段落，译文插在原文下方，沿用网页原来的字体和排版
- **按需翻译**：只翻译屏幕附近的内容；无限滚动、单页应用里后加载的内容也会自动翻译
- **仅译文模式**：隐藏可安全还原的正文，保留原网页中的链接、图片、按钮和表单
- **悬停翻译**：鼠标停在段落上按一下 `Ctrl`，只翻译这一段
- **划词翻译**：选中文字后会弹出翻译气泡，右键菜单里也能翻译
- **输入框翻译**：在同一输入框快速连按三次空格，默认译成英文。等待期间继续输入、切换焦点或使用复杂富文本时，保留原文并提供复制译文按钮
- **10 种译文样式**：下划线、高亮、马克笔、模糊等，可以自定义主题色和 CSS
- **网站规则**：支持总是、从不、手动和默认。子域名优先，同一域名冲突时「从不」优先。选「默认」可恢复继承，选「手动」可排除父域名和全局自动翻译
- **省请求**：相同配置下合并重复请求，按段落数和字数分批。超长段落优先在句末或空白处拆开，完成后按原顺序拼接

## 翻译服务

| 服务 | 说明 |
| --- | --- |
| 微软翻译（默认） | 免费，不用配置，国内可以直接用 |
| 谷歌翻译 | 免费，需要能访问 Google |
| OpenAI 兼容接口 | 内置 OpenAI、DeepSeek、硅基流动、OpenRouter、通义千问、智谱、Kimi、Groq、Ollama 预设 |
| Claude / Gemini | 官方 API |

模型、Temperature、System Prompt、并发数和每批大小都可以自定义。API Key 只保存在本机浏览器，请求直接发到你填的接口地址。

## 从 0.2.0 升级到 0.3.0

- 原有有效设置会自动读取。升级后重新加载扩展并刷新之前打开的网页。手动安装时，沿用原来的解压目录可以保留扩展身份和设置。
- 每个接口地址分别保存模型和密钥。手动编辑地址后点「应用」，再填写相应密钥。支持 HTTPS 和本机回环 HTTP（如 `http://localhost:11434/v1`）。如果旧配置使用非本机 HTTP，请先为服务配置 HTTPS。切换预设会恢复该地址上次使用的模型与密钥。恢复默认设置会清除所有保存的接口配置。
- 如果在旧版里曾经带着一个服务商的密钥切到其他地址并发起过请求，建议到原服务商后台轮换那枚密钥。新版无法判断旧版曾把请求发到了哪里。
- 高级设置里可以修改缓存容量和保留时间，默认 50 MB 和 30 天。旧格式的本地翻译缓存会在首次打开新版缓存库时失效，下一次翻译可能重新请求服务。划词缓存默认关闭，输入框和服务测试不使用持久缓存。
- 导入配置前会验证字段和范围，文件最大 1 MB。导出的 JSON 包含当前和其他已保存接口的密钥，请妥善保管。

## 安装

**Edge 扩展商店（推荐）**：[点这里安装](https://microsoftedge.microsoft.com/addons/detail/elgmeeaglgkmgikeamdcafajifjnnegl)，以后会自动更新。

**安装包（Chrome / Edge）**：适合进不了扩展商店，或者想直接下载安装的用户。

1. 在 [Releases](https://github.com/VOfficial404/duet-translate/releases/latest) 页面下载 `duet-translate-x.y.z-chromium.zip`，并解压到一个**固定位置**的文件夹
2. 打开 `chrome://extensions` 或 `edge://extensions`，开启 **开发者模式**
3. 点 **加载已解压的扩展程序**，选择刚才解压出来的文件夹

浏览器每次启动都会从这个文件夹加载扩展，所以装好后不要删除或移动它。更新时用新版本的文件覆盖进去，然后在扩展页点 **重新加载**。Chrome 和 Edge 不允许从商店以外的地方直接安装 `.crx` 文件，所以只能这样加载。

**Firefox 121+**：在 Releases 页面下载 `duet-translate-x.y.z-firefox.zip`，打开 `about:debugging#/runtime/this-firefox`，点 **临时载入附加组件** 并选择这个 zip，然后在扩展的权限设置里允许它访问所有网站。临时载入的扩展在 Firefox 重启后会被移除。

## 使用

| 操作 | 快捷方式 |
| --- | --- |
| 翻译整页 / 显示原文 | `Alt+A`，或点页面右侧的悬浮球 |
| 切换 双语 / 仅译文 | `Alt+S` |
| 翻译单个段落 | 鼠标停在段落上，按一下 `Ctrl` |
| 输入框翻译 | 快速连按三次空格 |

**接入 AI**：打开设置 → 翻译服务 → OpenAI 兼容接口，点一个服务商（自动填好接口地址和模型），填入 API Key，再点 **测试**。没配置好时，弹窗顶部会直接提示。

- 使用本地 Ollama 时 API Key 留空；如果测试返回 403，设置环境变量 `OLLAMA_ORIGINS=*` 后重启 Ollama。
- 使用推理模型（o 系列、GPT-5、DeepSeek-R1）时 Temperature 留空。这类模型比较慢，网页翻译更推荐非推理的小模型。

## 开发

```
src/defaults.js     默认配置、设置校验与升级、接口切换、站点规则
src/shared/         页面、悬停和划词共用的语言识别
src/background.js   后台消息、菜单、快捷键
src/background/     服务适配、请求重试、批量解析、并发与缓存
src/content.js      页面初始化、快捷键、设置同步
src/content/        段落与渲染、增量扫描、翻译队列、输入和划词交互
src/options.*       设置页       src/popup.*   工具栏弹窗
tests/              Node 内置测试，使用模拟服务和存储
```

开发检查使用 Node.js 24、Bun 和 `unzip`（Git Bash 自带）。从项目根目录运行以下命令。

```sh
node --test tests/*.test.js
bun scripts/pack.ts
node scripts/verify-packages.mjs
node scripts/browser-check.mjs
```

最后一项使用支持通过命令行加载解压扩展的 Chromium、Chrome for Testing 或 Edge。设置环境变量 `CHROMIUM_PATH` 指向浏览器可执行文件，Windows 也会自动查找已安装的 Playwright Chromium。测试会从 `dist/` 解压实际安装包，启用独立临时配置和本机模拟翻译服务，退出时清理测试目录。Chrome 正式版可能忽略 `--load-extension`，日常安装请使用上面的「加载已解压的扩展程序」。

发布时将 `manifest.json` 的 `version` 与推送标签对齐，例如 `v0.3.0`。发布流程先运行回归测试，再打包、核对两个安装包的文件与平台清单，通过后才发布到 Releases。

还没做的功能：PDF / EPUB、视频字幕、移动端。欢迎提 PR。

> 本项目与沉浸式翻译（Immersive Translate）没有任何关联。[隐私政策](PRIVACY.md) · [GPL-3.0](LICENSE)
