/* adapters/csdn.js — CSDN 博客适配器（零构建，SiteAdapter 契约） */
'use strict';
(function bootstrapCsdnAdapter(root) {
  const W = root.__WX_SHARED__ || (root.__WX_SHARED__ = {});
  const ADAPTERS = W.SITE_ADAPTERS || (W.SITE_ADAPTERS = {});
  const normalizeInlineText = function () { return W.normalizeInlineText.apply(null, arguments); };
  const decodeHtmlEntities = function () { return W.decodeHtmlEntities.apply(null, arguments); };
  const toIsoDate = function () { return W.toIsoDate.apply(null, arguments); };

  const extraNoiseSelectors = [
    '.pre-numbering', '.hljs-button', '.blog-topic', '.article-copyright',
    '.follow-me', '.csdn-toolbar', '.article-copyright-box', '.comment-box'
  ];
  const printHideSelectors = ['.pre-numbering', '.hljs-button', '.csdn-toolbar', '.follow-me'];

  function match(url) {
    return /^https?:\/\/blog\.csdn\.net\/[^/]+\/article\/details\//i.test(String(url || ''));
  }

  function isSupported(doc) {
    const d = doc || document;
    return !!(d && d.querySelector('#content_views'));
  }

  function extractMetadata(doc, href) {
    const d = doc || document;
    const pick = (sel) => { const el = d.querySelector(sel); return el ? normalizeInlineText(el.innerText || el.textContent) : ''; };
    const pickMeta = (sel) => { const el = d.querySelector(sel); return el ? normalizeInlineText(el.getAttribute('content')) : ''; };
    const title = pick('#article_report h1, .blog-title, h1') || normalizeInlineText(d.title) || '未命名文章';
    const author = pick('.name, .user-info .name, #uid_name') || '';
    const publishTime = pick('.article_info .date, time') || '';
    return {
      title,
      account: author,
      author,
      publishTime,
      publishDate: toIsoDate(publishTime),
      sourceUrl: href || (typeof location !== 'undefined' ? location.href : ''),
      coverUrl: pickMeta('meta[property="og:image"]') || '',
      description: pickMeta('meta[name="description"]') || '',
      site: 'csdn'
    };
  }

  function extractContentNode(doc, opts) {
    const d = doc || document;
    const source = d.querySelector('#content_views');
    if (!source) return null;
    const node = source.cloneNode(true);
    // 代码块语言标识
    node.querySelectorAll('pre code').forEach((code) => {
      const cls = code.className || '';
      const m = /(?:^|\s)(?:language-)?([a-zA-Z0-9+#]+)/.exec(cls.replace(/\bhljs\b/g, '').trim());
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
    return Array.from(d.querySelectorAll('.comment_li, .comment-item')).map((item) => ({
      author: normalizeInlineText((item.querySelector('.comment_name, .name') || {}).textContent || ''),
      content: normalizeInlineText((item.querySelector('.comment_content, .content') || {}).textContent || ''),
      likes: 0,
      replies: []
    }));
  }

  const adapter = {
    id: 'csdn', name: 'CSDN', match, isSupported, extractMetadata,
    extractContentNode, extractComments, extraNoiseSelectors, printHideSelectors
  };
  ADAPTERS.csdn = adapter;
  W.csdnAdapter = adapter;
  if (typeof module !== 'undefined' && module.exports) module.exports = adapter;
})(typeof window !== 'undefined' ? window : globalThis);
