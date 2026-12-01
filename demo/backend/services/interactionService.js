'use strict';

/**
 * 互动服务：点赞/评分/收藏/评论，userToken 幂等去重；评论前置敏感词；评分触发低分淘汰。
 */
const config = require('../config');
const common = require('../utils/common');
const store = require('../data/store');
const recommendService = require('./recommendService');
const auditService = require('./auditService');
const eventService = require('./eventService');

/** 构造互动接口统一成功响应体。 */
function success(data) {
  return { ok: true, data };
}

/** 构造互动接口统一失败响应体。 */
function failure(code, msg, data) {
  return { ok: false, code, msg, data: data || null };
}

/** 取可见素材，不存在返回 null。 */
function visibleMaterial(id) {
  const m = store.getMaterialById(String(id || ''));
  if (!m || m.isDelete || m.status !== 1 || m.material_valid !== true) return null;
  return m;
}

/** 点赞：同一 userToken 只生效一次。 */
function like(id, userToken) {
  const m = visibleMaterial(id);
  if (!m) return failure(40401, '素材不存在');
  const token = String(userToken || 'anonymous');
  const liked = Array.isArray(m.likedUsers) ? m.likedUsers : [];
  if (!liked.includes(token)) {
    liked.push(token);
    m.likedUsers = liked;
    m.likeCount = liked.length;
    store.upsertMaterial(m);
    eventService.track(config.EVENTS.LIKE_CLICK, { material_id: m.id, value: 1 }, null);
  }
  return success({ likeCount: m.likeCount, liked: true });
}

/** 评分：1..5，覆盖旧值，越界 40001，低于阈值触发 F-24 淘汰。 */
function rate(id, userToken, score) {
  const m = visibleMaterial(id);
  if (!m) return failure(40401, '素材不存在');
  const value = Number(score);
  if (!Number.isFinite(value) || value < 1 || value > 5 || Math.floor(value) !== value) {
    return failure(40001, '评分须为 1 到 5 的整数');
  }
  const token = String(userToken || 'anonymous');
  const rated = Object.assign({}, m.ratedUsers || {});
  rated[token] = value;
  m.ratedUsers = rated;
  m.rateCount = Object.keys(rated).length;
  m.scoreSum = Object.keys(rated).reduce((sum, key) => sum + Number(rated[key]), 0);
  const avgScore = common.round1(m.scoreSum / m.rateCount);
  const finalScore = recommendService.calcScore(m);
  const threshold = Number(store.getConfig().materialMinScore) || config.MATERIAL_MIN_SCORE_DEFAULT;

  if (m.recommend && finalScore < threshold) {
    recommendService.eliminate(m);
  } else {
    store.upsertMaterial(m);
  }
  eventService.track(
    config.EVENTS.SCORE_SUBMIT,
    { material_id: m.id, value, avg_score: avgScore, final_score: finalScore },
    null
  );
  return success({
    scoreSum: m.scoreSum,
    rateCount: m.rateCount,
    avgScore,
    recommend: m.recommend
  });
}

/** 收藏：同一 userToken 幂等切换。 */
function collect(id, userToken) {
  const m = visibleMaterial(id);
  if (!m) return failure(40401, '素材不存在');
  const token = String(userToken || 'anonymous');
  const collected = Array.isArray(m.collectedUsers) ? m.collectedUsers : [];
  const idx = collected.indexOf(token);
  let isCollected = false;
  if (idx >= 0) {
    collected.splice(idx, 1);
  } else {
    collected.push(token);
    isCollected = true;
  }
  m.collectedUsers = collected;
  m.collectCount = collected.length;
  store.upsertMaterial(m);
  eventService.track(config.EVENTS.COLLECT_CLICK, { material_id: m.id, value: isCollected ? 1 : 0 }, null);
  return success({ collectCount: m.collectCount, collected: isCollected });
}

/** 评论：前置敏感词校验，命中返回 41001 且不落库。 */
function comment(id, userToken, content) {
  const m = visibleMaterial(id);
  if (!m) return failure(40401, '素材不存在');
  const text = String(content || '').trim().slice(0, 500);
  if (!text) return failure(40001, '评论内容不能为空');

  const audit = auditService.checkComment(text, { materialId: m.id, sourceKey: m.sourceKey });
  if (!audit.pass) {
    eventService.track(
      config.EVENTS.COMMENT_BLOCKED,
      { material_id: m.id, reason: audit.hitWords.join('、') },
      null
    );
    return failure(41001, '内容不合规');
  }

  const c = {
    id: common.randomId('c'),
    userToken: String(userToken || 'anonymous'),
    content: text,
    status: 1,
    hitWord: '',
    createTime: common.nowISO()
  };
  const comments = Array.isArray(m.comments) ? m.comments : [];
  comments.push(c);
  m.comments = comments;
  store.upsertMaterial(m);
  eventService.track(config.EVENTS.COMMENT_SUBMIT, { material_id: m.id }, null);
  return success({ comment: c });
}

/** 评论列表：仅返回 status=1。 */
function comments(id) {
  const m = visibleMaterial(id);
  if (!m) return failure(40401, '素材不存在');
  const list = (m.comments || []).filter((c) => Number(c.status) === 1);
  return success({ list });
}

module.exports = { like, rate, collect, comment, comments };
