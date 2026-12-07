/* adapters/sspai.js — 少数派文章适配器（零构建，SiteAdapter 契约） */
'use strict';
(function bootstrapSspaiAdapter(root) {
  const W = root.__WX_SHARED__ || (root.__WX_SHARED__ = {});
  const ADAPTERS = W.SITE_ADAPTERS || (W.SITE_ADAPTERS = {});
  const normalizeInlineText = function () { return W.normalizeInlineText.apply(null, arguments); };
  const decodeHtmlEntities = function () { return W.decodeHtmlEntities.apply(null, arguments); };
  const toIsoDate = function () { return W.toIsoDate.apply(null, arguments); };

  const extraNoiseSelectors = [
    '.article-footer', '.pay-reward', '.recommend-list', '.related-article',
    '.author-card', '.article-action', '.post-tag'
  ];
  const printHideSelectors = ['.article-footer', '.pay-reward', '.recommend-list', '.navbar'];

  function match(url) {
    return /^https?:\/\/(?:www\.)?sspai\.com\/post\//i.test(String(url || ''));
  }

  function isSupported(doc) {
    const d = doc || document;
    return !!(d && d.querySelector('.article-body .content'));
  }

  function extractMetadata(doc, href) {
    const d = doc || document;
    const pick = (sel) => { const el = d.querySelector(sel); return el ? normalizeInlineText(el.innerText || el.textContent) : ''; };
    const pickMeta = (sel) => { const el = d.querySelector(sel); return el ? normalizeInlineText(el.getAttribute('content')) : ''; };
    const title = pick('.article-header h1, h1') || normalizeInlineText(d.title) || '未命名文章';
    const author = pick('.author-info .name, .author-name') || '';
    const publishTime = pick('.article-meta time, time') || '';
    const banner = d.querySelector('.article-banner img');
    const rawCover = pickMeta('meta[property="og:image"]') || (banner && (banner.getAttribute('src') || banner.getAttribute('data-src'))) || '';
    return {
      title,
      account: author,
      author,
      publishTime,
      publishDate: toIsoDate(publishTime),
      sourceUrl: href || (typeof location !== 'undefined' ? location.href : ''),
      coverUrl: rawCover ? decodeHtmlEntities(rawCover) : '',
      description: pickMeta('meta[name="description"]') || '',
      site: 'sspai'
    };
  }

  function extractContentNode(doc, opts) {
    const d = doc || document;
    const source = d.querySelector('.article-body .content');
    if (!source) return null;
    const node = source.cloneNode(true);
    node.querySelectorAll('img[data-src], img[data-original]').forEach((img) => {
      const real = img.getAttribute('data-src') || img.getAttribute('data-original');
      if (real) img.setAttribute('src', decodeHtmlEntities(real));
    });
    extraNoiseSelectors.forEach((sel) => node.querySelectorAll(sel).forEach((el) => el.remove()));
    return node;
  }

  function extractComments(doc) {
    const d = doc || document;
    return Array.from(d.querySelectorAll('.comment-item, .comment')).map((item) => ({
      author: normalizeInlineText((item.querySelector('.name, .author') || {}).textContent || ''),
      content: normalizeInlineText((item.querySelector('.content, .comment-body') || {}).textContent || ''),
      likes: 0,
      replies: []
    }));
  }

  const adapter = {
    id: 'sspai', name: '少数派', match, isSupported, extractMetadata,
    extractContentNode, extractComments, extraNoiseSelectors, printHideSelectors
  };
  ADAPTERS.sspai = adapter;
  W.sspaiAdapter = adapter;
  if (typeof module !== 'undefined' && module.exports) module.exports = adapter;
})(typeof window !== 'undefined' ? window : globalThis);
