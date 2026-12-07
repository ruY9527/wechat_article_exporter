/* eslint-disable no-console */
'use strict';

/**
 * content.js — 微信公众号文章导出助手 内容脚本（编排层）
 *
 * 架构：通用能力拆至 core/*、adapters/*、converters/*，通过 window.__WX_SHARED__ 只读协作。
 * 本文件仅负责：防重注入、各导出管线编排、消息路由与 __WX_EXPORTER_INTERNALS__ 兼容导出。
 * 依赖脚本由 manifest.json content_scripts.js 按依赖顺序先行注入。
 */
(function bootstrapWechatArticleExporter() {
  if (window.__WX_ARTICLE_EXPORTER_LOADED__) return;
  window.__WX_ARTICLE_EXPORTER_LOADED__ = true;

  const W = window.__WX_SHARED__ || (window.__WX_SHARED__ = {});
  const {
    sanitizeFilename,
    renderFilenameTemplate,
    buildObsidianUri,
    injectAiSummary,
    extractAlbumArticles,
    extractMetadata: extractWechatMetadata,
    extractContent,
    extractSelectionContent,
    normalizeUrlKey,
    recordHistory,
    checkHistory,
    preserveInlineSemanticStyles,
    convertMediaCardsToPlaceholders,
    isPictureMessagePage,
    extractPictureMessageContent,
    materializePictureExportRoot,
    extractComments,
    formatCommentsMarkdown,
    buildCommentsHtml,
    markStructuralHints,
    collectImages,
    applyImageSrc,
    resolveImageUrl,
    guessExtensionFromUrl,
    guessExtensionFromMime,
    normalizeUrl,
    normalizeExt,
    decodeHtmlEntities,
    normalizeInlineText,
    toIsoDate,
    reportProgress,
    triggerDownload,
    downloadImages,
    maybeConvertWebp,
    runPool,
    base64ToUint8,
    createTurndownService,
    convertHtmlToMarkdown,
    postProcessMarkdown,
    buildFrontMatter,
    buildFencedCode,
    extractWechatCodeBlock,
    normalizeCodeText,
    dedentCode,
    buildPrintStyleSheet,
    injectPrintStyle,
    removePrintStyle,
    preloadImagesForPrint,
    preparePdfPrint,
    cleanupPdfPrint,
    PRINT_STYLE_ID,
    SCREENSHOT_STYLE_ID,
    PICTURE_EXPORT_ROOT_ID,
    IMAGE_DIR,
    IMAGE_CONCURRENCY,
    IMAGE_TIMEOUT_MS,
    IMAGE_BATCH_SIZE,
    PDF_IMAGE_TIMEOUT_MS,
    MAX_FILENAME_LENGTH,
    MIME_EXT_MAP,
    NOISE_SELECTORS
  } = W;

  /* ------------------------------------------------------------------ */
  /* BUG-01：站点适配注册中心接线                                        */
  /* ------------------------------------------------------------------ */

  /** 解析当前 URL 对应的站点适配器；未命中或非微信返回 null（沿用微信默认逻辑）。 */
  function getActiveSiteAdapter(href) {
    const registry = W.SITE_ADAPTER_REGISTRY;
    if (!registry || typeof registry.resolveAdapter !== 'function') return null;
    let adapter = null;
    try {
      adapter = registry.resolveAdapter(href || (typeof location !== 'undefined' ? location.href : ''));
    } catch (_) {
      adapter = null;
    }
    return (adapter && adapter.id !== 'wechat') ? adapter : null;
  }

  /** 统一元数据入口：非微信站点委派给对应适配器，并补齐 site 字段。 */
  function extractMetadata(doc, href) {
    const adapter = getActiveSiteAdapter(href || (typeof location !== 'undefined' ? location.href : ''));
    if (adapter && typeof adapter.extractMetadata === 'function') {
      try {
        const meta = adapter.extractMetadata(doc || document, href) || {};
        return Object.assign({ site: adapter.id }, meta);
      } catch (_) { /* 失败时回退微信默认解析 */ }
    }
    return extractWechatMetadata.apply(null, arguments);
  }

  /** 非微信站点正文主容器选择器（与 adapters/* 的 isSupported/extractContentNode 保持一致）。 */
  const SITE_MAIN_SELECTORS = {
    zhihu: ['.Post-RichTextContainer', '.RichContent-inner'],
    juejin: ['.markdown-body', '#article-root'],
    sspai: ['.article-body .content'],
    csdn: ['#content_views']
  };

  /** 解析当前页面正文主容器元素（真实 DOM，供 PDF / 长图复用）。 */
  function getArticleMainElement(doc) {
    const d = doc || document;
    const main = d.querySelector('#js_content') || d.querySelector('.rich_media_content');
    if (main) return main;
    const adapter = getActiveSiteAdapter(typeof location !== 'undefined' ? location.href : '');
    if (adapter) {
      const selectors = SITE_MAIN_SELECTORS[adapter.id] || [];
      for (const selector of selectors) {
        const el = d.querySelector(selector);
        if (el) return el;
      }
    }
    return null;
  }

  /** 当前站点适配器需要在打印 / 长图中追加隐藏的噪声选择器。 */
  function getAdapterHideSelectors() {
    const adapter = getActiveSiteAdapter(typeof location !== 'undefined' ? location.href : '');
    return (adapter && Array.isArray(adapter.printHideSelectors)) ? adapter.printHideSelectors : [];
  }

  // 供 pdf.js 在打印准备阶段复用（运行时读取，保证多站点容器定位一致）
  W.__wxGetArticleMainElement = getArticleMainElement;
  W.__wxGetAdapterHideSelectors = getAdapterHideSelectors;

  /** 判断当前页面是否有可导出的正文（微信 / 站点适配器）。 */
  function isSupportedArticlePage(doc) {
    const d = doc || document;
    if (isPictureMessagePage(d)) return true;
    if (d.querySelector('#js_content') || d.querySelector('.rich_media_content')) return true;
    const adapter = getActiveSiteAdapter(typeof location !== 'undefined' ? location.href : '');
    if (adapter && typeof adapter.isSupported === 'function') {
      try { return !!adapter.isSupported(d); } catch (_) { return false; }
    }
    return false;
  }

  /** 通过 background 向 BYOK AI / Obsidian 等后台能力发消息。
   * 任何失败都吞掉并返回 {ok:false}，绝不中断导出主流程。
   */
  function sendToBackground(message) {
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
        resolve({ ok: false, error: 'background 不可用' });
        return;
      }
      try {
        chrome.runtime.sendMessage(message, (resp) => {
          const err = (typeof chrome.runtime.lastError !== 'undefined') ? chrome.runtime.lastError : null;
          resolve(err ? { ok: false, error: String(err.message || err) } : (resp || { ok: false }));
        });
      } catch (error) {
        resolve({ ok: false, error: String(error && error.message || error) });
      }
    });
  }

  /**
   * Phase 4.4.4：可选 AI 摘要与打标。失败/超时一律静默返回原文与原 meta。
   * @returns {Promise<{markdown:string, meta:object}>}
   */
  async function enrichWithAi(markdown, meta, opts) {
    if (!opts.aiEnabled) return { markdown, meta };
    try {
      const resp = await sendToBackground({
        action: 'GENERATE_AI_SUMMARY',
        text: String(markdown || '').replace(/^---[\s\S]*?---\s*/, '')
      });
      if (!resp || !resp.ok || !resp.summary) return { markdown, meta };
      const nextMeta = Object.assign({}, meta, {
        aiSummary: resp.summary,
        aiTags: Array.isArray(resp.tags) ? resp.tags : []
      });
      return { markdown: injectAiSummary(markdown, resp), meta: nextMeta };
    } catch (_) {
      return { markdown, meta };
    }
  }

  async function exportMarkdown(settings) {
    const opts = Object.assign({
      bundleImages: true,
      frontMatter: true,
      keepMediaPlaceholders: true,
      includeComments: false,
      convertWebp: false
    }, settings || {});
    // BUG-04：仅当调用方显式传 download:false 时跳过下载；undefined 一律视为下载。
    if (opts.download === undefined) opts.download = true;

    reportProgress('extracting', { message: '正在提取正文…' });

    const meta = extractMetadata();
    const container = extractContent(document, opts);
    const safeTitle = renderFilenameTemplate(opts.filenameTemplate, meta);
    const { items } = collectImages(container);
    const bodyImageCount = items.length;
    if (opts.bundleImages && meta.coverUrl) {
      items.push({ url: meta.coverUrl, ext: guessExtensionFromUrl(meta.coverUrl), nodes: [], isCover: true });
    }

    // 记录原始地址，供 applyImageSrc 回填
    items.forEach((item) => {
      item.nodes.forEach((img) => img.setAttribute('data-wx-original-url', item.url));
    });

    let imageResults = [];
    let failed = 0;
    const urlToSrc = new Map();

    if (opts.bundleImages && items.length) {
      reportProgress('downloading', {
        message: '正在下载图片 (0/' + items.length + ')…',
        done: 0,
        total: items.length
      });

      imageResults = await downloadImages(items, (done, total) => {
        reportProgress('downloading', {
          message: '正在下载图片 (' + done + '/' + total + ')…',
          done,
          total
        });
      }, { convertWebp: opts.convertWebp });

      imageResults.forEach((result, index) => {
        const item = items[index];
        if (result && result.ok && result.base64) {
          const ext = normalizeExt(result.ext || item.ext || 'png');
          const localPath = item.isCover
            ? IMAGE_DIR + '/cover.' + ext
            : IMAGE_DIR + '/img_' + String(index + 1).padStart(3, '0') + '.' + ext;
          result.localPath = localPath;
          if (item.isCover) meta.coverLocalPath = './' + localPath;
          urlToSrc.set(item.url, './' + localPath);
        } else {
          failed += 1;
          // 失败保持原始链接（设计文档 4.2 容错）
          urlToSrc.set(item.url, item.url);
        }
      });
    } else {
      // 纯 Markdown 模式：保留原图链接
      items.forEach((item) => urlToSrc.set(item.url, item.url));
    }

    applyImageSrc(container, urlToSrc);

    reportProgress('converting', { message: '正在转换 Markdown…' });
    let markdown = convertHtmlToMarkdown(container, {
      imageResolver: (url) => urlToSrc.get(url) || url
    });

    if (opts.includeComments) {
      const commentsMarkdown = formatCommentsMarkdown(extractComments(document));
      if (commentsMarkdown) markdown = markdown.replace(/\n+$/, '') + '\n\n' + commentsMarkdown;
    }

    // Phase 4：自定义 tags / 额外 YAML 行进入 Front Matter
    if (opts.customTags) meta.customTags = opts.customTags;
    if (opts.extraFrontMatter) meta.extraFrontMatter = opts.extraFrontMatter;

    // Phase 4.4.4：可选 AI 摘要与打标（失败绝不中断导出）
    const enriched = await enrichWithAi(markdown, meta, opts);
    markdown = enriched.markdown;
    const finalMeta = enriched.meta;

    if (opts.frontMatter) {
      markdown = buildFrontMatter(finalMeta) + markdown;
    }
    markdown = postProcessMarkdown(markdown);

    const zipMode = !!(opts.bundleImages && items.length);

    if (zipMode) {
      reportProgress('packing', { message: '正在打包 ZIP…' });
      if (typeof JSZip !== 'function') {
        throw new Error('JSZip 未加载：请确认 libs/jszip.min.js 已注入');
      }
      const zip = new JSZip();
      zip.file(safeTitle + '.md', markdown, { createFolders: false });
      const folder = zip.folder(IMAGE_DIR);
      imageResults.forEach((result) => {
        if (result && result.ok && result.base64 && result.localPath) {
          const relative = result.localPath.replace(new RegExp('^' + IMAGE_DIR + '/'), '');
          folder.file(relative, result.base64, { base64: true });
        }
      });

      const blob = await zip.generateAsync({
        type: 'blob',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 }
      });

      if (opts.download) {
        reportProgress('saving', { message: '打包完成，开始下载…' });
        await triggerDownload(blob, safeTitle + '.zip');
      }

      return {
        ok: true,
        mode: 'zip',
        filename: safeTitle + '.zip',
        imageTotal: bodyImageCount,
        imageFailed: failed,
        markdownLength: markdown.length,
        markdown,
        zipBlob: opts.download ? undefined : blob
      };
    }

    if (opts.download) {
      reportProgress('saving', { message: '开始下载 Markdown…' });
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      await triggerDownload(blob, safeTitle + '.md');
    }

    return {
      ok: true,
      mode: 'md',
      filename: safeTitle + '.md',
      imageTotal: bodyImageCount,
      imageFailed: failed,
      markdownLength: markdown.length,
      markdown
    };
  }

  /** Copy MD 与下载 Markdown 共用提取管线，但强制保留原图链接且不写文件。 */
  async function generateMarkdownText(settings) {
    const result = await exportMarkdown(Object.assign({}, settings || {}, {
      bundleImages: false,
      download: false
    }));
    return {
      ok: true,
      markdown: result.markdown,
      charCount: result.markdown.length,
      title: extractMetadata().title,
      imageTotal: result.imageTotal,
      imageFailed: result.imageFailed
    };
  }

  /** HTML 与 EPUB 共享的图片下载、WebP 转码和路径回填。 */
  async function prepareExportAssets(container, meta, settings, srcMode) {
    const opts = settings || {};
    const { items } = collectImages(container);
    const bodyImageCount = items.length;
    if (meta.coverUrl) items.push({ url: meta.coverUrl, ext: guessExtensionFromUrl(meta.coverUrl), nodes: [], isCover: true });
    items.forEach((item) => item.nodes.forEach((img) => img.setAttribute('data-wx-original-url', item.url)));

    let imageResults = [];
    let failed = 0;
    const urlToSrc = new Map();
    if (items.length) {
      reportProgress('downloading', { message: '正在下载图片 (0/' + items.length + ')…', done: 0, total: items.length });
      imageResults = await downloadImages(items, (done, total) => {
        reportProgress('downloading', { message: '正在下载图片 (' + done + '/' + total + ')…', done, total });
      }, { convertWebp: opts.convertWebp });
    }

    imageResults.forEach((result, index) => {
      const item = items[index];
      if (result && result.ok && result.base64) {
        const ext = normalizeExt(result.ext || item.ext || 'png');
        const localPath = item.isCover
          ? IMAGE_DIR + '/cover.' + ext
          : IMAGE_DIR + '/img_' + String(index + 1).padStart(3, '0') + '.' + ext;
        result.localPath = localPath;
        result.isCover = item.isCover === true;
        if (item.isCover) meta.coverLocalPath = './' + localPath;
        urlToSrc.set(item.url, srcMode === 'data'
          ? 'data:' + (result.mime || 'image/png') + ';base64,' + result.base64
          : './' + localPath);
      } else {
        failed += 1;
        urlToSrc.set(item.url, item.url);
      }
    });
    applyImageSrc(container, urlToSrc);
    return { items, bodyImageCount, imageResults, imageFailed: failed, urlToSrc };
  }

  async function exportHtml(settings) {
    const opts = Object.assign({ keepMediaPlaceholders: true, includeComments: false, convertWebp: false, download: true }, settings || {});
    reportProgress('extracting', { message: '正在提取正文…' });
    const meta = extractMetadata();
    const container = extractContent(document, opts);
    const assets = await prepareExportAssets(container, meta, opts, 'data');
    const converter = window.__WX_HTML_CONVERTER__;
    if (!converter || typeof converter.buildStandaloneHtml !== 'function') throw new Error('HTML 转换器未加载');
    const commentsHtml = opts.includeComments ? buildCommentsHtml(extractComments(document)) : '';
    const html = converter.buildStandaloneHtml({
      meta,
      contentHtml: container.innerHTML,
      coverDataUrl: assets.urlToSrc.get(meta.coverUrl) || '',
      commentsHtml
    });
    const filename = renderFilenameTemplate(opts.filenameTemplate, meta) + '.html';
    if (opts.download) {
      reportProgress('saving', { message: '正在保存离线 HTML…' });
      await triggerDownload(new Blob([html], { type: 'text/html;charset=utf-8' }), filename);
    }
    return {
      ok: true,
      mode: 'html',
      filename,
      imageTotal: assets.bodyImageCount,
      imageFailed: assets.imageFailed,
      html
    };
  }

  async function exportEpub(settings) {
    const opts = Object.assign({ keepMediaPlaceholders: true, includeComments: false, convertWebp: false, download: true }, settings || {});
    reportProgress('extracting', { message: '正在提取正文…' });
    const meta = extractMetadata();
    const container = extractContent(document, opts);
    const assets = await prepareExportAssets(container, meta, opts, 'local');
    // EPUB 远程图片不会被阅读器作为包内资源登记；失败图改为可读文本占位。
    Array.from(container.querySelectorAll('img')).forEach((img) => {
      const src = img.getAttribute('src') || '';
      if (!/^https?:\/\//i.test(src)) return;
      const fallback = document.createElement('span');
      fallback.setAttribute('data-wx-image-fallback', '1');
      fallback.textContent = '[图片未收录] ' + (normalizeInlineText(img.getAttribute('alt')) || src);
      const target = img.parentElement && img.parentElement.tagName === 'PICTURE' ? img.parentElement : img;
      target.parentNode.replaceChild(fallback, target);
    });
    if (opts.includeComments) {
      const commentsHtml = buildCommentsHtml(extractComments(document));
      if (commentsHtml) container.insertAdjacentHTML('beforeend', commentsHtml);
    }
    const converter = window.__WX_EPUB_CONVERTER__;
    if (!converter || typeof converter.buildEpubZip !== 'function') throw new Error('EPUB 转换器未加载');
    reportProgress('packing', { message: '正在打包 EPUB…' });
    const blob = await converter.buildEpubZip({
      JSZip,
      meta,
      contentElement: container,
      imageResults: assets.imageResults
    });
    const filename = renderFilenameTemplate(opts.filenameTemplate, meta) + '.epub';
    if (opts.download) {
      reportProgress('saving', { message: '正在保存 EPUB…' });
      await triggerDownload(blob, filename);
    }
    return {
      ok: true,
      mode: 'epub',
      filename,
      imageTotal: assets.bodyImageCount,
      imageFailed: assets.imageFailed,
      epubBlob: opts.download ? undefined : blob
    };
  }

  /* ================================================================ */
  /* 4.4 PDF 导出                                                      */
  /* ================================================================ */

  /**
   * 强制还原懒加载图片（作用于真实 DOM，打印完成后由 cleanup 复原）
   *
   * 关键修复（排版质量的主因）：
   * 微信的 <img> 带 width/height 属性。当图片在打印前没真正解码成功时，
   * Chrome 会**按属性预留高度**，却只画一个小占位框，于是整页出现 200~600pt 空白。
   * 这里逐张确认 naturalWidth > 0，失败的立刻打上 data-wx-img-broken 并清掉
   * width/height 属性，交给打印样式把它的尺寸压到 0。
   *
   * @returns {Promise<{restore:()=>void, loaded:number, failed:number}>}
   */

  async function exportPdf() {
    if (!getArticleMainElement(document) && !isPictureMessagePage(document)) {
      throw new Error('未找到文章正文容器，请确认当前页面是文章详情页');
    }

    reportProgress('preloading', { message: '正在加载全部图片…' });
    const picturePage = isPictureMessagePage(document);
    let pictureRoot = null;
    if (picturePage) {
      pictureRoot = materializePictureExportRoot(true);
      document.body.classList.add('wx-exporter-picture-print');
    }
    let preload;
    try {
      preload = await preloadImagesForPrint();
    } catch (error) {
      if (pictureRoot) pictureRoot.remove();
      document.body.classList.remove('wx-exporter-picture-print');
      throw error;
    }
    const { restore, loaded, failed } = preload;

    reportProgress('printing', { message: '正在准备打印样式…' });
    injectPrintStyle();

    let cleaned = false;
    let focusHandler = null;
    let safetyTimer = null;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (safetyTimer) clearTimeout(safetyTimer);
      if (focusHandler) window.removeEventListener('focus', focusHandler);
      removePrintStyle();
      restore();
      if (pictureRoot) pictureRoot.remove();
      document.body.classList.remove('wx-exporter-picture-print');
      reportProgress('done', { message: '打印对话框已关闭，页面已恢复' });
    };

    // 设计文档 4.4.3：afterprint 一次性清理
    window.addEventListener('afterprint', cleanup, { once: true });

    // 兜底：部分平台取消打印不派发 afterprint，此时用「焦点回到页面」推断对话框已关闭
    safetyTimer = setTimeout(() => {
      safetyTimer = null;
      focusHandler = () => setTimeout(cleanup, 1500);
      window.addEventListener('focus', focusHandler, { once: true });
    }, 1000);

    // 等待一次布局刷新，确保图片高度已生效
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    reportProgress('printing', { message: '正在打开打印预览…' });
    window.print();

    return { ok: true, loaded, failed };
  }

  /* ================================================================ */
  /* 全页长图页面准备与恢复                                             */
  /* ================================================================ */

  let longScreenshotState = null;

  async function prepareLongScreenshot(settings) {
    const opts = settings || {};
    if (longScreenshotState) cleanupLongScreenshot();
    const picturePage = isPictureMessagePage(document);
    const temporaryRoot = picturePage ? materializePictureExportRoot(false) : null;
    const main = temporaryRoot || getArticleMainElement(document);
    if (!main) throw new Error('未找到可截取的文章正文');
    const roots = [main];
    if (!picturePage && opts.includeComments) {
      const commentsRoot = document.querySelector('#js_cmt_area, .js_cmt_area, .discuss_container, #js_cmt_list, .discuss_list');
      if (commentsRoot && !main.contains(commentsRoot)) roots.push(commentsRoot);
    }

    const state = {
      scrollX: window.scrollX || 0,
      scrollY: window.scrollY || 0,
      restoreImages: null,
      roots,
      temporaryRoot,
      markers: roots.map((root) => root.getAttribute('data-wx-screenshot-root')),
      safetyTimer: null
    };
    longScreenshotState = state;
    state.safetyTimer = setTimeout(() => {
      if (longScreenshotState === state) cleanupLongScreenshot();
    }, 300000);
    const preload = await preloadImagesForPrint();
    state.restoreImages = preload.restore;

    roots.forEach((root) => root.setAttribute('data-wx-screenshot-root', '1'));
    const style = document.createElement('style');
    style.id = SCREENSHOT_STYLE_ID;
    const commentSelectors = opts.includeComments ? '' : `
#js_cmt_area, .js_cmt_area, .discuss_container, #js_article_comment, .comment_area { display: none !important; }`;
    // BUG-01：站点适配器的 printHideSelectors 在长图中同样生效
    const siteHideSelectors = getAdapterHideSelectors();
    const siteHideCss = siteHideSelectors.length
      ? siteHideSelectors.map((s) => `${s} { display: none !important; }`).join('\n')
      : '';
    style.textContent = `
html, body {
  margin: 0 !important;
  padding: 0 !important;
  height: auto !important;
  min-height: 0 !important;
  overflow: visible !important;
  scroll-behavior: auto !important;
  background: #fff !important;
}
#js_pc_qr_code, .qr_code_pc, .qr_code_pc_outer, #js_article_bottom_bar,
.rich_media_tool, .rich_media_tool_full, .rich_media_area_extra,
.related_read_wrp, .recommend_list, .wx_ad_btn, .js_ad_link, #js_sg_bar,
#js_tags, .reward_area, .reward_qrcode_area,
.AppHeader, .ColumnPageHeader, .Sticky, .main-header-box, .article-suspended-panel,
#csdn-toolbar, .left-toolbox, .more-toolbox-new { display: none !important; }
${commentSelectors}
[data-wx-screenshot-root="1"] {
  display: block !important; box-sizing: border-box !important;
  width: 750px !important; max-width: 750px !important; min-width: 0 !important;
  margin: 0 auto !important; padding: 32px 28px !important;
  overflow: visible !important; background: #fff !important;
}
[data-wx-screenshot-root="1"] img { max-width: 100% !important; height: auto !important; }
${siteHideCss}
`;
    (document.head || document.documentElement).appendChild(style);
    window.scrollTo(0, 0);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rects = roots.map((root) => root.getBoundingClientRect());
    const left = Math.min(...rects.map((rect) => rect.left));
    const top = Math.min(...rects.map((rect) => rect.top));
    const right = Math.max(...rects.map((rect) => rect.right));
    const bottom = Math.max(...rects.map((rect) => rect.bottom));
    if (!(right > left) || !(bottom > top)) throw new Error('正文尺寸无效，无法生成长图');
    return {
      ok: true,
      clip: {
        x: Math.max(0, left + (window.scrollX || 0)),
        y: Math.max(0, top + (window.scrollY || 0)),
        width: right - left,
        height: bottom - top
      },
      loaded: preload.loaded,
      failed: preload.failed,
      title: extractMetadata().title
    };
  }

  function cleanupLongScreenshot() {
    const state = longScreenshotState;
    longScreenshotState = null;
    const style = document.getElementById(SCREENSHOT_STYLE_ID);
    if (style) style.remove();
    if (state) {
      if (state.safetyTimer) clearTimeout(state.safetyTimer);
      state.roots.forEach((root, index) => {
        const marker = state.markers[index];
        if (marker === null) root.removeAttribute('data-wx-screenshot-root');
        else root.setAttribute('data-wx-screenshot-root', marker);
      });
      if (state.restoreImages) state.restoreImages();
      if (state.temporaryRoot) state.temporaryRoot.remove();
      try { window.scrollTo(state.scrollX, state.scrollY); } catch (_) { /* 页面已跳转 */ }
    }
    return { ok: true };
  }

  /* ================================================================ */
  /* Phase 3：零弹窗交互（Toast / 剪贴板 / 选区 / 历史）               */
  /* ================================================================ */

  const TOAST_ID = 'wx-exporter-toast';

  /** 页面右下角隔离 Toast（Shadow DOM，高优先级样式，3 秒自动消失）。 */
  function showToast(message, tone) {
    try {
      let host = document.getElementById(TOAST_ID);
      if (!host) {
        host = document.createElement('div');
        host.id = TOAST_ID;
        document.documentElement.appendChild(host);
      }
      const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
      const color = tone === 'error' ? '#d93025' : (tone === 'success' ? '#1a7f37' : '#222');
      shadow.innerHTML =
        '<style>' +
        ':host{position:fixed;right:24px;bottom:24px;z-index:2147483647;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}' +
        '.wx-toast{max-width:360px;padding:10px 16px;border-radius:8px;background:' + color +
        ';color:#fff;box-shadow:0 4px 16px rgba(0,0,0,.22);opacity:.96;word-break:break-word;}' +
        '</style>' +
        '<div class="wx-toast"></div>';
      const box = shadow.querySelector('.wx-toast');
      box.textContent = String(message || '');
      clearTimeout(host.__wxToastTimer);
      host.__wxToastTimer = setTimeout(() => {
        if (host.parentNode) host.parentNode.removeChild(host);
      }, 3000);
      return { ok: true };
    } catch (_) {
      return { ok: false };
    }
  }

  function hideToast() {
    const host = document.getElementById(TOAST_ID);
    if (host && host.parentNode) host.parentNode.removeChild(host);
    return { ok: true };
  }

  /** 剪贴板兼容：优先 navigator.clipboard，失败回退 textarea + execCommand。 */
  async function copyTextToClipboard(text) {
    const value = String(text == null ? '' : text);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(value);
        return { ok: true, method: 'clipboard' };
      }
    } catch (_) { /* 落到 execCommand */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok ? { ok: true, method: 'execCommand' } : { ok: false, error: 'execCommand 返回 false' };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  /** 局部选区剪藏：优先复制 Markdown 到剪贴板并弹 Toast。 */
  async function exportSelection(settings) {
    const opts = settings || {};
    const meta = extractMetadata();
    const container = extractSelectionContent(document, {
      includeSource: opts.includeSource !== false,
      title: meta.title,
      url: location.href
    });
    const markdown = postProcessMarkdown(convertHtmlToMarkdown(container, {
      imageResolver: undefined
    }));
    let copyResult = { ok: false, error: '未复制' };
    if (opts.download !== true) {
      copyResult = await copyTextToClipboard(markdown);
    } else {
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      await triggerDownload(blob, sanitizeFilename(meta.title || 'selection') + '.md');
      copyResult = { ok: true, method: 'download' };
    }
    showToast('已剪藏 ' + markdown.length + ' 字 Markdown', copyResult.ok ? 'success' : 'error');
    return {
      ok: copyResult.ok,
      markdown,
      charCount: markdown.length,
      title: meta.title,
      copyMethod: copyResult.method
    };
  }

  /**
   * Phase 4.4.3：Obsidian 一键直达。
   * URI 模式：内容 <16000 字符写入 URL；超长则先复制到剪贴板再带 clipboard=true 打开。
   * REST 模式：交由 background 按需申请域名权限后 PUT 写入。
   */
  async function sendToObsidian(settings) {
    const opts = settings || {};
    const meta = extractMetadata();
    const mdResult = await generateMarkdownText(Object.assign({}, opts, { bundleImages: false, download: false }));
    const content = String(mdResult.markdown || '');
    const filename = renderFilenameTemplate(opts.filenameTemplate, meta);
    const mode = opts.obsidianMode || 'uri';

    if (mode === 'rest-api') {
      const resp = await sendToBackground({
        action: 'OBSIDIAN_SEND',
        content,
        filename,
        folder: opts.obsidianFolder || 'Clippings/',
        contentType: 'text/markdown'
      });
      showToast(resp && resp.ok ? '已写入 Obsidian' : ('Obsidian 写入失败：' + ((resp && resp.error) || '未知错误')), resp && resp.ok ? 'success' : 'error');
      return resp || { ok: false };
    }

    // URI 模式
    const built = buildObsidianUri({
      vault: opts.obsidianVault || '',
      folder: opts.obsidianFolder || 'Clippings/',
      filename,
      content
    });
    if (built.clipboard) await copyTextToClipboard(content);
    try {
      window.open(built.uri, '_blank');
    } catch (_) {
      const a = document.createElement('a');
      a.href = built.uri;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
    showToast(built.clipboard ? '正文已复制到剪贴板，正在打开 Obsidian' : '正在打开 Obsidian', 'success');
    return { ok: true, uri: built.uri, clipboard: built.clipboard };
  }

  /** 导出成功后写入历史（失败不影响导出）。 */
  async function recordExportHistory(format) {
    try {
      const meta = extractMetadata();
      const urlKey = normalizeUrlKey(location.href);
      const adapter = getActiveSiteAdapter(location.href);
      return await recordHistory({
        url: location.href,
        urlKey,
        title: meta.title || '',
        site: adapter ? adapter.id : ((meta && meta.site) || 'wechat'),
        account: meta.account || '',
        formats: [String(format)],
        exportedAt: new Date().toISOString()
      });
    } catch (_) {
      return { ok: false };
    }
  }

  /* ================================================================ */
  /* 4.5 消息入口                                                      */
  /* ================================================================ */

  let exporting = false;

  /**
   * 串行化导出，避免重复点击造成并发下载
   * @template T
   * @param {()=>Promise<T>} task
   * @returns {Promise<T>}
   */
  async function withExportLock(task) {
    if (exporting) throw new Error('上一次导出尚未完成，请稍候');
    exporting = true;
    try {
      return await task();
    } finally {
      exporting = false;
    }
  }

  function sendAsyncResponse(sendResponse, payload) {
    try {
      sendResponse(payload);
    } catch (_) {
      /* popup 已关闭时忽略 */
    }
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      const action = message && message.action;
      const supportedActions = [
        'EXPORT_MARKDOWN', 'EXPORT_PDF', 'COPY_MARKDOWN', 'EXPORT_HTML', 'EXPORT_EPUB',
        'PREPARE_LONG_PNG', 'CLEANUP_LONG_PNG', 'PING_PAGE',
        'PREPARE_PDF_PRINT', 'CLEANUP_PDF_PRINT',
        'EXPORT_SELECTION', 'SHOW_TOAST', 'HIDE_TOAST', 'CHECK_HISTORY', 'RECORD_HISTORY',
        'SEND_TO_OBSIDIAN', 'EXTRACT_FOR_BATCH'
      ];
      if (!supportedActions.includes(action)) return false;

      if (action === 'PING_PAGE') {
        const activeAdapter = getActiveSiteAdapter(location.href);
        sendResponse({
          ok: true,
          supported: isSupportedArticlePage(document),
          site: activeAdapter ? activeAdapter.id : 'wechat',
          siteName: activeAdapter ? activeAdapter.name : '微信公众号'
        });
        return false;
      }

      // Phase 5：供后台批量调度采集单篇文章的轻量数据（不触发下载）
      if (action === 'EXTRACT_FOR_BATCH') {
        withExportLock(() => generateMarkdownText({ bundleImages: false, frontMatter: true }))
          .then((result) => {
            if (!result || result.ok !== true) throw new Error((result && result.error) || '生成 Markdown 失败');
            const meta = extractMetadata(document, location.href);
            let contentHtml = '';
            try {
              const cleaned = extractContent(document, { keepMediaPlaceholders: true });
              // 批量轻量模式不打包图片二进制，把远程 img 转为可读占位避免合集 EPUB 断链
              Array.from(cleaned.querySelectorAll('img')).forEach((img) => {
                const span = document.createElement('span');
                span.setAttribute('data-wx-image-fallback', '1');
                const alt = normalizeInlineText(img.getAttribute('alt') || '');
                span.textContent = alt ? ('[图片：' + alt + ']') : '[图片]';
                img.parentNode && img.parentNode.replaceChild(span, img);
              });
              contentHtml = cleaned.innerHTML || '';
            } catch (_) {
              contentHtml = '';
            }
            sendAsyncResponse(sendResponse, {
              ok: true,
              article: {
                title: meta.title || document.title || '未命名文章',
                account: meta.account || '',
                author: meta.author || '',
                url: location.href,
                markdown: String(result.markdown || ''),
                contentHtml,
                filename: renderFilenameTemplate('{{title}}', meta),
                exportedAt: new Date().toISOString()
              }
            });
          })
          .catch((error) => sendAsyncResponse(sendResponse, { ok: false, error: errorMessage(error) }));
        return true;
      }

      if (action === 'EXPORT_PDF') {
        withExportLock(() => exportPdf())
          .then((result) => {
            if (result && result.ok) recordExportHistory('pdf').catch(() => {});
            sendAsyncResponse(sendResponse, result);
          })
          .catch((error) => sendAsyncResponse(sendResponse, { ok: false, error: errorMessage(error) }));
        return true;
      }

      if (action === 'CLEANUP_LONG_PNG') {
        sendAsyncResponse(sendResponse, cleanupLongScreenshot());
        return false;
      }

      if (action === 'PREPARE_PDF_PRINT') {
        withExportLock(() => preparePdfPrint(message.settings || {}))
          .then((result) => sendAsyncResponse(sendResponse, result))
          .catch((error) => sendAsyncResponse(sendResponse, { ok: false, error: errorMessage(error) }));
        return true;
      }

      if (action === 'CLEANUP_PDF_PRINT') {
        sendAsyncResponse(sendResponse, cleanupPdfPrint());
        return false;
      }

      if (action === 'SHOW_TOAST') {
        sendAsyncResponse(sendResponse, showToast(message.message, message.tone));
        return false;
      }

      if (action === 'HIDE_TOAST') {
        sendAsyncResponse(sendResponse, hideToast());
        return false;
      }

      if (action === 'CHECK_HISTORY') {
        checkHistory(message.urlKey || normalizeUrlKey(location.href))
          .then((record) => sendAsyncResponse(sendResponse, { ok: true, record }))
          .catch((error) => sendAsyncResponse(sendResponse, { ok: false, error: errorMessage(error) }));
        return true;
      }

      if (action === 'RECORD_HISTORY') {
        recordExportHistory(message.format || 'md')
          .then((result) => sendAsyncResponse(sendResponse, result))
          .catch((error) => sendAsyncResponse(sendResponse, { ok: false, error: errorMessage(error) }));
        return true;
      }

      if (action === 'SEND_TO_OBSIDIAN') {
        withExportLock(() => sendToObsidian(message.settings || {}))
          .then((result) => sendAsyncResponse(sendResponse, result))
          .catch((error) => sendAsyncResponse(sendResponse, { ok: false, error: errorMessage(error) }));
        return true;
      }

      if (action === 'EXPORT_SELECTION') {
        withExportLock(() => exportSelection(message.settings || {}))
          .then((result) => {
            if (result.ok) recordExportHistory('md').catch(() => {});
            sendAsyncResponse(sendResponse, result);
          })
          .catch((error) => sendAsyncResponse(sendResponse, { ok: false, error: errorMessage(error) }));
        return true;
      }

      if (action === 'PREPARE_LONG_PNG') {
        withExportLock(() => prepareLongScreenshot(message.settings || {}))
          .then((result) => sendAsyncResponse(sendResponse, result))
          .catch((error) => sendAsyncResponse(sendResponse, { ok: false, error: errorMessage(error) }));
        return true;
      }

      if (action === 'COPY_MARKDOWN') {
        const settings = message.settings || {};
        withExportLock(async () => {
          const result = await generateMarkdownText(settings);
          if (!result || result.ok !== true) return result;
          const markdown = String(result.markdown || '');
          // BUG-02：右键 / 快捷键场景由 content.js 真实写入剪贴板
          if (settings.writeClipboard === true) {
            let copied;
            try {
              copied = await copyTextToClipboard(markdown);
            } catch (error) {
              return { ok: false, error: errorMessage(error) };
            }
            if (!copied || copied.ok !== true) {
              return { ok: false, error: (copied && copied.error) || '写入剪贴板失败' };
            }
            recordExportHistory('md').catch(() => {});
            return { ok: true, markdown, charCount: markdown.length, copied: true };
          }
          recordExportHistory('md').catch(() => {});
          return result;
        })
          .then((result) => {
            // Popup 点击复制仍需完整 markdown（TC-17）；右键 / 快捷键场景额外带 copied:true
            sendAsyncResponse(sendResponse, result);
          })
          .catch((error) => sendAsyncResponse(sendResponse, { ok: false, error: errorMessage(error) }));
        return true;
      }

      if (action === 'EXPORT_HTML' || action === 'EXPORT_EPUB') {
        const task = action === 'EXPORT_HTML' ? exportHtml : exportEpub;
        const fmt = action === 'EXPORT_HTML' ? 'html' : 'epub';
        withExportLock(() => task(message.settings || {}))
          .then((result) => {
            if (result && result.ok) recordExportHistory(fmt).catch(() => {});
            const summary = Object.assign({}, result);
            delete summary.html;
            delete summary.epubBlob;
            sendAsyncResponse(sendResponse, summary);
          })
          .catch((error) => sendAsyncResponse(sendResponse, { ok: false, error: errorMessage(error) }));
        return true;
      }

      withExportLock(() => exportMarkdown(message.settings || {}))
        .then((result) => {
          // BUG-05：MD 导出成功后统一记录历史
          if (result && result.ok) recordExportHistory('md').catch(() => {});
          // 回传 markdown 可能很大，只回摘要
          const { markdown, ...summary } = result;
          sendAsyncResponse(sendResponse, Object.assign(summary, { preview: String(markdown || '').slice(0, 400) }));
        })
        .catch((error) => sendAsyncResponse(sendResponse, { ok: false, error: errorMessage(error) }));
      return true;
    });
  }

  function errorMessage(error) {
    if (!error) return '未知错误';
    return String(error.message || error);
  }

  /* ================================================================ */
  /* 测试钩子（仅供 tests/ 下的离线脚本使用，页面运行无副作用）          */
  /* ================================================================ */

  window.__WX_EXPORTER_INTERNALS__ = {
    sanitizeFilename,
    renderFilenameTemplate,
    buildObsidianUri,
    injectAiSummary,
    extractAlbumArticles,
    extractMetadata,
    extractContent,
    extractSelectionContent,
    preserveInlineSemanticStyles,
    convertMediaCardsToPlaceholders,
    isPictureMessagePage,
    extractPictureMessageContent,
    materializePictureExportRoot,
    extractComments,
    formatCommentsMarkdown,
    buildCommentsHtml,
    markStructuralHints,
    collectImages,
    applyImageSrc,
    resolveImageUrl,
    guessExtensionFromUrl,
    guessExtensionFromMime,
    createTurndownService,
    convertHtmlToMarkdown,
    postProcessMarkdown,
    buildFrontMatter,
    buildFencedCode,
    extractWechatCodeBlock,
    normalizeCodeText,
    dedentCode,
    decodeHtmlEntities,
    toIsoDate,
    getActiveSiteAdapter,
    isSupportedArticlePage,
    getArticleMainElement,
    getAdapterHideSelectors,
    buildPrintStyleSheet,
    injectPrintStyle,
    removePrintStyle,
    preloadImagesForPrint,
    preparePdfPrint,
    cleanupPdfPrint,
    exportMarkdown,
    generateMarkdownText,
    exportHtml,
    exportEpub,
    prepareExportAssets,
    downloadImages,
    maybeConvertWebp,
    exportPdf,
    prepareLongScreenshot,
    cleanupLongScreenshot,
    runPool,
    base64ToUint8,
    IMAGE_DIR,
    PRINT_STYLE_ID,
    SCREENSHOT_STYLE_ID,
    NOISE_SELECTORS
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = window.__WX_EXPORTER_INTERNALS__;
  }
})();
