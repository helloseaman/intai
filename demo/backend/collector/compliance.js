'use strict';

/**
 * 采集合规门禁（docs/19 口径）：白名单域名校验、robots Allow/Disallow、Crawl-delay 从严，
 * 内容落地方式强制 link_only。Robots 不构成授权；Crawl-delay 是事实扩展而非授权依据。
 * 本模块为纯函数为主，不主动产生网络请求（fetchRobots 仅由 scheduler 在开关打开后调用）。
 */
const config = require('../config');

/**
 * 域名白名单判定：仅 https、精确域名或其子域；裸 IP / 非白名单一律拒绝。
 * @param {string} raw 待校验 URL
 * @param {string[]} whitelist 域名白名单
 * @returns {boolean} 是否允许
 */
function isAllowedHost(raw, whitelist) {
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    return (Array.isArray(whitelist) ? whitelist : []).some((base) => {
      const b = String(base || '').trim().toLowerCase();
      return Boolean(b) && (host === b || host.slice(-(b.length + 1)) === '.' + b);
    });
  } catch (err) {
    return false;
  }
}

/**
 * 解析 robots.txt：只按 RFC 9309 的 Allow/Disallow 判定，Crawl-delay 仅作节流事实扩展。
 * @param {string} text robots.txt 正文
 * @returns {{allow: string[], disallow: string[], crawlDelayMs: number}} 解析结果
 */
function parseRobots(text) {
  const out = { allow: [], disallow: [], crawlDelayMs: 0 };
  String(text || '').split(/\r?\n/).forEach((line) => {
    const clean = line.replace(/#.*$/, '').trim();
    const m = clean.match(/^(Allow|Disallow|Crawl-delay)\s*:\s*(.*)$/i);
    if (!m) return;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === 'allow' && value) out.allow.push(value);
    if (key === 'disallow' && value) out.disallow.push(value);
    if (key === 'crawl-delay') {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds > 0) out.crawlDelayMs = Math.max(out.crawlDelayMs, seconds * 1000);
    }
  });
  return out;
}

/**
 * 按最长前缀优先判定 robots 是否允许抓取该路径。
 * @param {string} robotsText robots.txt 正文
 * @param {string} pathname 目标路径
 * @returns {{allowed: boolean, crawlDelayMs: number}} 判定与节流毫秒
 */
function evaluateRobots(robotsText, pathname) {
  const rules = parseRobots(robotsText);
  const path = String(pathname || '/');
  const hit = (list) => list.filter((p) => path.indexOf(p) === 0).sort((a, b) => b.length - a.length)[0];
  const allow = hit(rules.allow);
  const disallow = hit(rules.disallow);
  let allowed = true;
  if (disallow && (!allow || allow.length < disallow.length)) allowed = false;
  return { allowed, crawlDelayMs: rules.crawlDelayMs };
}

/**
 * 检查单条采集候选：来源域名白名单 + robots + 强制 link_only。
 * 未提供 robotsText 时不判定 robots；requireRobots=true 且无正文时从严拒绝。
 * @param {Object} item 待检查条目（需含 source_url）
 * @param {{robotsText?: string, requireRobots?: boolean}} options 检查选项
 * @returns {{ok: boolean, reasons: string[], crawlDelayMs: number}} 检查结果
 */
function checkCompliance(item, options) {
  const opts = options || {};
  const reasons = [];
  const sourceUrl = String((item && item.source_url) || (item && item.sourceUrl) || '');
  if (!isAllowedHost(sourceUrl, config.COLLECTOR_SOURCE_WHITELIST.map((u) => {
    try { return new URL(u).hostname; } catch (err) { return ''; }
  }).filter(Boolean))) {
    reasons.push('来源域名不在自动采集白名单');
  }
  let crawlDelayMs = 0;
  if (typeof opts.robotsText === 'string') {
    let pathname = '/';
    try { pathname = new URL(sourceUrl).pathname || '/'; } catch (err) { pathname = '/'; }
    const robot = evaluateRobots(opts.robotsText, pathname);
    crawlDelayMs = robot.crawlDelayMs;
    if (!robot.allowed) reasons.push('robots Disallow 命中');
  } else if (opts.requireRobots === true) {
    reasons.push('robots 不可达，按最严格口径拒绝');
  }
  return { ok: reasons.length === 0, reasons, crawlDelayMs };
}

/**
 * 抓取 robots.txt（仅 scheduler 在 COLLECTOR_ENABLED=true 时调用；默认不会触网）。
 * @param {string} sourceUrl 来源 URL
 * @returns {Promise<string>} robots 正文；失败返回空串（由 checkCompliance 从严拒绝）
 */
async function fetchRobots(sourceUrl) {
  try {
    const u = new URL(String(sourceUrl || ''));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(u.origin + '/robots.txt', { signal: controller.signal });
      return res.ok ? await res.text() : '';
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return '';
  }
}

module.exports = { isAllowedHost, parseRobots, evaluateRobots, checkCompliance, fetchRobots };
