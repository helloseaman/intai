'use strict';

/**
 * 写入高德地图密钥（只落密文，脚本内零字面色值）。
 *
 * 用法（明文只经环境变量传入，不进 shell 历史文件、不进参数列表）：
 *   MAP_JS_API_KEY_PLAIN=<JS API Key> MAP_SECURITY_JSCODE_PLAIN=<安全密钥> node tools/set-map-key.js
 *
 * 约定：第一个值为 JS API Key（公开值），第二个值为 securityJsCode（仅服务端持有）。
 * 明文不回显、不落盘、不写日志；输出仅含密文文件路径与脱敏指纹。
 * securityJsCode 由后端 /_AMapService 代理在服务端追加，绝不下发前端。
 */
const secretBox = require('../utils/secretBox');

/** 从环境变量读取 JS API Key（不做任何默认值填充）。 */
const jsApiKey = String(process.env.MAP_JS_API_KEY_PLAIN || '').trim();
/** 从环境变量读取 securityJsCode（不做任何默认值填充）。 */
const securityJsCode = String(process.env.MAP_SECURITY_JSCODE_PLAIN || '').trim();

if (!jsApiKey || !securityJsCode) {
  console.error('用法：设置 MAP_JS_API_KEY_PLAIN 与 MAP_SECURITY_JSCODE_PLAIN 两个环境变量后运行本脚本');
  process.exit(1);
}

try {
  /** 两个字段一起加密落盘为 .secrets/map.enc.json，避免分次写入造成配对错位。 */
  const file = secretBox.save('map', JSON.stringify({ jsApiKey, securityJsCode }));
  console.log('已写入密文文件：' + file);
  console.log('密钥指纹（SHA256 前 8 位，脱敏）：' + secretBox.fingerprint('map'));
  console.log('安全密钥仅由服务端代理使用，不下发前端；明文未写入磁盘。');
} catch (err) {
  console.error('写入失败：' + (err && err.message ? err.message : '未知错误'));
  process.exit(1);
}
