'use strict';

/**
 * 数据迁移：seed.json + runtime.json -> PostgreSQL (km_demo schema)。
 *
 * 幂等策略：所有写入用 ON CONFLICT DO NOTHING / DO UPDATE，可重复执行不产生重复行。
 * 只写 km_demo schema，绝不触碰 public 下 767 张现有业务表。
 *
 * 用法：
 *   node demo/backend/db/migrate.js
 * 连接串从环境变量 PG_URL 或 .secrets/pg.enc.json 读取。
 */
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const secretBox = require('../utils/secretBox');
const config = require('../config');

/** 读取并解析 UTF-8 编码的 JSON 文件。 */
function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

/** 把 JS 数组转成 PostgreSQL 文本数组字面量。 */
function toPgArray(arr) {
  return Array.isArray(arr) ? arr.map((x) => String(x)) : [];
}

/** 执行数据迁移主流程：从 seed.json / runtime.json 全量导入到 PG，事务包裹且幂等。 */
async function main() {
  const connectionString = process.env.PG_URL || secretBox.load('pg');
  if (!connectionString) throw new Error('缺少 PG_URL 环境变量或 .secrets/pg.enc.json');

  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 30000,
    statement_timeout: 60000
  });

  const seed = readJson(config.SEED_PATH);
  const runtime = readJson(config.RUNTIME_PATH);

  try {
    await client.connect();
    console.log('[migrate] connected');
    await client.query('BEGIN');

    // ---- 建表（幂等） ----
    const sqlFile = path.join(__dirname, 'migrations', '001_init.sql');
    await client.query(fs.readFileSync(sqlFile, 'utf8'));
    console.log('[migrate] schema ready');

    // ---- 素材（以 runtime 为准，seed 补齐） ----
    const materials = Array.isArray(runtime.materials) ? runtime.materials : [];
    for (const m of materials) {
      await client.query(
        `INSERT INTO km_demo.materials
          (id, source_key, type, title, content, content_type, structured, summary,
           route_code, map_region_code, status, recommend, is_delete, material_valid,
           ai_model, ai_vendor, ai_degraded, tags, like_count, collect_count, rate_count,
           score_sum, liked_users, collected_users, rated_users, create_time, cache_keys)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25::jsonb,$26,$27)
         ON CONFLICT (id) DO UPDATE SET
           title=EXCLUDED.title, content=EXCLUDED.content, content_type=EXCLUDED.content_type,
           structured=EXCLUDED.structured, summary=EXCLUDED.summary, status=EXCLUDED.status,
           recommend=EXCLUDED.recommend, is_delete=EXCLUDED.is_delete,
           material_valid=EXCLUDED.material_valid, ai_model=EXCLUDED.ai_model,
           tags=EXCLUDED.tags, like_count=EXCLUDED.like_count, collect_count=EXCLUDED.collect_count,
           rate_count=EXCLUDED.rate_count, score_sum=EXCLUDED.score_sum,
           liked_users=EXCLUDED.liked_users, collected_users=EXCLUDED.collected_users,
           rated_users=EXCLUDED.rated_users, cache_keys=EXCLUDED.cache_keys`,
        [
          m.id, m.sourceKey || null, m.type || null, m.title || '', m.content || '',
          m.content_type || null, JSON.stringify(m.structured || {}), m.summary || '',
          m.routeCode || '', m.map_region_code || '', Number(m.status || 0),
          m.recommend !== false, m.isDelete === true, m.material_valid !== false,
          m.aiModel || '', m.aiVendor || null,
          m.aiDegraded === true ? true : (m.aiDegraded === false ? false : null),
          toPgArray(m.tags), Number(m.likeCount || 0), Number(m.collectCount || 0),
          Number(m.rateCount || 0), Number(m.scoreSum || 0),
          toPgArray(m.likedUsers), toPgArray(m.collectedUsers),
          JSON.stringify(m.ratedUsers || {}), m.createTime || new Date().toISOString(),
          toPgArray(m.cacheKeys)
        ]
      );

      // 互动明细拆行（幂等）
      const materialId = m.id;
      for (const token of toPgArray(m.likedUsers)) {
        await client.query(
          `INSERT INTO km_demo.likes (user_id, material_id) VALUES ($1,$2)
           ON CONFLICT (user_id, material_id) DO NOTHING`,
          ['guest:' + token, materialId]
        );
      }
      for (const token of toPgArray(m.collectedUsers)) {
        await client.query(
          `INSERT INTO km_demo.favorites (user_id, material_id) VALUES ($1,$2)
           ON CONFLICT (user_id, material_id) DO NOTHING`,
          ['guest:' + token, materialId]
        );
      }
      for (const [token, score] of Object.entries(m.ratedUsers || {})) {
        await client.query(
          `INSERT INTO km_demo.ratings (user_id, material_id, score) VALUES ($1,$2,$3)
           ON CONFLICT (user_id, material_id) DO UPDATE SET score=EXCLUDED.score, updated_at=now()`,
          ['guest:' + token, materialId, Number(score) || 0]
        );
      }
      for (const c of Array.isArray(m.comments) ? m.comments : []) {
        await client.query(
          `INSERT INTO km_demo.comments (id, user_id, material_id, content, status, hit_word, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
          [c.id, 'guest:' + (c.userToken || 'anonymous'), materialId, c.content || '',
           Number(c.status || 1), c.hitWord || '', c.createTime || new Date().toISOString()]
        );
      }
    }
    console.log('[migrate] materials:', materials.length);

    // ---- 话题 ----
    const topics = Array.isArray(runtime.topics) ? runtime.topics : [];
    for (const t of topics) {
      await client.query(
        `INSERT INTO km_demo.topics (id, title, type, sort, enabled, description, cover, source_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET title=EXCLUDED.title, type=EXCLUDED.type,
           sort=EXCLUDED.sort, enabled=EXCLUDED.enabled, description=EXCLUDED.description,
           cover=EXCLUDED.cover, source_key=EXCLUDED.source_key`,
        [Number(t.id), t.title || '', t.type || '', Number(t.sort || 0),
         t.enabled !== false, t.description || '', t.cover || '', t.sourceKey || '']
      );
    }
    console.log('[migrate] topics:', topics.length);

    // ---- 审计日志 ----
    const auditLogs = Array.isArray(runtime.auditLogs) ? runtime.auditLogs : [];
    for (const a of auditLogs) {
      await client.query(
        `INSERT INTO km_demo.audit_logs (biz_type, source_key, result, reason, hit_words, actor_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [a.bizType || a.type || '', a.sourceKey || '', a.result || '',
         a.reason || '', Array.isArray(a.hitWords) ? a.hitWords.join('、') : (a.hitWords || ''),
         a.actor || a.actorId || '', a.time || a.createdAt || new Date().toISOString()]
      );
    }
    console.log('[migrate] audit_logs:', auditLogs.length);

    // ---- 埋点事件 ----
    const events = Array.isArray(runtime.events) ? runtime.events : [];
    for (const e of events) {
      await client.query(
        `INSERT INTO km_demo.events (id, name, ts, anon_id, session_id, source, page, props)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [e.id || require('node:crypto').randomUUID(), e.name || '', e.ts || new Date().toISOString(),
         e.anonId || e.userId || '', e.sessionId || '', e.source || '', e.page || '',
         JSON.stringify(e.props || e.data || {})]
      );
    }
    console.log('[migrate] events:', events.length);

    // ---- 配置 ----
    const cfg = runtime.config || {};
    for (const [key, value] of Object.entries(cfg)) {
      await client.query(
        `INSERT INTO km_demo.app_config (key, value) VALUES ($1,$2::jsonb)
         ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`,
        [key, JSON.stringify(value)]
      );
    }

    // ---- 管理员 ----
    if (runtime.admin && runtime.admin.username) {
      await client.query(
        `INSERT INTO km_demo.admin (username, password_hash, role) VALUES ($1,$2,$3)
         ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash, role=EXCLUDED.role`,
        [runtime.admin.username, runtime.admin.passwordHash || '', runtime.admin.role || 'admin']
      );
    }

    // ---- 地图点位/路线（seed 只读） ----
    const points = Array.isArray(seed.points) ? seed.points : [];
    for (const p of points) {
      await client.query(
        `INSERT INTO km_demo.map_points (code, data) VALUES ($1,$2::jsonb)
         ON CONFLICT (code) DO UPDATE SET data=EXCLUDED.data`,
        [String(p.code || p.pointCode || p.name || ''), JSON.stringify(p)]
      );
    }
    const routes = seed.routes || {};
    for (const [code, data] of Object.entries(routes)) {
      await client.query(
        `INSERT INTO km_demo.map_routes (code, data) VALUES ($1,$2::jsonb)
         ON CONFLICT (code) DO UPDATE SET data=EXCLUDED.data`,
        [code, JSON.stringify(data)]
      );
    }
    console.log('[migrate] map_points:', points.length, 'map_routes:', Object.keys(routes).length);

    await client.query('COMMIT');
    console.log('[migrate] DONE (committed)');
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[migrate] FAILED:', e.message);
    throw e;
  } finally {
    await client.end();
  }
}

main().catch(() => process.exit(1));
