/* adapters/zhihu.js — 知乎专栏 / 回答适配器（零构建，SiteAdapter 契约） */
'use strict';
(function bootstrapZhihuAdapter(root) {
  const W = root.__WX_SHARED__ || (root.__WX_SHARED__ = {});
  const ADAPTERS = W.SITE_ADAPTERS || (W.SITE_ADAPTERS = {});
  const normalizeInlineText = function () { return W.normalizeInlineText.apply(null, arguments); };
  const decodeHtmlEntities = function () { return W.decodeHtmlEntities.apply(null, arguments); };
  const toIsoDate = function () { return W.toIsoDate.apply(null, arguments); };

  const extraNoiseSelectors = [
    '.ContentItem-actions', '.Post-Subactions', '.VoteButton',
    '.RichContent-inner .view-more', '.CommentArea', '.QuestionAnswer-content .view-more'
  ];
  const printHideSelectors = ['.TopstorySideBar', '.ContentItem-actions', '.Post-Subactions', '.CornerButtons'];

  function match(url) {
    return /^https?:\/\/(?:zhuanlan\.zhihu\.com\/p\/|www\.zhihu\.com\/question\/[^/]+\/answer\/)/i.test(String(url || ''));
  }

  function isSupported(doc) {
    const d = doc || document;
    return !!(d && (d.querySelector('.Post-RichTextContainer') || d.querySelector('.RichContent-inner')));
  }

  function extractMetadata(doc, href) {
    const d = doc || document;
    const pick = (sel) => { const el = d.querySelector(sel); return el ? normalizeInlineText(el.innerText || el.textContent) : ''; };
    const pickMeta = (sel) => { const el = d.querySelector(sel); return el ? normalizeInlineText(el.getAttribute('content')) : ''; };
    const title = pick('.Post-title .Post-Title, h1.Post-Title, .QuestionHeader-title, h1') || normalizeInlineText(d.title) || '未命名文章';
    const author = pick('.AuthorInfo-name, .UserLink-link, .author') || '';
    const publishTime = pick('.ContentItem-time, .Post-time, time') || '';
    const rawCover = pickMeta('meta[property="og:image"]');
    return {
      title,
      account: author,
      author,
      publishTime,
      publishDate: toIsoDate(publishTime),
      sourceUrl: href || (typeof location !== 'undefined' ? location.href : ''),
      coverUrl: rawCover || '',
      description: pickMeta('meta[name="description"]') || pickMeta('meta[property="og:description"]') || '',
      site: 'zhihu'
    };
  }

  /** 返回待清洗的正文节点（克隆），并完成站点专属修复。 */
  function extractContentNode(doc, opts) {
    const d = doc || document;
    const source = d.querySelector('.Post-RichTextContainer') || d.querySelector('.RichContent-inner');
    if (!source) return null;
    const node = source.cloneNode(true);
    // 懒加载图片：data-actualsrc / data-original 回写 src
    node.querySelectorAll('img').forEach((img) => {
      const real = img.getAttribute('data-actualsrc') || img.getAttribute('data-original');
      if (real) img.setAttribute('src', decodeHtmlEntities(real));
    });
    // 行内公式：data-tex → 标准 LaTeX 文本
    node.querySelectorAll('span.ztext-math[data-tex]').forEach((el) => {
      const tex = el.getAttribute('data-tex') || '';
      el.textContent = '$$' + tex + '$$';
      el.setAttribute('data-wx-formula', '1');
    });
    extraNoiseSelectors.forEach((sel) => node.querySelectorAll(sel).forEach((el) => el.remove()));
    return node;
  }

  function extractComments(doc) {
    const d = doc || document;
    return Array.from(d.querySelectorAll('.CommentItem')).map((item) => {
      const author = normalizeInlineText((item.querySelector('.CommentItem-nickname, .UserLink-link') || {}).textContent || '');
      const content = normalizeInlineText((item.querySelector('.CommentItem-content, .RichText') || {}).textContent || '');
      return { author, content, likes: 0, replies: [] };
    });
  }

  const adapter = {
    id: 'zhihu', name: '知乎', match, isSupported, extractMetadata,
    extractContentNode, extractComments, extraNoiseSelectors, printHideSelectors
  };
  ADAPTERS.zhihu = adapter;
  W.zhihuAdapter = adapter;
  if (typeof module !== 'undefined' && module.exports) module.exports = adapter;
})(typeof window !== 'undefined' ? window : globalThis);
