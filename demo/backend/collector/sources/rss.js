'use strict';

/**
 * 白名单 RSS 源适配器（A 级标准 RSS，含 CDATA；正则解析，零新增依赖）。
 * 只在 COLLECTOR_ENABLED=true 时由 scheduler 调用；默认不产生任何外部请求。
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
 * 去掉 CDATA 包裹并做基本实体解码。
 * @param {string} raw XML 文本
 * @returns {string} 纯文本
 */
function cleanText(raw) {
  let text = String(raw || '').trim();
  const cdata = text.match(/^<!\[CDATA\[([\s\S]*)\]\]>$/);
  if (cdata) text = cdata[1];
  return text
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .trim();
}

/**
 * 取 <item> 内某个标签的正文（大小写不敏感）。
 * @param {string} block item XML 片段
 * @param {string} tag 标签名
 * @returns {string} 标签正文
 */
function pickTag(block, tag) {
  const m = String(block || '').match(new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)</' + tag + '>', 'i'));
  return m ? cleanText(m[1]) : '';
}

/**
 * 抓取并解析白名单 RSS。
 * @param {string} url RSS 地址（必须命中 COLLECTOR_SOURCE_WHITELIST）
 * @param {{fetchImpl?: Function, timeoutMs?: number}} options 注入选项（测试可传 mock fetch）
 * @returns {Promise<Array<Object>>} raw item 数组（平台标识 forum）
 * @throws {Error} 非白名单地址抛中文错误，绝不发起请求
 */
async function fetchRss(url, options) {
  const opts = options || {};
  if (!compliance.isAllowedHost(url, whitelistHosts())) {
    throw new Error('RSS 地址不在自动采集白名单，已拒绝请求');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(opts.timeoutMs) || 8000);
  let xml = '';
  try {
    const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : fetch;
    const res = await fetchImpl(String(url), { signal: controller.signal });
    if (!res || !res.ok) throw new Error('RSS 抓取失败');
    xml = await res.text();
  } finally {
    clearTimeout(timer);
  }
  const blocks = String(xml || '').match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
  return blocks.map((block) => {
    const link = pickTag(block, 'link') || pickTag(block, 'guid');
    return {
      platform: 'forum',
      platform_item_id: pickTag(block, 'guid') || link,
      title: pickTag(block, 'title'),
      summary: pickTag(block, 'description'),
      source_url: link,
      cover_url: pickTag(block, 'enclosure'),
      author: pickTag(block, 'author'),
      license_type: '未知',
      authorization_status: 'none',
      source: 'rss'
    };
  }).filter((item) => item.title && item.source_url);
}

module.exports = { fetchRss, cleanText, pickTag, whitelistHosts };
