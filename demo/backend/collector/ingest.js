'use strict';

/**
 * 入库执行器：写 collect_item + 强制关联 materials.material_id。
 * 落地方式恒为 link_only；封面只存白名单外链 URL，绝不下载字节、绝不写对象存储。
 * 失败按指数退避回写 next_retry_at / attempt / dead。
 */
const config = require('../config');
const common = require('../utils/common');
const store = require('../data/store');
const compliance = require('./compliance');

/**
 * 封面白名单过滤：非白名单域名不存、不渲染（法务结论前也不放宽）。
 * @param {string} coverUrl 原始封面 URL
 * @returns {string} 允许的外链；否则空串
 */
function allowedCover(coverUrl) {
  return compliance.isAllowedHost(coverUrl, config.COVER_URL_WHITELIST) ? String(coverUrl) : '';
}

/**
 * 写入采集条目与关联素材（材料 ID 强制非空）。
 * @param {Object} item normalize 输出
 * @param {{now?: string}} ctx 上下文
 * @returns {{item: Object, material: Object}} 落库结果
 * @throws {Error} 三键不全或 material_id 生成失败时抛错
 */
function ingest(item, ctx) {
  const context = ctx || {};
  if (!item || !item.sourceKey || !item.content_hash) {
    throw new Error('采集条目三键不全，禁止入库');
  }
  const materialId = String(item.material_id || item.materialId || common.randomId('c'));
  const cover = allowedCover(item.cover_url || item.coverUrl);
  const now = context.now || common.nowISO();
  const material = {
    id: materialId,
    sourceKey: item.sourceKey,
    type: 'link_only',
    title: String(item.title || ''),
    content: String(item.summary || ''),
    content_type: 'history_event',
    structured: {},
    cacheKeys: Array.isArray(item.cacheKeys) ? item.cacheKeys : [],
    summary: String(item.summary || ''),
    routeCode: String(item.routeCode || ''),
    map_region_code: '',
    status: 1,
    recommend: true,
    isDelete: false,
    material_valid: true,
    tags: [],
    likeCount: 0,
    collectCount: 0,
    rateCount: 0,
    scoreSum: 0,
    likedUsers: [],
    collectedUsers: [],
    ratedUsers: {},
    comments: [],
    createTime: item.crawl_time || now,
    // B3 门禁字段随素材下发；封面仅外链、不缓存字节
    cover_url: cover,
    content_landing: 'link_only',
    audit_status: 1,
    takedown_status: 0,
    collectorSource: String(item.source || ''),
    interactionSnapshot: item.interaction_snapshot || {}
  };
  store.upsertMaterial(material);
  const saved = store.upsertCollectItem(Object.assign({}, item, {
    material_id: materialId,
    materialId,
    cover_url: cover,
    coverUrl: cover,
    audit_status: 1,
    auditStatus: 1,
    content_landing: 'link_only',
    contentLanding: 'link_only'
  }));
  return { item: saved, material };
}

/**
 * 失败回写：attempt+1、指数退避 nextRetryAt；超过 MAX_RETRY 标记 dead 进死信。
 * @param {Object} item 标准化条目
 * @param {Error} err 失败原因（只取类型，不写入明文）
 * @returns {Object} 更新后的条目
 */
function recordFailure(item, err) {
  const attempt = Number((item && (item.attempt || 0)) || 0) + 1;
  const backoffMs = Math.min(Math.pow(2, attempt - 1), 64) * 60 * 1000;
  const dead = attempt > Number(config.MAX_RETRY || 2);
  const patch = {
    attempt,
    dead,
    next_retry_at: dead ? '' : new Date(Date.now() + backoffMs).toISOString(),
    fail_type: err && err.name ? String(err.name) : 'Error'
  };
  return store.upsertCollectItem(Object.assign({}, item, patch, {
    nextRetryAt: patch.next_retry_at
  }));
}

module.exports = { ingest, recordFailure, allowedCover };
