/* converters/markdown.js — Turndown 规则、代码块/公式、Front Matter（零构建） */
'use strict';
(function bootstrapModule(root) {
  const W = root.__WX_SHARED__ || (root.__WX_SHARED__ = {});
  const { PRINT_STYLE_ID, SCREENSHOT_STYLE_ID, PICTURE_EXPORT_ROOT_ID, IMAGE_DIR, IMAGE_CONCURRENCY, IMAGE_TIMEOUT_MS, IMAGE_BATCH_SIZE, PDF_IMAGE_TIMEOUT_MS, MAX_FILENAME_LENGTH, MIME_EXT_MAP, NOISE_SELECTORS } = W;
  const normalizeInlineText = function () { return W.normalizeInlineText.apply(null, arguments); };
  const hasFormulaData = function () { return W.hasFormulaData.apply(null, arguments); };
  const decodeHtmlEntities = function () { return W.decodeHtmlEntities.apply(null, arguments); };
  function extractWechatCodeBlock(node) {
    const clone = node.cloneNode(true);
    clone.querySelectorAll('.code-snippet__line-index, .code-snippet__line-index-v2').forEach((el) => {
      el.parentNode && el.parentNode.removeChild(el);
    });

    const pre = clone.matches('pre') ? clone : clone.querySelector('pre');
    const langSource = (pre && pre.getAttribute('data-lang')) ||
      clone.getAttribute('data-wx-lang') ||
      node.getAttribute('data-wx-lang') ||
      node.getAttribute('data-lang') ||
      node.getAttribute('data-code-lang') ||
      '';
    const lang = String(langSource).trim().replace(/[^\w#+.-]/g, '');

    let code = '';
    if (pre) {
      const codes = Array.from(pre.querySelectorAll('code'));
      if (codes.length > 1) {
        // 微信代码块：每个 <code> 就是一行，逐行取文本后用 \n 拼接
        code = codes
          .map((el) => el.textContent.replace(/\r\n?/g, '\n').replace(/\n+$/, ''))
          .join('\n');
      } else if (codes.length === 1) {
        code = codes[0].textContent;
      } else {
        code = pre.textContent;
      }
    } else {
      code = clone.textContent;
    }

    code = dedentCode(normalizeCodeText(code));
    return { lang, code };
  }

  /**
   * 规范化代码文本：统一换行、去行号残留、去首尾空行
   * @param {string} text
   * @returns {string}
   */

  function normalizeCodeText(text) {
    let code = String(text || '').replace(/\r\n?/g, '\n');
    code = code.replace(/\u00a0/g, ' ');
    // 去掉微信行号列残留（形如 "1 " 独占一行）
    code = code.split('\n').filter((line, index, all) => {
      if (!/^\s*\d{1,4}\s*$/.test(line)) return true;
      // 只有整篇都是行号行时才全部丢弃；否则保留（可能是代码里的数字常量）
      return !all.every((l) => /^\s*\d{1,4}\s*$/.test(l) || l.trim() === '');
    }).join('\n');
    code = code.replace(/^\n+/, '').replace(/\n+$/, '');
    return code;
  }

  /**
   * 去掉公共缩进
   * @param {string} code
   * @returns {string}
   */

  function dedentCode(code) {
    const lines = String(code || '').split('\n');
    const indents = lines
      .filter((line) => line.trim() !== '')
      .map((line) => (line.match(/^[ \t]*/) || [''])[0].length);
    if (!indents.length) return code;
    const min = Math.min(...indents);
    if (min <= 0) return code;
    return lines.map((line) => (line.trim() === '' ? '' : line.slice(min))).join('\n');
  }

  /**
   * 生成围栏代码块（内容含 ``` 时自动加长围栏）
   * @param {string} code
   * @param {string} [lang]
   * @returns {string}
   */

  function buildFencedCode(code, lang) {
    let fence = '```';
    while (code.includes(fence)) fence += '`';
    const info = lang || '';
    return '\n\n' + fence + info + '\n' + code + (code.endsWith('\n') ? '' : '\n') + fence + '\n\n';
  }

  /**
   * 判断公式应为块级还是行内
   * @param {Element} node
   * @returns {'block'|'inline'}
   */

  function detectFormulaMode(node) {
    // markStructuralHints 已把块级信息固化为 data-wx-formula-display
    if (node.getAttribute('data-wx-formula-display') === 'block') return 'block';
    const display = (node.getAttribute('data-formula-display') || node.getAttribute('display') || '').toLowerCase();
    if (display === 'block' || display === 'true') return 'block';
    const cls = (node.getAttribute('class') || '').toLowerCase();
    if (/\b(?:block|display|math-display)\b/.test(cls)) return 'block';
    const parent = node.parentElement;
    if (parent && parent.tagName === 'P' && normalizeInlineText(parent.textContent) === normalizeInlineText(node.textContent)) {
      return 'block';
    }
    return 'inline';
  }

  /**
   * 提取公式源码
   * @param {Element} node
   * @returns {string}
   */

  function extractFormula(node) {
    const raw = node.getAttribute('data-formula') ||
      node.getAttribute('data-latex') ||
      node.getAttribute('data-tex') ||
      '';
    return decodeHtmlEntities(String(raw)).trim();
  }

  /**
   * 构建 Turndown 服务（含微信定制规则）
   * @param {(url:string)=>string} [imageResolver] 图片 URL → 输出地址（本地路径或原图）
   * @returns {TurndownService}
   */

  function createTurndownService(imageResolver) {
    if (typeof TurndownService !== 'function') {
      throw new Error('Turndown 未加载：请确认 libs/turndown.js 已注入');
    }

    const service = new TurndownService({
      headingStyle: 'atx',
      hr: '---',
      bulletListMarker: '-',
      codeBlockStyle: 'fenced',
      emDelimiter: '*',
      strongDelimiter: '**',
      linkStyle: 'inlined'
    });

    if (typeof turndownPluginGfm !== 'undefined' && turndownPluginGfm && turndownPluginGfm.gfm) {
      service.use(turndownPluginGfm.gfm);
    }

    /* --- 规则 1：微信代码块 --- */
    service.addRule('wechatCodeBlock', {
      filter: (node) => {
        if (!node || node.nodeType !== 1) return false;
        if (!node.hasAttribute('data-wx-code')) return false;
        // 代码块内部的子节点交给外层统一处理，避免重复输出
        return !(node.parentElement && node.parentElement.closest('[data-wx-code]'));
      },
      replacement: (content, node) => {
        const target = node.closest('[data-wx-code]') || node;
        const { lang, code: rawCode } = extractWechatCodeBlock(target);
        if (!rawCode.trim()) return '';
        return buildFencedCode(rawCode, lang);
      }
    });

    /* --- 规则 2：数学公式 --- */
    service.addRule('wechatFormula', {
      filter: (node) => {
        if (!node || node.nodeType !== 1) return false;
        if (!hasFormulaData(node)) return false;
        // 公式容器内部节点交给父节点统一处理
        return !(node.parentElement && hasFormulaData(node.parentElement));
      },
      replacement: (content, node) => {
        let latex = extractFormula(node);
        if (!latex) {
          const text = normalizeInlineText(node.textContent);
          if (!text) return '';
          latex = text;
        }
        latex = latex.replace(/^\${1,2}/, '').replace(/\${1,2}$/, '').trim();
        if (!latex) return '';
        const mode = detectFormulaMode(node);
        if (mode === 'block') {
          return '\n\n$$\n' + latex + '\n$$\n\n';
        }
        return '$' + latex + '$';
      }
    });

    /* --- 规则 3：图片（本地路径 / 原始 URL） --- */
    service.addRule('wechatImage', {
      filter: 'img',
      replacement: (content, node) => {
        const raw = (node.getAttribute('src') || '').trim();
        if (!raw) return '';
        const url = imageResolver ? imageResolver(raw) : raw;
        if (!url) return '';
        const alt = normalizeInlineText(node.getAttribute('alt') || '').replace(/[\[\]]/g, '');
        const title = normalizeInlineText(node.getAttribute('title') || '');
        const titlePart = title ? ' "' + title.replace(/"/g, '\\"') + '"' : '';
        return '![' + alt + '](' + encodeMarkdownUrl(url) + titlePart + ')';
      }
    });

    /* --- 规则 4：删除线与高亮语义（覆盖 GFM 的单波浪号默认输出） --- */
    service.addRule('wechatStrike', {
      filter: ['del', 's', 'strike'],
      replacement: (content) => {
        const text = String(content || '').trim();
        return text ? '~~' + text + '~~' : '';
      }
    });

    service.addRule('wechatHighlight', {
      filter: 'mark',
      replacement: (content) => {
        const text = String(content || '').trim();
        return text ? '==' + text + '==' : '';
      }
    });

    service.addRule('wechatMediaPlaceholder', {
      filter: (node) => node.nodeName === 'BLOCKQUOTE' && node.getAttribute('data-wx-placeholder') === '1',
      replacement: (content) => {
        const text = String(content || '').trim().replace(/^\\\[([^\]\n]+)\\\]/, '[$1]');
        return text ? '\n\n> ' + text + '\n\n' : '';
      }
    });

    /* --- 规则 5：空链接 / 微信内联样式残留 --- */
    service.addRule('emptyLink', {
      filter: (node) => node.nodeName === 'A' && !(node.getAttribute('href') || '').trim(),
      replacement: (content) => content
    });

    /* --- 规则 5：需要保留为纯文本的标签 --- */
    service.addRule('stripMpTags', {
      filter: (node) => /^MP-/.test(node.nodeName) || node.nodeName === 'MPCOMMONPROFILE',
      replacement: () => ''
    });

    return service;
  }

  /**
   * Markdown 链接地址转义（保留相对路径与 http(s)）
   * @param {string} url
   * @returns {string}
   */

  function encodeMarkdownUrl(url) {
    return String(url).replace(/\s/g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
  }

  /**
   * Markdown 后处理：去行尾空格、压缩空行（设计文档 4.3.3）
   *
   * 关键约束：代码块内部的空行与缩进必须原样保留，
   * 否则 Python/YAML 等以空行分段的代码会被改坏。
   * 因此这里按「行」判定代码块内外，只对围栏外的空行做压缩。
   *
   * @param {string} md
   * @returns {string}
   */

  function postProcessMarkdown(md) {
    const input = String(md || '').replace(/\r\n?/g, '\n');
    const lines = input.split('\n');
    const out = [];

    let fence = null;       // 当前围栏标记，如 '```' 或 '````'
    let prevBlank = false;  // 上一行是否为（已输出的）普通空行

    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i];

      // 代码块内：原样输出
      if (fence) {
        out.push(raw);
        if (raw.trimEnd() === fence) fence = null;
        prevBlank = false;
        continue;
      }

      // 围栏开始
      const open = raw.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
      if (open && open[2]) {
        fence = open[2];
        out.push(raw.replace(/[ \t]+$/, ''));
        prevBlank = false;
        continue;
      }

      let line = raw.replace(/[ \t]+$/, '');
      // 列表标记统一为 "- " / "1. "（Turndown 默认输出 3 个空格）
      line = line.replace(/^(\s*)([-*+])\s{2,}/, '$1$2 ');
      line = line.replace(/^(\s*)(\d+\.)\s{2,}/, '$1$2 ');

      if (line === '') {
        // 连续空行压缩为一个（围栏外才生效）
        if (prevBlank) continue;
        prevBlank = true;
        out.push('');
        continue;
      }

      prevBlank = false;
      out.push(line);
    }

    return out.join('\n').replace(/^\n+/, '').replace(/\n+$/, '') + '\n';
  }

  /**
   * 生成 YAML Front Matter
   * @param {{title:string, account:string, author:string, publishDate:string, sourceUrl:string}} meta
   * @returns {string}
   */

  function buildFrontMatter(meta) {
    const esc = (value) => String(value == null ? '' : value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const lines = ['---'];
    lines.push('title: "' + esc(meta.title) + '"');
    lines.push('author: "' + esc(meta.account || meta.author || '') + '"');
    if (meta.publishDate) lines.push('date: "' + esc(meta.publishDate) + '"');
    if (meta.description) lines.push('description: "' + esc(meta.description) + '"');
    const cover = meta.coverLocalPath || meta.coverUrl;
    if (cover) lines.push('cover: "' + esc(cover) + '"');
    lines.push('source: "' + esc(meta.sourceUrl) + '"');

    // 4.4.2 / TC-28：自定义 tags 与额外 YAML 行
    const customTags = String(meta.customTags || '')
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean);
    const aiTags = Array.isArray(meta.aiTags) ? meta.aiTags.map((t) => String(t).trim()).filter(Boolean) : [];
    const mergedTags = Array.from(new Set(customTags.concat(aiTags)));
    if (mergedTags.length) {
      lines.push('tags: [' + mergedTags.map((t) => '"' + esc(t) + '"').join(', ') + ']');
    }
    if (meta.aiSummary) lines.push('ai_summary: "' + esc(meta.aiSummary) + '"');
    if (meta.extraFrontMatter) {
      String(meta.extraFrontMatter)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .forEach((line) => lines.push(line));
    }
    lines.push('---');
    return lines.join('\n') + '\n\n';
  }

  /**
   * 在正文顶部插入 AI 摘要块（plan 4.4.4）。
   * @param {string} markdown
   * @param {{summary?:string,bullets?:string[]}} aiResult
   * @returns {string}
   */
  function injectAiSummary(markdown, aiResult) {
    if (!aiResult || !aiResult.summary) return markdown;
    const parts = ['> **AI 摘要**：' + String(aiResult.summary).replace(/\s+/g, ' ').trim()];
    if (Array.isArray(aiResult.bullets) && aiResult.bullets.length) {
      aiResult.bullets.slice(0, 5).forEach((b) => {
        if (b) parts.push('> - ' + String(b).replace(/\s+/g, ' ').trim());
      });
    }
    return parts.join('\n') + '\n\n' + String(markdown || '');
  }

  /**
   * 正文 HTML → Markdown 完整流程
   * @param {Element} container
   * @param {{imageResolver?:(url:string)=>string}} [options]
   * @returns {string}
   */

  function convertHtmlToMarkdown(container, options) {
    const service = createTurndownService(options && options.imageResolver);
    const html = container.innerHTML || '';
    const md = service.turndown(html);
    return postProcessMarkdown(md);
  }

  /* ================================================================ */
  /* 4.5 进度回调 / 下载                                                */
  /* ================================================================ */

  /**
   * 向 popup 广播进度（popup 可能已关闭 → 静默失败）
   * @param {string} stage
   * @param {object} [extra]
   */
  Object.assign(W, { extractWechatCodeBlock, normalizeCodeText, dedentCode, buildFencedCode, detectFormulaMode, extractFormula, createTurndownService, encodeMarkdownUrl, postProcessMarkdown, buildFrontMatter, injectAiSummary, convertHtmlToMarkdown });
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { extractWechatCodeBlock, normalizeCodeText, dedentCode, buildFencedCode, detectFormulaMode, extractFormula, createTurndownService, encodeMarkdownUrl, postProcessMarkdown, buildFrontMatter, injectAiSummary, convertHtmlToMarkdown };
  }
})((typeof window !== 'undefined' ? window : globalThis));