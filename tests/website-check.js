/**
 * Static website self-check (zero dependencies, Node >= 12).
 * Run: npm run test:website
 *
 * Verifies:
 *  1. required site files exist
 *  2. every local relative link/asset resolves, and in-page anchors exist
 *  3. i18n zh/en key sets are identical and cover every data-i18n key in HTML
 *  4. every page has core SEO / OG tags
 *  5. .github/workflows/pages.yml is wired to deploy website/
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'website');
const PAGES_YML = path.join(ROOT, '.github', 'workflows', 'pages.yml');

let failures = 0;
let checks = 0;

function ok(msg) { checks++; console.log('  PASS  ' + msg); }
function fail(msg) { checks++; failures++; console.error('  FAIL  ' + msg); }
function assert(cond, msg) { cond ? ok(msg) : fail(msg); }

function exists(p) { try { return fs.statSync(p).isFile(); } catch (e) { return false; } }
function read(p) { return fs.readFileSync(p, 'utf8'); }

console.log('\n[website-check] Static site verification\n');

/* ---------- 1. required files ---------- */
console.log('1) Required files');
const required = [
  'index.html', 'guide.html', 'privacy.html', '404.html',
  'robots.txt', 'sitemap.xml',
  'styles/main.css', 'scripts/i18n.js', 'scripts/main.js',
  'assets/logo.png', 'assets/og-cover.png'
];
for (const rel of required) {
  assert(exists(path.join(WEB, rel)), 'website/' + rel + ' exists');
}
assert(exists(PAGES_YML), '.github/workflows/pages.yml exists');

/* ---------- 2. local links / assets / anchors ---------- */
console.log('\n2) Local links, assets and anchors');
const htmlFiles = ['index.html', 'guide.html', 'privacy.html', '404.html'];
const EXTERNAL = /^(?:https?:|data:|javascript:|mailto:|tel:)/i;

function extractAttrValues(html, attr) {
  const out = [];
  const re = new RegExp('\\b' + attr + '\\s*=\\s*(["\'])([\\s\\S]*?)\\1', 'gi');
  let m;
  while ((m = re.exec(html)) !== null) out.push(m[2]);
  return out;
}

function idsIn(html) {
  const set = new Set();
  const re = /\bid\s*=\s*(["'])([^"']+)\1/gi;
  let m;
  while ((m = re.exec(html)) !== null) set.add(m[2]);
  return set;
}

for (const file of htmlFiles) {
  const abs = path.join(WEB, file);
  const html = read(abs);
  const ids = idsIn(html);
  const refs = [...extractAttrValues(html, 'href'), ...extractAttrValues(html, 'src')];
  for (const raw of refs) {
    const ref = raw.trim();
    if (!ref || EXTERNAL.test(ref)) continue;
    const hashAt = ref.indexOf('#');
    const beforeHash = hashAt >= 0 ? ref.slice(0, hashAt) : ref;
    const hash = hashAt >= 0 ? ref.slice(hashAt + 1) : '';

    if (beforeHash === '') {
      assert(ids.has(hash), file + ' anchor #' + hash + ' exists');
      continue;
    }
    const target = path.resolve(path.dirname(abs), beforeHash);
    assert(exists(target), file + ' -> ' + beforeHash + ' resolves');
    if (hash && /\.html$/i.test(beforeHash) && exists(target)) {
      assert(idsIn(read(target)).has(hash), file + ' -> ' + beforeHash + '#' + hash + ' anchor exists');
    }
  }
  // CSS url() local assets
  const cssUrls = [...html.matchAll(/url\(\s*(["']?)([^)'"]+)\1\s*\)/g)].map(m => m[2]);
  for (const u of cssUrls) {
    if (!u || EXTERNAL.test(u)) continue;
    assert(exists(path.resolve(path.dirname(abs), u)), file + ' CSS url ' + u + ' resolves');
  }
}

const css = read(path.join(WEB, 'styles', 'main.css'));
for (const m of css.matchAll(/url\(\s*(["']?)([^)'"]+)\1\s*\)/g)) {
  const u = m[2];
  if (!u || EXTERNAL.test(u)) continue;
  assert(exists(path.resolve(WEB, 'styles', u)), 'main.css url ' + u + ' resolves');
}

/* ---------- 3. i18n consistency ---------- */
console.log('\n3) i18n key alignment');
let zh, en;
try {
  const sandbox = { window: {}, globalThis: {} };
  vm.createContext(sandbox);
  vm.runInContext(read(path.join(WEB, 'scripts', 'i18n.js')), sandbox, { filename: 'i18n.js' });
  const dict = sandbox.window.WXEX_I18N || sandbox.globalThis.WXEX_I18N;
  zh = dict && dict.zh;
  en = dict && dict.en;
  assert(!!(zh && en), 'i18n.js exposes zh and en dictionaries');
} catch (e) {
  fail('i18n.js evaluates without error: ' + e.message);
}

if (zh && en) {
  const zhKeys = new Set(Object.keys(zh));
  const enKeys = new Set(Object.keys(en));
  assert(zhKeys.size === enKeys.size, 'zh/en key counts equal (' + zhKeys.size + ' vs ' + enKeys.size + ')');
  const missingInEn = [...zhKeys].filter(k => !enKeys.has(k));
  const missingInZh = [...enKeys].filter(k => !zhKeys.has(k));
  assert(missingInEn.length === 0, 'no zh keys missing in en' + (missingInEn.length ? ': ' + missingInEn.join(', ') : ''));
  assert(missingInZh.length === 0, 'no en keys missing in zh' + (missingInZh.length ? ': ' + missingInZh.join(', ') : ''));
  const emptyValues = [...zhKeys].filter(k => (typeof zh[k] !== 'string' || !zh[k]) || (typeof en[k] !== 'string' || !en[k]));
  assert(emptyValues.length === 0, 'all dictionary values non-empty' + (emptyValues.length ? ': ' + emptyValues.join(', ') : ''));

  const used = new Set();
  for (const file of htmlFiles) {
    const html = read(path.join(WEB, file));
    for (const k of extractAttrValues(html, 'data-i18n')) used.add(k);
    for (const spec of extractAttrValues(html, 'data-i18n-attr')) {
      spec.split(',').forEach(pair => {
        const parts = pair.trim().split(':');
        if (parts.length === 2) used.add(parts[1].trim());
      });
    }
  }
  const undef = [...used].filter(k => !zhKeys.has(k) || !enKeys.has(k));
  assert(undef.length === 0, 'all ' + used.size + ' data-i18n keys covered by both dictionaries' + (undef.length ? '; missing: ' + undef.join(', ') : ''));
}

/* ---------- 4. SEO / OG tags ---------- */
console.log('\n4) SEO and OG tags');
for (const file of htmlFiles) {
  const html = read(path.join(WEB, file));
  const tag = (re) => re.test(html);
  assert(tag(/<meta\s+charset\s*=\s*["']utf-8["']/i), file + ' has charset utf-8');
  assert(tag(/<meta\s+name\s*=\s*["']viewport["']/i), file + ' has viewport');
  assert(tag(/<title[\s>]/i), file + ' has <title>');
  assert(tag(/<meta\s+name\s*=\s*["']description["']/i), file + ' has meta description');
  assert(tag(/<meta\s+property\s*=\s*["']og:title["']/i), file + ' has og:title');
  assert(tag(/<meta\s+property\s*=\s*["']og:description["']/i), file + ' has og:description');
  assert(tag(/<meta\s+property\s*=\s*["']og:image["']/i), file + ' has og:image');
  assert(tag(/<link\s+rel\s*=\s*["']canonical["']/i), file + ' has canonical');
}

/* ---------- 5. Pages workflow ---------- */
console.log('\n5) GitHub Pages workflow');
if (exists(PAGES_YML)) {
  const yml = read(PAGES_YML);
  assert(/name:\s*Deploy Website to GitHub Pages/.test(yml), 'workflow name matches spec');
  assert(/workflow_dispatch:/.test(yml), 'workflow_dispatch enabled');
  assert(/branches:\s*\[?\s*["']?main/.test(yml), 'triggers on main branch');
  assert(/-\s*["']?website\/\*\*/.test(yml), 'triggers on website/** changes');
  assert(/-\s*["']?\.github\/workflows\/pages\.yml/.test(yml), 'triggers on workflow changes');
  assert(/actions\/checkout@v4/.test(yml), 'uses actions/checkout@v4');
  assert(/actions\/configure-pages@v5/.test(yml), 'uses actions/configure-pages@v5');
  assert(/actions\/upload-pages-artifact@v3/.test(yml), 'uses actions/upload-pages-artifact@v3');
  assert(/path:\s*["']?website["']?/.test(yml), 'uploads the website directory');
  assert(/actions\/deploy-pages@v4/.test(yml), 'uses actions/deploy-pages@v4');
  assert(/pages:\s*write/.test(yml) && /id-token:\s*write/.test(yml), 'declares pages/id-token write permissions');
}

/* ---------- summary ---------- */
console.log('\n[website-check] ' + (checks - failures) + '/' + checks + ' checks passed.');
if (failures) {
  console.error('[website-check] FAILED with ' + failures + ' error(s).\n');
  process.exit(1);
}
console.log('[website-check] ALL PASS\n');
