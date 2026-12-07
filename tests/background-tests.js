'use strict';

/**
 * tests/background-tests.js — background.js（Service Worker）单元测试
 *
 * 用 vm 沙箱加载 src/background.js，桩掉 chrome / fetch，验证：
 *   · FETCH_IMAGE 成功：返回 base64 + MIME，且请求使用 referrerPolicy: 'no-referrer'
 *   · FETCH_IMAGE 遇到 403：返回 ok:false，不抛异常
 *   · FETCH_IMAGE 遇到 5xx：重试一次
 *   · FETCH_IMAGE 超时：返回 ok:false 且错误信息含「超时」
 *   · DOWNLOAD_DATA_URL：非 data: URL 被拒绝
 *   · GET_SETTINGS / SET_SETTINGS：默认值与持久化
 *   · Service Worker 顶层注册 listener
 *
 * 用法：node tests/background-tests.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const BG_PATH = path.resolve(__dirname, '..', 'src', 'background.js');
const BG_SOURCE = fs.readFileSync(BG_PATH, 'utf8');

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

/**
 * 构造沙箱并返回 message 分发器
 * @param {{fetch?:Function, storage?:object}} [config]
 */
function loadBackground(config) {
  const cfg = config || {};
  const storage = cfg.storage || {};
  const listeners = { message: [], installed: [], menuClick: [], command: [] };
  const downloads = [];
  const debuggerCalls = [];
  const tabMessages = [];
  const menuCreations = [];
  const menuRemovals = [];
  const storageSets = [];

  const chromeStub = {
    runtime: {
      onMessage: { addListener: (fn) => listeners.message.push(fn) },
      onInstalled: { addListener: (fn) => listeners.installed.push(fn) }
    },
    storage: {
      local: {
        async get(key) {
          const out = {};
          if (typeof key === 'string') {
            if (key in storage) out[key] = storage[key];
            return out;
          }
          return Object.assign({}, storage);
        },
        async set(patch) {
          storageSets.push(patch);
          Object.assign(storage, patch);
        }
      }
    },
    downloads: {
      async download(options) {
        downloads.push(options);
        debuggerCalls.push('download');
        if (cfg.downloadError) throw new Error(cfg.downloadError);
        return downloads.length;
      }
    },
    tabs: {
      async query(queryInfo) {
        if (cfg.onQuery) return cfg.onQuery(queryInfo);
        return cfg.tabs || [];
      },
      async sendMessage(tabId, message) {
        tabMessages.push({ tabId, message });
        if (cfg.onTabMessage) return cfg.onTabMessage(tabId, message);
        if (cfg.tabErrorFor && cfg.tabErrorFor.indexOf(tabId) >= 0) return { ok: false, error: '采集失败' };
        if (message && message.action === 'EXTRACT_FOR_BATCH') {
          return { ok: true, article: { title: '文章' + tabId, account: '账号A', markdown: '# 文章' + tabId + '\n正文', url: 'https://mp.weixin.qq.com/s/' + tabId } };
        }
        return { ok: true };
      }
    },
    debugger: {
      async attach(debuggee, version) {
        debuggerCalls.push('attach');
        if (cfg.onAttach) cfg.onAttach(debuggee, version);
      },
      async sendCommand(debuggee, method, options) {
        debuggerCalls.push('capture');
        if (cfg.onCapture) cfg.onCapture(debuggee, method, options);
        if (cfg.captureError) throw new Error(cfg.captureError);
        return { data: cfg.captureData || 'UE5HX0RBVEE=' };
      },
      async detach() {
        debuggerCalls.push('detach');
        if (cfg.detachError) throw new Error(cfg.detachError);
      }
    },
    contextMenus: {
      create(info) { menuCreations.push(info); },
      removeAll(callback) {
        menuRemovals.push('removeAll');
        if (typeof callback === 'function') callback();
      },
      onClicked: { addListener: (fn) => listeners.menuClick.push(fn) }
    },
    commands: {
      onCommand: { addListener: (fn) => listeners.command.push(fn) }
    }
  };

  const sandbox = {
    chrome: chromeStub,
    fetch: cfg.fetch || (async () => { throw new Error('fetch 未桩'); }),
    AbortController,
    URL,
    btoa,
    atob,
    Uint8Array,
    ArrayBuffer,
    setTimeout,
    clearTimeout,
    console,
    Promise
  };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(BG_SOURCE, sandbox, { filename: 'background.js' });

  /**
   * 模拟 chrome.runtime.onMessage 投递
   * @param {object} message
   */
  function dispatch(message) {
    const listener = listeners.message[0];
    if (!listener) throw new Error('background 未注册 onMessage');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('sendResponse 超时')), 8000);
      const sendResponse = (payload) => {
        clearTimeout(timer);
        resolve(payload);
      };
      const keep = listener(message, {}, sendResponse);
      if (keep !== true && keep !== undefined) {
        // 同步返回
      }
    });
  }

  return { sandbox, storage, downloads, debuggerCalls, tabMessages, listeners, dispatch, menuCreations, menuRemovals, storageSets };
}

/* ------------------------------------------------------------------ */

function okResponse(body, contentType) {
  const bytes = Buffer.from(body);
  return {
    ok: true,
    status: 200,
    headers: {
      get(name) {
        if (name.toLowerCase() === 'content-type') return contentType;
        return null;
      }
    },
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
  };
}

function errorResponse(status) {
  return {
    ok: false,
    status,
    headers: { get: () => null },
    async arrayBuffer() { return new ArrayBuffer(0); }
  };
}

(async function main() {
  console.log('background.js — 单元测试\n');

  await test('顶层注册 onMessage / onInstalled', async () => {
    const bg = loadBackground();
    assert.strictEqual(bg.listeners.message.length, 1, 'onMessage 未注册');
    assert.strictEqual(bg.listeners.installed.length, 1, 'onInstalled 未注册');
  });

  await test('FETCH_IMAGE 成功返回 base64 与 MIME', async () => {
    let captured = null;
    const bg = loadBackground({
      fetch: async (url, options) => {
        captured = { url, options };
        return okResponse('fake-image-bytes', 'image/png');
      }
    });
    const resp = await bg.dispatch({ action: 'FETCH_IMAGE', url: 'https://mmbiz.qpic.cn/a.png' });
    assert.strictEqual(resp.ok, true, '应成功: ' + JSON.stringify(resp));
    assert.strictEqual(resp.mime, 'image/png');
    assert.strictEqual(resp.bytes, 16);
    assert.strictEqual(Buffer.from(resp.base64, 'base64').toString(), 'fake-image-bytes');
  });

  await test('图片请求使用 referrerPolicy: no-referrer（绕防盗链）', async () => {
    let captured = null;
    const bg = loadBackground({
      fetch: async (url, options) => {
        captured = options;
        return okResponse('x', 'image/jpeg');
      }
    });
    await bg.dispatch({ action: 'FETCH_IMAGE', url: 'https://mmbiz.qpic.cn/a.jpg' });
    assert.strictEqual(captured.referrerPolicy, 'no-referrer');
    assert.strictEqual(captured.credentials, 'omit');
  });

  await test('协议相对地址 //mmbiz... 被补全为 https', async () => {
    let capturedUrl = '';
    const bg = loadBackground({
      fetch: async (url) => {
        capturedUrl = url;
        return okResponse('x', 'image/png');
      }
    });
    await bg.dispatch({ action: 'FETCH_IMAGE', url: '//mmbiz.qpic.cn/b.png' });
    assert.strictEqual(capturedUrl, 'https://mmbiz.qpic.cn/b.png');
  });

  await test('403 返回 ok:false 且不重试抛出', async () => {
    let calls = 0;
    const bg = loadBackground({
      fetch: async () => {
        calls += 1;
        return errorResponse(403);
      }
    });
    const resp = await bg.dispatch({ action: 'FETCH_IMAGE', url: 'https://mmbiz.qpic.cn/deny.png' });
    assert.strictEqual(resp.ok, false);
    assert.strictEqual(resp.status, 403);
    assert.strictEqual(calls, 1, '403 不应重试，实际调用 ' + calls + ' 次');
  });

  await test('500 自动重试一次后失败', async () => {
    let calls = 0;
    const bg = loadBackground({
      fetch: async () => {
        calls += 1;
        return errorResponse(500);
      }
    });
    const resp = await bg.dispatch({ action: 'FETCH_IMAGE', url: 'https://mmbiz.qpic.cn/err.png' });
    assert.strictEqual(resp.ok, false);
    assert.strictEqual(calls, 2, '应重试一次，实际调用 ' + calls + ' 次');
  });

  await test('5xx 后重试成功则返回成功', async () => {
    let calls = 0;
    const bg = loadBackground({
      fetch: async () => {
        calls += 1;
        if (calls === 1) return errorResponse(503);
        return okResponse('recovered', 'image/webp');
      }
    });
    const resp = await bg.dispatch({ action: 'FETCH_IMAGE', url: 'https://mmbiz.qpic.cn/r.webp' });
    assert.strictEqual(resp.ok, true);
    assert.strictEqual(resp.mime, 'image/webp');
    assert.strictEqual(calls, 2);
  });

  await test('空响应体被视为失败', async () => {
    const bg = loadBackground({
      fetch: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'image/png' },
        async arrayBuffer() { return new ArrayBuffer(0); }
      })
    });
    const resp = await bg.dispatch({ action: 'FETCH_IMAGE', url: 'https://mmbiz.qpic.cn/empty.png' });
    assert.strictEqual(resp.ok, false);
    assert.ok(/为空/.test(resp.error), '错误信息: ' + resp.error);
  });

  await test('非法协议被拒绝（不发起 fetch）', async () => {
    let calls = 0;
    const bg = loadBackground({
      fetch: async () => {
        calls += 1;
        return okResponse('x', 'image/png');
      }
    });
    const resp = await bg.dispatch({ action: 'FETCH_IMAGE', url: 'file:///etc/passwd' });
    assert.strictEqual(resp.ok, false);
    assert.ok(/不支持的图片协议/.test(resp.error), '错误信息: ' + resp.error);
    assert.strictEqual(calls, 0, '不应发起请求');
  });

  await test('FETCH_IMAGES 批量返回与请求顺序一致', async () => {
    const bg = loadBackground({
      fetch: async (url) => okResponse(url.endsWith('.gif') ? 'g' : 'p', url.endsWith('.gif') ? 'image/gif' : 'image/png')
    });
    const resp = await bg.dispatch({
      action: 'FETCH_IMAGES',
      urls: ['https://mmbiz.qpic.cn/1.png', 'https://mmbiz.qpic.cn/2.gif']
    });
    assert.strictEqual(resp.ok, true);
    assert.strictEqual(resp.results.length, 2);
    assert.strictEqual(resp.results[0].url, 'https://mmbiz.qpic.cn/1.png');
    assert.strictEqual(resp.results[1].mime, 'image/gif');
  });

  await test('DOWNLOAD_DATA_URL 触发 chrome.downloads', async () => {
    const bg = loadBackground();
    const resp = await bg.dispatch({
      action: 'DOWNLOAD_DATA_URL',
      dataUrl: 'data:text/markdown;base64,aGVsbG8=',
      filename: '文章.md'
    });
    assert.strictEqual(resp.ok, true);
    assert.strictEqual(bg.downloads.length, 1);
    assert.strictEqual(bg.downloads[0].filename, '文章.md');
    assert.strictEqual(bg.downloads[0].conflictAction, 'uniquify');
  });

  await test('DOWNLOAD_DATA_URL 拒绝非 data: URL', async () => {
    const bg = loadBackground();
    const resp = await bg.dispatch({ action: 'DOWNLOAD_DATA_URL', dataUrl: 'https://evil/x', filename: 'x' });
    assert.strictEqual(resp.ok, false);
    assert.strictEqual(bg.downloads.length, 0);
  });

  await test('GET_SETTINGS 返回规范化默认值（含 Phase 4 新设置项）', async () => {
    const bg = loadBackground();
    const resp = await bg.dispatch({ action: 'GET_SETTINGS' });
    assert.strictEqual(resp.ok, true);
    // 对象由 vm realm 创建，逐字段比对而非 deepStrictEqual
    assert.strictEqual(resp.settings.bundleImages, true);
    assert.strictEqual(resp.settings.frontMatter, true);
    assert.strictEqual(resp.settings.convertWebp, false);
    assert.strictEqual(resp.settings.keepMediaPlaceholders, true);
    assert.strictEqual(resp.settings.includeComments, false);
    assert.strictEqual(resp.settings.pdfSilentMode, true);
    assert.strictEqual(resp.settings.pdfPreset, 'standard');
    assert.strictEqual(resp.settings.pdfSinglePage, false);
    assert.strictEqual(resp.settings.pdfOutline, true);
    assert.strictEqual(resp.settings.filenameTemplate, '{{title}}');
    assert.strictEqual(resp.settings.obsidianMode, 'uri');
    assert.strictEqual(resp.settings.aiEnabled, false);
    assert.strictEqual(resp.settings.aiMaxChars, 8000);
  });

  await test('SET_SETTINGS 合并写入并可被 GET_SETTINGS 读回', async () => {
    const bg = loadBackground();
    await bg.dispatch({ action: 'SET_SETTINGS', patch: { frontMatter: false } });
    const resp = await bg.dispatch({ action: 'GET_SETTINGS' });
    assert.strictEqual(resp.settings.frontMatter, false);
    assert.strictEqual(resp.settings.bundleImages, true);
    assert.ok(bg.storage.wxExporterSettings, '未写入 storage');
  });

  await test('TC-21：长图 CDP 按 attach → 安全视口 → 滚动无clip分片截取 → download → 还视口 → detach 执行', async () => {
    const commands = [];
    const bg = loadBackground({
      onCapture: (_debuggee, method, options) => { commands.push({ method, options }); }
    });
    const resp = await bg.dispatch({
      action: 'CAPTURE_LONG_PNG',
      tabId: 7,
      clip: { x: -4, y: 10.2, width: 750.2, height: 2500.1 },
      filename: '文章.png'
    });
    assert.strictEqual(resp.ok, true, JSON.stringify(resp));
    assert.strictEqual(resp.slices, 3, '2501px 应拆为 3 片（1200 + 1200 + 101）');
    assert.strictEqual(bg.debuggerCalls[0], 'attach');
    assert.strictEqual(bg.debuggerCalls[bg.debuggerCalls.length - 1], 'detach');
    assert.strictEqual(commands[0].method, 'Emulation.setDeviceMetricsOverride');
    assert.strictEqual(commands[0].options.height, 1200);
    assert.strictEqual(commands[0].options.deviceScaleFactor, 2);
    const shots = commands.filter((c) => c.method === 'Page.captureScreenshot');
    assert.strictEqual(shots.length, 3);
    assert.strictEqual(shots[0].options.fromSurface, true);
    assert.strictEqual(shots[0].options.clip, undefined, '不得向 CDP 传 clip，避免文档/视口坐标歧义导致后续空白');
    assert.strictEqual(commands[commands.length - 1].method, 'Emulation.clearDeviceMetricsOverride');
    assert.ok(bg.downloads[0].url.startsWith('data:image/png;base64,'));
  });

  await test('TC-21：高度超过 8000 时自动降 scale=1（避免超过 16384px 纹理上限）', async () => {
    let emuOptions = null;
    const shots = [];
    const bg = loadBackground({
      onCapture: (_d, method, value) => {
        if (method === 'Emulation.setDeviceMetricsOverride') emuOptions = value;
        if (method === 'Page.captureScreenshot') shots.push(value);
      }
    });
    const resp = await bg.dispatch({
      action: 'CAPTURE_LONG_PNG', tabId: 8,
      clip: { x: 0, y: 0, width: 750, height: 8001 }, filename: '长文.png'
    });
    assert.strictEqual(resp.ok, true);
    assert.strictEqual(resp.scale, 1);
    assert.strictEqual(emuOptions.deviceScaleFactor, 1);
    assert.ok(shots.length >= 7, '8001px 应按 1200px 分片');
    assert.strictEqual(shots[0].clip, undefined);
  });

  await test('TC-21：sendCommand 抛错仍 detach 且不触发下载', async () => {
    const bg = loadBackground({ captureError: '模拟 CDP 崩溃' });
    const resp = await bg.dispatch({
      action: 'CAPTURE_LONG_PNG', tabId: 9,
      clip: { x: 0, y: 0, width: 750, height: 3000 }, filename: '异常.png'
    });
    assert.strictEqual(resp.ok, false);
    assert.ok(/模拟 CDP 崩溃/.test(resp.error));
    assert.strictEqual(bg.debuggerCalls[0], 'attach');
    assert.strictEqual(bg.debuggerCalls[bg.debuggerCalls.length - 1], 'detach');
    assert.strictEqual(bg.downloads.length, 0);
    assert.strictEqual(bg.tabMessages.length, 1);
    assert.strictEqual(bg.tabMessages[0].message.action, 'CLEANUP_LONG_PNG');
  });

  await test('TC-21：下载失败仍还原视口、detach 并由后台恢复页面', async () => {
    const bg = loadBackground({ downloadError: '模拟下载失败' });
    const resp = await bg.dispatch({
      action: 'CAPTURE_LONG_PNG', tabId: 10,
      clip: { x: 0, y: 0, width: 750, height: 1000 }, filename: '异常.png'
    });
    assert.strictEqual(resp.ok, false);
    assert.strictEqual(bg.debuggerCalls[0], 'attach');
    assert.strictEqual(bg.debuggerCalls[bg.debuggerCalls.length - 1], 'detach');
    assert.strictEqual(bg.tabMessages[0].message.action, 'CLEANUP_LONG_PNG');
  });

  await test('TC-24：PRINT_SILENT_PDF 标准分页顺序与 printToPDF 参数', async () => {
    let captured = null;
    const bg = loadBackground({ onCapture: (_d, method, options) => { captured = { method, options }; } });
    const resp = await bg.dispatch({
      action: 'PRINT_SILENT_PDF', tabId: 11,
      filename: '测试文章.pdf',
      pdfPreset: 'standard',
      pdfSinglePage: false,
      pdfOutline: true,
      contentHeightPx: 3000
    });
    assert.strictEqual(resp.ok, true);
    assert.deepStrictEqual(bg.debuggerCalls, ['attach', 'capture', 'download', 'detach']);
    assert.strictEqual(captured.method, 'Page.printToPDF');
    assert.strictEqual(captured.options.displayHeaderFooter, false);
    assert.strictEqual(captured.options.generateDocumentOutline, true);
    assert.strictEqual(captured.options.printBackground, true);
    assert.strictEqual(captured.options.preferCSSPageSize, true);
    assert.strictEqual(captured.options.paperWidth, 8.27);
    assert.strictEqual(captured.options.paperHeight, 11.69);
    assert.ok(Math.abs(captured.options.marginLeft - 18 / 25.4) < 0.001, 'standard 左边距错误');
    assert.strictEqual(bg.downloads.length, 1);
    assert.ok(bg.downloads[0].url.startsWith('data:application/pdf;base64,'));
    assert.strictEqual(bg.downloads[0].filename, '测试文章.pdf');
    assert.strictEqual(bg.tabMessages.length, 1);
    assert.strictEqual(bg.tabMessages[0].message.action, 'CLEANUP_PDF_PRINT');
  });

  await test('TC-24：单页长 PDF 高度换算与 200 英寸上限回退', async () => {
    let captured = null;
    const bg = loadBackground({ onCapture: (_d, _m, options) => { captured = options; } });
    const resp = await bg.dispatch({
      action: 'PRINT_SILENT_PDF', tabId: 12,
      filename: '长文.pdf', pdfPreset: 'compact',
      pdfSinglePage: true, pdfOutline: false,
      contentHeightPx: 9600 // 9600/96 + 0.8 = 100.8 英寸
    });
    assert.strictEqual(resp.ok, true);
    assert.strictEqual(resp.fellBackToPaged, false);
    assert.strictEqual(captured.preferCSSPageSize, false);
    assert.ok(Math.abs(captured.paperHeight - 100.8) < 0.01, '单页高度换算错误');
    assert.strictEqual(captured.generateDocumentOutline, false);

    const bg2 = loadBackground({ onCapture: (_d, _m, options) => { captured = options; } });
    const resp2 = await bg2.dispatch({
      action: 'PRINT_SILENT_PDF', tabId: 13,
      filename: '超长.pdf', pdfSinglePage: true, pdfOutline: true,
      contentHeightPx: 30000 // 312.8 英寸 > 200
    });
    assert.strictEqual(resp2.ok, true);
    assert.strictEqual(resp2.fellBackToPaged, true);
    assert.strictEqual(captured.paperHeight, 11.69, '超长应回退标准 A4 分页');
  });

  await test('TC-24：printToPDF 抛错仍 detach 并通知页面清理', async () => {
    const bg = loadBackground({ captureError: '模拟 PDF 渲染崩溃' });
    const resp = await bg.dispatch({
      action: 'PRINT_SILENT_PDF', tabId: 14,
      filename: '异常.pdf', pdfSinglePage: false
    });
    assert.strictEqual(resp.ok, false);
    assert.ok(/模拟 PDF 渲染崩溃/.test(resp.error));
    assert.deepStrictEqual(bg.debuggerCalls, ['attach', 'capture', 'detach']);
    assert.strictEqual(bg.downloads.length, 0);
    assert.strictEqual(bg.tabMessages.length, 1);
    assert.strictEqual(bg.tabMessages[0].message.action, 'CLEANUP_PDF_PRINT');
  });

  await test('TC-27：右键菜单注册 6 项且 onCommand 正确路由 action', async () => {
    const bg = loadBackground();
    // onInstalled 注册菜单
    bg.listeners.installed[0]();
    const childMenus = bg.menuCreations.filter((m) => m.parentId === 'wx-exporter-parent');
    assert.strictEqual(childMenus.length, 6, '应注册 6 个子菜单');
    const actions = childMenus.map((m) => m.id).sort().join(',');
    assert.strictEqual(actions, [
      'ctx-copy-md', 'ctx-export-epub', 'ctx-export-html',
      'ctx-export-md', 'ctx-export-pdf', 'ctx-export-selection'
    ].sort().join(','));
    const selectionMenu = childMenus.find((m) => m.id === 'ctx-export-selection');
    assert.strictEqual(Array.from(selectionMenu.contexts).join(','), 'selection');
    assert.strictEqual(bg.listeners.menuClick.length, 1, 'onClicked 未注册');
    assert.strictEqual(bg.listeners.command.length, 1, 'onCommand 未注册');

    // 右键点击路由
    const beforeCount = bg.tabMessages.length;
    bg.listeners.menuClick[0]({ menuItemId: 'ctx-copy-md' }, { id: 42 });
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(bg.tabMessages.length > beforeCount, '右键点击应转发消息到标签页');
    assert.strictEqual(
      bg.tabMessages.filter((m) => m.message.action === 'COPY_MARKDOWN').length >= 1,
      true,
      '右键复制应路由 COPY_MARKDOWN'
    );

    // 快捷键路由
    const cmdCount = bg.tabMessages.length;
    bg.listeners.command[0]('export-pdf', { id: 77 });
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(
      bg.tabMessages.slice(cmdCount).some((m) => m.message.action === 'EXPORT_PDF'),
      'export-pdf 命令应路由 EXPORT_PDF'
    );
  });

  await test('TC-30：GENERATE_AI_SUMMARY 合法 JSON 解析写入', async () => {
    const aiPayload = {
      choices: [{ message: { content: JSON.stringify({
        summary: '这是一段摘要',
        bullets: ['要点一', '要点二'],
        tags: ['技术', '归档']
      }) } }]
    };
    const bg = loadBackground({
      storage: { wxExporterSettings: { aiEnabled: true, aiApiKey: 'sk-test', aiBaseUrl: 'https://api.deepseek.com/v1', aiModel: 'deepseek-chat', aiMaxChars: 8000 } },
      fetch: async (url, opts) => {
        assert.ok(String(url).endsWith('/chat/completions'), 'AI 端点错误: ' + url);
        assert.strictEqual(opts.method, 'POST');
        const body = JSON.parse(opts.body);
        assert.strictEqual(body.model, 'deepseek-chat');
        return { ok: true, status: 200, async json() { return aiPayload; } };
      }
    });
    const resp = await bg.dispatch({ action: 'GENERATE_AI_SUMMARY', text: '正文内容'.repeat(100) });
    assert.strictEqual(resp.ok, true, JSON.stringify(resp));
    assert.strictEqual(resp.summary, '这是一段摘要');
    assert.strictEqual(Array.from(resp.bullets).join(','), '要点一,要点二');
    assert.strictEqual(Array.from(resp.tags).join(','), '技术,归档');
  });

  await test('TC-30：AI 非 200 / 脏 JSON 未启用时安全降级不抛', async () => {
    // 未启用
    const bgOff = loadBackground({ fetch: async () => { throw new Error('不应调用'); } });
    const off = await bgOff.dispatch({ action: 'GENERATE_AI_SUMMARY', text: 'x' });
    assert.strictEqual(off.ok, false);

    // 非 200
    const bgBad = loadBackground({
      storage: { wxExporterSettings: { aiEnabled: true, aiApiKey: 'sk', aiBaseUrl: 'https://api.deepseek.com/v1' } },
      fetch: async () => ({ ok: false, status: 500 })
    });
    const bad = await bgBad.dispatch({ action: 'GENERATE_AI_SUMMARY', text: 'x' });
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.status, 500);

    // 脏 JSON
    const bgDirty = loadBackground({
      storage: { wxExporterSettings: { aiEnabled: true, aiApiKey: 'sk', aiBaseUrl: 'https://api.deepseek.com/v1' } },
      fetch: async () => ({ ok: true, status: 200, async json() { return { choices: [{ message: { content: '这不是 JSON' } }] }; } })
    });
    const dirty = await bgDirty.dispatch({ action: 'GENERATE_AI_SUMMARY', text: 'x' });
    assert.strictEqual(dirty.ok, false);
    assert.ok(/非 JSON/.test(dirty.error), JSON.stringify(dirty));
  });

  await test('TC-29：OBSIDIAN_SEND REST PUT 携带 Bearer 头与编码路径', async () => {
    let captured = null;
    const bg = loadBackground({
      storage: { wxExporterSettings: {
        obsidianEnabled: true, obsidianMode: 'rest-api',
        obsidianRestUrl: 'http://127.0.0.1:27123', obsidianFolder: 'Clippings/',
        obsidianRestToken: 'tok123'
      } },
      fetch: async (url, opts) => {
        captured = { url, opts };
        return { ok: true, status: 204 };
      }
    });
    const resp = await bg.dispatch({
      action: 'OBSIDIAN_SEND', filename: '我的文章.md', folder: 'Clippings/读书', content: '# 正文'
    });
    assert.strictEqual(resp.ok, true, JSON.stringify(resp));
    assert.strictEqual(captured.opts.method, 'PUT');
    assert.ok(captured.url.includes('/vault/Clippings/'), 'PUT 路径错误: ' + captured.url);
    assert.strictEqual(captured.opts.headers.Authorization, 'Bearer tok123');
    assert.strictEqual(captured.opts.body, '# 正文');
  });

  await test('TC-32：BATCH_EXPORT_TABS 串行采集、失败跳过并生成索引', async () => {
    const order = [];
    const bg = loadBackground({
      delayMs: 0,
      tabs: [
        { id: 1, url: 'https://mp.weixin.qq.com/s/AAA' },
        { id: 2, url: 'https://example.com/not-supported' },
        { id: 3, url: 'https://mp.weixin.qq.com/s/CCC' }
      ],
      tabErrorFor: [3],
      onTabMessage: (tabId, message) => {
        if (message && message.action === 'EXTRACT_FOR_BATCH') {
          order.push(tabId);
          if (tabId === 3) return { ok: false, error: '模拟采集失败' };
          return { ok: true, article: { title: '文章' + tabId, account: '账号A', markdown: '# 文章' + tabId, url: 'https://mp.weixin.qq.com/s/' + tabId } };
        }
        return { ok: true };
      }
    });
    const resp = await bg.dispatch({ action: 'BATCH_EXPORT_TABS', delayMs: 0, mode: 'zip' });
    assert.strictEqual(resp.ok, true, JSON.stringify(resp));
    assert.strictEqual(resp.summary.total, 2, '仅统计受支持站点标签页');
    assert.strictEqual(resp.summary.success, 1, '成功数应为 1');
    assert.strictEqual(resp.summary.failed, 1, '失败数应为 1');
    assert.strictEqual(resp.articles.length, 1);
    assert.strictEqual(resp.errors.length, 1);
    assert.ok(/模拟采集失败/.test(resp.errors[0].error));
    assert.deepStrictEqual(Array.from(order), [1, 3], '应按顺序串行采集');
    assert.ok(resp.indexMarkdown.includes('# 批量归档索引'), '缺少索引标题');
    assert.ok(resp.indexMarkdown.includes('文章1'), '索引缺少成功文章');
    assert.ok(resp.indexMarkdown.includes('采集失败 1 篇'), '索引未记录失败');
    // tabMessages 只含两次采集，无并发交叉
    const extractMsgs = bg.tabMessages.filter((m) => m.message.action === 'EXTRACT_FOR_BATCH');
    assert.strictEqual(extractMsgs.length, 2);
  });

  await test('未知 action 返回 false（不占用异步通道）', async () => {
    const bg = loadBackground();
    const listener = bg.listeners.message[0];
    const keep = listener({ action: 'NOPE' }, {}, () => {});
    assert.strictEqual(keep, false);
  });

  /* ---------------- TC-37 ~ TC-43 回归（v1.3.1） ---------------- */

  await test('TC-39：父菜单 contexts 含 page+selection，documentUrlPatterns 覆盖五大站点', async () => {
    const bg = loadBackground();
    bg.listeners.installed[0]();
    const parent = bg.menuCreations.find((m) => m.id === 'wx-exporter-parent');
    assert.ok(parent, '父菜单未注册');
    assert.deepStrictEqual(Array.from(parent.contexts).sort(), ['page', 'selection'], '父菜单 contexts 不正确');
    const expected = [
      'https://mp.weixin.qq.com/s*',
      'https://zhuanlan.zhihu.com/p/*',
      'https://www.zhihu.com/question/*/answer/*',
      'https://juejin.cn/post/*',
      'https://sspai.com/post/*',
      'https://www.sspai.com/post/*',
      'https://blog.csdn.net/*/article/details/*'
    ];
    const allMenus = [parent].concat(bg.menuCreations.filter((m) => m.parentId === 'wx-exporter-parent'));
    assert.strictEqual(allMenus.length, 7, '应有父菜单 + 6 子菜单');
    allMenus.forEach((menu) => {
      const patterns = Array.from(menu.documentUrlPatterns || []);
      expected.forEach((pattern) => assert.ok(patterns.includes(pattern), '菜单 ' + menu.id + ' 缺少 URL: ' + pattern));
    });
    const selectionMenu = bg.menuCreations.find((m) => m.id === 'ctx-export-selection');
    assert.deepStrictEqual(Array.from(selectionMenu.contexts), ['selection'], '选区子菜单 contexts 应保持 selection');
  });

  await test('TC-40：右键/快捷键透传完整设置 + download:true + COPY 写剪贴板', async () => {
    const bg = loadBackground({
      storage: { wxExporterSettings: { frontMatter: false, bundleImages: false, pdfPreset: 'large', obsidianEnabled: true } },
      onTabMessage(_tabId, message) {
        if (message.action === 'COPY_MARKDOWN') return { ok: true, markdown: '# test', charCount: 6, copied: true };
        return { ok: true };
      }
    });
    // 右键复制
    bg.listeners.menuClick[0]({ menuItemId: 'ctx-copy-md' }, { id: 42 });
    await new Promise((r) => setTimeout(r, 10));
    const copyMsg = bg.tabMessages.find((m) => m.message.action === 'COPY_MARKDOWN');
    assert.ok(copyMsg, '右键未转发 COPY_MARKDOWN');
    assert.strictEqual(copyMsg.message.writeClipboard, true, 'COPY_MARKDOWN 未带 writeClipboard:true');
    assert.strictEqual(copyMsg.message.settings.download, true, 'settings.download 应为 true');
    assert.strictEqual(copyMsg.message.settings.frontMatter, false, '自定义设置 frontMatter 未透传');
    assert.strictEqual(copyMsg.message.settings.bundleImages, false, '自定义设置 bundleImages 未透传');
    assert.strictEqual(copyMsg.message.settings.pdfPreset, 'large', '自定义设置 pdfPreset 未透传');
    assert.strictEqual(copyMsg.message.settings.obsidianEnabled, true, '自定义设置 obsidianEnabled 未透传');
    const toast = bg.tabMessages.find((m) => m.message.action === 'SHOW_TOAST');
    assert.ok(toast && /已复制 6 字 Markdown 到剪贴板/.test(toast.message.message), '右键复制 Toast 文案不正确');

    // 快捷键导出 MD
    bg.listeners.command[0]('export-markdown', { id: 77 });
    await new Promise((r) => setTimeout(r, 10));
    const cmdMsg = bg.tabMessages.find((m) => m.message.action === 'EXPORT_MARKDOWN');
    assert.ok(cmdMsg, '快捷键未转发 EXPORT_MARKDOWN');
    assert.strictEqual(cmdMsg.message.settings.download, true, '快捷键 settings.download 应为 true');
    assert.strictEqual(cmdMsg.message.settings.pdfPreset, 'large', '快捷键未透传自定义设置');
  });

  await test('TC-43：onInstalled 单次写入 + registerContextMenus 先 removeAll', async () => {
    const bg = loadBackground();
    bg.listeners.installed[0]();
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(bg.menuRemovals.filter((x) => x === 'removeAll').length, 1, '应先 removeAll 一次');
    assert.strictEqual(bg.storageSets.length, 1, 'onInstalled 应只写一次 storage.local.set');
    assert.ok(bg.storageSets[0].wxExporterSettings, '写入内容应含 wxExporterSettings');
    // 菜单在 removeAll 回调中创建
    assert.ok(bg.menuCreations.some((m) => m.id === 'wx-exporter-parent'), 'removeAll 回调未创建菜单');
  });

  /* ---------------- 汇总 ---------------- */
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
