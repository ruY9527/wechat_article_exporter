/* core/images.js — 图片 URL 解析、去重收集、并发抓取、WebP 转换（零构建） */
'use strict';
(function bootstrapModule(root) {
  const W = root.__WX_SHARED__ || (root.__WX_SHARED__ = {});
  const { PRINT_STYLE_ID, SCREENSHOT_STYLE_ID, PICTURE_EXPORT_ROOT_ID, IMAGE_DIR, IMAGE_CONCURRENCY, IMAGE_TIMEOUT_MS, IMAGE_BATCH_SIZE, PDF_IMAGE_TIMEOUT_MS, MAX_FILENAME_LENGTH, MIME_EXT_MAP, NOISE_SELECTORS } = W;
  const blobToDataUrl = function () { return W.blobToDataUrl.apply(null, arguments); };
  const base64ToUint8 = function () { return W.base64ToUint8.apply(null, arguments); };
  function isPlaceholderImage(url) {
    if (!url) return true;
    const value = String(url).trim();
    if (!value) return true;
    if (/^data:/i.test(value)) return true;
    if (/^blob:/i.test(value)) return true;
    if (/(?:^|\/)0\.gif$/i.test(value) && !/mmbiz/i.test(value)) return false;
    if (/\/(?:spacer|blank|transparent|pixel)\.(?:gif|png)$/i.test(value)) return true;
    return false;
  }

  /**
   * 读取图片真实地址：data-src 优先于 src（懒加载）
   * @param {HTMLImageElement} img
   * @returns {string}
   */

  function resolveImageUrl(img) {
    const candidates = [
      img.getAttribute('data-src'),
      img.getAttribute('data-original'),
      img.getAttribute('data-actualsrc'),
      img.getAttribute('src')
    ];
    for (const candidate of candidates) {
      const value = (candidate || '').trim();
      if (!value || isPlaceholderImage(value)) continue;
      return normalizeUrl(value);
    }
    return '';
  }

  /**
   * 补全协议相对地址 `//mmbiz.qpic.cn/...`
   * @param {string} url
   * @returns {string}
   */

  function normalizeUrl(url) {
    const value = String(url).trim();
    if (value.startsWith('//')) return 'https:' + value;
    return value;
  }

  /**
   * 依据 URL 猜测扩展名（wx_fmt → 路径扩展名 → 默认 png）
   * @param {string} url
   * @returns {string}
   */

  function guessExtensionFromUrl(url) {
    const value = String(url || '');
    const fmt = value.match(/[?&]wx_fmt=([a-zA-Z0-9]+)/);
    if (fmt) {
      const ext = fmt[1].toLowerCase();
      return ext === 'jpeg' ? 'jpg' : normalizeExt(ext);
    }
    const path = value.split(/[?#]/)[0];
    const tail = path.match(/\.([a-zA-Z0-9]{2,5})$/);
    if (tail) {
      const ext = normalizeExt(tail[1].toLowerCase());
      if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif'].includes(ext)) {
        return ext === 'jpeg' ? 'jpg' : ext;
      }
    }
    return '';
  }


  function normalizeExt(ext) {
    if (!ext) return '';
    if (ext === 'jpeg' || ext === 'jpe') return 'jpg';
    if (ext === 'svg+xml') return 'svg';
    return ext;
  }

  /**
   * 依据响应 MIME 猜扩展名
   * @param {string} mime
   * @param {string} [fallback]
   * @returns {string}
   */

  function guessExtensionFromMime(mime, fallback) {
    const key = String(mime || '').split(';')[0].trim().toLowerCase();
    if (MIME_EXT_MAP[key]) return MIME_EXT_MAP[key];
    return fallback || 'png';
  }

  /**
   * 收集正文中的唯一图片（保持出现顺序），并清空 `src` 以等待回填
   * @param {Element} container 已克隆并清洗的正文
   * @returns {{items: Array<{url:string, ext:string, nodes: HTMLImageElement[]}>, order: Map<string, number>}}
   */

  function collectImages(container) {
    const order = new Map();
    const items = [];
    const imgs = Array.from(container.querySelectorAll('img'));

    imgs.forEach((img) => {
      const url = resolveImageUrl(img);
      if (!url) {
        // 纯占位图/无地址：直接移除，避免 Markdown 出现 1x1 透明图
        img.parentNode && img.parentNode.removeChild(img);
        return;
      }
      let index = order.get(url);
      if (index === undefined) {
        index = items.length;
        order.set(url, index);
        items.push({ url, ext: guessExtensionFromUrl(url), nodes: [] });
      }
      items[index].nodes.push(img);
      // 清理会干扰转换的属性；真实地址统一由 applyImageSrc 写回
      img.removeAttribute('srcset');
      img.removeAttribute('data-src');
      img.removeAttribute('data-original');
      img.removeAttribute('data-actualsrc');
      img.removeAttribute('data-ratio');
      img.removeAttribute('data-w');
      img.removeAttribute('data-type');
      img.removeAttribute('loading');
      // 无论是否本地化，都先清空 src：原 src 往往是 data: 占位符或空串
      img.setAttribute('src', '');
    });

    return { items, order };
  }

  /**
   * 给图片节点写回最终 `src`（本地相对路径或原始 URL）
   * @param {Element} container
   * @param {Map<string,string>} urlToSrc
   */

  function applyImageSrc(container, urlToSrc) {
    Array.from(container.querySelectorAll('img')).forEach((img) => {
      const current = (img.getAttribute('src') || '').trim();
      if (current) return; // 外部已写入（例如兜底 URL）
      const original = img.getAttribute('data-wx-original-url');
      if (original && urlToSrc.has(original)) {
        img.setAttribute('src', urlToSrc.get(original));
      }
    });
    // 兜底：把空 src 的图片清掉
    Array.from(container.querySelectorAll('img')).forEach((img) => {
      if (!(img.getAttribute('src') || '').trim()) img.parentNode && img.parentNode.removeChild(img);
    });
  }

  /**
   * 简单并发池
   * @template T,R
   * @param {T[]} items
   * @param {number} limit
   * @param {(item:T, index:number)=>Promise<R>} worker
   * @returns {Promise<R[]>}
   */

  async function runPool(items, limit, worker) {
    const results = new Array(items.length);
    let cursor = 0;
    const size = Math.max(1, Math.min(limit, items.length || 1));

    async function runner() {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        try {
          results[index] = await worker(items[index], index);
        } catch (error) {
          results[index] = { ok: false, error: String(error && error.message ? error.message : error) };
        }
      }
    }

    await Promise.all(Array.from({ length: size }, runner));
    return results;
  }

  /**
   * 通过 background 抓取图片（绕过 Referer 防盗链）
   * @param {string} url
   * @returns {Promise<{ok:boolean, base64?:string, mime?:string, error?:string}>}
   */

  function fetchImageViaBackground(url) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          { action: 'FETCH_IMAGE', url, timeoutMs: IMAGE_TIMEOUT_MS },
          (response) => {
            if (chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message || '消息通道异常' });
              return;
            }
            resolve(response || { ok: false, error: '后台无响应' });
          }
        );
      } catch (error) {
        resolve({ ok: false, error: String(error && error.message ? error.message : error) });
      }
    });
  }

  /**
   * 批量下载图片并回调进度
   * @param {Array<{url:string, ext:string}>} items
   * @param {(done:number, total:number)=>void} [onProgress]
   * @returns {Promise<Array<{ok:boolean, base64?:string, mime?:string, ext:string, error?:string}>>}
   */

  async function downloadImages(items, onProgress, options) {
    const opts = options || {};
    let done = 0;
    const total = items.length;
    if (!total) return [];

    // 分批提交，避免一次性把几十个请求塞进消息通道
    const batches = [];
    for (let i = 0; i < items.length; i += IMAGE_BATCH_SIZE) {
      batches.push(items.slice(i, i + IMAGE_BATCH_SIZE));
    }

    const results = [];
    for (const batch of batches) {
      const batchResults = await runPool(batch, IMAGE_CONCURRENCY, async (item) => {
        const resp = await fetchImageViaBackground(item.url);
        done += 1;
        if (onProgress) {
          try {
            onProgress(done, total);
          } catch (_) { /* 进度回调异常不影响导出 */ }
        }
        return {
          url: item.url,
          ok: !!resp.ok,
          base64: resp.base64,
          mime: resp.mime,
          // 设计文档 4.2：URL 中的 wx_fmt 优先，Content-Type 仅在 URL 无信息时兜底
          ext: item.ext || guessExtensionFromMime(resp.mime, 'png'),
          error: resp.error
        };
      });
      results.push(...batchResults);
    }
    if (opts.convertWebp === true) {
      return Promise.all(results.map((result) => maybeConvertWebp(result, true)));
    }
    return results;
  }

  /* ================================================================ */
  /* 4.3 HTML → Markdown                                               */
  /* ================================================================ */

  /**
   * 微信代码块文本提取：去掉行号 ul，读取 pre[data-lang] 与各行 <code>
   * @param {Element} node `.code-snippet__fix` 或其内部元素
   * @returns {{lang:string, code:string}}
   */

  async function maybeConvertWebp(imageResult, enabled) {
    if (enabled !== true || !imageResult || !imageResult.ok ||
        (imageResult.ext !== 'webp' && imageResult.mime !== 'image/webp')) {
      return imageResult;
    }
    let bitmap = null;
    try {
      const source = new Blob([base64ToUint8(imageResult.base64)], { type: 'image/webp' });
      bitmap = await createImageBitmap(source);
      const canvas = typeof OffscreenCanvas === 'function'
        ? new OffscreenCanvas(bitmap.width, bitmap.height)
        : document.createElement('canvas');
      if (!canvas.width || !canvas.height) {
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
      }
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas 2D 上下文不可用');
      context.drawImage(bitmap, 0, 0);

      let output;
      if (typeof canvas.convertToBlob === 'function') {
        output = await canvas.convertToBlob({ type: 'image/png' });
      } else {
        output = await new Promise((resolve, reject) => {
          canvas.toBlob((result) => result ? resolve(result) : reject(new Error('PNG 编码失败')), 'image/png');
        });
      }
      const dataUrl = await blobToDataUrl(output);
      const base64 = String(dataUrl).split(',')[1];
      if (!base64) throw new Error('PNG Base64 编码失败');
      return Object.assign({}, imageResult, { base64, mime: 'image/png', ext: 'png' });
    } catch (_) {
      return imageResult;
    } finally {
      if (bitmap && typeof bitmap.close === 'function') {
        try { bitmap.close(); } catch (_) { /* 忽略位图释放异常 */ }
      }
    }
  }

  /* ================================================================ */
  /* Markdown 导出主流程                                                */
  /* ================================================================ */

  /**
   * 导出 Markdown
   * @param {{bundleImages?:boolean, frontMatter?:boolean, download?:boolean}} [settings]
   * @returns {Promise<{ok:boolean, mode:string, filename:string, imageTotal:number, imageFailed:number, markdownLength:number, error?:string}>}
   */
  Object.assign(W, { isPlaceholderImage, resolveImageUrl, normalizeUrl, guessExtensionFromUrl, normalizeExt, guessExtensionFromMime, collectImages, applyImageSrc, runPool, fetchImageViaBackground, downloadImages, maybeConvertWebp });
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { isPlaceholderImage, resolveImageUrl, normalizeUrl, guessExtensionFromUrl, normalizeExt, guessExtensionFromMime, collectImages, applyImageSrc, runPool, fetchImageViaBackground, downloadImages, maybeConvertWebp };
  }
})((typeof window !== 'undefined' ? window : globalThis));