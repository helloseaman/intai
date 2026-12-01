'use strict';

/**
 * 内置敏感词表 + 匹配器。接口 check(text) -> {pass, hitWords}，可无痛替换为 DFA 组件。
 * 覆盖「素材入库前 + 评论提交前」两处调用点，命中统一返回 41001「内容不合规」。
 */
const WORDS = [
  '赌博',
  '赌场',
  '博彩',
  '毒品',
  '吸毒',
  '贩毒',
  '色情',
  '淫秽',
  '嫖娼',
  '暴力',
  '血腥',
  '凶杀',
  '诈骗',
  '传销',
  '非法集资',
  '法轮功',
  '邪教',
  '敏感词',
  '敏感信息',
  '违规词',
  '违规内容',
  '不当言论',
  '违禁品',
  '代开发票',
  '刷单',
  '辱骂',
  '傻逼',
  '妈的',
  '操你妈',
  'fuck',
  'shit',
  '走私',
  '军火',
  '黑客攻击'
];

/** 检测文本；非字符串安全转字符串。 */
function check(text) {
  const content = String(text === undefined || text === null ? '' : text);
  const hitWords = [];
  for (const word of WORDS) {
    if (content.includes(word) && !hitWords.includes(word)) hitWords.push(word);
  }
  return { pass: hitWords.length === 0, hitWords };
}

module.exports = { WORDS, check };
