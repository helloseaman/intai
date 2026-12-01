'use strict';

/**
 * 推荐池匹配、综合分计算与低分淘汰（F-04 硬规则：无匹配才触发 AI）。
 */
const config = require('../config');
const common = require('../utils/common');
const { normalizeKeyword } = require('../utils/keywordKeys');
const store = require('../data/store');
const eventService = require('./eventService');
const collectService = require('./collectService');

/**
 * 采集候选热度：点赞 + 评论×2 + 收藏×3（B-8 口径），非有限值按 0 处理。
 * @param {Object} item 采集候选素材
 * @returns {number} 热度分值
 */
function heat(item) {
  const snap = (item && item.interaction_snapshot) || {};
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  return num(snap.likes == null ? snap.like_count : snap.likes) +
    num(snap.comments == null ? snap.comment_count : snap.comments) * 2 +
    num(snap.favorites == null ? snap.collect_count : snap.favorites) * 3;
}

/**
 * 采集池候选先按热度降序截断 Top 20，禁止对全量做 O(n) 标题扫描。
 * @param {Array<Object>} candidates 采集候选
 * @returns {Array<Object>} 热度最高的至多 20 条
 */
function top20ByHeat(candidates) {
  return (Array.isArray(candidates) ? candidates : [])
    .slice()
    .sort((a, b) => heat(b) - heat(a))
    .slice(0, 20);
}

/** 按 sourceKey / route.keywords / 标题近似匹配推荐池素材。 */
function match(keyword) {
  const key = String(keyword || '').trim();
  if (!key) return null;
  // 存量素材与采集候选分池：候选先按热度 Top20 截断再进匹配链，链路顺序保持不变。
  const storedPool = store.getMaterials({ recommend: true }).filter((m) => !m.collectorSource);
  const pool = storedPool.concat(top20ByHeat(collectService.candidates()));

  const direct = pool.find((m) => m.sourceKey === key);
  if (direct) return direct;

  const seed = store.getSeed() || {};
  const routes = seed.routes || {};
  const route = Object.keys(routes)
    .map((k) => routes[k])
    .find((r) => (r.keywords || []).includes(key));
  if (route) {
    const byRoute = pool.find((m) => m.routeCode === route.routeCode);
    if (byRoute) return byRoute;
  }

  // 缓存别名键精确匹配：优先级低于 direct/route、高于 partial；
  // 老素材没有 cacheKeys 字段时自动跳过，埋点仍由 resolve 层统一发送。
  const norm = normalizeKeyword(key);
  if (norm) {
    const lower = (s) => String(s == null ? '' : s).trim().toLowerCase();
    const wanted = new Set([lower(key), lower(norm)].filter(Boolean));
    const byCache = pool.find((m) => {
      const cacheKeys = Array.isArray(m.cacheKeys) ? m.cacheKeys : [];
      return cacheKeys.some((ck) => wanted.has(lower(ck)));
    });
    if (byCache) return byCache;
  }

  const partial = pool.find((m) => {
    const source = String(m.sourceKey || '');
    const title = String(m.title || '');
    return (source && (source.includes(key) || key.includes(source))) || title.includes(key);
  });
  return partial || null;
}

/** 按标签找近似素材（猜你想看兜底）。 */
function matchByTags(tags) {
  const wanted = new Set((Array.isArray(tags) ? tags : []).map(String));
  if (wanted.size === 0) return null;
  let best = null;
  let bestCount = 0;
  for (const m of store.getMaterials({ recommend: true })) {
    const count = (m.tags || []).filter((t) => wanted.has(String(t))).length;
    if (count > bestCount) {
      best = m;
      bestCount = count;
    }
  }
  return best;
}

/** 综合分 = (有评分?均分:3.0)*0.7 + min(点赞,10)*0.3，保留 1 位小数。 */
function calcScore(material) {
  const m = material || {};
  const rateCount = Number(m.rateCount) || 0;
  const avg = rateCount > 0 ? (Number(m.scoreSum) || 0) / rateCount : 3.0;
  const likeScore = Math.min(Number(m.likeCount) || 0, 10) * 0.3;
  return common.round1(avg * 0.7 + likeScore);
}

/** 低于阈值移出推荐池 + 埋点 + 原子落盘。 */
function eliminate(material) {
  if (!material) return material;
  const threshold = Number((store.getConfig() || {}).materialMinScore) || config.MATERIAL_MIN_SCORE_DEFAULT;
  const score = calcScore(material);
  material.recommend = false;
  eventService.track(
    config.EVENTS.MATERIAL_SCORE_EVICT,
    { material_id: material.id, score, threshold },
    null
  );
  return store.upsertMaterial(material);
}

module.exports = { match, matchByTags, calcScore, eliminate, heat, top20ByHeat };
