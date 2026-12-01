'use strict';

/**
 * QA 受控写路径探针（严过关）：json 驱动 serverless 写行为验证。
 *
 * 目的：在真实素材 ID 上发一次 POST like，验证：
 *   1) 写路径响应语义（200 或 50001 都可接受——serverless 只读 FS 边界，设计文档已声明）；
 *   2) 写路径不会让进程崩溃、不产生定时器自动写盘。
 * 隔离：写前把 runtime.json 全量备份到内存，测试结束后立即原样还原（字节级），
 *       保证不污染 8080 服务正在使用的共享演示数据。
 * 退出：与 e2e 脚本一致——close 后留 4s 自然退出窗口证明无残留定时器。
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..', '..');
const RUNTIME_PATH = path.join(PROJECT_ROOT, 'demo', 'data', 'runtime.json');
const handler = require(path.join(PROJECT_ROOT, 'api', 'index.js'));

const results = [];

function check(name, cond, detail) {
  results.push({ name, pass: Boolean(cond), detail });
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : ''));
}

const server = http.createServer((req, res) => {
  Promise.resolve(handler(req, res)).catch((err) => {
    console.error('[qa-write] handler rejected:', err && err.message);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('qa-write error');
  });
});

function hit(method, url, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: server.address().port, method, path: url },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', reject);
    if (body) {
      req.setHeader('Content-Type', 'application/json');
      req.write(body);
    }
    req.end();
  });
}

async function main() {
  const rt = JSON.parse(fs.readFileSync(RUNTIME_PATH, 'utf8'));
  const target = rt.materials.find((m) => m.status === 1 && !m.isDelete) || rt.materials[0];
  console.log('[qa-write] target material: ' + target.id + ' (' + target.title + ')');

  const backup = fs.readFileSync(RUNTIME_PATH); // 字节级备份

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  console.log('[qa-write] relay listening on 127.0.0.1:' + server.address().port);

  // 写路径：POST like（响应 200 成功 / 500 包装 50001 都属可接受语义）
  const like = await hit('POST', '/api/material/' + target.id + '/like', JSON.stringify({ userToken: 'qa-write-probe' }));
  const likeJson = (() => { try { return JSON.parse(like.body); } catch (err) { return null; } })();
  const acceptable = like.status === 200 || (like.status === 500 && likeJson && likeJson.code === 50001);
  check(
    '写路径 POST /like 响应语义（200 成功 或 500/50001 只读 FS 失败包装）',
    acceptable,
    'status=' + like.status + ' body=' + like.body.slice(0, 160)
  );
  console.log(
    '[qa-write] 语义注记：本机 FS 可写，实际结果=' + (like.status === 200 ? '200 成功（写盘成功）' : like.status + '（写失败被错误包装兜住）') +
    '；Vercel 只读 FS 上预期走 50001 包装分支，均符合设计边界'
  );

  // 写后落盘核查：like 成功时 store 会同步 flush，runtime mtime 应变化且 likedUsers 含探针 token
  const rtAfter = JSON.parse(fs.readFileSync(RUNTIME_PATH, 'utf8'));
  const mAfter = rtAfter.materials.find((m) => m.id === target.id);
  const written = Array.isArray(mAfter.likedUsers) && mAfter.likedUsers.indexOf('qa-write-probe') >= 0;
  check(
    '写路径生效核验：likedUsers 含探针 userToken（本机可写 FS 下）',
    Boolean(written),
    'likeCount=' + (mAfter.likeCount || 0) + ' likedUsers.length=' + (mAfter.likedUsers || []).length
  );

  // 还原共享演示数据（字节级）
  fs.writeFileSync(RUNTIME_PATH, backup);
  const restored = fs.readFileSync(RUNTIME_PATH).equals(backup);
  check('隔离还原：runtime.json 已字节级还原', restored, 'bytes=' + backup.length);

  const failed = results.filter((r) => !r.pass);
  console.log('\n[qa-write] SUMMARY: ' + (results.length - failed.length) + '/' + results.length + ' passed');
  if (failed.length) failed.forEach((r) => console.log('  FAILED: ' + r.name + ' | ' + (r.detail || '')));

  server.close();
  console.log('[qa-write] relay closed; waiting for natural process exit (max 4s)...');
  const t = setTimeout(() => {
    console.error('[qa-write] FAIL: process did NOT exit naturally within 4s — leftover handle detected');
    const h = process._getActiveHandles ? process._getActiveHandles().map((x) => x && x.constructor && x.constructor.name) : [];
    console.error('[qa-write] active handles: ' + JSON.stringify(h));
    process.exitCode = 3;
  }, 4000);
  t.unref();
}

main().catch((err) => {
  console.error('[qa-write] fatal:', err);
  process.exitCode = 1;
});
