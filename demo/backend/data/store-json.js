'use strict';

/**
 * 数据层单例：seed.json 只读，runtime.json 可写（含 events[]）。
 * 所有运行态变更统一经本模块的 flush()/appendEvent() 原子落盘，禁止外部直接写 runtime.json。
 */
const config = require('../config');
const common = require('../utils/common');
const geoCoord = require('../utils/geoCoord');

/** seed 素材 -> content_type 标注（已通过 CP 校验的快照）。 */
const SEED_CONTENT_TYPE = {
  '长征': 'history_event',
  '西安': 'geo_point',
  '黄鹤楼': 'geo_point',
  '唐朝': 'dynasty',
  '静夜思': 'poem',
  '宋朝': 'dynasty'
};

/** seed 话题 -> 绑定 sourceKey（Q7）。 */
const TOPIC_SOURCE_KEY = {
  1: '静夜思',
  2: '西安',
  3: '唐朝'
};

const store = {
  seed: null,
  data: null,
  eventBufferCount: 0,
  flushTimer: null,

  /** 启动初始化：seed 只读加载；runtime 缺失/损坏则从 seed 派生并原子写盘。 */
  init() {
    this.seed = common.readJson(config.SEED_PATH);
    if (!this.seed) throw new Error('[store] seed.json 读取失败：' + config.SEED_PATH);

    const runtime = common.readJson(config.RUNTIME_PATH);
    if (runtime && runtime.materials && runtime.topics && runtime.config && runtime.admin) {
      this.data = runtime;
      if (!Array.isArray(this.data.events)) this.data.events = [];
      if (!Array.isArray(this.data.auditLogs)) this.data.auditLogs = [];
      // 商用能力启用新增运行态集合：楼栋 POI 与采集条目；旧 runtime 缺字段时幂等补齐。
      if (!Array.isArray(this.data.buildings)) this.data.buildings = [];
      if (!Array.isArray(this.data.collectItems)) this.data.collectItems = [];
    } else {
      this.data = this.buildInitialData();
      this.flush();
    }
    return this;
  },

  /** 从 seed 派生初始 runtime 数据。 */
  buildInitialData() {
    const seed = this.seed;
    const now = common.nowISO();

    const materials = (seed.materials || []).map((m) => {
      const contentType = SEED_CONTENT_TYPE[m.sourceKey] || 'history_event';
      const point = (seed.points || []).find((p) => p.name === m.sourceKey);
      const route = m.routeCode ? (seed.routes || {})[m.routeCode] : null;
      const tags = point ? (point.tags || []).slice() : route ? (route.keywords || []).slice() : [];
      return {
        id: common.randomId('m'),
        sourceKey: m.sourceKey,
        type: m.type,
        title: m.title,
        content: m.content,
        content_type: contentType,
        structured: {},
        material_valid: true,
        summary: (point && point.summary) || (route && route.title) || m.title,
        routeCode: m.routeCode || '',
        map_region_code: point ? (config.REGION_CODE_MAP[point.province] || '') : '',
        status: 1,
        recommend: m.recommend !== false,
        isDelete: false,
        aiModel: 'seed',
        scoreSum: 0,
        rateCount: 0,
        likeCount: 0,
        collectCount: 0,
        likedUsers: [],
        collectedUsers: [],
        ratedUsers: {},
        comments: [],
        tags,
        createTime: now
      };
    });

    const topics = (seed.topics || []).map((t) =>
      Object.assign({}, t, { sourceKey: TOPIC_SOURCE_KEY[t.id] || '' })
    );
    const maxTopicId = topics.reduce((acc, t) => Math.max(acc, Number(t.id) || 0), 0);
    topics.push({
      id: maxTopicId + 1,
      title: '跟着长征路线看山河',
      type: 'occasional',
      sort: 1,
      enabled: true,
      description: '一条路线，串起十余省份的山河与历史。',
      cover: '',
      sourceKey: '长征'
    });

    return {
      meta: {
        version: seed.meta && seed.meta.version ? seed.meta.version : '1.0.0-demo',
        baseYear: config.BASE_YEAR,
        initializedAt: now
      },
      materials,
      topics,
      auditLogs: [],
      events: [],
      buildings: [],
      collectItems: [],
      config: { materialMinScore: config.MATERIAL_MIN_SCORE_DEFAULT },
      admin: {
        username: config.ADMIN_INIT_USERNAME,
        passwordHash: common.hashPassword(config.ADMIN_INIT_PASSWORD),
        role: 'admin'
      }
    };
  },

  /* ------------------------------ seed ------------------------------ */
  getSeed() {
    return this.seed;
  },

  /* ---------------------------- materials ---------------------------- */
  /**
   * 查询素材。默认仅返回前台可见（未删除且 status=1）；admin=true 时不过滤，供后台筛选。
   */
  getMaterials(filter) {
    const f = filter || {};
    let list = (this.data.materials || []).slice();
    if (f.admin !== true) {
      list = list.filter((m) => !m.isDelete && m.status === 1);
    }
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

  getMaterialByKey(key) {
    const k = String(key || '').trim();
    if (!k) return null;
    const all = (this.data.materials || []).filter((m) => !m.isDelete && m.status === 1);
    return all.find((m) => m.sourceKey === k) || all.find((m) => String(m.title || '').includes(k)) || null;
  },

  getMaterialById(id) {
    return (this.data.materials || []).find((m) => m.id === id) || null;
  },

  upsertMaterial(material) {
    const idx = (this.data.materials || []).findIndex((m) => m.id === material.id);
    if (idx >= 0) this.data.materials[idx] = material;
    else this.data.materials.push(material);
    this.flush();
    return material;
  },

  /* ----------------------------- topics ------------------------------ */
  getTopics(type) {
    let list = (this.data.topics || []).slice();
    if (type) list = list.filter((t) => t.type === type);
    return list.sort((a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0));
  },

  getAllTopics() {
    return this.getTopics();
  },

  addTopic(topic) {
    const maxId = this.data.topics.reduce((acc, t) => Math.max(acc, Number(t.id) || 0), 0);
    const t = Object.assign({}, topic, { id: Number(topic.id) || maxId + 1 });
    this.data.topics.push(t);
    this.flush();
    return t;
  },

  updateTopic(id, patch) {
    const t = this.data.topics.find((x) => String(x.id) === String(id));
    if (!t) return null;
    Object.assign(t, patch, { id: t.id });
    this.flush();
    return t;
  },

  removeTopic(id) {
    const before = this.data.topics.length;
    this.data.topics = this.data.topics.filter((x) => String(x.id) !== String(id));
    if (this.data.topics.length !== before) this.flush();
    return this.data.topics.length !== before;
  },

  sortTopics(ids) {
    const ordered = Array.isArray(ids) ? ids.map(String) : [];
    ordered.forEach((id, index) => {
      const t = this.data.topics.find((x) => String(x.id) === id);
      if (t) t.sort = index + 1;
    });
    this.flush();
  },

  /* --------------------------- audit logs ---------------------------- */
  addAuditLog(log) {
    const item = Object.assign({}, log, {
      id: log.id || common.randomId('a'),
      time: log.time || common.nowISO()
    });
    this.data.auditLogs.unshift(item);
    this.flush();
    return item;
  },

  getAuditLogs() {
    return (this.data.auditLogs || []).slice();
  },

  /* ----------------------------- events ------------------------------ */
  appendEvent(event) {
    if (!this.data.events) this.data.events = [];
    this.data.events.push(event);
    this.eventBufferCount += 1;
    if (this.eventBufferCount >= config.EVENT_FLUSH_THRESHOLD) this.flushEvents();
  },

  flushEvents() {
    if (this.eventBufferCount === 0) return;
    this.flush();
    this.eventBufferCount = 0;
  },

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
  getConfig() {
    return this.data.config;
  },

  setConfig(key, value) {
    this.data.config[key] = value;
    this.flush();
  },

  getAdmin() {
    return this.data.admin;
  },

  setAdmin(admin) {
    this.data.admin = admin;
    this.flush();
  },

  /* ------------------- building_poi / collect_item（商用能力启用） ------------------- */

  /**
   * 读取楼栋 POI；按 provider 选用 provider_coord，无缓存时服务端实时纠偏补齐。
   * @param {string} provider 底图标识（offline|amap）
   * @returns {Array<Object>} 楼栋对象数组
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
   * 写入楼栋 POI：源坐标 WGS84，一次算出四种 provider 坐标缓存。
   * @param {Array<Object>} list 楼栋对象数组
   * @returns {number} 写入条数
   */
  upsertBuildings(list) {
    const items = Array.isArray(list) ? list : [];
    if (!Array.isArray(this.data.buildings)) this.data.buildings = [];
    items.forEach((b) => {
      const lng = Number(b.centroidLng);
      const lat = Number(b.centroidLat);
      const providerCoord = Object.assign({}, b.providerCoord || {});
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        ['offline', 'amap', 'baidu', 'tencent'].forEach((p) => {
          providerCoord[p] = geoCoord.toProviderLngLat(lng, lat, p);
        });
      }
      const saved = Object.assign({}, b, { coordSystem: 'WGS84', providerCoord });
      const idx = this.data.buildings.findIndex((x) => x.id === b.id);
      if (idx >= 0) this.data.buildings[idx] = saved;
      else this.data.buildings.push(saved);
    });
    if (items.length) this.flush();
    return items.length;
  },

  /**
   * 读取采集条目（默认排除已下架）。
   * @param {boolean} includeTakedown 是否包含已下架条目
   * @returns {Array<Object>} 采集条目数组
   */
  getCollectItems(includeTakedown) {
    if (!Array.isArray(this.data.collectItems)) this.data.collectItems = [];
    const list = includeTakedown
      ? this.data.collectItems
      : this.data.collectItems.filter((c) => Number(c.takedownStatus || 0) !== 1);
    return list.slice();
  },

  /**
   * 按平台+平台作品 ID 精确查找（唯一键冲突判定）。
   * @param {string} platform 平台标识
   * @param {string} platformItemId 平台内作品 ID
   * @returns {Object|null} 命中条目；无则 null
   */
  findCollectItem(platform, platformItemId) {
    return this.getCollectItems(true).find((c) =>
      String(c.platform || '') === String(platform || '') &&
      String(c.platformItemId || '') === String(platformItemId || '')) || null;
  },

  /**
   * 幂等写入采集条目并落盘。
   * @param {Object} item 采集条目
   * @returns {Object} 写入后的条目
   */
  upsertCollectItem(item) {
    if (!Array.isArray(this.data.collectItems)) this.data.collectItems = [];
    const idx = this.data.collectItems.findIndex((c) =>
      String(c.platform || '') === String(item.platform || '') &&
      String(c.platformItemId || '') === String(item.platformItemId || ''));
    const saved = Object.assign({}, item, {
      id: item.id || (idx >= 0 ? this.data.collectItems[idx].id : common.randomId('c'))
    });
    if (idx >= 0) this.data.collectItems[idx] = saved;
    else this.data.collectItems.push(saved);
    this.flush();
    return saved;
  },

  /**
   * 软删除采集条目（下架联动）。
   * @param {{platform?: string, platformItemId?: string, materialId?: string}} key 下架定位键
   * @param {string} reason 下架原因
   * @returns {boolean} 是否命中并置为下架
   */
  takedownCollectItem(key, reason) {
    const k = key || {};
    const target = this.getCollectItems(false).find((c) =>
      (k.platform && k.platformItemId
        ? String(c.platform) === String(k.platform) && String(c.platformItemId) === String(k.platformItemId)
        : k.materialId && String(c.materialId) === String(k.materialId)));
    if (!target) return false;
    // 蛇形与驼峰两套字段同时置位，避免不同读取口径出现「已下架但状态仍为 0」的不一致。
    const at = common.nowISO();
    const why = String(reason || '版权/合规下架');
    target.takedownStatus = 1;
    target.takedown_status = 1;
    target.takedownAt = at;
    target.takedown_at = at;
    target.takedownReason = why;
    target.takedown_reason = why;
    this.flush();
    return true;
  },

  /* ------------------------------ IO --------------------------------- */
  flush() {
    common.writeJsonAtomic(config.RUNTIME_PATH, this.data);
  },

  /** 5s 周期兜底 flush；unref 保证不阻塞进程退出。 */
  startFlushTimer() {
    if (this.flushTimer) return;
    this.flushTimer = setInterval(() => {
      try {
        this.flushEvents();
      } catch (err) {
        // 埋点兜底刷盘失败不影响主流程
      }
    }, config.EVENT_FLUSH_INTERVAL_MS);
    if (typeof this.flushTimer.unref === 'function') this.flushTimer.unref();
  }
};

module.exports = store;
