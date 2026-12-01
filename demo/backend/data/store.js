'use strict';

/**
 * 存储门面（v1.2）：按 STORE_DRIVER 分发到具体驱动，业务层/services 只认本模块契约。
 *
 *   STORE_DRIVER=json（默认）→ store-json.js（同步 API，QA 49 条原样全绿）
 *   STORE_DRIVER=pg           → store-pg-mirror.js（PG 权威源 + 内存镜像，同步 API）
 *
 * 设计要点：
 *  - 默认 json，行为与迁移前完全一致，保证零回归；
 *  - pg 模式用镜像层把 PG 全量装载到内存，对外保持同步契约，业务层零改动；
 *    写操作同步更内存 + 异步串行写穿 PG（store-pg.js），PG 为权威源；
 *  - getSeed() 是只读种子，两种驱动都直接读 seed.json（地图前端直接消费），不走 DB。
 */

const config = require('../config');

const driver = String(process.env.STORE_DRIVER || 'json').toLowerCase();
let impl;

if (driver === 'pg') {
  impl = require('./store-pg-mirror');
} else if (driver === 'json') {
  impl = require('./store-json');
} else {
  throw new Error('[store] 未知 STORE_DRIVER=' + driver + '（仅支持 json|pg）');
}

if (process.env.KM_VERBOSE === '1') {
  console.log('[store] driver=' + driver);
}

module.exports = impl;
