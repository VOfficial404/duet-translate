# Duet Translate 隐私政策 / Privacy Policy

最后更新 / Last updated 2026-12-25

## 中文

Duet Translate 没有自己的服务器，也不含统计、广告或追踪代码。开发者不接收或出售你的网页内容、译文或密钥。

- 当你翻译网页、悬停段落、选中文字或触发输入框翻译时，浏览器会将相应文本直接发给你选择的翻译服务。开启自动翻译或「总是翻译」后，匹配页面的内容会在浏览时自动发送。服务测试会发送固定的测试短句。如果使用自定义提示词或需要认证的接口，请求中也会包含适用的提示词与该接口的密钥。具体数据处理方式取决于所选服务的隐私政策。
- 整页和悬停翻译会跳过识别出的可编辑区域、表单字段、代码和明确禁止翻译的区域。网页结构可能影响识别结果。对于含敏感内容的网站，请关闭自动翻译或设置「从不翻译」。主动划词、右键菜单或输入翻译仍可发送相应文本。
- 设置和各接口密钥保存在 `chrome.storage.local`，不通过扩展同步。切换接口后，原接口的密钥仍保存在本机，方便切回。恢复默认设置会清除当前及历史接口的本地配置。导出的设置文件包含明文密钥，请妥善保管。
- 整页和悬停翻译会在当前网页内存中暂存原文和译文，并在本地 IndexedDB 中保存译文、缓存标识摘要、写入时间和估算大小。摘要用于区分内容和服务配置。译文本身可能含有未变化的原文片段。磁盘缓存默认上限为 50 MB，默认保留 30 天，在访问时清理过期和超量记录。旧版含原文键的缓存会在新版首次打开缓存库时移除。
- 输入框和服务测试不使用持久翻译缓存。划词缓存默认关闭，可在高级设置中开启。点击「清除翻译缓存」会清空本地缓存库并通知打开的网页清除内存缓存。当前显示的译文仍会保留，切回原文或刷新页面即可移除。

## English

Duet Translate has no server, analytics, advertising or tracking code. The developer does not receive or sell your page content, translations or API keys.

- Your browser sends the requested text directly to the translation service you select when you translate a page, a hovered paragraph, a selection or an input field. Automatic translation and always-translate rules can send matching page content as you browse. Service tests send a fixed sample sentence. Where applicable, requests include the configured prompt and the key for that endpoint. The provider's privacy policy governs its handling of these requests.
- Page and hover translation skip recognized editable regions, form controls, code and marked translation exclusions. Recognition depends on page structure. Disable automatic translation or set a never-translate rule for sensitive sites. Explicit selection, context menu and input translations can still send the requested text.
- Settings and endpoint-specific credentials stay in local extension storage (`chrome.storage.local`). The extension does not sync them. Switching endpoints retains previous profiles locally. Resetting settings removes current and saved profiles. Exported settings contain plaintext keys and should be kept private.
- Page and hover translations keep source text and results in page memory. Local IndexedDB stores translations with a digest of the source and service configuration, creation time and estimated size. Results can include unchanged parts of the source. Defaults are 50 MB and 30 days. Expired and excess records are removed on access. The new cache removes older entries with plaintext source keys when the database is first opened.
- Input translations and service tests bypass the persistent cache. Selection caching is off by default and can be enabled in advanced settings. Clearing the cache empties the database and tells open pages to clear their memory caches. Results already displayed remain visible until you restore the original or reload the page.

[Contact the project / 联系项目](https://github.com/VOfficial404/duet-translate/issues)
