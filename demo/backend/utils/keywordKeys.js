'use strict';

/**
 * 关键词规范化与缓存别名键构造工具。
 *
 * 目的：把「介绍下霍去病 / 霍去病是谁 / 霍将军」等不同表述收敛到同一个素材，
 * 使推荐池可在调用 LLM 之前直接命中，避免重复生成与重复入库。
 * 本模块为纯函数集合，无 IO、无外部依赖，可被 json / pg 两种存储驱动共用。
 */

/** 单个缓存键最大字符数（UTF-16 码元，中文按 1 计）。 */
const MAX_KEY_LENGTH = 50;

/** 单条素材最多保留的缓存键数量，防止结构化字段无限膨胀。 */
const MAX_KEY_COUNT = 12;

/** 结构化对象递归提取别名的最大深度，防止深层嵌套或异常数据拖慢匹配。 */
const MAX_EXTRACT_DEPTH = 3;

/** 常见询问前缀：按语义去重，长词优先剥离。 */
const QUERY_PREFIXES = [
  '请帮我介绍一下', '请帮我介绍下', '帮我介绍一下', '帮我介绍下',
  '麻烦介绍一下', '麻烦介绍下', '请介绍一下', '请介绍下',
  '介绍一下', '介绍下', '请介绍', '帮我介绍', '介绍',
  '请讲讲', '请说说', '讲一下', '说一下', '讲讲', '说说',
  '告诉我', '请问一下', '请问', '查询一下', '查询', '查找', '搜索',
  '什么是', '谁是啊'
];

/** 常见询问后缀：按语义去重，长词优先剥离。 */
const QUERY_SUFFIXES = [
  '的相关内容', '的相关介绍', '的相关资料', '的相关信息', '的相关故事',
  '是怎么回事', '是什么人', '是什么', '是谁', '的故事', '的介绍',
  '的简介', '的资料', '怎么读', '有哪些', '有什么', '简介', '资料'
];

/** 结构化对象中可视为别名的字段名（大小写敏感，覆盖四类内容规范）。 */
const ALIAS_FIELDS = [
  'event_name', 'dynasty_name', 'poem_title', 'title', 'point_name', 'name',
  'ancient_names', 'historical_names', 'other_names', 'alias', 'aliases',
  'aka', 'keywords', 'route_keywords', 'source_key', 'sourceKey'
];

/** 长词优先，避免「介绍」先于「介绍一下」命中导致残留。 */
const SORTED_PREFIXES = QUERY_PREFIXES.slice().sort((a, b) => b.length - a.length);
const SORTED_SUFFIXES = QUERY_SUFFIXES.slice().sort((a, b) => b.length - a.length);

/**
 * 规范化关键词：去首尾空格、剥离常见询问前后缀、转小写、合并空白。
 *
 * 典型转换：'介绍下霍去病' -> '霍去病'；'霍去病是谁' -> '霍去病'；
 * '  请介绍一下 霍去病 的故事  ' -> '霍去病'。
 * 若剥离后为空串（如输入恰好等于某个前缀），退回剥离前的规范化结果，避免丢键。
 *
 * @param {string|null|undefined} text 原始关键词，非字符串会先转字符串。
 * @returns {string} 规范化后的关键词；输入为空时返回空串。
 */
function normalizeKeyword(text) {
  const collapse = (s) => String(s || '').trim().replace(/\s+/g, ' ');
  let value = collapse(text).toLowerCase();
  if (!value) return '';
  const before = value;

  // 最多剥离 3 轮，兼容「请介绍下介绍一下XX」这类叠加表述。
  for (let i = 0; i < 3; i += 1) {
    let changed = false;
    for (const prefix of SORTED_PREFIXES) {
      if (value.startsWith(prefix)) {
        value = collapse(value.slice(prefix.length));
        changed = true;
        break;
      }
    }
    if (!changed || !value) break;
  }
  for (let i = 0; i < 3; i += 1) {
    let changed = false;
    for (const suffix of SORTED_SUFFIXES) {
      if (value.endsWith(suffix)) {
        value = collapse(value.slice(0, -suffix.length));
        changed = true;
        break;
      }
    }
    if (!changed || !value) break;
  }

  return value || before;
}

/**
 * 构造素材的可命中缓存键数组。
 *
 * 包含：原始关键词、规范化关键词、标题、标题规范化词，以及结构化对象里
 * 别名类字段（event_name / dynasty_name / poem_title / point_name / name / title 等）
 * 的字符串值（支持字符串、数组、对象递归提取）。所有键去重、过滤空值，
 * 单个键不超过 50 字，总数不超过 12 个。
 *
 * @param {string|null|undefined} keyword 用户原始提问关键词。
 * @param {Object|null|undefined} structured AI 结构化输出对象。
 * @param {string|null|undefined} title 素材标题（由 queryService.deriveTitle 推导）。
 * @returns {string[]} 去重后的缓存键数组，永远返回数组。
 */
function buildCacheKeys(keyword, structured, title) {
  const keys = [];

  /** 安全追加一个键：截断、去空白、大小写不敏感去重、限量。 */
  const add = (raw) => {
    if (raw === null || raw === undefined) return;
    let text = String(raw).trim().replace(/\s+/g, ' ').slice(0, MAX_KEY_LENGTH);
    if (!text || keys.length >= MAX_KEY_COUNT) return;
    const lower = text.toLowerCase();
    if (keys.some((k) => k.toLowerCase() === lower)) return;
    keys.push(text);
  };

  add(keyword);
  add(normalizeKeyword(keyword));
  add(title);
  add(normalizeKeyword(title));

  const visited = new Set();

  /** 递归提取别名字符串；数组与对象逐层展开，对象循环引用直接跳过。 */
  const collect = (value, depth) => {
    if (keys.length >= MAX_KEY_COUNT || depth > MAX_EXTRACT_DEPTH) return;
    if (typeof value === 'string') {
      add(value);
      const normalized = normalizeKeyword(value);
      if (normalized && normalized.toLowerCase() !== value.trim().toLowerCase()) add(normalized);
      return;
    }
    if (value === null || value === undefined) return;
    if (typeof value !== 'object') return;
    if (visited.has(value)) return;
    visited.add(value);
    const children = Array.isArray(value) ? value : Object.keys(value).map((k) => value[k]);
    for (const child of children) {
      collect(child, depth + 1);
      if (keys.length >= MAX_KEY_COUNT) break;
    }
  };

  if (structured && typeof structured === 'object') {
    for (const field of ALIAS_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(structured, field)) continue;
      collect(structured[field], 0);
      if (keys.length >= MAX_KEY_COUNT) break;
    }
  }

  return keys;
}

module.exports = { normalizeKeyword, buildCacheKeys };
