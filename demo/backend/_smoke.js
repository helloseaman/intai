'use strict';
/* 临时冒烟测试：用 app.inject 走完整闭环，不占端口。测试后由主进程清理。 */
const { app, setup } = require('./server');
const http = require('http');

/** 发起一次 HTTP 请求并返回解析后的响应体，用于冒烟测试。 */
async function call(method, url, payload) {
  const opts = { method, url };
  if (payload !== undefined) { opts.payload = JSON.stringify(payload); opts.headers = { 'Content-Type': 'application/json' }; }
  const r = await app.inject(opts);
  let body;
  try { body = JSON.parse(r.body); } catch (e) { body = r.body; }
  return { status: r.statusCode, body };
}

/** 按标签打印一行冒烟测试结果。 */
function line(tag, obj) {
  console.log(tag, JSON.stringify(obj).slice(0, 500));
}

(async () => {
  setup();
  await app.ready();

  // 1. 地图数据
  const map = await call('GET', '/api/map/points');
  line('MAP', { status: map.status, code: map.body.code, points: map.body.data && map.body.data.points && map.body.data.points.length, attribution: !!(map.body.data && map.body.data.attribution) });

  // 2. 关键词提问（命中 seed 快照：长征）
  const q = await call('POST', '/api/material/query', { keyword: '长征', userToken: 'smoke-u1', sessionId: 'smoke-s1' });
  line('QUERY', { status: q.status, code: q.body.code, fromPool: q.body.data && q.body.data.fromPool, title: q.body.data && q.body.data.material && q.body.data.material.title, valid: q.body.data && q.body.data.material && q.body.data.material.material_valid });

  // 3. 点位查询
  const pt = await call('GET', '/api/material/point/xian?userToken=smoke-u1&sessionId=smoke-s1');
  line('POINT', { status: pt.status, code: pt.body.code, province: pt.body.data && pt.body.data.province, region: pt.body.data && pt.body.data.map_region_code, title: pt.body.data && pt.body.data.material && pt.body.data.material.title });

  // 4. AI 生成新素材（未命中 seed）
  const gen = await call('POST', '/api/material/query', { keyword: '明朝', userToken: 'smoke-u1', sessionId: 'smoke-s1' });
  line('GEN', { status: gen.status, code: gen.body.code, fromPool: gen.body.data && gen.body.data.fromPool, title: gen.body.data && gen.body.data.material && gen.body.data.material.title, valid: gen.body.data && gen.body.data.material && gen.body.data.material.material_valid });

  // 5. 规范校验失败钩子
  const sf = await call('POST', '/api/material/query', { keyword: '__spec_fail__', userToken: 'smoke-u1', sessionId: 'smoke-s1' });
  line('SPEC_FAIL', { status: sf.status, code: sf.body.code, fallback: sf.body.data && sf.body.data.fallback, hasMaterial: !!(sf.body.data && sf.body.data.material) });

  // 6. 管理员登录
  const login = await call('POST', '/api/admin/login', { username: 'admin', password: 'admin123' });
  line('LOGIN', { status: login.status, code: login.body.code, hasToken: !!(login.body.data && login.body.data.token) });
  const token = login.body.data && login.body.data.token;

  // 7. 后台素材列表（带鉴权）
  const mats = await call('GET', '/api/admin/materials?page=1&pageSize=10', undefined);
  line('ADMIN_NOAUTH', { status: mats.status, code: mats.body.code });
  const mats2 = await app.inject({ method: 'GET', url: '/api/admin/materials?page=1&pageSize=10', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } });
  const mb = JSON.parse(mats2.body);
  line('ADMIN_AUTH', { status: mats2.statusCode, code: mb.code, total: mb.data && mb.data.total });

  // 8. 评论敏感词拦截
  const cmt = await call('POST', '/api/material/' + (q.body.data && q.body.data.material && q.body.data.material.id) + '/comment', { userToken: 'smoke-u1', content: '这是一个测试评论' });
  line('COMMENT', { status: cmt.status, code: cmt.body.code });

  // 9. 埋点上报
  const ev = await call('POST', '/api/event', { name: 'smoke_test', props: { a: 1 }, anonId: 'smoke-u1', sessionId: 'smoke-s1', source: 'smoke', page: 'index' });
  line('EVENT', { status: ev.status, code: ev.body.code, ok: ev.body.data && ev.body.data.ok });

  await app.close();
  process.exit(0);
})().catch(e => { console.error('SMOKE_ERR', e && e.stack ? e.stack : e); process.exit(1); });
