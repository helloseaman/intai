'use strict';

/**
 * 将 PostgreSQL 连接串加密写入本地保险箱（.secrets/pg.enc.json，0600）。
 *
 * 用法：
 *   set PG_URL_PLAIN=postgresql://user:pwd@host:5432/db?options=-csearch_path%3Dkm_demo
 *   node demo/backend/tools/set-pg-url.js
 *
 * 明文绝不写入代码/文档/日志；仅本机密文落盘。跨机器须显式注入 KM_MASTER_KEY。
 */
const crypto = require('node:crypto');
const secretBox = require('../utils/secretBox');

const plain = process.env.PG_URL_PLAIN || '';
if (!plain) {
  console.error('[set-pg-url] 缺少环境变量 PG_URL_PLAIN');
  process.exit(1);
}
if (!/^postgres(ql)?:\/\//.test(plain)) {
  console.error('[set-pg-url] 连接串须以 postgresql:// 开头（不要用 jdbc: 前缀）');
  process.exit(1);
}

const file = secretBox.save('pg', plain);
const fp = crypto.createHash('sha256').update(plain).digest('hex').slice(0, 8);
console.log('[set-pg-url] 已加密写入:', file);
console.log('[set-pg-url] 连接串指纹(SHA256前8位):', fp, '长度:', plain.length);
console.log('[set-pg-url] 提示：明文不会再回显，请自行保管。');
