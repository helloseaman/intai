'use strict';

/**
 * Prompt 与渲染规则：硬编码 4 类 content_type 必填字段 + CP-1~CP-6 约束，
 * 并提供 renderToText() 将结构化字段渲染为 seed 同款中文文本。
 */
const config = require('../config');

const CONTENT_TYPES = ['history_event', 'dynasty', 'poem', 'geo_point'];

/** 与 PRD 6.1 逐字对应的必填字段表。 */
const REQUIRED_FIELDS = {
  history_event: ['event_name', 'year', 'years_ago', 'ancient_place', 'modern_place', 'summary'],
  dynasty: ['dynasty_name', 'start_year', 'end_year', 'founder', 'last_ruler', 'summary'],
  poem: [
    'title',
    'author',
    'author_birth_death',
    'author_lifespan',
    'author_dynasty',
    'writing_background',
    'anecdotes',
    'full_text'
  ],
  geo_point: ['point_code', 'point_name', 'ancient_names', 'local_features', 'map_region_code', 'summary']
};

/** CP 规则描述（同时用于 prompt 与 QA 对账）。 */
const CP_RULES = {
  'CP-1': 'history_event/dynasty 年份非空合法；years_ago ≈ 基准年(2026) - year（±1）',
  'CP-2': 'history_event 的 ancient_place+modern_place 非空；geo_point 的 ancient_names ≥1 项非空',
  'CP-3': 'dynasty 的 start_year/end_year/founder/last_ruler 均非空',
  'CP-4': 'poem 的生卒/寿命/朝代/背景/轶事非空；author_lifespan ≈ 卒年-生年',
  'CP-5': 'geo_point 的 map_region_code 必须命中行政区字典 REGION_CODE_MAP',
  'CP-6': '所有类型文本须通过敏感词自动审核（由 queryService 编排 auditService 执行）'
};

/** 关键词 -> content_type 判定（架构 U2 默认规则）。 */
function detectContentType(keyword) {
  const key = String(keyword || '').trim();
  if (/朝代|王朝/.test(key) || key.includes('朝') || key.includes('代')) return 'dynasty';
  if (/诗|词|静夜思|李白|杜甫|白居易|苏轼|王维|李清照/.test(key)) return 'poem';
  return 'history_event';
}

/** 拼装 systemPrompt（httpProvider 使用；mock 亦可用于字段对照）。 */
function buildSystemPrompt(contentType) {
  const type = CONTENT_TYPES.includes(contentType) ? contentType : 'history_event';
  const fields = REQUIRED_FIELDS[type];
  return [
    '你是「课外知识地图平台」的素材生成器。请只输出一个 JSON 对象，不要输出解释文字。',
    `content_type 固定为 ${type}。`,
    `必须包含且填满以下字段：${fields.join('、')}。`,
    '所有字段值必须是中文字符串（ancient_names 为字符串数组且至少 1 项）。',
    '字段填写约束：',
    '- ' + CP_RULES['CP-1'],
    '- ' + CP_RULES['CP-2'],
    '- ' + CP_RULES['CP-3'],
    '- ' + CP_RULES['CP-4'],
    '- ' + CP_RULES['CP-5'],
    '- ' + CP_RULES['CP-6'],
    '字段格式硬约束（必须通过确定性校验，否则会被判失败并重试）：',
    '- year / years_ago / start_year / end_year / author_lifespan 只填阿拉伯数字，禁止写「年」「岁」「约」「前后」等字样，例如 year 填 "208"、author_lifespan 填 "64"。',
    '- author_birth_death 写成 "1037-1101" 这种纯数字区间，不要带「年」。',
    '- map_region_code 必须是 6 位数字行政区划代码，例如湖北省填 "420000"。',
    `基准年为 ${config.BASE_YEAR}。内容面向中小学生课外拓展，不区分年级，须准确、正向、无敏感内容。`
  ].join('\n');
}

/** 将任意值安全转为文本，空值返回空串。 */
function asText(value) {
  return value === undefined || value === null ? '' : String(value);
}

/** 将任意值安全转为数组，避免结构化字段类型异常。 */
function asList(value) {
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join('、');
  return asText(value);
}

/** 把年份或年份区间格式化为可读的中文标签。 */
function yearLabel(value) {
  const raw = asText(value);
  if (!raw) return '';
  if (raw.includes('年')) return raw;
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  return n < 0 ? `公元前${Math.abs(n)}年` : `公元${n}年`;
}

/** 结构化对象 -> 中文正文（与 seed.json 素材同款分段格式）。 */
function renderToText(structured, contentType) {
  const d = structured || {};
  switch (contentType) {
    case 'history_event': {
      const year = asText(d.year).includes('年') ? asText(d.year) : yearLabel(d.year);
      return [
        `【历史事件】${asText(d.event_name)}`,
        '',
        `● 时间：${year}，距今约 ${asText(d.years_ago)} 年。`,
        `● 古地名：${asText(d.ancient_place)}。`,
        `● 今地名：${asText(d.modern_place)}。`,
        `● 事件概述：${asText(d.summary)}`,
        '',
        `【知识卡片】${asText(d.event_name)}发生于${year}（距今约${asText(d.years_ago)}年），核心地点为${asText(d.ancient_place)}（今${asText(d.modern_place)}）。${asText(d.summary)}`
      ].join('\n');
    }
    case 'dynasty': {
      const start = yearLabel(d.start_year);
      const end = yearLabel(d.end_year);
      return [
        `【朝代】${asText(d.dynasty_name)}`,
        '',
        `● 起止年份：${start}—${end}。`,
        `● 开国君主：${asText(d.founder)}。`,
        `● 末代君主：${asText(d.last_ruler)}。`,
        `● 概述：${asText(d.summary)}`,
        '',
        `【历史脉络】${asText(d.dynasty_name)}由${asText(d.founder)}建立，末代君主为${asText(d.last_ruler)}。${asText(d.summary)}`
      ].join('\n');
    }
    case 'poem': {
      const extra = asText(d.summary) ? `\n● 补充赏析：${asText(d.summary)}` : '';
      return [
        `【诗词歌赋】${asText(d.title)}`,
        '',
        asText(d.full_text),
        '',
        `● 作者：${asText(d.author)}（${asText(d.author_birth_death)}），享年约 ${asText(d.author_lifespan)} 岁，${asText(d.author_dynasty)}。`,
        `● 写作背景：${asText(d.writing_background)}`,
        `● 名人轶事：${asText(d.anecdotes)}${extra}`,
        '',
        `【作品赏析】${asText(d.title)}为${asText(d.author_dynasty)}代${asText(d.author)}的代表作品。${asText(d.writing_background)}`
      ].join('\n');
    }
    case 'geo_point': {
      const ancient = asList(d.ancient_names);
      return [
        `【地理点位】${asText(d.point_name)}`,
        '',
        `● 古代称谓：${ancient}。`,
        `● 行政区代码：${asText(d.map_region_code)}。`,
        `● 当地特色：${asText(d.local_features)}`,
        `● 概述：${asText(d.summary)}`,
        '',
        `【地理说明】${asText(d.point_name)}（古称${ancient}）位于行政区划代码 ${asText(d.map_region_code)} 所标识的区域，${asText(d.local_features)}。${asText(d.summary)}`
      ].join('\n');
    }
    default:
      return asText(d.summary) || asText(d.content) || '';
  }
}

module.exports = {
  CONTENT_TYPES,
  REQUIRED_FIELDS,
  CP_RULES,
  detectContentType,
  buildSystemPrompt,
  renderToText
};
