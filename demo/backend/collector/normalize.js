'use strict';

/**
 * 采集条目标准化：输出权威六字段 + 三键（sourceKey / cacheKeys[] / routeCode）。
 * 三键缺一不入库；content_hash 取 canonical URL + 平台 ID，summary_hash 分列存储。
 */
const crypto = require('node:crypto');
const config = require('../config');
const common = require('../utils/common');
const keywordKeys = require('../utils/keywordKeys');

/**
 * 生成 sha256 十六进制摘要。
 * @param {string} text 原文
 * @returns {string} 64 位十六进制摘要
 */
function sha256(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

/**
 * canonical URL：去 hash、去空查询参数，保留路径与有效 query，避免短链参数抖动导致重复。
 * @param {string} raw 原始 URL
 * @returns {string} canonical URL；非法 URL 返回原串去空白
 */
function canonicalUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    u.hash = '';
    const kept = Array.from(u.searchParams.entries()).filter((kv) => kv[1] !== '');
    u.search = kept.length
      ? '?' + kept.map((kv) => encodeURIComponent(kv[0]) + '=' + encodeURIComponent(kv[1])).join('&')
      : '';
    return u.toString();
  } catch (err) {
    return String(raw || '').trim();
  }
}

/**
 * 权威 sourceKey：platform + ':' + platform_item_id（精确匹配键）。
 * @param {Object} raw 原始条目
 * @returns {string} sourceKey；标识缺失返回空串
 */
function makeSourceKey(raw) {
  const r = raw || {};
  const platform = String(r.platform || r.source || '').trim().toLowerCase();
  const id = String(r.platform_item_id || r.platformItemId || r.guid || '').trim();
  return platform && id ? platform + ':' + id : '';
}

/**
 * 缓存别名键：原题名 + 规范化词 + 结构化别名/话题词，至少保留一个标题键。
 * @param {Object} raw 原始条目
 * @returns {string[]} 去重后的缓存键数组
 */
function makeCacheKeys(raw) {
  const r = raw || {};
  const title = String(r.title || '').trim();
  const keys = [];
  if (title) {
    keys.push(title);
    const norm = keywordKeys.normalizeKeyword(title);
    if (norm && norm !== title) keys.push(norm);
  }
  (keywordKeys.buildCacheKeys(title, r.structured || {}) || []).forEach((k) => keys.push(String(k)));
  (Array.isArray(r.tags) ? r.tags : []).forEach((t) => keys.push(String(t)));
  return Array.from(new Set(keys.map((k) => String(k).trim()).filter(Boolean))).slice(0, 24);
}

/**
 * 关联路线编码：按 seed.routes 的关键词命中；无命中返回空串（字段仍存在，满足三键齐备）。
 * @param {Object} raw 原始条目
 * @param {Object} seedRoutes seed.routes 字典
 * @returns {string} routeCode
 */
function makeRouteCode(raw, seedRoutes) {
  const text = [String((raw || {}).title || ''), String((raw || {}).summary || '')].join(' ');
  const routes = seedRoutes && typeof seedRoutes === 'object' ? seedRoutes : {};
  const matched = Object.keys(routes).find((key) =>
    ((routes[key] || {}).keywords || []).some((word) => text.indexOf(String(word)) >= 0));
  return matched ? String(matched) : String((raw || {}).routeCode || '');
}

/**
 * 标准化采集候选：三键缺一（sourceKey 为空）即抛错，禁止入库。
 * @param {Object} raw 源适配器输出的原始条目
 * @param {string} source 来源标识（rss/forum/manual）
 * @param {{seedRoutes?: Object, now?: string}} ctx 标准化上下文
 * @returns {Object} 权威六字段 + 三键 + 去重哈希 + 落地字段
 * @throws {Error} sourceKey 缺失或 URL 非法时抛中文错误
 */
function normalize(raw, source, ctx) {
  const r = raw || {};
  const context = ctx || {};
  const sourceKey = makeSourceKey(r);
  if (!sourceKey) throw new Error('采集条目缺少 platform/platform_item_id，三键不全不入库');
  const canonical = canonicalUrl(r.source_url || r.sourceUrl || '');
  if (!canonical) throw new Error('采集条目缺少 source_url，三键不全不入库');
  const platform = String(r.platform || r.source || '').trim().toLowerCase();
  const platformItemId = String(r.platform_item_id || r.platformItemId || r.guid || '').trim();
  const summary = String(r.summary || r.description || '').trim().slice(0, 200);
  const cacheKeys = makeCacheKeys(r);
  const routeCode = makeRouteCode(r, context.seedRoutes);
  return {
    id: r.id || common.randomId('c'),
    platform,
    platformItemId,
    sourceKey,
    cacheKeys,
    routeCode,
    // 权威六字段
    title: String(r.title || '').trim(),
    summary,
    source_url: canonical,
    sourceUrl: canonical,
    author: String(r.author || '').trim(),
    license_type: String(r.license_type || r.licenseType || '未知'),
    authorization_status: String(r.authorization_status || r.authorizationStatus || 'none'),
    crawl_time: context.now || common.nowISO(),
    // 补充字段
    cover_url: String(r.cover_url || r.coverUrl || ''),
    interaction_snapshot: r.interaction_snapshot || r.interactionSnapshot || {},
    source: String(source || 'unknown'),
    content_hash: sha256(canonical + '|' + platformItemId),
    summary_hash: sha256(common.normalizeText ? common.normalizeText(summary) : summary),
    simhash: '',
    near_duplicate: false,
    content_landing: 'link_only',
    audit_status: 0,
    material_valid: true,
    material_id: '',
    next_retry_at: '',
    attempt: 0,
    dead: false,
    takedown_status: 0,
    takedown_at: '',
    takedown_reason: '',
    // 兼容驼峰读取（store / service 两种命名风格）
    contentHash: sha256(canonical + '|' + platformItemId),
    summaryHash: sha256(summary),
    contentLanding: 'link_only',
    auditStatus: 0,
    materialId: '',
    takedownStatus: 0
  };
}

module.exports = {
  normalize,
  makeSourceKey,
  makeCacheKeys,
  makeRouteCode,
  canonicalUrl,
  sha256
};
