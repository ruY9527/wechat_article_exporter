/* adapters/registry.js — SiteAdapter 注册中心（零构建） */
'use strict';
(function bootstrapRegistry(root) {
  const W = root.__WX_SHARED__ || (root.__WX_SHARED__ = {});
  const ADAPTERS = W.SITE_ADAPTERS || (W.SITE_ADAPTERS = {});

  // 微信适配器：复用 wechat.js 已挂载的函数，包装为统一 SiteAdapter 契约
  const wechat = {
    id: 'wechat',
    name: '微信公众号',
    match(url) { return /^https?:\/\/mp\.weixin\.qq\.com\/s/i.test(String(url || '')); },
    isSupported(doc) {
      const d = doc || document;
      return !!(d && (d.querySelector('#js_content') || d.querySelector('#js_image_content') || d.querySelector('.share_media_swiper')));
    },
    extractMetadata(doc, href) { return W.extractMetadata.apply(null, arguments); },
    extractContentNode(doc, opts) { return W.extractContent.apply(null, arguments); },
    extractComments(doc) { return W.extractComments.apply(null, arguments); },
    extraNoiseSelectors: [],
    printHideSelectors: ['#js_pc_qr_code', '#js_toobar3', '.rich_media_tool', '#js_cmt_area']
  };
  if (!ADAPTERS.wechat) ADAPTERS.wechat = wechat;

  /** 按 URL 解析对应适配器；未匹配返回 null。 */
  function resolveAdapter(url) {
    const keys = Object.keys(ADAPTERS);
    for (const key of keys) {
      const adapter = ADAPTERS[key];
      if (adapter && typeof adapter.match === 'function' && adapter.match(url)) return adapter;
    }
    return null;
  }

  /** 按 id 获取适配器。 */
  function getAdapter(id) {
    return ADAPTERS[String(id || '')] || null;
  }

  /** 列出全部已注册适配器（供测试/UI 使用）。 */
  function listAdapters() {
    return Object.keys(ADAPTERS).map((id) => ADAPTERS[id]);
  }

  /** 返回注册中心暴露给外部的只读快照。 */
  const registry = {
    resolveAdapter,
    getAdapter,
    listAdapters,
    adapters: ADAPTERS,
    ids: Object.keys(ADAPTERS)
  };
  W.SITE_ADAPTER_REGISTRY = registry;
  if (typeof module !== 'undefined' && module.exports) module.exports = registry;
})(typeof window !== 'undefined' ? window : globalThis);
