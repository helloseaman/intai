'use strict';

/**
 * AI Provider 可插拔入口：按 AI_MODE + AI_API_KEY 选择 mock / http，统一 generate(ctx) 契约。
 */
const config = require('../config');
const mockProvider = require('./mockProvider');
const httpProvider = require('./httpProvider');

/** 选择实际 provider（http 需同时具备 key 与 baseUrl，否则 mock）。 */
function select() {
  if (config.AI_MODE === 'http' && config.AI_API_KEY && config.AI_BASE_URL) {
    return httpProvider;
  }
  return mockProvider;
}

/** 统一生成入口。__spec_fail__ 为确定性调试钩子，永远走 mock，不受网络影响。 */
async function generate(ctx) {
  const context = ctx || {};
  if (String(context.keyword || '') === '__spec_fail__') {
    return mockProvider.generate(context);
  }
  return select().generate(context);
}

module.exports = { generate, select };
