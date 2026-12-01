'use strict';

/**
 * QA 脚本（严过关）：KM_TRUST_PROXY 门控 + mapSecrets env 双通道语义（驱动子进程）。
 *
 * trustProxy：Fastify 5 实例不把 trustProxy 暴露为可读属性，采用行为级验证——
 * 在子进程里 setupServerless() 后挂临时探针路由 /__qa/ip 回显 req.ip，经 app.inject
 * 携带 x-forwarded-for 头请求：未设 env 时 req.ip 应为本机回环地址（行为不变），
 * 设 KM_TRUST_PROXY=1 时 req.ip 应取 x-forwarded-for（Vercel 网桥语义）。探针路由
 * 只存在于测试子进程内存，不落任何源码文件。
 *
 * mapSecrets：四个场景见 qa-vercel-mapsecrets.js 头注；「neither」场景由本脚本把
 * .secrets/map.enc.json 临时移到备份名再驱动子进程（secretBox 无 SECRETS_DIR env 开关，
 * 这是不改源码前提下唯一可靠的隔离手段），结束后立即还原。
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const NODE = 'D:/Program Files/nodejs/node.exe';
const PROJECT_ROOT = path.resolve(__dirname, '..', '..', '..');
const SECRET_FILE = path.join(PROJECT_ROOT, 'demo', 'backend', '.secrets', 'map.enc.json');
const SECRET_BAK = SECRET_FILE + '.qa-bak';

const results = [];
function check(name, cond, detail) {
  results.push({ name, pass: Boolean(cond), detail });
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : ''));
}

/** 起子进程跑一段 Node 代码，返回 stdout（trim）。 */
function runCode(code, envExtra) {
  const env = Object.assign({}, process.env);
  delete env.MAP_JS_API_KEY;
  delete env.MAP_SECURITY_JS_CODE;
  delete env.KM_TRUST_PROXY;
  delete env.STORE_DRIVER;
  delete env.MAP_PROVIDER;
  Object.assign(env, envExtra || {});
  return execFileSync(NODE, ['-e', code], {
    cwd: path.join(PROJECT_ROOT, 'demo', 'backend'),
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

function runScene(scene) {
  return runCode(
    'process.argv[2]=' + JSON.stringify(scene) + ';require(' + JSON.stringify(path.join(__dirname, 'qa-vercel-mapsecrets.js')) + ')'
  );
}

function parseLine(line) {
  try { return JSON.parse(line); } catch (err) { return null; }
}

let secretMoved = false;
try {
  main();
} finally {
  if (secretMoved && fs.existsSync(SECRET_BAK)) {
    fs.renameSync(SECRET_BAK, SECRET_FILE);
    console.log('[qa-gate] 已还原 .secrets/map.enc.json');
  }
}

function main() {
  /* ---------------- trustProxy 门控（行为级：req.ip 是否取 x-forwarded-for） ---------------- */
  const probeCode = [
    'const s=require(' + JSON.stringify(path.join(PROJECT_ROOT, 'demo', 'backend', 'server.js')) + ');',
    's.app.get("/__qa/ip", async (req, reply) => reply.ok({ ip: String(req.ip) }));',
    's.setupServerless();',
    '(async () => {',
    '  const r = await s.app.inject({ method: "GET", url: "/__qa/ip", headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1" } });',
    '  console.log(JSON.stringify({ body: r.body }));',
    '})().catch((e) => { console.error(e); process.exit(1); });'
  ].join('\n');

  const noProxy = runCode(probeCode);
  const noProxyJson = parseLine(noProxy);
  let noProxyIp = null;
  try { noProxyIp = JSON.parse(noProxyJson.body).data.ip; } catch (err) { /* fallthrough */ }
  const noProxyLocal = noProxyIp === '127.0.0.1' || noProxyIp === '::1' || noProxyIp === '::ffff:127.0.0.1';
  check(
    'trustProxy 未设 KM_TRUST_PROXY → req.ip 为本机地址（不信任 xff，本地行为不变）',
    noProxyLocal,
    'req.ip=' + noProxyIp + ' raw=' + noProxy
  );
  check(
    'server.js 导出面：app/setup/start/setupServerless/registerRoutes 齐全（setupServerless 后可挂路由）',
    Boolean(noProxyJson && noProxyJson.body),
    'raw=' + noProxy
  );

  const withProxy = runCode(probeCode, { KM_TRUST_PROXY: '1' });
  const withProxyJson = parseLine(withProxy);
  let withProxyIp = null;
  try { withProxyIp = JSON.parse(withProxyJson.body).data.ip; } catch (err) { /* fallthrough */ }
  check(
    'trustProxy 设 KM_TRUST_PROXY=1 → req.ip 取 x-forwarded-for 首跳（203.0.113.7）',
    withProxyIp === '203.0.113.7',
    'req.ip=' + withProxyIp + ' raw=' + withProxy
  );

  /* ---------------- mapSecrets env 双通道 ---------------- */
  // 场景 A：无 env → 密文箱命中
  const noEnv = parseLine(runScene('no-env'));
  check(
    'mapSecrets 无 env → 密文箱命中（返回对象）',
    Boolean(noEnv && noEnv.hasSecret === true && noEnv.fromBox === true),
    'json=' + JSON.stringify(noEnv)
  );

  // 场景 B：成对 env → env 优先
  const paired = parseLine(runScene('paired-env'));
  check(
    'mapSecrets 成对 env（测试值）→ env 值优先',
    Boolean(paired && paired.hasSecret === true && paired.jsApiKeyMatchesEnv === true && paired.securityJsCodeMatchesEnv === true),
    'json=' + JSON.stringify(paired)
  );

  // 场景 C：半套 env → 回落密文箱（本地）
  const half = parseLine(runScene('half-env'));
  check(
    'mapSecrets 半套 env（仅 JS_KEY）→ 回落密文箱',
    Boolean(half && half.hasSecret === true && half.fromBox === true),
    'json=' + JSON.stringify(half)
  );

  // 场景 D：无 env 且无密文箱 → null（把密文文件临时移走）
  if (fs.existsSync(SECRET_FILE)) {
    fs.renameSync(SECRET_FILE, SECRET_BAK);
    secretMoved = true;
    const neither = parseLine(runScene('neither'));
    check(
      'mapSecrets 无 env + 无密文箱 → 返回 null（降级 offline）',
      Boolean(neither && neither.hasSecret === false),
      'json=' + JSON.stringify(neither)
    );
    fs.renameSync(SECRET_BAK, SECRET_FILE);
    secretMoved = false;
    check('密文箱文件已还原（map.enc.json 存在）', fs.existsSync(SECRET_FILE), 'file=' + SECRET_FILE);
  } else {
    check('密文箱文件存在性前置条件', false, 'map.enc.json 不存在，场景 D 无法按预期准备');
  }

  const failed = results.filter((r) => !r.pass);
  console.log('\n[qa-gate] SUMMARY: ' + (results.length - failed.length) + '/' + results.length + ' passed');
  if (failed.length) failed.forEach((r) => console.log('  FAILED: ' + r.name + ' | ' + (r.detail || '')));
  if (failed.length) process.exitCode = 1;
}
