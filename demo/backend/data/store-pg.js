'use strict';

/**
 * PostgreSQL 存储驱动（km_demo schema）。
 *
 * 契约与 store-json.js 同名，但读写为 async（PG 网络 IO）。
 * P0 阶段默认不启用（STORE_DRIVER=json）；P1 切流时 services/routes 需逐处 await。
 *
 * 所有 SQL 均带 km_demo. 显式前缀，绝不触碰 public 下 767 张现有业务表。
 * 连接串来自 PG_URL 环境变量或 .secrets/pg.enc.json（AES-256-GCM 密文）。
 */
const { Pool } = require('pg');
const fs = require('node:fs');
const config = require('../config');
const common = require('../utils/common');
const secretBox = require('../utils/secretBox');

const SCHEMA = 'km_demo';
let pool = null;

/** 获取（懒创建）PostgreSQL 连接池，连接串从密文保险箱或环境变量读取。 */
function getPool() {
  if (pool) return pool;
  const connectionString = process.env.PG_URL || secretBox.load('pg');
  if (!connectionString) {
    throw new Error('[store-pg] 缺少 PG_URL 或 .secrets/pg.enc.json');
  }
  pool = new Pool({
    connectionString,
    max: Number(process.env.PG_POOL_MAX || 5),
    connectionTimeoutMillis: 30000,
    idleTimeoutMillis: 30000,
    statement_timeout: 20000
  });
  pool.on('error', (err) => {
    // 空闲连接错误不应导致进程崩溃，但必须可见
    console.error('[store-pg] idle client error:', err && err.message);
  });
  return pool;
}

/** 把 DB 行还原为与 json 驱动同构的素材对象。 */
function rowToMaterial(row) {
  if (!row) return null;
  return {
    id: row.id,
    sourceKey: row.source_key || '',
    type: row.type || '',
    title: row.title,
    content: row.content || '',
    content_type: row.content_type || 'history_event',
    structured: row.structured || {},
    cacheKeys: Array.isArray(row.cache_keys) ? row.cache_keys : [],
    summary: row.summary || '',
    routeCode: row.route_code || '',
    map_region_code: row.map_region_code || '',
    status: Number(row.status),
    recommend: Boolean(row.recommend),
    isDelete: Boolean(row.is_delete),
    material_valid: row.material_valid !== false,
    aiModel: row.ai_model || '',
    aiVendor: row.ai_vendor || undefined,
    aiDegraded: row.ai_degraded == null ? undefined : Boolean(row.ai_degraded),
    tags: row.tags || [],
    likeCount: Number(row.like_count),
    collectCount: Number(row.collect_count),
    rateCount: Number(row.rate_count),
    scoreSum: Number(row.score_sum),
    likedUsers: row.liked_users || [],
    collectedUsers: row.collected_users || [],
    ratedUsers: row.rated_users || {},
    comments: [], // 评论在独立表，按需由 comments() 加载
    createTime: row.create_time ? new Date(row.create_time).toISOString() : ''
  };
}

/** 把 DB 行还原为话题对象。 */
function rowToTopic(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    title: row.title,
    type: row.type || '',
    sort: Number(row.sort),
    enabled: Boolean(row.enabled),
    description: row.description || '',
    cover: row.cover || '',
    sourceKey: row.source_key || ''
  };
}

const storePg = {
  driver: 'pg',
  seed: null,

  /* ---------------------------- 生命周期 ---------------------------- */
  async init() {
    this.seed = common.readJson(config.SEED_PATH);
    if (!this.seed) throw new Error('[store-pg] seed.json 读取失败');
    const p = getPool();
    const r = await p.query('SELECT 1 AS ok');
    if (!r.rows[0] || r.rows[0].ok !== 1) throw new Error('[store-pg] 连通性检查失败');
    return this;
  },

  async close() {
    if (pool) {
      await pool.end();
      pool = null;
    }
  },

  getPool,

  startFlushTimer() {
    // PG 为即时写，无需 flush 定时器；保留空实现以对齐契约。
  },

  flush() {
    // PG 写即落库，保留空实现以对齐契约。
  },

  /* ------------------------------ seed ------------------------------ */
  getSeed() {
    return this.seed;
  },

  /* ---------------------------- materials ---------------------------- */
  async getMaterials(filter) {
    const f = filter || {};
    const where = [];
    const args = [];
    const add = (sql, val) => { args.push(val); where.push(sql.replace('?', '$' + args.length)); };

    if (f.admin !== true) {
      where.push('is_delete = FALSE AND status = 1');
    }
    if (f.status !== undefined && f.status !== null && f.status !== '') {
      add('status = ?', Number(f.status));
    }
    if (f.type) add('type = ?', f.type);
    if (f.contentType) add('content_type = ?', f.contentType);
    if (f.recommend !== undefined && f.recommend !== null && f.recommend !== '') {
      const want = f.recommend === true || f.recommend === 1 || f.recommend === '1' || f.recommend === 'true';
      where.push('recommend = ' + (want ? 'TRUE' : 'FALSE'));
    }
    if (f.start) {
      const d = new Date(f.start);
      if (!Number.isNaN(d.getTime())) add('create_time >= ?', d.toISOString());
    }
    if (f.end) {
      const d = new Date(f.end);
      if (!Number.isNaN(d.getTime())) add('create_time <= ?', d.toISOString());
    }

    const sql = 'SELECT * FROM ' + SCHEMA + '.materials' +
      (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY create_time DESC';
    const r = await getPool().query(sql, args);
    return r.rows.map(rowToMaterial);
  },

  async getMaterialByKey(key) {
    const k = String(key || '').trim();
    if (!k) return null;
    const r = await getPool().query(
      'SELECT * FROM ' + SCHEMA + '.materials WHERE is_delete=FALSE AND status=1 ' +
      'AND (source_key=$1 OR title LIKE $2) LIMIT 1',
      [k, '%' + k + '%']
    );
    return rowToMaterial(r.rows[0]);
  },

  async getMaterialById(id) {
    const r = await getPool().query('SELECT * FROM ' + SCHEMA + '.materials WHERE id=$1', [String(id || '')]);
    return rowToMaterial(r.rows[0]);
  },

  async upsertMaterial(m) {
    const sql = `INSERT INTO ${SCHEMA}.materials
      (id, source_key, type, title, content, content_type, structured, summary, route_code,
       map_region_code, status, recommend, is_delete, material_valid, ai_model, ai_vendor,
       ai_degraded, tags, like_count, collect_count, rate_count, score_sum, liked_users,
       collected_users, rated_users, create_time, cache_keys)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25::jsonb,$26,$27)
     ON CONFLICT (id) DO UPDATE SET
       title=EXCLUDED.title, content=EXCLUDED.content, content_type=EXCLUDED.content_type,
       structured=EXCLUDED.structured, summary=EXCLUDED.summary, status=EXCLUDED.status,
       recommend=EXCLUDED.recommend, is_delete=EXCLUDED.is_delete,
       material_valid=EXCLUDED.material_valid, ai_model=EXCLUDED.ai_model,
       ai_vendor=EXCLUDED.ai_vendor, ai_degraded=EXCLUDED.ai_degraded, tags=EXCLUDED.tags,
       like_count=EXCLUDED.like_count, collect_count=EXCLUDED.collect_count,
       rate_count=EXCLUDED.rate_count, score_sum=EXCLUDED.score_sum,
       liked_users=EXCLUDED.liked_users, collected_users=EXCLUDED.collected_users,
       rated_users=EXCLUDED.rated_users, cache_keys=EXCLUDED.cache_keys`;
    await getPool().query(sql, [
      m.id, m.sourceKey || null, m.type || null, m.title || '', m.content || '',
      m.content_type || 'history_event', JSON.stringify(m.structured || {}), m.summary || '',
      m.routeCode || '', m.map_region_code || '', Number(m.status || 0),
      m.recommend !== false, m.isDelete === true, m.material_valid !== false,
      m.aiModel || '', m.aiVendor || null,
      m.aiDegraded == null ? null : Boolean(m.aiDegraded),
      m.tags || [], Number(m.likeCount || 0), Number(m.collectCount || 0),
      Number(m.rateCount || 0), Number(m.scoreSum || 0),
      m.likedUsers || [], m.collectedUsers || [], JSON.stringify(m.ratedUsers || {}),
      m.createTime || new Date().toISOString(),
      Array.isArray(m.cacheKeys) ? m.cacheKeys.map((k) => String(k)) : []
    ]);
    return m;
  },

  /* ----------------------------- topics ------------------------------ */
  async getTopics(type) {
    const sql = 'SELECT * FROM ' + SCHEMA + '.topics' + (type ? ' WHERE type=$1' : '') + ' ORDER BY sort ASC';
    const r = await getPool().query(sql, type ? [type] : []);
    return r.rows.map(rowToTopic);
  },

  async getAllTopics() {
    return this.getTopics();
  },

  async addTopic(topic) {
    const p = getPool();
    const max = await p.query('SELECT COALESCE(MAX(id),0)::int AS m FROM ' + SCHEMA + '.topics');
    const id = Number(topic.id) || (max.rows[0].m + 1);
    await p.query(
      `INSERT INTO ${SCHEMA}.topics (id,title,type,sort,enabled,description,cover,source_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET title=EXCLUDED.title, type=EXCLUDED.type, sort=EXCLUDED.sort,
         enabled=EXCLUDED.enabled, description=EXCLUDED.description, cover=EXCLUDED.cover,
         source_key=EXCLUDED.source_key`,
      [id, topic.title || '', topic.type || '', Number(topic.sort || 0),
       topic.enabled !== false, topic.description || '', topic.cover || '', topic.sourceKey || '']
    );
    return Object.assign({}, topic, { id });
  },

  async updateTopic(id, patch) {
    const p = getPool();
    const cur = await p.query('SELECT * FROM ' + SCHEMA + '.topics WHERE id=$1', [Number(id)]);
    if (!cur.rows[0]) return null;
    const merged = Object.assign(rowToTopic(cur.rows[0]), patch, { id: Number(id) });
    await p.query(
      `UPDATE ${SCHEMA}.topics SET title=$2,type=$3,sort=$4,enabled=$5,description=$6,cover=$7,source_key=$8
       WHERE id=$1`,
      [Number(id), merged.title, merged.type, merged.sort, merged.enabled,
       merged.description, merged.cover, merged.sourceKey]
    );
    return merged;
  },

  async removeTopic(id) {
    const r = await getPool().query('DELETE FROM ' + SCHEMA + '.topics WHERE id=$1', [Number(id)]);
    return r.rowCount > 0;
  },

  async sortTopics(ids) {
    const p = getPool();
    const ordered = Array.isArray(ids) ? ids.map(String) : [];
    for (let i = 0; i < ordered.length; i++) {
      await p.query('UPDATE ' + SCHEMA + '.topics SET sort=$2 WHERE id=$1', [Number(ordered[i]), i + 1]);
    }
  },

  /* --------------------------- audit logs ---------------------------- */
  async addAuditLog(log) {
    const id = log.id || common.randomId('a');
    const time = log.time || common.nowISO();
    const hit = Array.isArray(log.hitWords) ? log.hitWords.join('、') : (log.hitWords || '');
    await getPool().query(
      `INSERT INTO ${SCHEMA}.audit_logs
        (id,biz_type,source_key,result,reason,hit_words,actor_id,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO NOTHING`,
      [id, log.bizType || log.type || '', log.sourceKey || '', log.result || '',
       log.reason || '', hit, log.actor || log.actorId || '', time]
    );
    return Object.assign({}, log, { id, time });
  },

  async getAuditLogs() {
    const r = await getPool().query('SELECT * FROM ' + SCHEMA + '.audit_logs ORDER BY created_at DESC');
    return r.rows.map((row) => ({
      id: row.id,
      bizType: row.biz_type,
      type: row.biz_type,
      sourceKey: row.source_key,
      result: row.result,
      reason: row.reason,
      hitWords: row.hit_words ? String(row.hit_words).split('、') : [],
      actor: row.actor_id,
      actorId: row.actor_id,
      time: row.created_at ? new Date(row.created_at).toISOString() : ''
    }));
  },

  /* ----------------------------- events ------------------------------ */
  async appendEvent(event) {
    await getPool().query(
      `INSERT INTO ${SCHEMA}.events (id,name,ts,anon_id,session_id,source,page,props,trace_id,span_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10) ON CONFLICT (id) DO NOTHING`,
      [event.id || common.randomId('e'), event.name || '', event.ts || new Date().toISOString(),
       event.anonId || '', event.sessionId || '', event.source || '', event.page || '',
       JSON.stringify(event.props || {}), event.trace_id || '', event.span_id || '']
    );
  },

  async getEvents(filter) {
    const f = filter || {};
    const where = [];
    const args = [];
    if (f.name) { args.push(f.name); where.push('name=$' + args.length); }
    if (f.since) {
      const d = new Date(f.since);
      if (!Number.isNaN(d.getTime())) { args.push(d.toISOString()); where.push('ts >= $' + args.length); }
    }
    const sql = 'SELECT * FROM ' + SCHEMA + '.events' +
      (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY ts DESC LIMIT 5000';
    const r = await getPool().query(sql, args);
    return r.rows.map((row) => ({
      id: row.id, name: row.name, ts: row.ts ? new Date(row.ts).toISOString() : '',
      anonId: row.anon_id, sessionId: row.session_id, source: row.source, page: row.page,
      trace_id: row.trace_id || '', span_id: row.span_id || '',
      props: row.props || {}
    }));
  },

  /* ------------------------ config / admin --------------------------- */
  async getConfig() {
    const r = await getPool().query('SELECT key, value FROM ' + SCHEMA + '.app_config');
    const out = {};
    r.rows.forEach((row) => { out[row.key] = row.value; });
    if (out.materialMinScore === undefined) out.materialMinScore = config.MATERIAL_MIN_SCORE_DEFAULT;
    return out;
  },

  async setConfig(key, value) {
    await getPool().query(
      `INSERT INTO ${SCHEMA}.app_config (key,value) VALUES ($1,$2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`,
      [key, JSON.stringify(value)]
    );
  },

  async getAdmin() {
    const r = await getPool().query('SELECT username, password_hash, role FROM ' + SCHEMA + '.admin LIMIT 1');
    const row = r.rows[0];
    if (!row) return null;
    return { username: row.username, passwordHash: row.password_hash, role: row.role };
  },

  async setAdmin(admin) {
    await getPool().query(
      `INSERT INTO ${SCHEMA}.admin (username,password_hash,role) VALUES ($1,$2,$3)
       ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash, role=EXCLUDED.role`,
      [admin.username, admin.passwordHash || '', admin.role || 'admin']
    );
  },

  /* -------------------------- building_poi（地图轨） -------------------------- */

  /** 读取可展示楼栋 POI（审核通过且启用），保留 provider_coord 原值供按 provider 选用。 */
  async getBuildings() {
    const r = await getPool().query(
      `SELECT id,poi_id,adcode,name,category,geometry,centroid_lng,centroid_lat,
              floor_count,height_m,precision_m,material_id,coord_system,provider_coord
         FROM ${SCHEMA}.building_poi
        WHERE audit_status=1 AND enabled=TRUE ORDER BY name`
    );
    return r.rows.map((row) => ({
      id: row.id,
      poiId: row.poi_id || '',
      adcode: row.adcode || '',
      name: row.name || '',
      category: row.category || '',
      geometry: row.geometry || {},
      centroidLng: Number(row.centroid_lng),
      centroidLat: Number(row.centroid_lat),
      floorCount: row.floor_count == null ? null : Number(row.floor_count),
      heightM: row.height_m == null ? null : Number(row.height_m),
      precisionM: Number(row.precision_m || 1),
      materialId: row.material_id || '',
      coordSystem: row.coord_system || 'WGS84',
      providerCoord: row.provider_coord || {}
    }));
  },

  /** 写入/更新楼栋 POI：源坐标口径 WGS84，provider_coord 由镜像层用 geoCoord 预计算后传入。 */
  async upsertBuildings(list) {
    const p = getPool();
    for (const b of (Array.isArray(list) ? list : [])) {
      await p.query(
        `INSERT INTO ${SCHEMA}.building_poi
          (id,poi_id,adcode,name,category,geometry,centroid_lng,centroid_lat,
           floor_count,height_m,precision_m,material_id,coord_system,provider_coord,
           audit_status,enabled,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,now())
         ON CONFLICT (id) DO UPDATE SET
           poi_id=EXCLUDED.poi_id, adcode=EXCLUDED.adcode, name=EXCLUDED.name,
           category=EXCLUDED.category, geometry=EXCLUDED.geometry,
           centroid_lng=EXCLUDED.centroid_lng, centroid_lat=EXCLUDED.centroid_lat,
           floor_count=EXCLUDED.floor_count, height_m=EXCLUDED.height_m,
           precision_m=EXCLUDED.precision_m, material_id=EXCLUDED.material_id,
           coord_system=EXCLUDED.coord_system, provider_coord=EXCLUDED.provider_coord,
           audit_status=EXCLUDED.audit_status, enabled=EXCLUDED.enabled, updated_at=now()`,
        [b.id, b.poiId || '', b.adcode || '', b.name || '', b.category || '',
         JSON.stringify(b.geometry || {}), b.centroidLng, b.centroidLat,
         b.floorCount == null ? null : b.floorCount, b.heightM == null ? null : b.heightM,
         b.precisionM == null ? 1 : b.precisionM, b.materialId || '',
         b.coordSystem || 'WGS84', JSON.stringify(b.providerCoord || {}),
         b.auditStatus == null ? 1 : b.auditStatus, b.enabled !== false]
      );
    }
    return (Array.isArray(list) ? list : []).length;
  },

  /* -------------------------- collect_item（采集一期） -------------------------- */

  /** DB 行还原为采集条目对象（驼峰字段，与 json 驱动同构）。 */
  rowToCollectItem(row) {
    if (!row) return null;
    const snap = row.interaction_snapshot || {};
    return {
      id: row.id,
      platform: row.platform || '',
      platformItemId: row.platform_item_id || '',
      title: row.title || '',
      summary: row.summary || '',
      sourceUrl: row.source_url || '',
      coverUrl: row.cover_url || '',
      author: row.author || '',
      licenseType: row.license_type || '',
      authorizationStatus: row.authorization_status || '',
      interactionSnapshot: snap,
      contentHash: row.content_hash || '',
      summaryHash: row.summary_hash || '',
      simhash: row.simhash || '',
      nearDuplicate: Boolean(row.near_duplicate),
      sourceKey: row.source_key || '',
      cacheKeys: Array.isArray(row.cache_keys) ? row.cache_keys : [],
      routeCode: row.route_code || '',
      contentLanding: row.content_landing || 'link_only',
      auditStatus: Number(row.audit_status),
      materialValid: row.material_valid !== false,
      materialId: row.material_id || '',
      nextRetryAt: row.next_retry_at ? new Date(row.next_retry_at).toISOString() : '',
      attempt: Number(row.attempt || 0),
      dead: Boolean(row.dead),
      takedownStatus: Number(row.takedown_status || 0),
      takedownAt: row.takedown_at ? new Date(row.takedown_at).toISOString() : '',
      takedownReason: row.takedown_reason || '',
      crawlTime: row.crawl_time ? new Date(row.crawl_time).toISOString() : ''
    };
  },

  /** 读取未下架采集条目（C 端展示门禁由 service 层再过滤）。 */
  async getCollectItems() {
    const r = await getPool().query(
      `SELECT * FROM ${SCHEMA}.collect_item WHERE takedown_status=0 ORDER BY crawl_time DESC`
    );
    return r.rows.map((row) => this.rowToCollectItem(row));
  },

  /** 按平台+平台作品 ID 精确查找（唯一键冲突判定）。 */
  async findCollectItem(platform, platformItemId) {
    const r = await getPool().query(
      `SELECT * FROM ${SCHEMA}.collect_item WHERE platform=$1 AND platform_item_id=$2 LIMIT 1`,
      [String(platform || ''), String(platformItemId || '')]
    );
    return this.rowToCollectItem(r.rows[0]);
  },

  /** 幂等写入采集条目：先查唯一键，存在则更新，不存在则插入。 */
  async upsertCollectItem(item) {
    const p = getPool();
    const key = [String(item.platform || ''), String(item.platformItemId || '')];
    const existing = await this.findCollectItem(key[0], key[1]);
    const params = [
      key[0], key[1], item.title || '', item.summary || '', item.sourceUrl || '',
      item.coverUrl || '', item.author || '', item.licenseType || '',
      item.authorizationStatus || '', JSON.stringify(item.interactionSnapshot || {}),
      item.contentHash || '', item.summaryHash || '', item.simhash || '',
      Boolean(item.nearDuplicate), item.sourceKey || '',
      Array.isArray(item.cacheKeys) ? item.cacheKeys : [], item.routeCode || '',
      item.contentLanding || 'link_only', item.auditStatus == null ? 0 : item.auditStatus,
      item.materialValid !== false, item.materialId || '',
      item.nextRetryAt || null, Number(item.attempt || 0), Boolean(item.dead),
      item.crawlTime || new Date().toISOString()
    ];
    if (existing) {
      await p.query(
        `UPDATE ${SCHEMA}.collect_item SET
          title=$4, summary=$5, source_url=$6, cover_url=$7, author=$8,
          license_type=$9, authorization_status=$10, interaction_snapshot=$11::jsonb,
          content_hash=$12, summary_hash=$13, simhash=$14, near_duplicate=$15,
          source_key=$16, cache_keys=$17::jsonb, route_code=$18, content_landing=$19,
          audit_status=$20, material_valid=$21, material_id=$22,
          next_retry_at=$23, attempt=$24, dead=$25, crawl_time=$26
         WHERE id=$1`,
        [existing.id].concat(params)
      );
      return Object.assign({}, item, { id: existing.id });
    }
    await p.query(
      `INSERT INTO ${SCHEMA}.collect_item
        (id,platform,platform_item_id,title,summary,source_url,cover_url,author,
         license_type,authorization_status,interaction_snapshot,content_hash,summary_hash,
         simhash,near_duplicate,source_key,cache_keys,route_code,content_landing,
         audit_status,material_valid,material_id,next_retry_at,attempt,dead,crawl_time)
       VALUES ($26,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,
               $16::jsonb,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
      [item.id || common.randomId('c')].concat(params)
    );
    return item;
  },

  /** 软删除采集条目（下架联动入口）。 */
  async takedownCollectItem(key, reason) {
    let where = 'platform=$1 AND platform_item_id=$2';
    let args = [String(key.platform || ''), String(key.platformItemId || '')];
    if (!key.platform && key.materialId) {
      where = 'material_id=$1';
      args = [String(key.materialId)];
    }
    const r = await getPool().query(
      `UPDATE ${SCHEMA}.collect_item SET takedown_status=1, takedown_at=now(), takedown_reason=$3
        WHERE ${where} AND takedown_status=0`,
      args.concat([String(reason || '版权/合规下架')])
    );
    return r.rowCount > 0;
  }
};

module.exports = storePg;
