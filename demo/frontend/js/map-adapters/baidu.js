/**
 * 百度地图轨适配器接口骨架（本期不实现、不加载）。
 *
 * 十方法与 amap 轨一一对应；方法体一律抛 NOT_IMPLEMENTED，
 * 防止误把百度底图（BD-09 / 境外瓦片 / 不同合规口径）接入本平台。
 */
(function (global) {
  'use strict';

  /** 统一抛错文案前缀。 */
  var PREFIX = 'NOT_IMPLEMENTED: baidu 轨本期不启用';

  /**
   * 百度轨构造器（仅保留接口形状）。
   * @constructor
   */
  function BaiduProvider() {
    this.provider = 'baidu';
  }

  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  BaiduProvider.prototype.init = function () { throw new Error(PREFIX + '.init'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  BaiduProvider.prototype.getZoom = function () { throw new Error(PREFIX + '.getZoom'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  BaiduProvider.prototype.setCenter = function () { throw new Error(PREFIX + '.setCenter'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  BaiduProvider.prototype.onBuildingClick = function () { throw new Error(PREFIX + '.onBuildingClick'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  BaiduProvider.prototype.getMpp = function () { throw new Error(PREFIX + '.getMpp'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  BaiduProvider.prototype.toProviderLngLat = function () { throw new Error(PREFIX + '.toProviderLngLat'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  BaiduProvider.prototype.normalizeZoom = function () { throw new Error(PREFIX + '.normalizeZoom'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  BaiduProvider.prototype.enforceCompliance = function () { throw new Error(PREFIX + '.enforceCompliance'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  BaiduProvider.prototype.unwrapClick = function () { throw new Error(PREFIX + '.unwrapClick'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  BaiduProvider.prototype.destroy = function () { throw new Error(PREFIX + '.destroy'); };

  global.KM_MAP_ADAPTERS = global.KM_MAP_ADAPTERS || {};
  global.KM_MAP_ADAPTERS.baidu = BaiduProvider;
})(window);
