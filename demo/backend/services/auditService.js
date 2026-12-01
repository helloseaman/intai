'use strict';

/**
 * 自动审核编排：素材入库前 + 评论提交前两处敏感词校验，通过/驳回均写 auditLogs[] 并埋点。
 */
const config = require('../config');
const store = require('../data/store');
const sensitiveWords = require('../words/sensitiveWords');
const eventService = require('./eventService');

/** 汇总待审文本：字符串直接用，对象取 title/content/summary。 */
function collectText(material) {
  if (typeof material === 'string') return material;
  const m = material || {};
  return [m.title, m.content, m.summary].filter((x) => x !== undefined && x !== null).join('\n');
}

/** 写审核日志 + 埋点。 */
function logResult(result, reason, hitWords, bizType, sourceKey, extra, req) {
  store.addAuditLog({
    sourceKey: sourceKey || '',
    result: result,
    reason: reason || '',
    hitWords: Array.isArray(hitWords) ? hitWords.join(',') : String(hitWords || ''),
    bizType: bizType
  });
  const eventName = result === 'pass' ? config.EVENTS.AUDIT_PASS : config.EVENTS.AUDIT_REJECT;
  eventService.track(
    eventName,
    Object.assign({ biz_type: bizType, source_key: sourceKey || '', reason: reason || '' }, extra || {}),
    req
  );
}

/** 素材入库前审核。 */
function checkMaterial(material, ctx) {
  const context = ctx || {};
  const hit = sensitiveWords.check(collectText(material));
  const sourceKey = typeof material === 'object' && material ? material.sourceKey || material.title || '' : '';
  logResult(
    hit.pass ? 'pass' : 'reject',
    hit.pass ? '' : '命中敏感词：' + hit.hitWords.join('、'),
    hit.hitWords,
    'material',
    sourceKey,
    { material_id: material && material.id ? material.id : '' },
    context.req
  );
  return { pass: hit.pass, hitWords: hit.hitWords };
}

/** 评论提交前审核（不落库，命中由 interactionService 返回 41001）。 */
function checkComment(text, ctx) {
  const context = ctx || {};
  const hit = sensitiveWords.check(text);
  logResult(
    hit.pass ? 'pass' : 'reject',
    hit.pass ? '' : '命中敏感词：' + hit.hitWords.join('、'),
    hit.hitWords,
    'comment',
    context.sourceKey || '',
    { material_id: context.materialId || '' },
    context.req
  );
  return { pass: hit.pass, hitWords: hit.hitWords };
}

module.exports = { checkMaterial, checkComment, collectText, logResult };
