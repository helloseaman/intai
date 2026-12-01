'use strict';

/**
 * 零依赖轻量鉴权：node:crypto scrypt 口令哈希 + HMAC-SHA256 token。
 * token = base64url(payload).base64url(HMAC(payload, SECRET))，payload={u,role,exp}。
 */
const crypto = require('node:crypto');
const config = require('../config');
const common = require('../utils/common');

/** 复用 common 的 scrypt 实现，保持 store 无需依赖 middleware。 */
const hashPassword = common.hashPassword;
const verifyPassword = common.verifyPassword;

/** 把字符串转为 Base64URL 编码（URL 安全字符）。 */
function toBase64Url(input) {
  return Buffer.from(input).toString('base64url');
}

/** 把 Base64URL 编码还原为原始字符串。 */
function fromBase64Url(text) {
  return Buffer.from(String(text), 'base64url');
}

/** 签发 token。 */
function signToken(user) {
  const payload = {
    u: (user && (user.u || user.username)) || config.ADMIN_INIT_USERNAME,
    role: (user && user.role) || 'admin',
    exp: Date.now() + config.TOKEN_TTL_MS
  };
  const body = toBase64Url(JSON.stringify(payload));
  const signature = toBase64Url(crypto.createHmac('sha256', config.TOKEN_SECRET).update(body).digest());
  return `${body}.${signature}`;
}

/** 验签 + 过期校验，失败返回 null。 */
function verifyToken(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const expected = toBase64Url(crypto.createHmac('sha256', config.TOKEN_SECRET).update(parts[0]).digest());
    const got = Buffer.from(parts[1]);
    const want = Buffer.from(expected);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    const payload = JSON.parse(fromBase64Url(parts[0]).toString('utf8'));
    if (!payload || !payload.exp || Number(payload.exp) < Date.now()) return null;
    return payload;
  } catch (err) {
    return null;
  }
}

/** 后台统一 preHandler：无效 token 返回 40101。 */
async function preHandler(req, reply) {
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const payload = verifyToken(token);
  if (!payload) {
    return reply.send(common.fail(40101));
  }
  req.admin = payload;
  return undefined;
}

module.exports = {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  preHandler
};
