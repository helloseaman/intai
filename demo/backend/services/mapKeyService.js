'use strict';

/**
 * JS API Key 会话级密文封装（路径 A）。
 *
 * 只封装公开的 JS API Key：每请求 12 字节随机 IV + AES-256-GCM + 固定 AAD，
 * 用部署期注入的 KM_CLIENT_KEY（base64 解码为 32 字节）加密。
 * securityJsCode 绝不进入本模块、绝不进入响应。
 * 安全边界说明：前端解密逻辑与封装密钥随前端部署，只防代码库硬编码/静态扫描；
 * 运行时安全依赖高德域名白名单 + 配额告警 + securityJsCode 服务端代理。
 */
const crypto = require('node:crypto');
const config = require('../config');
const mapSecrets = require('../utils/mapSecrets');

/** 加解密双方约定的固定附加认证数据（AAD），逐字与前端 map-key.js 一致。 */
const AAD_TEXT = 'km-map-sdk-v1';
/** 认证加密算法标识，与前端一致。 */
const ALG = 'aes-256-gcm';
/** 封装密钥要求的字节数（AES-256）。 */
const KEY_BYTES = 32;
/** 随机数字节数（GCM 标准 96 位 IV）。 */
const IV_BYTES = 12;

/**
 * 解析并校验前端封装密钥（只从 env 读取，不落盘、不打印）。
 * @returns {Buffer|null} 32 字节密钥；缺失或格式非法返回 null
 */
function clientKeyBytes() {
  const raw = String(config.KM_CLIENT_KEY || '').trim();
  if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return null;
  const bytes = Buffer.from(raw, 'base64');
  return bytes.length === KEY_BYTES ? bytes : null;
}

/**
 * 生成一次性的 JS API Key 密文封装。
 * 无密文箱 / 无合法 KM_CLIENT_KEY / 加密异常时返回 null，由路由降级 offline/unavailable。
 * @returns {{v: number, alg: string, iv: string, tag: string, data: string}|null}
 *   keyCipher（base64 字段）；不可用返回 null
 */
function issueKeyCipher() {
  const jsApiKey = mapSecrets.readJsApiKey();
  const key = clientKeyBytes();
  if (!jsApiKey || !key) return null;
  try {
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALG, key, iv);
    cipher.setAAD(Buffer.from(AAD_TEXT, 'utf8'));
    const data = Buffer.concat([cipher.update(jsApiKey, 'utf8'), cipher.final()]);
    return {
      v: 1,
      alg: ALG,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64')
    };
  } catch (err) {
    // 绝不打印 err（可能含密钥片段），直接降级。
    return null;
  }
}

module.exports = { issueKeyCipher, clientKeyBytes, AAD_TEXT, ALG };
