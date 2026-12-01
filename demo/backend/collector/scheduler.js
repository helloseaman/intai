'use strict';

/**
 * 采集调度器：仅在 COLLECTOR_ENABLED=true 时运行，且只抓 COLLECTOR_SOURCE_WHITELIST 白名单源。
 * 默认开关 false、白名单空集——不会调用任何外部网络 API；抖/B/快不走自动抓取。
 */
const config = require('../config');
const store = require('../data/store');
const rss = require('./sources/rss');
const forum = require('./sources/forum');
const normalize = require('./normalize');
const dedupe = require('./dedupe');
const compliance = require('./compliance');
const ingest = require('./ingest');

/** 默认巡检周期（毫秒），可通过 env 覆盖。 */
const INTERVAL_MS = Number(process.env.COLLECTOR_INTERVAL_MS || 15 * 60 * 1000);
/** 定时器句柄。 */
let timer = null;
/** robots 正文缓存：Map<origin, string>。 */
const robotsCache = new Map();
/** 下次可抓取时间：Map<url, number>，尊重 crawl_delay。 */
const nextFetchAt = new Map();

/**
 * 读取并缓存 robots（仅白名单源，失败留空由合规从严拒绝）。
 * @param {string} url 来源 URL
 * @returns {Promise<string>} robots 正文
 */
async function robotsFor(url) {
  let origin = '';
  try { origin = new URL(String(url)).origin; } catch (err) { return ''; }
  if (robotsCache.has(origin)) return robotsCache.get(origin) || '';
  const text = await compliance.fetchRobots(url);
  robotsCache.set(origin, text || '');
  return text || '';
}

/**
 * 跑一轮采集：白名单来源 → 解析 → 合规 → 三键标准化 → 去重 → 入库。
 * @param {string} topicId 主题 ID（当前仅用于日志标注，不参与来源选择）
 * @returns {Promise<{enabled: boolean, scanned: number, ingested: number, skipped: number}>} 轮次统计
 */
async function runOnce(topicId) {
  const result = { enabled: config.COLLECTOR_ENABLED, scanned: 0, ingested: 0, skipped: 0 };
  if (!config.COLLECTOR_ENABLED) return result;
  const seed = store.getSeed() || {};
  const routes = seed.routes || {};
  for (const url of config.COLLECTOR_SOURCE_WHITELIST) {
    if (Date.now() < (nextFetchAt.get(url) || 0)) continue;
    let raws = [];
    try {
      raws = await rss.fetchRss(url);
      if (!raws.length) raws = await forum.fetchForum(url);
    } catch (err) {
      result.skipped += 1;
      continue;
    }
    const robotsText = await robotsFor(url);
    for (const raw of raws) {
      result.scanned += 1;
      try {
        const check = compliance.checkCompliance(raw, { robotsText, requireRobots: true });
        if (!check.ok) { result.skipped += 1; continue; }
        const item = normalize.normalize(raw, String(raw.source || 'rss'), { seedRoutes: routes });
        const existing = store.findCollectItem(item.platform, item.platformItemId);
        const d = dedupe.dedupe(item, existing);
        if (!d.ok) { result.skipped += 1; continue; }
        item.simhash = dedupe.simhash([item.title, item.summary].join(''));
        item.near_duplicate = d.nearDuplicate;
        ingest.ingest(item);
        result.ingested += 1;
      } catch (err) {
        result.skipped += 1;
      }
    }
    nextFetchAt.set(url, Date.now() + Math.max(INTERVAL_MS, 1000));
  }
  return result;
}

/**
 * 启动定时巡检（开关关闭时不启动任何定时器、不触网）。
 * @returns {boolean} 是否真正启动
 */
function start() {
  if (!config.COLLECTOR_ENABLED || timer) return false;
  timer = setInterval(() => {
    runOnce('scheduled').catch(() => undefined);
  }, INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  return true;
}

/**
 * 停止定时巡检并清空节流缓存。
 * @returns {void}
 */
function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  robotsCache.clear();
  nextFetchAt.clear();
}

module.exports = { start, runOnce, stop };
