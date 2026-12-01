'use strict';

/**
 * QA 自动化测试脚本 —— 课外知识地图平台 Demo（PRD V2，28 项交付）
 * ============================================================================
 * 作者：严过关（Yan，QA 工程师）
 * 运行：D:/Program Files/nodejs/node.exe test/qa.test.js   （在 demo/backend 目录下）
 * 方法：app.inject 内存请求，不占用 8080 端口；断言用 node:assert/strict。
 *
 * 测试隔离策略（重要）：
 *   1. 启动前把 demo/data/runtime.json 备份到内存，然后删除该文件；
 *   2. setup() 时 store.init() 会从只读 seed.json 重建一份干净运行态，
 *      保证「明朝」等关键词一定走 AI 新生成分支，互动计数从 0 开始；
 *   3. 全部用例结束后停掉 flush 定时器、关闭 app，再把原始 runtime.json 原样还原，
 *      不污染主理人冒烟测试留下的演示数据。
 *
 * 失败判定约定：
 *   - 断言符合 PRD/架构契约却拿到错误结果 → 源码 Bug（需 feedback 给工程师）
 *   - 断言本身写错 → 测试 Bug（自行修正）
 *   本脚本只写测试，不修改任何业务源码（server.js / services/* / ai/* 等）。
 */

// QA 必须确定性：显式禁用真实 AI，全部走离线 mock，避免网络与配额影响断言。
process.env.AI_MODE = 'mock';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { app, setup } = require('../server');
const config = require('../config');
const store = require('../data/store');
const eventService = require('../services/eventService');
const specValidator = require('../ai/specValidator');
const sensitiveWords = require('../words/sensitiveWords');
const recommendService = require('../services/recommendService');
const keywordKeys = require('../utils/keywordKeys');

const RUNTIME_PATH = config.RUNTIME_PATH;
const REPORT_PATH = path.join(__dirname, 'qa-report.json');

/* ------------------------------------------------------------------ *
 * 通用工具
 * ------------------------------------------------------------------ */

/** 统一 inject 请求；POST/PUT 一律带 Content-Type，避免 Fastify 415。 */
async function call(method, url, payload, extraHeaders) {
  const headers = Object.assign({}, extraHeaders || {});
  const opts = { method, url, headers };
  if (payload !== undefined) {
    opts.payload = JSON.stringify(payload);
    headers['Content-Type'] = 'application/json';
  }
  const r = await app.inject(opts);
  let body;
  try {
    body = JSON.parse(r.body);
  } catch (err) {
    body = r.body;
  }
  return { status: r.statusCode, body, headers: r.headers };
}

function data(resp) {
  return resp && resp.body ? resp.body.data : null;
}

/** 断言 HTTP 200 + 业务 code。 */
function assertCode(resp, code, label) {
  assert.equal(resp.status, 200, `${label}：HTTP 应为 200，实际 ${resp.status}，body=${JSON.stringify(resp.body).slice(0, 300)}`);
  assert.equal(
    resp.body && resp.body.code,
    code,
    `${label}：code 应为 ${code}，实际 ${resp.body && resp.body.code}，msg=${resp.body && resp.body.msg}`
  );
}

/** 取指定 sourceKey 的素材（从内存态读，仅用于准备测试夹具）。 */
function materialByKey(key) {
  const list = store.getMaterials({ admin: true });
  const m = list.find((x) => x.sourceKey === key);
  assert.ok(m, `夹具缺失素材：${key}`);
  return m;
}

/** 事件名集合（便于断言全链路埋点）。 */
function eventNames() {
  return new Set(eventService.getEvents().map((e) => e.name));
}

/** 读取磁盘上的 runtime.json（持久化验证用）。 */
function readRuntimeOnDisk() {
  assert.ok(fs.existsSync(RUNTIME_PATH), `runtime.json 应存在：${RUNTIME_PATH}`);
  return JSON.parse(fs.readFileSync(RUNTIME_PATH, 'utf8'));
}

/* ------------------------------------------------------------------ *
 * 极简测试运行器：顺序执行 + 单条失败不中断 + 结构化报告
 * ------------------------------------------------------------------ */

const results = [];
let currentGroup = '';

function group(name) {
  currentGroup = name;
  console.log(`\n=== ${name} ===`);
}

async function check(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ group: currentGroup, name, status: 'PASS', ms: Date.now() - t0 });
    console.log(`  [PASS] ${name} (${Date.now() - t0}ms)`);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    const stack = err && err.stack ? String(err.stack).split('\n').slice(0, 6).join('\n') : '';
    results.push({ group: currentGroup, name, status: 'FAIL', error: msg, stack, ms: Date.now() - t0 });
    console.log(`  [FAIL] ${name} :: ${msg}`);
  }
}

/** 共享测试上下文：跨用例传递 login token、素材 id 等。 */
const ctx = { token: '', ids: {}, backup: null, restored: false };

/** 恢复 runtime.json 原始内容（幂等）。 */
function restoreRuntime() {
  if (ctx.restored) return;
  ctx.restored = true;
  try {
    if (store.flushTimer) {
      clearInterval(store.flushTimer);
      store.flushTimer = null;
    }
    if (ctx.backup !== null) fs.writeFileSync(RUNTIME_PATH, ctx.backup);
    else if (fs.existsSync(RUNTIME_PATH)) fs.unlinkSync(RUNTIME_PATH);
  } catch (err) {
    console.error('[QA] runtime.json 还原失败：', err && err.message);
  }
}

/* ================================================================== *
 * 主流程
 * ================================================================== */

async function main() {
  // ---- 环境准备：备份 → 清空运行态 → 由 seed 重建干净数据 ----
  ctx.backup = fs.existsSync(RUNTIME_PATH) ? fs.readFileSync(RUNTIME_PATH) : null;
  if (fs.existsSync(RUNTIME_PATH)) fs.unlinkSync(RUNTIME_PATH);
  process.once('exit', restoreRuntime);

  setup();
  await app.ready();

  /* ---------------------------------------------------------------- *
   * 第 1 组：地图数据与静态资源（F-01 / F-02 / F-34 / 静态托管）
   * ---------------------------------------------------------------- */
  group('1. 地图数据与静态资源');

  await check('TC01 GET /api/map/points：10点位+1路线+合规署名+regionCodeMap', async () => {
    const r = await call('GET', '/api/map/points');
    assertCode(r, 200, '地图数据');
    const d = data(r);
    assert.equal(d.points.length, 10, `点位数应为 10，实际 ${d.points.length}`);
    assert.equal(Object.keys(d.routes).length, 1, '路线应为 1 条');
    assert.ok(d.routes.changzheng && d.routes.changzheng.path.length === 8, '长征路线应有 8 个 path 点');
    assert.ok(String(d.attribution).includes('审图号'), '应含合规署名与审图号占位');
    assert.ok(String(d.disclaimer).includes('备案'), '应含免责声明');
    assert.equal(d.regionCodeMap['陕西省'], '610000', 'regionCodeMap 陕西省映射错误');
    assert.equal(d.meta.baseYear, 2026, '基准年应为 2026');
    assert.ok(String(d.privacyText).includes('隐私'), 'F-34 隐私文案应下发');
    assert.ok(String(d.minorText).includes('未成年人'), 'F-34 未保文案应下发');
  });

  await check('TC02 GET /：首页 HTML 可访问（含 F-34 footer 容器）', async () => {
    const r = await call('GET', '/');
    assert.equal(r.status, 200, '首页应 200');
    assert.ok(String(r.headers['content-type']).includes('text/html'), '首页 Content-Type 应为 html');
    assert.ok(r.body.includes('km-footer'), '首页应有 F-34 footer 挂载点');
    assert.ok(r.body.includes('今日钩子'), '首页应有 F-33 今日钩子卡');
  });

  await check('TC03 GET /js/api.js：静态 JS 正确返回（text/javascript）', async () => {
    const r = await call('GET', '/js/api.js');
    assert.equal(r.status, 200, 'api.js 应 200');
    assert.ok(String(r.headers['content-type']).includes('javascript'), 'JS MIME 应正确');
    assert.ok(r.body.includes('/api/event') && r.body.includes('mountFooter'), 'api.js 应含埋点与 footer 逻辑');
  });

  await check('TC04 静态资源路径穿越被拒绝（多种编码）', async () => {
    const attacks = ['/../etc/passwd', '/../../windows/win.ini', '/%2e%2e/%2e%2e/etc/passwd'];
    for (const url of attacks) {
      const r = await call('GET', url);
      assert.notEqual(r.status, 200, `路径穿越 ${url} 不应返回 200`);
    }
  });

  await check('TC05 GET /api/health：探活接口正常', async () => {
    const r = await call('GET', '/api/health');
    assertCode(r, 200, '健康检查');
    assert.equal(data(r).ok, true);
  });

  /* ---------------------------------------------------------------- *
   * 第 2 组：推荐池优先（F-03 / F-04）
   * ---------------------------------------------------------------- */
  group('2. 推荐池命中与 F-04 硬规则');

  await check('TC06 POST /api/material/query keyword=长征：fromPool=true 且不触发 AI', async () => {
    const r = await call('POST', '/api/material/query', { keyword: '长征', userToken: 'qa-u1', sessionId: 'qa-s1' });
    assertCode(r, 200, '关键词查询长征');
    const d = data(r);
    assert.equal(d.fromPool, true, '命中推荐池时 fromPool 应为 true');
    assert.equal(d.material.sourceKey, '长征');
    assert.equal(d.material.material_valid, true, '返回素材必须通过规范校验');
    assert.equal(d.route.routeCode, 'changzheng', '历史路线应返回 route 对象');
    const names = eventNames();
    assert.ok(names.has('material_recommend_hit'), '应有 material_recommend_hit 埋点');
    assert.ok(!names.has('ai_generate_start'), 'F-04：推荐池命中绝不能触发 AI 生成');
  });

  await check('TC07 keyword=红军（route.keywords）：经路线关键词命中推荐池', async () => {
    const r = await call('POST', '/api/material/query', { keyword: '红军', userToken: 'qa-u1', sessionId: 'qa-s1' });
    assertCode(r, 200, '路线关键词查询');
    assert.equal(data(r).fromPool, true);
    assert.equal(data(r).material.sourceKey, '长征');
    assert.ok(!eventNames().has('ai_generate_start'), 'F-04：仍不应触发 AI');
  });

  await check('TC08 空关键词：40001 参数错误', async () => {
    const r = await call('POST', '/api/material/query', { keyword: '   ', userToken: 'qa-u1' });
    assertCode(r, 40001, '空关键词');
  });

  /* ---------------------------------------------------------------- *
   * 第 3 组：AI 新生成 + CP-1~CP-6 规范校验（F-05~F-08）
   * ---------------------------------------------------------------- */
  group('3. AI 结构化生成与规范校验');

  await check('TC09 keyword=明朝（seed 无）：fromPool=false，AI 生成 dynasty 且 material_valid=true', async () => {
    const r = await call('POST', '/api/material/query', { keyword: '明朝', userToken: 'qa-u1', sessionId: 'qa-s1' });
    assertCode(r, 200, 'AI 生成明朝');
    const d = data(r);
    assert.equal(d.fromPool, false, '未命中推荐池时 fromPool 应为 false');
    assert.ok(d.material, '应返回生成素材');
    assert.equal(d.material.material_valid, true, '入库素材 material_valid 必须为 true');
    assert.equal(d.material.status, 1, '审核通过应 status=1');
    assert.equal(d.material.recommend, true, '通过素材应进推荐池');
    assert.ok(['history_event', 'dynasty', 'poem', 'geo_point'].includes(d.material.content_type), 'content_type 应属四类');
    assert.equal(d.material.content_type, 'dynasty', '明朝应为 dynasty');
    assert.ok(d.material.structured && d.material.structured.founder, 'dynasty 必须有 founder 结构化字段');
    assert.ok(d.material.content.includes('【朝代】'), '应渲染为中文正文');
    ctx.ids.ming = d.material.id;
    const names = eventNames();
    assert.ok(names.has('ai_generate_start') && names.has('ai_generate_success'), 'AI 全链路埋点缺失');
    assert.ok(names.has('audit_pass'), '审核通过应留 audit_pass 埋点');
  });

  await check('TC10 keyword=故宫：history_event + CP-1 年份自洽', async () => {
    const r = await call('POST', '/api/material/query', { keyword: '故宫', userToken: 'qa-u1', sessionId: 'qa-s1' });
    assertCode(r, 200, 'AI 生成故宫');
    const m = data(r).material;
    assert.equal(m.content_type, 'history_event');
    assert.equal(m.structured.year, 1420);
    assert.equal(m.structured.years_ago, 606, 'CP-1：years_ago 应约等于 2026-1420');
    assert.ok(m.content.includes('距今约 606 年'), '正文应展示距今');
  });

  await check('TC11 keyword=李白诗：poem + CP-4 寿命自洽', async () => {
    const r = await call('POST', '/api/material/query', { keyword: '李白诗', userToken: 'qa-u1', sessionId: 'qa-s1' });
    assertCode(r, 200, 'AI 生成诗词');
    const m = data(r).material;
    assert.equal(m.content_type, 'poem');
    const years = String(m.structured.author_birth_death).match(/\d+/g);
    assert.equal(Number(m.structured.author_lifespan), Number(years[1]) - Number(years[0]), 'CP-4 寿命应等于卒年减生年');
    assert.ok(m.structured.writing_background && m.structured.anecdotes, 'CP-4 五要素应齐备');
  });

  await check('TC12 keyword=洛阳（点位非 seed 素材）：geo_point + CP-5 区域码命中', async () => {
    const r = await call('POST', '/api/material/query', { keyword: '洛阳', userToken: 'qa-u1', sessionId: 'qa-s1' });
    assertCode(r, 200, 'AI 生成地理点位');
    const m = data(r).material;
    assert.equal(m.content_type, 'geo_point');
    assert.equal(m.structured.map_region_code, '410000', 'CP-5：河南应为 410000');
    assert.ok(m.structured.ancient_names.length >= 1, 'CP-2：古今地名至少一个');
  });

  await check('TC13 __spec_fail__ 钩子：降级 fallback + 重试≤2 + ai_spec_validate_fail 含 founder', async () => {
    const before = eventService.getEvents({ name: 'ai_spec_validate_fail' }).length;
    const r = await call('POST', '/api/material/query', { keyword: '__spec_fail__', userToken: 'qa-u1', sessionId: 'qa-s1' });
    assertCode(r, 200, '规范校验失败钩子');
    const d = data(r);
    assert.equal(d.fallback, true, '规范校验失败必须给降级提示');
    assert.equal(d.material, null, '不合规素材绝不能返回前端');
    assert.ok(String(d.msg).includes('更换关键词'), '应给友好提示');
    const fails = eventService.getEvents({ name: 'ai_spec_validate_fail' }).slice(before);
    assert.ok(fails.length >= 1 && fails.length <= 3, `重试记录应在 1~3 条，实际 ${fails.length}`);
    for (const e of fails) {
      assert.ok(e.props.missing_fields.includes('founder'), 'missing_fields 应含 founder');
      assert.ok(Number(e.props.attempt) <= 3, 'attempt 不应超过 3（初始+2 次重试）');
    }
    assert.equal(store.getMaterials({ admin: true }).some((m) => m.sourceKey === '__spec_fail__'), false, '不合规素材绝不能入库');
    assert.ok(!eventNames().has('ai_generate_success') || !eventService.getEvents({ name: 'ai_generate_success' }).some((e) => e.props.keyword === '__spec_fail__'));
  });

  await check('TC14 GET /api/material/:id：合法 id 返回素材、非法 id 返回 40401', async () => {
    const ok = await call('GET', `/api/material/${ctx.ids.ming}`);
    assertCode(ok, 200, '素材详情');
    assert.equal(data(ok).id, ctx.ids.ming);
    const bad = await call('GET', '/api/material/m_not_exists');
    assertCode(bad, 40401, '不存在素材详情');
  });

  /* ---------------------------------------------------------------- *
   * 第 4 组：地图点位闭环（F-02 / F-10 / CP-5）
   * ---------------------------------------------------------------- */
  group('4. 地图点位点击闭环');

  await check('TC15 GET /api/material/point/xian：西安素材+province+610000', async () => {
    const r = await call('GET', '/api/material/point/xian?userToken=qa-u1&sessionId=qa-s1');
    assertCode(r, 200, '西安点位');
    const d = data(r);
    assert.equal(d.province, '陕西省');
    assert.equal(d.map_region_code, '610000', 'CP-5：陕西行政区划码');
    assert.equal(d.material.sourceKey, '西安');
    assert.equal(d.fromPool, true);
    assert.equal(d.point.pointCode, 'xian');
  });

  await check('TC16 GET /api/material/point/huanghelou：湖北 420000', async () => {
    const r = await call('GET', '/api/material/point/huanghelou');
    assertCode(r, 200, '黄鹤楼点位');
    assert.equal(data(r).map_region_code, '420000');
    assert.equal(data(r).material.sourceKey, '黄鹤楼');
  });

  await check('TC17 不存在的点位：40401', async () => {
    const r = await call('GET', '/api/material/point/no_such_point');
    assertCode(r, 40401, '不存在点位');
  });

  /* ---------------------------------------------------------------- *
   * 第 5 组：CP 规则单元测试（确定性校验）
   * ---------------------------------------------------------------- */
  group('5. CP 规范校验器与敏感词单测');

  await check('TC18 specValidator.validate：dynasty 缺 founder → missing_fields', async () => {
    const draft = {
      content_type: 'dynasty',
      dynasty_name: '测试朝代',
      start_year: 618,
      end_year: 907,
      last_ruler: '末代君主',
      summary: '测试摘要'
    };
    const r = specValidator.validate('dynasty', draft, { baseYear: 2026 });
    assert.equal(r.pass, false);
    assert.ok(r.missing_fields.includes('founder'), '应明确报出缺失字段 founder');
  });

  await check('TC19 specValidator.validate：CP-1 年份/距今不一致被拦截', async () => {
    const draft = {
      content_type: 'history_event',
      event_name: '测试事件',
      year: 1934,
      years_ago: 1, // 明显错误
      ancient_place: '古地',
      modern_place: '今地',
      summary: '测试摘要'
    };
    const r = specValidator.validate('history_event', draft, { baseYear: 2026 });
    assert.equal(r.pass, false);
    assert.ok(r.errors.some((e) => e.includes('CP-1')), '应给出 CP-1 错误');
  });

  await check('TC20 specValidator.validate：CP-5 非法行政区码被拦截', async () => {
    const draft = {
      content_type: 'geo_point',
      point_code: 'gp_test',
      point_name: '测试点',
      ancient_names: ['古称'],
      local_features: '特色',
      map_region_code: '999999', // 不在字典
      summary: '测试摘要'
    };
    const r = specValidator.validate('geo_point', draft, { baseYear: 2026 });
    assert.equal(r.pass, false);
    assert.ok(r.errors.some((e) => e.includes('CP-5')), '应给出 CP-5 错误');
  });

  await check('TC21 sensitiveWords.check：命中与放行', async () => {
    assert.equal(sensitiveWords.check('这是一条傻逼评论').pass, false, '应命中敏感词');
    assert.ok(sensitiveWords.check('这是一条傻逼评论').hitWords.includes('傻逼'));
    assert.equal(sensitiveWords.check('这是一条正常评论').pass, true, '正常评论应放行');
  });

  /* ---------------------------------------------------------------- *
   * 第 6 组：互动幂等与敏感词审核（F-14~F-18 / F-07）
   * ---------------------------------------------------------------- */
  group('6. 互动幂等与评论审核');

  await check('TC22 点赞幂等：同一 userToken 点赞 2 次只 +1', async () => {
    const m = materialByKey('静夜思');
    const base = m.likeCount;
    const p1 = await call('POST', `/api/material/${m.id}/like`, { userToken: 'qa-like-u1' });
    assertCode(p1, 200, '第一次点赞');
    assert.equal(data(p1).likeCount, base + 1);
    const p2 = await call('POST', `/api/material/${m.id}/like`, { userToken: 'qa-like-u1' });
    assertCode(p2, 200, '第二次点赞');
    assert.equal(data(p2).likeCount, base + 1, '重复点赞不应累加');
    assert.equal(materialByKey('静夜思').likeCount, base + 1, '持久化计数应只加 1');
  });

  await check('TC23 评分越界：0 / 6 / 3.5 均返回 40001', async () => {
    const m = materialByKey('静夜思');
    for (const score of [0, 6, 3.5]) {
      const r = await call('POST', `/api/material/${m.id}/rate`, { userToken: 'qa-rate-bad', score });
      assertCode(r, 40001, `越界评分 ${score}`);
    }
  });

  await check('TC24 评分合法：1~5 更新均分；同用户重复评分覆盖不累加', async () => {
    const m = materialByKey('宋朝');
    const r1 = await call('POST', `/api/material/${m.id}/rate`, { userToken: 'qa-rate-u1', score: 5 });
    assertCode(r1, 200, '评分 5');
    assert.equal(data(r1).avgScore, 5);
    assert.equal(data(r1).rateCount, 1);
    const r2 = await call('POST', `/api/material/${m.id}/rate`, { userToken: 'qa-rate-u1', score: 3 });
    assertCode(r2, 200, '重复评分 3');
    assert.equal(data(r2).scoreSum, 3, '应覆盖旧值，scoreSum=3');
    assert.equal(data(r2).rateCount, 1, '同一用户不应累加人数');
    assert.equal(data(r2).avgScore, 3, '均分应更新为 3');
    assert.ok(eventNames().has('score_submit'), '评分埋点缺失');
  });

  await check('TC25 收藏切换：同一 userToken 切换 2 次回到初始状态', async () => {
    const m = materialByKey('唐朝');
    const base = m.collectCount;
    const c1 = await call('POST', `/api/material/${m.id}/collect`, { userToken: 'qa-collect-u1' });
    assertCode(c1, 200, '第一次收藏');
    assert.equal(data(c1).collected, true);
    assert.equal(data(c1).collectCount, base + 1);
    const c2 = await call('POST', `/api/material/${m.id}/collect`, { userToken: 'qa-collect-u1' });
    assertCode(c2, 200, '第二次收藏（取消）');
    assert.equal(data(c2).collected, false);
    assert.equal(data(c2).collectCount, base, '应回到初始收藏数');
  });

  await check('TC26 敏感词评论：41001 拦截、不落库、有 audit_reject + comment_blocked', async () => {
    const m = materialByKey('明朝');
    const r = await call('POST', `/api/material/${m.id}/comment`, { userToken: 'qa-cmt-bad', content: '这条评论里有傻逼' });
    assertCode(r, 41001, '敏感词评论');
    const list = await call('GET', `/api/material/${m.id}/comments`);
    assertCode(list, 200, '评论列表');
    assert.equal(data(list).list.some((c) => String(c.content).includes('傻逼')), false, '违规评论不得落库');
    const logs = store.getAuditLogs();
    assert.ok(logs.some((l) => l.bizType === 'comment' && l.result === 'reject' && l.hitWords.includes('傻逼')), '应有审核驳回日志');
    assert.ok(eventNames().has('comment_blocked'), '应有 comment_blocked 埋点');
    assert.ok(eventNames().has('audit_reject'), '应有 audit_reject 埋点');
  });

  await check('TC27 正常评论成功 + 评论列表仅 status=1', async () => {
    const m = materialByKey('明朝');
    const r = await call('POST', `/api/material/${m.id}/comment`, { userToken: 'qa-cmt-ok', content: '这是一条合规的正常评论' });
    assertCode(r, 200, '正常评论');
    assert.equal(data(r).comment.status, 1);
    const list = await call('GET', `/api/material/${m.id}/comments`);
    assertCode(list, 200, '评论列表');
    assert.ok(data(list).list.length >= 1, '应能看到刚发布的评论');
    assert.ok(data(list).list.every((c) => Number(c.status) === 1), '列表仅允许 status=1');
    assert.ok(eventNames().has('comment_submit'));
  });

  await check('TC28 空评论：40001', async () => {
    const m = materialByKey('明朝');
    const r = await call('POST', `/api/material/${m.id}/comment`, { userToken: 'qa-cmt-empty', content: '   ' });
    assertCode(r, 40001, '空评论');
  });

  /* ---------------------------------------------------------------- *
   * 第 7 组：鉴权与后台管理（F-20~F-23）
   * ---------------------------------------------------------------- */
  group('7. 后台鉴权与管理');

  await check('TC29 未登录访问后台素材列表：40101', async () => {
    const r = await call('GET', '/api/admin/materials?page=1&pageSize=10');
    assertCode(r, 40101, '未登录访问后台');
  });

  await check('TC30 错误账密登录：40101', async () => {
    const r = await call('POST', '/api/admin/login', { username: 'admin', password: 'wrong-password' });
    assertCode(r, 40101, '错误账密');
    assert.ok(eventNames().has('admin_login_fail'));
  });

  await check('TC31 正确账密 admin/admin123：返回 token', async () => {
    const r = await call('POST', '/api/admin/login', { username: 'admin', password: 'admin123' });
    assertCode(r, 200, '正确账密');
    assert.ok(data(r).token && String(data(r).token).includes('.'), '应返回 HMAC token');
    assert.equal(data(r).username, 'admin');
    ctx.token = data(r).token;
    assert.ok(eventNames().has('admin_login_success'));
  });

  await check('TC32 带 token 访问素材列表：200 且分页字段齐全', async () => {
    const r = await call('GET', '/api/admin/materials?page=1&pageSize=10', undefined, {
      Authorization: `Bearer ${ctx.token}`
    });
    assertCode(r, 200, '鉴权后素材列表');
    assert.ok(data(r).total >= 7, `素材总数应≥7，实际 ${data(r).total}`);
    assert.equal(data(r).page, 1);
    assert.equal(data(r).pageSize, 10);
    assert.ok(data(r).list[0].avgScore !== undefined, '后台列表应含均分');
  });

  await check('TC33 伪造 token：40101', async () => {
    const r = await call('GET', '/api/admin/materials', undefined, { Authorization: 'Bearer forged.token.value' });
    assertCode(r, 40101, '伪造 token');
  });

  await check('TC34 PUT /api/admin/topics/sort 未被 /:id 吞掉：排序生效', async () => {
    const h = { Authorization: `Bearer ${ctx.token}` };
    const r = await call('PUT', '/api/admin/topics/sort', { ids: [3, 1, 2, 4] }, h);
    assertCode(r, 200, '话题排序接口');
    assert.equal(data(r).ok, true, '若被 /:id 吞掉会返回 40401');
    const list = await call('GET', '/api/admin/topics', undefined, h);
    assertCode(list, 200, '后台话题列表');
    assert.deepEqual(data(list).list.map((t) => Number(t.id)), [3, 1, 2, 4], '排序应按 ids 顺序');
  });

  await check('TC35 常驻话题启用 >6：第 7 个返回 40001，前台最多展示 6 个', async () => {
    const h = { Authorization: `Bearer ${ctx.token}` };
    // 初始 3 个启用常驻：再新增 3 个达到 6，第 4 个应被拦截
    for (let i = 1; i <= 3; i += 1) {
      const ok = await call('POST', '/api/admin/topics', {
        title: `QA常驻话题${i}`, type: 'permanent', enabled: true, sort: 10 + i
      }, h);
      assertCode(ok, 200, `新增常驻话题 ${i}`);
    }
    const over = await call('POST', '/api/admin/topics', {
      title: 'QA常驻话题7', type: 'permanent', enabled: true, sort: 20
    }, h);
    assertCode(over, 40001, '常驻话题超过 6 个');
    const pub = await call('GET', '/api/topics');
    assertCode(pub, 200, '前台话题');
    assert.equal(data(pub).permanent.length, 6, '前台常驻话题应≤6');
    assert.ok(data(pub).occasional.length >= 1, '应含不定期话题');
  });

  await check('TC36 非法阈值：99 / -1 / abc 均返回 40001', async () => {
    const h = { Authorization: `Bearer ${ctx.token}` };
    for (const value of [99, -1, 'abc']) {
      const r = await call('PUT', '/api/admin/config', { materialMinScore: value }, h);
      assertCode(r, 40001, `非法阈值 ${value}`);
    }
  });

  await check('TC37 合法阈值：PUT 4.5 后 GET 即时生效', async () => {
    const h = { Authorization: `Bearer ${ctx.token}` };
    const put = await call('PUT', '/api/admin/config', { materialMinScore: 4.5 }, h);
    assertCode(put, 200, '设置阈值');
    assert.equal(data(put).materialMinScore, 4.5);
    const get = await call('GET', '/api/admin/config', undefined, h);
    assertCode(get, 200, '读取阈值');
    assert.equal(data(get).materialMinScore, 4.5, '阈值变更应即时生效');
    assert.ok(eventNames().has('admin_config_save'));
  });

  await check('TC38 审核日志可查（含评论驳回留痕）', async () => {
    const r = await call('GET', '/api/admin/audit-logs?page=1&pageSize=20', undefined, {
      Authorization: `Bearer ${ctx.token}`
    });
    assertCode(r, 200, '审核日志');
    assert.ok(data(r).total >= 1, '应有审核日志');
    assert.ok(data(r).list.some((l) => l.result === 'reject' && l.bizType === 'comment'), '应含评论驳回日志');
  });

  await check('TC39 手动下架/恢复：下架后不再命中推荐池，恢复后再次命中', async () => {
    const h = { Authorization: `Bearer ${ctx.token}` };
    const m = materialByKey('静夜思');
    const off = await call('POST', `/api/admin/material/${m.id}/offline`, undefined, h);
    assertCode(off, 200, '下架');
    const detail = await call('GET', `/api/material/${m.id}`);
    assertCode(detail, 40401, '下架后详情不可见');
    const q = await call('POST', '/api/material/query', { keyword: '静夜思', userToken: 'qa-u1' });
    assertCode(q, 200, '下架后查询');
    assert.equal(data(q).fromPool, false, '下架素材不应从推荐池命中');
    const restore = await call('POST', `/api/admin/material/${m.id}/restore`, undefined, h);
    assertCode(restore, 200, '恢复');
    const q2 = await call('POST', '/api/material/query', { keyword: '静夜思', userToken: 'qa-u1' });
    assertCode(q2, 200, '恢复后查询');
    assert.equal(data(q2).fromPool, true, '恢复后应重新命中推荐池');
    assert.ok(eventNames().has('admin_material_offline') && eventNames().has('admin_material_restore'));
  });

  /* ---------------------------------------------------------------- *
   * 第 8 组：阈值淘汰（F-24）
   * ---------------------------------------------------------------- */
  group('8. 低分自动淘汰');

  await check('TC40 低分评分触发 F-24：recommend=false + material_score_evict 事件', async () => {
    const m = materialByKey('黄鹤楼');
    assert.equal(m.recommend, true, '前置条件：应仍在推荐池');
    const r = await call('POST', `/api/material/${m.id}/rate`, { userToken: 'qa-evict-u1', score: 1 });
    assertCode(r, 200, '低分评分');
    assert.equal(r.body.data.recommend, false, '低于阈值应移出推荐池');
    assert.equal(materialByKey('黄鹤楼').recommend, false, '持久化 recommend 应为 false');
    const evicts = eventService.getEvents({ name: 'material_score_evict' });
    assert.ok(evicts.length >= 1, '应留 material_score_evict 事件');
    const last = evicts[evicts.length - 1];
    assert.equal(last.props.threshold, 4.5, '淘汰阈值应取最新配置 4.5');
    assert.ok(Number(last.props.score) < 4.5, `淘汰分数 ${last.props.score} 应低于阈值`);
    const q = await call('POST', '/api/material/query', { keyword: '黄鹤楼', userToken: 'qa-u1' });
    assertCode(q, 200, '淘汰后查询');
    assert.equal(data(q).fromPool, false, '淘汰素材不应从推荐池命中');
  });

  await check('TC41 管理员手动恢复低分素材（F-24 兜底）', async () => {
    const h = { Authorization: `Bearer ${ctx.token}` };
    const m = materialByKey('黄鹤楼');
    const r = await call('POST', `/api/admin/material/${m.id}/restore`, undefined, h);
    assertCode(r, 200, '恢复低分素材');
    assert.equal(materialByKey('黄鹤楼').recommend, true);
    assert.equal(materialByKey('黄鹤楼').status, 1);
  });

  /* ---------------------------------------------------------------- *
   * 第 9 组：埋点上报与持久化（PRD §8 / F-25）
   * ---------------------------------------------------------------- */
  group('9. 埋点完整性与本地持久化');

  await check('TC42 POST /api/event：events[] 新增且公共字段齐全', async () => {
    const before = eventService.getEvents().length;
    const r = await call('POST', '/api/event', {
      name: 'qa_test_event',
      props: { a: 1 },
      anonId: 'qa-anon-001',
      sessionId: 'qa-session-001',
      source: 'qa',
      page: 'qa-page'
    });
    assertCode(r, 200, '埋点上报');
    assert.equal(data(r).ok, true);
    const after = eventService.getEvents();
    assert.equal(after.length, before + 1, 'events[] 应新增一条');
    const e = after[after.length - 1];
    assert.equal(e.name, 'qa_test_event');
    assert.equal(e.anon_id, 'qa-anon-001');
    assert.equal(e.session_id, 'qa-session-001');
    assert.equal(e.source, 'qa');
    assert.equal(e.page, 'qa-page');
    assert.ok(e.ts && !Number.isNaN(Date.parse(e.ts)), 'ts 应为 ISO8601');
    assert.equal(e.props.a, 1);
    assert.equal(e.props.ts, e.ts, 'props 应含 ts');
  });

  await check('TC43 runtime.json 合法 JSON 且变更字段可查', async () => {
    // 说明（QA 自修 · 测试代码 Bug）：
    // 非关键事件（如 qa_test_event）按架构走内存缓冲，由 5s 定时器 / 20 条阈值兜底落盘，
    // 不会立即写 runtime.json；断言磁盘前显式 flush 一次，消除测试对时序的依赖。
    // ai_spec_validate_fail / audit_reject 属关键事件本就立即落盘，force flush 不改变其语义。
    store.flush();
    const disk = readRuntimeOnDisk();
    assert.equal(disk.config.materialMinScore, 4.5, '阈值变更应持久化到磁盘');
    assert.ok(disk.materials.find((m) => m.sourceKey === '静夜思').likeCount >= 1, '点赞数应持久化');
    assert.ok(disk.events.some((e) => e.name === 'qa_test_event'), '埋点应落盘可查');
    assert.ok(disk.events.some((e) => e.name === 'ai_spec_validate_fail'), '规范失败日志应落盘可查');
    assert.ok(disk.auditLogs.some((l) => l.bizType === 'comment' && l.result === 'reject'), '审核日志应落盘可查');
  });

  await check('TC44 第八章埋点全链路事件齐全 + 公共字段存在', async () => {
    const names = eventNames();
    const required = [
      'material_recommend_hit', 'ai_generate_start', 'ai_generate_success',
      'ai_spec_validate_fail', 'audit_pass', 'audit_reject',
      'material_score_evict', 'like_click', 'score_submit', 'collect_click',
      'comment_submit', 'comment_blocked', 'admin_login_success', 'admin_login_fail',
      'admin_config_save', 'admin_topic_save', 'admin_topic_update',
      'admin_material_offline', 'admin_material_restore', 'qa_test_event'
    ];
    const missing = required.filter((n) => !names.has(n));
    assert.deepEqual(missing, [], `缺失埋点事件：${missing.join(', ')}`);
    for (const e of eventService.getEvents()) {
      for (const k of ['id', 'name', 'ts', 'anon_id', 'session_id', 'source', 'page', 'props']) {
        assert.ok(Object.prototype.hasOwnProperty.call(e, k), `事件 ${e.name} 缺字段 ${k}`);
      }
    }
  });

  /* ---------------------------------------------------------------- *
   * 第 10 组：前端能力静态核验（F-19 / F-33 / F-34 / F-35 / TTS）
   * ---------------------------------------------------------------- */
  group('10. 前端关键能力静态核验');

  await check('TC45 首页含 F-34 三入口与 F-33 今日卡标记', async () => {
    const api = fs.readFileSync(path.join(config.FRONTEND_DIR, 'js', 'api.js'), 'utf8');
    assert.ok(api.includes('隐私政策') && api.includes('未成年人保护'), 'footer 应有 privacy/未保入口');
    assert.ok(api.includes('审图号'), '应有地图合规署名');
    assert.ok(api.includes('/api/event'), '应有埋点上报封装');
    const index = fs.readFileSync(path.join(config.FRONTEND_DIR, 'index.html'), 'utf8');
    assert.ok(index.includes('今日钩子'), '应含 F-33 今日钩子卡');
  });

  await check('TC46 详情页含 OG / 最近浏览 / TTS / material_valid 埋点', async () => {
    const detail = fs.readFileSync(path.join(config.FRONTEND_DIR, 'material-detail.html'), 'utf8');
    assert.ok(detail.includes('og:title') && detail.includes('og:description'), '应有 OG meta');
    assert.ok(detail.includes('最近浏览'), '应含 F-35 最近浏览');
    const js = fs.readFileSync(path.join(config.FRONTEND_DIR, 'js', 'detail.js'), 'utf8');
    assert.ok(js.includes('speechSynthesis'), '应实现 TTS');
    assert.ok(js.includes('material_detail_view') && js.includes('material_valid'), '北极星埋点应带 material_valid');
  });

  /* ---------------------------------------------------------------- *
   * 第 11 组：关键词规范化与缓存别名键（低风险命中增强）
   * ---------------------------------------------------------------- */
  group('11. 缓存别名键与规范化命中');

  await check('TC47 buildCacheKeys：原始关键词与规范化关键词均进入缓存键', async () => {
    const keys = keywordKeys.buildCacheKeys(
      '介绍下霍去病',
      { event_name: '霍去病大破匈奴' },
      '霍去病大破匈奴'
    );
    assert.ok(Array.isArray(keys), '应返回数组');
    assert.ok(keys.includes('霍去病'), `应含规范化词「霍去病」，实际 ${JSON.stringify(keys)}`);
    assert.ok(keys.includes('介绍下霍去病'), `应含原始词「介绍下霍去病」，实际 ${JSON.stringify(keys)}`);
    assert.equal(new Set(keys).size, keys.length, '缓存键应去重');
    assert.ok(keys.length <= 12 && keys.every((k) => k.length <= 50), '键数量与长度应受控');
  });

  await check('TC48 recommendService.match：cacheKeys 别名表述命中测试素材', async () => {
    const testMaterial = Object.assign({}, materialByKey('静夜思'), {
      id: 'm_qa_cache_alias',
      sourceKey: 'QA缓存别名测试素材',
      title: 'QA缓存别名测试素材',
      content: 'QA 缓存别名命中测试正文',
      recommend: true,
      status: 1,
      isDelete: false,
      material_valid: true,
      cacheKeys: ['霍去病', '介绍下霍去病']
    });
    try {
      store.upsertMaterial(testMaterial);
      const hit = recommendService.match('介绍下霍去病');
      assert.ok(hit, '带 cacheKeys 的素材应被别名表述命中');
      assert.equal(hit.id, testMaterial.id, '应命中测试素材而非其他素材');
    } finally {
      store.data.materials = store.data.materials.filter((m) => m.id !== testMaterial.id);
      store.flush();
    }
  });

  await check('TC49 normalizeKeyword：询问后缀「是谁」被剥离', async () => {
    assert.equal(keywordKeys.normalizeKeyword('霍去病是谁'), '霍去病');
    assert.equal(keywordKeys.normalizeKeyword('  请介绍一下 霍去病 的故事  '), '霍去病');
  });

  /* ---------------------------------------------------------------- *
   * 收尾：统计 + 报告 + 还原 runtime.json
   * ---------------------------------------------------------------- */
  await app.close();
  restoreRuntime();

  const total = results.length;
  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = total - passed;
  const summary = {
    total, passed, failed,
    passRate: total ? `${((passed / total) * 100).toFixed(1)}%` : '0%',
    results
  };
  fs.writeFileSync(REPORT_PATH, JSON.stringify(summary, null, 2), 'utf8');

  console.log('\n================ QA 测试汇总 ================');
  console.log(`总用例：${total} | 通过：${passed} | 失败：${failed} | 通过率：${summary.passRate}`);
  if (failed > 0) {
    console.log('\n失败清单：');
    results.filter((r) => r.status === 'FAIL').forEach((r, i) => {
      console.log(`  ${i + 1}. [${r.group}] ${r.name}`);
      console.log(`     ${r.error}`);
    });
  }
  console.log(`\n报告文件：${REPORT_PATH}`);
  console.log(`运行态已还原：${ctx.restored ? '是' : '否'}`);

  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error('[QA] 测试脚本自身异常：', err && err.stack ? err.stack : err);
  restoreRuntime();
  process.exitCode = 2;
});
