'use strict';

/**
 * 本地密钥保险箱：AES-256-GCM 加密，密文落盘，明文绝不写入项目文件。
 *
 * 主密钥优先级：
 *   1) process.env.KM_MASTER_KEY（跨机器迁移时显式提供）
 *   2) 机器绑定派生：hostname + 用户名 + 项目固定盐（本机同用户可解，换机不可解）
 *
 * 安全边界（Demo 级）：防明文泄露、防误提交；不等同于 KMS/HSM。
 * 生产应改用环境变量注入或云密钥管理服务，并把 .secrets/ 排除出版本库。
 * Vercel 部署边界：部署包不携带密文箱（.vercelignore 排除 .secrets/），密钥经环境变量
 * 注入（PG_URL / AI_API_KEY / MAP_JS_API_KEY / MAP_SECURITY_JS_CODE 等），env 优先级
 * 在各消费模块（store-pg / config / mapSecrets）内部实现，本模块保持零感知。
 */
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const SECRETS_DIR = path.resolve(__dirname, '..', '.secrets');
const ALG = 'aes-256-gcm';
const VERSION = 1;

/** 派生 32 字节主密钥。 */
function deriveKey() {
  const explicit = process.env.KM_MASTER_KEY;
  const material = explicit
    ? String(explicit)
    : [os.hostname(), os.userInfo().username, 'yingtaiwenmai-demo-secretbox'].join('|');
  return crypto.scryptSync(material, 'km-secretbox-v1', 32);
}

/** 加密明文，返回可 JSON 序列化的载荷。 */
function encrypt(plain) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey();
  const cipher = crypto.createCipheriv(ALG, key, iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return {
    v: VERSION,
    alg: ALG,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
    updated_at: new Date().toISOString()
  };
}

/** 解密载荷；完整性校验失败或版本不符一律抛错，不返回半成品。 */
function decrypt(payload) {
  if (!payload || payload.v !== VERSION || payload.alg !== ALG) {
    throw new Error('密钥文件版本或算法不支持');
  }
  const key = deriveKey();
  const decipher = crypto.createDecipheriv(
    ALG,
    key,
    Buffer.from(payload.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  const out = Buffer.concat([
    decipher.update(Buffer.from(payload.data, 'base64')),
    decipher.final()
  ]);
  return out.toString('utf8');
}

/** 密文文件名白名单，防路径穿越。 */
function secretPath(name) {
  const safe = String(name || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safe) throw new Error('密钥名非法');
  return path.join(SECRETS_DIR, safe + '.enc.json');
}

/** 写入密文文件（权限 0600）。 */
function save(name, plain) {
  const file = secretPath(name);
  if (!fs.existsSync(SECRETS_DIR)) fs.mkdirSync(SECRETS_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(encrypt(plain), null, 2) + '\n', { mode: 0o600 });
  return file;
}

/** 读取并解密；文件不存在返回空串，损坏则抛错。 */
function load(name) {
  const file = secretPath(name);
  if (!fs.existsSync(file)) return '';
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  return decrypt(payload);
}

/** 仅用于诊断：返回脱敏指纹，绝不返回明文。 */
function fingerprint(name) {
  const plain = load(name);
  if (!plain) return '';
  return crypto.createHash('sha256').update(plain).digest('hex').slice(0, 8);
}

module.exports = { encrypt, decrypt, save, load, fingerprint, SECRETS_DIR };
