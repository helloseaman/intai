'use strict';

/**
 * 真实 HTTP Provider（智谱 BigModel，OpenAI 兼容 /chat/completions）。
 *
 * 设计要点：
 *   - 主模型 + 兜底模型有序尝试；主模型无资源包/欠费自动切换，实际模型写回素材 aiModel。
 *   - 校验失败的 missing_fields 回喂模型重试（由 specValidator 驱动，最多 3 轮）。
 *   - 全链路失败才降级 mock，并打 __ai.degraded 标记，绝不静默假装成功。
 *   - 密钥只从 config.AI_API_KEY 读取，本文件不打印、不落盘任何密钥。
 */
const config = require('../config');
const prompt = require('./prompt');
const mockProvider = require('./mockProvider');

/** 去重后的候选模型列表：主模型优先，其后为兜底。 */
function candidateModels() {
  const list = [config.AI_MODEL].concat(config.AI_FALLBACK_MODELS || []);
  return list.filter((m, i) => m && list.indexOf(m) === i);
}

/** 从模型输出中抠出 JSON 对象字符串（容忍 ```json 包裹与前后解释文字）。 */
function extractJson(text) {
  const raw = String(text || '').replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return '';
  return raw.slice(start, end + 1);
}

/** 超时信号（Node 18+ 内置）。 */
function withTimeout(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  if (typeof timer.unref === 'function') timer.unref();
  return controller.signal;
}

/** 限流（可短暂重试后恢复）：HTTP 429 或智谱 1302/1305。 */
function isRateLimit(status, body) {
  if (status === 429) return true;
  const code = body && body.error && body.error.code;
  return ['1302', '1305'].includes(String(code));
}

/** 模型不可用（资源包/欠费/限流）错误码：换下一个模型。 */
function isModelUnavailable(status, body) {
  if (status === 402 || status === 403 || status === 429) return true;
  const code = body && body.error && body.error.code;
  return ['1113', '1110', '1302'].includes(String(code));
}

/** 可等待的 Promise sleep。 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

/** 单次请求；jsonMode=false 用于兼容不支持 response_format 的模型。 */
async function callOnce(systemPrompt, userPrompt, model, jsonMode) {
  const url = String(config.AI_BASE_URL || '').replace(/\/+$/, '') + '/chat/completions';
  const body = {
    model,
    temperature: 0.2,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ]
  };
  if (jsonMode) body.response_format = { type: 'json_object' };

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.AI_API_KEY}`
    },
    body: JSON.stringify(body),
    signal: withTimeout(config.AI_TIMEOUT_MS)
  });
  const text = await response.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch (err) { parsed = null; }
  if (!response.ok) {
    return { ok: false, status: response.status, body: parsed, text };
  }
  const content = parsed && parsed.choices && parsed.choices[0] && parsed.choices[0].message
    ? parsed.choices[0].message.content
    : '';
  return { ok: true, status: response.status, content };
}

/**
 * 依次尝试候选模型；返回 {content, model, degraded, reason}。
 * 全部失败时抛最后一个错误，由 generate() 统一降级 mock。
 */
async function callApi(systemPrompt, userPrompt) {
  const models = candidateModels();
  let lastError = null;
  const notes = [];

  // 智谱对 response_format 兼容性不一致；一律用 prompt 约束 + extractJson，
  // 避免同一模型因 400 重试而重复生成长文本（诗词类单次可达 40s）。
  for (const model of models) {
    // 主模型偶发限流时短暂退避重试，仍失败才切兜底；兜底模型限流直接跳过。
    const retryLimit = model === config.AI_MODEL ? (config.AI_RATE_LIMIT_RETRY || 0) : 0;
    for (let attempt = 0; attempt <= retryLimit; attempt++) {
      try {
        const res = await callOnce(systemPrompt, userPrompt, model, false);
        if (res.ok) {
          if (!res.content) throw new Error('AI 返回内容为空');
          return {
            content: res.content,
            model,
            degraded: model !== config.AI_MODEL,
            reason: notes.join(';')
          };
        }
        const detail = res.body && res.body.error && res.body.error.message
          ? String(res.body.error.message)
          : res.text.slice(0, 160);
        lastError = new Error('HTTP ' + res.status + ' ' + detail);
        const code = res.body && res.body.error && res.body.error.code
          ? String(res.body.error.code) : '';
        // 1113/1110 是资源包/欠费，重试无意义，直接跳出换模型。
        const hardUnavailable = ['1113', '1110'].includes(code)
          || res.status === 402 || res.status === 403;
        if (isRateLimit(res.status, res.body) && attempt < retryLimit && !hardUnavailable) {
          notes.push(model + ':限流重试' + (attempt + 1));
          await sleep((config.AI_RATE_LIMIT_BACKOFF_MS || 1500) * (attempt + 1));
          continue;
        }
        notes.push(model + ':' + detail);
        break; // 换下一个候选模型
      } catch (err) {
        lastError = err;
        if (err && err.name === 'TimeoutError') break; // 超时不重试，避免叠加 90s
      }
    }
  }
  throw lastError || new Error('AI 所有候选模型均不可用');
}

/** 拼装用户提示：带重试反馈、点位上下文，确保确定性字段可校验。 */
function buildUserPrompt(context) {
  const contentType = context.contentType || 'history_event';
  let text = `关键词：${String(context.keyword || '')}。请按 content_type=${contentType} 输出完整 JSON。`;
  const attempt = Number(context.attempt) || 0;
  if (attempt > 0) {
    const missing = (context.missing_fields || []).join('、');
    text += `\n这是第 ${attempt + 1} 轮生成。上一轮缺失或违规字段：${missing || '见规范'}。请务必补齐并修正，只输出 JSON。`;
  }
  if (context.point) {
    text += `\n地图点位：${context.point.name}，所属省份：${context.point.province || ''}。请给出该省准确的 map_region_code。`;
  }
  return text;
}

/** 降级 mock 并打标，保证可观测。 */
function degrade(context, reason) {
  return Promise.resolve(mockProvider.generate(context)).then((draft) => {
    return Object.assign(draft || {}, {
      __ai: {
        vendor: 'mock',
        model: 'mock',
        degraded: true,
        reason: String(reason || '')
      }
    });
  });
}

/** 统一 generate；任何异常降级 mock，但保留降级原因供埋点/素材标记。 */
async function generate(ctx) {
  const context = ctx || {};
  if (!config.AI_API_KEY || !config.AI_BASE_URL) {
    return degrade(context, 'missing_key_or_base_url');
  }
  try {
    const contentType = context.contentType || 'history_event';
    const systemPrompt = prompt.buildSystemPrompt(contentType);
    const result = await callApi(systemPrompt, buildUserPrompt(context));
    const jsonText = extractJson(result.content);
    if (!jsonText) throw new Error('AI 返回内容无法解析为 JSON');
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('AI 返回的 JSON 不是对象');
    }
    const out = Object.assign({ content_type: contentType }, parsed);
    out.__ai = {
      vendor: config.AI_VENDOR,
      model: result.model,
      degraded: result.degraded,
      reason: result.reason
    };
    return out;
  } catch (err) {
    const reason = String((err && err.message) || err);
    console.warn('[AI] 真实生成失败，降级 mock：' + reason);
    return degrade(context, reason);
  }
}

module.exports = {
  generate,
  callApi,
  callOnce,
  candidateModels,
  extractJson,
  withTimeout,
  isModelUnavailable,
  isRateLimit
};
