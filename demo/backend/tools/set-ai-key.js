'use strict';

/**
 * 写入 AI API Key（只落密文）。
 *
 * 用法：
 *   set AI_API_KEY_PLAIN=<你的key> && node tools/set-ai-key.js
 *   或：node tools/set-ai-key.js <你的key>   （会留在 shell 历史，不推荐）
 *
 * 明文只经环境变量传入；脚本不回显、不落盘、不写入日志。
 */
const secretBox = require('../utils/secretBox');

const PLAIN = process.env.AI_API_KEY_PLAIN || process.argv[2] || '';

if (!PLAIN) {
  console.error('用法：设置 AI_API_KEY_PLAIN 环境变量后运行 node tools/set-ai-key.js');
  process.exit(1);
}

try {
  const file = secretBox.save('ai', PLAIN.trim());
  console.log('已写入密文文件：' + file);
  console.log('密钥指纹（SHA256 前 8 位）：' + secretBox.fingerprint('ai'));
  console.log('明文未写入磁盘；解密需本机同用户，或显式设置 KM_MASTER_KEY。');
} catch (err) {
  console.error('写入失败：' + (err && err.message ? err.message : err));
  process.exit(1);
}
