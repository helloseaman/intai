'use strict';

/**
 * 采集一期业务编排：手工录入（抖/B/快链接索引）、版权下架联动、C 端候选供给。
 * 所有写操作复用 store 门面；下架写 admin_takedown 埋点并带 trace。
 */
const config = require('../config');
const store = require('../data/store');
const eventService = require('./eventService');
const storage = require('../storage/index');
const normalize = require('../collector/normalize');
const manual = require('../collector/sources/manual');
const dedupe = require('../collector/dedupe');
const ingest = require('../collector/ingest');

/**
 * 管理端手工录入抖/B/快链接索引；唯一键重复第二次直接拒绝。
 * @param {Object} body 请求体 {platform,platform_item_id,source_url,title,cover_url,summary,author}
 * @param {object} req Fastify 请求（用于 trace 注入埋点）
 * @returns {{ok: boolean, code: number, msg: string, data?: Object}} 统一 service 结果
 */
function manualCollect(body, req) {
  let raw = null;
  try {
    raw = manual.fromManual(body);
  } catch (err) {
    return { ok: false, code: 40001, msg: (err && err.message) || '手工录入参数错误' };
  }
  const seed = store.getSeed() || {};
  let item = null;
  try {
    item = normalize.normalize(raw, 'manual', { seedRoutes: seed.routes || {} });
  } catch (err) {
    return { ok: false, code: 40001, msg: (err && err.message) || '条目三键不全体，禁止入库' };
  }
  const existing = store.findCollectItem(item.platform, item.platformItemId);
  if (existing) {
    return { ok: false, code: 40001, msg: '该平台作品已录入，请勿重复提交' };
  }
  const d = dedupe.dedupe(item, existing);
  if (!d.ok) return { ok: false, code: 40001, msg: '该作品已存在（重复或近重待审）' };
  try {
    item.simhash = dedupe.simhash([item.title, item.summary].join(''));
    item.near_duplicate = d.nearDuplicate;
    const saved = ingest.ingest(item);
    return { ok: true, code: 200, msg: '录入成功（仅索引，不抓字节）', data: {
      id: saved.item.id,
      sourceKey: saved.item.sourceKey,
      material_id: saved.material.id,
      cover_rendered: Boolean(saved.material.cover_url),
      near_duplicate: Boolean(saved.item.near_duplicate)
    } };
  } catch (err) {
    return { ok: false, code: 50001, msg: (err && err.message) || '录入失败' };
  }
}

/**
 * 版权/合规下架：软删 collect_item → 关联素材下线 → 索引/封面引用移除 → 授权资产 purge（R2 到位后）→ 埋点。
 * @param {Object} body 请求体 {platform,platform_item_id,reason} 或 {material_id,reason}
 * @param {object} req Fastify 请求
 * @returns {{ok: boolean, code: number, msg: string, data?: Object}} 统一 service 结果
 */
function takedown(body, req) {
  const b = body || {};
  const key = {
    platform: String(b.platform || ''),
    platformItemId: String(b.platform_item_id || b.platformItemId || ''),
    materialId: String(b.material_id || b.materialId || '')
  };
  const reason = String(b.reason || '版权投诉/合规下架');
  if (!key.platformItemId && !key.materialId) {
    return { ok: false, code: 40001, msg: '需提供 platform + platform_item_id 或 material_id' };
  }
  const target = store.getCollectItems(true).find((c) =>
    (key.platform && key.platformItemId
      ? String(c.platform) === key.platform && String(c.platformItemId) === key.platformItemId
      : String(c.materialId || c.material_id || '') === key.materialId));
  if (!target) return { ok: false, code: 40401, msg: '未找到对应采集条目' };

  store.takedownCollectItem(key.platform && key.platformItemId ? key : { materialId: key.materialId }, reason);
  const materialId = String(target.material_id || target.materialId || key.materialId || '');
  if (materialId) {
    const material = store.getMaterialById(materialId);
    if (material) {
      Object.assign(material, {
        isDelete: true,
        status: 0,
        recommend: false,
        material_valid: false,
        takedown_status: 1,
        takedown_reason: reason,
        cover_url: '',
        coverUrl: ''
      });
      store.upsertMaterial(material);
    }
    // R2 到位后：仅授权资产走 remove({purgeCdn:true})；link_only 条目没有字节可删。
    if (config.ASSET_STORAGE_PROVIDER === 'r2' && material && material.assetKey) {
      try {
        storage.assetStorage.remove(material.assetKey, {
          purgeCdn: true,
          reason,
          takedownId: target.id
        }).catch(() => undefined);
      } catch (err) {
        // 下架主流程不因 purge 失败而回滚；由 R2 适配器记录队列待重试。
      }
    }
  }
  eventService.track(config.EVENTS.ADMIN_TAKEDOWN, {
    platform: target.platform || '',
    platform_item_id: target.platformItemId || '',
    material_id: materialId,
    reason
  }, req);
  return { ok: true, code: 200, msg: '已下架并联动移除索引/封面引用', data: {
    id: target.id, material_id: materialId, takedown_status: 1
  } };
}

/**
 * C 端候选（仅过门禁三条件）：供 recommendService 做热度 Top20 截断后进入匹配链。
 * @returns {Array<Object>} 候选素材对象（含 sourceKey/cacheKeys/routeCode/interactionSnapshot）
 */
function candidates() {
  const list = store.getCollectItems();
  const out = [];
  for (const item of list) {
    const status = Number(item.audit_status == null ? item.auditStatus : item.audit_status);
    if (status !== 1 || item.material_valid === false || item.takedown_status === 1) continue;
    if (item.content_landing && item.content_landing !== 'link_only') continue;
    const materialId = String(item.material_id || item.materialId || '');
    if (!materialId) continue;
    const material = store.getMaterialById(materialId);
    if (!material || material.isDelete || material.status !== 1) continue;
    out.push(Object.assign({}, material, {
      sourceKey: item.sourceKey || material.sourceKey,
      cacheKeys: Array.isArray(item.cacheKeys) ? item.cacheKeys : (material.cacheKeys || []),
      routeCode: item.routeCode || material.routeCode || '',
      interactionSnapshot: item.interaction_snapshot || item.interactionSnapshot || {},
      cover_url: item.cover_url || material.cover_url || '',
      collectorSource: item.source || 'collector'
    }));
  }
  return out;
}

module.exports = { manualCollect, takedown, candidates };
