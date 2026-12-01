'use strict';

/**
 * PostgreSQL 主库镜像驱动（切流版）。
 *
 * 设计：PG 为权威数据源；启动 async 全量装载到内存镜像，对外暴露与 store-json.js
 * 完全一致的同步 API，业务层/services 的 54 处同步调用零改动、QA 契约零回归。
 * 写操作：先同步更新内存镜像（保证请求即时读到最新值），再排入串行写队列异步写穿 PG；
 * 队列串行化避免并发写覆盖，写失败记录错误日志并保留内存值，可重试或重启重载恢复。
 *
 * 所有 SQL 委托给 store-pg.js（km_demo schema，显式前缀，绝不触碰 public）。
 */
const config = require('../config');
const pgStore = require('./store-pg');
const common = require('../utils/common');
const geoCoord = require('../utils/geoCoord');

/** 内存镜像 + 串行写队列。 */
const mirror = {
  driver: 'pg-mirror',
  seed: null,
  data: null,
  _writeQueue: Promise.resolve(),
  _writeErrors: [],

  /**
   * 启动初始化：加载只读 seed，并从 PG 全量装载运行态到内存镜像。
   * @returns {Promise<this>}
   */
  async init() {
    this.seed = common.readJson(config.SEED_PATH);
    if (!this.seed) throw new Error('[store-pg-mirror] seed.json 读取失败');
    await pgStore.init();
    const [materials, topics, auditLogs, events, cfg, admin, buildings, collectItems] = await Promise.all([
      pgStore.getMaterials({ admin: true }),
      pgStore.getAllTopics(),
      pgStore.getAuditLogs(),
      pgStore.getEvents(),
      pgStore.getConfig(),
      pgStore.getAdmin(),
      pgStore.getBuildings(),
      pgStore.getCollectItems()
    ]);
    this.data = {
      materials: Array.isArray(materials) ? materials : [],
      topics: Array.isArray(topics) ? topics : [],
      auditLogs: Array.isArray(auditLogs) ? auditLogs : [],
      events: Array.isArray(events) ? events : [],
      config: cfg && typeof cfg === 'object' ? cfg : { materialMinScore: config.MATERIAL_MIN_SCORE_DEFAULT },
      admin: admin || { username: config.ADMIN_INIT_USERNAME, role: 'admin' },
      buildings: Array.isArray(buildings) ? buildings : [],
      collectItems: Array.isArray(collectItems) ? collectItems : [],
      meta: { source: 'pg', schema: 'km_demo', loadedAt: common.nowISO() }
    };
    if (process.env.KM_VERBOSE === '1') {
      console.log('[store-pg-mirror] loaded materials=' + this.data.materials.length +
        ' topics=' + this.data.topics.length + ' events=' + this.data.events.length);
    }
    return this;
  },

  /** 关闭底层 PG 连接池。 */
  async close() {
    await this._drain();
    await pgStore.close();
  },

  /** 等待写队列清空（优雅退出用）。 */
  async _drain() {
    await this._writeQueue;
  },

  /** 把写操作排入串行队列；失败记录到 _writeErrors，不抛出以免中断请求链路。 */
  _enqueue(label, fn) {
    this._writeQueue = this._writeQueue.then(async () => {
      try { await fn(); }
      catch (err) {
        this._writeErrors.push({ label, message: String(err && err.message || err), at: common.nowISO() });
        console.error('[store-pg-mirror] 写穿失败 ' + label + ': ' + (err && err.message || err));
      }
    });
    return this._writeQueue;
  },

  /** PG 为即时写，保留空实现以对齐契约。 */
  startFlushTimer() {},

  /** 刷新：等待排队的写穿完成（同步契约下无法 await，仅触发队列，真实落库由 _enqueue 保证）。 */
  flush() { /* 写穿在 _enqueue 中执行，此处无需额外落盘 */ },

  /** 只读种子直接读 seed.json。 */
  getSeed() { return this.seed; },

  /* ---------------------------- materials ---------------------------- */

  /** 查询素材（同步，读内存镜像）；filter 语义与 store-json 完全一致。 */
  getMaterials(filter) {
    const f = filter || {};
    let list = (this.data.materials || []).slice();
    if (f.admin !== true) list = list.filter((m) => !m.isDelete && m.status === 1);
    if (f.status !== undefined && f.status !== null && f.status !== '') {
      const status = Number(f.status);
      list = list.filter((m) => Number(m.status) === status);
    }
    if (f.type) list = list.filter((m) => m.type === f.type);
    if (f.contentType) list = list.filter((m) => m.content_type === f.contentType);
    if (f.recommend !== undefined && f.recommend !== null && f.recommend !== '') {
      const want = f.recommend === true || f.recommend === 1 || f.recommend === '1' || f.recommend === 'true';
      list = list.filter((m) => Boolean(m.recommend) === want);
    }
    if (f.start) {
      const start = new Date(f.start);
      if (!Number.isNaN(start.getTime())) list = list.filter((m) => new Date(m.createTime) >= start);
    }
    if (f.end) {
      const end = new Date(f.end);
      if (!Number.isNaN(end.getTime())) list = list.filter((m) => new Date(m.createTime) <= end);
    }
    return list;
  },

  /** 按 sourceKey / 标题包含查素材（同步）。 */
  getMaterialByKey(key) {
    const k = String(key || '').trim();
    if (!k) return null;
    const all = (this.data.materials || []).filter((m) => !m.isDelete && m.status === 1);
    return all.find((m) => m.sourceKey === k) ||
      all.find((m) => String(m.title || '').includes(k)) || null;
  },

  /** 按 ID 查素材（同步）。 */
  getMaterialById(id) {
    return (this.data.materials || []).find((m) => m.id === id) || null;
  },

  /** 新增/更新素材：同步更内存 + 异步写穿 PG。 */
  upsertMaterial(material) {
    const idx = (this.data.materials || []).findIndex((m) => m.id === material.id);
    if (idx >= 0) this.data.materials[idx] = material;
    else this.data.materials.push(material);
    this._enqueue('upsertMaterial:' + material.id, () => pgStore.upsertMaterial(material));
    return material;
  },

  /* ----------------------------- topics ------------------------------ */

  /** 查询话题（同步），按 sort 升序。 */
  getTopics(type) {
    let list = (this.data.topics || []).slice();
    if (type) list = list.filter((t) => t.type === type);
    return list.sort((a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0));
  },

  /** 全部话题（同步）。 */
  getAllTopics() { return this.getTopics(); },

  /** 新增话题：同步更内存 + 异步写穿。 */
  addTopic(topic) {
    const maxId = this.data.topics.reduce((acc, t) => Math.max(acc, Number(t.id) || 0), 0);
    const t = Object.assign({}, topic, { id: Number(topic.id) || maxId + 1 });
    this.data.topics.push(t);
    this._enqueue('addTopic:' + t.id, () => pgStore.addTopic(t));
    return t;
  },

  /** 更新话题：同步更内存 + 异步写穿。 */
  updateTopic(id, patch) {
    const t = this.data.topics.find((x) => String(x.id) === String(id));
    if (!t) return null;
    Object.assign(t, patch, { id: t.id });
    this._enqueue('updateTopic:' + id, () => pgStore.updateTopic(id, patch));
    return t;
  },

  /** 删除话题：同步更内存 + 异步写穿。 */
  removeTopic(id) {
    const before = this.data.topics.length;
    this.data.topics = this.data.topics.filter((x) => String(x.id) !== String(id));
    const removed = this.data.topics.length !== before;
    if (removed) this._enqueue('removeTopic:' + id, () => pgStore.removeTopic(id));
    return removed;
  },

  /** 话题排序：同步更内存 + 异步写穿。 */
  sortTopics(ids) {
    const ordered = Array.isArray(ids) ? ids.map(String) : [];
    ordered.forEach((id, index) => {
      const t = this.data.topics.find((x) => String(x.id) === id);
      if (t) t.sort = index + 1;
    });
    this._enqueue('sortTopics', () => pgStore.sortTopics(ids));
  },

  /* --------------------------- audit logs ---------------------------- */

  /** 新增审计日志：同步更内存 + 异步写穿（PG append-only 约束仍生效）。 */
  addAuditLog(log) {
    const item = Object.assign({}, log, {
      id: log.id || common.randomId('a'),
      time: log.time || common.nowISO()
    });
    this.data.auditLogs.unshift(item);
    this._enqueue('addAuditLog:' + item.id, () => pgStore.addAuditLog(log).then((saved) => {
      item.id = saved.id;
      item.time = saved.time;
    }));
    return item;
  },

  /** 查询审计日志（同步）。 */
  getAuditLogs() { return (this.data.auditLogs || []).slice(); },

  /* ----------------------------- events ------------------------------ */

  /** 追加埋点：同步更内存 + 异步写穿。 */
  appendEvent(event) {
    if (!this.data.events) this.data.events = [];
    this.data.events.push(event);
    this._enqueue('appendEvent:' + (event.id || ''), () => pgStore.appendEvent(event));
  },

  /** 埋点兜底 flush（PG 写即落库，无需额外动作）。 */
  flushEvents() { /* 写穿在 _enqueue 中执行 */ },

  /** 查询埋点（同步），支持 name / since 过滤。 */
  getEvents(filter) {
    let list = (this.data.events || []).slice();
    if (filter && filter.name) list = list.filter((e) => e.name === filter.name);
    if (filter && filter.since) {
      const since = new Date(filter.since);
      if (!Number.isNaN(since.getTime())) list = list.filter((e) => new Date(e.ts) >= since);
    }
    return list;
  },

  /* ------------------------ config / admin --------------------------- */

  /** 读取运行配置（同步）。 */
  getConfig() { return this.data.config; },

  /** 写运行配置：同步更内存 + 异步写穿。 */
  setConfig(key, value) {
    this.data.config[key] = value;
    this._enqueue('setConfig:' + key, () => pgStore.setConfig(key, value));
  },

  /** 读取管理员账号（同步）。 */
  getAdmin() { return this.data.admin; },

  /** 写管理员账号：同步更内存 + 异步写穿。 */
  setAdmin(admin) {
    this.data.admin = admin;
    this._enqueue('setAdmin', () => pgStore.setAdmin(admin));
  },

  /* ---------------------- building_poi（T02 地图轨） ---------------------- */

  /**
   * 读取楼栋 POI；按 provider 选用 provider_coord 缓存，无缓存时服务端实时纠偏补齐。
   * @param {string} provider 底图标识（offline|amap）
   * @returns {Array<Object>} 已纠偏的楼栋对象数组（仅审核通过且启用）
   */
  getBuildings(provider) {
    const p = String(provider || 'offline') === 'amap' ? 'amap' : 'offline';
    if (!Array.isArray(this.data.buildings)) this.data.buildings = [];
    return this.data.buildings
      .filter((b) => b.enabled !== false && (b.auditStatus == null || Number(b.auditStatus) === 1))
      .map((b) => {
        const out = Object.assign({}, b);
        const cached = out.providerCoord && out.providerCoord[p];
        const lng = Number(out.centroidLng);
        const lat = Number(out.centroidLat);
        if (!cached && Number.isFinite(lng) && Number.isFinite(lat)) {
          out.providerCoord = Object.assign({}, out.providerCoord || {}, {
            [p]: geoCoord.toProviderLngLat(lng, lat, p)
          });
        }
        return out;
      });
  },

  /**
   * 写入楼栋 POI：源坐标固定 WGS84，provider_coord 一次算出四种底图结果（含 amap 的 GCJ-02）。
   * @param {Array<Object>} list 楼栋对象数组
   * @returns {number} 本次写入条数
   */
  upsertBuildings(list) {
    const items = Array.isArray(list) ? list : [];
    if (!Array.isArray(this.data.buildings)) this.data.buildings = [];
    const prepared = items.map((b) => {
      const lng = Number(b.centroidLng);
      const lat = Number(b.centroidLat);
      const providerCoord = Object.assign({}, b.providerCoord || {});
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        ['offline', 'amap', 'baidu', 'tencent'].forEach((p) => {
          providerCoord[p] = geoCoord.toProviderLngLat(lng, lat, p);
        });
      }
      return Object.assign({}, b, { coordSystem: 'WGS84', providerCoord });
    });
    prepared.forEach((b) => {
      const idx = this.data.buildings.findIndex((x) => x.id === b.id);
      if (idx >= 0) this.data.buildings[idx] = b;
      else this.data.buildings.push(b);
    });
    this._enqueue('upsertBuildings', () => pgStore.upsertBuildings(prepared));
    return prepared.length;
  },

  /* ---------------------- collect_item（T04 采集一期） ---------------------- */

  /**
   * 读取采集条目（默认排除已下架）。
   * @param {boolean} includeTakedown 是否包含已下架条目（管理端审计用）
   * @returns {Array<Object>} 采集条目数组
   */
  getCollectItems(includeTakedown) {
    if (!Array.isArray(this.data.collectItems)) this.data.collectItems = [];
    const list = includeTakedown ? this.data.collectItems : this.data.collectItems.filter((c) => Number(c.takedownStatus || 0) !== 1);
    return list.slice();
  },

  /**
   * 按平台+平台作品 ID 精确查找（唯一键冲突判定）。
   * @param {string} platform 平台标识
   * @param {string} platformItemId 平台内作品 ID
   * @returns {Object|null} 命中的采集条目；无则 null
   */
  findCollectItem(platform, platformItemId) {
    return this.getCollectItems(true).find((c) =>
      String(c.platform || '') === String(platform || '') &&
      String(c.platformItemId || '') === String(platformItemId || '')) || null;
  },

  /**
   * 幂等写入采集条目：同步更内存 + 异步写穿 PG（唯一键冲突由 normalize/dedupe 前置拦截）。
   * @param {Object} item 采集条目
   * @returns {Object} 写入后的条目
   */
  upsertCollectItem(item) {
    if (!Array.isArray(this.data.collectItems)) this.data.collectItems = [];
    const idx = this.data.collectItems.findIndex((c) =>
      String(c.platform || '') === String(item.platform || '') &&
      String(c.platformItemId || '') === String(item.platformItemId || ''));
    const saved = Object.assign({}, item, { id: item.id || (idx >= 0 ? this.data.collectItems[idx].id : common.randomId('c')) });
    if (idx >= 0) this.data.collectItems[idx] = saved;
    else this.data.collectItems.push(saved);
    this._enqueue('upsertCollectItem:' + saved.id, () => pgStore.upsertCollectItem(saved));
    return saved;
  },

  /**
   * 软删除采集条目（下架联动）。
   * @param {{platform?: string, platformItemId?: string, materialId?: string}} key 下架定位键
   * @param {string} reason 下架原因（中文审计文本）
   * @returns {boolean} 是否命中并置为下架
   */
  takedownCollectItem(key, reason) {
    const k = key || {};
    const target = this.getCollectItems(false).find((c) =>
      (k.platform && k.platformItemId
        ? String(c.platform) === String(k.platform) && String(c.platformItemId) === String(k.platformItemId)
        : k.materialId && String(c.materialId) === String(k.materialId)));
    if (!target) return false;
    // 蛇形与驼峰两套字段同时置位，保证门禁判定与审计读取口径一致。
    const at = common.nowISO();
    const why = String(reason || '版权/合规下架');
    target.takedownStatus = 1;
    target.takedown_status = 1;
    target.takedownAt = at;
    target.takedown_at = at;
    target.takedownReason = why;
    target.takedown_reason = why;
    this._enqueue('takedownCollectItem:' + target.id, () => pgStore.takedownCollectItem(k, reason));
    return true;
  }
};

module.exports = mirror;
