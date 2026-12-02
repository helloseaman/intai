'use strict';

/**
 * Neon 数据导入工具（公司网 TLS 不稳场景专用）。
 *
 * 背景：公司网到 Neon 的 TLS 握手约 18s 且长连接易被 ECONNRESET，
 * 一次性发送整份 SQL 必然失败。本工具逐语句拆分、批量执行、断线重连重试。
 * 所有语句均幂等（IF NOT EXISTS / ON CONFLICT DO NOTHING / COMMENT ON 重复无害），
 * 故连接中断后重放安全。
 *
 * 用法：NEON_URL='postgresql://...' node tools/import-to-neon.js [SQL文件]
 * 连接串从环境变量读取（不落盘、不打印）。
 */

const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

/** 从 SQL 文本拆出可执行语句（以行尾分号为准；跳过 BEGIN/COMMIT 与纯注释）。 */
function splitStatements(sql) {
  const out = [];
  let buf = [];
  for (const line of sql.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('--')) continue;
    if (/^(BEGIN|COMMIT|ROLLBACK);?$/i.test(trimmed)) continue;
    buf.push(line);
    if (/;\s*$/.test(trimmed)) {
      const stmt = buf.join('\n').trim();
      if (stmt) out.push(stmt);
      buf = [];
    }
  }
  if (buf.length) out.push(buf.join('\n'));
  return out;
}

/** 建一个连接（超时与重试由调用方控制）。 */
async function connect(url) {
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 60000, statement_timeout: 120000 });
  await c.connect();
  return c;
}

/** 主流程：分批执行 + 断线重连 + 逐表对账。 */
async function main() {
  const file = process.argv[2] || path.join(__dirname, '..', 'db', 'km_demo_export.sql');
  const url = process.env.NEON_URL;
  if (!url) throw new Error('缺少 NEON_URL 环境变量');
  const statements = splitStatements(fs.readFileSync(file, 'utf8'));
  console.log('待执行语句数:', statements.length);

  let client = await connect(url);
  let done = 0;
  let retries = 0;
  const BATCH = 3; // 公司网 TLS 不稳（单次>15条易超时），小批量+重连保证幂等推进

  for (let i = 0; i < statements.length; i += BATCH) {
    const batch = statements.slice(i, i + BATCH);
    let success = false;
    for (let attempt = 0; attempt < 4 && !success; attempt++) {
      try {
        await client.query(batch.join('\n'));
        success = true;
      } catch (e) {
        const dead = /ECONNRESET|timeout|Connection terminated|socket hang/i.test(e.message);
        if (!dead && attempt === 0) throw e;
        try { await client.end(); } catch (_) {}
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        client = await connect(url);
        retries++;
        // 批处理整批重放：语句幂等，已成功的不产生重复
      }
    }
    if (!success) throw new Error('批次重试 4 次仍失败，起始语句索引 ' + i);
    done += batch.length;
    if (done % 60 < BATCH || done === statements.length) console.log('进度:', done + '/' + statements.length);
  }

  // 对账
  const expected = { admin: 1, app_config: 1, users: 0, topics: 4, materials: 11, map_points: 10, map_routes: 1, audit_logs: 11, events: 386, favorites: 1, likes: 0, ratings: 0, comments: 0, building_poi: 0, collect_item: 0 };
  let ok = true;
  for (const [t, n] of Object.entries(expected)) {
    const got = (await client.query('SELECT COUNT(*)::int n FROM km_demo.' + t)).rows[0].n;
    if (got !== n) { ok = false; console.log('对账不一致:', t, got, '期望', n); }
  }
  const audit = (await client.query('SELECT COUNT(*)::int n FROM km_demo.v_schema_comment_audit')).rows[0].n;
  console.log('重连次数:', retries);
  console.log('COMMENT 自检缺注列数:', audit, '(期望 0)');
  console.log('最终判定:', ok && audit === 0 ? 'PASS' : 'FAIL');
  await client.end();
}

main().catch((e) => { console.error('[import] 失败:', e.message.slice(0, 300)); process.exit(1); });
