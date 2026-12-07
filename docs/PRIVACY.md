# 隐私政策 / Privacy Policy

微信公众号文章导出助手（WeChat Article Exporter）是一款**本地优先**的浏览器扩展。

## 数据处理

- **所有解析、转换、打包均在浏览器本地完成**：正文提取、Markdown/PDF/HTML/EPUB/长图转换、图片打包、历史记录、模板渲染都只在你的浏览器进程内执行。
- **不收集、不上传、不存储任何用户数据到我们的服务器**：本扩展没有后端服务。
- **导出历史**仅保存在浏览器的 `chrome.storage.local` 中，你可以随时在设置页清空。

## 需要网络访问的功能

以下功能默认关闭，仅在你主动开启并填写配置后，才会向你**自己指定的地址**发起请求：

1. **远程图片抓取**：导出公众号/多站点文章时，为把图片本地化，扩展会通过后台向文章页面引用的图片 CDN 发起 GET 请求（使用 `no-referrer`）。这些地址来自你正在导出的页面。
2. **BYOK AI 摘要与打标**：当你在设置页开启并填写自己的 API 地址与密钥（如 DeepSeek / OpenAI / 本地 Ollama）后，扩展会把**当前文章正文的前 N 个字符**发送到你填写的地址以生成摘要与标签。密钥只保存在 `chrome.storage.local`，不会发送给除你指定地址以外的任何一方。请求失败或超时不会影响导出。
3. **Obsidian Local REST API**：当你选择 REST 模式并填写本机地址（默认 `http://127.0.0.1:27123`）与令牌后，扩展会把导出的 Markdown 通过 PUT 写入你自己的 Vault。URI 模式则直接调用 `obsidian://new`，不经过网络。

上述第三方地址的请求权限通过 `optional_host_permissions` 在你开启功能时按需申请，安装时不会预先请求全网权限。

## 权限说明

| 权限 | 用途 |
| :--- | :--- |
| `activeTab` / `tabs` | 读取当前标签页 URL、向当前页面注入导出逻辑 |
| `downloads` | 把生成的文件保存到本地 |
| `storage` | 保存偏好设置与导出历史（仅本地） |
| `clipboardWrite` | 复制 Markdown 到剪贴板 |
| `contextMenus` | 提供右键导出菜单 |
| `debugger`（可选） | 仅在你点击静默 PDF/长图时申请，用于 CDP 打印/截图，完成后立即 detach |
| `optional_host_permissions` | BYOK AI / Obsidian REST 按需申请单域名访问 |

## 联系方式

本扩展为开源项目，问题与建议请通过项目仓库提交 Issue。
