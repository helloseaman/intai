/**
 * 部署期注入的客户端封装密钥（已注入真实值，base64 解码 32 字节）。
 *
 * 部署流程：发布时注入本文件并覆盖 KM_CLIENT_KEY_B64（base64 编码、解码后 32 字节），
 * 与后端环境变量 KM_CLIENT_KEY 成对配置。密钥随前端部署、DevTools 可读，
 * 只提升防代码库硬编码/静态扫描能力，不是密文箱主密钥，也不是运行时安全边界。
 * 值被清空时 map-key.js 解密失败，initMap 自动幂等回退 offline，不会白屏。
 */
(function (global) {
  'use strict';

  global.KM_CLIENT_CONFIG = {
    /** 与 Vercel env KM_CLIENT_KEY 同源同值（base64，32 字节）。 */
    KM_CLIENT_KEY_B64: 'mdxc28CnmH/gc52IRKPpyYUpyi6vp/RKi7PZ12Zbn0w='
  };
})(window);
