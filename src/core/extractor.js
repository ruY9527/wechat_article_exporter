/* core/extractor.js — 通用正文清洗管线（语义样式/噪声/表格/代码块）（零构建） */
'use strict';
(function bootstrapModule(root) {
  const W = root.__WX_SHARED__ || (root.__WX_SHARED__ = {});
  const { PRINT_STYLE_ID, SCREENSHOT_STYLE_ID, PICTURE_EXPORT_ROOT_ID, IMAGE_DIR, IMAGE_CONCURRENCY, IMAGE_TIMEOUT_MS, IMAGE_BATCH_SIZE, PDF_IMAGE_TIMEOUT_MS, MAX_FILENAME_LENGTH, MIME_EXT_MAP, NOISE_SELECTORS } = W;
  const decodeHtmlEntities = function () { return W.decodeHtmlEntities.apply(null, arguments); };
  const normalizeInlineText = function () { return W.normalizeInlineText.apply(null, arguments); };
  const pruneHiddenNodes = function () { return W.pruneHiddenNodes.apply(null, arguments); };
  const isEffectivelyEmpty = function () { return W.isEffectivelyEmpty.apply(null, arguments); };
  const normalizeUrl = function () { return W.normalizeUrl.apply(null, arguments); };
  const isPictureMessagePage = function () { return W.isPictureMessagePage.apply(null, arguments); };
  const extractPictureMessageContent = function () { return W.extractPictureMessageContent.apply(null, arguments); };
  function preserveInlineSemanticStyles(root) {
    const nodes = Array.from(root.querySelectorAll('span, p, section, font, b, i, s, strike'));
    const protectedSelector = '[data-wx-code], [data-formula], [data-latex], h1, h2, h3, h4, h5, h6';

    const declarationsFor = (el) => {
      const declarations = Object.create(null);
      String(el.getAttribute('style') || '').toLowerCase().replace(/\s+/g, '').split(';').forEach((part) => {
        const colon = part.indexOf(':');
        if (colon <= 0) return;
        declarations[part.slice(0, colon)] = part.slice(colon + 1);
      });
      return declarations;
    };
    const wrapChildren = (el, tagName) => {
      if (!el.childNodes.length) return;
      const wrapper = el.ownerDocument.createElement(tagName);
      while (el.firstChild) wrapper.appendChild(el.firstChild);
      el.appendChild(wrapper);
    };
    const hasHighlightColor = (value) => {
      const color = String(value || '').trim().replace(/!important$/, '');
      if (!color || /url\(/.test(color)) return false;
      if (/^(?:transparent|none|inherit|initial|unset|#fff(?:fff)?|white)$/.test(color)) return false;
      const rgb = color.match(/^rgba?\(([^)]+)\)$/);
      if (rgb) {
        const components = rgb[1].split(/[,/]/).map((part) => part.trim()).filter(Boolean);
        if (components.length >= 3 && components.slice(0, 3).every((part) => Number(part) === 255)) return false;
        if (components.length >= 4) {
          const alpha = components[3].endsWith('%') ? Number.parseFloat(components[3]) / 100 : Number(components[3]);
          if (Number.isFinite(alpha) && alpha === 0) return false;
        }
      }
      return true;
    };

    nodes.forEach((el) => {
      if (el.closest(protectedSelector)) return;
      const style = declarationsFor(el);
      const weight = style['font-weight'] || '';
      const numericWeight = Number.parseInt(weight, 10);
      const bold = /^(?:bold|bolder)$/.test(weight) || (Number.isFinite(numericWeight) && numericWeight >= 600);
      const italic = /^(?:italic|oblique)$/.test(style['font-style'] || '');
      const decoration = (style['text-decoration'] || '') + ';' + (style['text-decoration-line'] || '');
      const strike = decoration.includes('line-through');
      const background = style['background-color'] || style.background || '';

      if (bold && !el.closest('strong, b')) wrapChildren(el, 'strong');
      if (italic && !el.closest('em, i')) wrapChildren(el, 'em');
      if (strike && !el.closest('del, s, strike')) wrapChildren(el, 'del');
      if (hasHighlightColor(background) && !el.closest('mark')) wrapChildren(el, 'mark');
    });
  }

  /** 将微信富媒体节点转换为后续清洗不会误删的语义占位块。 */

  function convertMediaCardsToPlaceholders(root) {
    const selector = [
      'mpvoice', 'mpaudio', 'qqmusic', '.article_wx_music',
      'video', 'iframe.video_iframe', '.js_tx_video_container',
      'mp-common-profile', '.mp_profile_iframe', '.mp_profile_iframe_wrp',
      '.appmsg_card_context', 'mp-common-mpaudio',
      'a.appmsg_card[href]', '.appmsg_card[href]'
    ].join(', ');
    const candidates = Array.from(root.querySelectorAll(selector));
    const claimed = new Set();

    const replaceWithPlaceholder = (el, build) => {
      const doc = el.ownerDocument;
      const blockquote = doc.createElement('blockquote');
      blockquote.setAttribute('data-wx-placeholder', '1');
      const paragraph = doc.createElement('p');
      build(paragraph, doc);
      blockquote.appendChild(paragraph);
      el.parentNode.replaceChild(blockquote, el);
    };
    const text = (el, selectors) => {
      for (const query of selectors) {
        const target = el.matches(query) ? el : el.querySelector(query);
        const value = target && normalizeInlineText(target.textContent);
        if (value) return value;
      }
      return '';
    };

    candidates.forEach((el) => {
      if (!el.parentNode) return;
      for (let parent = el.parentElement; parent && parent !== root; parent = parent.parentElement) {
        if (claimed.has(parent)) return;
      }
      claimed.add(el);

      if (el.matches('mpvoice, mpaudio, qqmusic, .article_wx_music')) {
        const title = normalizeInlineText(el.getAttribute('name') || el.getAttribute('title')) ||
          text(el, ['.audio_card_title']) || '微信音频';
        const milliseconds = Number(el.getAttribute('play_length') || 0);
        let duration = '';
        if (Number.isFinite(milliseconds) && milliseconds > 0) {
          const seconds = Math.floor(milliseconds / 1000);
          duration = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
        }
        replaceWithPlaceholder(el, (p) => {
          p.textContent = '[音频] ' + title + (duration ? '（' + duration + '）' : '');
        });
        return;
      }

      if (el.matches('video, iframe.video_iframe, .js_tx_video_container')) {
        const link = normalizeUrl(el.getAttribute('data-src') || el.getAttribute('src') || '');
        const title = normalizeInlineText(el.getAttribute('title') || el.getAttribute('data-title')) || '微信视频';
        replaceWithPlaceholder(el, (p, doc) => {
          p.appendChild(doc.createTextNode('[视频] '));
          if (/^https?:\/\//i.test(link)) {
            const anchor = doc.createElement('a');
            anchor.setAttribute('href', link);
            anchor.textContent = title;
            p.appendChild(anchor);
          } else {
            p.appendChild(doc.createTextNode(title));
          }
        });
        return;
      }

      if (el.matches('mp-common-profile, .mp_profile_iframe, .mp_profile_iframe_wrp')) {
        const name = normalizeInlineText(el.getAttribute('data-nickname')) || text(el, ['.profile_nickname']) || '微信公众号';
        const description = normalizeInlineText(el.getAttribute('data-desc')) || text(el, ['.profile_meta_value']);
        replaceWithPlaceholder(el, (p) => {
          p.textContent = '[公众号名片] ' + name + (description ? '：' + description : '');
        });
        return;
      }

      const anchor = el.matches('a[href]') ? el : el.querySelector('a[href]');
      const href = anchor ? normalizeUrl(anchor.getAttribute('href') || '') : '';
      const title = text(el, ['.appmsg_card_title']) ||
        normalizeInlineText(anchor && anchor.textContent) || normalizeInlineText(el.textContent) || '引用文章';
      replaceWithPlaceholder(el, (p, doc) => {
        p.appendChild(doc.createTextNode('[引用文章] '));
        if (href) {
          const link = doc.createElement('a');
          link.setAttribute('href', href);
          link.textContent = title;
          p.appendChild(link);
        } else {
          p.appendChild(doc.createTextNode(title));
        }
      });
    });
  }


  function markStructuralHints(root) {
    // 代码块
    root.querySelectorAll('.code-snippet__fix').forEach((el) => {
      el.setAttribute('data-wx-code', '1');
      const pre = el.querySelector('pre');
      const lang = (pre && pre.getAttribute('data-lang')) || el.getAttribute('data-lang') || '';
      if (lang) el.setAttribute('data-wx-lang', String(lang).trim());
    });
    root.querySelectorAll('pre[data-lang]').forEach((el) => {
      if (el.closest('[data-wx-code]')) return;
      el.setAttribute('data-wx-code', '1');
      el.setAttribute('data-wx-lang', String(el.getAttribute('data-lang') || '').trim());
    });

    // 公式：块级 / 行内
    root.querySelectorAll('[data-formula], [data-latex]').forEach((el) => {
      const cls = (el.getAttribute('class') || '').toLowerCase();
      const display = (el.getAttribute('display') || '').toLowerCase();
      const explicit = (el.getAttribute('data-formula-display') || '').toLowerCase();
      const isBlock = explicit === 'block' || explicit === 'true' ||
        display === 'block' || display === 'true' ||
        /\b(?:block|display|math-display)\b/.test(cls);
      if (isBlock) el.setAttribute('data-wx-formula-display', 'block');

      // 微信常见 `<p data-formula="...">` 内部没有任何文本（公式由 SVG 渲染）。
      // Turndown 会把 textContent 为空且无 void 子节点的元素判为 blank，
      // 在自定义规则之前就直接返回空串，块级公式会整段丢失。
      // 这里补一个不可见的文本占位，让节点不再是 blank；输出内容仍由公式规则决定。
      if (normalizeInlineText(el.textContent) === '' && !el.querySelector('img, svg, span')) {
        const latex = decodeHtmlEntities(el.getAttribute('data-formula') || el.getAttribute('data-latex') || '');
        if (latex) el.textContent = latex;
      }
    });
  }

  /**
   * 微信编辑器常用 <td> 写表头，GFM 需要首行全部为 <th>。
   * 这里把「首行且全为 td」的行提升为 th，避免表格被 keep 成原始 HTML。
   * @param {Element} root
   */

  function promoteTableHeaders(root) {
    root.querySelectorAll('table').forEach((table) => {
      const firstRow = table.querySelector('tr');
      if (!firstRow) return;
      const cells = Array.from(firstRow.children).filter((el) => el.tagName === 'TD' || el.tagName === 'TH');
      if (!cells.length) return;
      if (cells.some((el) => el.tagName === 'TH')) return; // 已有表头
      const doc = firstRow.ownerDocument;
      cells.forEach((td) => {
        const th = doc.createElement('th');
        Array.from(td.attributes).forEach((attr) => th.setAttribute(attr.name, attr.value));
        while (td.firstChild) th.appendChild(td.firstChild);
        td.parentNode.replaceChild(th, td);
      });
    });
  }

  /* ================================================================ */
  /* 4.2 图片处理                                                      */
  /* ================================================================ */
  /**
   * 判断是否占位图（data:image/svg+xml、1x1 gif 等）
   * @param {string} url
   * @returns {boolean}
   */

  function extractContent(doc, options) {
    const d = doc || document;
    const opts = options || {};
    const pictureMessage = isPictureMessagePage(d);
    // BUG-01：无 opts.root 时优先委派给命中的非微信站点适配器。
    let adapter = null;
    let extraNoiseSelectors = [];
    if (!opts.root && !pictureMessage) {
      const registry = W.SITE_ADAPTER_REGISTRY;
      const href = (typeof location !== 'undefined' && location.href) || d.location && d.location.href || '';
      if (registry && typeof registry.resolveAdapter === 'function' && href) {
        try {
          const resolved = registry.resolveAdapter(href);
          if (resolved && resolved.id !== 'wechat') adapter = resolved;
        } catch (_) { adapter = null; }
      }
    }
    let raw = null;
    if (opts.root) {
      raw = opts.root;
    } else if (adapter && typeof adapter.extractContentNode === 'function') {
      try { raw = adapter.extractContentNode(d, opts); } catch (_) { raw = null; }
    } else if (pictureMessage) {
      raw = extractPictureMessageContent(d);
    } else {
      raw = d.querySelector('#js_content') || d.querySelector('.rich_media_content');
    }
    if (!raw) {
      throw new Error('未找到文章正文容器，请确认当前页面是文章详情页');
    }
    if (adapter && Array.isArray(adapter.extraNoiseSelectors)) extraNoiseSelectors = adapter.extraNoiseSelectors;

    let clone = raw.cloneNode(true);

    // 1) 在噪声清理前把可保留的富媒体转换为语义占位块
    if (opts.keepMediaPlaceholders !== false) convertMediaCardsToPlaceholders(clone);

    // 2) 移除噪声节点
    NOISE_SELECTORS.forEach((selector) => {
      clone.querySelectorAll(selector).forEach((el) => el.parentNode && el.parentNode.removeChild(el));
    });
    // 2b) 站点适配器追加的噪声选择器
    extraNoiseSelectors.forEach((selector) => {
      try {
        clone.querySelectorAll(selector).forEach((el) => el.parentNode && el.parentNode.removeChild(el));
      } catch (_) { /* 无效选择器忽略 */ }
    });

    // 3) 移除隐藏节点（保留公式容器）
    pruneHiddenNodes(clone);

    // 3) 移除注释节点
    const commentWalker = d.createTreeWalker(clone, NodeFilter.SHOW_COMMENT, null);
    const comments = [];
    while (commentWalker.nextNode()) comments.push(commentWalker.currentNode);
    comments.forEach((node) => node.parentNode && node.parentNode.removeChild(node));

    // 4) 在清理 class 之前，把后续规则需要的结构信息转成稳定属性
    //    （class 会被统一清除；不预先标记，Turndown 规则将无法识别微信代码块 / 公式块级属性）
    markStructuralHints(clone);

    // 5) 在内联样式被清除前保留粗体、斜体、删除线与高亮语义
    preserveInlineSemanticStyles(clone);

    // 6) 表格补表头：GFM 只支持「表头 + 数据行」，
    //    微信编辑器常用 <td> 直接写第一行表头，这里把首行提升为 <th>
    promoteTableHeaders(clone);

    // 6) 清掉微信遗留的排版属性与主动内容，保证离线 HTML/EPUB 为静态文档
    clone.querySelectorAll('*').forEach((el) => {
      Array.from(el.attributes).forEach((attribute) => {
        const name = attribute.name.toLowerCase();
        if (/^on/.test(name) || name === 'srcdoc') {
          el.removeAttribute(attribute.name);
          return;
        }
        if (!['href', 'src', 'xlink:href', 'formaction'].includes(name)) return;
        const value = decodeHtmlEntities(attribute.value).replace(/[\u0000-\u0020]/g, '').toLowerCase();
        if (/^(?:javascript|vbscript):/.test(value) ||
            (value.startsWith('data:') && !/^data:image\/(?:png|gif|jpe?g|webp);base64,/.test(value))) {
          el.removeAttribute(attribute.name);
        }
      });
      el.removeAttribute('style');
      el.removeAttribute('class');
      el.removeAttribute('data-style');
      el.removeAttribute('data-role');
      el.removeAttribute('data-tools');
      el.removeAttribute('data-pm-slice');
      el.removeAttribute('data-type');
      el.removeAttribute('width');
      el.removeAttribute('height');
    });
    // 说明：data-formula / data-latex / data-wx-* 一律保留，
    //       它们是代码块与公式规则的唯一识别依据。

    // 6) 移除空 section / p（微信编辑器大量空段落）
    Array.from(clone.querySelectorAll('section, p, div'))
      .reverse()
      .forEach((el) => {
        if (isEffectivelyEmpty(el)) el.parentNode && el.parentNode.removeChild(el);
      });

    return clone;
  }

  /**
   * 局部选区剪藏（plan 4.3.2 / TC-25）
   * 读取当前 Selection，cloneContents() 放入临时容器后复用 extractContent 清洗管线。
   * @param {Document} doc
   * @param {{includeSource?:boolean,title?:string,url?:string}} [options]
   * @returns {Element} 清洗后的临时正文容器
   */
  function extractSelectionContent(doc, options) {
    const d = doc || document;
    const opts = options || {};
    const selection = (typeof d.defaultView !== 'undefined' && d.defaultView.getSelection)
      ? d.defaultView.getSelection()
      : (typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null);
    if (!selection || selection.isCollapsed || typeof selection.getRangeAt !== 'function' || selection.rangeCount === 0) {
      throw new Error('请先在页面中选中要导出的内容');
    }
    const range = selection.getRangeAt(0);
    const fragment = range.cloneContents();
    const holder = d.createElement('div');
    holder.appendChild(fragment);
    if (!normalizeInlineText(holder.textContent || '').trim()) {
      throw new Error('请先在页面中选中要导出的内容');
    }
    const cleaned = extractContent(d, { root: holder, keepMediaPlaceholders: opts.keepMediaPlaceholders });
    if (opts.includeSource && opts.title) {
      const note = d.createElement('p');
      note.setAttribute('data-wx-selection-source', '1');
      note.textContent = '摘自：' + opts.title + (opts.url ? ' (' + opts.url + ')' : '');
      cleaned.insertBefore(note, cleaned.firstChild);
    }
    return cleaned;
  }

  /** 将图片消息物化为线性临时正文，供 PDF/长图复用统一解析结果。 */
  Object.assign(W, { preserveInlineSemanticStyles, convertMediaCardsToPlaceholders, markStructuralHints, promoteTableHeaders, extractContent, extractSelectionContent });
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { preserveInlineSemanticStyles, convertMediaCardsToPlaceholders, markStructuralHints, promoteTableHeaders, extractContent, extractSelectionContent };
  }
})((typeof window !== 'undefined' ? window : globalThis));