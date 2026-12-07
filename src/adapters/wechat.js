/* adapters/wechat.js — 微信公众号文章/图片消息/评论提取适配器（零构建） */
'use strict';
(function bootstrapModule(root) {
  const W = root.__WX_SHARED__ || (root.__WX_SHARED__ = {});
  const { PRINT_STYLE_ID, SCREENSHOT_STYLE_ID, PICTURE_EXPORT_ROOT_ID, IMAGE_DIR, IMAGE_CONCURRENCY, IMAGE_TIMEOUT_MS, IMAGE_BATCH_SIZE, PDF_IMAGE_TIMEOUT_MS, MAX_FILENAME_LENGTH, MIME_EXT_MAP, NOISE_SELECTORS } = W;
  const decodeHtmlEntities = function () { return W.decodeHtmlEntities.apply(null, arguments); };
  const normalizeInlineText = function () { return W.normalizeInlineText.apply(null, arguments); };
  const toIsoDate = function () { return W.toIsoDate.apply(null, arguments); };
  const isPlaceholderImage = function () { return W.isPlaceholderImage.apply(null, arguments); };
  const normalizeUrl = function () { return W.normalizeUrl.apply(null, arguments); };
  const resolveImageUrl = function () { return W.resolveImageUrl.apply(null, arguments); };
  const extractContent = function () { return W.extractContent.apply(null, arguments); };
  function extractPictureListScriptBlock(doc) {
    const d = doc || document;
    const scripts = Array.from(d.querySelectorAll('script'));
    for (const script of scripts) {
      const text = script.textContent || '';
      const match = text.match(/picture_page_info_list\s*=\s*(\[[\s\S]*?\])(?:\s*[;,\n]|$)/);
      if (match && /["']cdn_url["']\s*:/.test(match[1])) {
        return match[1];
      }
    }
    return '';
  }

  function hasRegularArticleContent(doc) {
    const d = doc || document;
    const content = d.querySelector('#js_content, .rich_media_content');
    if (!content) return false;
    if (content.querySelector('.share_media_swiper, .swiper_item img')) return false;
    const hasText = normalizeInlineText(content.textContent || '').length > 0;
    const hasMedia = !!content.querySelector('img, table, pre, code, [data-formula], [data-latex]');
    return hasText || hasMedia;
  }

  function isPictureMessagePage(doc) {
    const d = doc || document;
    if (d.querySelector('#js_image_content, .share_media_swiper, .swiper_item img')) return true;
    // 普通公众号图文页的模板脚本也常含 `picture_page_info_list`（空数组或通用代码）；
    // 只有当页面不存在常规图文正文且脚本中存在非空 picture_page_info_list 时，才判定为纯脚本图片消息。
    if (hasRegularArticleContent(d)) return false;
    return !!extractPictureListScriptBlock(d);
  }

  /** 标准化图片消息为“轮播图 + 短文”，继续复用普通文章导出管线。 */

  function extractPictureMessageContent(doc) {
    const d = doc || document;
    const virtual = d.createElement('div');
    virtual.setAttribute('data-wx-picture-message', '1');
    const urls = [];
    const addUrl = (raw) => {
      let value = decodeHtmlEntities(String(raw || '').trim()).replace(/\\\//g, '/');
      value = normalizeUrl(value);
      if (!value || isPlaceholderImage(value) || urls.includes(value)) return;
      urls.push(value);
    };

    d.querySelectorAll('.swiper_item img, .share_media_swiper img, #img_list img').forEach((img) => {
      addUrl(img.getAttribute('data-src') || img.getAttribute('src'));
    });
    if (!urls.length) {
      const block = extractPictureListScriptBlock(d);
      const pattern = /["']cdn_url["']\s*:\s*["']([^"']+)["']/g;
      let match;
      while ((match = pattern.exec(block))) addUrl(match[1]);
    }

    urls.forEach((url) => {
      const paragraph = d.createElement('p');
      paragraph.setAttribute('data-wx-picture', '1');
      const image = d.createElement('img');
      image.setAttribute('data-src', url);
      paragraph.appendChild(image);
      virtual.appendChild(paragraph);
    });

    const textRoot = d.querySelector('#js_content') || d.querySelector('.share_notice') || d.querySelector('.js_share_content');
    if (textRoot) {
      const textClone = textRoot.cloneNode(true);
      textClone.querySelectorAll('.swiper_item, .share_media_swiper, #img_list').forEach((el) => el.remove());
      while (textClone.firstChild) virtual.appendChild(textClone.firstChild);
    }

    // 常规正文已带轮播时只保留标准化节点，避免重复导出同一 URL。
    const seen = new Set();
    Array.from(virtual.querySelectorAll('img')).forEach((img) => {
      const url = resolveImageUrl(img);
      if (!url || seen.has(url)) img.remove();
      else seen.add(url);
    });
    return virtual;
  }


  function extractMetadata(doc, href) {
    const d = doc || document;
    const pick = (selector) => {
      const el = d.querySelector(selector);
      return el ? normalizeInlineText(el.innerText || el.textContent) : '';
    };
    const pickMeta = (selector) => {
      const el = d.querySelector(selector);
      return el ? normalizeInlineText(el.getAttribute('content')) : '';
    };
    const scripts = Array.from(d.querySelectorAll('script')).map((el) => el.textContent || '').join('\n');
    const matchScript = (name) => {
      const match = scripts.match(new RegExp('var\\s+' + name + '\\s*=\\s*["\\\']([^"\\\']+)["\\\']'));
      return match ? decodeHtmlEntities(match[1]) : '';
    };

    const title = pick('#activity-name') || normalizeInlineText(d.title) || '未命名文章';

    // 公众号名称：优先 #js_name，兜底 .profile_nickname / #js_profile_qrcode .profile_nickname
    const account = pick('#js_name') ||
      pick('.profile_nickname') ||
      pick('#js_name_wrapper') ||
      '';

    // 作者：微信会输出多个 .rich_media_meta_text（作者 / 日期），第一个通常是作者
    const author = pick('.rich_media_meta_text') || pick('#js_author_name') || '';

    const publishTime = pick('#publish_time') || pick('.rich_media_meta.rich_media_meta_text') || '';
    const rawCover = pickMeta('meta[property="og:image"]') ||
      pickMeta('meta[name="twitter:image"]') ||
      matchScript('msg_cdn_url');
    const coverUrl = rawCover && !isPlaceholderImage(rawCover) ? normalizeUrl(rawCover) : '';
    const description = pickMeta('meta[property="og:description"]') ||
      pickMeta('meta[name="description"]') ||
      normalizeInlineText(matchScript('msg_desc'));

    return {
      title,
      account,
      author,
      publishTime,
      publishDate: toIsoDate(publishTime),
      sourceUrl: href || window.location.href,
      coverUrl,
      description
    };
  }

  /**
   * 从 `2026-11-22 08:30` / `2026年11月22日` 里抽 ISO 日期
   * @param {string} text
   * @returns {string}
   */

  function materializePictureExportRoot(includeMetadata) {
    const existing = document.getElementById(PICTURE_EXPORT_ROOT_ID);
    if (existing) existing.remove();
    const root = extractContent(document, { keepMediaPlaceholders: true });
    root.id = PICTURE_EXPORT_ROOT_ID;
    if (includeMetadata) {
      const meta = extractMetadata();
      const header = document.createElement('header');
      const title = document.createElement('h1');
      title.textContent = meta.title;
      header.appendChild(title);
      const detail = normalizeInlineText([meta.account, meta.author, meta.publishDate].filter(Boolean).join(' · '));
      if (detail) {
        const paragraph = document.createElement('p');
        paragraph.textContent = detail;
        header.appendChild(paragraph);
      }
      root.insertBefore(header, root.firstChild);
    }
    (document.body || document.documentElement).appendChild(root);
    return root;
  }

  /**
   * 在清除 class 之前，把规则要用的结构信息固化成 data-wx-* 属性
   * @param {Element} root
   */

  function extractComments(doc) {
    const d = doc || document;
    return Array.from(d.querySelectorAll('#js_cmt_list .discuss_item, .discuss_list .discuss_item')).map((item) => {
      const pick = (selectors) => {
        const el = item.querySelector(selectors);
        return el ? normalizeInlineText(el.textContent) : '';
      };
      const replies = Array.from(item.querySelectorAll('.reply_result, .discuss_extra_info')).map((reply) => {
        const authorNode = reply.querySelector('.nickname, .discuss_nick_name, .reply_nickname');
        const contentNode = reply.querySelector('.discuss_message_content, .reply_content');
        return {
          author: normalizeInlineText(authorNode && authorNode.textContent) || '作者',
          content: normalizeInlineText(contentNode ? contentNode.textContent : reply.textContent)
        };
      }).filter((reply) => reply.content);
      const likes = Number.parseInt(pick('.praise_num').replace(/[^\d]/g, ''), 10);
      return {
        author: pick('.nickname, .discuss_nick_name') || '微信用户',
        likes: Number.isFinite(likes) ? likes : 0,
        content: pick('.discuss_message_content'),
        replies
      };
    }).filter((comment) => comment.content);
  }


  function formatCommentsMarkdown(comments) {
    if (!Array.isArray(comments) || !comments.length) return '';
    const lines = ['---', '', '## 精选评论', ''];
    comments.forEach((comment) => {
      lines.push('> **' + comment.author + '**（👍 ' + comment.likes + '）');
      lines.push('> ' + comment.content);
      if (comment.replies.length) lines.push('>');
      comment.replies.forEach((reply, index) => {
        lines.push('> **' + (reply.author || '作者') + '回复**：' + reply.content);
        if (index < comment.replies.length - 1) lines.push('>');
      });
      lines.push('');
    });
    return lines.join('\n').replace(/\n+$/, '') + '\n';
  }


  function buildCommentsHtml(comments) {
    if (!Array.isArray(comments) || !comments.length) return '';
    const section = document.createElement('section');
    section.setAttribute('class', 'wx-comments');
    const heading = document.createElement('h2');
    heading.textContent = '精选评论';
    section.appendChild(heading);
    comments.forEach((comment) => {
      const article = document.createElement('article');
      article.setAttribute('class', 'wx-comment');
      const author = document.createElement('h3');
      author.textContent = comment.author + '（👍 ' + comment.likes + '）';
      const content = document.createElement('p');
      content.textContent = comment.content;
      article.appendChild(author);
      article.appendChild(content);
      comment.replies.forEach((reply) => {
        const blockquote = document.createElement('blockquote');
        blockquote.setAttribute('class', 'wx-comment-reply');
        blockquote.textContent = (reply.author || '作者') + '回复：' + reply.content;
        article.appendChild(blockquote);
      });
      section.appendChild(article);
    });
    return section.outerHTML;
  }

  /**
   * 识别公众号合集/话题页并提取文章列表（plan 4.5.2 / TC-33）。
   * 支持两类来源：
   *   1. 文章底部 #js_tags 中的 mp.appmsgalbum 链接；
   *   2. 合集列表页 .album__list-item（data-link + data-title）。
   * @param {Document} [doc]
   * @returns {{isAlbumPage:boolean, articles:Array<{title:string,url:string}>}}
   */
  function extractAlbumArticles(doc) {
    const d = doc || document;
    const articles = [];
    const seen = new Set();
    const add = (rawTitle, rawUrl) => {
      const title = decodeHtmlEntities(String(rawTitle || '').replace(/\s+/g, ' ').trim());
      let url = decodeHtmlEntities(String(rawUrl || '').trim()).replace(/\\\//g, '/');
      url = normalizeUrl(url);
      if (!url) return;
      // 归一化去重键：去 hash 与微信追踪参数，避免同一篇重复入列
      let key = url.split('#')[0];
      try {
        const parsed = new URL(url);
        ['chksm', 'scene', 'from', 'isappinstalled', 'poc_token'].forEach((p) => parsed.searchParams.delete(p));
        key = parsed.origin + parsed.pathname + parsed.search;
      } catch (_) { /* 相对地址回退到去 hash 的原始串 */ }
      if (seen.has(key)) return;
      seen.add(key);
      articles.push({ title: title || '未命名文章', url });
    };

    // 合集列表页：.album__list-item 上的 data-link / data-title，也兼容内部 <a>
    d.querySelectorAll('.album__list-item').forEach((item) => {
      const anchor = item.tagName && String(item.tagName).toLowerCase() === 'a' ? item : item.querySelector('a[href]');
      const link = item.getAttribute('data-link') || (anchor && anchor.getAttribute('href'));
      const title = item.getAttribute('data-title') ||
        (item.querySelector('.album__list-item__title, .album__list-item h3, h3') || {}).textContent ||
        (anchor && anchor.textContent);
      add(title, link);
    });

    // 文章底部 #js_tags 里的合集链接
    d.querySelectorAll('#js_tags a[href], a[href*="appmsgalbum"]').forEach((anchor) => {
      const href = anchor.getAttribute('href') || '';
      if (!/appmsgalbum/.test(href)) return;
      add(anchor.textContent, href);
    });

    const isAlbumPage = articles.length > 0 || !!d.querySelector('.album__list-item, [data-link*="appmsgalbum"]');
    return { isAlbumPage, articles };
  }

  Object.assign(W, { isPictureMessagePage, extractPictureMessageContent, extractMetadata, materializePictureExportRoot, extractComments, formatCommentsMarkdown, buildCommentsHtml, extractAlbumArticles });
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { isPictureMessagePage, extractPictureMessageContent, extractMetadata, materializePictureExportRoot, extractComments, formatCommentsMarkdown, buildCommentsHtml, extractAlbumArticles };
  }
})((typeof window !== 'undefined' ? window : globalThis));