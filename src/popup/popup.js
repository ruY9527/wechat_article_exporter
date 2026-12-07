/* eslint-disable no-console */
'use strict';

/**
 * popup.js — 扩展弹窗交互
 *
 * 对应设计文档 4.5：
 *   · 页面状态提示栏（匹配 mp.weixin.qq.com/s，否则禁用按钮）
 *   · 导出选项（持久化到 chrome.storage.local）
 *   · 两个主操作按钮 + 进度反馈条
 *   · 消息协议：EXPORT_MARKDOWN / EXPORT_PDF / EXPORT_PROGRESS
 */

const DEFAULT_SETTINGS = Object.freeze({
  bundleImages: true,
  frontMatter: true,
  convertWebp: false,
  keepMediaPlaceholders: true,
  includeComments: false,
  pdfSilentMode: true,
  pdfPreset: 'standard',
  pdfSinglePage: false,
  pdfOutline: true,
  filenameTemplate: '{{title}}',
  customTags: '',
  extraFrontMatter: '',
  obsidianEnabled: false,
  obsidianVault: '',
  obsidianFolder: 'Clippings/',
  obsidianMode: 'uri',
  obsidianRestUrl: 'http://127.0.0.1:27123',
  obsidianRestToken: '',
  aiEnabled: false,
  aiBaseUrl: 'https://api.deepseek.com/v1',
  aiApiKey: '',
  aiModel: 'deepseek-chat',
  aiMaxChars: 8000
});

/**
 * 支持站点 URL 判定（与 manifest.json content_scripts.matches 保持一致）。
 * BUG-01：覆盖公众号 / 知乎 / 掘金 / 少数派 / CSDN，不再只认微信。
 */
const ARTICLE_URL_PATTERNS = [
  /^https:\/\/mp\.weixin\.qq\.com\/s(?:[/?#]|$)/i,
  /^https:\/\/zhuanlan\.zhihu\.com\/p\//i,
  /^https:\/\/www\.zhihu\.com\/question\/[^/]+\/answer\//i,
  /^https:\/\/juejin\.cn\/post\//i,
  /^https:\/\/(?:www\.)?sspai\.com\/post\//i,
  /^https:\/\/blog\.csdn\.net\/[^/]+\/article\/details\//i
];

function isSupportedArticleUrl(url) {
  const value = String(url || '');
  return ARTICLE_URL_PATTERNS.some((pattern) => pattern.test(value));
}

/** 进度阶段 → 进度条百分比 / 说明 */
const STAGE_MAP = {
  extracting: { percent: 8, text: '正在提取正文…' },
  downloading: { percent: 10, text: '正在下载图片…' },
  converting: { percent: 82, text: '正在转换 Markdown…' },
  packing: { percent: 90, text: '正在打包 ZIP…' },
  saving: { percent: 97, text: '正在保存文件…' },
  preloading: { percent: 35, text: '正在加载全部图片…' },
  printing: { percent: 80, text: '正在打开打印预览…' },
  done: { percent: 100, text: '完成' }
};

const ui = {};

let activeTabId = null;
let busy = false;
let pageReady = false;
// 保存从 storage 载入的完整设置（含 options 页写入的 filenameTemplate / AI / Obsidian 等），
// popup UI 只覆盖自己可见的 5 项，其余原样透传给 content.js。
let loadedSettings = Object.assign({}, DEFAULT_SETTINGS);

/* ------------------------------------------------------------------ */
/* 初始化                                                              */
/* ------------------------------------------------------------------ */

document.addEventListener('DOMContentLoaded', () => {
  cacheDom();
  bindEvents();
  chrome.runtime.onMessage.addListener(handleProgressMessage);
  initialize();
});

function cacheDom() {
  ui.statusBar = document.getElementById('page-status');
  ui.statusText = document.getElementById('page-status-text');
  ui.historyBadge = document.getElementById('history-badge');
  ui.optBundle = document.getElementById('opt-bundle');
  ui.optFrontMatter = document.getElementById('opt-frontmatter');
  ui.optWebp = document.getElementById('opt-webp');
  ui.optMedia = document.getElementById('opt-media');
  ui.optComments = document.getElementById('opt-comments');
  ui.btnMarkdown = document.getElementById('btn-markdown');
  ui.btnCopy = document.getElementById('btn-copy');
  ui.btnPdf = document.getElementById('btn-pdf');
  ui.btnHtml = document.getElementById('btn-html');
  ui.btnEpub = document.getElementById('btn-epub');
  ui.btnLongPng = document.getElementById('btn-long-png');
  ui.btnSettings = document.getElementById('btn-settings');
  ui.btnBatch = document.getElementById('btn-batch');
  ui.batchMode = document.getElementById('batch-mode');
  ui.btnObsidian = document.getElementById('btn-obsidian');
  ui.progress = document.getElementById('progress');
  ui.progressFill = document.getElementById('progress-fill');
  ui.progressText = document.getElementById('progress-text');
  ui.hint = document.getElementById('hint');
}

function bindEvents() {
  ui.optBundle.addEventListener('change', persistSettings);
  ui.optFrontMatter.addEventListener('change', persistSettings);
  ui.optWebp.addEventListener('change', persistSettings);
  ui.optMedia.addEventListener('change', persistSettings);
  ui.optComments.addEventListener('change', persistSettings);
  ui.btnMarkdown.addEventListener('click', onExportMarkdown);
  ui.btnCopy.addEventListener('click', onCopyMarkdown);
  ui.btnPdf.addEventListener('click', onExportPdf);
  ui.btnHtml.addEventListener('click', onExportHtml);
  ui.btnEpub.addEventListener('click', onExportEpub);
  ui.btnLongPng.addEventListener('click', onExportLongPng);
  if (ui.btnSettings) ui.btnSettings.addEventListener('click', onOpenSettings);
  if (ui.btnBatch) ui.btnBatch.addEventListener('click', onBatchExport);
  if (ui.btnObsidian) ui.btnObsidian.addEventListener('click', onSendToObsidian);
}

function onOpenSettings() {
  try {
    if (chrome.runtime && chrome.runtime.openOptionsPage) {
      chrome.runtime.openOptionsPage();
    } else {
      chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html') });
    }
  } catch (_) { /* 忽略 */ }
}

async function initialize() {
  await loadSettings();

  let tab = null;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch (error) {
    setStatus('error', '无法读取当前标签页：' + errorText(error));
    disableActions(true);
    return;
  }

  if (!tab || typeof tab.id !== 'number') {
    setStatus('error', '无法读取当前标签页信息');
    disableActions(true);
    return;
  }

  activeTabId = tab.id;

  // TC-01：非支持站点拦截（BUG-01：多站点白名单）
  if (!tab.url || !isSupportedArticleUrl(tab.url)) {
    setStatus('warn', '仅支持公众号 / 知乎 / 掘金 / 少数派 / CSDN 文章页');
    disableActions(true);
    refreshHistoryBadge(false);
    return;
  }

  // 页面是文章页，进一步确认内容脚本可用（扩展刷新后旧页面会掉线）
  const ping = await sendToTab({ action: 'PING_PAGE' }, 1500);
  if (!ping.ok) {
    setStatus('warn', '内容脚本未就绪，请刷新该文章页面后重新打开本弹窗');
    disableActions(true);
    return;
  }
  if (!ping.data || ping.data.supported !== true) {
    setStatus('warn', '未检测到文章正文，请确认页面已完全加载');
    disableActions(true);
    refreshHistoryBadge(false);
    setObsidianButton(false);
    return;
  }

  pageReady = true;
  setStatus('ok', '已就绪：' + shortenUrl(tab.url));
  disableActions(false);
  if (ui.btnBatch) ui.btnBatch.disabled = false;
  setObsidianButton(loadedSettings.obsidianEnabled === true);
  refreshHistoryBadge(true);
}

/** BUG-05：查询当前文章是否归档过，有则显示去重提示条。 */
async function refreshHistoryBadge(enabled) {
  if (!ui.historyBadge) return;
  if (!enabled) {
    ui.historyBadge.hidden = true;
    ui.historyBadge.textContent = '';
    return;
  }
  try {
    const response = await sendToTab({ action: 'CHECK_HISTORY' }, 5000);
    const record = response && response.ok && response.data && response.data.record;
    if (!record) {
      ui.historyBadge.hidden = true;
      ui.historyBadge.textContent = '';
      return;
    }
    const date = String(record.exportedAt || '').slice(0, 10);
    const formats = Array.isArray(record.formats) ? record.formats.map((f) => String(f).toUpperCase()) : [];
    ui.historyBadge.textContent = '已于 ' + date + ' 归档过' + (formats.length ? '（' + formats.join(', ') + '）' : '');
    ui.historyBadge.hidden = false;
  } catch (_) {
    ui.historyBadge.hidden = true;
  }
}

/** BUG-06：Obsidian 直达按钮仅在开启且页面就绪时显示。 */
function setObsidianButton(visible) {
  if (!ui.btnObsidian) return;
  ui.btnObsidian.hidden = !visible;
  ui.btnObsidian.disabled = !visible;
}

/** BUG-06：点击后由 content.js 发送 SEND_TO_OBSIDIAN。 */
async function onSendToObsidian() {
  if (busy) return;
  setBusy(true);
  clearHint();
  showProgress(null, '正在存入 Obsidian…');
  try {
    const result = await sendToTab({ action: 'SEND_TO_OBSIDIAN', settings: readSettings() }, 60000);
    if (!result.ok) throw new Error(result.error);
    const data = result.data || {};
    if (data.ok === false) throw new Error(data.error);
    showProgress(100, '已存入 Obsidian');
    showHint('success', '文章已发送到 Obsidian');
  } catch (error) {
    showProgress(0, '存入失败');
    showHint('error', friendlyError(errorText(error)));
  } finally {
    setBusy(false);
  }
}

/* ------------------------------------------------------------------ */
/* 设置                                                                */
/* ------------------------------------------------------------------ */

async function loadSettings() {
  let settings = Object.assign({}, DEFAULT_SETTINGS);
  try {
    const stored = await chrome.storage.local.get('wxExporterSettings');
    if (stored && stored.wxExporterSettings) {
      settings = Object.assign(settings, stored.wxExporterSettings);
    }
  } catch (_) {
    /* 读取失败时用默认值 */
  }
  loadedSettings = settings;
  ui.optBundle.checked = settings.bundleImages !== false;
  ui.optFrontMatter.checked = settings.frontMatter !== false;
  ui.optWebp.checked = settings.convertWebp === true;
  ui.optMedia.checked = settings.keepMediaPlaceholders !== false;
  ui.optComments.checked = settings.includeComments === true;
}

async function persistSettings() {
  // 只覆盖 popup 可见的 5 项，保留 options 页写入的其余设置
  const settings = Object.assign({}, loadedSettings, {
    bundleImages: ui.optBundle.checked,
    frontMatter: ui.optFrontMatter.checked,
    convertWebp: ui.optWebp.checked,
    keepMediaPlaceholders: ui.optMedia.checked,
    includeComments: ui.optComments.checked
  });
  loadedSettings = settings;
  try {
    await chrome.storage.local.set({ wxExporterSettings: settings });
  } catch (error) {
    showHint('error', '保存设置失败：' + errorText(error));
  }
}

function readSettings() {
  return Object.assign({}, loadedSettings, {
    bundleImages: ui.optBundle.checked,
    frontMatter: ui.optFrontMatter.checked,
    convertWebp: ui.optWebp.checked,
    keepMediaPlaceholders: ui.optMedia.checked,
    includeComments: ui.optComments.checked
  });
}

/* ------------------------------------------------------------------ */
/* 导出动作                                                            */
/* ------------------------------------------------------------------ */

async function onExportMarkdown() {
  if (busy) return;
  const settings = readSettings();
  const bundleNote = settings.bundleImages ? '含图片 ZIP' : '纯 Markdown';

  setBusy(true);
  clearHint();
  showProgress(0, '正在提取正文…');

  const result = await sendToTab(
    { action: 'EXPORT_MARKDOWN', settings: Object.assign({}, settings, { download: true }) },
    settings.bundleImages ? 180000 : 60000
  );

  setBusy(false);

  if (!result.ok) {
    showProgress(0, '导出失败');
    showHint('error', friendlyError(result.error));
    return;
  }

  const data = result.data || {};
  if (data.ok === false) {
    showProgress(0, '导出失败');
    showHint('error', friendlyError(data.error));
    return;
  }

  showProgress(100, '导出完成');
  refreshHistoryBadge(true);

  const failed = Number(data.imageFailed || 0);
  const total = Number(data.imageTotal || 0);
  const savedName = data.filename || '文章';

  if (failed > 0) {
    // TC-07：失败图片保留原链接
    showHint('warn', failed + ' 张图片下载失败，已保留原链接。文件：' + savedName);
  } else if (data.mode === 'zip' && total > 0) {
    showHint('success', '已打包 ' + total + ' 张图片：' + savedName);
  } else {
    showHint('success', '已保存 ' + bundleNote + '：' + savedName);
  }
}

async function onExportPdf() {
  if (busy) return;

  const settings = readSettings();
  if (settings.pdfSilentMode === false) {
    return onLegacyPrintPdf();
  }

  let granted = false;
  try {
    granted = await ensureDebuggerPermission();
  } catch (_) {
    granted = false;
  }
  // 用户拒绝授权：无缝回退到 window.print()，绝不报错阻塞。
  if (!granted) {
    return onLegacyPrintPdf();
  }

  setBusy(true);
  clearHint();
  let attempted = false;
  try {
    showProgress(0, '正在准备静默 PDF…');
    const prepared = await sendToTab({
      action: 'PREPARE_PDF_PRINT',
      settings
    }, 180000);
    if (!prepared.ok) throw new Error(prepared.error);
    const prepData = prepared.data || {};
    if (prepData.ok === false) throw new Error(prepData.error);
    attempted = true;

    showProgress(80, '正在生成 PDF…');
    const printed = await sendToBackground({
      action: 'PRINT_SILENT_PDF',
      tabId: activeTabId,
      filename: prepData.filename || 'wechat-article.pdf',
      pdfPreset: settings.pdfPreset,
      pdfSinglePage: settings.pdfSinglePage,
      pdfOutline: settings.pdfOutline,
      contentHeightPx: prepData.contentHeightPx
    }, 180000);
    if (!printed.ok) throw new Error(printed.error);
    const printData = printed.data || {};
    if (printData.ok === false) throw new Error(printData.error);

    showProgress(100, 'PDF 已静默保存');
    const failed = Number(prepData.failed || 0);
    let note = 'PDF 已直接保存到下载目录。';
    if (printData.fellBackToPaged) note += ' 正文超过单页上限，已自动切回标准分页。';
    if (failed > 0) note += ' ' + failed + ' 张图片未加载成功（已跳过）。';
    showHint(failed ? 'warn' : 'success', note);
  } catch (error) {
    showProgress(0, '静默 PDF 失败');
    showHint('error', friendlyError(errorText(error)));
  } finally {
    if (attempted) {
      try { await sendToTab({ action: 'CLEANUP_PDF_PRINT' }, 5000); } catch (_) { /* noop */ }
    }
    setBusy(false);
  }
}

/** 回退路径：走原有 window.print() 打印预览（用户取消授权或关闭静默模式）。 */
async function onLegacyPrintPdf() {
  if (busy) return;
  setBusy(true);
  clearHint();
  showProgress(0, '正在加载全部图片…');

  const result = await sendToTab({ action: 'EXPORT_PDF', settings: readSettings() }, 180000);

  setBusy(false);

  if (!result.ok) {
    showProgress(0, '导出失败');
    showHint('error', friendlyError(result.error));
    return;
  }

  const data = result.data || {};
  if (data.ok === false) {
    showProgress(0, '导出失败');
    showHint('error', friendlyError(data.error));
    return;
  }

  showProgress(100, '已打开打印预览');
  const failed = Number(data.failed || 0);
  const tip = '在打印对话框中把「目标打印机」选为“另存为 PDF”，展开“更多设置”勾选“背景图形”，并取消“页眉和页脚”。';
  if (failed > 0) {
    showHint('warn', failed + ' 张图片未加载成功（已跳过）。' + tip);
  } else {
    showHint('info', tip);
  }
}

async function onCopyMarkdown() {
  if (busy) return;
  setBusy(true);
  clearHint();
  showProgress(null, '正在生成 Markdown…');
  try {
    const result = await sendToTab({ action: 'COPY_MARKDOWN', settings: readSettings() }, 60000);
    if (!result.ok) throw new Error(result.error);
    const data = result.data || {};
    if (data.ok === false) throw new Error(data.error);
    await writeClipboard(String(data.markdown || ''));
    showProgress(100, '复制完成');
    showHint('success', '已复制 Markdown 到剪贴板（共 ' + Number(data.charCount || 0).toLocaleString('zh-CN') + ' 字）');
  } catch (error) {
    showProgress(0, '复制失败');
    showHint('error', friendlyError(errorText(error)));
  } finally {
    setBusy(false);
  }
}

async function writeClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch (_) { /* 继续尝试隐藏 textarea 兜底 */ }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch (_) { copied = false; }
  textarea.remove();
  if (!copied) throw new Error('剪贴板写入失败，请允许扩展访问剪贴板后重试');
}

async function onExportHtml() {
  await exportAdditionalFile('EXPORT_HTML', '离线 HTML');
}

async function onExportEpub() {
  await exportAdditionalFile('EXPORT_EPUB', 'EPUB 电子书');
}

async function exportAdditionalFile(action, label) {
  if (busy) return;
  setBusy(true);
  clearHint();
  showProgress(0, '正在准备' + label + '…');
  try {
    const result = await sendToTab({ action, settings: readSettings() }, 180000);
    if (!result.ok) throw new Error(result.error);
    const data = result.data || {};
    if (data.ok === false) throw new Error(data.error);
    showProgress(100, '导出完成');
    const failed = Number(data.imageFailed || 0);
    const failureNote = action === 'EXPORT_EPUB'
      ? failed + ' 张图片下载失败，EPUB 中已改为文本占位。'
      : failed + ' 张图片下载失败，已保留原链接。';
    showHint(failed ? 'warn' : 'success',
      (failed ? failureNote : '已保存 ' + label + '：') + (data.filename || ''));
  } catch (error) {
    showProgress(0, '导出失败');
    showHint('error', friendlyError(errorText(error)));
  } finally {
    setBusy(false);
  }
}

async function ensureDebuggerPermission() {
  // Chrome MV3 不允许将 debugger 声明在 optional_permissions 中，只能在 permissions 静态声明。
  if (chrome.debugger && typeof chrome.debugger.attach === 'function') return true;
  if (!chrome.permissions || typeof chrome.permissions.contains !== 'function') return false;
  try {
    return await chrome.permissions.contains({ permissions: ['debugger'] });
  } catch (_) {
    return false;
  }
}

async function onExportLongPng() {
  if (busy) return;
  setBusy(true);
  clearHint();
  showProgress(0, '正在准备长图截图…');
  let attempted = false;
  try {
    const granted = await ensureDebuggerPermission();
    if (!granted) {
      showProgress(0, '未就绪');
      showHint('warn', '未检测到调试（debugger）权限，请在 chrome://extensions/ 刷新本扩展后重试');
      return;
    }
    attempted = true;
    showProgress(null, '正在加载图片并计算完整页面…');
    const prepared = await sendToTab({ action: 'PREPARE_LONG_PNG', settings: readSettings() }, 180000);
    if (!prepared.ok) throw new Error(prepared.error);
    const prepData = prepared.data || {};
    if (prepData.ok === false) throw new Error(prepData.error);

    showProgress(80, '正在截取完整长图…');
    const capture = await sendToBackground({
      action: 'CAPTURE_LONG_PNG',
      tabId: activeTabId,
      clip: prepData.clip,
      filename: sanitizePngFilename(prepData.title) + '.png'
    }, 180000);
    if (!capture.ok) throw new Error(capture.error);
    const captureData = capture.data || {};
    if (captureData.ok === false) throw new Error(captureData.error);
    showProgress(100, '长图已保存');

    const failed = Number(prepData.failed || 0);
    showHint(failed ? 'warn' : 'success', failed ? failed + ' 张图片未加载成功，请检查长图。' : '全页长图 PNG 已保存。');
  } catch (error) {
    showProgress(0, '长图导出失败');
    showHint('error', friendlyError(errorText(error)));
  } finally {
    if (attempted) {
      const cleaned = await sendToTab({ action: 'CLEANUP_LONG_PNG' }, 5000);
      if (!cleaned.ok || !cleaned.data || cleaned.data.ok === false) {
        showHint('warn', '长图流程已结束，但页面自动恢复未确认；请刷新文章页以清理临时状态。');
      }
    }
    setBusy(false);
  }
}

function sendToBackground(message, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: '后台截图超时，请重试' });
    }, timeoutMs || 180000);
    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const lastError = chrome.runtime.lastError;
        if (lastError) resolve({ ok: false, error: lastError.message || '后台消息异常' });
        else if (!response) resolve({ ok: false, error: '后台截图无响应' });
        else resolve({ ok: true, data: response });
      });
    } catch (error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, error: errorText(error) });
    }
  });
}

function sanitizePngFilename(title) {
  const value = String(title || 'wechat-article')
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/g, '');
  return value || 'wechat-article';
}

/* ------------------------------------------------------------------ */
/* BUG-06：多标签页批量导出（分类 ZIP / 合并 EPUB）                     */
/* ------------------------------------------------------------------ */

function batchDateStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return String(d.getFullYear()) + p(d.getMonth() + 1) + p(d.getDate());
}

/** 动态加载扩展内脚本（带缓存，返回 window 上的全局对象）。 */
function loadExtensionScript(path, globalKey) {
  return new Promise((resolve, reject) => {
    if (globalKey && typeof window[globalKey] !== 'undefined') {
      resolve(window[globalKey]);
      return;
    }
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL ? chrome.runtime.getURL(path) : path;
    script.onload = () => resolve(globalKey ? window[globalKey] : undefined);
    script.onerror = () => reject(new Error('加载 ' + path + ' 失败'));
    (document.head || document.documentElement).appendChild(script);
  });
}

/** 用锚点触发 Blob 下载（Popup 环境）。 */
function downloadBlobFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function onBatchExport() {
  if (busy) return;
  const mode = (ui.batchMode && ui.batchMode.value) || 'zip';
  setBusy(true);
  clearHint();
  showProgress(0, '正在扫描当前窗口文章…');
  try {
    const result = await sendToBackground({ action: 'BATCH_EXPORT_TABS', mode }, 180000);
    if (!result.ok) throw new Error(result.error);
    const data = result.data || {};
    if (data.ok === false) throw new Error(data.error);

    const articles = Array.isArray(data.articles) ? data.articles : [];
    const failed = Number((data.summary && data.summary.failed) || (data.errors || []).length);
    if (!articles.length) {
      showProgress(0, '无可导出文章');
      showHint('warn', '当前窗口没有可导出的文章' + (failed ? '（采集失败 ' + failed + ' 篇）' : ''));
      return;
    }

    const stamp = batchDateStamp();
    const count = articles.length;
    if (mode === 'epub') {
      showProgress(85, '正在生成合并 EPUB…');
      const epubApi = await loadExtensionScript('converters/epub.js', '__WX_EPUB_CONVERTER__');
      if (!epubApi || typeof epubApi.buildCollectionEpubZip !== 'function') {
        throw new Error('EPUB 转换器未加载');
      }
      await loadExtensionScript('libs/jszip.min.js', 'JSZip');
      const chapters = articles.map((article) => {
        const parser = new DOMParser();
        let mainEl;
        if (article.contentHtml) {
          const doc = parser.parseFromString('<main>' + String(article.contentHtml) + '</main>', 'text/html');
          mainEl = doc.querySelector('main');
        } else {
          const doc = parser.parseFromString('<main></main>', 'text/html');
          mainEl = doc.querySelector('main');
          String(article.markdown || '').split(/\n{2,}/).forEach((para) => {
            const trimmed = para.trim();
            if (!trimmed) return;
            const p = doc.createElement('p');
            p.textContent = trimmed;
            mainEl.appendChild(p);
          });
        }
        return {
          title: article.title || '未命名文章',
          meta: { title: article.title, account: article.account, author: article.author },
          contentElement: mainEl
        };
      });
      const blob = await epubApi.buildCollectionEpubZip({
        JSZip: window.JSZip,
        title: '文章合集',
        chapters,
        outputType: 'blob'
      });
      downloadBlobFile(blob, '文章合集_' + stamp + '_' + count + '篇.epub');
    } else {
      showProgress(85, '正在打包分类 ZIP…');
      await loadExtensionScript('libs/jszip.min.js', 'JSZip');
      if (typeof window.JSZip !== 'function') throw new Error('JSZip 未加载');
      const zip = new window.JSZip();
      const usedPaths = new Set();
      const indexLines = ['# 批量归档索引', ''];
      articles.forEach((article, index) => {
        const account = String(article.account || '未分类')
          .replace(/[\\/:*?"<>|\r\n]+/g, '_').trim() || '未分类';
        const rawName = String(article.filename || article.title || ('文章' + (index + 1)));
        const baseName = rawName.replace(/[\\/:*?"<>|\r\n]+/g, '_').replace(/\.md$/i, '').trim() || ('文章' + (index + 1));
        let candidate = account + '/' + baseName + '.md';
        let seq = 2;
        while (usedPaths.has(candidate)) {
          candidate = account + '/' + baseName + '_' + seq + '.md';
          seq += 1;
        }
        usedPaths.add(candidate);
        zip.file(candidate, String(article.markdown || ''));
        indexLines.push((index + 1) + '. [' + (article.title || '未命名文章') + '](' + (article.url || '#') + ')');
      });
      if (failed) indexLines.push('', '> 采集失败 ' + failed + ' 篇，已跳过。');
      zip.file('INDEX.md', indexLines.join('\n') + '\n');
      const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
      downloadBlobFile(blob, '批量归档_' + stamp + '_' + count + '篇.zip');
    }

    showProgress(100, '批量导出完成');
    showHint(failed ? 'warn' : 'success',
      '批量完成：成功 ' + count + ' 篇，失败 ' + failed + ' 篇。');
  } catch (error) {
    showProgress(0, '批量导出失败');
    showHint('error', friendlyError(errorText(error)));
  } finally {
    setBusy(false);
  }
}

/* ------------------------------------------------------------------ */
/* 消息                                                                */
/* ------------------------------------------------------------------ */

/**
 * 向内容脚本发消息并等待响应
 * @param {object} message
 * @param {number} [timeoutMs]
 * @returns {Promise<{ok:boolean, data?:any, error?:string}>}
 */
function sendToTab(message, timeoutMs) {
  return new Promise((resolve) => {
    if (activeTabId === null) {
      resolve({ ok: false, error: '未找到可用的标签页' });
      return;
    }

    let settled = false;
    const timer = timeoutMs
      ? setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, error: '操作超时（' + Math.round(timeoutMs / 1000) + ' 秒），请重试或刷新页面' });
      }, timeoutMs)
      : null;

    try {
      chrome.tabs.sendMessage(activeTabId, message, (response) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);

        const lastError = chrome.runtime.lastError;
        if (lastError) {
          resolve({ ok: false, error: lastError.message || '消息通道异常' });
          return;
        }
        if (!response) {
          resolve({ ok: false, error: '内容脚本无响应，请刷新页面后重试' });
          return;
        }
        resolve({ ok: true, data: response });
      });
    } catch (error) {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ ok: false, error: errorText(error) });
    }
  });
}

/**
 * 接收内容脚本的 EXPORT_PROGRESS
 * @param {any} message
 */
function handleProgressMessage(message) {
  if (!message || message.action !== 'EXPORT_PROGRESS') return;
  const stage = message.stage;
  const preset = STAGE_MAP[stage];

  if (stage === 'downloading' && typeof message.done === 'number' && typeof message.total === 'number' && message.total > 0) {
    const ratio = Math.min(1, message.done / message.total);
    const percent = 10 + Math.round(ratio * 70);
    showProgress(percent, message.message || ('正在下载图片 (' + message.done + '/' + message.total + ')…'));
    return;
  }

  if (preset) {
    showProgress(preset.percent, message.message || preset.text);
    return;
  }

  if (message.message) showProgress(null, message.message);
}

/* ------------------------------------------------------------------ */
/* UI 渲染                                                             */
/* ------------------------------------------------------------------ */

/**
 * @param {'ok'|'warn'|'error'|'checking'} kind
 * @param {string} text
 */
function setStatus(kind, text) {
  ui.statusBar.className = 'status status--' + kind;
  ui.statusText.textContent = text;
}

function disableActions(disabled) {
  [ui.btnMarkdown, ui.btnCopy, ui.btnPdf, ui.btnHtml, ui.btnEpub, ui.btnLongPng]
    .forEach((button) => { button.disabled = disabled; });
}

function setBusy(value) {
  busy = value;
  disableActions(value || !pageReady);
  if (ui.btnBatch) ui.btnBatch.disabled = value;
  if (ui.btnObsidian) ui.btnObsidian.disabled = value || !pageReady;
  const labels = [
    [ui.btnMarkdown, '导出 Markdown'],
    [ui.btnCopy, '复制 Markdown'],
    [ui.btnPdf, '导出 PDF'],
    [ui.btnHtml, '离线 HTML'],
    [ui.btnEpub, 'EPUB 电子书'],
    [ui.btnLongPng, '导出长图 PNG']
  ];
  labels.forEach(([button, label]) => {
    button.classList.toggle('btn--busy', value);
    button.querySelector('.btn__label').textContent = value ? '处理中…' : label;
  });
}

/**
 * 显示进度
 * @param {number|null} percent null 表示不确定进度
 * @param {string} text
 */
function showProgress(percent, text) {
  ui.progress.hidden = false;
  if (percent === null || percent === undefined) {
    ui.progressFill.classList.add('progress__fill--indeterminate');
  } else {
    ui.progressFill.classList.remove('progress__fill--indeterminate');
    ui.progressFill.style.width = Math.max(0, Math.min(100, percent)) + '%';
  }
  if (text) ui.progressText.textContent = text;
}

function showHint(kind, text) {
  ui.hint.hidden = false;
  ui.hint.className = 'hint hint--' + kind;
  ui.hint.textContent = text;
}

function clearHint() {
  ui.hint.hidden = true;
  ui.hint.textContent = '';
  ui.hint.className = 'hint';
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function errorText(error) {
  if (!error) return '未知错误';
  return String(error.message || error);
}

/**
 * 把内容脚本返回的原始错误翻译成用户能看懂的提示
 * @param {string} raw
 * @returns {string}
 */
function friendlyError(raw) {
  const text = String(raw || '未知错误');
  if (/Could not establish connection|Receiving end does not exist/i.test(text)) {
    return '内容脚本未就绪，请刷新文章页面后重试';
  }
  if (/未找到文章正文容器/.test(text)) {
    return '未找到文章正文，请确认当前页面是公众号文章详情页';
  }
  if (/Turndown 未加载|JSZip 未加载/.test(text)) {
    return '依赖库未正确加载，请在 chrome://extensions/ 刷新扩展后重试';
  }
  if (/上一次导出尚未完成/.test(text)) {
    return '上一次导出尚未完成，请稍候再试';
  }
  return text;
}

function shortenUrl(url) {
  const value = String(url || '');
  if (value.length <= 46) return value;
  return value.slice(0, 43) + '…';
}
