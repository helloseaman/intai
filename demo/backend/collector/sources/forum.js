'use strict';

/**
 * 知识论坛公开元数据适配器：只取 og/canonical 等公开 meta，不抓正文附件、不下载任何字节。
 * 仅在白名单域名且 COLLECTOR_ENABLED=true 时由 scheduler 调用。
 */
const config = require('../../config');
const compliance = require('../compliance');

/** 从白名单 URL 列表提取域名数组。 */
function whitelistHosts() {
  return config.COLLECTOR_SOURCE_WHITELIST.map((u) => {
    try { return new URL(u).hostname; } catch (err) { return ''; }
  }).filter(Boolean);
}

/**
 * 从 HTML 中提取 meta 属性（大小写不敏感）。
 * @param {string} html 页面正文
 * @param {string} key meta 的 property/name 值
 * @returns {string} meta content；不存在返回空串
 */
function pickMeta(html, key) {
  const re = new RegExp('<meta\\b[^>]*?(?:property|name)=["\\\']' + key + '["\\\'][^>]*>', 'i');
  const tag = String(html || '').match(re);
  if (!tag) return '';
  const content = tag[0].match(/content=["']([^"']*)["']/i);
  return content ? content[1].trim() : '';
}

/**
 * 抓取并解析论坛公开元数据。
 * @param {string} url 论坛条目 URL（必须命中白名单）
 * @param {{fetchImpl?: Function, timeoutMs?: number}} options 注入选项
 * @returns {Promise<Array<Object>>} raw item 数组（最多一条）
 * @throws {Error} 非白名单地址抛中文错误
 */
async function fetchForum(url, options) {
  const opts = options || {};
  if (!compliance.isAllowedHost(url, whitelistHosts())) {
    throw new Error('论坛地址不在自动采集白名单，已拒绝请求');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(opts.timeoutMs) || 8000);
  let html = '';
  try {
    const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : fetch;
    const res = await fetchImpl(String(url), { signal: controller.signal });
    if (!res || !res.ok) throw new Error('论坛元数据抓取失败');
    html = await res.text();
  } finally {
    clearTimeout(timer);
  }
  const canonicalMatch = String(html || '').match(/<link\b[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/i);
  const sourceUrl = canonicalMatch ? canonicalMatch[1] : String(url);
  const title = pickMeta(html, 'og:title') || (String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
  if (!title.trim()) return [];
  return [{
    platform: 'forum',
    platform_item_id: sourceUrl,
    title: title.trim(),
    summary: pickMeta(html, 'og:description') || pickMeta(html, 'description'),
    source_url: sourceUrl,
    cover_url: pickMeta(html, 'og:image'),
    author: pickMeta(html, 'author') || pickMeta(html, 'article:author'),
    license_type: '未知',
    authorization_status: 'none',
    source: 'forum'
  }];
}

module.exports = { fetchForum, pickMeta, whitelistHosts };
