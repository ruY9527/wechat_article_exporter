# 微信公众号文章导出助手（WeChat Article Exporter）

> **官方网站**：[https://ruy9527.github.io/wechat_article_exporter/](https://ruy9527.github.io/wechat_article_exporter/)（含 Release 版本选择下载、使用指南与隐私政策）

一款完全免费、开源、**无外部后端依赖**的 Chrome 扩展（Manifest V3），支持 **微信公众号（常规图文 / 小绿书图片消息 / 合集页）、知乎、掘金、少数派、CSDN** 五大平台，一键把当前文章导出为：

| 格式 | 说明 |
| :--- | :--- |
| **Markdown（`.zip`）** | `{标题}.md` + `images/img_001.png…`，图片本地化，断网也能正常渲染，彻底解决防盗链裂图 |
| **Markdown（`.md`）** | 不下载图片，保留原图链接，适合快速摘录文字 |
| **复制 Markdown** | 不下载文件，直接把清洗后的完整 Markdown 写入剪贴板 |
| **静默高保真 PDF** | 懒加载图片全量预处理 + 分层分页控制 + CDP 静默直出（支持标准 A4 / 单页长 PDF / 三档排版预设 / 目录书签），免手动取消页眉页脚 |
| **单文件离线 HTML** | 正文图片 Base64 内联、CSS 内嵌，双击即可离线阅读 |
| **EPUB 3 电子书** | 严格良构 XHTML、EPUB 3 导航与旧版 NCX，本地图片及封面元数据（支持多标签页合并为合集 EPUB） |
| **全页长图 PNG** | 通过 CDP 扩展视口并截取完整正文（消除首屏平铺重复），超 8,000px 自动降倍 |

零构建：改完代码在 `chrome://extensions/` 刷新扩展即可，不需要 npm build。

> **v1.3.2 更新**：
> - 全页长图彻底重构为「固定 1200px 安全视口 + 重测坐标 + 无 `clip` 滚动分屏截取 + `OffscreenCanvas` 纵向无损拼接」，彻底解决首屏平铺重复、水平偏移裁切及后续空白页问题，并隐藏多站点吸顶顶栏。
>
> **v1.3.1 更新**：
> - 修复 Chrome MV3 `debugger` 权限声明（移入 `permissions`），静默 PDF 与全页长图开箱即用；
> - 修复普通微信公众号图文页因模板脚本 `picture_page_info_list` 误判导致的图文顺序错位问题；
> - 修复全页长图 CDP 首屏平铺重复问题（截图前通过 `Emulation.setDeviceMetricsOverride` 扩展视口，降倍阈值调整为 `8000px`）；
> - 打通多站点全链路（知乎 / 掘金 / 少数派 / CSDN）、右键菜单与快捷键完整设置透传及剪贴板写入、Popup 历史去重提示条、批量合并 EPUB 真实 HTML 正文、ZIP 同名自动编号、Obsidian REST 自动补 `.md` 后缀及本地 Ollama 无 Key 支持；
> - 新增纯静态中英双语官网（`website/`，支持 GitHub Releases 版本选择下载）与 GitHub Pages 自动部署工作流（`.github/workflows/pages.yml`）。隐私政策见 [docs/PRIVACY.md](docs/PRIVACY.md)。
>
> **v1.3.0 基线**：零构建模块化拆分（`content.js` 拆分为 `core/` + `adapters/` + `converters/`）；CDP 静默 PDF + 单页无分页长 PDF + 三档排版预设 + 目录书签；右键菜单 / 全局快捷键 / 局部选区剪藏 / 隔离 Toast / 导出历史去重；独立设置页（自定义文件名与 Front Matter 模板、Obsidian 一键直达、BYOK AI 摘要打标）；多标签页批量 ZIP / 合并 EPUB 合集 / 公众号合集页队列导出；五大平台适配与中英 i18n。
>
> **v1.2.0**：内联粗体/斜体/删除线/高亮保留，封面与摘要提取，音视频/名片/引用卡片占位，图片消息（小绿书）适配，可选精选评论，以及 Copy MD、离线 HTML、EPUB 3、WebP 转 PNG、全页长图 PNG。
>
> **v1.1.0 重点修复**：PDF 排版。原实现最大页内空白达 609pt（整页 72% 是空的）、11 张图变成灰块。现已降到 27.2pt、0 张灰块。修复依据与实测数据见 [§6 排版设计说明](#6-排版设计说明)。

---

## 1. 目录结构

```text
wechat_article_exporter/
├── .github/workflows/
│   ├── pages.yml                    # GitHub Pages 自动部署（部署 website/）
│   └── release.yml                  # 打 v* 标签自动测试并发布扩展包与源码包
├── docs/
│   └── PRIVACY.md                   # 隐私政策（供商店审核与用户查阅）
├── website/                         # GitHub Pages 官方网站（纯静态中英双语 + Release 版本选择下载）
│   ├── index.html / guide.html / privacy.html / 404.html
│   ├── styles/main.css              # 亮/暗双主题设计系统
│   ├── scripts/i18n.js & main.js    # 中英切换、交互式模拟器、Release 版本选择器
│   └── assets/                      # Logo 与 OG 封面图
├── plan/                            # 各版本设计与修复规划文档
├── src/                             # ← 加载已解压扩展时选这个目录
│   ├── manifest.json                # MV3 清单与权限（v1.3.1 / i18n / 多站点）
│   ├── background.js                # Service Worker：跨域拉图 / CDP 静默 PDF 与长图 / 右键 / 快捷键 / AI / 批量调度
│   ├── content.js                   # 内容脚本：编排与消息路由
│   ├── core/                        # 通用核心：utils / images / extractor / history
│   ├── adapters/                    # 站点适配：registry / wechat / zhihu / juejin / sspai / csdn
│   ├── converters/                  # 转换器：markdown / pdf / html / epub（含多章节合集 EPUB）
│   ├── options/                     # 独立设置页：模板 / PDF / Obsidian / BYOK AI / 历史
│   ├── _locales/                    # i18n：zh_CN 与 en 双语文案
│   ├── popup/
│   │   ├── popup.html               # 弹窗 UI（6 主按钮 + 历史去重提示 + Obsidian / 批量导出 + 设置入口）
│   │   ├── popup.css                # 弹窗样式
│   │   └── popup.js                 # 多站点判定、选项持久化、批量打包、进度展示
│   ├── styles/
│   │   └── print.css                # 打印样式参考副本（运行时真源在 converters/pdf.js）
│   ├── libs/
│   │   ├── turndown.js              # 7.2.0（本地静态引入）
│   │   ├── turndown-plugin-gfm.js   # 1.0.2
│   │   └── jszip.min.js             # 3.10.1
│   └── icons/
│       ├── icon16.png  icon48.png  icon128.png
├── scripts/
│   ├── make-icons.js                # 纯 Node 生成图标（无 canvas 依赖）
│   └── pack.js                      # 打包 dist/ 扩展包（仅 src/）与完整源码包
├── tests/
│   ├── run-tests.js                 # 主回归测试（99 项：多站点 / 提取 / 转换 / Popup / 结构一致性）
│   ├── background-tests.js          # background.js 单元测试（30 项：拉图 / CDP / AI / Obsidian / 批量 / 右键）
│   ├── website-check.js             # 官网静态自检（149 项：资源链接 / i18n 对齐 / SEO / Pages 工作流）
│   ├── print-sim.js                 # 排版质量闸门：真实 Chrome 打印 + 指标断言
│   ├── pdf_metrics.py               # 用 PyMuPDF 量 PDF 排版指标
│   ├── pdf-layout.js                # 独立度量入口与阈值定义
│   ├── convert.js                   # 离线转换自测，输出 Markdown 到 tests/output/
│   ├── fixtures/                    # 静态 HTML 样本（含公众号、小绿书、合集、知乎、掘金、少数派、CSDN）
│   └── output/                      # convert.js 的产物
└── package.json                     # 仅用于跑测试（devDependency: jsdom）
```

---

## 2. 本地安装

1. 打开 Chrome，地址栏输入 `chrome://extensions/`。
2. 打开右上角 **开发者模式**。
3. 点 **加载已解压的扩展程序**，选择本项目的 `src/` 目录。
4. 把扩展固定（Pin）到工具栏。

**热更新**：

- 改 `popup/` 下文件 → 重新点开弹窗即可生效。
- 改 `content.js` / `background.js` → 在 `chrome://extensions/` 点该扩展的刷新图标，**并刷新已打开的公众号文章页**。

---

## 3. 使用

### 3.1 导出 Markdown

弹窗里勾选：

- **导出 Markdown 时打包本地图片（ZIP）** — 默认勾选。取消后得到纯 `.md`，图片保留原链接。
- **添加 YAML Front Matter 元信息头** — 默认勾选。

点「导出 Markdown」，进度条依次显示 `提取正文 → 下载图片 (n/N) → 转换 → 打包 → 保存`。

产物：

```text
文章标题.zip
├── 文章标题.md
└── images/
    ├── img_001.png
    ├── img_002.jpg
    └── …
```

`.md` 内图片链接已重写为 `./images/img_001.png`，可直接拖进 Typora / Obsidian / VS Code。

### 3.2 导出 PDF（默认 CDP 静默直出 + 打印预览回退）

点「导出 PDF」后：

1. 预热页面全部懒加载图片并等待解码完成，失效图片自动压平防空洞；
2. 按设置页选择的排版预设（`紧凑` / `标准 A4` / `护眼大字`）与模式（`标准分页` / `单页无分页长 PDF`）注入打印样式；
3. **默认静默模式**：后台通过 CDP `Page.printToPDF`（`displayHeaderFooter: false`、`printBackground: true`、可选 `generateDocumentOutline`）直接保存 `{标题}.pdf` 到下载目录，免去手动取消页眉页脚；完成后立即 `detach` 并恢复页面原状。
4. **回退模式**：在设置页关闭静默模式时，自动调用浏览器 `window.print()` 打印预览（需在「更多设置」中取消勾选页眉页脚并勾选背景图形）。

### 3.3 进阶格式与生产力工作流（v1.2 ~ v1.3.1）

- **复制 Markdown**：始终保留原图链接，不创建 ZIP 或 `.md` 文件；弹窗、右键菜单与快捷键（`Alt+Shift+C`）均可直接写入剪贴板。
- **离线 HTML / EPUB 电子书**：自动下载正文图片与封面；HTML 图片全量 Base64 内联，EPUB 3 含目录导航与良构 XHTML。
- **全页长图 PNG**：截图前通过 CDP `Emulation.setDeviceMetricsOverride` 扩展视口至完整正文尺寸（消除首屏平铺重复），高度超 `8,000` CSS 像素自动从 2x 降为 1x 以适配 GPU 纹理上限，结束后无条件还原视口、执行 `detach` 并恢复页面状态。
- **WebP 自动转 PNG**：在「更多解析与图片选项」中开启，Markdown ZIP、HTML 和 EPUB 共用本地转码；解码失败自动保留原 WebP。
- **内容解析补全**：保留内联粗体/斜体/删除线/高亮语义、提取封面与摘要、保留音视频/名片/引用卡片占位、适配小绿书图片消息（普通图文严格保持原 DOM 顺序）、可选附带导出精选评论。
- **零弹窗高效操作**：支持五大站点右键菜单（含划词选区剪藏）、全局快捷键（`Alt+Shift+M` / `C` / `P`）与导出历史自动去重提示。
- **独立设置页（Options）**：配置自定义文件名与 Front Matter 模板、PDF 排版档位、Obsidian 一键直达（URI 与 Local REST API 自动补 `.md` 后缀）、可选 BYOK AI 摘要（支持 DeepSeek / OpenAI / 无 Key 本地 Ollama）以及导出历史清理。
- **多标签页批量导出**：在 Popup 底部一键将当前窗口所有已打开的受支持文章页打包为分类 ZIP（同名自动编号防覆盖）或合并生成一本多章节 EPUB 合集电子书。

---

## 4. 三端调试

| 环境 | 打开方式 | 观察点 |
| :--- | :--- | :--- |
| **Popup** | 点插件图标 → 弹窗空白处右键 → 检查 | UI 状态、发出的消息、`chrome.storage.local` |
| **Content Script** | 文章页 `F12` → Console → 执行上下文切到本扩展 | 日志与报错；Elements 里查 `#wx-exporter-print-style` |
| **Service Worker** | `chrome://extensions/` → 检查视图：Service Worker | Network 里看 `mmbiz.qpic.cn` 是否 `200` 而非 `403` |

---

## 5. 测试

依赖只有 `jsdom`（仅测试用，不进扩展）；排版度量额外需要本机 Chrome/Edge 与 Python 的 `pymupdf`：

```bash
npm install          # 安装 devDependency
npm test             # 扩展逻辑回归：run-tests.js (99) + background-tests.js (30)
npm run test:website # 官网静态自检：website-check.js (149)
npm run test:layout  # 排版度量：真实 Chrome 打印 + PyMuPDF 量指标
npm run test:all     # 逻辑回归 + 排版度量
npm run test:convert # 离线转换，产物在 tests/output/*.md
npm run icons        # 重新生成图标
npm run pack         # 打包 dist/wechat-article-exporter-v1.3.1.zip 与源码包
```

### 5.1 自动化覆盖

**`tests/run-tests.js`（99 项）**

- **TC-04 ~ TC-11**：代码块去行号与缩进保护、GFM 表格表头提升、LaTeX 公式、多格式图片去重与容错、16 图并发池、PDF 分层分页与失败图压平、页面现场恢复、Popup 状态与偏好持久化
- **TC-12 ~ TC-20**：内联语义样式与标题/代码保护、封面摘要与 ZIP 封面、媒体占位开关、图片消息 DOM/纯脚本解析与**普通图文顺序回归校验**、精选评论开关、Copy MD、单文件离线 HTML、EPUB 3 良构校验、WebP 转码及回退
- **TC-22 ~ TC-42**：多文件零构建加载一致性、三档 PDF 预设与单页长 PDF、局部选区剪藏、导出历史归一化与 300 条淘汰、自定义模板、Obsidian URI、公众号合集解析、多章节合集 EPUB、五大站点全链路接线、无弹窗复制剪贴板、Popup 历史去重提示与批量入口、i18n 双语一致性与打包规则

**`tests/background-tests.js`（30 项）**

- 图片抓取与重试（`no-referrer` / `credentials: omit` / 403 不重试 / 500 重试）、`DOWNLOAD_DATA_URL`、`GET/SET_SETTINGS`、CDP 长图（含 `Emulation.setDeviceMetricsOverride` 扩视口、8000px 降倍、`clearDeviceMetricsOverride` + `detach` 兜底）、CDP 静默 PDF 与单页高度上限回退、右键菜单与快捷键完整设置透传、BYOK AI 摘要与安全降级、Obsidian REST PUT、多标签页批量调度

**`tests/website-check.js`（149 项）**

- 校验官网核心文件、本地链接/资源/锚点、中英文 180 个 i18n 键对齐、SEO/OG 标签以及 `.github/workflows/pages.yml` 部署配置

**`tests/print-sim.js` + `tests/pdf_metrics.py`（排版质量闸门）**

排版问题肉眼看不准，所以做成了可执行的数字闸门：用 jsdom 跑 `content.js` 的真实清洗与
`preloadImagesForPrint()`，注入 `buildPrintStyleSheet()`，交给 headless Chrome 打印，
再用 PyMuPDF 量指标。

| 指标 | 含义 | 阈值 |
| :--- | :--- | :--- |
| `hugeGapPt` | 单页最大纵向空白 | ≤ 60pt |
| `avgGapPt` | 各页最大空白的平均 | ≤ 40pt |
| `grayImgCount` | 栅格化后近单色 / 绝大多数行同色的图（灰块、只画出顶边） | = 0 |
| `textChars` | 可提取文字数（证明是矢量文字而非图片） | ≥ 600 |
| `textLeft` / `textTop` | 正文起始坐标（校验页边距） | ≤ 60pt |
| `headerFooter` | 是否混入浏览器页眉页脚 | 必须为 false |

覆盖三条路径：`broken-images`（图全失败）、`real-structure`（图全失败）、
`real-structure --keep-images`（3 张成功 / 6 张失败，最接近真实）。

### 5.2 排版修复实测数据

用户反馈的坏 PDF 与我修复后的同一批指标对比：

| 指标 | 修复前（用户提供的 PDF） | 修复后（`real-structure` 混合路径） |
| :--- | ---: | ---: |
| 最大页内空白 | **609.1 pt** | **27.2 pt** |
| 平均最大空白 | **177.1 pt** | 26.9 pt |
| 灰块 / 破损图片 | **11 张** | **0 张** |
| 浏览器页眉页脚 | **有** | 无 |
| 可提取文字 | 58,876 字 | 5,211 字（样本本身较短） |

### 5.3 需人工在真实 Chrome 验证的用例

这几条依赖真实浏览器渲染与打印管线，脚本无法替代：

| 编号 | 场景 | 判定 |
| :--- | :--- | :--- |
| **TC-02** | 含 15+ 图长文，**不滚动**直接导出 MD | ZIP 解压后图片完整、无占位图 |
| **TC-03** | 解压产物拖进 Typora / Obsidian，**断网**打开 | 图片全部正常渲染 |
| **TC-08** | 长图文，**不滚动**直接导出 PDF | 预览里图片已加载、无侧边二维码与底部推荐栏 |
| **TC-09（人工部分）** | 另存 PDF 后打开 | 图/代码块不被拦腰截断；文字可选中复制 |
| **TC-17（人工部分）** | 点击「复制 Markdown」后粘贴到编辑器 | 内容完整，字符数提示正确，不产生下载 |
| **TC-18（人工部分）** | 断网双击导出的单文件 HTML | 排版与全部成功下载的图片可离线显示 |
| **TC-19（人工部分）** | EPUB 导入 Calibre / 微信读书 | 封面、目录锚点、正文图片与 XHTML 可正常读取 |
| **TC-21（人工部分）** | 首次长图授权、拒绝授权、成功与中途失败 | 权限提示符合预期；结束后无调试横幅，页面位置与图片状态恢复 |

### 5.4 离线转换自测（改规则时用）

避免每次都刷新微信页面：

1. 浏览器「网页，仅 HTML」保存 1~3 篇典型文章到 `tests/fixtures/`；
2. `npm run test:convert`；
3. 打开 `tests/output/*.md` 比对代码块、表格、空行、公式。

---

## 6. 排版设计说明

这一节记录 PDF 排版为什么是现在这样，都是实测踩出来的。

### 6.1 大页空白（最严重的问题）

原实现把所有「不能拆」的元素都设成 `break-inside: avoid`：

```css
img, pre, blockquote, table, figure, .code-snippet__fix {
  break-inside: avoid !important;
}
```

一个 400pt 高的块如果在页底放不下，整块被推到下一页，上一页就空掉 400pt。
实测用户 PDF 最大 609pt（A4 高 842pt，等于 **72% 的版面空白**），平均 177pt。

现在分层处理：

| 元素 | 策略 | 理由 |
| :--- | :--- | :--- |
| 代码块 `.code-snippet__fix` | `avoid` + `max-height: 210mm` | 真不能拆，但给高度上限，超高块宁愿拆 |
| 表格 `table` | `auto` | 宽表整体推页最伤排版 |
| 表头 `thead` | `display: table-header-group` | 跨页时重复表头 |
| 引用 `blockquote` | `auto` | 长引用允许跨页 |
| 图片 `img` | `avoid` + `max-height: 165mm` | 图内不拆，但失败图不会撑满全页 |
| 标题 | `break-after: avoid` | 标题后不落单，但不参与 `break-inside` |

### 6.2 图片变灰块 / 只画出一条边

微信 `<img>` 带 `width`/`height` 属性。图片没解码成功时，Chrome **按属性预留高度**
（例如 `677×313` 就占 313pt），却只画一个 `14×16` 的破图标 —— 于是既看不到图，
又留下大块空白。我在用户 PDF 里量到 11 张这样的图，`uniformRows` 0.94~1.0
（即 94%~100% 的行是单一颜色）。

修法两道：

1. **打印前逐张确认**：`preloadImagesForPrint()` 等 `load`/`error` + `img.decode()`，
   再复查 `naturalWidth > 0`；失败的图打 `data-wx-img-broken` 并清掉 `width`/`height`/`data-ratio`。
2. **CSS 兜底**：`img[data-wx-img-broken]` 压到 0；同时给所有 `img` 一条
   `max-height: 165mm`，即使图片恰好在打印瞬间才失败，也不会撑出 200pt 以上的空洞
   （实测：完全不跑 JS、只用 CSS，最大空白也只有 30.3pt）。

### 6.3 代码块的两个布局陷阱

**陷阱一：flex 没解除。** 微信代码块外框是 `display: flex`（左行号列 + 右代码区）。
隐藏行号列后如果不改 `display`，代码只占左半栏，右侧大片空白。
—— 实测代码右边界停在 252pt，而正文宽度是 460pt。

**陷阱二：容器上的 `white-space: pre-wrap`。** 结构是

```html
<div class="code-snippet__fix">
  <ul class="code-snippet__line-index">…</ul>
  <pre><code>…</code></pre>
</div>
```

给这个 `div` 设 `pre-wrap` 后，元素之间那几个 `"\n      "` 缩进文本会被当成代码空行
渲染出来，把 `<pre>` 从 4064px 顶到 4130px（**66px 空白**）。
现在容器用 `normal`，只在 `<pre>`/`<code>` 内部用 `pre-wrap`。

**另外**：`#js_content pre, #js_content .code-snippet__fix` 这种合并写法有隐患 ——
它让内层 `#js_content .code-snippet__fix > pre { margin: 0 }` 与 `#js_content pre { margin: 8pt }`
优先级相同（都是 1,0,1），后写的赢，内层 `pre` 又拿到 8pt 外边距。必须分两条写。

### 6.4 页边距让给 @page

Chrome 的「页眉页脚」画在 `@page` 的 `margin` 区域。原先 `margin: 12mm 14mm`，
正文被页眉页脚挤下去，观感像「顶部有巨大空白」。现在 `@page { size: A4; margin: 16mm 18mm }`，
并在使用说明里要求取消「页眉和页脚」。

### 6.5 正文字号与节奏

不再用「12pt + 1.75 行高」这种被放大的网页排版：

| 项目 | 值 |
| :--- | :--- |
| 正文 | 11pt / 行高 1.6 / `letter-spacing: 0.01em` |
| 段间距 | `0.55em`（不用整行空段） |
| 标题 | h1 15pt / h2 13.5pt / h3 12pt，上 1.1em 下 0.5em |
| 引用 | 10.5pt、左侧 2.5pt 绿线、浅底 |
| 代码 | 9pt / 行高 1.5、左侧绿线、浅底 |
| 表格 | 9.5pt、`table-layout: fixed` |

空 `<p>`/`<section>`/`<div>` 一律 `display: none`，否则微信编辑器留下的大量空段落
会挤出成片空白。

---

## 7. 已知取舍

- **静默 PDF 与全页长图依赖 `debugger` 权限**：Chrome MV3 不允许将 `debugger` 放入 `optional_permissions`，因此静态声明在 `permissions` 中；扩展仅在点击静默 PDF / 长图时短暂 `attach`，导出结束（无论成败）立刻 `detach`，浏览器调试提示横幅随之消失。
- **传统打印模式需手动取消页眉页脚**：若在设置页关闭静默 PDF 而改走 `window.print()`，仍需在打印对话框里取消勾选「页眉和页脚」。
- **图片并发 `5`、单图 `10 s` 超时**（PDF 预热 `5 s`）。微信图床对高频请求有限流，调高并发容易触发 403。
- **文件名截断到 80 字符**并替换 `\ / : * ? " < > |`，兼顾 Windows `MAX_PATH` 与 macOS 限制。
- **`print.css` 是参考副本**，运行时真源是 `src/converters/pdf.js` 的 `buildPrintStyleSheet()`；测试里有一条用例专门校验两边关键声明不漂移。改样式请改 `src/converters/pdf.js` 再同步 `src/styles/print.css`。
- **加载失败的图片会被隐藏，而不是显示占位图**。微信原页面失败时是一个灰色小框，打印出来既难看又占位；压平更符合「导出成品」的预期。
- **标准分页模式下超长竖图被限制在 165mm 内**，避免单图跨页；若需保留超长截图原清晰度，可在设置页开启「单页无分页长 PDF」。

