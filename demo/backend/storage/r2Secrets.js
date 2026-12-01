'use strict';

/**
 * R2 凭据读取（密文箱唯一入口）。
 * 仅从 .secrets/r2.enc.json 解密读取；错误信息只描述缺失字段，绝不带出任何值。
 * 本模块不 require AWS SDK，provider=none 时完全不触达。
 */
const secretBox = require('../utils/secretBox');
/** 必填字段中文名（仅用于错误提示）。 */
const REQUIRED = [
  ['accountId', '账号 ID'],
  ['accessKeyId', 'Access Key ID'],
  ['secretAccessKey', 'Secret Access Key'],
  ['bucket', '桶名']
];

/**
 * 读取并校验 R2 凭据。
 * @returns {{accountId: string, accessKeyId: string, secretAccessKey: string, bucket: string, customDomain: string, region: string}}
 *   凭据对象；region 空值/us-east-1 别名到 auto
 * @throws {Error} 密文箱缺失、损坏或必填字段为空时抛中文错误（不含任何值）
 */
function loadR2Credentials() {
  let plain = '';
  try {
    plain = secretBox.load('r2');
  } catch (err) {
    throw new Error('R2 凭据密文损坏，请重新运行 tools/set-r2-key.js 写入');
  }
  if (!plain) {
    throw new Error('R2 凭据缺失：请先用 tools/set-r2-key.js 写入密文箱，或将 ASSET_STORAGE_PROVIDER 设为 none');
  }
  let obj = null;
  try {
    obj = JSON.parse(plain);
  } catch (err) {
    throw new Error('R2 凭据格式非法，请重新写入密文箱');
  }
  if (!obj || typeof obj !== 'object') throw new Error('R2 凭据格式非法，请重新写入密文箱');
  const missing = REQUIRED.filter((pair) => !String(obj[pair[0]] || '').trim()).map((pair) => pair[1]);
  if (missing.length) throw new Error('R2 凭据缺少字段：' + missing.join('、'));
  const regionRaw = String(obj.region || '').trim().toLowerCase();
  return {
    accountId: String(obj.accountId).trim(),
    accessKeyId: String(obj.accessKeyId).trim(),
    secretAccessKey: String(obj.secretAccessKey).trim(),
    bucket: String(obj.bucket).trim(),
    customDomain: String(obj.customDomain || '').trim(),
    region: (!regionRaw || regionRaw === 'us-east-1') ? 'auto' : regionRaw
  };
}

module.exports = { loadR2Credentials, REQUIRED };
