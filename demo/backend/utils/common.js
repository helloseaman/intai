'use strict';

/**
 * 通用工具：统一响应包装、错误码、ID 生成、原子文件 IO、口令哈希。
 * 本模块不 require 任何业务模块，处于依赖链最底层。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ERROR_CODES = {
  200: '成功',
  40001: '参数错误',
  40002: '规范校验失败',
  40101: '未登录或登录已失效',
  40301: '无权限',
  40401: '资源不存在',
  41001: '内容不合规',
  50001: '内部错误',
  // 商用能力启用新增：地图代理限流（HTTP 429）业务码。
  42901: '请求过于频繁',
  50201: 'AI 不可用',
  50202: '暂时无法生成该内容，请更换关键词重试'
};

/** 成功响应。 */
function ok(data, msg) {
  return { code: 200, msg: msg || 'success', data: data === undefined ? null : data };
}

/** 失败响应。 */
function fail(code, msg, data) {
  return {
    code: Number(code) || 50001,
    msg: msg || ERROR_CODES[code] || '请求失败',
    data: data === undefined ? null : data
  };
}

/** 生成带前缀的随机 ID：m_/c_/a_/e_。 */
function randomId(prefix) {
  return `${prefix || 'x'}_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}

/** 生成 UUID（前端 userToken 对应后端匿名身份时使用）。 */
function uuid() {
  return crypto.randomUUID();
}

/** ISO8601 时间戳。 */
function nowISO() {
  return new Date().toISOString();
}

/** 安全读 JSON：文件不存在或解析失败返回 null。 */
function readJson(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return null;
  }
}

/** 原子写 JSON：先写 tmp 再 rename，杜绝半截文件。 */
function writeJsonAtomic(file, obj) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** scrypt 口令哈希：scrypt$<saltHex>$<hashHex>。 */
function hashPassword(pwd) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pwd), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/** 校验 scrypt 口令，恒定时间比较。 */
function verifyPassword(pwd, stored) {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    const actual = crypto.scryptSync(String(pwd), salt, expected.length);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch (err) {
    return false;
  }
}

/** 保留一位小数。 */
function round1(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : 0;
}

/** 数值限幅。 */
function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/** 从任意文本中抽取第一个数字（可为负数、小数），找不到返回 null。 */
function firstNumber(text) {
  const match = String(text === undefined || text === null ? '' : text).match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

module.exports = {
  ERROR_CODES,
  ok,
  fail,
  randomId,
  uuid,
  nowISO,
  readJson,
  writeJsonAtomic,
  hashPassword,
  verifyPassword,
  round1,
  clamp,
  firstNumber
};
