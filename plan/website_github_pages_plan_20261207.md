# 微信公众号文章导出助手（WeChat Article Exporter）官网规划与 GitHub Pages 部署方案

> **目标域名**：`https://ruy9527.github.io/wechat_article_exporter/`  
> **制定日期**：`2026-12-07`  
> **对应插件版本**：`v1.3.1`  
> **核心原则**：纯静态零构建（HTML5 + 现代 CSS + 原生 JS）、桌面/移动端响应式、中英双语、深浅色主题自适应、通过 GitHub Actions 自动部署至 GitHub Pages，且**零侵入现有扩展 `src/` 代码与 129 项测试**。

---

## 1. 官网定位与核心目标

1. **产品展示与获客转化**：清晰传达扩展的核心差异化价值——**100% 免费开源、纯本地零后端、6 大导出格式、5 大中文平台适配、实测硬核 PDF 排版质量**，引导用户一键下载安装包或 Star GitHub 仓库。
2. **安装与上手自助化**：提供清晰的 3 步安装引导（支持 Chrome / Edge）、快捷键速查、Obsidian 与 BYOK AI 配置说明及高频 FAQ，降低普通用户“加载已解压扩展”的门槛。
3. **商店审核合规支撑**：提供独立、永久可访问的中文/英文隐私政策页（`/privacy.html`），可直接填写至 Chrome Web Store / Edge Add-ons 开发者后台。

---

## 2. 目录结构与部署架构

采用独立 `website/` 静态目录 + GitHub Actions 自动发布，不污染 `src/`（扩展打包产物零增长）：

```text
wechat_article_exporter/
├── .github/
│   └── workflows/
│       └── pages.yml           # [新增] 推送 main 且涉及 website/ 时自动部署至 GitHub Pages
├── website/                    # [新增] 官网静态站点根目录
│   ├── index.html              # 主落地页（Landing Page）
│   ├── guide.html              # 详细安装、工作流配置（Obsidian / AI / 批量）与 FAQ 文档页
│   ├── privacy.html            # 独立隐私政策页（同步 docs/PRIVACY.md，供商店审核直链）
│   ├── 404.html                # 自定义 404 页面（友好引导返回首页）
│   ├── robots.txt              # SEO 爬虫配置
│   ├── sitemap.xml             # 站点地图（指向 github.io 完整 URL）
│   ├── styles/
│   │   └── main.css            # 统一设计系统、响应式布局、深浅色主题变量与微动效
│   ├── scripts/
│   │   ├── i18n.js             # 中英双语词典与切换逻辑（记忆用户偏好）
│   │   └── main.js             # 主题切换、交互式 Popup 演示、格式 Tab、FAQ 折叠、滚动淡入、GitHub Releases 动态拉取
│   └── assets/
│       ├── logo.png            # 从 src/icons/icon128.png 复制
│       ├── og-cover.png        # 社交分享卡片图（可复用或精简自 marketing/xiaohongshu/01-cover.png）
│       └── screenshots/        # 复用 marketing/xiaohongshu/02-popup.png ~ 05-install.png（若存在）
└── tests/
    └── website-check.js        # [新增] 轻量静态站点自检脚本（校验文件、链接、资源、i18n 键一致性）
```

> **同步工程调整**：在 `scripts/pack.js` 的 `SOURCE_EXCLUDE_DIRS` 中按需决定是否保留 `website/`（扩展本体包只打包 `src/`，天然不受 `website/` 影响）。

---

## 3. 视觉设计系统（Visual Design System）

* **整体气质**：现代极简开发者工具风格（参考 Raycast / Linear / Obsidian 官网的清爽克制感），以微信生态标志性的**翠绿色**作为点睛主色，兼顾技术专业感与大众可读性。
* **色彩变量（CSS Custom Properties）**：
  * **亮色模式（默认）**：
    * 主色 `--brand: #07C160`，悬停 `--brand-hover: #06AD56`，浅底 `--brand-soft: rgba(7, 193, 96, 0.10)`
    * 背景 `--bg: #FFFFFF`，次级区块底色 `--bg-subtle: #F8FAFC`
    * 主文字 `--text: #0F172A`，次级文字 `--text-muted: #475569`，细边框 `--border: #E2E8F0`
  * **暗色模式（`[data-theme="dark"]`）**：
    * 背景 `--bg: #0B1117`，次级卡片 `--bg-subtle: #131C26`，边框 `--border: #233040`
    * 主文字 `--text: #F1F5F9`，次级文字 `--text-muted: #94A3B8`
* **字体与排版**：
  * 正文：`-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei", sans-serif`
  * 代码/命令：`"SFMono-Regular", Consolas, "JetBrains Mono", Menlo, monospace`
  * 内容最大宽度 `1120px`，留白充足，卡片圆角 `14px`，轻量阴影与 `1px` 细边框。
* **微交互与无障碍**：
  * `IntersectionObserver` 实现区块进入视口时的平滑淡入（尊重 `prefers-reduced-motion`）。
  * 所有交互控件具备 `:focus-visible` 焦点环与规范的 `aria-*` 属性。
  * 移动端（`< 768px`）自动切换单列布局与汉堡折叠导航。

---

## 4. 页面内容与区块详细规划

### 4.1 主落地页（`website/index.html`）— 8 大核心区块

#### 1. 顶部吸顶导航栏（Navbar）
* 左侧：Logo（`assets/logo.png`）+ 品牌名「公众号文章导出助手」+ 版本徽章 `v1.3.1`。
* 中间锚点：核心格式 / 实测数据 / 工作流 / 快速安装 / 使用指南（`guide.html`）/ 隐私安全（`privacy.html`）。
* 右侧操作：中英切换按钮（`中文 / EN`）、深浅色主题切换图标、GitHub 仓库链接按钮。

#### 2. 首屏 Hero 区域
* 顶部胶囊徽章：`开源免费 · MIT 协议 · 纯本地运行零后端`
* 主标题（H1）：**把好文章真正留在自己手里**
* 副标题：一键将微信公众号、知乎、掘金、少数派、CSDN 文章无损导出为 **Markdown、静默高保真 PDF、EPUB 3、单文件离线 HTML 与全页长图**，彻底告别防盗链裂图与排版错乱。
* 双行动按钮（CTA）：
  * 主按钮：**立即下载 v1.3.1**（指向 `https://github.com/ruY9527/wechat_article_exporter/releases/latest`，并支持平滑滚动到“3 步安装指南”）
  * 次按钮：**GitHub 源码**（`https://github.com/ruY9527/wechat_article_exporter`）
* 右侧/下方交互式产品预览区：
  * 用纯 HTML/CSS 构建高度还原的 **Chrome 扩展弹窗 + 导出效果模拟器**，用户点击模拟按钮（Markdown / PDF / EPUB / HTML / 长图）即可实时切换右侧的产物预览（例如目录树、YAML Front Matter 代码块、PDF 排版预览卡、EPUB 电子书目录卡），零外链图片也能呈现高级视觉效果。

#### 3. 支持平台与生态带（Supported Platforms）
* 横排徽章清晰展示 5 大已适配站点：
  1. **微信公众号**（常规图文、小绿书图片消息、精选评论、合集页）
  2. **知乎**（专栏文章与问答）
  3. **掘金**（技术博客与代码块）
  4. **少数派**（图文与头图）
  5. **CSDN**（技术博文去广告）

#### 4. 六大导出格式详解（Interactive Format Tabs / Bento Grid）
支持标签切换或 6 宫格 Bento 卡片，每张卡片清晰呈现「格式名 + 核心解决的痛点 + 产物亮点」：
1. **Markdown 离线包（ZIP / 纯 `.md`）**：本地下载全部图片并重写相对路径，断网可在 Obsidian / Typora 正常渲染；保留粗体/斜体/高亮/代码块/表格/LaTeX 公式，支持 WebP 自动转 PNG。
2. **一键复制 Markdown**：直接写入剪贴板，粘贴给 ChatGPT / DeepSeek / Notion 零中转。
3. **静默高保真 PDF**：一键直出无需手动取消页眉页脚；支持标准 A4 分页、单页无分页长 PDF、紧凑/标准/护眼大字三档排版与目录书签。
4. **单文件离线 HTML**：图片全量 Base64 内联、独立清爽阅读样式，双击浏览器即可永久离线阅读。
5. **EPUB 3 电子书**：纯前端打包良构 XHTML + 导航目录 + 封面元数据，直接导入微信读书 / Kindle / Boox 墨水屏。
6. **全页长图 PNG**：自动扩展视口消除平铺重复，清晰输出完整长图，适合分享与存档。

#### 5. 硬核工程实测数据背书（Before vs After 对比区）
用直观的数据对比卡片展示项目的工程打磨深度（数据来源于项目 `README.md` 实测）：
* **最大页内空白**：`609.1 pt` → **`27.2 pt`**（降低 95.5%）
* **破损灰块图片**：`11 张` → **`0 张`**（自动预热校验与失效压平）
* **自动化测试覆盖**：**`129 项`** 单元/集成测试 + Headless Chrome 量化排版质量闸门
* **外部服务器依赖**：**`0`**（100% 浏览器本地处理，隐私无忧）

#### 6. 效率与知识库工作流（Power Features）
6 张特性卡片，突出 v1.3 进阶生产力：
* **零弹窗快捷操作**：页面右键菜单 + 全局快捷键（`Alt+Shift+M` / `C` / `P`）+ 局部划词选区剪藏。
* **自定义模板**：支持 `{{date}}-{{account}}-{{title}}` 文件名模板与自定义 Front Matter 标签。
* **Obsidian 一键直达**：支持 `obsidian://new` URI 及 Local REST API 直写本地 Vault。
* **多标签页批量归档**：一键把当前窗口所有已打开文章打包为分类 ZIP，或合并生成一本多章节 EPUB 合集电子书。
* **可选 BYOK AI 摘要**：纯前端直连用户自填的 DeepSeek / OpenAI / 本地 Ollama，自动生成 `TL;DR` 摘要与标签。
* **导出历史自动去重**：重复打开已归档文章时自动提示上次导出日期与格式。

#### 7. 三步极速安装区（Quick Start）
3 张带编号的大卡片，附清晰操作指令与复制按钮：
* **Step 1**：前往 GitHub Releases 下载最新 `wechat-article-exporter-v1.3.1.zip` 并解压（或 `git clone` 仓库）。
* **Step 2**：在 Chrome / Edge 地址栏打开 `chrome://extensions/`（一键复制地址），开启右上角「开发者模式」。
* **Step 3**：点击「加载已解压的扩展程序」，选择解压目录（或仓库的 `src/` 文件夹），固定图标到工具栏即可使用。

#### 8. 隐私承诺、高频 FAQ 与 Footer
* **隐私安全横幅**：强调纯本地运行、无遥测统计、代码完全开源，附「阅读完整隐私政策（`privacy.html`）」入口。
* **手风琴折叠 FAQ**（6~8 个高频问题）：
  1. 是否完全免费、有没有导出次数限制？
  2. 为什么导出的 Markdown 图片不会出现“此图片来自微信公众平台未经允许不可引用”？
  3. 静默 PDF 和全页长图为什么需要 `debugger` 权限？会弹出调试横幅吗？
  4. 支持 Microsoft Edge、Arc、Brave 等 Chromium 浏览器吗？
  5. 如何配置 DeepSeek / 本地 Ollama 生成 AI 摘要？API Key 安全吗？
  6. 导出 PDF 时如何选择单页长 PDF 或护眼大字？
* **Footer**：版权与 MIT License、GitHub 仓库、Releases 下载、提交 Issue、使用指南、隐私政策。

---

### 4.2 详细文档页（`website/guide.html`）
承接需要深入配置的用户，复用与首页一致的导航栏与页脚，包含左侧目录锚点 + 右侧正文：
1. **Chrome / Edge 图文安装与更新步骤**（含热更新与旧页面刷新提示）。
2. **快捷键与右键菜单速查表**（含自定义快捷键地址 `chrome://extensions/shortcuts`）。
3. **独立设置页（Options）配置指南**：
   * 文件名与 Front Matter 模板可用变量清单；
   * Obsidian URI 模式 vs Local REST API 模式配置步骤；
   * BYOK AI（DeepSeek / OpenAI / Ollama）配置示例；
   * 多标签页批量导出与合集 EPUB 使用说明。
4. **常见问题排查**（如图片下载失败、超长文章截图、未检测到正文时刷新页面等）。

---

### 4.3 独立隐私政策页（`website/privacy.html`）
* 基于项目已有的 `docs/PRIVACY.md` 内容渲染为结构清晰、带生效日期与目录的正式隐私政策网页（支持中英双语切换）。
* 明确说明每项浏览器权限（`activeTab`、`downloads`、`storage`、`clipboardWrite`、`contextMenus`、`tabs`、`debugger`、`optional_host_permissions`）的最小用途，满足 Chrome Web Store 审核要求。

---

## 5. GitHub Pages 自动化部署方案

### 5.1 新增 `.github/workflows/pages.yml`
使用 GitHub 官方 Pages Actions（无需单独维护 `gh-pages` 分支，仓库更干净）：

```yaml
name: Deploy Website to GitHub Pages

on:
  push:
    branches: ["main"]
    paths:
      - "website/**"
      - ".github/workflows/pages.yml"
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: "pages"
  cancel-in-progress: true

jobs:
  deploy:
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - name: Setup Pages
        uses: actions/configure-pages@v5
      - name: Upload website artifact
        uses: actions/upload-pages-artifact@v3
        with:
          path: "website"
      - name: Deploy to GitHub Pages
        id: deployment
        uses: actions/deploy-pages@v4
```

### 5.2 GitHub 仓库一次性开启步骤（部署后人工操作一次即可）
1. 将代码推送到 GitHub 仓库 `ruY9527/wechat_article_exporter` 的 `main` 分支。
2. 打开 GitHub 仓库 → **Settings** → 左侧 **Pages**。
3. 在 **Build and deployment → Source** 下拉框中选择 **GitHub Actions**。
4. 在仓库 **Actions** 页面确认 `Deploy Website to GitHub Pages` 运行成功（约 30 秒），访问 `https://ruy9527.github.io/wechat_article_exporter/` 即可看到正式官网。

---

## 6. 本地预览与自动化校验方案

### 6.1 本地预览方式
* 方式一：直接双击打开 `website/index.html`（所有资源使用相对路径，零构建即可预览）。
* 方式二：在项目根目录运行 `npx serve website` 或 `python -m http.server 8080 -d website`，访问 `http://localhost:8080` 验证完整路由与样式。

### 6.2 新增自动化校验脚本（`tests/website-check.js`）
在 `package.json` 中新增 `"test:website": "node tests/website-check.js"`，验证：
1. `website/index.html`、`guide.html`、`privacy.html`、`404.html`、`robots.txt`、`sitemap.xml`、`.github/workflows/pages.yml` 均存在；
2. HTML 中引用的所有本地 CSS / JS / 图片相对路径文件真实存在，无死链；
3. `website/scripts/i18n.js` 中 `zh` 与 `en` 两个语言包的键集合 100% 一致，且 HTML 中所有 `data-i18n` 属性键都在词典中有定义；
4. 所有页面包含 `<meta charset="utf-8">`、`<meta name="viewport">`、`<title>` 与核心 SEO/OG 标签；
5. 运行原有 `npm test`，确保扩展自身 129 项测试不受任何影响。

---

## 7. 验收标准
1. `npm run test:website` 全部通过；
2. `npm test`（129 项）保持 100% 通过；
3. 桌面端（1440px / 1280px）与移动端（390px）均无横向溢出与排版错位；
4. 中英双语切换、深浅色主题切换、交互式格式预览 Tab、FAQ 折叠面板全部正常工作；
5. `.github/workflows/pages.yml` 语法规范，推送 `main` 后可直接在 GitHub Actions 中自动部署到 `https://ruy9527.github.io/wechat_article_exporter/`。
