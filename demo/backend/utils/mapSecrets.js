'use strict';

/**
 * 高德密钥读取（密文箱与 env 双通道）。
 *
 * 责任边界：本模块读取 .secrets/map.enc.json 解密，或直读环境变量（Vercel 部署）；
 * 不打印、不回显、不写日志；密文箱/env 均不可用或字段缺失时一律返回空串或 null，
 * 由调用方降级为 offline，绝不把明文泄露到错误链。
 * securityJsCode 只允许后端代理模块读取，禁止出现在任何响应体/响应头中。
 */
const secretBox = require('./secretBox');

/**
 * 读取完整地图密钥对象。
 * 优先级：环境变量（MAP_JS_API_KEY + MAP_SECURITY_JS_CODE，两者必须成对，缺任一回落密文箱）
 *        > 本地密文箱 .secrets/map.enc.json。
 * Vercel 等无密文文件的部署环境走 env 直读；本地开发不设 env 则回落密文箱，行为不变。
 * 密钥明文不打印、不回显、不写日志；env 与密文都不可用时返回 null，由调用方降级 offline。
 * @returns {{jsApiKey: string, securityJsCode: string}|null} 密钥对象；未写入/损坏/字段不全时返回 null
 */
function readMapSecret() {
  // env 直读分支：两值成对才生效（缺任一视为未配置，避免半套密钥错配，与密文箱配对语义一致）。
  const envJsApiKey = String(process.env.MAP_JS_API_KEY || '').trim();
  const envSecurityJsCode = String(process.env.MAP_SECURITY_JS_CODE || '').trim();
  if (envJsApiKey && envSecurityJsCode) {
    return { jsApiKey: envJsApiKey, securityJsCode: envSecurityJsCode };
  }
  let plain = '';
  try {
    plain = secretBox.load('map');
  } catch (err) {
    return null;
  }
  if (!plain) return null;
  let obj = null;
  try {
    obj = JSON.parse(plain);
  } catch (err) {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const jsApiKey = String(obj.jsApiKey || '').trim();
  const securityJsCode = String(obj.securityJsCode || '').trim();
  // 两个字段必须成对存在：缺 securityJsCode 时 JS Key 无法走官方代理机制，宁可整体降级。
  if (!jsApiKey || !securityJsCode) return null;
  return { jsApiKey, securityJsCode };
}

/**
 * 读取 JS API Key（公开值，仅用于封装后下发前端）。
 * @returns {string} JS API Key；不可用返回空串
 */
function readJsApiKey() {
  const secret = readMapSecret();
  return secret ? secret.jsApiKey : '';
}

/**
 * 读取安全密钥（仅服务端代理追加使用，绝不下发）。
 * @returns {string} securityJsCode；不可用返回空串
 */
function readSecurityJsCode() {
  const secret = readMapSecret();
  return secret ? secret.securityJsCode : '';
}

module.exports = { readMapSecret, readJsApiKey, readSecurityJsCode };
