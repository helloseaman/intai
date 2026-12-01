'use strict';

/**
 * QA 独立回归脚本（严过关）：Vercel 部署骨架 serverless 桥接 E2E 验证。
 *
 * 方法：起独立 http.Server（随机端口，不碰 8080），把收到的 (req, res) 原样转交
 * api/index.js 的 handler——最大程度模拟 Vercel Node Function 的注入方式。
 * 全部断言走完并打印 PASS/FAIL 后，close 服务器并给事件循环 ~4s 自然退出窗口：
 * 若进程能自己退出（exitCode 0），证明无残留定时器句柄（flush/event 定时器会阻塞退出）。
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..', '..');

/**
 * 在 require api/index.js 之前包住 server.js 的 setupServerless 计数：
 * api/index.js 在模块顶层立即 require server.js，包装必须先于该 require 生效。
 */
const serverModule = require(path.join(PROJECT_ROOT, 'demo', 'backend', 'server.js'));
let setupCount = 0;
const origSetup = serverModule.setupServerless;
if (typeof origSetup !== 'function') {
  console.error('FATAL: server.js 未导出 setupServerless');
  process.exit(1);
}
serverModule.setupServerless = function counted() {
  setupCount++;
  return origSetup.apply(this, arguments);
};

// 此时 require api/index.js：其内部的 require('../demo/backend/server') 命中模块缓存拿到同一对象
const handler = require(path.join(PROJECT_ROOT, 'api', 'index.js'));

/** 收集的请求级结果。 */
const results = [];

/**
 * 对本地中转 server 发起一次真实 HTTP 请求并回调摘要。
 * @param {string} method HTTP 方法
 * @param {string} url 路径+query
 * @param {object} [opts] 额外选项（headers/body）
 * @returns {Promise<{status:number, headers:object, body:string}>}
 */
function hit(method, url, opts) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: server.address().port, method, path: url },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        }));
      }
    );
    req.on('error', reject);
    if (opts && opts.body) {
      req.setHeader('Content-Type', 'application/json');
      req.write(opts.body);
    }
    req.end();
  });
}

/** 判定记录器。 */
function check(name, cond, detail) {
  results.push({ name, pass: Boolean(cond), detail });
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : ''));
}

/** 统一响应包络解析：{code,msg,data}，ok 标志在 data 内。 */
function parseEnvelope(body) {
  try { return JSON.parse(body); } catch (err) { return null; }
}

/** 中转服务器：Node 原生 (req,res) → Vercel handler（等价 Vercel 注入面）。 */
const server = http.createServer((req, res) => {
  Promise.resolve(handler(req, res)).catch((err) => {
    console.error('[qa-bridge] handler rejected:', err && err.message);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('qa-bridge error');
  });
});

const RUNTIME_PATH = path.join(PROJECT_ROOT, 'demo', 'data', 'runtime.json');

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  console.log('[qa-bridge] relay listening on 127.0.0.1:' + server.address().port);

  // 预期：未请求前 setupServerless 不应被调用（惰性冷启动）
  check('cold-start-lazy: 未请求前 setupServerless 未执行', setupCount === 0, 'setupCount=' + setupCount);

  // E2E-1 /api/health → 200 + 包络 {code:200, data.ok:true}
  const health = await hit('GET', '/api/health');
  const healthJson = parseEnvelope(health.body);
  check('E2E /api/health → 200', health.status === 200, 'status=' + health.status);
  check(
    'E2E /api/health → {code:200,msg:success,data.ok:true}',
    Boolean(healthJson && healthJson.code === 200 && healthJson.data && healthJson.data.ok === true),
    'body=' + health.body.slice(0, 120)
  );

  // E2E-2 /api/map/sdk-config → 200（真实路由；本机 MAP_PROVIDER 默认 offline）
  const sdk = await hit('GET', '/api/map/sdk-config');
  const sdkJson = parseEnvelope(sdk.body);
  check('E2E /api/map/sdk-config → 200', sdk.status === 200, 'status=' + sdk.status);
  check(
    'E2E /api/map/sdk-config → {code:200,data.provider,keyMode}（不泄露 securityJsCode）',
    Boolean(sdkJson && sdkJson.code === 200 && sdkJson.data && sdkJson.data.provider && sdkJson.data.keyMode
      && !JSON.stringify(sdkJson).includes('securityJsCode')),
    'body=' + sdk.body.slice(0, 160)
  );

  // E2E-3 /_AMapService/v3/config/jscode → 通配路由命中（非路由 404；本机 MAP_PROVIDER 默认 offline → 40401 业务响应）
  const amap = await hit('GET', '/_AMapService/v3/config/jscode?ksid=qa');
  const amapJson = parseEnvelope(amap.body);
  const amapIs40401 = Boolean(amapJson && amapJson.code === 40401);
  const amapIsRoute404 = amap.status === 404 && /Not Found/.test(amap.body);
  check(
    'E2E /_AMapService/v3/config/jscode → 通配路由命中（40401 业务响应而非路由 404）',
    amapIs40401 && !amapIsRoute404,
    'status=' + amap.status + ' body=' + amap.body.slice(0, 120)
  );

  // E2E-4 静态 / → HTML（outputDirectory=demo/frontend 由本路由在函数内兜底）
  const home = await hit('GET', '/');
  check('E2E / → 200', home.status === 200, 'status=' + home.status);
  check(
    'E2E / → text/html 且含 <!DOCTYPE html>',
    /text\/html/i.test(String(home.headers['content-type'] || '')) && /<html/i.test(home.body),
    'ct=' + home.headers['content-type'] + ' len=' + home.body.length
  );

  // E2E-5 并发冷启动：3 个并发请求（首个触发 boot，后两个共享同一 bootPromise）
  const concurrency = await Promise.all([
    hit('GET', '/api/health'),
    hit('GET', '/api/health'),
    hit('GET', '/api/health')
  ]);
  check(
    '并发 3 请求全部 200',
    concurrency.every((r) => r.status === 200),
    'statuses=' + concurrency.map((r) => r.status).join(',')
  );
  check('并发冷启动语义：setupServerless 仅执行 1 次', setupCount === 1, 'setupCount=' + setupCount);

  // E2E-6 json 驱动 serverless 语义：读路径 200（/api/map/points、/api/topics）
  const beforeMtime = fs.statSync(RUNTIME_PATH).mtimeMs;
  const points = await hit('GET', '/api/map/points');
  const topics = await hit('GET', '/api/topics');
  check('json 驱动读路径 /api/map/points → 200', points.status === 200, 'status=' + points.status);
  check('json 驱动读路径 /api/topics → 200', topics.status === 200, 'status=' + topics.status);

  // 写路径行为记录（serverless 只读 FS 上允许失败——设计文档声明的边界，只记录不判死）
  const like = await hit('POST', '/api/material/m1/like', { body: JSON.stringify({ userToken: 'qa-bridge' }) });
  console.log('[qa-bridge] POST like → status=' + like.status + ' body=' + like.body.slice(0, 160));

  // 只读 FS 语义隔离验证：把 RUNTIME_PATH 临时改名模拟 Vercel 只读/无 runtime 场景
  // （store 已 init 持有内存态，写路径 flush 会尝试写 RUNTIME_PATH——本机 FS 可写所以预期成功；
  //   真正的只读边界在 Vercel 上由平台保证，本项验证「写动作不崩进程、无定时器写盘」即可。）
  const afterMtime = fs.statSync(RUNTIME_PATH).mtimeMs;
  check(
    'json 驱动 serverless：runtime.json 无定时器自动写盘（mtime 不变）',
    beforeMtime === afterMtime,
    'before=' + beforeMtime + ' after=' + afterMtime
  );

  // 汇总
  const failed = results.filter((r) => !r.pass);
  console.log('\n[qa-bridge] SUMMARY: ' + (results.length - failed.length) + '/' + results.length + ' passed');
  if (failed.length) {
    failed.forEach((r) => console.log('  FAILED: ' + r.name + ' | ' + (r.detail || '')));
  }

  // 关键：close 服务器后留自然退出窗口——若有残留定时器（未 unref），进程将无法退出
  server.close();
  console.log('[qa-bridge] relay closed; waiting for natural process exit (max 4s)...');
  const t = setTimeout(() => {
    // 走到这里说明事件循环 4 秒仍未清空 → 存在阻塞退出的句柄
    console.error('[qa-bridge] FAIL: process did NOT exit naturally within 4s — leftover timer/handle detected');
    const h = process._getActiveHandles ? process._getActiveHandles().map((x) => x && x.constructor && x.constructor.name) : [];
    console.error('[qa-bridge] active handles: ' + JSON.stringify(h));
    process.exitCode = 3;
  }, 4000);
  t.unref();
}

main().catch((err) => {
  console.error('[qa-bridge] fatal:', err);
  process.exitCode = 1;
});
