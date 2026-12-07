/* adapters/juejin.js — 掘金文章适配器（零构建，SiteAdapter 契约） */
'use strict';
(function bootstrapJuejinAdapter(root) {
  const W = root.__WX_SHARED__ || (root.__WX_SHARED__ = {});
  const ADAPTERS = W.SITE_ADAPTERS || (W.SITE_ADAPTERS = {});
  const normalizeInlineText = function () { return W.normalizeInlineText.apply(null, arguments); };
  const decodeHtmlEntities = function () { return W.decodeHtmlEntities.apply(null, arguments); };
  const toIsoDate = function () { return W.toIsoDate.apply(null, arguments); };

  const extraNoiseSelectors = [
    '.copy-code-btn', '.code-block-extension-header', '.article-suspended-panel',
    '.author-popover', '.sidebar-block', '.juejin-note-card'
  ];
  const printHideSelectors = ['.article-suspended-panel', '.sidebar-block', '.copy-code-btn', '.code-block-extension-header'];

  function match(url) {
    return /^https?:\/\/juejin\.cn\/post\//i.test(String(url || ''));
  }

  function isSupported(doc) {
    const d = doc || document;
    return !!(d && (d.querySelector('.markdown-body') || d.querySelector('#article-root')));
  }

  function extractMetadata(doc, href) {
    const d = doc || document;
    const pick = (sel) => { const el = d.querySelector(sel); return el ? normalizeInlineText(el.innerText || el.textContent) : ''; };
    const pickMeta = (sel) => { const el = d.querySelector(sel); return el ? normalizeInlineText(el.getAttribute('content')) : ''; };
    const title = pick('h1.article-title, .article-title, h1') || normalizeInlineText(d.title) || '未命名文章';
    const author = pick('.author-name, .authorInfo-name') || '';
    const publishTime = pick('.article-info .date, time') || '';
    return {
      title,
      account: author,
      author,
      publishTime,
      publishDate: toIsoDate(publishTime),
      sourceUrl: href || (typeof location !== 'undefined' ? location.href : ''),
      coverUrl: pickMeta('meta[property="og:image"]') || '',
      description: pickMeta('meta[name="description"]') || '',
      site: 'juejin'
    };
  }

  function extractContentNode(doc, opts) {
    const d = doc || document;
    const source = d.querySelector('.markdown-body') || d.querySelector('#article-root');
    if (!source) return null;
    const node = source.cloneNode(true);
    // 保留代码块语言标识：class="language-xx" → data-lang
    node.querySelectorAll('pre code[class], code[class*="language-"]').forEach((code) => {
      const m = /(?:^|\s)language-([A-Za-z0-9+#]+)/.exec(code.className || '');
      if (m) code.setAttribute('data-lang', m[1]);
    });
    node.querySelectorAll('img[data-src], img[data-original]').forEach((img) => {
      const real = img.getAttribute('data-src') || img.getAttribute('data-original');
      if (real) img.setAttribute('src', decodeHtmlEntities(real));
    });
    extraNoiseSelectors.forEach((sel) => node.querySelectorAll(sel).forEach((el) => el.remove()));
    return node;
  }

  function extractComments(doc) {
    const d = doc || document;
    return Array.from(d.querySelectorAll('.comment-item')).map((item) => ({
      author: normalizeInlineText((item.querySelector('.comment-item__username, .author-name') || {}).textContent || ''),
      content: normalizeInlineText((item.querySelector('.comment-item__content, .content') || {}).textContent || ''),
      likes: 0,
      replies: []
    }));
  }

  const adapter = {
    id: 'juejin', name: '掘金', match, isSupported, extractMetadata,
    extractContentNode, extractComments, extraNoiseSelectors, printHideSelectors
  };
  ADAPTERS.juejin = adapter;
  W.juejinAdapter = adapter;
  if (typeof module !== 'undefined' && module.exports) module.exports = adapter;
})(typeof window !== 'undefined' ? window : globalThis);
