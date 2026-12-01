'use strict';

/**
 * 查询编排：关键词提问 / 地图点位两入口共用。
 * 命中推荐池直接返回；未命中走 AI -> 规范校验 -> CP-6 审核 -> 入库 -> 埋点；失败降级猜你想看/友好提示。
 */
const config = require('../config');
const common = require('../utils/common');
const { buildCacheKeys } = require('../utils/keywordKeys');
const store = require('../data/store');
const prompt = require('../ai/prompt');
const provider = require('../ai/provider');
const specValidator = require('../ai/specValidator');
const auditService = require('./auditService');
const recommendService = require('./recommendService');
const eventService = require('./eventService');

/** 构造提问生成接口统一成功响应体。 */
function success(data, msg) {
  return { ok: true, data, msg: msg || '' };
}

/** 构造提问生成接口统一失败响应体。 */
function failure(code, msg, data) {
  return { ok: false, code, msg, data: data || null };
}

/** 入参可以是 routeCode 或关键词，返回 seed 路线对象。 */
function routeFor(keyOrCode) {
  const seed = store.getSeed() || {};
  const routes = seed.routes || {};
  const key = String(keyOrCode || '');
  if (routes[key]) return routes[key];
  const found = Object.keys(routes)
    .map((k) => routes[k])
    .find((r) => r.routeCode === key || (r.keywords || []).includes(key));
  return found || null;
}

/** 关键词 -> content_type（点位名优先判为 geo_point）。 */
function detectType(keyword) {
  const key = String(keyword || '').trim();
  const seed = store.getSeed() || {};
  const isPoint = (seed.points || []).some((p) => p.name === key || p.pointCode === key);
  if (isPoint) return 'geo_point';
  return prompt.detectContentType(key);
}

/** 由结构化对象推导素材标题。 */
function deriveTitle(structured, contentType, keyword) {
  const d = structured || {};
  if (contentType === 'history_event') return String(d.event_name || keyword);
  if (contentType === 'dynasty') return String(d.dynasty_name || keyword);
  if (contentType === 'poem') return String(d.title || keyword);
  return String(d.point_name || keyword);
}

/** 抽取标签，供「猜你想看」近似匹配。 */
function extractTags(keyword, structured, contentType) {
  const seed = store.getSeed() || {};
  const point = (seed.points || []).find((p) => p.name === keyword);
  if (point) return (point.tags || []).slice();
  const route = routeFor(keyword);
  if (route) return (route.keywords || []).slice();
  const code = String((structured || {}).map_region_code || '');
  const province = Object.keys(config.REGION_CODE_MAP).find((name) => config.REGION_CODE_MAP[name] === code);
  const tags = [keyword, province].filter(Boolean);
  if (contentType === 'dynasty') tags.push('历史');
  if (contentType === 'poem') tags.push('诗词');
  return tags;
}

/** 构造新素材对象（所有合规字段齐备后才调用）。 */
function buildMaterial(keyword, contentType, structured, content, aiMeta) {
  const seed = store.getSeed() || {};
  const point = (seed.points || []).find((p) => p.name === keyword);
  const route = routeFor(keyword);
  const meta = aiMeta || {};
  const title = deriveTitle(structured, contentType, keyword);
  return {
    id: common.randomId('m'),
    sourceKey: keyword,
    type: point ? 'map_point' : 'keyword',
    title,
    cacheKeys: buildCacheKeys(keyword, structured, title),
    content,
    content_type: contentType,
    structured: Object.assign({}, structured),
    material_valid: true,
    summary: String(
      structured.summary || structured.local_features || structured.writing_background || structured.event_name || ''
    ).slice(0, 120),
    routeCode: route ? route.routeCode : '',
    map_region_code:
      structured.map_region_code || (point ? config.REGION_CODE_MAP[point.province] || '' : ''),
    status: 1,
    recommend: true,
    isDelete: false,
    aiModel: meta.model || (config.AI_MODE === 'http' && config.AI_API_KEY ? config.AI_MODEL : 'mock'),
    aiVendor: meta.vendor || (config.AI_MODE === 'http' ? config.AI_VENDOR : 'mock'),
    aiDegraded: Boolean(meta.degraded),
    scoreSum: 0,
    rateCount: 0,
    likeCount: 0,
    collectCount: 0,
    likedUsers: [],
    collectedUsers: [],
    ratedUsers: {},
    comments: [],
    tags: extractTags(keyword, structured, contentType),
    createTime: common.nowISO()
  };
}

/**
 * AI 生成 + 校验 + 审核 + 入库公共链路。
 * 返回 {hit:true, material} 或 {fallback:true, msg, guessYouLike, material}。
 */
async function generateAndStore(keyword, contentType, opts) {
  const options = opts || {};
  const context = Object.assign(
    {
      keyword,
      contentType,
      baseYear: config.BASE_YEAR,
      req: options.req
    },
    options.context || {}
  );

  eventService.track(
    config.EVENTS.AI_GENERATE_START,
    { content_type: contentType, keyword, duration_ms: 0 },
    options.req
  );

  const result = await specValidator.validateWithRetry(
    context,
    (genCtx) => provider.generate(genCtx),
    config.MAX_RETRY
  );

  // seed 快照：视为已校验素材；若已被下架则 getMaterialByKey 返回 null，走降级
  if (result.snapshot) {
    const existing = store.getMaterialByKey(result.data.sourceKey);
    if (existing && existing.material_valid && existing.status === 1) {
      eventService.track(
        config.EVENTS.MATERIAL_RECOMMEND_HIT,
        { material_id: existing.id, keyword, snapshot: true },
        options.req
      );
      return { hit: true, material: existing };
    }
    return {
      fallback: true,
      msg: '暂时无法生成该内容，请更换关键词重试',
      guessYouLike: false
    };
  }

  if (!result.pass) {
    return {
      fallback: true,
      msg: '暂时无法生成，请更换关键词重试',
      missing_fields: result.missing_fields || [],
      guessYouLike: false
    };
  }

  // __ai 为 provider 元信息，不进入素材正文与结构化字段。
  const structured = Object.assign({}, result.data);
  const aiMeta = structured.__ai || null;
  delete structured.__ai;
  const content = prompt.renderToText(structured, result.contentType);
  const materialDraft = {
    sourceKey: keyword,
    title: deriveTitle(structured, result.contentType, keyword),
    content
  };
  const audit = auditService.checkMaterial(materialDraft, { req: options.req });
  if (!audit.pass) {
    const near = recommendService.matchByTags(extractTags(keyword, structured, result.contentType));
    return {
      fallback: true,
      msg: '暂时无法生成该内容，请更换关键词重试',
      guessYouLike: Boolean(near),
      material: near
    };
  }

  const material = buildMaterial(keyword, result.contentType, structured, content, aiMeta);
  store.upsertMaterial(material);
  eventService.track(
    config.EVENTS.AI_GENERATE_SUCCESS,
    {
      content_type: result.contentType,
      material_id: material.id,
      duration_ms: result.duration_ms || 0,
      ai_vendor: material.aiVendor,
      ai_model: material.aiModel,
      ai_degraded: material.aiDegraded
    },
    options.req
  );
  return { hit: true, material };
}

/** 对外返回前去除内部字段歧义（保持字段同构，不泄露任何密钥）。 */
function sanitize(material) {
  return material ? Object.assign({}, material) : null;
}

/** 入口 A：关键词提问。 */
async function resolve(query) {
  const q = query || {};
  const keyword = String(q.keyword || '').trim().slice(0, 50);
  if (!keyword) return failure(40001, '请输入关键词');

  const hit = recommendService.match(keyword);
  if (hit) {
    eventService.track(
      config.EVENTS.MATERIAL_RECOMMEND_HIT,
      { material_id: hit.id, keyword },
      q.req
    );
    return success({
      material: sanitize(hit),
      route: routeFor(hit.routeCode || keyword),
      fromPool: true
    });
  }

  const contentType = detectType(keyword);
  const generated = await generateAndStore(keyword, contentType, { req: q.req });
  if (generated.fallback) {
    return success({
      material: null,
      route: null,
      fromPool: false,
      fallback: true,
      guessYouLike: Boolean(generated.guessYouLike),
      guess: generated.material ? sanitize(generated.material) : null,
      missing_fields: generated.missing_fields || [],
      msg: generated.msg
    });
  }

  return success({
    material: sanitize(generated.material),
    route: routeFor(generated.material.routeCode || keyword),
    fromPool: false
  });
}

/** 入口 B：地图点位点击。 */
async function byPoint(pointCode, query) {
  const seed = store.getSeed() || {};
  const code = String(pointCode || '');
  const point = (seed.points || []).find((p) => p.pointCode === code || p.name === code);
  if (!point) return failure(40401, '点位不存在');

  const province = String(point.province || '');
  const mapRegionCode = config.REGION_CODE_MAP[province] || '';
  const hit = recommendService.match(point.name);
  if (hit) {
    eventService.track(
      config.EVENTS.MATERIAL_RECOMMEND_HIT,
      { material_id: hit.id, point_code: point.pointCode },
      (query || {}).req
    );
    return success({
      material: sanitize(hit),
      point,
      province,
      map_region_code: mapRegionCode,
      fromPool: true
    });
  }

  const generated = await generateAndStore(point.name, 'geo_point', {
    req: (query || {}).req,
    context: { point }
  });
  if (generated.fallback) {
    return success({
      material: null,
      point,
      province,
      map_region_code: mapRegionCode,
      fromPool: false,
      fallback: true,
      msg: generated.msg
    });
  }
  return success({
    material: sanitize(generated.material),
    point,
    province,
    map_region_code: mapRegionCode,
    fromPool: false
  });
}

/** F-09 素材详情；不合规素材绝不返回。 */
function getMaterial(id) {
  const m = store.getMaterialById(String(id || ''));
  if (!m || m.isDelete || m.status !== 1 || m.material_valid !== true) {
    return failure(40401, '素材不存在');
  }
  return success(sanitize(m));
}

module.exports = {
  resolve,
  byPoint,
  getMaterial,
  routeFor,
  detectType,
  generateAndStore
};
