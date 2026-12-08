/* WeChat Article Exporter — site interactions (zero-build, classic script).
 * Theme (follow-system + localStorage), i18n, simulator, FAQ, nav, reveal, copy.
 */
(function () {
  'use strict';

  var DICT = window.WXEX_I18N || { zh: {}, en: {} };
  var STORE = {
    theme: 'wxex_theme',
    lang: 'wxex_lang'
  };
  var REPO = 'https://github.com/ruY9527/wechat_article_exporter';
  var RELEASES = REPO + '/releases/latest';
  var RELEASES_API = 'https://api.github.com/repos/ruY9527/wechat_article_exporter/releases?per_page=10';

  /**
   * 内置版本清单（离线或 GitHub API 限流时兜底）。
   * 注意：hasRelease=true 表示已在 GitHub 打标签并发布 Release 资产；
   * 历史里程碑版本（未单独发 Release）的下载按钮自动指向 Releases 页面或主分支 ZIP，绝不产生 404 死链。
   */
  var RELEASE_CATALOG = [
    {
      tag: 'v1.3.2',
      date: '2026-12-08',
      latest: true,
      hasRelease: true,
      zh: {
        badge: '最新推荐',
        title: 'v1.3.2 — 全页长图重构为滚动分屏 + OffscreenCanvas 无损拼接',
        summary: '彻底解决长图导出首屏平铺重复、左右偏移裁切与后续页面空白问题，支持高达 30,000px 完整长图无损拼接。',
        notes: [
          '全页长图改为固定安全视口 + 滚动分屏截取（不依赖 CDP clip 与 captureBeyondViewport）',
          '视口生效后重新测量正文坐标，彻底消除水平居中偏移裁切',
          '使用 Service Worker 原生 OffscreenCanvas 精确裁剪并纵向无损拼接',
          '隐藏知乎/掘金/CSDN 吸顶导航栏并强制瞬时滚动，确保每一屏完整绘制'
        ]
      },
      en: {
        badge: 'Latest',
        title: 'v1.3.2 — Scroll-and-Stitch Long PNG via OffscreenCanvas',
        summary: 'Completely resolves long-PNG viewport tiling, horizontal crop offset, and blank trailing slices, supporting lossless stitching up to 30,000px.',
        notes: [
          'Rebuilt long PNG with safe 1200px viewport slices without CDP clip or captureBeyondViewport',
          'Re-measures article bounds after viewport emulation to eliminate horizontal crop shifts',
          'Uses native Service Worker OffscreenCanvas for pixel-exact vertical cropping and stitching',
          'Hides sticky headers across Zhihu/Juejin/CSDN and forces instant scrolling with rAF paint sync'
        ]
      }
    },
    {
      tag: 'v1.3.1',
      date: '2026-12-07',
      latest: false,
      hasRelease: true,
      zh: {
        badge: '稳定版',
        title: 'v1.3.1 — 运行时集成与长图/顺序全面修复',
        summary: '修复 MV3 debugger 权限、普通图文顺序错位、长图视口平铺重复，打通多站点适配、右键菜单/快捷键透传、批量合并 EPUB 与 Obsidian REST 写入。',
        notes: [
          '修复 Chrome MV3 debugger 权限声明，静默 PDF 与全页长图开箱即用',
          '收紧微信图片消息判定，彻底解决普通图文导出顺序错乱问题',
          '长图截图前扩展视口并下调降倍阈值至 8000px，消除首屏平铺重复',
          '打通多站点适配、右键/快捷键配置透传、批量合集 EPUB 与本地 Ollama 支持'
        ]
      },
      en: {
        badge: 'Latest',
        title: 'v1.3.1 — Runtime Integration, Ordering & Long-PNG Fixes',
        summary: 'Fixes MV3 debugger permissions, article image/text ordering, long-PNG viewport tiling, multi-site routing, context-menu/shortcut settings, merged EPUB HTML and Obsidian REST.',
        notes: [
          'Moved debugger into permissions so silent PDF and long PNG work out of the box',
          'Tightened picture-message detection to preserve exact article order on regular posts',
          'Expanded viewport via CDP Emulation before long screenshots to prevent viewport tiling',
          'Wired multi-site adapters, context menus, batch EPUB HTML, and keyless local Ollama'
        ]
      }
    },
    {
      tag: 'v1.3.0',
      date: '2026-12-07',
      latest: false,
      hasRelease: false,
      zh: {
        badge: '已合入 v1.3.1',
        title: 'v1.3.0 — 静默 PDF、效率工作流、批量归档与多站点适配',
        summary: '零构建模块化瘦身，新增 CDP 静默 PDF、单页长 PDF、右键菜单与快捷键、局部选区剪藏、独立设置页、Obsidian 直达、BYOK AI 摘要、批量导出与 5 大平台适配。（本版本全部功能已包含在 v1.3.1 正式包中）',
        notes: [
          'PDF 升级：CDP 静默导出、单页无分页长 PDF、紧凑/标准/大字三档预设与目录书签',
          '效率交互：右键菜单、全局快捷键、划词选区剪藏与导出历史自动去重提醒',
          '知识库工作流：独立设置页、自定义文件名与 Front Matter 模板、Obsidian 直达、可选 BYOK AI 摘要',
          '批量与多站点：多标签页批量 ZIP / 合并 EPUB 合集，适配知乎、掘金、少数派、CSDN'
        ]
      },
      en: {
        badge: 'Included in v1.3.1',
        title: 'v1.3.0 — Silent PDF, Power Workflows, Batch Archive & Multi-Site',
        summary: 'Modular zero-build refactor plus CDP silent PDF, single-page PDF, context menus/shortcuts, selection clipping, options page, Obsidian, BYOK AI, batch export and 5 sites. (All features included in v1.3.1)',
        notes: [
          'Silent CDP PDF, single-page long PDF, compact/standard/large presets and PDF outlines',
          'Context menu, keyboard shortcuts, selection clipping and export history deduplication',
          'Options page, custom filename/Front Matter templates, Obsidian integration and BYOK AI',
          'Multi-tab batch ZIP / merged EPUB collections plus Zhihu, Juejin, sspai and CSDN'
        ]
      }
    },
    {
      tag: 'v1.2.0',
      date: '2026-11-22',
      latest: false,
      hasRelease: false,
      zh: {
        badge: '已合入 v1.3.1',
        title: 'v1.2.0 — 离线 HTML、EPUB 3 电子书、长图 PNG 与解析补全',
        summary: '在 Markdown 与 PDF 基础上新增一键复制 Markdown、单文件离线 HTML、EPUB 3、全页长图 PNG 与 WebP 转 PNG，全面补齐微信富文本解析细节。（已包含在 v1.3.1 正式包中）',
        notes: [
          '新增一键复制 Markdown、Base64 内联单文件离线 HTML、标准 EPUB 3 与全页长图 PNG',
          '保留粗体/斜体/删除线/高亮内联语义，自动提取封面图与文章摘要',
          '支持音视频/名片/引用卡片降级占位、小绿书图片消息与可选精选评论导出',
          '内置 WebP 本地转 PNG 选项，提升旧版编辑器与阅读器兼容性'
        ]
      },
      en: {
        badge: 'Included in v1.3.1',
        title: 'v1.2.0 — Offline HTML, EPUB 3, Long PNG & Richer Parsing',
        summary: 'Added Copy MD, single-file offline HTML, EPUB 3, full-page PNG and WebP-to-PNG conversion alongside richer inline semantic parsing. (Included in v1.3.1)',
        notes: [
          'Added Copy Markdown, inline Base64 offline HTML, EPUB 3 and full-page PNG export',
          'Preserved inline bold/italic/strikethrough/highlight styles plus cover and summary metadata',
          'Added media/card placeholders, picture-message support and optional featured comments',
          'Added local WebP-to-PNG conversion for older editors and e-readers'
        ]
      }
    },
    {
      tag: 'v1.1.0',
      date: '2026-11-22',
      latest: false,
      hasRelease: true,
      zh: {
        badge: '排版重构',
        title: 'v1.1.0 — PDF 排版引擎重构与量化质量闸门',
        summary: '彻底修复 PDF 导出大面积页内空白与破损图片灰块问题，引入 Headless Chrome + PyMuPDF 自动化排版指标校验。',
        notes: [
          'PDF 最大页内空白从 609.1pt 降至 27.2pt，破损灰块图片从 11 张降至 0 张',
          '分页防截断改为分层策略（代码块/图片防拆，表格跨页重复表头，长引用允许跨页）',
          '解除微信代码块 flex 布局塌陷与多余缩进空行问题'
        ]
      },
      en: {
        badge: 'Layout',
        title: 'v1.1.0 — PDF Layout Overhaul & Automated Quality Gate',
        summary: 'Eliminated huge blank gaps and broken gray image boxes in PDF exports, backed by a Headless Chrome + PyMuPDF layout gate.',
        notes: [
          'Reduced max page gap from 609.1pt to 27.2pt and broken gray images from 11 to 0',
          'Layered pagination rules for code blocks, images, repeating table headers and quotes',
          'Fixed WeChat flex code-block collapse and extra indentation spacing'
        ]
      }
    },
    {
      tag: 'v1.0.0',
      date: '2026-11-22',
      latest: false,
      hasRelease: false,
      zh: {
        badge: '历史里程碑',
        title: 'v1.0.0 — 首个正式版本发布',
        summary: '零构建 Manifest V3 Chrome 扩展，支持微信公众号文章一键导出 Markdown（含本地图片 ZIP / 纯 .md）与打印高保真 PDF。',
        notes: [
          '绕过微信图床防盗链，并发下载图片并打包为本地相对路径 ZIP',
          '定制 Turndown + GFM 规则，支持微信代码块去行号、表格与 LaTeX 公式',
          '支持懒加载图片预热与打印样式注入，导出文字可选可搜索的 PDF'
        ]
      },
      en: {
        badge: 'Milestone',
        title: 'v1.0.0 — Initial Release',
        summary: 'Zero-build Manifest V3 Chrome extension for exporting WeChat Official Account articles to Markdown (local image ZIP / plain .md) and clean PDF.',
        notes: [
          'Bypasses WeChat CDN hotlink protection with concurrent image bundling into local ZIP',
          'Custom Turndown + GFM rules for code blocks, tables and LaTeX formulas',
          'Lazy-image preloading and clean print CSS injection for selectable-text PDF'
        ]
      }
    }
  ];
  var activeReleaseTag = RELEASE_CATALOG[0].tag;

  function lsGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* storage disabled */ } }

  var activeSimFormat = 'md';

  function currentLang() {
    return document.documentElement.getAttribute('lang') === 'en' ? 'en' : 'zh';
  }

  function currentDict() {
    return DICT[currentLang()] || DICT.zh;
  }

  function getSystemTheme() {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    var btn = document.querySelector('[data-action="theme"]');
    var dict = currentDict();
    if (btn) btn.setAttribute('aria-label', (dict['c.theme.switch'] || 'Switch theme'));
  }

  function initTheme() {
    var saved = lsGet(STORE.theme); // 'light' | 'dark' | 'system' | null
    applyTheme(saved === 'system' || !saved ? getSystemTheme() : saved);
    var btn = document.querySelector('[data-action="theme"]');
    if (btn) {
      btn.addEventListener('click', function () {
        var cur = document.documentElement.getAttribute('data-theme');
        var next = cur === 'dark' ? 'light' : 'dark';
        applyTheme(next);
        lsSet(STORE.theme, next); // explicit choice is remembered
      });
    }
    // Follow system changes only when user has not pinned a theme
    if (window.matchMedia && !saved) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var listener = function (e) { applyTheme(e.matches ? 'dark' : 'light'); };
      if (mq.addEventListener) mq.addEventListener('change', listener);
      else if (mq.addListener) mq.addListener(listener);
    }
  }

  function applyLang(lang) {
    var dict = DICT[lang] || DICT.zh;
    document.documentElement.setAttribute('lang', lang === 'en' ? 'en' : 'zh-CN');
    document.title = dict['page.title.' + (document.body.getAttribute('data-page') || 'index')] || document.title;
    var meta = document.querySelector('meta[name="description"]');
    if (meta && dict['c.meta.desc']) meta.setAttribute('content', dict['c.meta.desc']);

    // Text nodes
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      var key = el.getAttribute('data-i18n');
      if (dict[key] === undefined) return;
      var val = dict[key];
      if (val.indexOf('<') !== -1 && /<(?:div|pre|p|h[1-6]|ul|ol|li|table|thead|tbody|tr|td|th|section|span|strong|code|br)\b/i.test(val)) {
        el.innerHTML = val;
      } else {
        el.textContent = val;
      }
    });
    // Attributes
    document.querySelectorAll('[data-i18n-attr]').forEach(function (el) {
      var spec = el.getAttribute('data-i18n-attr');
      spec.split(',').forEach(function (pair) {
        var p = pair.trim().split(':');
        if (p.length === 2 && dict[p[1]] !== undefined) el.setAttribute(p[0], dict[p[1]]);
      });
    });
    var btn = document.querySelector('[data-action="lang"]');
    if (btn) {
      btn.textContent = lang === 'en' ? '中文' : 'EN';
      btn.setAttribute('aria-label', dict['c.lang.switch'] || 'Switch language');
    }
    // 语言切换后重新计算已展开 FAQ 高度，避免英文文案被 maxHeight 裁切
    document.querySelectorAll('.faq-item.open .faq-a').forEach(function (ans) {
      ans.style.maxHeight = ans.scrollHeight + 'px';
    });
    // 同步更新模拟器状态栏与版本选择器语言
    renderSimulatorStatus(activeSimFormat, false);
    rebuildReleaseOptions();
    renderSelectedRelease(activeReleaseTag);
  }

  function initLang() {
    var saved = lsGet(STORE.lang);
    var lang = saved === 'en' || saved === 'zh' ? saved : 'zh';
    applyLang(lang);
    var btn = document.querySelector('[data-action="lang"]');
    if (btn) {
      btn.addEventListener('click', function () {
        var next = document.documentElement.getAttribute('lang') === 'en' ? 'zh' : 'en';
        applyLang(next);
        lsSet(STORE.lang, next);
      });
    }
  }

  function initNav() {
    var toggle = document.querySelector('[data-action="nav-toggle"]');
    var links = document.querySelector('.nav-links');
    if (toggle && links) {
      toggle.addEventListener('click', function () {
        var open = links.classList.toggle('open');
        var dict = currentDict();
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        toggle.setAttribute('aria-label', open ? (dict['c.menu.close'] || 'Close menu') : (dict['c.menu.open'] || 'Open menu'));
      });
      links.querySelectorAll('a').forEach(function (a) {
        a.addEventListener('click', function () {
          links.classList.remove('open');
          toggle.setAttribute('aria-expanded', 'false');
        });
      });
    }
    var backtop = document.querySelector('.backtop');
    var onScroll = function () {
      if (backtop) backtop.classList.toggle('show', window.scrollY > 480);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    if (backtop) backtop.addEventListener('click', function () { window.scrollTo({ top: 0, behavior: 'smooth' }); });
  }

  function renderSimulatorStatus(key, exported) {
    var status = document.querySelector('.sim-status');
    if (!status) return;
    var lang = currentLang();
    var dict = currentDict();
    var formatName = dict['h.sim.tab.' + key] || key;
    if (exported) {
      status.textContent = lang === 'en'
        ? ('✓ Simulated ' + formatName + ' export (100% local, zero uploads)')
        : ('✓ 已模拟导出 ' + formatName + '（纯本地处理，零数据上传）');
      return;
    }
    var prefix = lang === 'en' ? 'Preview: ' : '当前预览：';
    status.textContent = prefix + formatName + ' · ' + (dict['h.sim.status'] || '');
  }

  function initSimulator() {
    var tabs = document.querySelectorAll('.sim-tab');
    var panels = document.querySelectorAll('.sim-output');
    var exportBtn = document.querySelector('.sim-export-btn');
    if (!tabs.length) return;
    var activate = function (key) {
      activeSimFormat = key;
      tabs.forEach(function (t) {
        var active = t.getAttribute('data-format') === key;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      panels.forEach(function (p) { p.hidden = p.getAttribute('data-format') !== key; });
      renderSimulatorStatus(key, false);
    };
    tabs.forEach(function (t) { t.addEventListener('click', function () { activate(t.getAttribute('data-format')); }); });
    if (exportBtn) {
      exportBtn.addEventListener('click', function () {
        renderSimulatorStatus(activeSimFormat, true);
      });
    }
    activate('md');
  }

  function initFaq() {
    document.querySelectorAll('.faq-q').forEach(function (q) {
      q.addEventListener('click', function () {
        var item = q.closest('.faq-item');
        var ans = item.querySelector('.faq-a');
        var open = item.classList.toggle('open');
        q.setAttribute('aria-expanded', open ? 'true' : 'false');
        ans.style.maxHeight = open ? ans.scrollHeight + 'px' : '0px';
      });
    });
  }

  function initReveal() {
    var items = document.querySelectorAll('.reveal');
    if (!('IntersectionObserver' in window)) {
      items.forEach(function (el) { el.classList.add('in'); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    items.forEach(function (el) { io.observe(el); });
  }

  function initCopy() {
    document.querySelectorAll('[data-copy]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        var text = chip.getAttribute('data-copy');
        var done = function () {
          var label = chip.querySelector('.label');
          var dict = DICT[document.documentElement.getAttribute('lang') === 'en' ? 'en' : 'zh'];
          if (label) label.textContent = dict['c.copied'] || 'Copied';
          window.setTimeout(function () { if (label) label.textContent = dict['c.copy'] || 'Copy'; }, 1600);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () {});
        } else {
          var ta = document.createElement('textarea');
          ta.value = text; document.body.appendChild(ta); ta.select();
          try { document.execCommand('copy'); done(); } catch (e) { /* noop */ }
          document.body.removeChild(ta);
        }
      });
    });
  }

  function initDocToc() {
    var links = document.querySelectorAll('.doc-toc a');
    if (!links.length || !('IntersectionObserver' in window)) return;
    var map = {};
    links.forEach(function (a) {
      var id = a.getAttribute('href').replace('#', '');
      var sec = document.getElementById(id);
      if (sec) map[id] = a;
    });
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        links.forEach(function (a) { a.classList.remove('active'); });
        if (map[e.target.id]) map[e.target.id].classList.add('active');
      });
    }, { rootMargin: '-20% 0px -70% 0px' });
    Object.keys(map).forEach(function (id) { io.observe(document.getElementById(id)); });
  }

  function fillDynamicLinks() {
    document.querySelectorAll('a[data-dynamic="releases"]').forEach(function (a) { a.href = RELEASES; });
    document.querySelectorAll('a[data-dynamic="repo"]').forEach(function (a) { a.href = REPO; });
  }

  var MAIN_ZIP = REPO + '/archive/refs/heads/main.zip';

  function defaultReleaseUrls(item) {
    if (!item || !item.hasRelease) {
      return {
        extUrl: REPO + '/releases',
        srcUrl: MAIN_ZIP,
        tagUrl: REPO + '/releases'
      };
    }
    var tag = item.tag;
    return {
      extUrl: REPO + '/releases/download/' + tag + '/wechat-article-exporter-' + tag + '.zip',
      srcUrl: REPO + '/archive/refs/tags/' + tag + '.zip',
      tagUrl: REPO + '/releases/tag/' + tag
    };
  }

  function renderSelectedRelease(tag) {
    var select = document.getElementById('release-select');
    if (!select) return;
    var item = RELEASE_CATALOG.find(function (r) { return r.tag === tag; }) || RELEASE_CATALOG[0];
    if (!item) return;
    activeReleaseTag = item.tag;
    select.value = item.tag;

    var lang = currentLang();
    var copy = item[lang] || item.zh;
    var urls = defaultReleaseUrls(item);
    var extUrl = item.extUrl || urls.extUrl;
    var srcUrl = item.srcUrl || urls.srcUrl;
    var tagUrl = item.tagUrl || urls.tagUrl;

    var badgeEl = document.getElementById('release-badge');
    var dateEl = document.getElementById('release-date');
    var titleEl = document.getElementById('release-title');
    var sumEl = document.getElementById('release-summary');
    var notesEl = document.getElementById('release-notes');
    var extEl = document.getElementById('release-dl-ext');
    var srcEl = document.getElementById('release-dl-src');
    var tagEl = document.getElementById('release-tag-link');
    var step1Btn = document.getElementById('step1-dl-btn');

    if (badgeEl) badgeEl.textContent = copy.badge || item.tag;
    if (dateEl) dateEl.textContent = item.date || '';
    if (titleEl) titleEl.textContent = copy.title || item.tag;
    if (sumEl) sumEl.textContent = copy.summary || '';
    if (notesEl) {
      notesEl.innerHTML = '';
      (copy.notes || []).forEach(function (line) {
        var li = document.createElement('li');
        li.textContent = line;
        notesEl.appendChild(li);
      });
    }
    if (extEl) {
      extEl.href = extUrl;
      extEl.textContent = item.hasRelease
        ? ((lang === 'en' ? 'Download Extension ' : '下载扩展包 ') + item.tag + ' (.zip)')
        : (lang === 'en' ? 'Go to Latest Release' : '前往最新正式版下载');
    }
    if (srcEl) {
      srcEl.href = srcUrl;
      srcEl.textContent = item.hasRelease
        ? ((lang === 'en' ? 'Download Source ' : '下载源码包 ') + item.tag)
        : (lang === 'en' ? 'Download main branch (.zip)' : '下载最新源码 (main.zip)');
    }
    if (tagEl) tagEl.href = tagUrl;
    if (step1Btn) {
      step1Btn.href = extUrl;
      step1Btn.textContent = item.hasRelease
        ? ((lang === 'en' ? 'Download ' : '立即下载 ') + item.tag)
        : (lang === 'en' ? 'View Releases' : '前往 Releases 下载');
    }
  }

  function rebuildReleaseOptions() {
    var select = document.getElementById('release-select');
    if (!select) return;
    var lang = currentLang();
    select.innerHTML = '';
    RELEASE_CATALOG.forEach(function (item) {
      var opt = document.createElement('option');
      opt.value = item.tag;
      opt.textContent = item.latest
        ? item.tag + (lang === 'en' ? ' (Latest)' : '（最新推荐）')
        : item.tag;
      select.appendChild(opt);
    });
    select.value = activeReleaseTag;
  }

  function initReleasePicker() {
    var select = document.getElementById('release-select');
    if (!select) return;
    rebuildReleaseOptions();
    renderSelectedRelease(activeReleaseTag);
    select.addEventListener('change', function () {
      renderSelectedRelease(select.value);
    });

    // 在线访问时静默拉取 GitHub Releases API，自动同步真实资产链接与未来新版本
    if (typeof fetch === 'function' && /^https?:/i.test(window.location.protocol)) {
      fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } })
        .then(function (res) { return res.ok ? res.json() : null; })
        .then(function (list) {
          if (!Array.isArray(list) || !list.length) return;
          var byTag = {};
          RELEASE_CATALOG.forEach(function (entry) { byTag[entry.tag] = entry; });
          list.forEach(function (rel) {
            if (!rel || rel.draft || !rel.tag_name) return;
            var tag = rel.tag_name;
            var assets = Array.isArray(rel.assets) ? rel.assets : [];
            var extAsset = assets.find(function (a) { return /\.zip$/i.test(a.name) && !/-source\.zip$/i.test(a.name); });
            var srcAsset = assets.find(function (a) { return /-source\.zip$/i.test(a.name); });
            var date = (rel.published_at || rel.created_at || '').slice(0, 10);
            var safeExtUrl = (extAsset && extAsset.browser_download_url) || rel.html_url;
            var safeSrcUrl = (srcAsset && srcAsset.browser_download_url) || rel.zipball_url || (REPO + '/archive/refs/tags/' + tag + '.zip');
            if (byTag[tag]) {
              byTag[tag].hasRelease = true;
              byTag[tag].extUrl = safeExtUrl;
              byTag[tag].srcUrl = safeSrcUrl;
              if (rel.html_url) byTag[tag].tagUrl = rel.html_url;
              if (date) byTag[tag].date = date;
            } else {
              var bodyText = String(rel.body || '').replace(/\r\n/g, '\n').trim();
              var lines = bodyText ? bodyText.split('\n').map(function (s) { return s.replace(/^[-*•]\s*/, '').trim(); }).filter(Boolean).slice(0, 5) : [];
              RELEASE_CATALOG.unshift({
                tag: tag,
                date: date,
                latest: false,
                hasRelease: true,
                extUrl: safeExtUrl,
                srcUrl: safeSrcUrl,
                tagUrl: rel.html_url || undefined,
                zh: { badge: 'GitHub Release', title: rel.name || tag, summary: lines[0] || ('GitHub Release ' + tag), notes: lines.slice(1) },
                en: { badge: 'GitHub Release', title: rel.name || tag, summary: lines[0] || ('GitHub Release ' + tag), notes: lines.slice(1) }
              });
            }
          });
          RELEASE_CATALOG.forEach(function (r, idx) { r.latest = idx === 0; });
          activeReleaseTag = RELEASE_CATALOG[0].tag;
          rebuildReleaseOptions();
          renderSelectedRelease(activeReleaseTag);
        })
        .catch(function () { /* 离线或限流时无缝使用内置清单 */ });
    }
  }

  function boot() {
    fillDynamicLinks();
    initTheme();
    initLang();
    initNav();
    initSimulator();
    initReleasePicker();
    initFaq();
    initReveal();
    initCopy();
    initDocToc();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
