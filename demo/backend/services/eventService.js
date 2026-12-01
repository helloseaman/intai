'use strict';

/**
 * ★统一埋点：注入 ts/anon_id/session_id/source/page，写 runtime.events[]，关键事件立即 flush。
 * 横切服务：任何层只调用 track()，不读取事件内容。
 */
const config = require('../config');
const common = require('../utils/common');
const store = require('../data/store');
const traceMiddleware = require('../middleware/trace');

/** 关键事件立即落盘，保证验收可查。 */
const CRITICAL_EVENTS = new Set([
  config.EVENTS.MATERIAL_DETAIL_VIEW,
  config.EVENTS.AI_SPEC_VALIDATE_FAIL,
  config.EVENTS.AUDIT_REJECT,
  config.EVENTS.MATERIAL_SCORE_EVICT,
  config.EVENTS.AI_GENERATE_SUCCESS
]);

/** 从 req 的 body/query/headers 中取身份字段。 */
function pick(req, key) {
  if (!req) return undefined;
  if (req.body && req.body[key] !== undefined) return req.body[key];
  if (req.query && req.query[key] !== undefined) return req.query[key];
  if (req.headers && req.headers[key] !== undefined) return req.headers[key];
  return undefined;
}

/** 注入公共属性。 */
function injectCommon(props, req) {
  const p = Object.assign({}, props || {});
  const ts = p.ts || common.nowISO();
  const anonId = pick(req, 'anonId') || p.anon_id || 'system';
  const sessionId = pick(req, 'sessionId') || p.session_id || 'system';
  const source = pick(req, 'source') || p.source || 'system';
  const page = pick(req, 'page') || p.page || (req && req.headers ? req.headers.referer : '') || '';
  p.ts = ts;
  p.anon_id = anonId;
  p.session_id = sessionId;
  p.source = source;
  p.page = page;
  // 链路追踪：把请求的 traceId/spanId 注入埋点，串起「前端请求→后端处理→埋点」Chain。
  Object.assign(p, traceMiddleware.propsFor(req));
  return p;
}

/** 记录一条事件；返回事件对象。 */
function track(name, props, req) {
  const p = injectCommon(props, req);
  const event = {
    id: common.randomId('e'),
    name: String(name || 'unknown'),
    ts: p.ts,
    anon_id: p.anon_id,
    session_id: p.session_id,
    source: p.source,
    page: p.page,
    trace_id: p.trace_id || '',
    span_id: p.span_id || '',
    props: p
  };
  store.appendEvent(event);
  if (CRITICAL_EVENTS.has(event.name)) store.flush();
  return event;
}

/** 周期兜底 flush（store 内部去重，重复调用无副作用）。 */
function startFlushTimer() {
  store.startFlushTimer();
}

/** 查询事件（QA 核查用，非 HTTP 暴露）。 */
function getEvents(filter) {
  return store.getEvents(filter);
}

module.exports = {
  EVENTS: config.EVENTS,
  track,
  injectCommon,
  startFlushTimer,
  getEvents
};
