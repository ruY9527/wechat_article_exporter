/* core/utils.js — 常量、文件名清洗、日期、DOM 工具、下载与 Base64 工具（零构建） */
'use strict';
(function bootstrapCoreUtils(root) {
  const W = root.__WX_SHARED__ || (root.__WX_SHARED__ = {});

  const PRINT_STYLE_ID = 'wx-exporter-print-style';
  const SCREENSHOT_STYLE_ID = 'wx-exporter-screenshot-style';
  const PICTURE_EXPORT_ROOT_ID = 'wx-exporter-picture-root';
  const IMAGE_DIR = 'images';
  const IMAGE_CONCURRENCY = 5;      // 设计文档 4.2：并发池 5
  const IMAGE_TIMEOUT_MS = 10000;   // 设计文档 4.2：单图 10s 超时
  const IMAGE_BATCH_SIZE = 6;       // 每批送入消息通道的数量（避免长消息队列）
  const PDF_IMAGE_TIMEOUT_MS = 5000; // 设计文档 4.4：单图 5s 超时兜底
  const MAX_FILENAME_LENGTH = 80;

  const MIME_EXT_MAP = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
    'image/svg+xml': 'svg',
    'image/x-icon': 'ico',
    'image/avif': 'avif',
    'image/tiff': 'tiff'
  };

  /** 正文内需要剔除的垃圾节点选择器 */
  const NOISE_SELECTORS = [
    'script',
    'style',
    'link',
    'meta',
    'noscript',
    'iframe',
    'video',
    'audio',
    'canvas',
    'svg.icon',            // 纯装饰图标（公式类 SVG 另行保留）
    '.qr_code_pc',
    '.qr_code_pc_outer',
    '#js_pc_qr_code',
    '#js_article_bottom_bar',
    '#js_tags',
    '.js_tags_preview_toast',
    '.rich_media_tool',
    '.rich_media_tool_full',
    '.reward_area',
    '.reward_qrcode_area',
    '.js_ad_link',
    '.appmsg_card_context',
    '.mp_profile_iframe_wrp',
    '.mp_profile_iframe',
    'mp-common-profile',
    'mp-common-miniprogram',
    'mp-miniprogram',
    'mpaudio',
    'mp-common-mpaudio',
    'mpvoice',
    'qqmusic',
    '.js_weapp_element',
    '.weapp_element',
    '.weapp_card',
    '.code-snippet__line-index',
    '.code-snippet__line-index-v2',
    '.code-snippet__bar',
    '.js_code_snippet_btn',
    '.js_unfold_btn',
    '.js_fold_btn',
    '.js_underline_content',
    '.article_wx_music',
    '.js_tx_video_container',
    '.js_cmt_area'
  ];

  function sanitizeFilename(rawTitle) {
    const base = String(rawTitle == null ? '' : rawTitle)
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/[\\/:*?"<>|\r\n]+/g, '_')
      .replace(/\s+/g, ' ')
      .replace(/^_+|_+$/g, '')
      .trim();
    const limited = base.slice(0, MAX_FILENAME_LENGTH).replace(/[. ]+$/g, '');
    return limited || 'wechat-article';
  }

  /**
   * 渲染自定义文件名模板（plan 4.4.2 / TC-28）
   * 支持 {{title}} / {{date}} / {{account}} / {{author}} / {{site}}，
   * 渲染后统一经 sanitizeFilename 清洗与截断，避免模板产生非法路径字符。
   * @param {string} template
   * @param {object} meta
   * @returns {string}
   */
  function renderFilenameTemplate(template, meta) {
    const m = meta || {};
    const now = new Date();
    const two = (n) => String(n).padStart(2, '0');
    const today = now.getFullYear() + '-' + two(now.getMonth() + 1) + '-' + two(now.getDate());
    const values = {
      title: m.title || '',
      date: String(m.publishDate || today).slice(0, 10),
      account: m.account || '',
      author: m.author || m.account || '',
      site: m.site || 'wechat'
    };
    const rendered = String(template || '{{title}}').replace(/\{\{\s*(\w+)\s*\}\}/g, (all, key) => (
      Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : all
    ));
    // 全角标点先归一化为半角，再交 sanitizeFilename 统一替换，避免标题里的全角冒号等混入文件名
    const normalized = rendered
      .replace(/[：]/g, ':')
      .replace(/[／]/g, '/')
      .replace(/[＼]/g, '\\')
      .replace(/[＊]/g, '*')
      .replace(/[？]/g, '?')
      .replace(/[＂]/g, '"')
      .replace(/[＜]/g, '<')
      .replace(/[＞]/g, '>')
      .replace(/[｜]/g, '|');
    return sanitizeFilename(normalized);
  }

  /**
   * 构造 Obsidian URI（plan 4.4.3 / TC-29）。
   * 正文超过 16000 字符时改用剪贴板模式，不把正文塞进 URL。
   * @param {{vault:string,folder:string,filename:string,content:string}} opts
   * @returns {{uri:string,clipboard:boolean}}
   */
  function buildObsidianUri(opts) {
    const o = opts || {};
    const params = [];
    params.push('vault=' + encodeURIComponent(String(o.vault || '')));
    const folder = String(o.folder || '').replace(/^\/+|\/+$/g, '');
    const name = String(o.filename || 'untitled').replace(/\.md$/i, '') + '.md';
    const file = (folder ? folder + '/' : '') + name;
    params.push('file=' + encodeURIComponent(file));
    const content = String(o.content || '');
    const clipboard = content.length > 16000;
    if (clipboard) {
      params.push('clipboard=true');
    } else {
      params.push('content=' + encodeURIComponent(content));
    }
    return { uri: 'obsidian://new?' + params.join('&'), clipboard };
  }

  /**
   * 解码 HTML 实体（公式属性里常见 &amp; &lt; &gt; &quot; &#39;）
   * @param {string} input
   * @returns {string}
   */

  function decodeHtmlEntities(input) {
    if (!input) return '';
    return String(input)
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#0*39;|&apos;/g, "'")
      .replace(/&#x0*27;/gi, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
      .replace(/&amp;/g, '&');
  }

  /**
   * 规范化空白（标题 / 作者等单行字段）
   * @param {string} text
   * @returns {string}
   */

  function normalizeInlineText(text) {
    return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  }

  /**
   * 元素是否被内联样式隐藏
   * @param {Element} el
   * @returns {boolean}
   */

  function isHiddenElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hasAttribute('hidden')) return true;
    const inline = el.getAttribute('style');
    if (inline) {
      const style = inline.replace(/\s+/g, '').toLowerCase();
      if (style.includes('display:none') || style.includes('visibility:hidden')) return true;
      if (/(?:^|;)opacity:0(?:\.0+)?(?:;|$)/.test(style)) return true;
    }
    const ariaHidden = el.getAttribute('aria-hidden');
    if (ariaHidden === 'true') return true;
    return false;
  }

  /**
   * 递归清理隐藏节点，但保留带公式数据的节点（其样式可能就是 none）
   * @param {Element} root
   */

  function hasFormulaData(el) {
    return !!(el.getAttribute && (el.getAttribute('data-formula') || el.getAttribute('data-latex')));
  }


  function containsFormula(el) {
    if (!el.querySelector) return false;
    return !!el.querySelector('[data-formula], [data-latex]');
  }

  /**
   * 判断节点是否为空（无文本、无图片、无公式）
   * @param {Element} el
   * @returns {boolean}
   */

  function isEffectivelyEmpty(el) {
    if (!el || el.nodeType !== 1) return true;
    // 元素自身就是公式容器（空 <p data-formula="..."> 很常见）时必须保留
    if (hasFormulaData(el)) return false;
    if (el.querySelector('img, table, pre, code, hr, [data-formula], [data-latex]')) return false;
    return normalizeInlineText(el.textContent) === '';
  }

  /* ================================================================ */
  /* 4.1 元数据与正文提取                                               */
  /* ================================================================ */

  /**
   * 提取文章元数据
   * @param {Document} [doc]
   * @param {string} [href]
   * @returns {{title:string, account:string, author:string, publishDate:string, publishTime:string, sourceUrl:string}}
   */

  function pruneHiddenNodes(root) {
    const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, null);
    const pending = [];
    let node = walker.currentNode;
    while (node) {
      if (node !== root && isHiddenElement(node) && !hasFormulaData(node) && !containsFormula(node)) {
        pending.push(node);
      }
      node = walker.nextNode();
    }
    pending.forEach((el) => el.parentNode && el.parentNode.removeChild(el));
  }


  function pad2(value) {
    const n = Number(value);
    return n < 10 ? '0' + n : String(n);
  }

  /** 把微信内联排版样式转换为可跨格式保留的语义标签。 */

  function toIsoDate(text) {
    const raw = normalizeInlineText(text);
    if (!raw) return '';
    const iso = raw.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (iso) {
      return [iso[1], pad2(iso[2]), pad2(iso[3])].join('-');
    }
    const cn = raw.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (cn) {
      return [cn[1], pad2(cn[2]), pad2(cn[3])].join('-');
    }
    return '';
  }


  function reportProgress(stage, extra) {
    try {
      chrome.runtime.sendMessage(Object.assign({ action: 'EXPORT_PROGRESS', stage }, extra || {}), () => {
        // 忽略「Receiving end does not exist」等错误
        void chrome.runtime.lastError;
      });
    } catch (_) {
      /* popup 不可达时忽略 */
    }
  }

  /**
   * Blob 下载：优先页面内 <a download>，失败回退 background.downloads
   * @param {Blob} blob
   * @param {string} filename
   * @returns {Promise<void>}
   */

  async function triggerDownload(blob, filename) {
    const anchorOk = tryAnchorDownload(blob, filename);
    if (anchorOk) return;

    const dataUrl = await blobToDataUrl(blob);
    await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ action: 'DOWNLOAD_DATA_URL', dataUrl, filename }, (resp) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message || '下载失败'));
          return;
        }
        if (!resp || !resp.ok) {
          reject(new Error((resp && resp.error) || '下载失败'));
          return;
        }
        resolve();
      });
    });
  }

  /**
   * 页面内锚点下载
   * @param {Blob} blob
   * @param {string} filename
   * @returns {boolean}
   */

  function tryAnchorDownload(blob, filename) {
    let url = '';
    try {
      url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      (document.body || document.documentElement).appendChild(anchor);
      anchor.click();
      anchor.remove();
      // 延迟回收，避免下载尚未启动就被撤销
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      return true;
    } catch (_) {
      if (url) {
        try { URL.revokeObjectURL(url); } catch (__) { /* ignore */ }
      }
      return false;
    }
  }

  /**
   * Blob → DataURL
   * @param {Blob} blob
   * @returns {Promise<string>}
   */

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('读取 Blob 失败'));
      reader.readAsDataURL(blob);
    });
  }

  /**
   * base64 → Uint8Array
   * @param {string} base64
   * @returns {Uint8Array}
   */

  function base64ToUint8(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  /** WebP 浏览器本地转码；任何能力不足都回退原始结果，不阻断导出。 */

  Object.assign(W, { PRINT_STYLE_ID, SCREENSHOT_STYLE_ID, PICTURE_EXPORT_ROOT_ID, IMAGE_DIR, IMAGE_CONCURRENCY, IMAGE_TIMEOUT_MS, IMAGE_BATCH_SIZE, PDF_IMAGE_TIMEOUT_MS, MAX_FILENAME_LENGTH, MIME_EXT_MAP, NOISE_SELECTORS, sanitizeFilename, renderFilenameTemplate, buildObsidianUri, decodeHtmlEntities, normalizeInlineText, isHiddenElement, hasFormulaData, containsFormula, isEffectivelyEmpty, pruneHiddenNodes, pad2, toIsoDate, reportProgress, triggerDownload, tryAnchorDownload, blobToDataUrl, base64ToUint8 });
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Object.assign({}, W);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { sanitizeFilename, decodeHtmlEntities, normalizeInlineText, isHiddenElement, hasFormulaData, containsFormula, isEffectivelyEmpty, pruneHiddenNodes, pad2, toIsoDate, reportProgress, triggerDownload, tryAnchorDownload, blobToDataUrl, base64ToUint8, IMAGE_DIR, PRINT_STYLE_ID, SCREENSHOT_STYLE_ID, NOISE_SELECTORS };
  }
})((typeof window !== 'undefined' ? window : globalThis));
