'use strict';

/**
 * 后台路由：除 login 外全部经 auth.preHandler 鉴权；统一 {code,msg,data}。
 * 注意：/api/admin/topics/sort 必须注册在 /api/admin/topics/:id 之前。
 */
const auth = require('../middleware/auth');
const adminService = require('../services/adminService');
const topicService = require('../services/topicService');
const collectService = require('../services/collectService');

const AUTH = { preHandler: auth.preHandler };

/** service 结果 -> 统一响应。 */
function sendResult(reply, result) {
  if (!result.ok) return reply.fail(result.code, result.msg, result.data);
  return reply.ok(result.data);
}

/** 注册后台管理相关 API 路由（登录、素材上下线、话题与配置维护）。 */
function register(app) {
  /* 登录（免鉴权） */
  app.post('/api/admin/login', async (req, reply) => {
    const body = req.body || {};
    return sendResult(reply, adminService.login(body.username, body.password));
  });

  /* 素材列表（筛选 + 分页） */
  app.get('/api/admin/materials', AUTH, async (req, reply) => {
    return sendResult(reply, adminService.listMaterials(req.query || {}));
  });

  /* 审核日志（分页） */
  app.get('/api/admin/audit-logs', AUTH, async (req, reply) => {
    return sendResult(reply, adminService.listAuditLogs(req.query || {}));
  });

  /* 下架 / 恢复 */
  app.post('/api/admin/material/:id/offline', AUTH, async (req, reply) => {
    return sendResult(reply, adminService.offline(req.params.id));
  });
  app.post('/api/admin/material/:id/restore', AUTH, async (req, reply) => {
    return sendResult(reply, adminService.restore(req.params.id));
  });

  /* 话题 CRUD —— sort 先于 :id 注册 */
  app.get('/api/admin/topics', AUTH, async (req, reply) => {
    return sendResult(reply, topicService.list(undefined, false));
  });
  app.post('/api/admin/topics', AUTH, async (req, reply) => {
    return sendResult(reply, topicService.create(req.body || {}));
  });
  app.put('/api/admin/topics/sort', AUTH, async (req, reply) => {
    return sendResult(reply, topicService.sort((req.body || {}).ids));
  });
  app.put('/api/admin/topics/:id', AUTH, async (req, reply) => {
    return sendResult(reply, topicService.update(req.params.id, req.body || {}));
  });
  app.delete('/api/admin/topics/:id', AUTH, async (req, reply) => {
    return sendResult(reply, topicService.remove(req.params.id));
  });

  /**
   * 手工录入抖/B/快链接索引（仅索引，不抓字节）；唯一键重复第二次拒绝。
   * @param {object} req 请求体 {platform,platform_item_id,source_url,title,cover_url,summary}
   * @param {object} reply Fastify 回复
   * @returns {Promise<object>} {code,msg,data}
   */
  app.post('/api/admin/collect-items', AUTH, async (req, reply) => {
    return sendResult(reply, collectService.manualCollect(req.body || {}, req));
  });

  /**
   * 版权/合规下架：软删采集条目 + 素材下线 + 索引/封面引用移除 + 埋点（带 trace）。
   * @param {object} req 请求体 {platform,platform_item_id,reason} 或 {material_id,reason}
   * @param {object} reply Fastify 回复
   * @returns {Promise<object>} {code,msg,data}
   */
  app.post('/api/admin/takedown', AUTH, async (req, reply) => {
    return sendResult(reply, collectService.takedown(req.body || {}, req));
  });

  /* 系统配置 */
  app.get('/api/admin/config', AUTH, async (req, reply) => {
    return sendResult(reply, adminService.getConfig());
  });
  app.put('/api/admin/config', AUTH, async (req, reply) => {
    return sendResult(reply, adminService.setConfig(req.body || {}));
  });
}

module.exports = { register };
