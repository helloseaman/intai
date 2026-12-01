'use strict';

/**
 * 装配层：Fastify 实例、CORS 兜底、全局错误包装、静态/鉴权/路由注册、store 初始化、8080 监听。
 * 启动命令：cd demo/backend && node server.js（无需任何实验标志）。
 */
const Fastify = require('fastify');
const config = require('./config');
const common = require('./utils/common');
const store = require('./data/store');
const staticRoute = require('./middleware/static');
const traceMiddleware = require('./middleware/trace');
const eventService = require('./services/eventService');
const publicRoutes = require('./routes/publicRoutes');
const adminRoutes = require('./routes/adminRoutes');
const amapProxyRoutes = require('./routes/amapProxyRoutes');

// trustProxy 仅在 KM_TRUST_PROXY=1（Vercel 网桥场景）开启；本地不设该 env 时为 false（Fastify 默认），行为不变。
const app = Fastify({
  logger: false,
  bodyLimit: 1024 * 1024,
  trustProxy: process.env.KM_TRUST_PROXY === '1'
});

/** 全局响应装饰器，供路由统一调用。 */
app.decorateReply('ok', function okReply(data, msg) {
  return this.send(common.ok(data, msg));
});
app.decorateReply('fail', function failReply(code, msg, data) {
  return this.send(common.fail(code, msg, data));
});

/** CORS 兜底：支持双击 HTML 直开（file:// -> http://localhost:8080）。 */
app.addHook('onRequest', async (req, reply) => {
  reply.header('Access-Control-Allow-Origin', '*');
  reply.header('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Trace-Id,X-Span-Id');
  reply.header('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  reply.header('Access-Control-Expose-Headers', 'X-Trace-Id,X-Span-Id');
  if (req.method === 'OPTIONS') {
    return reply.code(204).send();
  }
  return undefined;
});

/** 注册链路追踪钩子（onRequest/onResponse 挂 traceId、记录耗时日志）。 */
traceMiddleware.register(app);

/** 未捕获异常：/api/* 返回 HTTP 500 + 50001；其余返回纯文本 500。 */
app.setErrorHandler((err, req, reply) => {
  if (String(req.url || '').startsWith('/api/')) {
    return reply.code(500).send(common.fail(50001, '内部错误: ' + (err && err.message ? err.message : '未知错误')));
  }
  return reply.code(500).type('text/plain; charset=utf-8').send('500 Internal Server Error');
});

/** 兜底 404：API 走 40401，其余交给 static 的通配路由（一般到不了这里）。 */
app.setNotFoundHandler((req, reply) => {
  if (String(req.url || '').startsWith('/api/')) {
    return reply.send(common.fail(40401));
  }
  return reply.code(404).type('text/plain; charset=utf-8').send('404 Not Found');
});

/**
 * 统一装配（可被测试 require 后手动调用）。
 * json 驱动 init() 同步；pg 镜像驱动 init() 返回 Promise，由其 initStore() 钩子在 start 前 await。
 */
function setup() {
  store.init();
  return registerRuntime();
}

/** 装配路由与定时器（存储须已初始化；QA 在 json 模式下由 setup() 同步走完）。 */
function registerRuntime() {
  store.startFlushTimer();
  eventService.startFlushTimer();
  staticRoute.register(app);
  publicRoutes.register(app);
  adminRoutes.register(app);
  // 地图代理：非 amap 模式由路由内部返回 40401；不加载任何厂商 SDK。
  amapProxyRoutes.register(app);
  return app;
}

/** 启动服务：PG 镜像先 await 全量装载，再装配路由并监听。 */
async function start() {
  try {
    const r = store.init();
    if (r && typeof r.then === 'function') await r; // pg-mirror 异步装载；json 为 undefined
    registerRuntime();
    await app.listen({ port: config.PORT });
    console.log(`[km-demo] server ready at http://localhost:${config.PORT}`);
    const aiOn = config.AI_MODE === 'http' && Boolean(config.AI_API_KEY);
    console.log(
      '[km-demo] AI provider: ' + (aiOn ? config.AI_VENDOR + ' / ' + config.AI_MODEL : 'mock') +
      '（key ' + (config.AI_API_KEY ? '已加载（脱敏）' : '未加载') + '）'
    );
  } catch (err) {
    console.error('[km-demo] failed to start:', err);
    process.exit(1);
  }
}

if (require.main === module) {
  start();
}

/**
 * Serverless 装配（Vercel api/index.js 调用）：完成 store 初始化与路由注册，
 * 但不监听端口、不启动任何定时器（json 驱动的落盘定时器与事件定时器在
 * serverless 环境没有宿主生命周期，重复触发有害无益）。
 * trustProxy 由 env KM_TRUST_PROXY=1 控制（Vercel 网桥后 req.ip 须取 x-forwarded-for，
 * 否则 amap 代理的 per-IP 令牌桶会按内部地址误聚桶）。
 * @returns {Promise<import('fastify').FastifyInstance>|import('fastify').FastifyInstance}
 *   装配完成的 Fastify 实例（pg 模式返回 Promise，json 模式同步返回实例本身）
 */
function setupServerless() {
  const r = store.init();
  if (r && typeof r.then === 'function') {
    return r.then(() => registerRoutes());
  }
  return registerRoutes();
}

/**
 * 只注册路由（store 须已初始化）；与 registerRuntime 的差异：
 * 不启动 flush 定时器（serverless 只做请求驱动处理）。
 * @returns {import('fastify').FastifyInstance} 装配完成的 Fastify 实例
 */
function registerRoutes() {
  staticRoute.register(app);
  publicRoutes.register(app);
  adminRoutes.register(app);
  // 地图代理：非 amap 模式由路由内部返回 40401；不加载任何厂商 SDK。
  amapProxyRoutes.register(app);
  return app;
}

module.exports = { app, setup, start, setupServerless, registerRoutes };
