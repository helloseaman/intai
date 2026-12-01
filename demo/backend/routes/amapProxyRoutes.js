'use strict';

/**
 * 高德 SDK 服务端代理 /_AMapService/*（securityJsCode 唯一使用点）。
 *
 * 安全边界：
 *  1) 上游 host 固定白名单，子路径只允许 ^/(v[234]|ws|assistant)(/|$)，禁止客户端传入任意 URL（防 SSRF）；
 *  2) 服务端追加 &jscode=<密文箱>，客户端自带 jscode 一律剔除，绝不回显/入日志；
 *  3) 按 IP 令牌桶限流（默认 60 req/min/IP），超限 429 且不追加 jscode、不记录 query；
 *  4) 代理请求纳入本系统 trace（component=amap-proxy、vendor_call=true），日志只记脱敏 path。
 * 上游静态资源脚本/瓦片不经本路由，属 vendor_request 豁免。
 */
const config = require('../config');
const common = require('../utils/common');
const mapSecrets = require('../utils/mapSecrets');

/** 允许的上游 host（固定常量，禁止由 query/header 影响）。 */
const UPSTREAM = {
  webapi: 'https://webapi.amap.com',
  restapi: 'https://restapi.amap.com'
};
/** 子路径白名单正则：仅高德 JS API / REST / WS / assistant 前缀。 */
const PATH_WHITELIST = /^\/(v[234]|ws|assistant)(\/|$)/;
/** 内存令牌桶：Map<ip, {tokens,lastRefillMs,traceId}>。 */
const buckets = new Map();

/**
 * 校验代理子路径是否命中白名单，并给出上游 host。
 * @param {string} subPath 形如 '/v3/place/text' 的子路径（不含 /_AMapService 前缀）
 * @returns {{allowed: boolean, base: string}} 是否放行与上游 base（不放行时 base 为空串）
 */
function checkPathWhitelist(subPath) {
  const path = '/' + String(subPath || '').replace(/^\/+/, '');
  if (!PATH_WHITELIST.test(path)) return { allowed: false, base: '' };
  const prefix = path.slice(1).split('/')[0];
  const base = (prefix === 'v3' || prefix === 'v4') ? UPSTREAM.restapi : UPSTREAM.webapi;
  return { allowed: true, base };
}

/**
 * 服务端追加安全密钥：先剔除客户端自带的 jscode，再以 URLSearchParams 规范化追加。
 * @param {string} query 原始查询串（可为空，不含前导 ?）
 * @param {string} jscode 仅服务端持有的安全密钥
 * @returns {string} 追加后的查询串（不含前导 ?）
 */
function appendJscode(query, jscode) {
  const params = new URLSearchParams(String(query || ''));
  params.delete('jscode');
  params.set('jscode', String(jscode || ''));
  return params.toString();
}

/**
 * IP 令牌桶限流（每秒按配置速率补充，上限为每分钟配额）。
 * @param {string} ip 客户端 IP
 * @param {string} traceId 链路 ID（仅记录，不参与桶键，保证限流语义为 per-IP）
 * @returns {boolean} true 放行；false 超限
 */
function rateLimit(ip, traceId) {
  const key = String(ip || 'unknown');
  const now = Date.now();
  const max = Number(config.AMAP_PROXY_RATE_PER_MIN) > 0 ? Number(config.AMAP_PROXY_RATE_PER_MIN) : 60;
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = { tokens: max, lastRefillMs: now, traceId: '' };
    buckets.set(key, bucket);
  }
  const refillPerMs = max / 60000;
  bucket.tokens = Math.min(max, bucket.tokens + Math.max(0, now - bucket.lastRefillMs) * refillPerMs);
  bucket.lastRefillMs = now;
  bucket.traceId = String(traceId || '');
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

/** 清空令牌桶（仅单测使用，避免测试间相互污染）。 */
function resetRateLimiter() {
  buckets.clear();
}

/** 取客户端 IP（Fastify req.ip 优先，兼容直接调用场景）。 */
function clientIp(req) {
  return String((req && req.ip) || (req && req.socket && req.socket.remoteAddress) || 'unknown');
}

/** 取脱敏 traceId（严格白名单字符，避免日志注入）。 */
function safeTraceId(req) {
  const raw = req && req.trace && req.trace.traceId;
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(raw) ? raw : '-';
}

/**
 * 注册 /_AMapService/* 代理路由（非 amap 模式一律 40401）。
 * @param {object} app Fastify 实例
 * @returns {void}
 */
function register(app) {
  app.all('/_AMapService/*', async (req, reply) => {
    const started = process.hrtime.bigint();
    const traceId = safeTraceId(req);
    const pathOnly = String(req.url || '/').split('?')[0];
    /** 统一收口日志：只含脱敏 path/状态/耗时/trace，绝不含 query、jscode、key。 */
    const logProxy = (status) => {
      const ms = Math.round(Number(process.hrtime.bigint() - started) / 1e6 * 100) / 100;
      if (process.env.KM_TRACE_LOG === '1' || ms > 1000) {
        console.log(
          '[trace] component=amap-proxy vendor_call=true trace_id=' + traceId +
          ' path=' + pathOnly + ' status=' + status + ' duration_ms=' + ms
        );
      }
    };

    if (config.MAP_PROVIDER !== 'amap') {
      logProxy(404);
      return reply.code(404).send(common.fail(40401));
    }
    const securityJsCode = mapSecrets.readSecurityJsCode();
    if (!securityJsCode) {
      logProxy(502);
      return reply.code(502).send(common.fail(50001, '地图代理暂不可用'));
    }
    if (!rateLimit(clientIp(req), traceId)) {
      logProxy(429);
      return reply.code(429).send(common.fail(42901));
    }
    const subPath = String((req.params && req.params['*']) || '');
    const check = checkPathWhitelist(subPath);
    if (!check.allowed) {
      logProxy(400);
      return reply.code(400).send(common.fail(40001, '不支持的地图代理路径'));
    }

    const rawQuery = String(req.url || '').split('?').slice(1).join('?');
    const url = new URL('/' + subPath.replace(/^\/+/, ''), check.base);
    url.search = appendJscode(rawQuery, securityJsCode);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Number(config.AMAP_PROXY_TIMEOUT_MS) || 8000);
    try {
      const upstream = await fetch(url.toString(), {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        signal: controller.signal,
        headers: { Accept: '*/*' }
      });
      const buf = Buffer.from(await upstream.arrayBuffer());
      const contentType = String(upstream.headers.get('content-type') || 'application/json; charset=utf-8');
      // 防止上游把服务端追加的 jscode 回显到响应体：文本类响应统一脱敏。
      let payload = buf;
      if (/(json|text|javascript|xml)/i.test(contentType)) {
        const text = buf.toString('utf8').split(securityJsCode).join('[REDACTED]');
        payload = Buffer.from(text, 'utf8');
      }
      reply.header('Cache-Control', 'no-store');
      reply.header('Content-Type', contentType);
      logProxy(upstream.status);
      return reply.code(upstream.status).send(payload);
    } catch (err) {
      // 绝不打印 err.message：其中可能含带 jscode 的 URL。
      logProxy(502);
      return reply.code(502).send(common.fail(50001, '地图服务暂不可用'));
    } finally {
      clearTimeout(timer);
    }
  });
}

module.exports = { register, checkPathWhitelist, appendJscode, rateLimit, resetRateLimiter };
