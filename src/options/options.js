/* eslint-disable no-console */
'use strict';

/**
 * 独立设置页：读写 chrome.storage.local.wxExporterSettings。
 * 敏感项（AI Key / Obsidian Token）仅保存在本地，不上传。
 * AI / Obsidian REST 域名通过 optional_host_permissions 按需申请。
 */

const STORAGE_KEY = 'wxExporterSettings';

const DEFAULTS = Object.freeze({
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

const BOOL_FIELDS = [
  'bundleImages', 'frontMatter', 'convertWebp', 'keepMediaPlaceholders', 'includeComments',
  'pdfSilentMode', 'pdfSinglePage', 'pdfOutline', 'obsidianEnabled', 'aiEnabled'
];
const TEXT_FIELDS = [
  'filenameTemplate', 'customTags', 'extraFrontMatter',
  'obsidianVault', 'obsidianFolder', 'obsidianRestUrl', 'obsidianRestToken',
  'aiBaseUrl', 'aiApiKey', 'aiModel', 'aiMaxChars'
];
const SELECT_FIELDS = ['pdfPreset', 'obsidianMode'];

const el = (id) => document.getElementById(id);

function applyToForm(settings) {
  BOOL_FIELDS.forEach((key) => { const node = el(key); if (node) node.checked = Boolean(settings[key]); });
  TEXT_FIELDS.forEach((key) => { const node = el(key); if (node) node.value = settings[key] == null ? '' : String(settings[key]); });
  SELECT_FIELDS.forEach((key) => { const node = el(key); if (node) node.value = String(settings[key]); });
}

function readFromForm() {
  const settings = Object.assign({}, DEFAULTS);
  BOOL_FIELDS.forEach((key) => { const node = el(key); if (node) settings[key] = node.checked; });
  TEXT_FIELDS.forEach((key) => {
    const node = el(key);
    if (!node) return;
    settings[key] = key === 'aiMaxChars' ? Number(node.value) || DEFAULTS.aiMaxChars : node.value;
  });
  SELECT_FIELDS.forEach((key) => { const node = el(key); if (node) settings[key] = node.value; });
  return settings;
}

function setResult(id, text, tone) {
  const node = el(id);
  if (!node) return;
  node.textContent = text || '';
  node.className = 'result' + (tone ? ' ' + tone : '');
}

async function load() {
  let settings = Object.assign({}, DEFAULTS);
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    if (stored && stored[STORAGE_KEY]) settings = Object.assign(settings, stored[STORAGE_KEY]);
  } catch (_) { /* 使用默认值 */ }
  applyToForm(settings);
}

/** 按需申请域名权限（optional_host_permissions）。 */
function requestOrigin(url) {
  return new Promise((resolve) => {
    if (!chrome.permissions || !chrome.permissions.request) { resolve(true); return; }
    let origin;
    try { origin = new URL(url).origin + '/*'; } catch (_) { resolve(false); return; }
    chrome.permissions.request({ origins: [origin] }, (granted) => {
      resolve(!!granted && !chrome.runtime?.lastError);
    });
  });
}

async function save() {
  const settings = readFromForm();
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: settings });
    // 在用户点击保存的手势上下文内，按需为 Obsidian REST / BYOK AI 申请可选域名权限
    const denied = [];
    if (settings.obsidianEnabled && settings.obsidianMode === 'rest-api' && settings.obsidianRestUrl) {
      const ok = await requestOrigin(settings.obsidianRestUrl);
      if (!ok) denied.push('Obsidian REST');
    }
    if (settings.aiEnabled && settings.aiBaseUrl) {
      const ok = await requestOrigin(settings.aiBaseUrl);
      if (!ok) denied.push('AI 接口');
    }
    if (denied.length) {
      setResult('save-result', '已保存，但 ' + denied.join('、') + ' 域名未授权，调用时可能失败', 'err');
    } else {
      setResult('save-result', '已保存', 'ok');
    }
  } catch (error) {
    setResult('save-result', '保存失败：' + (error && error.message || error), 'err');
  }
}

async function testAi() {
  const settings = readFromForm();
  setResult('ai-test-result', '正在申请域名权限并测试连接…');
  const granted = await requestOrigin(settings.aiBaseUrl);
  if (!granted) { setResult('ai-test-result', '域名权限被拒绝', 'err'); return; }
  const headers = { 'Content-Type': 'application/json' };
  if (settings.aiApiKey) headers.Authorization = 'Bearer ' + settings.aiApiKey;
  try {
    const res = await fetch(String(settings.aiBaseUrl).replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: settings.aiModel, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 })
    });
    setResult('ai-test-result', res.ok ? '连接成功（HTTP ' + res.status + '）' : '连接失败（HTTP ' + res.status + '）', res.ok ? 'ok' : 'err');
  } catch (error) {
    setResult('ai-test-result', '连接失败：' + (error && error.message || error), 'err');
  }
}

async function clearHistory() {
  try {
    // 历史由 core/history.js 以 wxExporterHistory 为键存储
    await chrome.storage.local.set({ wxExporterHistory: [] });
    setResult('history-result', '已清空导出历史', 'ok');
  } catch (error) {
    setResult('history-result', '清空失败：' + (error && error.message || error), 'err');
  }
}

function bind() {
  const form = el('options-form');
  if (form) form.addEventListener('submit', (event) => { event.preventDefault(); save(); });
  const testBtn = el('btn-test-ai');
  if (testBtn) testBtn.addEventListener('click', testAi);
  const clearBtn = el('btn-clear-history');
  if (clearBtn) clearBtn.addEventListener('click', clearHistory);
}

document.addEventListener('DOMContentLoaded', () => { bind(); load(); });
