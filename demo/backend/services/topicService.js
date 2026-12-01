'use strict';

/**
 * 话题服务：常驻/不定期话题查询与 CRUD，常驻启用数量 ≤6 强校验。
 */
const config = require('../config');
const store = require('../data/store');
const eventService = require('./eventService');

/** 构造话题接口统一成功响应体。 */
function success(data) {
  return { ok: true, data };
}

/** 构造话题接口统一失败响应体。 */
function failure(code, msg, data) {
  return { ok: false, code, msg, data: data || null };
}

/** 查询话题；public=true 时常驻仅返回启用且最多 6 条。 */
function list(type, publicView) {
  // store.getTopics(type) 已在传入 type 时完成过滤；不传 type 时需返回全部（后台列表）
  let topics = store.getTopics(type);
  if (publicView) {
    topics = topics.filter((t) => t.enabled !== false);
    if (type === 'permanent') topics = topics.slice(0, config.TOPIC_PERMANENT_LIMIT);
    else topics = topics.slice(0, 1);
  }
  return success({ list: topics });
}

/** 统计启用的常驻话题数（可排除某个 id）。 */
function enabledPermanentCount(excludeId) {
  return store
    .getTopics('permanent')
    .filter((t) => t.enabled !== false && String(t.id) !== String(excludeId)).length;
}

/** 新增话题。 */
function create(payload) {
  const t = payload || {};
  const title = String(t.title || '').trim();
  const type = t.type === 'occasional' ? 'occasional' : 'permanent';
  if (!title) return failure(40001, '话题标题不能为空');
  if (t.enabled !== false && type === 'permanent' && enabledPermanentCount(null) >= config.TOPIC_PERMANENT_LIMIT) {
    return failure(40001, '常驻话题最多启用 6 个');
  }
  const maxSort = store.getTopics().reduce((acc, x) => Math.max(acc, Number(x.sort) || 0), 0);
  const created = store.addTopic({
    title,
    type,
    sort: Number(t.sort) || maxSort + 1,
    enabled: t.enabled !== false,
    description: String(t.description || ''),
    cover: String(t.cover || ''),
    sourceKey: String(t.sourceKey || '')
  });
  eventService.track(config.EVENTS.ADMIN_TOPIC_SAVE, { target_id: created.id, action: 'create' }, null);
  return success({ topic: created });
}

/** 编辑话题。 */
function update(id, payload) {
  const existing = store.getAllTopics().find((t) => String(t.id) === String(id));
  if (!existing) return failure(40401, '话题不存在');
  const patch = payload || {};
  const type = patch.type === 'occasional' ? 'occasional' : patch.type === 'permanent' ? 'permanent' : existing.type;
  const enabled = patch.enabled === undefined ? existing.enabled : patch.enabled !== false;
  if (enabled && type === 'permanent' && enabledPermanentCount(id) >= config.TOPIC_PERMANENT_LIMIT) {
    return failure(40001, '常驻话题最多启用 6 个');
  }
  const updated = store.updateTopic(id, {
    title: patch.title === undefined ? existing.title : String(patch.title),
    type,
    sort: patch.sort === undefined ? existing.sort : Number(patch.sort),
    enabled,
    description: patch.description === undefined ? existing.description : String(patch.description),
    cover: patch.cover === undefined ? existing.cover : String(patch.cover),
    sourceKey: patch.sourceKey === undefined ? existing.sourceKey : String(patch.sourceKey)
  });
  eventService.track(config.EVENTS.ADMIN_TOPIC_UPDATE, { target_id: updated.id, action: 'update' }, null);
  return success({ topic: updated });
}

/** 删除话题。 */
function remove(id) {
  if (!store.removeTopic(id)) return failure(40401, '话题不存在');
  eventService.track(config.EVENTS.ADMIN_TOPIC_DELETE, { target_id: id, action: 'delete' }, null);
  return success({ ok: true });
}

/** 按给定 id 顺序重排（sort 从 1 开始）。 */
function sort(ids) {
  if (!Array.isArray(ids)) return failure(40001, 'ids 须为数组');
  store.sortTopics(ids);
  eventService.track(config.EVENTS.ADMIN_TOPIC_UPDATE, { action: 'sort', count: ids.length }, null);
  return success({ ok: true });
}

module.exports = { list, create, update, remove, sort, enabledPermanentCount };
