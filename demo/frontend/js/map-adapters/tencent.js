/**
 * 腾讯地图轨适配器接口骨架（本期不实现、不加载）。
 *
 * 十方法与 amap 轨一一对应；方法体一律抛 NOT_IMPLEMENTED。
 * 合规署名/审图号占位串保持原样；本平台未取得自有审图号前不冒用腾讯格式号。
 */
(function (global) {
  'use strict';

  /** 统一抛错文案前缀。 */
  var PREFIX = 'NOT_IMPLEMENTED: tencent 轨本期不启用';

  /**
   * 腾讯轨构造器（仅保留接口形状）。
   * @constructor
   */
  function TencentProvider() {
    this.provider = 'tencent';
  }

  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  TencentProvider.prototype.init = function () { throw new Error(PREFIX + '.init'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  TencentProvider.prototype.getZoom = function () { throw new Error(PREFIX + '.getZoom'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  TencentProvider.prototype.setCenter = function () { throw new Error(PREFIX + '.setCenter'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  TencentProvider.prototype.onBuildingClick = function () { throw new Error(PREFIX + '.onBuildingClick'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  TencentProvider.prototype.getMpp = function () { throw new Error(PREFIX + '.getMpp'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  TencentProvider.prototype.toProviderLngLat = function () { throw new Error(PREFIX + '.toProviderLngLat'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  TencentProvider.prototype.normalizeZoom = function () { throw new Error(PREFIX + '.normalizeZoom'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  TencentProvider.prototype.enforceCompliance = function () { throw new Error(PREFIX + '.enforceCompliance'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  TencentProvider.prototype.unwrapClick = function () { throw new Error(PREFIX + '.unwrapClick'); };
  /** @returns {void} @throws {Error} 恒抛 NOT_IMPLEMENTED */
  TencentProvider.prototype.destroy = function () { throw new Error(PREFIX + '.destroy'); };

  global.KM_MAP_ADAPTERS = global.KM_MAP_ADAPTERS || {};
  global.KM_MAP_ADAPTERS.tencent = TencentProvider;
})(window);
