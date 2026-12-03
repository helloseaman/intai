'use strict';

/**
 * C 端路由（免登录，互动携带 userToken）：12 个接口，统一 {code,msg,data}。
 */
const config = require('../config');
const store = require('../data/store');
const queryService = require('../services/queryService');
const interactionService = require('../services/interactionService');
const topicService = require('../services/topicService');
const eventService = require('../services/eventService');
const mapKeyService = require('../services/mapKeyService');
const mapSecrets = require('../utils/mapSecrets');
const common = require('../utils/common');
const geoCoord = require('../utils/geoCoord');

/** 将 service 结果映射为统一响应。 */
function sendResult(reply, result, msg) {
  if (!result.ok) return reply.fail(result.code, result.msg, result.data);
  return reply.ok(result.data, msg || result.msg || undefined);
}

/** 注册面向用户的公开 API 路由（地图点位、提问生成、详情、互动、埋点等）。 */
function register(app) {
  /* 1. 地图基础数据（源 seed.json，含合规署名与行政区字典） */
  app.get('/api/map/points', async (req, reply) => {
    const seed = store.getSeed() || {};
    return reply.ok({
      points: seed.points || [],
      routes: seed.routes || {},
      meta: seed.meta || {},
      attribution: config.ATTRIBUTION,
      disclaimer: config.DISCLAIMER,
      regionCodeMap: config.REGION_CODE_MAP,
      // B3 封面外链白名单（非敏感配置）：前端据此做浏览器端域名校验，非白名单不渲染。
      coverUrlWhitelist: config.COVER_URL_WHITELIST,
      privacyText: config.LEGAL_TEXT.privacy,
      minorText: config.LEGAL_TEXT.minor
    });
  });

  /* 2. 关键词提问（推荐池优先 -> AI） */
  app.post('/api/material/query', async (req, reply) => {
    const body = req.body || {};
    const result = await queryService.resolve({
      keyword: body.keyword,
      userToken: body.userToken,
      sessionId: body.sessionId,
      req
    });
    return sendResult(reply, result, result.ok && result.data.fallback ? result.data.msg : undefined);
  });

  /* 3. 地图点位点击 */
  app.get('/api/material/point/:pointCode', async (req, reply) => {
    const result = await queryService.byPoint(req.params.pointCode, { req });
    return sendResult(reply, result, result.ok && result.data.fallback ? result.data.msg : undefined);
  });

  /* 4. 素材详情 */
  app.get('/api/material/:id', async (req, reply) => {
    return sendResult(reply, queryService.getMaterial(req.params.id));
  });

  /* 5. 点赞 */
  app.post('/api/material/:id/like', async (req, reply) => {
    const body = req.body || {};
    return sendResult(reply, interactionService.like(req.params.id, body.userToken));
  });

  /* 6. 评分 */
  app.post('/api/material/:id/rate', async (req, reply) => {
    const body = req.body || {};
    return sendResult(reply, interactionService.rate(req.params.id, body.userToken, body.score));
  });

  /* 7. 收藏（幂等切换） */
  app.post('/api/material/:id/collect', async (req, reply) => {
    const body = req.body || {};
    return sendResult(reply, interactionService.collect(req.params.id, body.userToken));
  });

  /* 8. 评论提交（前置敏感词） */
  app.post('/api/material/:id/comment', async (req, reply) => {
    const body = req.body || {};
    return sendResult(reply, interactionService.comment(req.params.id, body.userToken, body.content));
  });

  /* 9. 评论列表（仅 status=1） */
  app.get('/api/material/:id/comments', async (req, reply) => {
    return sendResult(reply, interactionService.comments(req.params.id));
  });

  /* 10. 话题列表 */
  app.get('/api/topics', async (req, reply) => {
    const permanent = topicService.list('permanent', true).data.list;
    const occasional = topicService.list('occasional', true).data.list;
    return reply.ok({ permanent, occasional });
  });

  /* 11. ★埋点上报 */
  app.post('/api/event', async (req, reply) => {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name) return reply.fail(40001, '事件名不能为空');
    eventService.track(name, body.props || {}, req);
    return reply.ok({ ok: true });
  });

  /* 12. 健康检查（QA 探活） */
  app.get('/api/health', async (req, reply) => {
    return reply.ok({ ok: true, ts: common.nowISO(), service: 'knowledge-map-demo' });
  });

  /**
   * 13. 地图 SDK 配置（路径 A）：只下发 JS API Key 的会话级密文，绝不下发 securityJsCode。
   * 无密文箱 / 无合法封装密钥 / 非 amap 时降级 offline/unavailable，不返回占位假 key。
   * @param {object} req Fastify 请求（ trace 由中间件注入 ）
   * @param {object} reply Fastify 回复（reply.ok 统一 {code,msg,data}）
   * @returns {Promise<object>} {provider,keyMode,keyCipher?,serviceHost?,expiresAt?}
   * @throws {Error} 不主动抛错；任何异常均降级为 offline，避免密钥信息进入错误链
   */
  app.get('/api/map/sdk-config', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (config.MAP_PROVIDER !== 'amap') {
      return reply.ok({ provider: 'offline', keyMode: 'unavailable' });
    }
    const keyCipher = mapKeyService.issueKeyCipher();
    if (!keyCipher) {
      return reply.ok({ provider: 'offline', keyMode: 'unavailable' });
    }
    return reply.ok({
      provider: 'amap',
      scaleMode: 'standard',
      keyMode: 'client-decrypt',
      keyCipher,
      serviceHost: config.AMAP_SERVICE_HOST,
      expiresAt: new Date(Date.now() + config.MAP_KEY_TTL_MS).toISOString()
    });
  });

  /**
   * 13.1 地图密钥环境诊断（只读）：紧邻 sdk-config，用于线上排查 offline/unavailable 根因。
   *
   * 用途：线上 /api/map/sdk-config 长期返回 offline/unavailable 时，用户无法在 Vercel Dashboard
   *       看到已保存的 env 值（仅能看到勾选状态），本端点只输出「状态布尔 + 安全枚举」，
   *       用于区分是 provider 未启用、密钥缺失/未成对，还是客户端封装密钥非法，消除盲猜。
   * 参数：无（GET，不依赖任何 query/body 入参）。
   * 返回语义（reply.ok 统一 {code,msg,data}，data 每项均为布尔或安全枚举）：
   *   - provider: config.MAP_PROVIDER 归一化后的值，仅 'amap' | 'offline'，非敏感；
   *   - providerIsAmap: provider === 'amap'；
   *   - mapJsApiKeyPresent: Boolean(mapSecrets.readJsApiKey())，JS API Key 是否可用；
   *   - mapSecurityJsCodePresent: Boolean(mapSecrets.readSecurityJsCode())，安全密钥是否可用；
   *   - clientKeyValid: Boolean(mapKeyService.clientKeyBytes())，KM_CLIENT_KEY 是否为合法 32 字节 base64；
   *   - keyCipherIssuable: Boolean(mapKeyService.issueKeyCipher())，与 sdk-config 能否实际下发一致；
   *   - envKeysPresent: 四个 env 键（MAP_PROVIDER/MAP_JS_API_KEY/MAP_SECURITY_JS_CODE/KM_CLIENT_KEY）
   *     仅判断 String(process.env.X || '').trim() 是否非空，值恒为布尔，不输出任何原值。
   * 安全约束：绝不回显任何密钥明文、密文、base64 值或 connection string；不写日志、不进入错误链；
   *           各密钥读取函数失败时自身返回空值，本路由按 false 处理，不主动抛错。
   * @param {object} req Fastify 请求（未使用，trace 由中间件注入）
   * @param {object} reply Fastify 回复（reply.ok 统一 {code,msg,data}）
   * @returns {Promise<object>} data = {provider,providerIsAmap,mapJsApiKeyPresent,mapSecurityJsCodePresent,
   *   clientKeyValid,keyCipherIssuable,envKeysPresent}
   * @throws {Error} 不主动抛错；密钥读取异常按 false 处理，避免密钥信息进入错误链
   */
  app.get('/api/map/env-diagnostics', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const provider = config.MAP_PROVIDER;
    return reply.ok({
      provider,
      providerIsAmap: provider === 'amap',
      mapJsApiKeyPresent: Boolean(mapSecrets.readJsApiKey()),
      mapSecurityJsCodePresent: Boolean(mapSecrets.readSecurityJsCode()),
      clientKeyValid: Boolean(mapKeyService.clientKeyBytes()),
      keyCipherIssuable: Boolean(mapKeyService.issueKeyCipher()),
      envKeysPresent: {
        MAP_PROVIDER: Boolean(String(process.env.MAP_PROVIDER || '').trim()),
        MAP_JS_API_KEY: Boolean(String(process.env.MAP_JS_API_KEY || '').trim()),
        MAP_SECURITY_JS_CODE: Boolean(String(process.env.MAP_SECURITY_JS_CODE || '').trim()),
        KM_CLIENT_KEY: Boolean(String(process.env.KM_CLIENT_KEY || '').trim())
      }
    });
  });

  /**
   * 14. 楼栋 POI（FeatureCollection）：按当前 MAP_PROVIDER 选用已纠偏坐标。
   * amap 优先读 building_poi.provider_coord->'amap'；无缓存时服务端实时用 geoCoord 补齐。
   * 前端不自行纠偏，只消费本接口下发的坐标；仅下发 audit_status=1 且 enabled 的楼栋。
   * @param {object} req Fastify 请求
   * @param {object} reply Fastify 回复
   * @returns {Promise<object>} GeoJSON FeatureCollection（properties 含 material_id）
   * @throws {Error} 不主动抛错；store 无楼栋能力时返回空集合，保证默认 offline 零回归
   */
  app.get('/api/map/buildings', async (req, reply) => {
    const provider = config.MAP_PROVIDER === 'amap' ? 'amap' : 'offline';
    let buildings = [];
    if (store && typeof store.getBuildings === 'function') {
      buildings = store.getBuildings(provider) || [];
    }
    const features = buildings.map((b) => {
      let coords = null;
      const providerCoord = b.providerCoord && typeof b.providerCoord === 'object' ? b.providerCoord : {};
      if (provider === 'amap' && Array.isArray(providerCoord.amap)) {
        coords = providerCoord.amap;
      }
      if (!coords) {
        const lng = Number(b.centroidLng);
        const lat = Number(b.centroidLat);
        coords = (provider === 'amap' && Number.isFinite(lng) && Number.isFinite(lat))
          ? geoCoord.toProviderLngLat(lng, lat, 'amap')
          : [lng, lat];
      }
      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: coords },
        properties: {
          id: b.id || '',
          poi_id: b.poiId || '',
          adcode: b.adcode || '',
          name: b.name || '',
          category: b.category || '',
          material_id: b.materialId || '',
          coord_system: b.coordSystem || 'WGS84',
          // 源坐标一并返回，供适配器把点击点位精确映射回后端已纠偏的 provider 坐标
          centroid_wgs84: [Number(b.centroidLng), Number(b.centroidLat)],
          provider
        }
      };
    });
    reply.header('Cache-Control', 'no-store');
    return reply.ok({ type: 'FeatureCollection', provider, features });
  });
}

module.exports = { register };
