'use strict';

/**
 * 后台服务：登录校验、素材筛选分页、下架/恢复、审核日志、系统配置读写，均带后台埋点。
 */
const config = require('../config');
const common = require('../utils/common');
const store = require('../data/store');
const auth = require('../middleware/auth');
const eventService = require('./eventService');

/** 构造后台接口统一成功响应体。 */
function success(data) {
  return { ok: true, data };
}

/** 构造后台接口统一失败响应体。 */
function failure(code, msg, data) {
  return { ok: false, code, msg, data: data || null };
}

/** 管理员登录。 */
function login(username, password) {
  const admin = store.getAdmin() || {};
  const okUser = String(username || '') === String(admin.username || '');
  const okPwd = auth.verifyPassword(password, admin.passwordHash);
  if (!okUser || !okPwd) {
    eventService.track(config.EVENTS.ADMIN_LOGIN_FAIL, { username: String(username || '') }, null);
    return failure(40101, '用户名或密码错误');
  }
  const token = auth.signToken({ u: admin.username, role: admin.role || 'admin' });
  eventService.track(config.EVENTS.ADMIN_LOGIN_SUCCESS, { username: admin.username }, null);
  return success({ token, username: admin.username });
}

/** 素材筛选分页（含均分展示字段）。 */
function listMaterials(filter) {
  const f = filter || {};
  const page = Math.max(1, Number(f.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(f.pageSize) || 10));
  const all = store
    .getMaterials({
      admin: true,
      type: f.type,
      status: f.status,
      recommend: f.recommend,
      start: f.start,
      end: f.end
    })
    .sort((a, b) => new Date(b.createTime) - new Date(a.createTime));
  const total = all.length;
  const list = all.slice((page - 1) * pageSize, page * pageSize).map((m) =>
    Object.assign({}, m, {
      avgScore: m.rateCount > 0 ? common.round1(m.scoreSum / m.rateCount) : 0
    })
  );
  return success({ list, total, page, pageSize });
}

/** 审核日志分页。 */
function listAuditLogs(filter) {
  const f = filter || {};
  const page = Math.max(1, Number(f.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(f.pageSize) || 10));
  const all = store.getAuditLogs().sort((a, b) => new Date(b.time) - new Date(a.time));
  return success({
    list: all.slice((page - 1) * pageSize, page * pageSize),
    total: all.length,
    page,
    pageSize
  });
}

/** 手动下架：status=3 且移出推荐池。 */
function offline(id) {
  const m = store.getMaterialById(String(id || ''));
  if (!m) return failure(40401, '素材不存在');
  m.status = 3;
  m.recommend = false;
  store.upsertMaterial(m);
  eventService.track(config.EVENTS.ADMIN_MATERIAL_OFFLINE, { target_id: m.id, action: 'offline' }, null);
  return success({ ok: true });
}

/** 手动恢复：status=1 且重新进入推荐池（F-24 兜底）。 */
function restore(id) {
  const m = store.getMaterialById(String(id || ''));
  if (!m) return failure(40401, '素材不存在');
  m.status = 1;
  m.recommend = true;
  store.upsertMaterial(m);
  eventService.track(config.EVENTS.ADMIN_MATERIAL_RESTORE, { target_id: m.id, action: 'restore' }, null);
  return success({ ok: true });
}

/** 读取配置。 */
function getConfig() {
  return success({ materialMinScore: Number(store.getConfig().materialMinScore) });
}

/** 更新淘汰阈值：仅接受 0~5 的有限数字。 */
function setConfig(payload) {
  const value = Number(payload && payload.materialMinScore);
  if (!Number.isFinite(value) || value < 0 || value > 5) {
    return failure(40001, '阈值须为 0 到 5 的数字');
  }
  store.setConfig('materialMinScore', value);
  eventService.track(config.EVENTS.ADMIN_CONFIG_SAVE, { materialMinScore: value }, null);
  return success({ materialMinScore: value });
}

module.exports = {
  login,
  listMaterials,
  listAuditLogs,
  offline,
  restore,
  getConfig,
  setConfig
};
