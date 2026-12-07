/* WeChat Article Exporter — site interactions (zero-build, classic script).
 * Theme (follow-system + localStorage), i18n, simulator, FAQ, nav, reveal, copy.
 */
(function () {
  'use strict';

  var DICT = window.WXEX_I18N || { zh: {}, en: {} };
  var STORE = {
    theme: 'wxex_theme',
    lang: 'wxex_lang'
  };
  var REPO = 'https://github.com/ruY9527/wechat_article_exporter';
  var RELEASES = REPO + '/releases/latest';

  function lsGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* storage disabled */ } }

  var activeSimFormat = 'md';

  function currentLang() {
    return document.documentElement.getAttribute('lang') === 'en' ? 'en' : 'zh';
  }

  function currentDict() {
    return DICT[currentLang()] || DICT.zh;
  }

  function getSystemTheme() {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    var btn = document.querySelector('[data-action="theme"]');
    var dict = currentDict();
    if (btn) btn.setAttribute('aria-label', (dict['c.theme.switch'] || 'Switch theme'));
  }

  function initTheme() {
    var saved = lsGet(STORE.theme); // 'light' | 'dark' | 'system' | null
    applyTheme(saved === 'system' || !saved ? getSystemTheme() : saved);
    var btn = document.querySelector('[data-action="theme"]');
    if (btn) {
      btn.addEventListener('click', function () {
        var cur = document.documentElement.getAttribute('data-theme');
        var next = cur === 'dark' ? 'light' : 'dark';
        applyTheme(next);
        lsSet(STORE.theme, next); // explicit choice is remembered
      });
    }
    // Follow system changes only when user has not pinned a theme
    if (window.matchMedia && !saved) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var listener = function (e) { applyTheme(e.matches ? 'dark' : 'light'); };
      if (mq.addEventListener) mq.addEventListener('change', listener);
      else if (mq.addListener) mq.addListener(listener);
    }
  }

  function applyLang(lang) {
    var dict = DICT[lang] || DICT.zh;
    document.documentElement.setAttribute('lang', lang === 'en' ? 'en' : 'zh-CN');
    document.title = dict['page.title.' + (document.body.getAttribute('data-page') || 'index')] || document.title;
    var meta = document.querySelector('meta[name="description"]');
    if (meta && dict['c.meta.desc']) meta.setAttribute('content', dict['c.meta.desc']);

    // Text nodes
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      var key = el.getAttribute('data-i18n');
      if (dict[key] === undefined) return;
      var val = dict[key];
      if (val.indexOf('<') !== -1 && /<(?:div|pre|p|h[1-6]|ul|ol|li|table|thead|tbody|tr|td|th|section|span|strong|code|br)\b/i.test(val)) {
        el.innerHTML = val;
      } else {
        el.textContent = val;
      }
    });
    // Attributes
    document.querySelectorAll('[data-i18n-attr]').forEach(function (el) {
      var spec = el.getAttribute('data-i18n-attr');
      spec.split(',').forEach(function (pair) {
        var p = pair.trim().split(':');
        if (p.length === 2 && dict[p[1]] !== undefined) el.setAttribute(p[0], dict[p[1]]);
      });
    });
    var btn = document.querySelector('[data-action="lang"]');
    if (btn) {
      btn.textContent = lang === 'en' ? '中文' : 'EN';
      btn.setAttribute('aria-label', dict['c.lang.switch'] || 'Switch language');
    }
    // 语言切换后重新计算已展开 FAQ 高度，避免英文文案被 maxHeight 裁切
    document.querySelectorAll('.faq-item.open .faq-a').forEach(function (ans) {
      ans.style.maxHeight = ans.scrollHeight + 'px';
    });
    // 同步更新模拟器状态栏语言
    renderSimulatorStatus(activeSimFormat, false);
  }

  function initLang() {
    var saved = lsGet(STORE.lang);
    var lang = saved === 'en' || saved === 'zh' ? saved : 'zh';
    applyLang(lang);
    var btn = document.querySelector('[data-action="lang"]');
    if (btn) {
      btn.addEventListener('click', function () {
        var next = document.documentElement.getAttribute('lang') === 'en' ? 'zh' : 'en';
        applyLang(next);
        lsSet(STORE.lang, next);
      });
    }
  }

  function initNav() {
    var toggle = document.querySelector('[data-action="nav-toggle"]');
    var links = document.querySelector('.nav-links');
    if (toggle && links) {
      toggle.addEventListener('click', function () {
        var open = links.classList.toggle('open');
        var dict = currentDict();
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        toggle.setAttribute('aria-label', open ? (dict['c.menu.close'] || 'Close menu') : (dict['c.menu.open'] || 'Open menu'));
      });
      links.querySelectorAll('a').forEach(function (a) {
        a.addEventListener('click', function () {
          links.classList.remove('open');
          toggle.setAttribute('aria-expanded', 'false');
        });
      });
    }
    var backtop = document.querySelector('.backtop');
    var onScroll = function () {
      if (backtop) backtop.classList.toggle('show', window.scrollY > 480);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    if (backtop) backtop.addEventListener('click', function () { window.scrollTo({ top: 0, behavior: 'smooth' }); });
  }

  function renderSimulatorStatus(key, exported) {
    var status = document.querySelector('.sim-status');
    if (!status) return;
    var lang = currentLang();
    var dict = currentDict();
    var formatName = dict['h.sim.tab.' + key] || key;
    if (exported) {
      status.textContent = lang === 'en'
        ? ('✓ Simulated ' + formatName + ' export (100% local, zero uploads)')
        : ('✓ 已模拟导出 ' + formatName + '（纯本地处理，零数据上传）');
      return;
    }
    var prefix = lang === 'en' ? 'Preview: ' : '当前预览：';
    status.textContent = prefix + formatName + ' · ' + (dict['h.sim.status'] || '');
  }

  function initSimulator() {
    var tabs = document.querySelectorAll('.sim-tab');
    var panels = document.querySelectorAll('.sim-output');
    var exportBtn = document.querySelector('.sim-export-btn');
    if (!tabs.length) return;
    var activate = function (key) {
      activeSimFormat = key;
      tabs.forEach(function (t) {
        var active = t.getAttribute('data-format') === key;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      panels.forEach(function (p) { p.hidden = p.getAttribute('data-format') !== key; });
      renderSimulatorStatus(key, false);
    };
    tabs.forEach(function (t) { t.addEventListener('click', function () { activate(t.getAttribute('data-format')); }); });
    if (exportBtn) {
      exportBtn.addEventListener('click', function () {
        renderSimulatorStatus(activeSimFormat, true);
      });
    }
    activate('md');
  }

  function initFaq() {
    document.querySelectorAll('.faq-q').forEach(function (q) {
      q.addEventListener('click', function () {
        var item = q.closest('.faq-item');
        var ans = item.querySelector('.faq-a');
        var open = item.classList.toggle('open');
        q.setAttribute('aria-expanded', open ? 'true' : 'false');
        ans.style.maxHeight = open ? ans.scrollHeight + 'px' : '0px';
      });
    });
  }

  function initReveal() {
    var items = document.querySelectorAll('.reveal');
    if (!('IntersectionObserver' in window)) {
      items.forEach(function (el) { el.classList.add('in'); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    items.forEach(function (el) { io.observe(el); });
  }

  function initCopy() {
    document.querySelectorAll('[data-copy]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        var text = chip.getAttribute('data-copy');
        var done = function () {
          var label = chip.querySelector('.label');
          var dict = DICT[document.documentElement.getAttribute('lang') === 'en' ? 'en' : 'zh'];
          if (label) label.textContent = dict['c.copied'] || 'Copied';
          window.setTimeout(function () { if (label) label.textContent = dict['c.copy'] || 'Copy'; }, 1600);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () {});
        } else {
          var ta = document.createElement('textarea');
          ta.value = text; document.body.appendChild(ta); ta.select();
          try { document.execCommand('copy'); done(); } catch (e) { /* noop */ }
          document.body.removeChild(ta);
        }
      });
    });
  }

  function initDocToc() {
    var links = document.querySelectorAll('.doc-toc a');
    if (!links.length || !('IntersectionObserver' in window)) return;
    var map = {};
    links.forEach(function (a) {
      var id = a.getAttribute('href').replace('#', '');
      var sec = document.getElementById(id);
      if (sec) map[id] = a;
    });
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        links.forEach(function (a) { a.classList.remove('active'); });
        if (map[e.target.id]) map[e.target.id].classList.add('active');
      });
    }, { rootMargin: '-20% 0px -70% 0px' });
    Object.keys(map).forEach(function (id) { io.observe(document.getElementById(id)); });
  }

  function fillDynamicLinks() {
    document.querySelectorAll('a[data-dynamic="releases"]').forEach(function (a) { a.href = RELEASES; });
    document.querySelectorAll('a[data-dynamic="repo"]').forEach(function (a) { a.href = REPO; });
  }

  function boot() {
    fillDynamicLinks();
    initTheme();
    initLang();
    initNav();
    initSimulator();
    initFaq();
    initReveal();
    initCopy();
    initDocToc();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
