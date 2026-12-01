'use strict';

/**
 * 前后端一体链路追踪中间件（借鉴 Apache SkyWalking 的 Trace/Span 概念，零新增依赖）。
 *
 * 设计：
 *  - 前端每次请求带 X-Trace-Id（页面级 traceId，见 frontend/js/api.js）；缺失则后端生成。
 *  - onRequest 建立 req.trace = {traceId, spanId, startNs}，并挂到 reply.header('X-Trace-Id')。
 *  - onResponse 计算耗时，打一条结构化链路日志 [trace]（机器可读 key=value），
 *    并把 traceId/spanId/耗时/状态码写入该请求产生的埋点（由 eventService 读取 req.trace）。
 *  - 同一 traceId 串起「前端请求 → 后端 API → AI 调用 → 埋点上报」全链路；
 *    后续接 SkyWalking/OTel 时，只需把 [trace] 日志换成 exporter，业务代码零改动。
 */
const config = require('../config');
const common = require('../utils/common');

/** Trace 请求头名（大小写不敏感，Fastify headers 已小写化）。 */
const TRACE_HEADER = 'x-trace-id';

/** 生成后端 traceId：bt_<时间36>_<随机>，与前端 tr_ 前缀区分来源。 */
function newTraceId() {
  return 'bt_' + Date.now().toString(36) + '_' + require('node:crypto').randomBytes(6).toString('hex');
}

/** 生成 spanId（一次请求 = 一个 server span）。 */
function newSpanId() {
  return require('node:crypto').randomBytes(4).toString('hex');
}

/** 从请求头取 traceId，校验格式，非法则新建。 */
function pickTraceId(req) {
  const raw = req && req.headers ? req.headers[TRACE_HEADER] : '';
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(value) ? value : newTraceId();
}

/**
 * 注册链路追踪钩子到 Fastify 实例。
 * @param {object} app Fastify 实例
 */
function register(app) {
  /** onRequest：建立 trace 上下文，响应头回写 traceId。 */
  app.addHook('onRequest', async (req, reply) => {
    const traceId = pickTraceId(req);
    req.trace = {
      traceId,
      spanId: newSpanId(),
      parentSpanId: String(req.headers['x-span-id'] || ''),
      startNs: process.hrtime.bigint()
    };
    reply.header('X-Trace-Id', traceId);
    reply.header('X-Span-Id', req.trace.spanId);
  });

  /** onResponse：记录链路日志（结构化 key=value，便于日志系统采集）。 */
  app.addHook('onResponse', async (req, reply) => {
    const t = req.trace;
    if (!t) return;
    const durationMs = Number(process.hrtime.bigint() - t.startNs) / 1e6;
    t.durationMs = Math.round(durationMs * 100) / 100;
    t.statusCode = reply.statusCode;
    if (process.env.KM_TRACE_LOG === '1' || durationMs > 1000) {
      console.log(
        '[trace] trace_id=' + t.traceId +
        ' span_id=' + t.spanId +
        ' method=' + (req.method || '') +
        ' path=' + (req.url || '').split('?')[0] +
        ' status=' + reply.statusCode +
        ' duration_ms=' + t.durationMs
      );
    }
  });
}

/** 把 trace 上下文安全注入埋点属性（无 trace 时返回空对象）。 */
function propsFor(req) {
  const t = req && req.trace;
  if (!t) return {};
  return { trace_id: t.traceId, span_id: t.spanId };
}

module.exports = { register, propsFor, newTraceId, TRACE_HEADER };
