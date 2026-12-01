'use strict';

/**
 * 采集去重：唯一键 UNIQUE(platform, platform_item_id) 精确去重；
 * content_hash = canonical URL + 平台 ID；summary_hash 分列；SimHash 近重仅标记待人工，不直接入库。
 */
const crypto = require('node:crypto');

/** SimHash 位数（64 位十六进制指纹）。 */
const SIMHASH_BITS = 64;
/** 近重复汉明距离阈值（≤3 视为近重）。 */
const NEAR_DUP_THRESHOLD = 3;

/**
 * 计算 64 位 SimHash（中文按二元词组切分，零依赖）。
 * @param {string} text 标题+摘要文本
 * @returns {string} 16 位十六进制指纹
 */
function simhash(text) {
  const raw = String(text || '').replace(/\s+/g, '');
  const tokens = [];
  for (let i = 0; i < raw.length - 1; i += 1) tokens.push(raw.slice(i, i + 2));
  if (!tokens.length && raw) tokens.push(raw);
  const weights = new Array(SIMHASH_BITS).fill(0);
  tokens.forEach((token) => {
    const hash = crypto.createHash('md5').update(token, 'utf8').digest();
    for (let i = 0; i < SIMHASH_BITS; i += 1) {
      const byte = hash[i >> 3];
      const bit = (byte >> (i % 8)) & 1;
      weights[i] += bit ? 1 : -1;
    }
  });
  let out = '';
  for (let group = 0; group < SIMHASH_BITS / 4; group += 1) {
    let nibble = 0;
    for (let i = 0; i < 4; i += 1) {
      nibble = (nibble << 1) | (weights[group * 4 + i] > 0 ? 1 : 0);
    }
    out += nibble.toString(16);
  }
  return out.padStart(16, '0').slice(-16);
}

/**
 * 计算两个十六进制指纹的汉明距离。
 * @param {string} a 指纹 A
 * @param {string} b 指纹 B
 * @returns {number} 不同位数；非法输入返回 Number.MAX_SAFE_INTEGER
 */
function hammingDistance(a, b) {
  if (!a || !b || a.length !== b.length) return Number.MAX_SAFE_INTEGER;
  let distance = 0;
  for (let i = 0; i < a.length; i += 1) {
    let x = parseInt(a[i], 16);
    let y = parseInt(b[i], 16);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return Number.MAX_SAFE_INTEGER;
    x ^= y;
    while (x) {
      distance += x & 1;
      x >>= 1;
    }
  }
  return distance;
}

/**
 * 精确 + 近重去重判定。
 * @param {Object} item 标准化后的条目
 * @param {Object|null} existing 唯一键命中的既有条目（由 store.findCollectItem 提供）
 * @param {Object[]} nearCandidates 近重候选（可选）
 * @returns {{ok: boolean, reason: string, nearDuplicate: boolean}} 判定结果
 */
function dedupe(item, existing, nearCandidates) {
  if (existing) return { ok: false, reason: 'duplicate', nearDuplicate: false };
  const fingerprint = simhash([(item && item.title) || '', (item && item.summary) || ''].join(''));
  const near = (Array.isArray(nearCandidates) ? nearCandidates : []).some((c) =>
    hammingDistance(fingerprint, String(c.simhash || '')) <= NEAR_DUP_THRESHOLD);
  return { ok: true, reason: near ? 'near_duplicate_pending_review' : 'unique', nearDuplicate: near };
}

module.exports = { simhash, hammingDistance, dedupe, NEAR_DUP_THRESHOLD };
