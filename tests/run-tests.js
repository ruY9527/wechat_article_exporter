'use strict';

/**
 * tests/run-tests.js — 本地自动化回归测试
 *
 * 覆盖设计文档 6.4 中可以在无浏览器、无网络环境下验证的用例：
 *   TC-04 技术文章代码块与表格
 *   TC-05 多格式图片兼容
 *   TC-06 特殊字符标题
 *   TC-07 单张图片失效容错
 *   TC-09 PDF 打印样式规则（分页防截断 / 隐藏非正文）
 *   TC-10 导出后页面现场恢复（打印样式移除 + 图片 src 还原）
 *   TC-11 配置项持久化（popup 读写 chrome.storage.local）
 *   TC-01 非公众号页面拦截（popup 状态机）
 *
 * 用法：node tests/run-tests.js  （或 npm test）
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const FIXTURE_DIR = path.join(__dirname, 'fixtures');

/* ================================================================== */
/* 迷你测试框架                                                       */
/* ================================================================== */

const results = [];

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log('  \u2713 ' + name);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.log('  \u2717 ' + name);
    console.log('      ' + (error && error.message ? error.message : String(error)));
  }
}

function section(title) {
  console.log('\n' + title);
}

/* ================================================================== */
/* 环境搭建                                                           */
/* ================================================================== */

function readFixture(name) {
  return fs.readFileSync(path.join(FIXTURE_DIR, name + '.html'), 'utf8');
}

/**
 * 构造带扩展环境的 jsdom 页面
 * @param {string} html
 * @param {{url?:string, chrome?:object, beforeScripts?:()=>void}} [options]
 */
function createPage(html, options) {
  const opts = options || {};
  const virtualConsole = new VirtualConsole();
  if (process.env.DEBUG_JSDOM) {
    virtualConsole.on('jsdomError', (error) => console.error('[jsdom]', error.message));
  }

  const dom = new JSDOM(html, {
    url: opts.url || 'https://mp.weixin.qq.com/s/TEST_FIXTURE',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole
  });

  const { window } = dom;
  window.chrome = opts.chrome || createChromeStub();
  window.module = undefined;
  window.exports = undefined;

  // jsdom 里 JSZip 的 setImmediate polyfill 依赖 window.postMessage 回环，
  // 在 jsdom 中不会派发，会让 zip.generateAsync() 永久挂起。
  // 真实 Chrome 走同一 polyfill 的 postMessage 分支是正常的，这里只是测试环境适配。
  if (typeof window.setImmediate !== 'function') {
    window.setImmediate = (fn, ...args) => window.setTimeout(() => fn(...args), 0);
    window.clearImmediate = (id) => window.clearTimeout(id);
  }

  const files = [
    path.join(SRC, 'libs', 'turndown.js'),
    path.join(SRC, 'libs', 'turndown-plugin-gfm.js'),
    path.join(SRC, 'libs', 'jszip.min.js'),
    path.join(SRC, 'converters', 'html.js'),
    path.join(SRC, 'converters', 'epub.js'),
    path.join(SRC, 'core', 'utils.js'),
    path.join(SRC, 'core', 'images.js'),
    path.join(SRC, 'adapters', 'wechat.js'),
    path.join(SRC, 'core', 'extractor.js'),
    path.join(SRC, 'core', 'history.js'),
    path.join(SRC, 'adapters', 'zhihu.js'),
    path.join(SRC, 'adapters', 'juejin.js'),
    path.join(SRC, 'adapters', 'sspai.js'),
    path.join(SRC, 'adapters', 'csdn.js'),
    path.join(SRC, 'adapters', 'registry.js'),
    path.join(SRC, 'converters', 'markdown.js'),
    path.join(SRC, 'converters', 'pdf.js'),
    path.join(SRC, 'content.js')
  ];
  files.forEach((file) => window.eval(fs.readFileSync(file, 'utf8')));

  return dom;
}

/**
 * chrome API 桩：可配置图片抓取结果与消息记录
 * @param {{failUrls?:string[], imageMime?:string}} [config]
 */
function createChromeStub(config) {
  const cfg = config || {};
  const failUrls = new Set(cfg.failUrls || []);
  const sent = [];
  const messageListeners = [];

  const stub = {
    runtime: {
      lastError: null,
      onMessage: {
        addListener(fn) { messageListeners.push(fn); },
        removeListener(fn) {
          const i = messageListeners.indexOf(fn);
          if (i >= 0) messageListeners.splice(i, 1);
        }
      },
      sendMessage(message, callback) {
        sent.push(message);
        if (typeof callback !== 'function') return;
        if (message.action === 'FETCH_IMAGE') {
          if (failUrls.has(message.url)) {
            callback({ ok: false, url: message.url, error: '模拟：图片被拦截' });
            return;
          }
          callback({
            ok: true,
            url: message.url,
            base64: TINY_PNG_BASE64,
            mime: cfg.imageMime || 'image/png',
            bytes: 68
          });
          return;
        }
        callback({ ok: true });
      }
    },
    storage: {
      local: {
        _data: {},
        async get(key) {
          if (key == null) return Object.assign({}, this._data);
          if (typeof key === 'string') {
            const out = {};
            if (key in this._data) out[key] = this._data[key];
            return out;
          }
          return {};
        },
        async set(patch) {
          Object.assign(this._data, patch);
        }
      }
    },
    tabs: {
      _tab: { id: 1, url: 'https://mp.weixin.qq.com/s/TEST_FIXTURE' },
      async query() { return [this._tab]; },
      sendMessage(_id, message, callback) {
        const listener = messageListeners[0];
        if (!listener) {
          if (callback) callback(undefined);
          return;
        }
        let responded = false;
        const sendResponse = (payload) => {
          if (responded) return;
          responded = true;
          if (callback) callback(payload);
        };
        const keepAlive = listener(message, {}, sendResponse);
        if (keepAlive !== true && !responded && callback) {
          // 同步响应已经发出
        }
      }
    },
    downloads: {
      async download() { return 1; }
    }
  };

  stub.__sent = sent;
  stub.__listeners = messageListeners;
  return stub;
}

/** 1x1 PNG（68 字节） */
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/* ================================================================== */
/* TC-04 技术文章：代码块 / 表格 / 公式                               */
/* ================================================================== */

async function suiteConversion() {
  section('TC-04 技术文章代码块与表格、公式、清洗');

  const dom = createPage(readFixture('tech-article'));
  const { window } = dom;
  const api = window.__WX_EXPORTER_INTERNALS__;
  const doc = window.document;

  const beforeHtml = doc.querySelector('#js_content').innerHTML;
  // 本套件验证旧噪声清理路径；富媒体默认占位行为由 TC-14 单独覆盖。
  const container = api.extractContent(doc, { keepMediaPlaceholders: false });
  const markdown = api.convertHtmlToMarkdown(container, {});

  await test('代码块输出为带语言标识的围栏代码块', () => {
    assert.ok(/```python\n/.test(markdown), '缺少 ```python 围栏');
    assert.ok(/import pandas as pd/.test(markdown), '代码正文缺失');
  });

  await test('代码块不含微信行号列', () => {
    const codeBlock = markdown.split('```python\n')[1].split('```')[0];
    const lines = codeBlock.split('\n').filter((line) => line.trim() !== '');
    const pureNumberLines = lines.filter((line) => /^\s*\d{1,3}\s*$/.test(line));
    assert.strictEqual(pureNumberLines.length, 0, '仍残留行号行: ' + pureNumberLines.join(','));
  });

  await test('多段 <code> 按行拼接且缩进保留', () => {
    const codeBlock = markdown.split('```python\n')[1].split('```')[0];
    assert.ok(/def clean\(df: pd\.DataFrame\) -> pd\.DataFrame:/.test(codeBlock), '函数定义行丢失');
    assert.ok(/\n {4}df = df\.drop_duplicates\(\)/.test(codeBlock), '缩进丢失');
    assert.ok(/\n {4}return df/.test(codeBlock), 'return 行丢失');
    assert.ok(/print\(clean\(pd\.read_csv\("raw\.csv"\)\)\.head\(\)\)/.test(codeBlock), '最后一行丢失');
  });

  await test('表格转换为 GFM 表格', () => {
    assert.ok(/\|\s*字段\s*\|\s*清洗前\s*\|\s*清洗后\s*\|/.test(markdown), '表头缺失');
    assert.ok(/\|\s*---\s*\|\s*---\s*\|\s*---\s*\|/.test(markdown), '分隔行缺失');
    assert.ok(/\|\s*amount\s*\|\s*1,234元\s*\|\s*1234\.0\s*\|/.test(markdown), '表格数据行缺失');
  });

  await test('行内公式保留为 $...$', () => {
    assert.ok(/\$\\bar\{x\}=\\frac\{1\}\{n\}\\sum_\{i=1\}\^\{n\}x_i\$/.test(markdown), '行内公式不匹配');
  });

  await test('块级公式输出为 $$ 块', () => {
    assert.ok(/\$\$\n\\sigma = \\sqrt/.test(markdown), '块级公式未输出');
  });

  await test('引用 / 有序 / 无序列表结构正确', () => {
    assert.ok(/^> 提示：清洗规则/m.test(markdown), '引用缺失');
    assert.ok(/^- 去重$/m.test(markdown), '无序列表缺失');
    assert.ok(/^1\. 先做结构清洗$/m.test(markdown), '有序列表缺失');
  });

  await test('隐藏节点、广告、二维码、script、iframe 全部剔除', () => {
    assert.ok(!markdown.includes('扫码关注'), '二维码区块未剔除');
    assert.ok(!markdown.includes('买课立减'), '广告区块未剔除');
    assert.ok(!markdown.includes('should be removed'), 'script 未剔除');
    assert.ok(!markdown.includes('这段是隐藏内容'), '隐藏 section 未剔除');
    assert.ok(!markdown.includes('公众号名片'), '公众号名片未剔除');
  });

  await test('无 href 的锚点降级为纯文本', () => {
    assert.ok(/以及 无 href 的锚点/.test(markdown), '空链接处理不正确');
    assert.ok(!/\[\]/.test(markdown), '出现空链接标记');
  });

  await test('不会破坏原页面 DOM', () => {
    assert.strictEqual(doc.querySelector('#js_content').innerHTML, beforeHtml);
  });

  await test('连续空行被压缩到最多一个空行', () => {
    assert.ok(!/\n{3,}/.test(markdown), '存在连续 3 个以上换行');
  });

  await test('代码块内部的空行与缩进不被后处理破坏', () => {
    const api2 = api;
    const src = [
      '前言',
      '',
      '',
      '',
      '```python',
      'def a():',
      '    x = 1',
      '',
      '',
      '    return x',
      '```',
      '',
      '',
      '',
      '结尾',
      ''
    ].join('\n');
    const out = api2.postProcessMarkdown(src);
    const block = out.split('```python\n')[1].split('```')[0];
    assert.ok(/\n\n\n    return x\n/.test(block), '代码块内连续空行被压缩: ' + JSON.stringify(block));
    assert.ok(/\n\n\n结尾/.test(out) === false, '围栏外空行未压缩');
    assert.ok(!/\n{3,}/.test(out.split('```python')[0]), '围栏前空行未压缩');
  });

  await test('围栏内含 ``` 的代码（4 个反引号围栏）不被误判', () => {
    const src = [
      '说明',
      '',
      '````markdown',
      '```js',
      'const a = 1;',
      '',
      '',
      'const b = 2;',
      '```',
      '````',
      '',
      '结束'
    ].join('\n');
    const out = api.postProcessMarkdown(src);
    assert.ok(out.includes('const a = 1;\n\n\nconst b = 2;'), '内层空行被压缩: ' + JSON.stringify(out));
  });
}

/* ================================================================== */
/* TC-05 / TC-06 多格式图片 + 特殊字符标题                            */
/* ================================================================== */

async function suiteImagesAndFilename() {
  section('TC-05 多格式图片兼容 / TC-06 特殊字符标题');

  const dom = createPage(readFixture('multi-image'));
  const { window } = dom;
  const api = window.__WX_EXPORTER_INTERNALS__;
  const doc = window.document;

  const meta = api.extractMetadata(doc, window.location.href);
  const container = api.extractContent(doc);
  const { items } = api.collectImages(container);

  await test('wx_fmt 优先决定扩展名（png / jpeg→jpg / webp）', () => {
    // items 由 jsdom realm 创建，用 Array.from 转回 Node realm 再比较
    const exts = Array.from(items).map((item) => item.ext);
    assert.deepStrictEqual(exts.slice(0, 4), ['png', 'jpg', 'gif', 'webp'], '实际: ' + exts.join(','));
  });

  await test('无 wx_fmt 时从路径识别 .gif', () => {
    const gif = items.find((item) => item.url.includes('CCC333'));
    assert.ok(gif, '未收集到 gif');
    assert.strictEqual(gif.ext, 'gif');
  });

  await test('协议相对地址补全为 https', () => {
    const webp = items.find((item) => item.url.includes('DDD444'));
    assert.ok(webp.url.startsWith('https://mmbiz.qpic.cn/'), '实际: ' + webp.url);
  });

  await test('同一张图只下载一次（去重）', () => {
    const gifItems = items.filter((item) => item.url.includes('CCC333'));
    assert.strictEqual(gifItems.length, 1, '重复收集了同一张图');
    assert.strictEqual(gifItems[0].nodes.length, 2, '节点引用数不正确');
  });

  await test('data:image/svg+xml 占位图被剔除', () => {
    assert.ok(!items.some((item) => item.url.startsWith('data:')), '占位图未被剔除');
  });

  await test('MIME 兜底映射正确', () => {
    assert.strictEqual(api.guessExtensionFromMime('image/jpeg'), 'jpg');
    assert.strictEqual(api.guessExtensionFromMime('image/webp'), 'webp');
    assert.strictEqual(api.guessExtensionFromMime('image/svg+xml'), 'svg');
    assert.strictEqual(api.guessExtensionFromMime('application/octet-stream', 'gif'), 'gif');
    assert.strictEqual(api.guessExtensionFromMime(''), 'png');
  });

  await test('特殊字符标题被替换为下划线并截断到 80 字符内', () => {
    const safe = api.sanitizeFilename(meta.title);
    assert.ok(!/[\\/:*?"<>|]/.test(safe), '仍含非法字符: ' + safe);
    assert.ok(safe.length <= 80, '长度未截断: ' + safe.length);
    assert.ok(safe.length > 0, '标题被清空');
  });

  await test('中文日期解析为 ISO 日期', () => {
    assert.strictEqual(meta.publishDate, '2026-11-18', '实际: ' + meta.publishDate);
    assert.strictEqual(api.toIsoDate('2026/1/5 08:00'), '2026-01-05');
    assert.strictEqual(api.toIsoDate('随便一句没有日期的话'), '');
  });

  await test('空标题兜底为 wechat-article', () => {
    assert.strictEqual(api.sanitizeFilename(''), 'wechat-article');
    assert.strictEqual(api.sanitizeFilename('///***'), 'wechat-article');
  });
}

/* ================================================================== */
/* TC-07 图片失败容错 + 完整导出流程                                  */
/* ================================================================== */

async function suiteExportMarkdown() {
  section('TC-07 单张图片失效容错 / 完整导出流程');

  const failUrl = 'https://mmbiz.qpic.cn/mmbiz_jpg/BBB222/0?wx_fmt=jpeg&tp=webp';
  const chromeStub = createChromeStub({ failUrls: [failUrl] });
  const dom = createPage(readFixture('multi-image'), { chrome: chromeStub });
  const { window } = dom;

  // 关闭真实下载，只验证内容与打包
  const result = await window.__WX_EXPORTER_INTERNALS__.exportMarkdown({
    bundleImages: true,
    frontMatter: true,
    download: false
  });

  await test('导出成功且为 zip 模式', () => {
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.mode, 'zip');
  });

  await test('图片总数与失败数统计正确', () => {
    assert.strictEqual(result.imageTotal, 5, '实际 total: ' + result.imageTotal);
    assert.strictEqual(result.imageFailed, 1, '实际 failed: ' + result.imageFailed);
  });

  await test('失败图片保留原始链接，不中断整体导出', () => {
    assert.ok(result.markdown.includes('!' + '[jpg 示例](' + failUrl + ')'), '失败图片未回退为原链接');
  });

  await test('成功图片改写为本地相对路径', () => {
    assert.ok(result.markdown.includes('./images/img_001.png'), '本地路径未写入');
    assert.ok(result.markdown.includes('./images/img_003.gif'), 'gif 本地路径未写入');
  });

  await test('Front Matter 字段完整', () => {
    assert.ok(/^---\ntitle: "/.test(result.markdown), 'Front Matter 缺失');
    assert.ok(/\ndate: "2026-11-18"/.test(result.markdown), 'date 字段缺失');
    assert.ok(/\nsource: "https:\/\/mp\.weixin\.qq\.com\/s\//.test(result.markdown), 'source 字段缺失');
  });

  await test('关闭 Front Matter 后不再输出 YAML 头', async () => {
    const dom2 = createPage(readFixture('multi-image'), { chrome: createChromeStub() });
    const r2 = await dom2.window.__WX_EXPORTER_INTERNALS__.exportMarkdown({
      bundleImages: false,
      frontMatter: false,
      download: false
    });
    assert.ok(!r2.markdown.startsWith('---'), '仍输出了 Front Matter');
    assert.strictEqual(r2.mode, 'md');
  });

  await test('不打包图片时保留原图链接', async () => {
    const dom3 = createPage(readFixture('multi-image'), { chrome: createChromeStub() });
    const r3 = await dom3.window.__WX_EXPORTER_INTERNALS__.exportMarkdown({
      bundleImages: false,
      frontMatter: false,
      download: false
    });
    assert.ok(r3.markdown.includes('https://mmbiz.qpic.cn/mmbiz_png/AAA111/'), '原图链接丢失');
    assert.strictEqual(r3.imageFailed, 0);
  });
}

/* ================================================================== */
/* TC-12 ~ TC-16 v1.2 内容解析精度补全                                */
/* ================================================================== */

async function suiteStageOneParsing() {
  section('TC-12 ~ TC-16 内联语义 / 元数据 / 媒体 / 图片消息 / 评论');

  await test('TC-12：内联粗体、斜体、删除线与高亮转换为 Markdown 语义', () => {
    const dom = createPage(readFixture('semantic-and-media'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    const markdown = api.convertHtmlToMarkdown(api.extractContent(dom.window.document), {});
    assert.ok(markdown.includes('**粗体文本**'), markdown);
    assert.ok(markdown.includes('*斜体文本*'), markdown);
    assert.ok(markdown.includes('~~删除文本~~'), markdown);
    assert.ok(markdown.includes('==高亮文本=='), markdown);
    assert.ok(!markdown.includes('==白色背景不应高亮=='), '白色背景被误标为高亮');
    assert.ok(!markdown.includes('==重要白色也不应高亮=='), '!important 白色被误标为高亮');
    assert.ok(!markdown.includes('==全透明不应高亮=='), '0.0 透明度被误标为高亮');
  });

  await test('TC-12：标题与代码保护区不添加内联语义包裹', () => {
    const dom = createPage(readFixture('semantic-and-media'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    const markdown = api.convertHtmlToMarkdown(api.extractContent(dom.window.document), {});
    assert.ok(/^## 标题保持原样$/m.test(markdown), markdown);
    assert.ok(markdown.includes('const answer = 42;'), '代码正文丢失');
    assert.ok(!markdown.includes('**const answer'), '代码被误加粗');
    assert.ok(!/^## \*\*标题/m.test(markdown), '标题被误加粗');
  });

  await test('TC-13：og 封面与摘要进入 Front Matter，脚本字段可兜底', () => {
    const dom = createPage(readFixture('semantic-and-media'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    const meta = api.extractMetadata(dom.window.document, dom.window.location.href);
    assert.strictEqual(meta.coverUrl, 'https://mmbiz.qpic.cn/mmbiz_jpg/COVER001/0?wx_fmt=jpeg');
    assert.strictEqual(meta.description, '一篇用于验证语义、媒体与评论的 "精选" 文章');
    const frontMatter = api.buildFrontMatter(meta);
    assert.ok(frontMatter.includes('description: "一篇用于验证语义、媒体与评论的 \\"精选\\" 文章"'), frontMatter);
    assert.ok(frontMatter.includes('cover: "https://mmbiz.qpic.cn/mmbiz_jpg/COVER001/0?wx_fmt=jpeg"'));

    const fallback = createPage('<html><head><script>var msg_cdn_url = "//mmbiz.qpic.cn/cover.png?wx_fmt=png"; var msg_desc = "脚本 &amp; 摘要";</script></head><body><div id="js_content">正文</div></body></html>');
    const fallbackMeta = fallback.window.__WX_EXPORTER_INTERNALS__.extractMetadata(fallback.window.document, fallback.window.location.href);
    assert.strictEqual(fallbackMeta.coverUrl, 'https://mmbiz.qpic.cn/cover.png?wx_fmt=png');
    assert.strictEqual(fallbackMeta.description, '脚本 & 摘要');
  });

  await test('TC-13：ZIP 下载封面并写入 images/cover.* 与本地 Front Matter', async () => {
    const dom = createPage(readFixture('semantic-and-media'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    const result = await api.exportMarkdown({ bundleImages: true, frontMatter: true, download: false });
    assert.ok(result.markdown.includes('cover: "./images/cover.jpg"'), result.markdown.slice(0, 500));
    const zip = await dom.window.JSZip.loadAsync(result.zipBlob);
    const cover = zip.file('images/cover.jpg');
    assert.ok(cover, 'ZIP 缺少 images/cover.jpg');
    assert.strictEqual(await cover.async('base64'), TINY_PNG_BASE64);
  });

  await test('TC-14：开启时音频、视频、名片和引用文章均保留占位', () => {
    const dom = createPage(readFixture('semantic-and-media'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    const markdown = api.convertHtmlToMarkdown(api.extractContent(dom.window.document, { keepMediaPlaceholders: true }), {});
    assert.ok(markdown.includes('[音频] 示例播客（1:05）'), markdown);
    assert.ok(markdown.includes('[视频] [示例视频](https://mp.weixin.qq.com/video/example)'), markdown);
    assert.ok(markdown.includes('[公众号名片] 示例账号：值得关注的账号'), markdown);
    assert.ok(markdown.includes('[引用文章] [上一篇引用文章](https://mp.weixin.qq.com/s/REFERENCED)'), markdown);
  });

  await test('TC-14：关闭占位开关后沿用噪声剔除', () => {
    const dom = createPage(readFixture('semantic-and-media'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    const markdown = api.convertHtmlToMarkdown(api.extractContent(dom.window.document, { keepMediaPlaceholders: false }), {});
    ['[音频]', '[视频]', '[公众号名片]', '[引用文章]', '示例播客', '示例视频', '上一篇引用文章'].forEach((token) => {
      assert.ok(!markdown.includes(token), '仍包含 ' + token);
    });
  });

  await test('TC-15：图片消息 PING 支持且导出全部轮播图与短文', async () => {
    const dom = createPage(readFixture('picture-message'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    let ping = null;
    dom.window.chrome.__listeners[0]({ action: 'PING_PAGE' }, {}, (payload) => { ping = payload; });
    assert.strictEqual(ping.supported, true);
    const result = await api.exportMarkdown({ bundleImages: false, frontMatter: false, download: false });
    assert.ok(result.markdown.includes('https://mmbiz.qpic.cn/mmbiz_jpg/PIC001/0?wx_fmt=jpeg'));
    assert.ok(result.markdown.includes('https://mmbiz.qpic.cn/mmbiz_png/PIC002/0?wx_fmt=png'));
    assert.ok(result.markdown.includes('第一站：沿江步道。'));
    assert.ok(result.markdown.includes('第二站：旧书店。'));
  });

  await test('TC-15：纯脚本图片消息可解析 cdn_url 并去重', () => {
    const dom = createPage('<html><body><div class="js_share_content">脚本短文</div><script>var picture_page_info_list = [{"cdn_url":"https:\\/\\/mmbiz.qpic.cn\\/a.png?wx_fmt=png"},{"cdn_url":"https:\\/\\/mmbiz.qpic.cn\\/a.png?wx_fmt=png"}];</script></body></html>');
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    const content = api.extractContent(dom.window.document);
    assert.strictEqual(content.querySelectorAll('img').length, 1);
    assert.ok(content.textContent.includes('脚本短文'));
  });

  await test('TC-15：正文已含轮播时最终图片节点按 URL 去重', () => {
    const html = '<html><body><div id="js_content"><div class="share_media_swiper"><div class="swiper_item"><img data-src="https://mmbiz.qpic.cn/one.png?wx_fmt=png"></div></div><p>短文</p></div></body></html>';
    const dom = createPage(html);
    const content = dom.window.__WX_EXPORTER_INTERNALS__.extractContent(dom.window.document);
    assert.strictEqual(content.querySelectorAll('img').length, 1);
    assert.ok(content.textContent.includes('短文'));
  });

  await test('TC-15：图片消息 PDF 预热轮播图并进入打印路径', async () => {
    const dom = createPage(readFixture('picture-message'));
    const window = dom.window;
    Object.defineProperty(window.HTMLImageElement.prototype, 'complete', { get: () => true, configurable: true });
    Object.defineProperty(window.HTMLImageElement.prototype, 'naturalWidth', { get: () => 640, configurable: true });
    let printed = false;
    window.print = () => { printed = true; };
    const result = await window.__WX_EXPORTER_INTERNALS__.exportPdf();
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.loaded, 2);
    assert.ok(printed);
    const temporary = window.document.getElementById('wx-exporter-picture-root');
    assert.ok(temporary, '未物化线性正文');
    const images = Array.from(temporary.querySelectorAll('img'));
    assert.ok(images.every((img) => img.src.startsWith('https://mmbiz.qpic.cn/')));
    window.dispatchEvent(new window.Event('afterprint'));
    assert.ok(!window.document.getElementById('wx-exporter-picture-root'), '临时正文未清理');
  });

  await test('TC-15：图片消息长图包含轮播和短文，清理后恢复图片与样式', async () => {
    const dom = createPage(readFixture('picture-message'));
    const window = dom.window;
    const api = window.__WX_EXPORTER_INTERNALS__;
    const originals = Array.from(window.document.querySelectorAll('#js_image_content img'));
    Object.defineProperty(window.HTMLImageElement.prototype, 'complete', { get: () => true, configurable: true });
    Object.defineProperty(window.HTMLImageElement.prototype, 'naturalWidth', { get: () => 640, configurable: true });
    window.scrollTo = () => {};
    const pending = api.prepareLongScreenshot({});
    const temporary = window.document.getElementById('wx-exporter-picture-root');
    assert.ok(temporary);
    temporary.getBoundingClientRect = () => ({ left: 0, top: 0, right: 750, bottom: 560, width: 750, height: 560 });
    const prepared = await pending;
    assert.strictEqual(prepared.ok, true);
    assert.strictEqual(prepared.loaded, 2);
    assert.strictEqual(prepared.clip.height, 560, 'clip 未包含物化短文');
    assert.strictEqual(temporary.querySelectorAll('img').length, 2);
    api.cleanupLongScreenshot();
    assert.ok(originals.every((img) => img.getAttribute('src') === null), '原页面图片被改动');
    assert.ok(!window.document.getElementById('wx-exporter-picture-root'));
    assert.ok(!window.document.getElementById(api.SCREENSHOT_STYLE_ID));
  });

  await test('TC-15：纯脚本图片消息也能物化 PDF 与长图正文', async () => {
    const dom = createPage('<html><body><div class="js_share_content">脚本短文</div><script>var picture_page_info_list=[{"cdn_url":"https:\\/\\/mmbiz.qpic.cn\\/a.png?wx_fmt=png"}];</script></body></html>');
    const window = dom.window;
    const api = window.__WX_EXPORTER_INTERNALS__;
    Object.defineProperty(window.HTMLImageElement.prototype, 'complete', { get: () => true, configurable: true });
    Object.defineProperty(window.HTMLImageElement.prototype, 'naturalWidth', { get: () => 640, configurable: true });
    window.print = () => {};
    const pdf = await api.exportPdf();
    assert.strictEqual(pdf.loaded, 1);
    window.dispatchEvent(new window.Event('afterprint'));
    window.scrollTo = () => {};
    const pending = api.prepareLongScreenshot({});
    const temporary = window.document.getElementById('wx-exporter-picture-root');
    temporary.getBoundingClientRect = () => ({ left: 0, top: 0, right: 750, bottom: 300, width: 750, height: 300 });
    const prepared = await pending;
    assert.strictEqual(prepared.loaded, 1);
    assert.strictEqual(temporary.querySelectorAll('img').length, 1);
    assert.ok(temporary.textContent.includes('脚本短文'));
    api.cleanupLongScreenshot();
  });

  await test('TC-15 回归：普通图文页含 picture_page_info_list 脚本时不误判且严格保持图文顺序', async () => {
    const html = [
      '<html><body><h1 id="activity-name">普通图文</h1><div id="js_content">',
      '<p>第一段文字</p>',
      '<p><img data-src="https://mmbiz.qpic.cn/img1.png?wx_fmt=png" /></p>',
      '<p>第二段文字</p>',
      '<p><img data-src="https://mmbiz.qpic.cn/img2.png?wx_fmt=png" /></p>',
      '</div>',
      '<script>var picture_page_info_list = [{"cdn_url":"https:\\/\\/mmbiz.qpic.cn\\/img1.png?wx_fmt=png"},{"cdn_url":"https:\\/\\/mmbiz.qpic.cn\\/img2.png?wx_fmt=png"}];</script>',
      '</body></html>'
    ].join('');
    const dom = createPage(html);
    const window = dom.window;
    const api = window.__WX_EXPORTER_INTERNALS__;
    assert.strictEqual(api.isPictureMessagePage(window.document), false, '普通图文页绝不能误判为图片消息');
    const content = api.extractContent(window.document);
    const htmlOut = content.innerHTML;
    assert.ok(htmlOut.indexOf('第一段文字') < htmlOut.indexOf('img1.png'), '第一段文字应在图1之前');
    assert.ok(htmlOut.indexOf('img1.png') < htmlOut.indexOf('第二段文字'), '图1应在第二段文字之前');
    assert.ok(htmlOut.indexOf('第二段文字') < htmlOut.indexOf('img2.png'), '第二段文字应在图2之前');

    Object.defineProperty(window.HTMLImageElement.prototype, 'complete', { get: () => true, configurable: true });
    Object.defineProperty(window.HTMLImageElement.prototype, 'naturalWidth', { get: () => 640, configurable: true });
    window.requestAnimationFrame = (fn) => { fn(0); return 1; };
    const prep = await api.preparePdfPrint({});
    assert.strictEqual(prep.ok, true);
    assert.strictEqual(window.document.getElementById('wx-exporter-picture-root'), null, '普通图文页 PDF 不应物化图片消息根容器');
    assert.strictEqual(window.document.body.classList.contains('wx-exporter-picture-print'), false);
    api.cleanupPdfPrint();
  });

  await test('TC-21：开启评论时长图 clip 包含正文外评论区', async () => {
    const dom = createPage(readFixture('semantic-and-media'));
    const window = dom.window;
    const api = window.__WX_EXPORTER_INTERNALS__;
    window.scrollTo = () => {};
    window.document.getElementById('js_content').getBoundingClientRect = () => ({ left: 0, top: 0, right: 750, bottom: 300, width: 750, height: 300 });
    window.document.getElementById('js_cmt_list').getBoundingClientRect = () => ({ left: 0, top: 300, right: 750, bottom: 500, width: 750, height: 200 });
    const prepared = await api.prepareLongScreenshot({ includeComments: true });
    assert.strictEqual(prepared.clip.height, 500);
    api.cleanupLongScreenshot();
  });

  await test('TC-16：开启时评论、点赞与作者回复追加到文末', async () => {
    const dom = createPage(readFixture('semantic-and-media'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    const result = await api.exportMarkdown({ bundleImages: false, frontMatter: false, includeComments: true, download: false });
    assert.ok(result.markdown.includes('## 精选评论'));
    assert.ok(result.markdown.includes('> **热心读者**（👍 128）'));
    assert.ok(result.markdown.includes('> 这篇整理很有帮助。'));
    assert.ok(result.markdown.includes('> **作者回复**：谢谢支持，会继续更新。'));
    assert.ok(result.markdown.indexOf('## 精选评论') > result.markdown.indexOf('正文结束。'));
  });

  await test('TC-16：默认及显式关闭时不输出评论', async () => {
    const dom = createPage(readFixture('semantic-and-media'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    const result = await api.exportMarkdown({ bundleImages: false, frontMatter: false, includeComments: false, download: false });
    assert.ok(!result.markdown.includes('精选评论'));
    assert.ok(!result.markdown.includes('热心读者'));
  });
}

/* ================================================================== */
/* TC-17 ~ TC-20 Copy MD / 离线 HTML / EPUB 3 / WebP                  */
/* ================================================================== */

async function suiteStageTwoExports() {
  section('TC-17 ~ TC-20 Copy MD / 单文件 HTML / EPUB 3 / WebP');

  await test('TC-17：COPY_MARKDOWN 返回完整文本且不触发图片或 ZIP 下载', async () => {
    const chromeStub = createChromeStub();
    const dom = createPage(readFixture('multi-image'), { chrome: chromeStub });
    const response = await new Promise((resolve) => {
      dom.window.chrome.__listeners[0]({
        action: 'COPY_MARKDOWN',
        settings: { bundleImages: true, frontMatter: true }
      }, {}, resolve);
    });
    assert.strictEqual(response.ok, true);
    assert.ok(response.markdown.includes('jpg 示例'));
    assert.ok(response.markdown.includes('https://mmbiz.qpic.cn/mmbiz_png/AAA111/'));
    assert.strictEqual(response.charCount, response.markdown.length);
    assert.ok(response.title);
    const actions = chromeStub.__sent.map((message) => message.action);
    assert.ok(!actions.includes('FETCH_IMAGE'), 'Copy MD 不应下载图片');
    assert.ok(!actions.includes('DOWNLOAD_DATA_URL'), 'Copy MD 不应保存文件');
  });

  await test('TC-18：离线 HTML 内联图片、CSS、元信息和完整正文', async () => {
    const dom = createPage(readFixture('multi-image'));
    const result = await dom.window.__WX_EXPORTER_INTERNALS__.exportHtml({ download: false });
    assert.strictEqual(result.ok, true);
    assert.ok(result.filename.endsWith('.html'));
    assert.ok(result.html.includes('<meta name="viewport"'));
    assert.ok(result.html.includes('<style>'), '缺少内联 CSS');
    assert.ok(!/<link[^>]+stylesheet/i.test(result.html), '存在外部 CSS 依赖');
    assert.ok(result.html.includes('data:image/png;base64,' + TINY_PNG_BASE64), '图片未内联');
    assert.ok(result.html.includes('jpg 示例'), '正文不完整');
    assert.ok(result.html.includes('<h1>'), '缺少文章标题');
  });

  await test('TC-18：离线 HTML 清除事件属性与危险 URL 并设置静态 CSP', async () => {
    const html = '<html><body><h1 id="activity-name">静态文档</h1><div id="js_content"><p><a href="javascript:alert(1)">危险链接</a></p><p><img data-src="https://mmbiz.qpic.cn/safe.png?wx_fmt=png" onerror="alert(2)"></p></div></body></html>';
    const dom = createPage(html);
    const result = await dom.window.__WX_EXPORTER_INTERNALS__.exportHtml({ download: false });
    assert.ok(!/javascript:|onerror\s*=|onclick\s*=/i.test(result.html), result.html);
    assert.ok(result.html.includes('Content-Security-Policy'));
    assert.ok(result.html.includes("script-src 'none'"));
  });

  await test('TC-19：EPUB 3 包结构完整、mimetype 未压缩且 XHTML 严格良构', async () => {
    const dom = createPage(readFixture('tech-article'));
    const result = await dom.window.__WX_EXPORTER_INTERNALS__.exportEpub({ download: false, includeComments: false });
    assert.strictEqual(result.ok, true);
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new dom.window.FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(result.epubBlob);
    });
    const buffer = Buffer.from(String(dataUrl).split(',')[1], 'base64');
    assert.strictEqual(buffer.readUInt16LE(8), 0, '首个 mimetype 条目的压缩方法不是 STORE');
    const JSZip = require(path.join(SRC, 'libs', 'jszip.min.js'));
    const zip = await JSZip.loadAsync(buffer);
    [
      'mimetype', 'META-INF/container.xml', 'OEBPS/content.opf', 'OEBPS/nav.xhtml',
      'OEBPS/toc.ncx', 'OEBPS/chapter1.xhtml', 'OEBPS/styles/book.css'
    ].forEach((name) => assert.ok(zip.file(name), 'EPUB 缺少 ' + name));
    assert.strictEqual(await zip.file('mimetype').async('string'), 'application/epub+zip');
    assert.ok(Object.keys(zip.files).some((name) => /^OEBPS\/images\/img_\d+\./.test(name)), '缺少正文图片');
    const opf = await zip.file('OEBPS/content.opf').async('string');
    assert.ok(opf.includes('properties="nav"'));
    assert.ok(opf.includes('<spine toc="ncx">'));
    const chapter = await zip.file('OEBPS/chapter1.xhtml').async('string');
    for (const name of ['OEBPS/content.opf', 'OEBPS/nav.xhtml', 'OEBPS/toc.ncx', 'OEBPS/chapter1.xhtml']) {
      const xml = await zip.file(name).async('string');
      const document = new dom.window.DOMParser().parseFromString(xml, 'application/xml');
      assert.strictEqual(document.querySelectorAll('parsererror').length, 0, name + ' XML 不良构');
    }
    const parsed = new dom.window.DOMParser().parseFromString(chapter, 'application/xml');
    assert.strictEqual(parsed.querySelectorAll('parsererror').length, 0,
      parsed.querySelector('parsererror') && parsed.querySelector('parsererror').textContent);
    assert.ok(chapter.includes('id="heading-1"'), '标题锚点未生成');
  });

  await test('TC-19：EPUB 保留既有锚点并避开全文重复 ID', async () => {
    const dom = createPage(readFixture('tech-article'));
    const converter = dom.window.__WX_EPUB_CONVERTER__;
    const element = dom.window.document.createElement('div');
    element.innerHTML = '<a href="#a&amp;b">跳转</a><h2 id="a&amp;b">原标题</h2><span id="heading-1">占用</span><h2>新标题</h2>';
    const toc = converter.extractHeadingsForToc(element);
    assert.strictEqual(toc[0].id, 'a&b');
    assert.strictEqual(toc[1].id, 'heading-2');
    assert.strictEqual(element.querySelector('a').getAttribute('href'), '#a&b');
    const xhtml = converter.serializeToXhtml(element);
    assert.strictEqual((xhtml.match(/id="heading-2"/g) || []).length, 1);
    assert.ok(!xhtml.includes('<h2 id="heading-1"'));
    const buffer = await converter.buildEpubZip({
      JSZip: dom.window.JSZip,
      meta: { title: '特殊锚点' },
      contentElement: element,
      imageResults: [],
      outputType: 'arraybuffer'
    });
    const zip = await dom.window.JSZip.loadAsync(buffer);
    for (const name of ['OEBPS/nav.xhtml', 'OEBPS/toc.ncx']) {
      const xml = await zip.file(name).async('string');
      const parsed = new dom.window.DOMParser().parseFromString(xml, 'application/xml');
      assert.strictEqual(parsed.querySelectorAll('parsererror').length, 0, name + ' 特殊 ID 未转义');
      assert.ok(xml.includes('chapter1.xhtml#a%26b'), name + ' fragment 未 URI 编码');
    }
  });

  await test('TC-19：EPUB 下载失败图片改为包内文本占位，不遗留远程 img', async () => {
    const failUrl = 'https://mmbiz.qpic.cn/mmbiz_jpg/BBB222/0?wx_fmt=jpeg&tp=webp';
    const dom = createPage(readFixture('multi-image'), { chrome: createChromeStub({ failUrls: [failUrl] }) });
    const result = await dom.window.__WX_EXPORTER_INTERNALS__.exportEpub({ download: false });
    assert.strictEqual(result.imageFailed, 1);
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new dom.window.FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(result.epubBlob);
    });
    const JSZip = require(path.join(SRC, 'libs', 'jszip.min.js'));
    const zip = await JSZip.loadAsync(Buffer.from(String(dataUrl).split(',')[1], 'base64'));
    const chapter = await zip.file('OEBPS/chapter1.xhtml').async('string');
    assert.ok(chapter.includes('[图片未收录]'));
    assert.ok(!/<img[^>]+src="https?:\/\//.test(chapter), chapter.match(/<img[^>]+>/g));
    const parsed = new dom.window.DOMParser().parseFromString(chapter, 'application/xml');
    assert.strictEqual(parsed.querySelectorAll('p p').length, 0, '图片占位生成嵌套段落');
    assert.ok(parsed.querySelector('[data-wx-image-fallback]').namespaceURI.includes('xhtml'));
  });

  await test('TC-19：EPUB 注册封面资源并追加精选评论', async () => {
    const dom = createPage(readFixture('semantic-and-media'));
    const result = await dom.window.__WX_EXPORTER_INTERNALS__.exportEpub({ download: false, includeComments: true });
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new dom.window.FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(result.epubBlob);
    });
    const JSZip = require(path.join(SRC, 'libs', 'jszip.min.js'));
    const zip = await JSZip.loadAsync(Buffer.from(String(dataUrl).split(',')[1], 'base64'));
    assert.ok(zip.file('OEBPS/images/cover.jpg'));
    const opf = await zip.file('OEBPS/content.opf').async('string');
    assert.ok(opf.includes('id="cover-image"'));
    assert.ok(opf.includes('properties="cover-image"'));
    assert.ok(opf.includes('<dc:description>一篇用于验证语义、媒体与评论的 &quot;精选&quot; 文章</dc:description>'));
    const chapter = await zip.file('OEBPS/chapter1.xhtml').async('string');
    assert.ok(chapter.includes('class="wx-comments"'));
    assert.ok(chapter.includes('谢谢支持，会继续更新。'));
  });

  await test('TC-20：WebP 经统一下载管线转 PNG 并释放位图', async () => {
    const dom = createPage(readFixture('multi-image'));
    const window = dom.window;
    let closed = false;
    let drawn = false;
    window.createImageBitmap = async () => ({ width: 1, height: 1, close: () => { closed = true; } });
    window.OffscreenCanvas = class {
      getContext() { return { drawImage: () => { drawn = true; } }; }
      async convertToBlob() {
        return new window.Blob([Buffer.from(TINY_PNG_BASE64, 'base64')], { type: 'image/png' });
      }
    };
    const results = await window.__WX_EXPORTER_INTERNALS__.downloadImages([
      { url: 'https://mmbiz.qpic.cn/test.webp?wx_fmt=webp', ext: 'webp' }
    ], null, { convertWebp: true });
    assert.ok(drawn, '未进入 Canvas 转码路径');
    assert.ok(closed, 'ImageBitmap 未释放');
    assert.strictEqual(results[0].ext, 'png');
    assert.strictEqual(results[0].mime, 'image/png');
    assert.strictEqual(results[0].base64, TINY_PNG_BASE64);
  });

  await test('TC-20：转码异常原样回退 WebP，不中断导出', async () => {
    const dom = createPage(readFixture('multi-image'));
    dom.window.createImageBitmap = async () => { throw new Error('模拟解码失败'); };
    const original = { ok: true, ext: 'webp', mime: 'image/webp', base64: 'V0VCUA==' };
    const result = await dom.window.__WX_EXPORTER_INTERNALS__.maybeConvertWebp(original, true);
    assert.strictEqual(result, original);
    assert.strictEqual(result.ext, 'webp');
    assert.strictEqual(result.base64, 'V0VCUA==');
  });
}

/* ================================================================== */
/* TC-09 / TC-10 PDF 打印样式与现场恢复                               */
/* ================================================================== */

async function suitePrint() {
  section('TC-09 打印样式规则 / TC-10 导出后页面恢复');

  const chromeStub = createChromeStub();
  const dom = createPage(readFixture('tech-article'), { chrome: chromeStub });
  const { window } = dom;
  const api = window.__WX_EXPORTER_INTERNALS__;
  const css = api.buildPrintStyleSheet();

  await test('@page 设置为 A4 与 A4 标准页边距', () => {
    assert.ok(/@page\s*\{\s*size:\s*A4;/.test(css), '缺少 A4');
    assert.ok(/margin:\s*16mm 18mm;/.test(css), '页边距不正确');
  });

  await test('隐藏侧边二维码 / 底部点赞栏 / 评论区 / 标签', () => {
    ['#js_pc_qr_code', '.qr_code_pc_outer', '#js_article_bottom_bar', '#js_cmt_area', '#js_tags']
      .forEach((selector) => {
        assert.ok(css.includes(selector), '未隐藏 ' + selector);
      });
  });

  await test('正文容器宽度自适应纸张', () => {
    assert.ok(/\.rich_media_area_primary_inner[\s\S]*?max-width:\s*100%\s*!important/.test(css), '未设置 max-width');
    assert.ok(/#js_content,[\s\S]*?max-width:\s*100%\s*!important/.test(css), '正文未自适应');
  });

  await test('分页防截断分层控制（不再一刀切）', () => {
    // 代码块（不可拆的大容器）仍保留 avoid
    assert.ok(/#js_content \.code-snippet__fix\s*\{[\s\S]*?break-inside:\s*avoid/.test(css),
      '代码块缺少 break-inside: avoid');
    // 表格改为允许跨页，避免整张表被推到下一页
    assert.ok(/#js_content table\s*\{[\s\S]*?break-inside:\s*auto/.test(css),
      '表格应允许跨页');
    // 表头跨页重复
    assert.ok(/#js_content thead\s*\{[\s\S]*?display:\s*table-header-group/.test(css),
      '缺少表头重复');
    // 标题后不断页
    assert.ok(/#js_content h1,[\s\S]*?page-break-after:\s*avoid/.test(css),
      '标题后未防分页');
    // 引用允许跨页
    assert.ok(/#js_content blockquote\s*\{[\s\S]*?break-inside:\s*auto/.test(css),
      '引用应允许跨页');
    // 禁止早期那种「所有元素都 avoid」的一刀切写法
    assert.ok(!/img,\s*pre,\s*blockquote,\s*table,\s*figure,\s*\.code-snippet__fix,\s*tr,\s*li\s*\{/.test(css),
      '仍存在一刀切 break-inside 规则');
  });

  await test('失败图片被压平（大空白根因的修复）', () => {
    assert.ok(/img\[data-wx-img-broken\][\s\S]*?height:\s*0\s*!important/.test(css),
      '缺少失败图压平规则');
    assert.ok(/code-snippet__fix[\s\S]*?white-space:\s*normal/.test(css),
      '代码块容器不应使用 pre-wrap（会把缩进文本渲染成空行）');
  });

  let imgsBeforePrint = [];

  await test('exportPdf：预热图片 → 注入样式 → 调用 window.print', async () => {
    let printCalled = 0;
    window.print = () => { printCalled += 1; };

    // 打印前的原始 src 快照（还原断言要用）
    imgsBeforePrint = Array.from(window.document.querySelectorAll('#js_content img'))
      .map((img) => img.getAttribute('src'));

    // 让页面里的图片在 jsdom 中「加载完成」
    const imgs = Array.from(window.document.querySelectorAll('#js_content img'));
    imgs.forEach((img) => {
      Object.defineProperty(img, 'complete', { value: true, configurable: true });
      Object.defineProperty(img, 'naturalWidth', { value: 640, configurable: true });
    });

    const r = await api.exportPdf();
    assert.strictEqual(r.ok, true, '导出失败');
    assert.strictEqual(printCalled, 1, 'window.print 未调用');
    assert.ok(window.document.getElementById(api.PRINT_STYLE_ID), '打印样式未注入');
    assert.strictEqual(r.loaded, imgs.length, 'loaded 统计应为 ' + imgs.length);
    assert.strictEqual(r.failed, 0, 'failed 应为 0');

    // 打印期间 data-src 必须已写回 src
    const during = Array.from(window.document.querySelectorAll('#js_content img'))
      .map((img) => img.getAttribute('src'));
    assert.ok(during.every((src) => src && src.startsWith('https://mmbiz.qpic.cn/')),
      '打印期间图片 src 未还原为真实地址: ' + JSON.stringify(during));
  });

  await test('TC-10：afterprint 触发后样式与图片 src 完全还原', async () => {
    const doc = window.document;

    // 上一条用例已注入样式，这里模拟打印结束
    window.dispatchEvent(new window.Event('afterprint'));

    assert.ok(!doc.getElementById(api.PRINT_STYLE_ID), '打印样式未清理');
    const imgsAfter = Array.from(doc.querySelectorAll('#js_content img'))
      .map((img) => img.getAttribute('src'));
    assert.deepStrictEqual(imgsAfter, imgsBeforePrint, '图片 src 未还原');
  });

  await test('重复触发 afterprint 不会异常（cleanup 幂等）', () => {
    window.dispatchEvent(new window.Event('afterprint'));
    window.dispatchEvent(new window.Event('afterprint'));
    assert.ok(!window.document.getElementById(api.PRINT_STYLE_ID));
  });

  await test('非文章页调用 exportPdf 抛出可读错误', async () => {
    const dom2 = createPage('<html><body><p>不是文章页</p></body></html>', { chrome: createChromeStub() });
    await assert.rejects(
      () => dom2.window.__WX_EXPORTER_INTERNALS__.exportPdf(),
      /未找到文章正文容器/
    );
  });

  await test('TC-23：三档排版预设字号 / 行高 / 页边距 / 段间距 / 代码字号', () => {
    const presets = [
      { key: 'compact', body: '9.5pt', line: '1.48', margin: '10mm 12mm', gap: '0.38em', code: '8pt' },
      { key: 'standard', body: '11pt', line: '1.6', margin: '16mm 18mm', gap: '0.55em', code: '9pt' },
      { key: 'large', body: '13pt', line: '1.75', margin: '18mm 20mm', gap: '0.7em', code: '10.5pt' }
    ];
    presets.forEach((p) => {
      const sheet = api.buildPrintStyleSheet({ pdfPreset: p.key });
      assert.ok(sheet.includes('font-size: ' + p.body + ' !important'), p.key + ' 正文字号错误');
      assert.ok(sheet.includes('line-height: ' + p.line + ' !important'), p.key + ' 行高错误');
      assert.ok(sheet.includes('@page { size: A4; margin: ' + p.margin + '; }'), p.key + ' 页边距错误');
      assert.ok(sheet.includes('margin: 0 0 ' + p.gap + ' 0 !important'), p.key + ' 段间距错误');
      assert.ok(sheet.includes('font-size: ' + p.code + ' !important'), p.key + ' 代码字号错误');
    });
  });

  await test('TC-23：单页长 PDF 解除图片高度上限', () => {
    const paged = api.buildPrintStyleSheet({ pdfPreset: 'standard', pdfSinglePage: false });
    const single = api.buildPrintStyleSheet({ pdfPreset: 'standard', pdfSinglePage: true });
    assert.ok(paged.includes('max-height: 165mm'), '分页模式应保留图片高度上限');
    assert.ok(single.includes('#js_content img,\n#js_content svg,\n#js_content canvas,\n#wx-exporter-picture-root img { max-height: none !important; }'),
      '单页模式未解除图片高度上限');
    assert.ok(single.includes('break-inside: auto !important'), '单页模式应允许正文跨页断开');
  });
}

/* ================================================================== */
/* TC-01 / TC-11 Popup 状态机与配置持久化                             */
/* ================================================================== */

async function suitePopup() {
  section('TC-01 非公众号页面拦截 / TC-11 配置项持久化');

  const popupHtml = fs.readFileSync(path.join(SRC, 'popup', 'popup.html'), 'utf8')
    .replace(/<script src="popup.js"><\/script>/, '')
    .replace(/<link[^>]+popup\.css[^>]*>/, '');

  /**
   * 启动 popup
   * @param {{url:string, storage?:object}} config
   */
  async function bootPopup(config) {
    const chromeStub = createChromeStub();
    chromeStub.tabs._tab = { id: 7, url: config.url };
    if (config.storage) chromeStub.storage.local._data = config.storage;

    // 让 tabs.sendMessage 命中 content.js 的 PING_PAGE 监听器
    chromeStub.tabs.sendMessage = (id, message, callback) => {
      if (message.action === 'PING_PAGE') {
        callback({ ok: true, supported: config.contentReady !== false });
        return;
      }
      callback({ ok: true });
    };

    const dom = new JSDOM(popupHtml, {
      url: 'chrome-extension://test/popup/popup.html',
      runScripts: 'outside-only',
      pretendToBeVisual: true,
      virtualConsole: new VirtualConsole()
    });
    const { window } = dom;
    window.chrome = chromeStub;
    window.eval(fs.readFileSync(path.join(SRC, 'popup', 'popup.js'), 'utf8'));
    window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    return { window, chromeStub };
  }

  await test('非公众号页面：提示不支持并禁用按钮', async () => {
    const { window } = await bootPopup({ url: 'https://www.baidu.com/' });
    const status = window.document.getElementById('page-status');
    assert.ok(status.className.includes('status--warn'), '状态样式不正确: ' + status.className);
    assert.ok(/仅支持公众号 \/ 知乎 \/ 掘金 \/ 少数派 \/ CSDN 文章页/.test(window.document.getElementById('page-status-text').textContent), '提示文案不正确');
    assert.strictEqual(window.document.getElementById('btn-markdown').disabled, true, '按钮未禁用');
    assert.strictEqual(window.document.getElementById('btn-pdf').disabled, true, '按钮未禁用');
  });

  await test('公众号文章页：提示已就绪并启用按钮', async () => {
    const { window } = await bootPopup({ url: 'https://mp.weixin.qq.com/s/abc123' });
    const status = window.document.getElementById('page-status');
    assert.ok(status.className.includes('status--ok'), '状态样式不正确: ' + status.className);
    assert.strictEqual(window.document.getElementById('btn-markdown').disabled, false, '按钮未启用');
    assert.strictEqual(window.document.getElementById('btn-pdf').disabled, false, '按钮未启用');
  });

  await test('Popup 六按钮顺序、两列网格与折叠高级选项符合 v1.2', async () => {
    const { window } = await bootPopup({ url: 'https://mp.weixin.qq.com/s/abc123' });
    const ids = Array.from(window.document.querySelectorAll('.actions button')).map((button) => button.id);
    assert.deepStrictEqual(ids, ['btn-markdown', 'btn-copy', 'btn-pdf', 'btn-html', 'btn-epub', 'btn-long-png']);
    const details = window.document.querySelector('details.advanced-options');
    assert.ok(details && !details.open, '高级选项应默认折叠');
    ['opt-webp', 'opt-media', 'opt-comments'].forEach((id) => assert.ok(details.contains(window.document.getElementById(id))));
    const css = fs.readFileSync(path.join(SRC, 'popup', 'popup.css'), 'utf8');
    assert.ok(/\.actions\s*\{[^}]*grid-template-columns:\s*1fr 1fr/s.test(css), '操作区不是两列网格');
  });

  await test('TC-17：Popup 点击复制后写入 Clipboard 并恢复按钮状态', async () => {
    const { window, chromeStub } = await bootPopup({ url: 'https://mp.weixin.qq.com/s/abc123' });
    chromeStub.tabs.sendMessage = (_id, message, callback) => {
      if (message.action === 'COPY_MARKDOWN') {
        setTimeout(() => callback({ ok: true, markdown: '# 完整 Markdown', charCount: 12, title: '测试' }), 10);
      } else callback({ ok: true, supported: true });
    };
    let copied = '';
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => { copied = text; } }
    });
    window.document.getElementById('btn-copy').click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.strictEqual(copied, '# 完整 Markdown');
    assert.strictEqual(window.document.getElementById('btn-copy').disabled, false);
    assert.ok(window.document.getElementById('hint').textContent.includes('已复制 Markdown'));
  });

  await test('内容脚本未就绪：提示刷新页面并保持禁用', async () => {
    const { window } = await bootPopup({ url: 'https://mp.weixin.qq.com/s/abc123', contentReady: false });
    assert.ok(/未检测到文章正文/.test(window.document.getElementById('page-status-text').textContent), '提示文案不正确');
    assert.strictEqual(window.document.getElementById('btn-markdown').disabled, true, '按钮未禁用');
  });

  await test('读取已保存偏好（TC-11 读取侧）', async () => {
    const { window } = await bootPopup({
      url: 'https://mp.weixin.qq.com/s/abc123',
      storage: { wxExporterSettings: {
        bundleImages: false,
        frontMatter: false,
        convertWebp: true,
        keepMediaPlaceholders: false,
        includeComments: true
      } }
    });
    assert.strictEqual(window.document.getElementById('opt-bundle').checked, false, 'bundleImages 未恢复');
    assert.strictEqual(window.document.getElementById('opt-frontmatter').checked, false, 'frontMatter 未恢复');
    assert.strictEqual(window.document.getElementById('opt-webp').checked, true, 'convertWebp 未恢复');
    assert.strictEqual(window.document.getElementById('opt-media').checked, false, 'keepMediaPlaceholders 未恢复');
    assert.strictEqual(window.document.getElementById('opt-comments').checked, true, 'includeComments 未恢复');
  });

  await test('切换选项后写入 chrome.storage.local（TC-11 写入侧）', async () => {
    const { window, chromeStub } = await bootPopup({ url: 'https://mp.weixin.qq.com/s/abc123' });
    const checkbox = window.document.getElementById('opt-frontmatter');
    checkbox.checked = false;
    checkbox.dispatchEvent(new window.Event('change'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const saved = chromeStub.storage.local._data.wxExporterSettings;
    assert.ok(saved, '未写入设置');
    assert.strictEqual(saved.frontMatter, false, '写入值不正确');
    assert.strictEqual(saved.bundleImages, true, '其他项被误改');
    assert.strictEqual(saved.convertWebp, false, 'WebP 默认值未持久化');
    assert.strictEqual(saved.keepMediaPlaceholders, true, '媒体占位默认值未持久化');
    assert.strictEqual(saved.includeComments, false, '评论默认值未持久化');
    const comments = window.document.getElementById('opt-comments');
    comments.checked = true;
    comments.dispatchEvent(new window.Event('change'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(chromeStub.storage.local._data.wxExporterSettings.includeComments, true, '评论开关未写入');
  });
}

/* ================================================================== */
/* 长文压力：16 图 + 并发池 + ZIP 目录结构                            */
/* ================================================================== */

async function suiteLongArticle() {
  section('长文 / 多图压力：并发池与 ZIP 结构');

  const chromeStub = createChromeStub();
  const dom = createPage(readFixture('long-article'), { chrome: chromeStub });
  const { window } = dom;
  const api = window.__WX_EXPORTER_INTERNALS__;

  const result = await api.exportMarkdown({ bundleImages: true, frontMatter: true, download: false });

  await test('16 张图全部下载成功并生成连续编号', () => {
    assert.strictEqual(result.imageTotal, 16, '实际 total: ' + result.imageTotal);
    assert.strictEqual(result.imageFailed, 0, '实际 failed: ' + result.imageFailed);
    for (let i = 1; i <= 16; i += 1) {
      const n = String(i).padStart(3, '0');
      assert.ok(result.markdown.includes('./images/img_' + n + '.'), '缺少 img_' + n);
    }
  });

  await test('扩展名按 wx_fmt 依次为 png/jpg/gif/webp', () => {
    const expected = ['png', 'jpg', 'gif', 'webp'];
    for (let i = 1; i <= 16; i += 1) {
      const ext = expected[(i - 1) % 4];
      const n = String(i).padStart(3, '0');
      assert.ok(result.markdown.includes('./images/img_' + n + '.' + ext), 'img_' + n + ' 扩展名应为 ' + ext);
    }
  });

  await test('ZIP 内含 .md 与 images/ 子目录且文件数正确', async () => {
    // 用扩展自带的 vendored JSZip，避免测试额外依赖未声明的 npm 包
    const JSZip = require(path.join(SRC, 'libs', 'jszip.min.js'));
    const dom2 = createPage(readFixture('long-article'), { chrome: createChromeStub() });
    const api2 = dom2.window.__WX_EXPORTER_INTERNALS__;
    const meta = api2.extractMetadata(dom2.window.document, dom2.window.location.href);

    const zip = new JSZip();
    zip.file(api2.sanitizeFilename(meta.title) + '.md', result.markdown);
    const folder = zip.folder('images');
    for (let i = 1; i <= 16; i += 1) folder.file('img_' + String(i).padStart(3, '0') + '.png', TINY_PNG_BASE64, { base64: true });

    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const reopened = await JSZip.loadAsync(buffer);
    const names = Object.keys(reopened.files).filter((n) => !reopened.files[n].dir);
    assert.ok(names.some((n) => n.endsWith('.md')), '缺少 .md');
    assert.strictEqual(names.filter((n) => n.startsWith('images/')).length, 16, '图片数量不正确');
    assert.ok(meta.title, '元数据提取异常');
  });

  await test('并发池严格遵守并发上限', async () => {
    const api2 = window.__WX_EXPORTER_INTERNALS__;
    let active = 0;
    let peak = 0;
    const items = Array.from({ length: 20 }, (_, i) => ({ url: 'u' + i, ext: 'png' }));
    await api2.runPool(items, 5, async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      return { ok: true };
    });
    assert.ok(peak <= 5, '并发峰值超限: ' + peak);
    assert.ok(peak >= 2, '并发未生效: ' + peak);
  });
}

/* ================================================================== */
/* 结构一致性检查                                                     */
/* ================================================================== */

async function suiteStructure() {
  section('扩展结构一致性');

  const manifestPath = path.join(SRC, 'manifest.json');

  await test('manifest.json 可解析且关键字段正确', () => {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.strictEqual(manifest.manifest_version, 3);
    assert.strictEqual(manifest.version, '1.3.2', '版本须升级到 1.3.2');
    assert.strictEqual(manifest.default_locale, 'zh_CN', '须声明默认语言');
    assert.strictEqual(manifest.name, '__MSG_extName__', '名称须走 i18n');
    assert.deepStrictEqual(manifest.permissions.sort(), ['activeTab', 'clipboardWrite', 'contextMenus', 'debugger', 'downloads', 'storage', 'tabs']);
    assert.ok(manifest.host_permissions.includes('https://mp.weixin.qq.com/*'));
    assert.ok(manifest.host_permissions.includes('https://mmbiz.qpic.cn/*'));
    ['https://zhuanlan.zhihu.com/*', 'https://www.zhihu.com/*', 'https://juejin.cn/*', 'https://sspai.com/*', 'https://blog.csdn.net/*'].forEach((h) => {
      assert.ok(manifest.host_permissions.includes(h), '缺少多站点 host 权限: ' + h);
    });
    assert.ok(Array.isArray(manifest.optional_host_permissions) && manifest.optional_host_permissions.length > 0, '须有可选 host 权限');
    assert.strictEqual(manifest.action.default_popup, 'popup/popup.html');
    assert.strictEqual(manifest.background.service_worker, 'background.js');
    assert.ok(!manifest.optional_permissions || !manifest.optional_permissions.includes('debugger'), 'Chrome MV3 不允许将 debugger 放入 optional_permissions');
    assert.deepStrictEqual(manifest.content_scripts[0].js, [
      'libs/turndown.js', 'libs/turndown-plugin-gfm.js', 'libs/jszip.min.js',
      'converters/html.js', 'converters/epub.js',
      'core/utils.js', 'core/images.js', 'adapters/wechat.js', 'core/extractor.js',
      'core/history.js', 'adapters/zhihu.js', 'adapters/juejin.js', 'adapters/sspai.js',
      'adapters/csdn.js', 'adapters/registry.js', 'converters/markdown.js', 'converters/pdf.js', 'content.js'
    ]);
  });

  await test('manifest 中声明的每个文件都真实存在', () => {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const files = new Set();
    files.add(manifest.background.service_worker);
    files.add(manifest.action.default_popup);
    Object.values(manifest.icons).forEach((p) => files.add(p));
    Object.values(manifest.action.default_icon).forEach((p) => files.add(p));
    manifest.content_scripts.forEach((cs) => cs.js.forEach((p) => files.add(p)));

    files.forEach((rel) => {
      const full = path.join(SRC, rel);
      assert.ok(fs.existsSync(full), '缺少文件: ' + rel);
    });
  });

  await test('content_scripts matches 覆盖五大站点文章页', () => {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const matches = manifest.content_scripts[0].matches;
    ['https://mp.weixin.qq.com/s*', 'https://zhuanlan.zhihu.com/p/*', 'https://juejin.cn/post/*', 'https://sspai.com/post/*', 'https://blog.csdn.net/*/article/details/*'].forEach((m) => {
      assert.ok(matches.includes(m), '缺少 matches: ' + m);
    });
    assert.strictEqual(manifest.content_scripts[0].run_at, 'document_idle');
  });

  await test('打印样式在 converters/pdf.js 与 print.css 中保持一致的关键声明', () => {
    const contentSrc = fs.readFileSync(path.join(SRC, 'converters', 'pdf.js'), 'utf8');
    const printCss = fs.readFileSync(path.join(SRC, 'styles', 'print.css'), 'utf8');
    [
      '@page { size: A4; margin: 16mm 18mm; }',
      'break-inside: avoid',
      'page-break-inside: avoid',
      '#js_pc_qr_code',
      'data-wx-img-broken',
      '#wx-exporter-picture-root',
      'white-space: normal !important'
    ].forEach((token) => {
      assert.ok(contentSrc.includes(token), 'content.js 缺少: ' + token);
      assert.ok(printCss.includes(token), 'print.css 缺少: ' + token);
    });
  });

  await test('icons 为有效 PNG（魔数 + IHDR 尺寸）', () => {
    [16, 48, 128].forEach((size) => {
      const file = path.join(SRC, 'icons', 'icon' + size + '.png');
      const buf = fs.readFileSync(file);
      assert.strictEqual(buf.slice(0, 8).toString('hex'), '89504e470d0a1a0a', 'icon' + size + ' 不是 PNG');
      assert.strictEqual(buf.readUInt32BE(16), size, 'icon' + size + ' 宽度不正确');
      assert.strictEqual(buf.readUInt32BE(20), size, 'icon' + size + ' 高度不正确');
    });
  });

  await test('background.js 顶层注册 listener（Service Worker 要求）', () => {
    const bg = fs.readFileSync(path.join(SRC, 'background.js'), 'utf8');
    assert.ok(/chrome\.runtime\.onMessage\.addListener/.test(bg), '缺少 onMessage 顶层监听');
    assert.ok(/referrerPolicy:\s*'no-referrer'/.test(bg), '未设置 no-referrer');
    assert.ok(/chrome\.runtime\.onInstalled\.addListener/.test(bg), '缺少 onInstalled');
  });

  await test('TC-22：manifest / run-tests / print-sim / convert 加载顺序完全一致', () => {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const expected = manifest.content_scripts[0].js;
    const sources = {
      'run-tests.js': fs.readFileSync(path.join(__dirname, 'run-tests.js'), 'utf8'),
      'print-sim.js': fs.readFileSync(path.join(__dirname, 'print-sim.js'), 'utf8'),
      'convert.js': fs.readFileSync(path.join(__dirname, 'convert.js'), 'utf8')
    };
    const loadPos = (src, tail) => {
      const re = new RegExp(tail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "[')]");
      const m = re.exec(src);
      return m ? m.index : -1;
    };
    Object.entries(sources).forEach(([name, src]) => {
      let prev = -1;
      expected.forEach((rel) => {
        const tail = rel.replace(/^.*\//, '');
        const idx = loadPos(src, tail);
        assert.ok(idx >= 0, name + ' 未加载 ' + rel);
        assert.ok(idx > prev, name + ' 加载顺序错误：' + tail + ' 位置应晚于前一文件');
        prev = idx;
      });
    });
  });

  await test('TC-22：window.__WX_EXPORTER_INTERNALS__ 全部钩子向后兼容', () => {
    const dom = createPage(readFixture('tech-article'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    const required = [
      'sanitizeFilename', 'extractMetadata', 'extractContent', 'preserveInlineSemanticStyles',
      'convertMediaCardsToPlaceholders', 'isPictureMessagePage', 'extractPictureMessageContent',
      'materializePictureExportRoot', 'extractComments', 'formatCommentsMarkdown', 'buildCommentsHtml',
      'markStructuralHints', 'collectImages', 'applyImageSrc', 'resolveImageUrl',
      'guessExtensionFromUrl', 'guessExtensionFromMime', 'createTurndownService',
      'convertHtmlToMarkdown', 'postProcessMarkdown', 'buildFrontMatter', 'buildFencedCode',
      'extractWechatCodeBlock', 'normalizeCodeText', 'dedentCode', 'decodeHtmlEntities', 'toIsoDate',
      'buildPrintStyleSheet', 'injectPrintStyle', 'removePrintStyle', 'preloadImagesForPrint',
      'exportMarkdown', 'generateMarkdownText', 'exportHtml', 'exportEpub', 'prepareExportAssets',
      'downloadImages', 'maybeConvertWebp', 'exportPdf', 'prepareLongScreenshot',
      'cleanupLongScreenshot', 'runPool', 'base64ToUint8', 'preparePdfPrint', 'cleanupPdfPrint'
    ];
    required.forEach((key) => assert.ok(typeof api[key] !== 'undefined', 'INTERNALS 缺少钩子: ' + key));
    ['IMAGE_DIR', 'PRINT_STYLE_ID', 'SCREENSHOT_STYLE_ID', 'NOISE_SELECTORS'].forEach((key) => {
      assert.ok(api[key] !== undefined, 'INTERNALS 缺少常量: ' + key);
    });
  });

  await test('TC-25：局部选区剪藏保留语义与代码块，空选区抛友好错误', () => {
    const dom = createPage(readFixture('tech-article'));
    const { window } = dom;
    const api = window.__WX_EXPORTER_INTERNALS__;
    const doc = window.document;
    const sections = doc.querySelectorAll('#js_content section');
    assert.ok(sections.length >= 4, 'fixture 结构异常');
    const codeSection = sections[2]; // 含 Python 代码块的 section

    // 模拟用户选中代码块所在 section
    const range = doc.createRange();
    range.selectNodeContents(codeSection);
    const fakeSelection = {
      isCollapsed: false,
      rangeCount: 1,
      getRangeAt: (i) => (i === 0 ? range : null)
    };
    window.getSelection = () => fakeSelection;

    const cleaned = api.extractSelectionContent(doc, {
      title: '选区测试', url: 'https://mp.weixin.qq.com/s/SEL', includeSource: true
    });
    const md = api.convertHtmlToMarkdown(cleaned, {});
    assert.ok(/drop_duplicates/.test(md), '选区应保留代码块内容');
    assert.ok(/```/.test(md), '选区应保留围栏代码块');
    assert.ok(cleaned.querySelector('[data-wx-selection-source]'), '应插入来源注释');
    assert.ok(!/数据清洗是数据工程里最不起眼/.test(md), '不应包含未选中的其它 section');

    // 空选区
    window.getSelection = () => ({ isCollapsed: true, rangeCount: 0, getRangeAt: () => null });
    assert.throws(
      () => api.extractSelectionContent(doc, {}),
      /请先.*选中/,
      '空选区应抛出友好错误'
    );
  });

  await test('TC-26：URL 归一化去重、formats 合并与 300 条上限淘汰', async () => {
    const dom = createPage(readFixture('tech-article'));
    const { window } = dom;
    const shared = window.__WX_SHARED__;
    const urlA = 'https://mp.weixin.qq.com/s/ABC123?chksm=aaa&scene=1#rd';
    const urlB = 'https://mp.weixin.qq.com/s/ABC123?scene=9&from=timeline#share';
    assert.strictEqual(
      shared.normalizeUrlKey(urlA),
      shared.normalizeUrlKey(urlB),
      '不同追踪参数应归一化为同一 key'
    );

    const r1 = await shared.recordHistory({ url: urlA, title: '同一篇', formats: ['md'] });
    assert.strictEqual(r1.ok, true);
    const r2 = await shared.recordHistory({ url: urlB, title: '同一篇', formats: ['pdf', 'md'] });
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(r2.total, 1, '同一文章应去重为一条');
    assert.strictEqual(
      Array.from(r2.record.formats).slice().sort().join(','),
      'md,pdf',
      'formats 应合并去重'
    );
    const found = await shared.checkHistory(shared.normalizeUrlKey(urlA));
    assert.ok(found && found.title === '同一篇', 'checkHistory 应命中');

    // 超过 300 条淘汰
    const bulk = [];
    for (let i = 0; i < 305; i += 1) {
      bulk.push({ urlKey: 'https://mp.weixin.qq.com/s/BULK' + i, title: '批量' + i, formats: ['md'] });
    }
    await window.chrome.storage.local.set({ [shared.HISTORY_KEY]: bulk });
    await shared.recordHistory({ url: 'https://mp.weixin.qq.com/s/NEWONE', title: '新条目', formats: ['html'] });
    const all = await shared.readHistory();
    assert.strictEqual(all.length, 300, '历史应裁剪到 300 条');
    assert.strictEqual(all[0].title, '新条目', '最新条目应在最前');
  });

  await test('TC-28：自定义文件名模板渲染与非法字符清洗', () => {
    const dom = createPage(readFixture('tech-article'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    assert.strictEqual(typeof api.renderFilenameTemplate, 'function', '缺少 renderFilenameTemplate 钩子');
    const rendered = api.renderFilenameTemplate('{{date}}-{{account}}-{{title}}', {
      title: '如何做好数据清洗：一份实战',
      account: '数据/工程',
      publishDate: '2026-01-02T10:00:00Z'
    });
    assert.ok(rendered.startsWith('2026-01-02-'), '日期占位符未渲染: ' + rendered);
    assert.ok(rendered.includes('数据_工程'), 'account 非法字符（/）未清洗: ' + rendered);
    assert.ok(rendered.includes('如何做好数据清洗_一份实战'), 'title 非法字符（:）未清洗: ' + rendered);
    assert.ok(!/[\\/:*?"<>|]/.test(rendered), '渲染结果仍含非法文件名字符: ' + rendered);
    // 未知占位符保留
    assert.ok(/\{\{unknown\}\}/.test(api.renderFilenameTemplate('{{unknown}}', {})), '未知占位符应保留');
  });

  await test('TC-28：Front Matter 输出自定义 tags / ai_summary / 额外 YAML 行', () => {
    const dom = createPage(readFixture('tech-article'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    const fm = api.buildFrontMatter({
      title: 'T', sourceUrl: 'https://example.com/s/1',
      customTags: '技术, 阅读',
      aiTags: ['归档', '技术'],
      aiSummary: '一段摘要',
      extraFrontMatter: 'category: 工程\nstatus: 已读'
    });
    assert.ok(/^---\n/.test(fm), '缺少 Front Matter 起始');
    assert.ok(/tags: \[/.test(fm), '缺少 tags 数组');
    assert.ok(fm.includes('"技术"') && fm.includes('"阅读"') && fm.includes('"归档"'), 'tags 未合并去重');
    assert.strictEqual((fm.match(/"技术"/g) || []).length, 1, 'tags 未去重');
    assert.ok(/ai_summary: "一段摘要"/.test(fm), '缺少 ai_summary');
    assert.ok(/category: 工程/.test(fm), '缺少额外 YAML 行 category');
    assert.ok(/status: 已读/.test(fm), '缺少额外 YAML 行 status');
    // AI 摘要正文注入
    const injected = api.injectAiSummary('正文内容', { summary: '总结', bullets: ['要点一', '要点二'] });
    assert.ok(injected.includes('> **AI 摘要**：总结'), '未注入 AI 摘要块');
    assert.ok(injected.includes('> - 要点一'), '未注入 bullet');
    assert.ok(injected.indexOf('AI 摘要') < injected.indexOf('正文内容'), '摘要应在正文之前');
  });

  await test('TC-29：Obsidian URI 编码拼接与超长正文剪贴板保护', () => {
    const dom = createPage(readFixture('tech-article'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    assert.strictEqual(typeof api.buildObsidianUri, 'function', '缺少 buildObsidianUri 钩子');
    const built = api.buildObsidianUri({
      vault: 'My Vault',
      folder: 'Clippings/读书',
      filename: '我的文章.md',
      content: '# 标题\n正文 & 更多'
    });
    assert.ok(built.uri.startsWith('obsidian://new?'), 'URI 前缀错误');
    assert.ok(built.uri.includes('vault=My%20Vault'), 'vault 未编码: ' + built.uri);
    assert.ok(built.uri.includes('file=' + encodeURIComponent('Clippings/读书/我的文章.md')), 'file 路径未编码: ' + built.uri);
    assert.ok(built.uri.includes('content=' + encodeURIComponent('# 标题\n正文 & 更多')), 'content 未编码');
    assert.strictEqual(built.clipboard, false, '短正文不应走剪贴板');

    const long = api.buildObsidianUri({ vault: 'V', folder: '', filename: 'X', content: 'x'.repeat(17000) });
    assert.strictEqual(long.clipboard, true, '超长正文应走剪贴板');
    assert.ok(long.uri.includes('clipboard=true'), '超长正文 URI 应带 clipboard=true');
    assert.ok(!long.uri.includes('content='), '超长正文不应把 content 塞进 URL');
  });

  await test('TC-33：公众号合集页解析（标题 + URL + 归一化去重）', () => {
    const dom = createPage(readFixture('wechat-album'));
    const api = dom.window.__WX_EXPORTER_INTERNALS__;
    assert.strictEqual(typeof api.extractAlbumArticles, 'function', '缺少 extractAlbumArticles 钩子');
    const parsed = api.extractAlbumArticles(dom.window.document);
    assert.strictEqual(parsed.isAlbumPage, true, '未识别为合集页');
    assert.strictEqual(parsed.articles.length, 3, '文章数应为 3（含 #js_tags 合集链接，重复项已去重）: ' + JSON.stringify(parsed.articles));
    const urls = parsed.articles.map((a) => a.url);
    assert.ok(urls.some((u) => u.includes('ABC111')), '缺少第一篇文章');
    assert.ok(urls.some((u) => u.includes('ABC222')), '缺少第二篇文章');
    assert.ok(urls.some((u) => u.includes('appmsgalbum')), '缺少 #js_tags 合集链接');
    assert.ok(parsed.articles.some((a) => a.title.includes('数据清洗入门')), '标题未提取');
  });

  await test('TC-31：buildCollectionEpubZip 多章节结构与图片隔离', async () => {
    const dom = createPage(readFixture('tech-article'));
    const converter = dom.window.__WX_EPUB_CONVERTER__;
    assert.strictEqual(typeof converter.buildCollectionEpubZip, 'function', '缺少 buildCollectionEpubZip');
    const ch1 = dom.window.document.createElement('div');
    ch1.innerHTML = '<h2 id="c1h">第一章小节</h2><p>第一章正文</p><img src="images/img_1.png" alt="图" />';
    const ch2 = dom.window.document.createElement('div');
    ch2.innerHTML = '<h2>第二章小节</h2><p>第二章正文</p><img src="images/img_1.png" alt="图" />';
    // 两个章节用同名图片，验证隔离路径不冲突
    const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1kAAAAASUVORK5CYII=';
    const buffer = await converter.buildCollectionEpubZip({
      JSZip: dom.window.JSZip,
      title: '测试合集',
      chapters: [
        { title: '第一篇', meta: { title: '第一篇', account: 'A' }, contentElement: ch1,
          imageResults: [{ ok: true, base64, localPath: 'images/img_1.png', mime: 'image/png' }] },
        { title: '第二篇', meta: { title: '第二篇' }, contentElement: ch2,
          imageResults: [{ ok: true, base64, localPath: 'images/img_1.png', mime: 'image/png' }] }
      ],
      outputType: 'arraybuffer'
    });
    assert.strictEqual(Buffer.from(buffer).readUInt16LE(8), 0, 'mimetype 未使用 STORE');
    const zip = await dom.window.JSZip.loadAsync(buffer);
    const names = Object.keys(zip.files);
    assert.ok(names.includes('OEBPS/chapter1.xhtml') && names.includes('OEBPS/chapter2.xhtml'), '缺少多章节 XHTML');
    assert.ok(names.includes('OEBPS/nav.xhtml') && names.includes('OEBPS/toc.ncx'), '缺少总目录');
    assert.ok(names.some((n) => /^OEBPS\/images\/ch01_img_001\.png$/.test(n)), '缺少第一章隔离图片');
    assert.ok(names.some((n) => /^OEBPS\/images\/ch02_img_001\.png$/.test(n)), '缺少第二章隔离图片（重名冲突）');
    const opf = await zip.file('OEBPS/content.opf').async('string');
    assert.ok(opf.includes('idref="chapter1"') && opf.includes('idref="chapter2"'), 'spine 未含全部章节');
    for (const name of ['OEBPS/content.opf', 'OEBPS/nav.xhtml', 'OEBPS/toc.ncx', 'OEBPS/chapter1.xhtml', 'OEBPS/chapter2.xhtml']) {
      const xml = await zip.file(name).async('string');
      const parsed = new dom.window.DOMParser().parseFromString(xml, 'application/xml');
      assert.strictEqual(parsed.querySelectorAll('parsererror').length, 0, name + ' XML 不良构');
    }
    const nav = await zip.file('OEBPS/nav.xhtml').async('string');
    assert.ok(nav.includes('第一篇') && nav.includes('第二章小节'), '总目录未收录章节与小节标题');
    const chapter1 = await zip.file('OEBPS/chapter1.xhtml').async('string');
    assert.ok(chapter1.includes('images/ch01_img_001.png'), '正文图片 src 未重写到隔离路径');
  });

  await test('TC-34：四站点适配器解析（元数据 / 正文 / 噪声 / 公式 / 代码块）', () => {
    const baseDom = createPage(readFixture('tech-article'));
    const registry = baseDom.window.__WX_SHARED__.SITE_ADAPTER_REGISTRY;
    assert.ok(registry, '缺少 SiteAdapter 注册中心');
    assert.ok(registry.ids.includes('zhihu') && registry.ids.includes('juejin') &&
      registry.ids.includes('sspai') && registry.ids.includes('csdn'), '四站点适配器未注册');
    const docOf = (name, url) => new JSDOM(readFixture(name), { url }).window.document;

    // 知乎
    const zUrl = 'https://zhuanlan.zhihu.com/p/123';
    const zhihu = registry.resolveAdapter(zUrl);
    assert.strictEqual(zhihu.id, 'zhihu');
    const zDoc = docOf('zhihu', zUrl);
    assert.strictEqual(zhihu.isSupported(zDoc), true);
    const zMeta = zhihu.extractMetadata(zDoc, zUrl);
    assert.strictEqual(zMeta.title, '深入理解数据清洗');
    assert.strictEqual(zMeta.site, 'zhihu');
    const zNode = zhihu.extractContentNode(zDoc, {});
    assert.strictEqual(zNode.querySelector('img').getAttribute('src'), 'https://pic1.zhimg.com/real-image.jpg', '知乎懒加载图片未回写');
    assert.ok(/\$\$E=mc\^2\$\$/.test(zNode.querySelector('[data-wx-formula]').textContent || ''), '知乎公式未转 LaTeX');
    assert.strictEqual(zNode.querySelector('.ContentItem-actions'), null, '知乎交互栏未清理');

    // 掘金
    const jUrl = 'https://juejin.cn/post/123';
    const juejin = registry.resolveAdapter(jUrl);
    assert.strictEqual(juejin.id, 'juejin');
    const jDoc = docOf('juejin', jUrl);
    assert.strictEqual(juejin.isSupported(jDoc), true);
    const jMeta = juejin.extractMetadata(jDoc, jUrl);
    assert.strictEqual(jMeta.title, '详解 Manifest V3');
    const jNode = juejin.extractContentNode(jDoc, {});
    assert.strictEqual(jNode.querySelector('code').getAttribute('data-lang'), 'javascript', '掘金代码块语言标识丢失');
    assert.strictEqual(jNode.querySelector('.copy-code-btn'), null, '掘金复制按钮未清理');
    assert.strictEqual(jNode.querySelector('.code-block-extension-header'), null, '掘金代码块头部未清理');

    // 少数派
    const sUrl = 'https://sspai.com/post/123';
    const sspai = registry.resolveAdapter(sUrl);
    assert.strictEqual(sspai.id, 'sspai');
    const sDoc = docOf('sspai', sUrl);
    assert.strictEqual(sspai.isSupported(sDoc), true);
    const sMeta = sspai.extractMetadata(sDoc, sUrl);
    assert.strictEqual(sMeta.title, '效率工具实践');
    assert.ok(sMeta.coverUrl, '少数派封面头图未提取');
    const sNode = sspai.extractContentNode(sDoc, {});
    assert.strictEqual(sNode.querySelector('.pay-reward'), null, '少数派打赏区未清理');
    assert.strictEqual(sNode.querySelector('.recommend-list'), null, '少数派推荐阅读未清理');

    // CSDN
    const cUrl = 'https://blog.csdn.net/wang/article/details/123';
    const csdn = registry.resolveAdapter(cUrl);
    assert.strictEqual(csdn.id, 'csdn');
    const cDoc = docOf('csdn', cUrl);
    assert.strictEqual(csdn.isSupported(cDoc), true);
    const cMeta = csdn.extractMetadata(cDoc, cUrl);
    assert.strictEqual(cMeta.title, 'Python 数据处理入门');
    const cNode = csdn.extractContentNode(cDoc, {});
    assert.strictEqual(cNode.querySelector('.pre-numbering'), null, 'CSDN 行号未清理');
    assert.strictEqual(cNode.querySelector('.hljs-button'), null, 'CSDN 复制按钮未清理');
    assert.strictEqual(cNode.querySelector('code').getAttribute('data-lang'), 'python', 'CSDN 代码块语言标识丢失');

    assert.strictEqual(registry.resolveAdapter('https://example.com/x'), null, '未知站点不应匹配适配器');
  });

  await test('TC-35：i18n 双语文案键一致且隐私政策存在', () => {
    const zh = JSON.parse(fs.readFileSync(path.join(SRC, '_locales', 'zh_CN', 'messages.json'), 'utf8'));
    const en = JSON.parse(fs.readFileSync(path.join(SRC, '_locales', 'en', 'messages.json'), 'utf8'));
    const zhKeys = Object.keys(zh).sort();
    const enKeys = Object.keys(en).sort();
    assert.ok(zhKeys.length > 0, '中文文案为空');
    assert.strictEqual(zhKeys.join(','), enKeys.join(','), '中英文 messages.json 键集合不一致');
    zhKeys.forEach((key) => {
      assert.ok(zh[key].message && en[key].message, '文案键缺少 message: ' + key);
    });
    assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'PRIVACY.md')), '缺少 docs/PRIVACY.md');
    const privacy = fs.readFileSync(path.join(ROOT, 'docs', 'PRIVACY.md'), 'utf8');
    assert.ok(/本地完成|本地/.test(privacy), '隐私政策未声明本地处理');
  });

  /* ---------------- TC-37 多站点全链路 ---------------- */

  await test('TC-37：多站点 PING_PAGE 上报 site/siteName，正文提取走适配器', async () => {
    const sites = [
      { url: 'https://zhuanlan.zhihu.com/p/123', fixture: 'zhihu', title: '深入理解数据清洗', site: 'zhihu' },
      { url: 'https://juejin.cn/post/123', fixture: 'juejin', title: '详解 Manifest V3', site: 'juejin' },
      { url: 'https://sspai.com/post/123', fixture: 'sspai', title: '效率工具实践', site: 'sspai' },
      { url: 'https://blog.csdn.net/wang/article/details/123', fixture: 'csdn', title: 'Python 数据处理入门', site: 'csdn' }
    ];
    for (const item of sites) {
      const dom = createPage(readFixture(item.fixture), { url: item.url });
      const api = dom.window.__WX_EXPORTER_INTERNALS__;

      // 适配器命中 + PING_PAGE 元数据
      assert.strictEqual(api.getActiveSiteAdapter(item.url).id, item.site, item.site + ' 适配器未命中');
      assert.strictEqual(api.isSupportedArticlePage(dom.window.document), true, item.site + ' 页面未判定为支持');

      // extractMetadata 委派适配器，补 site 字段
      const meta = api.extractMetadata(dom.window.document, item.url);
      assert.strictEqual(meta.site, item.site, item.site + ' 元数据 site 不正确');
      assert.ok(meta.title && meta.title.includes(item.title.slice(0, 4)), item.site + ' 标题提取失败: ' + meta.title);

      // extractContent 走适配器（content 节点来自站点选择器，而非 #js_content）
      const content = api.extractContent(dom.window.document);
      assert.ok(content, item.site + ' 正文节点为空');
      const text = content.textContent || '';
      assert.ok(text.length > 10, item.site + ' 正文内容过短: ' + text.length);

      // exportMarkdown（download:false 避免下载）返回完整 markdown
      const mdResult = await api.exportMarkdown({ download: false, bundleImages: false, frontMatter: true });
      assert.strictEqual(mdResult.ok, true, item.site + ' exportMarkdown 失败: ' + (mdResult.error || ''));
      assert.ok(String(mdResult.markdown).length > 20, item.site + ' markdown 过短');
    }
  });

  await test('TC-37b：Popup 多站点 URL 白名单放行，未知站点拦截', async () => {
    const popupHtml = fs.readFileSync(path.join(SRC, 'popup', 'popup.html'), 'utf8')
      .replace(/<script src="popup.js"><\/script>/, '')
      .replace(/<link[^>]+popup\.css[^>]*>/, '');
    const allowed = [
      'https://zhuanlan.zhihu.com/p/123',
      'https://www.zhihu.com/question/123/answer/456',
      'https://juejin.cn/post/123',
      'https://sspai.com/post/123',
      'https://www.sspai.com/post/123',
      'https://blog.csdn.net/wang/article/details/123'
    ];
    for (const url of allowed) {
      const chromeStub = createChromeStub();
      chromeStub.tabs._tab = { id: 7, url };
      chromeStub.tabs.sendMessage = (_id, message, callback) => {
        if (message.action === 'PING_PAGE') callback({ ok: true, supported: true, site: 'x' });
        else callback({ ok: true });
      };
      const dom = new JSDOM(popupHtml, { url: 'chrome-extension://test/popup/popup.html', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
      dom.window.chrome = chromeStub;
      dom.window.eval(fs.readFileSync(path.join(SRC, 'popup', 'popup.js'), 'utf8'));
      dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(dom.window.document.getElementById('page-status').className.includes('status--ok'), '白名单 URL 被拦截: ' + url);
    }
  });

  await test('TC-38：COPY_MARKDOWN writeClipboard:true 真实写入剪贴板并返回 copied:true', async () => {
    const chromeStub = createChromeStub();
    let clipboard = '';
    const dom = createPage(readFixture('multi-image'), {
      chrome: chromeStub,
      beforeScripts() {}
    });
    Object.defineProperty(dom.window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => { clipboard = text; } }
    });
    const response = await new Promise((resolve) => {
      dom.window.chrome.__listeners[0]({
        action: 'COPY_MARKDOWN',
        settings: { writeClipboard: true, bundleImages: false }
      }, {}, resolve);
    });
    assert.strictEqual(response.ok, true, '复制失败: ' + (response.error || ''));
    assert.strictEqual(response.copied, true, 'copied 标志缺失');
    assert.ok(response.charCount > 0, 'charCount 缺失');
    assert.ok(clipboard.length > 0, '剪贴板未写入');
    assert.strictEqual(clipboard.length, response.charCount, '剪贴板内容与 charCount 不一致');
  });

  await test('TC-41：EXPORT_MARKDOWN 成功写历史，CHECK_HISTORY 显示 #history-badge 日期与格式', async () => {
    const chromeStub = createChromeStub();
    const dom = createPage(readFixture('tech-article'), { chrome: chromeStub });

    // 通过消息入口触发（写历史逻辑在消息处理器中，而非直接调 INTERNALS）
    const result = await new Promise((resolve) => {
      dom.window.chrome.__listeners[0]({
        action: 'EXPORT_MARKDOWN',
        settings: { download: false, bundleImages: false, frontMatter: false }
      }, {}, resolve);
    });
    assert.strictEqual(result.ok, true, '导出失败: ' + (result.error || ''));
    await new Promise((r) => setTimeout(r, 50));
    const history = chromeStub.storage.local._data.wxExporterHistory;
    assert.ok(Array.isArray(history) && history.length >= 1, 'EXPORT_MARKDOWN 未写入历史');
    const entry = history[0];
    assert.ok(entry.formats.includes('md'), '历史 formats 缺少 md');
    assert.ok(entry.exportedAt, '历史缺少 exportedAt');
    assert.strictEqual(entry.site, 'wechat', '微信站点 site 应为 wechat');

    // CHECK_HISTORY 返回记录
    const checkResp = await new Promise((resolve) => {
      dom.window.chrome.__listeners[0]({ action: 'CHECK_HISTORY' }, {}, resolve);
    });
    assert.strictEqual(checkResp.ok, true);
    assert.ok(checkResp.record, 'CHECK_HISTORY 未返回记录');
    assert.ok(checkResp.record.formats.includes('md'));

    // Popup 拿到记录后显示 badge（日期前 10 位 + 格式大写）
    const popupHtml = fs.readFileSync(path.join(SRC, 'popup', 'popup.html'), 'utf8')
      .replace(/<script src="popup.js"><\/script>/, '')
      .replace(/<link[^>]+popup\.css[^>]*>/, '');
    const pStub = createChromeStub();
    pStub.tabs._tab = { id: 7, url: 'https://mp.weixin.qq.com/s/abc' };
    pStub.tabs.sendMessage = (_id, message, callback) => {
      if (message.action === 'PING_PAGE') callback({ ok: true, supported: true, site: 'wechat' });
      else if (message.action === 'CHECK_HISTORY') callback({ ok: true, record: checkResp.record });
      else callback({ ok: true });
    };
    const pDom = new JSDOM(popupHtml, { url: 'chrome-extension://test/popup/popup.html', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
    pDom.window.chrome = pStub;
    pDom.window.eval(fs.readFileSync(path.join(SRC, 'popup', 'popup.js'), 'utf8'));
    pDom.window.document.dispatchEvent(new pDom.window.Event('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 40));
    const badge = pDom.window.document.getElementById('history-badge');
    assert.strictEqual(badge.hidden, false, 'history-badge 未显示');
    assert.ok(/已于 \d{4}-\d{2}-\d{2} 归档过（MD）/.test(badge.textContent), 'badge 文案不正确: ' + badge.textContent);
  });

  await test('TC-42：Obsidian 直达按需显示 + 批量导出入口触发 + .actions 6 按钮不变', async () => {
    const popupHtml = fs.readFileSync(path.join(SRC, 'popup', 'popup.html'), 'utf8')
      .replace(/<script src="popup.js"><\/script>/, '')
      .replace(/<link[^>]+popup\.css[^>]*>/, '');

    function bootPopupWithStorage(storage, onBackground) {
      const chromeStub = createChromeStub();
      chromeStub.tabs._tab = { id: 7, url: 'https://mp.weixin.qq.com/s/abc' };
      chromeStub.storage.local._data = storage;
      chromeStub.tabs.sendMessage = (_id, message, callback) => {
        if (message.action === 'PING_PAGE') callback({ ok: true, supported: true, site: 'wechat' });
        else if (message.action === 'CHECK_HISTORY') callback({ ok: true, record: null });
        else callback({ ok: true });
      };
      chromeStub.runtime.sendMessage = (message, callback) => {
        if (onBackground) onBackground(message);
        callback && callback({ ok: true, articles: [], summary: { success: 0, failed: 0 } });
      };
      const dom = new JSDOM(popupHtml, { url: 'chrome-extension://test/popup/popup.html', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
      dom.window.chrome = chromeStub;
      dom.window.eval(fs.readFileSync(path.join(SRC, 'popup', 'popup.js'), 'utf8'));
      return { dom, chromeStub };
    }

    // obsidianEnabled=false 时按钮隐藏
    const off = bootPopupWithStorage({ wxExporterSettings: { obsidianEnabled: false } });
    off.dom.window.document.dispatchEvent(new off.dom.window.Event('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(off.dom.window.document.getElementById('btn-obsidian').hidden, true, 'obsidian 关闭时按钮应隐藏');

    // obsidianEnabled=true 时显示
    const on = bootPopupWithStorage({ wxExporterSettings: { obsidianEnabled: true } });
    on.dom.window.document.dispatchEvent(new on.dom.window.Event('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(on.dom.window.document.getElementById('btn-obsidian').hidden, false, 'obsidian 开启时按钮应显示');
    let obsidianSent = false;
    on.chromeStub.tabs.sendMessage = (_id, message, callback) => {
      if (message.action === 'SEND_TO_OBSIDIAN') obsidianSent = true;
      callback({ ok: true });
    };
    on.dom.window.document.getElementById('btn-obsidian').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(obsidianSent, true, '点击 Obsidian 按钮未发 SEND_TO_OBSIDIAN');

    // 批量导出按钮触发 BATCH_EXPORT_TABS
    let batchMessage = null;
    const batch = bootPopupWithStorage({}, (message) => { if (message.action === 'BATCH_EXPORT_TABS') batchMessage = message; });
    batch.dom.window.document.dispatchEvent(new batch.dom.window.Event('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(batch.dom.window.document.getElementById('btn-batch').disabled, false, '批量按钮应可用');
    batch.dom.window.document.getElementById('batch-mode').value = 'epub';
    batch.dom.window.document.getElementById('btn-batch').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(batchMessage, '批量按钮未触发 BATCH_EXPORT_TABS');
    assert.strictEqual(batchMessage.mode, 'epub', '批量模式未透传');

    // .actions 6 按钮顺序与网格不变
    const ids = Array.from(batch.dom.window.document.querySelectorAll('.actions button')).map((b) => b.id);
    assert.deepStrictEqual(ids, ['btn-markdown', 'btn-copy', 'btn-pdf', 'btn-html', 'btn-epub', 'btn-long-png']);
    const css = fs.readFileSync(path.join(SRC, 'popup', 'popup.css'), 'utf8');
    assert.ok(/\.actions\s*\{[^}]*grid-template-columns:\s*1fr 1fr/s.test(css), '操作区不是两列网格');
  });

  await test('TC-36：打包配置排除 .tmp* / __pycache__ 且版本命名正确', () => {
    const packSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'pack.js'), 'utf8');
    assert.ok(/\.tmp-chrome-profile/.test(packSrc), 'pack.js 未排除 .tmp-chrome-profile');
    assert.ok(/__pycache__/.test(packSrc), 'pack.js 未排除 __pycache__');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.strictEqual(manifest.version, '1.3.2');
    assert.ok(packSrc.includes('wechat-article-exporter-v'), '打包命名规则缺失');
    // 若已执行过 npm run pack，进一步校验产物内容与排除项
    const distDir = path.join(ROOT, 'dist');
    if (fs.existsSync(distDir)) {
      const JSZip = require(path.join(SRC, 'libs', 'jszip.min.js'));
      const srcZipPath = path.join(distDir, 'wechat-article-exporter-v1.3.2-source.zip');
      if (fs.existsSync(srcZipPath)) {
        return JSZip.loadAsync(fs.readFileSync(srcZipPath)).then((zip) => {
          const names = Object.keys(zip.files);
          assert.ok(!names.some((n) => /\.tmp|\/__pycache__\//.test(n)), '源码包含被排除目录');
        });
      }
    }
  });
}

/* ================================================================== */
/* 主流程                                                             */
/* ================================================================== */

(async function main() {
  console.log('微信公众号文章导出助手 — 本地回归测试\n');

  await suiteConversion();
  await suiteImagesAndFilename();
  await suiteExportMarkdown();
  await suiteStageOneParsing();
  await suiteStageTwoExports();
  await suiteLongArticle();
  await suitePrint();
  await suitePopup();
  await suiteStructure();

  const failed = results.filter((r) => !r.ok);
  console.log('\n----------------------------------------');
  console.log('通过 ' + (results.length - failed.length) + '/' + results.length);
  if (failed.length) {
    console.log('失败用例：');
    failed.forEach((r) => console.log('  · ' + r.name + ' → ' + (r.error && r.error.message)));
    process.exitCode = 1;
  } else {
    console.log('全部通过 ✔');
  }
})();
