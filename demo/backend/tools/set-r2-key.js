'use strict';

/**
 * 写入 Cloudflare R2 凭据（只落密文，脚本内零字面色值）。
 *
 * 用法（明文只经环境变量传入）：
 *   R2_ACCOUNT_ID=<...> R2_ACCESS_KEY_ID=<...> R2_SECRET_ACCESS_KEY=<...> \
 *   R2_BUCKET=<...> R2_CUSTOM_DOMAIN=<...> R2_REGION=auto node tools/set-r2-key.js
 *
 * 明文不回显、不落盘、不写日志；输出仅含密文文件路径与脱敏指纹。
 * 生产必须使用自定义域名（非 r2.dev），Access Key 建议单桶最小权限。
 */
const secretBox = require('../utils/secretBox');

/** 各字段只从环境变量读取，region 空值在读取侧别名到 auto。 */
const credentials = {
  accountId: String(process.env.R2_ACCOUNT_ID || '').trim(),
  accessKeyId: String(process.env.R2_ACCESS_KEY_ID || '').trim(),
  secretAccessKey: String(process.env.R2_SECRET_ACCESS_KEY || '').trim(),
  bucket: String(process.env.R2_BUCKET || '').trim(),
  customDomain: String(process.env.R2_CUSTOM_DOMAIN || '').trim(),
  region: String(process.env.R2_REGION || '').trim()
};

/** 必填字段清单（缺一即拒绝写入，避免落半套凭据）：字段 -> 对应环境变量名。 */
const REQUIRED = {
  accountId: 'R2_ACCOUNT_ID',
  accessKeyId: 'R2_ACCESS_KEY_ID',
  secretAccessKey: 'R2_SECRET_ACCESS_KEY',
  bucket: 'R2_BUCKET'
};
const missing = Object.keys(REQUIRED).filter((key) => !credentials[key]);
if (missing.length) {
  console.error('缺少环境变量：' + missing.map((key) => REQUIRED[key]).join('、'));
  process.exit(1);
}

try {
  const file = secretBox.save('r2', JSON.stringify(credentials));
  console.log('已写入密文文件：' + file);
  console.log('凭据指纹（SHA256 前 8 位，脱敏）：' + secretBox.fingerprint('r2'));
  console.log('生产分发请使用自定义域名；region 空值/us-east-1 由读取侧别名到 auto。');
} catch (err) {
  console.error('写入失败：' + (err && err.message ? err.message : '未知错误'));
  process.exit(1);
}
