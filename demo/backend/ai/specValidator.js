'use strict';

/**
 * ★规范校验器：按 content_type 做必填字段 + CP-1~CP-6 确定性校验。
 * 缺字段带 missing_fields 回喂重试 ≤2；仍失败落 ai_spec_validate_fail 事件并丢弃。
 */
const config = require('../config');
const common = require('../utils/common');
const prompt = require('./prompt');
const eventService = require('../services/eventService');

/** 空值判定：null/undefined/空白串/空数组/全空数组 视为缺失。 */
function isEmpty(value) {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0 || value.every(isEmpty);
  return false;
}

/**
 * 单轮校验。
 * @param {string} contentType 四值之一
 * @param {Object} data 结构化草稿
 * @param {Object} ctx 上下文，可含 baseYear / sensitiveText / checkSensitive / req
 * @returns {{pass:boolean, missing_fields:string[], errors:string[]}}
 */
function validate(contentType, data, ctx) {
  const context = ctx || {};
  const baseYear = Number(context.baseYear) || config.BASE_YEAR;
  const missing = [];
  const errors = [];
  const draft = data || {};

  const required = prompt.REQUIRED_FIELDS[contentType];
  if (!required) {
    return { pass: false, missing_fields: [], errors: ['未知 content_type：' + String(contentType)] };
  }
  required.forEach((field) => {
    if (isEmpty(draft[field])) missing.push(field);
  });

  /* CP-1 年份 / 距今 */
  if (contentType === 'history_event' && !missing.includes('year') && !missing.includes('years_ago')) {
    const year = common.firstNumber(draft.year);
    const ago = Number(draft.years_ago);
    if (year === null || !Number.isFinite(ago) || Math.abs(baseYear - year - ago) > 1) {
      errors.push('CP-1 年份与距今不一致（years_ago 应约等于基准年减 year，±1）');
    }
  }
  if (contentType === 'dynasty' && !missing.includes('start_year') && !missing.includes('end_year')) {
    const start = common.firstNumber(draft.start_year);
    const end = common.firstNumber(draft.end_year);
    if (start === null || end === null || start >= end) {
      errors.push('CP-1 朝代起止年份非法（须为数字且 start_year < end_year）');
    }
  }

  /* CP-2 古今地名 */
  if (contentType === 'history_event' && !missing.includes('ancient_place') && !missing.includes('modern_place')) {
    // 必填非空已覆盖；此处仅做长度下限，防止占位符蒙混
    if (String(draft.ancient_place).trim().length < 1 || String(draft.modern_place).trim().length < 1) {
      errors.push('CP-2 古地名与今地名须同时非空');
    }
  }
  if (contentType === 'geo_point') {
    const names = Array.isArray(draft.ancient_names) ? draft.ancient_names : [draft.ancient_names];
    if (names.filter((n) => !isEmpty(n)).length < 1 && !missing.includes('ancient_names')) {
      errors.push('CP-2 ancient_names 至少 1 项非空');
    }
  }

  /* CP-3 朝代六要素（必填非空已覆盖，这里检查四要素的具体性） */
  if (contentType === 'dynasty') {
    ['start_year', 'end_year', 'founder', 'last_ruler'].forEach((field) => {
      if (!missing.includes(field) && String(draft[field]).trim().length < 1) {
        errors.push('CP-3 朝代六要素缺失：' + field);
      }
    });
  }

  /* CP-4 诗词五要素 + 寿命自洽 */
  if (contentType === 'poem' && !missing.includes('author_birth_death') && !missing.includes('author_lifespan')) {
    const years = String(draft.author_birth_death).match(/\d+/g) || [];
    const lifespan = Number(draft.author_lifespan);
    if (years.length >= 2) {
      const birth = Number(years[0]);
      const death = Number(years[years.length - 1]);
      if (!Number.isFinite(lifespan) || Math.abs(death - birth - lifespan) > 1) {
        errors.push('CP-4 author_lifespan 应约等于卒年减生年（±1）');
      }
    }
    ['author_dynasty', 'writing_background', 'anecdotes'].forEach((field) => {
      if (!missing.includes(field) && String(draft[field]).trim().length < 1) {
        errors.push('CP-4 诗词要素缺失：' + field);
      }
    });
  }

  /* CP-5 地理闪动钩子 */
  if (contentType === 'geo_point' && !missing.includes('map_region_code')) {
    const code = String(draft.map_region_code).trim();
    const valid = Object.keys(config.REGION_CODE_MAP).some((name) => config.REGION_CODE_MAP[name] === code);
    if (!valid) errors.push('CP-5 map_region_code 未命中行政区字典');
  }

  /* CP-6 敏感词：由 queryService 注入 checkSensitive，避免 ai 与 audit 直接互调 */
  if (typeof context.checkSensitive === 'function' && context.sensitiveText !== undefined) {
    const result = context.checkSensitive(String(context.sensitiveText));
    if (result && result.pass === false) {
      errors.push('CP-6 敏感词命中：' + (result.hitWords || []).join('、'));
    }
  }

  return { pass: missing.length === 0 && errors.length === 0, missing_fields: missing, errors };
}

/** 规范校验失败落库（关键埋点，立即 flush）。 */
function logFail(contentType, missing, errors, attempt) {
  eventService.track(
    config.EVENTS.AI_SPEC_VALIDATE_FAIL,
    {
      content_type: contentType || 'unknown',
      missing_fields: Array.isArray(missing) ? missing : [],
      reason: Array.isArray(errors) ? errors.join(';') : '',
      attempt: Number(attempt) || 1
    },
    null
  );
}

/**
 * 生成 + 校验编排（重试 ≤2）。
 * @param {Object} ctx 含 contentType / keyword / baseYear / req 等
 * @param {Function} generateFn 接收 ctx 返回 Promise<structured>
 * @param {number} maxRetry 最大重试次数，默认 config.MAX_RETRY
 */
async function validateWithRetry(ctx, generateFn, maxRetry) {
  const context = ctx || {};
  const retries = Number.isFinite(maxRetry) ? maxRetry : config.MAX_RETRY;
  let contentType = context.contentType || 'history_event';
  let last = { pass: false, missing_fields: [], errors: [] };
  const started = Date.now();

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const genCtx = Object.assign({}, context, {
      attempt,
      missing_fields: last.missing_fields || []
    });
    let draft = null;
    try {
      draft = await generateFn(genCtx);
    } catch (err) {
      eventService.track(
        config.EVENTS.AI_GENERATE_FAIL,
        { reason: 'provider_error', message: String((err && err.message) || err), attempt },
        context.req
      );
      last = { pass: false, missing_fields: [], errors: ['provider_error'] };
      continue;
    }

    if (!draft || typeof draft !== 'object') {
      last = { pass: false, missing_fields: [], errors: ['empty_draft'] };
      continue;
    }
    if (draft.__seedSnapshot) {
      return { pass: true, snapshot: true, data: draft, contentType: draft.content_type || contentType };
    }

    contentType = draft.content_type || contentType;
    const result = validate(contentType, draft, context);
    if (result.pass) {
      return { pass: true, snapshot: false, data: draft, contentType, duration_ms: Date.now() - started };
    }
    // 每轮失败即落 ai_spec_validate_fail（含 attempt），QA 可直接核对重试次数 1~3
    logFail(contentType, result.missing_fields, result.errors, attempt + 1);
    last = result;
  }

  return {
    pass: false,
    snapshot: false,
    data: null,
    contentType,
    missing_fields: last.missing_fields || [],
    errors: last.errors || [],
    duration_ms: Date.now() - started
  };
}

module.exports = {
  validate,
  validateWithRetry,
  logFail,
  isEmpty
};
