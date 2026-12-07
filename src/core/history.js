/* core/history.js — 导出历史记录与 URL 归一化去重（零构建） */
'use strict';
(function bootstrapModule(root) {
  const W = root.__WX_SHARED__ || (root.__WX_SHARED__ = {});

  const HISTORY_KEY = 'wxExporterHistory';
  const HISTORY_LIMIT = 300;
  // 微信追踪参数：从不同入口打开同一篇文章时这些参数会变化，需剔除后再去重。
  const DROP_PARAMS = ['chksm', 'scene', 'from', 'isappinstalled', 'poc_token'];

  /** URL 归一化：去 #hash 与微信追踪参数，保留核心文章 ID。 */
  function normalizeUrlKey(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
    let url;
    try {
      url = new URL(rawUrl.trim());
    } catch (_) {
      return rawUrl.split('#')[0];
    }
    url.hash = '';
    try {
      DROP_PARAMS.forEach((key) => url.searchParams.delete(key));
    } catch (_) { /* 某些 URL 实现不支持 searchParams，忽略 */ }
    return url.toString();
  }

  function normalizeFormats(formats) {
    if (!Array.isArray(formats)) return [];
    return Array.from(new Set(formats.map((f) => String(f))));
  }

  async function readHistory() {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return [];
    const data = await chrome.storage.local.get(HISTORY_KEY);
    return Array.isArray(data && data[HISTORY_KEY]) ? data[HISTORY_KEY].slice() : [];
  }

  async function writeHistory(list) {
    const trimmed = list.slice(0, HISTORY_LIMIT);
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ [HISTORY_KEY]: trimmed });
    }
    return trimmed;
  }

  /**
   * 写入或合并一条导出历史（同一 urlKey 合并 formats 与最新时间）。
   * @param {object} entry {url, urlKey, title, site, account, formats, exportedAt}
   */
  async function recordHistory(entry) {
    const src = entry || {};
    const urlKey = src.urlKey || normalizeUrlKey(src.url || '');
    if (!urlKey) return { ok: false, error: '缺少 urlKey' };
    const list = await readHistory();
    const idx = list.findIndex((item) => item && item.urlKey === urlKey);
    const formats = normalizeFormats(src.formats);
    const exportedAt = src.exportedAt || new Date().toISOString();
    let record;
    if (idx >= 0) {
      record = list.splice(idx, 1)[0];
      record.formats = normalizeFormats((record.formats || []).concat(formats));
      record.exportedAt = exportedAt;
      if (src.title) record.title = src.title;
      if (src.site) record.site = src.site;
      if (src.account) record.account = src.account;
    } else {
      record = {
        urlKey,
        title: src.title || '',
        site: src.site || 'wechat',
        account: src.account || '',
        formats,
        exportedAt
      };
    }
    list.unshift(record);
    const trimmed = await writeHistory(list);
    return { ok: true, record, total: trimmed.length };
  }

  /** 查询某个 urlKey 的历史记录（不存在返回 null）。 */
  async function checkHistory(urlKey) {
    const key = urlKey && urlKey.urlKey ? urlKey.urlKey : urlKey;
    if (!key) return null;
    const list = await readHistory();
    return list.find((item) => item && item.urlKey === key) || null;
  }

  async function deleteHistory(urlKey) {
    const list = await readHistory();
    const next = list.filter((item) => !item || item.urlKey !== urlKey);
    const trimmed = await writeHistory(next);
    return { ok: true, total: trimmed.length };
  }

  async function clearHistory() {
    await writeHistory([]);
    return { ok: true, total: 0 };
  }

  Object.assign(W, {
    HISTORY_KEY, HISTORY_LIMIT, normalizeUrlKey, recordHistory,
    checkHistory, deleteHistory, clearHistory, readHistory
  });
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      HISTORY_KEY, HISTORY_LIMIT, normalizeUrlKey, recordHistory,
      checkHistory, deleteHistory, clearHistory, readHistory
    };
  }
})((typeof window !== 'undefined' ? window : globalThis));
