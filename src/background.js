'use strict';

/**
 * background.js — Manifest V3 Service Worker
 *
 * 职责（对应设计文档 4.2 / 4.5）：
 *   1. FETCH_IMAGE  ：借助 host_permissions 跨域拉取微信图床图片，
 *                     以 base64 + MIME 回传（MV3 消息通道不支持直接传 Blob）。
 *   2. FETCH_IMAGES ：批量版本，便于内容脚本聚合请求（可选通道）。
 *   3. DOWNLOAD_DATA_URL：兜底下载通道，当页面内 <a download> 被站点策略拦截时使用。
 *   4. GET_SETTINGS / SET_SETTINGS：偏好设置的默认值初始化与读写。
 *
 * 说明：Service Worker 每次唤醒都会重新执行本文件顶层代码，
 * 因此所有 listener 必须在顶层同步注册。
 */

const DEFAULT_SETTINGS = Object.freeze({
  bundleImages: true,          // 导出 Markdown 时打包本地图片（ZIP）
  frontMatter: true,           // 生成 YAML Front Matter
  convertWebp: false,          // WebP 图片自动转为 PNG
  keepMediaPlaceholders: true, // 保留音视频/名片/引用卡片占位提示
  includeComments: false,      // 附带导出精选评论
  // Phase 2：PDF 静默导出 / 排版预设 / 单页长 PDF / 目录书签
  pdfSilentMode: true,
  pdfPreset: 'standard',       // compact | standard | large
  pdfSinglePage: false,
  pdfOutline: true,
  // Phase 4：文件名与 Front Matter 模板
  filenameTemplate: '{{title}}',
  customTags: '',
  extraFrontMatter: '',
  // Phase 4：Obsidian 知识库工作流
  obsidianEnabled: false,
  obsidianVault: '',
  obsidianFolder: 'Clippings/',
  obsidianMode: 'uri',         // uri | rest-api
  obsidianRestUrl: 'http://127.0.0.1:27123',
  obsidianRestToken: '',
  // Phase 4：BYOK AI 摘要与打标（Key 仅存 chrome.storage.local）
  aiEnabled: false,
  aiBaseUrl: 'https://api.deepseek.com/v1',
  aiApiKey: '',
  aiModel: 'deepseek-chat',
  aiMaxChars: 8000
});

const IMAGE_TIMEOUT_MS = 10000; // 单图 10s 超时（设计文档 4.2）
const MAX_RETRY = 1;            // 仅对网络错误 / 5xx / 429 重试一次

/* ------------------------------------------------------------------ */
/* 工具函数                                                           */
/* ------------------------------------------------------------------ */

/**
 * ArrayBuffer -> base64（Service Worker 中无 FileReader，分块避免爆栈）
 * @param {ArrayBuffer} buffer
 * @returns {string}
 */
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * 校验 URL 是否可以作为图片资源拉取（只允许 http/https）
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeImageUrl(raw) {
  if (typeof raw !== 'string') throw new Error('图片地址无效');
  let url = raw.trim();
  if (!url) throw new Error('图片地址为空');
  if (url.startsWith('//')) url = 'https:' + url;
  if (!/^https?:\/\//i.test(url)) throw new Error('不支持的图片协议: ' + url.slice(0, 32));
  return url;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ------------------------------------------------------------------ */
/* 图片抓取（绕防盗链）                                                */
/* ------------------------------------------------------------------ */

/**
 * 单次抓取，不重试。
 * @param {string} url
 * @param {number} timeoutMs
 */
async function fetchImageOnce(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      // 关键：不携带 Referer，绕过 mmbiz.qpic.cn 的防盗链校验
      referrerPolicy: 'no-referrer',
      signal: controller.signal
    });

    if (!response.ok) {
      const error = new Error('HTTP ' + response.status);
      error.status = response.status;
      error.retryable = response.status >= 500 || response.status === 429;
      throw error;
    }

    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const buffer = await response.arrayBuffer();
    if (!buffer || buffer.byteLength === 0) {
      const error = new Error('图片响应为空');
      error.retryable = true;
      throw error;
    }

    return {
      ok: true,
      mime: contentType,
      bytes: buffer.byteLength,
      base64: arrayBufferToBase64(buffer)
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 带重试的图片抓取。
 * @param {string} rawUrl
 * @param {{timeoutMs?: number, maxRetry?: number}} [opts]
 */
async function fetchImage(rawUrl, opts) {
  const url = normalizeImageUrl(rawUrl);
  const timeoutMs = Math.max(1000, Number(opts?.timeoutMs) || IMAGE_TIMEOUT_MS);
  const maxRetry = Number.isFinite(opts?.maxRetry) ? Number(opts.maxRetry) : MAX_RETRY;

  let lastError = null;
  for (let attempt = 0; attempt <= maxRetry; attempt += 1) {
    try {
      const result = await fetchImageOnce(url, timeoutMs);
      return Object.assign(result, { url, attempts: attempt + 1 });
    } catch (error) {
      lastError = error;
      const retryable = error?.retryable === true || error?.name === 'AbortError' ||
        (error instanceof TypeError); // 网络层失败
      if (!retryable || attempt === maxRetry) break;
      await sleep(200 * (attempt + 1));
    }
  }

  const message = lastError?.name === 'AbortError'
    ? '请求超时（' + timeoutMs + 'ms）'
    : (lastError?.message || '未知错误');
  return { ok: false, url, error: message, status: lastError?.status || 0 };
}

/* ------------------------------------------------------------------ */
/* 偏好设置                                                            */
/* ------------------------------------------------------------------ */

async function getSettings() {
  const stored = await chrome.storage.local.get('wxExporterSettings');
  const merged = Object.assign({}, DEFAULT_SETTINGS, stored?.wxExporterSettings || {});
  const str = (value, fallback) => (typeof value === 'string' ? value : fallback);
  const bool = (value, fallbackTrue) => (fallbackTrue ? value !== false : value === true);
  const preset = ['compact', 'standard', 'large'].indexOf(merged.pdfPreset) >= 0 ? merged.pdfPreset : 'standard';
  const obMode = ['uri', 'rest-api'].indexOf(merged.obsidianMode) >= 0 ? merged.obsidianMode : 'uri';
  let aiMaxChars = Number(merged.aiMaxChars);
  if (!Number.isFinite(aiMaxChars) || aiMaxChars < 500) aiMaxChars = DEFAULT_SETTINGS.aiMaxChars;
  if (aiMaxChars > 50000) aiMaxChars = 50000;
  return {
    bundleImages: bool(merged.bundleImages, true),
    frontMatter: bool(merged.frontMatter, true),
    convertWebp: bool(merged.convertWebp, false),
    keepMediaPlaceholders: bool(merged.keepMediaPlaceholders, true),
    includeComments: bool(merged.includeComments, false),
    pdfSilentMode: bool(merged.pdfSilentMode, true),
    pdfPreset: preset,
    pdfSinglePage: bool(merged.pdfSinglePage, false),
    pdfOutline: bool(merged.pdfOutline, true),
    filenameTemplate: str(merged.filenameTemplate, DEFAULT_SETTINGS.filenameTemplate) || DEFAULT_SETTINGS.filenameTemplate,
    customTags: str(merged.customTags, ''),
    extraFrontMatter: str(merged.extraFrontMatter, ''),
    obsidianEnabled: bool(merged.obsidianEnabled, false),
    obsidianVault: str(merged.obsidianVault, ''),
    obsidianFolder: str(merged.obsidianFolder, DEFAULT_SETTINGS.obsidianFolder),
    obsidianMode: obMode,
    obsidianRestUrl: str(merged.obsidianRestUrl, DEFAULT_SETTINGS.obsidianRestUrl),
    obsidianRestToken: str(merged.obsidianRestToken, ''),
    aiEnabled: bool(merged.aiEnabled, false),
    aiBaseUrl: str(merged.aiBaseUrl, DEFAULT_SETTINGS.aiBaseUrl),
    aiApiKey: str(merged.aiApiKey, ''),
    aiModel: str(merged.aiModel, DEFAULT_SETTINGS.aiModel),
    aiMaxChars: aiMaxChars
  };
}

async function setSettings(patch) {
  const current = await getSettings();
  const next = Object.assign({}, current, patch || {});
  await chrome.storage.local.set({ wxExporterSettings: next });
  return next;
}

/* ------------------------------------------------------------------ */
/* CDP 全页长图                                                        */
/* ------------------------------------------------------------------ */

async function withTimeout(promise, timeoutMs, label) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + '超时')), timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Phase 4.4.3：Obsidian Local REST API 写入（URI 模式由 popup 侧直接构造 obsidian://）。
 * REST 模式：PUT {restUrl}/vault/{encodedPath}，Authorization: Bearer {token}。
 * 域名走 optional_host_permissions，调用前按需 chrome.permissions.request。
 * @returns {Promise<{ok:boolean,status?:number,error?:string,requested?:boolean}>}
 */
async function obsidianSend(message) {
  try {
    const settings = await getSettings();
    if (!settings.obsidianEnabled || settings.obsidianMode !== 'rest-api') {
      return { ok: false, error: 'Obsidian REST 模式未启用' };
    }
    const base = String(settings.obsidianRestUrl || '').replace(/\/+$/, '');
    const folder = String(message.folder != null ? message.folder : settings.obsidianFolder || '').replace(/^\/+|\/+$/g, '');
    const contentType = message.contentType || 'text/markdown';
    let filename = String(message.filename || 'untitled.md').replace(/[\\/:*?"<>|]/g, '_');
    if (contentType === 'text/markdown' && !/\.md$/i.test(filename)) {
      filename += '.md';
    }
    const vaultPath = (folder ? folder + '/' : '') + filename;
    const encodedPath = vaultPath.split('/').map((seg) => encodeURIComponent(seg)).join('/');
    const endpoint = base + '/vault/' + encodedPath;
    const token = String(settings.obsidianRestToken || '');
    const headers = { 'Content-Type': contentType };
    if (token) headers.Authorization = 'Bearer ' + token;

    // Service Worker 无用户手势，不可调用 permissions.request；仅用 contains 校验是否已在设置页授权。
    let requested = true;
    try {
      if (chrome.permissions && typeof chrome.permissions.contains === 'function') {
        const origin = new URL(base).origin + '/*';
        requested = await chrome.permissions.contains({ origins: [origin] });
        if (!requested) {
          return { ok: false, error: '未授予 Obsidian 接口域名权限，请到扩展设置页点击保存以授权', requested: false };
        }
      }
    } catch (_) { /* 测试沙箱无 permissions API 时跳过 */ }

    const body = message.body != null ? message.body : String(message.content || '');
    const res = await withTimeout(
      fetch(endpoint, { method: 'PUT', headers, body }),
      Number(message.timeoutMs) || 10000,
      'Obsidian REST 写入'
    );
    if (!res || !res.ok) {
      return { ok: false, status: res && res.status, error: 'Obsidian REST 返回 ' + (res && res.status) };
    }
    return { ok: true, status: res.status, endpoint, requested };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

/**
 * Phase 4.4.4：BYOK AI 摘要与打标。
 * 取正文前 aiMaxChars 字，POST {aiBaseUrl}/chat/completions，要求返回 JSON {summary,bullets,tags}。
 * 20s 超时；任何失败（非 200 / 脏 JSON / 网络错误 / 拒绝授权）一律返回 {ok:false}，绝不抛出、绝不中断导出。
 * @returns {Promise<{ok:boolean,summary?:string,bullets?:string[],tags?:string[],error?:string}>}
 */
async function generateAiSummary(message) {
  try {
    const settings = await getSettings();
    if (!settings.aiEnabled) return { ok: false, error: 'AI 摘要未启用' };

    let parsedUrl;
    try { parsedUrl = new URL(settings.aiBaseUrl); } catch (_) {
      return { ok: false, error: 'AI Base URL 无效' };
    }
    const isLocalEndpoint = /^(?:localhost|127\.0\.0\.1|\[::1\])$/i.test(parsedUrl.hostname);
    if (!settings.aiApiKey && !isLocalEndpoint) return { ok: false, error: '未配置 API Key' };

    const origin = parsedUrl.origin + '/*';
    try {
      if (chrome.permissions && typeof chrome.permissions.contains === 'function') {
        const granted = await chrome.permissions.contains({ origins: [origin] });
        if (!granted) return { ok: false, error: '未授予 AI 接口域名权限，请到扩展设置页保存或测试连接以授权' };
      }
    } catch (_) { /* 无 permissions API 时跳过 */ }

    const text = String(message.text || '').slice(0, Number(settings.aiMaxChars) || 8000);
    const endpoint = String(settings.aiBaseUrl).replace(/\/+$/, '') + '/chat/completions';
    const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 20000) : null;
    const aiHeaders = { 'Content-Type': 'application/json' };
    if (settings.aiApiKey) aiHeaders.Authorization = 'Bearer ' + settings.aiApiKey;
    let res;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: aiHeaders,
        body: JSON.stringify({
          model: settings.aiModel,
          messages: [
            { role: 'system', content: '你是中文文章摘要助手。只输出一个 JSON 对象，字段为 summary(字符串)、bullets(字符串数组，最多5条)、tags(字符串数组)。不要输出其它文字。' },
            { role: 'user', content: text }
          ],
          temperature: 0.3
        }),
        signal: controller ? controller.signal : undefined
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!res || !res.ok) return { ok: false, status: res && res.status, error: 'AI 接口返回 ' + (res && res.status) };

    const payload = await res.json();
    const raw = payload && payload.choices && payload.choices[0] && payload.choices[0].message && payload.choices[0].message.content;
    if (!raw) return { ok: false, error: 'AI 返回内容为空' };
    let parsed;
    try {
      const cleaned = String(raw).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      parsed = JSON.parse(cleaned);
    } catch (_) {
      return { ok: false, error: 'AI 返回非 JSON' };
    }
    const summary = String(parsed.summary || '').trim();
    if (!summary) return { ok: false, error: 'AI 摘要为空' };
    const bullets = Array.isArray(parsed.bullets)
      ? parsed.bullets.map((b) => String(b).trim()).filter(Boolean).slice(0, 5)
      : [];
    const tags = Array.isArray(parsed.tags)
      ? parsed.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 10)
      : [];
    return { ok: true, summary, bullets, tags };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

function base64ToUint8(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * 将多张全视口 PNG 截图按精确裁剪区域纵向无损拼接为完整长图（Service Worker 原生 OffscreenCanvas）。
 * 不依赖 CDP clip 坐标（规避 Chrome 不同版本下 clip.y 文档/视口坐标歧义导致的后续空白页 Bug）。
 * @param {Array<{base64:string, sx:number, sy:number, sw:number, sh:number, dy:number}>} slices
 * @param {number} width
 * @param {number} totalHeight
 * @param {number} scale
 * @returns {Promise<string>}
 */
async function stitchPngSlices(slices, width, totalHeight, scale) {
  if (!slices.length) throw new Error('未获取到任何截图分片');
  if (typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') {
    return slices[0].base64;
  }
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(totalHeight * scale));
  const canvas = new OffscreenCanvas(outW, outH);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outW, outH);
  for (const slice of slices) {
    const blob = new Blob([base64ToUint8(slice.base64)], { type: 'image/png' });
    const bitmap = await createImageBitmap(blob);
    try {
      const sx = Math.max(0, Math.min(bitmap.width - 1, Math.round(slice.sx * scale)));
      const sy = Math.max(0, Math.min(bitmap.height - 1, Math.round(slice.sy * scale)));
      const sw = Math.max(1, Math.min(Math.round(slice.sw * scale), bitmap.width - sx));
      const sh = Math.max(1, Math.min(Math.round(slice.sh * scale), bitmap.height - sy));
      const dy = Math.max(0, Math.round(slice.dy * scale));
      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, dy, sw, sh);
    } finally {
      if (typeof bitmap.close === 'function') bitmap.close();
    }
  }
  const outBlob = await canvas.convertToBlob({ type: 'image/png' });
  const buffer = await outBlob.arrayBuffer();
  return arrayBufferToBase64(buffer);
}

/**
 * 在 Emulation 视口生效后重新测量 [data-wx-screenshot-root="1"] 的精确文档坐标，
 * 避免视口宽度变化导致 margin: 0 auto 居中偏移、左右裁切。
 */
async function remeasureLongPngClip(debuggee, fallbackClip) {
  try {
    const evalResp = await withTimeout(chrome.debugger.sendCommand(debuggee, 'Runtime.evaluate', {
      expression: `(function(){
        var nodes = Array.from(document.querySelectorAll('[data-wx-screenshot-root="1"]'));
        if (!nodes.length) return null;
        var rects = nodes.map(function(n){ return n.getBoundingClientRect(); });
        var left = Math.min.apply(null, rects.map(function(r){ return r.left; }));
        var top = Math.min.apply(null, rects.map(function(r){ return r.top; }));
        var right = Math.max.apply(null, rects.map(function(r){ return r.right; }));
        var bottom = Math.max.apply(null, rects.map(function(r){ return r.bottom; }));
        return {
          x: Math.max(0, Math.floor(left + (window.scrollX || 0))),
          y: Math.max(0, Math.floor(top + (window.scrollY || 0))),
          width: Math.ceil(right - left),
          height: Math.ceil(bottom - top)
        };
      })()`,
      returnByValue: true
    }), 10000, '重新测量正文边界');
    const val = evalResp && evalResp.result && evalResp.result.value;
    if (val && val.width > 0 && val.height > 0) return val;
  } catch (_) { /* 测试环境未实现 Runtime.evaluate 时沿用 fallbackClip */ }
  return fallbackClip;
}

const LONG_PNG_SLICE_HEIGHT = 1200; // 每片 1200 CSS px，彻底避开 Chrome GPU 纹理上限
const LONG_PNG_MAX_HEIGHT = 30000;  // 限制在 OffscreenCanvas 32767px 安全上限内

async function captureLongPng(message) {
  const tabId = Number(message && message.tabId);
  const clip = message && message.clip;
  const filename = String((message && message.filename) || 'wechat-article.png');
  if (!Number.isInteger(tabId) || tabId < 0 || !clip ||
      !(Number(clip.width) > 0) || !(Number(clip.height) > 0)) {
    return { ok: false, error: '长图截图参数无效' };
  }
  if (!chrome.debugger || typeof chrome.debugger.attach !== 'function' ||
      typeof chrome.debugger.sendCommand !== 'function') {
    return { ok: false, error: '调试权限未授权或当前 Chrome 不支持 CDP 截图' };
  }

  const debuggee = { tabId };
  let emulated = false;
  try {
    await withTimeout(chrome.debugger.attach(debuggee, '1.3'), 30000, '连接调试会话');
    const initialClip = {
      x: Math.max(0, Math.floor(Number(clip.x) || 0)),
      y: Math.max(0, Math.floor(Number(clip.y) || 0)),
      width: Math.ceil(Number(clip.width)),
      height: Math.ceil(Number(clip.height))
    };
    const scale = initialClip.height > 8000 ? 1 : 2;

    // 1) 设定固定安全视口 + 目标 DPR（deviceScaleFactor = scale）
    await withTimeout(chrome.debugger.sendCommand(debuggee, 'Emulation.setDeviceMetricsOverride', {
      width: Math.max(initialClip.width + 50, 800),
      height: LONG_PNG_SLICE_HEIGHT,
      deviceScaleFactor: scale,
      mobile: false
    }), 15000, '设置截屏视口');
    emulated = true;
    await sleep(60);

    // 2) 在新视口宽度下重新测量正文精确文档坐标，彻底消除左右偏移裁切
    const measured = await remeasureLongPngClip(debuggee, initialClip);
    const clipX = Math.max(0, Math.floor(Number(measured.x) || 0));
    const clipY = Math.max(0, Math.floor(Number(measured.y) || 0));
    const clipWidth = Math.ceil(Number(measured.width));
    const clipHeight = Math.min(Math.ceil(Number(measured.height)), LONG_PNG_MAX_HEIGHT);

    // 3) 滚动截取当前可见视口（不传 clip、不传 captureBeyondViewport），
    //    由 OffscreenCanvas 按实际 scrollY 精确裁剪拼接，100% 消除空白页与平铺重复。
    const slices = [];
    for (let offset = 0; offset < clipHeight; offset += LONG_PNG_SLICE_HEIGHT) {
      const targetDocY = clipY + offset;
      const sliceH = Math.min(LONG_PNG_SLICE_HEIGHT, clipHeight - offset);
      let actualScrollY = targetDocY;
      try {
        const scrollResp = await withTimeout(chrome.debugger.sendCommand(debuggee, 'Runtime.evaluate', {
          expression: '(async function(){ window.scrollTo({ top: ' + targetDocY + ', left: 0, behavior: "instant" }); await new Promise(function(r){ requestAnimationFrame(function(){ requestAnimationFrame(r); }); }); return window.scrollY; })()',
          awaitPromise: true,
          returnByValue: true
        }), 10000, '滚动页面');
        const val = scrollResp && scrollResp.result && scrollResp.result.value;
        if (typeof val === 'number' && Number.isFinite(val)) actualScrollY = val;
      } catch (_) { /* 单元测试桩不支持 Runtime.evaluate 时按目标偏移处理 */ }

      const localY = Math.max(0, targetDocY - actualScrollY);
      const shot = await withTimeout(chrome.debugger.sendCommand(debuggee, 'Page.captureScreenshot', {
        format: 'png',
        fromSurface: true
      }), 60000, 'CDP 分片截图');
      if (!shot || !shot.data) throw new Error('CDP 未返回截图数据');
      slices.push({
        base64: shot.data,
        sx: clipX,
        sy: localY,
        sw: clipWidth,
        sh: sliceH,
        dy: offset
      });
    }

    const finalBase64 = await stitchPngSlices(slices, clipWidth, clipHeight, scale);
    const downloadId = await withTimeout(chrome.downloads.download({
      url: 'data:image/png;base64,' + finalBase64,
      filename,
      saveAs: false,
      conflictAction: 'uniquify'
    }), 60000, '保存长图');
    return { ok: true, downloadId, scale, slices: slices.length };
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error) };
  } finally {
    if (emulated) {
      try { await withTimeout(chrome.debugger.sendCommand(debuggee, 'Emulation.clearDeviceMetricsOverride', {}), 5000, '还原视口'); } catch (_) { /* 已分离或页面已关闭 */ }
    }
    // 无论 attach 后的哪一步失败，都清除调试会话与浏览器提示横幅。
    try { await withTimeout(chrome.debugger.detach(debuggee), 10000, '分离调试会话'); } catch (_) { /* 已分离或页面已关闭 */ }
    // Popup 可能已被用户关闭，后台仍负责恢复内容脚本注入的页面状态。
    try {
      if (chrome.tabs && typeof chrome.tabs.sendMessage === 'function') {
        await withTimeout(chrome.tabs.sendMessage(tabId, { action: 'CLEANUP_LONG_PNG' }), 5000, '恢复页面');
      }
    } catch (_) { /* 页面导航或关闭时无需再恢复 */ }
  }
}

/**
 * CDP 静默 PDF（plan 4.2.1 / TC-24）
 * attach → Page.printToPDF → downloads.download → finally: detach + CLEANUP_PDF_PRINT
 */
const PDF_MARGIN_INCH = {
  compact: { top: 10 / 25.4, bottom: 10 / 25.4, left: 12 / 25.4, right: 12 / 25.4 },
  standard: { top: 16 / 25.4, bottom: 16 / 25.4, left: 18 / 25.4, right: 18 / 25.4 },
  large: { top: 18 / 25.4, bottom: 18 / 25.4, left: 20 / 25.4, right: 20 / 25.4 }
};

async function printSilentPdf(message) {
  const tabId = Number(message && message.tabId);
  const filename = String((message && message.filename) || 'wechat-article.pdf');
  const preset = PDF_MARGIN_INCH[message && message.pdfPreset] ? message.pdfPreset : 'standard';
  const singlePage = !!(message && message.pdfSinglePage);
  const contentHeightPx = Number(message && message.contentHeightPx) || 0;
  const outline = !(message && message.pdfOutline === false);

  if (!Number.isInteger(tabId) || tabId < 0) {
    return { ok: false, error: '静默 PDF 参数无效：缺少 tabId' };
  }
  if (!chrome.debugger || typeof chrome.debugger.attach !== 'function' ||
      typeof chrome.debugger.sendCommand !== 'function') {
    return { ok: false, error: '调试权限未授权或当前 Chrome 不支持 CDP', fallback: true };
  }

  const debuggee = { tabId };
  const margins = PDF_MARGIN_INCH[preset];
  // 单页长 PDF：正文像素高 → 英寸（96 DPI）+ 0.8 余量；Chrome 单页上限 200 英寸。
  let paperHeight = 11.69;
  let fellBackToPaged = false;
  if (singlePage && contentHeightPx > 0) {
    const heightIn = contentHeightPx / 96 + 0.8;
    if (heightIn > 200) {
      fellBackToPaged = true;
      paperHeight = 11.69;
    } else {
      paperHeight = Math.max(11.69, heightIn);
    }
  }

  let printOptions;
  if (singlePage && !fellBackToPaged) {
    printOptions = {
      paperWidth: 8.27,
      paperHeight,
      marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
      printBackground: true,
      displayHeaderFooter: false,
      preferCSSPageSize: false,
      generateDocumentOutline: outline
    };
  } else {
    printOptions = {
      paperWidth: 8.27,
      paperHeight: 11.69,
      marginTop: margins.top, marginBottom: margins.bottom,
      marginLeft: margins.left, marginRight: margins.right,
      printBackground: true,
      displayHeaderFooter: false,
      preferCSSPageSize: true,
      generateDocumentOutline: outline
    };
  }

  try {
    await withTimeout(chrome.debugger.attach(debuggee, '1.3'), 30000, '连接调试会话');
    const response = await withTimeout(
      chrome.debugger.sendCommand(debuggee, 'Page.printToPDF', printOptions),
      120000, 'CDP 打印 PDF'
    );
    if (!response || !response.data) throw new Error('CDP 未返回 PDF 数据');
    const downloadId = await withTimeout(chrome.downloads.download({
      url: 'data:application/pdf;base64,' + response.data,
      filename,
      saveAs: false,
      conflictAction: 'uniquify'
    }), 60000, '保存 PDF');
    return { ok: true, downloadId, fellBackToPaged };
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error) };
  } finally {
    try { await withTimeout(chrome.debugger.detach(debuggee), 10000, '分离调试会话'); } catch (_) { /* 已分离 */ }
    try {
      if (chrome.tabs && typeof chrome.tabs.sendMessage === 'function') {
        await withTimeout(chrome.tabs.sendMessage(tabId, { action: 'CLEANUP_PDF_PRINT' }), 5000, '恢复页面');
      }
    } catch (_) { /* 页面导航或关闭时无需再恢复 */ }
  }
}

/* ------------------------------------------------------------------ */
/* Phase 5：批量与合集调度                                             */
/* ------------------------------------------------------------------ */

// 已注册站点的 URL 匹配（Phase 6 会扩展为 registry 驱动，这里先覆盖微信与四个目标站点）
const BATCH_SITE_PATTERNS = [
  /^https?:\/\/mp\.weixin\.qq\.com\//i,
  /^https?:\/\/zhuanlan\.zhihu\.com\//i,
  /^https?:\/\/(www\.)?zhihu\.com\//i,
  /^https?:\/\/juejin\.cn\//i,
  /^https?:\/\/(www\.)?sspai\.com\//i,
  /^https?:\/\/blog\.csdn\.net\//i
];

function isBatchSupportedUrl(url) {
  const value = String(url || '');
  return BATCH_SITE_PATTERNS.some((pattern) => pattern.test(value));
}

/**
 * 逐标签页采集一篇文章，超时与异常都转换为可记录的错误。
 * @param {number} tabId
 */
async function extractForBatch(tabId) {
  if (!chrome.tabs || typeof chrome.tabs.sendMessage !== 'function') throw new Error('tabs.sendMessage 不可用');
  const response = await withTimeout(
    chrome.tabs.sendMessage(tabId, { action: 'EXTRACT_FOR_BATCH' }),
    60000, '采集标签页 ' + tabId
  );
  if (!response || response.ok !== true) throw new Error((response && response.error) || '采集失败');
  return response;
}

/**
 * BATCH_EXPORT_TABS：串行控速采集当前窗口内所有受支持标签页。
 * 单篇失败记入 errors[] 并跳过，不中断整批；返回汇总数据交由上层打包 ZIP / 合集 EPUB。
 */
async function batchExportTabs(message) {
  const opts = message || {};
  const delayMs = Number.isFinite(opts.delayMs) ? Math.max(0, opts.delayMs) : 400;

  let allTabs = [];
  if (chrome.tabs && typeof chrome.tabs.query === 'function') {
    allTabs = await withTimeout(chrome.tabs.query({ currentWindow: true }), 15000, '查询标签页') || [];
  }
  let targets = Array.from(allTabs || []).filter((tab) => tab && isBatchSupportedUrl(tab.url));
  if (Array.isArray(opts.tabIds) && opts.tabIds.length) {
    const wanted = new Set(opts.tabIds);
    targets = targets.filter((tab) => wanted.has(tab.id));
  }

  const articles = [];
  const errors = [];
  for (let index = 0; index < targets.length; index += 1) {
    const tab = targets[index];
    if (index > 0 && delayMs > 0) await sleep(delayMs);
    try {
      const result = await extractForBatch(tab.id);
      articles.push(Object.assign({ tabId: tab.id, url: tab.url }, result.article || result));
    } catch (error) {
      errors.push({ tabId: tab.id, url: tab.url, error: String(error && error.message ? error.message : error) });
    }
  }

  const lines = ['# 批量归档索引', ''];
  articles.forEach((article, index) => {
    lines.push((index + 1) + '. [' + (article.title || '未命名文章') + '](' + (article.url || '#') + ')' +
      (article.account ? ' — ' + article.account : ''));
  });
  if (errors.length) {
    lines.push('', '> 采集失败 ' + errors.length + ' 篇，已跳过。');
  }

  return {
    ok: true,
    mode: opts.mode || 'zip',
    articles,
    errors,
    indexMarkdown: lines.join('\n') + '\n',
    summary: { total: targets.length, success: articles.length, failed: errors.length }
  };
}

/* ------------------------------------------------------------------ */
/* 生命周期                                                            */
/* ------------------------------------------------------------------ */

const CONTEXT_MENU_ITEMS = [
  { id: 'ctx-export-md', title: '导出 Markdown', action: 'EXPORT_MARKDOWN' },
  { id: 'ctx-copy-md', title: '复制 Markdown 到剪贴板', action: 'COPY_MARKDOWN' },
  { id: 'ctx-export-pdf', title: '导出 PDF', action: 'EXPORT_PDF' },
  { id: 'ctx-export-html', title: '导出离线 HTML', action: 'EXPORT_HTML' },
  { id: 'ctx-export-epub', title: '导出 EPUB 电子书', action: 'EXPORT_EPUB' },
  { id: 'ctx-export-selection', title: '剪藏选中内容为 Markdown', action: 'EXPORT_SELECTION' }
];

// BUG-03：右键菜单覆盖五大站点（与 manifest.content_scripts.matches 对齐）
const CONTEXT_MENU_URL_PATTERNS = [
  'https://mp.weixin.qq.com/s*',
  'https://zhuanlan.zhihu.com/p/*',
  'https://www.zhihu.com/question/*/answer/*',
  'https://juejin.cn/post/*',
  'https://sspai.com/post/*',
  'https://www.sspai.com/post/*',
  'https://blog.csdn.net/*/article/details/*'
];

function registerContextMenus() {
  if (!chrome.contextMenus || typeof chrome.contextMenus.create !== 'function') return;
  const createAll = () => {
    chrome.contextMenus.create({
      id: 'wx-exporter-parent',
      title: '导出文章',
      contexts: ['page', 'selection'],
      documentUrlPatterns: CONTEXT_MENU_URL_PATTERNS.slice()
    });
    CONTEXT_MENU_ITEMS.forEach((item) => {
      const contexts = item.id === 'ctx-export-selection' ? ['selection'] : ['page'];
      chrome.contextMenus.create({
        id: item.id,
        parentId: 'wx-exporter-parent',
        title: item.title,
        contexts,
        documentUrlPatterns: CONTEXT_MENU_URL_PATTERNS.slice()
      });
    });
  };
  // BUG-07：先清理旧菜单，避免热重载 / 更新时重复 ID 报错（兼容无 removeAll 的测试桩）
  try {
    if (typeof chrome.contextMenus.removeAll === 'function') {
      chrome.contextMenus.removeAll(() => {
        try { createAll(); } catch (_) { /* 环境不支持则忽略 */ }
      });
      return;
    }
  } catch (_) { /* removeAll 异常时回退直接创建 */ }
  try { createAll(); } catch (_) { /* 菜单已注册或环境不支持 */ }
}

function forwardActionToTab(tabId, action, extra) {
  if (!chrome.tabs || typeof chrome.tabs.sendMessage !== 'function') return Promise.resolve({ ok: false, error: 'tabs 通道不可用' });
  return Promise.resolve(chrome.tabs.sendMessage(tabId, Object.assign({ action }, extra || {})))
    .catch((error) => ({ ok: false, error: String(error && error.message ? error.message : error) }));
}

/**
 * BUG-04：右键 / 快捷键统一入口——读取完整设置，强制 download:true，
 * 并对 COPY_MARKDOWN / EXPORT_PDF 做专属处理。
 */
async function executeTabAction(tabId, action, label) {
  let settings = {};
  try { settings = await getSettings(); } catch (_) { settings = {}; }
  const runSettings = Object.assign({}, settings, { download: true });

  // BUG-04：静默 PDF 优先，失败回退到 content 的 window.print() 路径
  if (action === 'EXPORT_PDF' && runSettings.pdfSilentMode !== false &&
      chrome.debugger && typeof chrome.debugger.attach === 'function') {
    const prepared = await forwardActionToTab(tabId, 'PREPARE_PDF_PRINT', { settings: runSettings });
    if (prepared && prepared.ok && prepared.data && prepared.data.ok) {
      const prep = prepared.data;
      const printed = await printSilentPdf({
        tabId,
        filename: prep.filename || 'wechat-article.pdf',
        pdfPreset: runSettings.pdfPreset,
        pdfSinglePage: runSettings.pdfSinglePage,
        pdfOutline: runSettings.pdfOutline,
        contentHeightPx: prep.contentHeightPx
      });
      if (printed && printed.ok) return { ok: true, action, silent: true };
      // 静默失败：清理页面后回退普通导出
      try { await forwardActionToTab(tabId, 'CLEANUP_PDF_PRINT', {}); } catch (_) { /* noop */ }
    }
  }

  const extra = { settings: runSettings };
  if (action === 'COPY_MARKDOWN') extra.writeClipboard = true;
  const resp = await forwardActionToTab(tabId, action, extra);
  if (action === 'COPY_MARKDOWN' && resp && resp.ok) {
    const charCount = Number((resp.charCount || (resp.data && resp.data.charCount)) || 0);
    return { ok: true, action, message: '已复制 ' + charCount + ' 字 Markdown 到剪贴板' };
  }
  return resp && resp.ok ? { ok: true, action } : { ok: false, action, error: resp && resp.error };
}

if (chrome.contextMenus && chrome.contextMenus.onClicked && typeof chrome.contextMenus.onClicked.addListener === 'function') {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    const item = CONTEXT_MENU_ITEMS.find((entry) => entry.id === info.menuItemId);
    if (!item || !tab || tab.id == null) return;
    Promise.resolve(executeTabAction(tab.id, item.action, item.title))
      .then((resp) => {
        const ok = resp && resp.ok;
        const message = (item.action === 'COPY_MARKDOWN' && ok && resp.message)
          ? resp.message
          : (ok ? '已开始导出：' + item.title : '导出失败，请在弹窗中重试');
        forwardActionToTab(tab.id, 'SHOW_TOAST', {
          message,
          tone: ok ? 'success' : 'error'
        }).catch(() => {});
      })
      .catch(() => {});
  });
}

if (chrome.commands && chrome.commands.onCommand && typeof chrome.commands.onCommand.addListener === 'function') {
  chrome.commands.onCommand.addListener((command, tab) => {
    const map = {
      'export-markdown': 'EXPORT_MARKDOWN',
      'copy-markdown': 'COPY_MARKDOWN',
      'export-pdf': 'EXPORT_PDF'
    };
    const action = map[command];
    if (!action) return;
    (tab && tab.id != null
      ? Promise.resolve(tab)
      : (chrome.tabs && chrome.tabs.query ? chrome.tabs.query({ active: true, currentWindow: true }) : Promise.resolve([]))
    ).then((result) => {
      const target = Array.isArray(result) ? result[0] : result;
      if (!target || target.id == null) return;
      return executeTabAction(target.id, action, action).then((resp) => {
        const ok = resp && resp.ok;
        const message = (action === 'COPY_MARKDOWN' && ok && resp.message)
          ? resp.message
          : (ok ? '快捷键已触发：' + action : '导出失败，请在弹窗中重试');
        return forwardActionToTab(target.id, 'SHOW_TOAST', {
          message,
          tone: ok ? 'success' : 'error'
        });
      });
    }).catch(() => {});
  });
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenus();
  // BUG-07：删除冗余的并发 get/set，统一由 getSettings 合并默认值后单次写入
  getSettings()
    .then((settings) => chrome.storage.local.set({ wxExporterSettings: settings }))
    .catch(() => { /* 初始化失败不影响使用，popup 侧仍会兜底 */ });
});

/* ------------------------------------------------------------------ */
/* 消息路由                                                            */
/* ------------------------------------------------------------------ */

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const action = message && message.action;

  if (action === 'FETCH_IMAGE') {
    fetchImage(message.url, { timeoutMs: message.timeoutMs })
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, url: message?.url, error: String(error?.message || error) }));
    return true; // 异步响应
  }

  if (action === 'FETCH_IMAGES') {
    const urls = Array.isArray(message.urls) ? message.urls : [];
    Promise.all(urls.map((url) => fetchImage(url, { timeoutMs: message.timeoutMs })))
      .then((results) => sendResponse({ ok: true, results }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error), results: [] }));
    return true;
  }

  if (action === 'DOWNLOAD_DATA_URL') {
    const url = String(message.dataUrl || '');
    const filename = String(message.filename || 'download');
    if (!/^data:/i.test(url)) {
      sendResponse({ ok: false, error: '仅支持 data: URL' });
      return false;
    }
    chrome.downloads.download({ url, filename, saveAs: false, conflictAction: 'uniquify' })
      .then((downloadId) => sendResponse({ ok: true, downloadId }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (action === 'CAPTURE_LONG_PNG') {
    captureLongPng(message)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (action === 'PRINT_SILENT_PDF') {
    printSilentPdf(message)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (action === 'OBSIDIAN_SEND') {
    obsidianSend(message)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (action === 'GENERATE_AI_SUMMARY') {
    generateAiSummary(message)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (action === 'BATCH_EXPORT_TABS') {
    batchExportTabs(message)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (action === 'GET_SETTINGS') {
    getSettings()
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (action === 'SET_SETTINGS') {
    setSettings(message.patch)
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (action === 'PING') {
    sendResponse({ ok: true, from: 'background', ts: Date.now() });
    return false;
  }

  return false;
});
