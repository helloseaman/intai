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
 * 对上游响应分类，供代理层决定是否透明重试。
 * 判定优先级：HTTP 429/503 → throttled；HTTP 5xx → error；2xx/3xx/4xx(非429) → 先解析 JSON 业务码，
 * 若 infocode 命中限流白名单（config.AMAP_THROTTLE_INFOCODES）则 throttled，否则 ok。
 * 铁律：不确定的业务失败一律判 ok（原样透传），绝不把普通业务失败误判为限流；不解析时以 HTTP 状态为准。
 * @param {number} status 上游 HTTP 状态码
 * @param {string} bodyText 上游响应文本（可能已是脱敏后的，不影响判定）
 * @returns {'ok'|'throttled'|'error'} 分类结果
 */
function classifyUpstream(status, bodyText) {
  const code = Number(status);
  if (code === 429 || code === 503) return 'throttled';
  if (code >= 500) return 'error';
  if (code >= 400) return 'ok'; // 其余 4xx（如参数错误）原样透传，不重试
  const text = String(bodyText || '');
  if (text) {
    try {
      const json = JSON.parse(text);
      if (json && typeof json === 'object') {
        const info = String(json.infocode != null ? json.infocode : (json.info != null ? json.info : ''));
        const list = Array.isArray(config.AMAP_THROTTLE_INFOCODES) ? config.AMAP_THROTTLE_INFOCODES : [];
        if (info && list.indexOf(info) >= 0) return 'throttled';
      }
    } catch (err) {
      // 非 JSON（如瓦片二进制/文本）按 HTTP 状态判定，这里已落入 ok。
    }
  }
  return 'ok';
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
    // 同一套密钥对：每次重试都重新拼同一个 url（key/jscode 不变），不做多 Key 切换。
    const url = new URL('/' + subPath.replace(/^\/+/, ''), check.base);
    url.search = appendJscode(rawQuery, securityJsCode);
    const urlString = url.toString();
    const method = req.method === 'HEAD' ? 'HEAD' : 'GET';
    const maxRetry = Number(config.AMAP_PROXY_RETRY) > 0 ? Math.floor(Number(config.AMAP_PROXY_RETRY)) : 0;
    const delays = Array.isArray(config.AMAP_PROXY_RETRY_DELAYS) && config.AMAP_PROXY_RETRY_DELAYS.length
      ? config.AMAP_PROXY_RETRY_DELAYS : [150, 400];
    /** 单次上游请求：返回 {status, contentType, payload}；网络异常向上抛，由外层计入 error 重试。 */
    const fetchOnce = async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Number(config.AMAP_PROXY_TIMEOUT_MS) || 8000);
      try {
        const upstream = await fetch(urlString, { method, signal: controller.signal, headers: { Accept: '*/*' } });
        const buf = Buffer.from(await upstream.arrayBuffer());
        const contentType = String(upstream.headers.get('content-type') || 'application/json; charset=utf-8');
        // 每次响应都脱敏：防止上游把服务端追加的 jscode 回显到响应体。
        let payload = buf;
        if (/(json|text|javascript|xml)/i.test(contentType)) {
          const text = buf.toString('utf8').split(securityJsCode).join('[REDACTED]');
          payload = Buffer.from(text, 'utf8');
        }
        return { status: Number(upstream.status), contentType, payload, bodyText: payload.toString('utf8') };
      } finally {
        clearTimeout(timer);
      }
    };

    let retries = 0;
    try {
      let last = null;
      for (let attempt = 0; attempt <= maxRetry; attempt += 1) {
        try {
          last = await fetchOnce();
        } catch (err) {
          // 网络异常/超时：记为 error 类，伪造一个 502 结果参与重试；绝不打印 err.message（可能含带 jscode 的 URL）。
          last = { status: 502, contentType: 'application/json; charset=utf-8',
            payload: Buffer.from('{}', 'utf8'), bodyText: '{}', networkError: true };
        }
        const kind = classifyUpstream(last.status, last.bodyText);
        if (kind === 'ok' || attempt === maxRetry) break;
        // throttled / error：用当前同一套密钥对重试，按配置退避。
        retries = attempt + 1;
        const wait = delays[Math.min(attempt, delays.length - 1)];
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      }
      reply.header('Cache-Control', 'no-store');
      reply.header('Content-Type', last.contentType);
      // 重试耗尽仍限流/异常：加降级标记 + 重试次数，body 原样透传，保证高德 SDK 能解析。
      const kind = classifyUpstream(last.status, last.bodyText);
      if (kind !== 'ok' && !last.networkError) {
        reply.header('X-KM-Amap-Degraded', '1');
        reply.header('X-KM-Amap-Retry', String(retries));
      } else if (last.networkError) {
        // 网络异常无上游 body 可透传，用我方 JSON（此时 SDK 无响应体可解析，降级标记同样带上）。
        reply.header('X-KM-Amap-Degraded', '1');
        reply.header('X-KM-Amap-Retry', String(retries));
        logProxy(502);
        return reply.code(502).send(common.fail(50001, '地图服务暂不可用'));
      }
      logProxy(last.status);
      return reply.code(last.status).send(last.payload);
    } catch (err) {
      // 兜底：绝不打印 err.message（可能含带 jscode 的 URL）。
      reply.header('Cache-Control', 'no-store');
      logProxy(502);
      return reply.code(502).send(common.fail(50001, '地图服务暂不可用'));
    }
  });
}

module.exports = { register, classifyUpstream, checkPathWhitelist, appendJscode, rateLimit, resetRateLimiter };
