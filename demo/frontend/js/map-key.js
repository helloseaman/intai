/**
 * 地图 SDK Key 前端解密（WebCrypto AES-GCM，零新增依赖）。
 *
 * 安全边界如实说明：解密逻辑与封装密钥随前端部署，DevTools 可读；
 * 解密得到的 JS API Key 本就是公开值（写在 script src 里，靠高德域名白名单限滥用）。
 * 本模块只提升「代码库防硬编码 / 防静态扫描」能力，不提升运行时安全性。
 * securityJsCode 绝不在本模块出现，也绝不下发前端。
 */
(function (global) {
  'use strict';

  /** 加解密双方约定的固定 AAD，逐字与后端 mapKeyService.js 一致。 */
  var AAD_TEXT = 'km-map-sdk-v1';

  /**
   * Base64 字符串转字节数组；非法字符或空串直接拒绝。
   * @param {string} text Base64 文本
   * @returns {Uint8Array} 解码后的字节
   */
  function base64ToBytes(text) {
    var raw = String(text || '').trim();
    if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new Error('封装密钥格式非法');
    var binary = global.atob(raw);
    var out = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }

  /**
   * 解密后端下发的 JS API Key 密文封装。
   * @param {{v:number,alg:string,iv:string,tag:string,data:string}} cipher 后端 keyCipher
   * @param {string} keyB64 部署期注入的 KM_CLIENT_KEY_B64（base64，32 字节）
   * @returns {Promise<string>} JS API Key 明文（公开值，仅用于 script src）
   * @throws {Error} 密文版本/算法/字段非法、密钥非法或校验失败时抛统一中文错误，不回显密文
   */
  function decryptJsApiKey(cipher, keyB64) {
    return Promise.resolve().then(function () {
      var c = cipher || {};
      if (c.v !== 1 || c.alg !== 'aes-256-gcm' || !c.iv || !c.tag || !c.data) {
        throw new Error('地图 SDK 密文格式非法');
      }
      var keyBytes = base64ToBytes(keyB64);
      if (keyBytes.length !== 32) throw new Error('地图 SDK 封装密钥长度非法');
      if (!global.crypto || !global.crypto.subtle) throw new Error('当前环境不支持 WebCrypto');
      // WebCrypto 要求认证标签紧跟在密文字节后；后端按标准 GCM 分开下发 data/tag，此处拼接。
      var cipherBytes = base64ToBytes(c.data);
      var tagBytes = base64ToBytes(c.tag);
      if (tagBytes.length !== 16) throw new Error('地图 SDK 密文认证标签非法');
      var sealed = new Uint8Array(cipherBytes.length + tagBytes.length);
      sealed.set(cipherBytes, 0);
      sealed.set(tagBytes, cipherBytes.length);

      var encoder = new TextEncoder();
      return global.crypto.subtle
        .importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['decrypt'])
        .then(function (key) {
          return global.crypto.subtle.decrypt(
            {
              name: 'AES-GCM',
              iv: base64ToBytes(c.iv),
              tagLength: 128,
              additionalData: encoder.encode(AAD_TEXT)
            },
            key,
            sealed
          );
        })
        .then(function (plain) {
          return new TextDecoder().decode(plain);
        })
        .catch(function () {
          throw new Error('地图 SDK Key 解密失败');
        });
    });
  }

  global.KM_MAP_KEY = { decryptJsApiKey: decryptJsApiKey, AAD_TEXT: AAD_TEXT };
})(window);
