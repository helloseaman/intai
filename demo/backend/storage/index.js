'use strict';

/**
 * 存储 / 转码门面工厂（provider=none|r2）。
 *
 * 默认 none：行为与一期空骨架完全一致，业务仍走 link_only，不加载任何 S3 SDK、不读取凭据。
 * provider=r2：只懒加载 R2 适配器实例（构造器不 require SDK、不解密凭据），
 * 真正调用远端方法时才初始化客户端；转码仍为空实现（P1）。
 */
const config = require('../config');
const AssetStorage = require('./AssetStorage');
const Transcoder = require('./Transcoder');

/** 当前存储 / 转码提供方：env 优先（见 config.js），默认 none。 */
const provider = config.ASSET_STORAGE_PROVIDER;

/** 对象存储门面实例。 */
let assetStorage = null;
/** 转码门面实例。 */
let transcoder = null;

if (provider === 'r2') {
  // 仅 r2 模式才加载适配器模块；模块本身也不 require AWS SDK。
  const R2AssetStorage = require('./R2AssetStorage');
  assetStorage = new R2AssetStorage();
  transcoder = new Transcoder('r2');
} else if (provider === 'none') {
  assetStorage = new AssetStorage('none');
  transcoder = new Transcoder('none');
} else {
  throw new Error('[storage] 未知 ASSET_STORAGE_PROVIDER=' + String(provider) + '（仅支持 none|r2）');
}

module.exports = { assetStorage, transcoder, provider };
