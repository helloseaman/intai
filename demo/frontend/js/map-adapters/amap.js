/**
 * 高德地图轨适配器（MapProvider 十方法）。
 *
 * 只在本期 MAP_PROVIDER=amap 且拿到 keyCipher 时加载；默认 offline 轨不触达本文件逻辑。
 * 合规：境内服务配置、不设不存在的 showOversea、不删署名 DOM、不加载任何境外瓦片。
 * 坐标纠偏优先级：后端下发的 provider 坐标 > 与本模块等式的同口径 GCJ-02 换算（误差 ≤1e-6）。
 */
(function (global) {
  'use strict';

  /** 圆周率。 */
  var PI = Math.PI;
  /** Krassovsky 椭球长半轴（米），与后端 utils/geoCoord.js 常量一致。 */
  var A = 6378245.0;
  /** 第一偏心率平方，与后端 utils/geoCoord.js 常量一致。 */
  var EE = 0.00669342162296594323;
  /** BD-09 弧度系数（仅百度轨需要，保留常量一致性）。 */
  var X_PI = PI * 3000.0 / 180.0;
  /** SDK 脚本固定公开地址：Key 由后端密文封装下发后解密得到，本文件不含任何字面色值。 */
  var SDK_SRC_BASE = 'https://webapi.amap.com/maps?v=2.0&plugin=AMap.Buildings&key=';
  /** 脚本/地图 ready 超时（毫秒），超时即幂等回退 offline。 */
  var READY_TIMEOUT_MS = 5000;

  /** 粗判境外点（境外原样返回，不做偏移）。 */
  function outOfChina(lng, lat) {
    return lng < 73.66 || lng > 135.05 || lat < 3.86 || lat > 53.55;
  }

  /** GCJ-02 纬度偏移中间量。 */
  function transformLat(x, y) {
    var ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(y * PI) + 40.0 * Math.sin(y / 3.0 * PI)) * 2.0 / 3.0;
    ret += (160.0 * Math.sin(y / 12.0 * PI) + 320 * Math.sin(y * PI / 30.0)) * 2.0 / 3.0;
    return ret;
  }

  /** GCJ-02 经度偏移中间量。 */
  function transformLng(x, y) {
    var ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(x * PI) + 40.0 * Math.sin(x / 3.0 * PI)) * 2.0 / 3.0;
    ret += (150.0 * Math.sin(x / 12.0 * PI) + 300.0 * Math.sin(x / 30.0 * PI)) * 2.0 / 3.0;
    return ret;
  }

  /**
   * WGS84 → 指定 provider 底图坐标（后端同口径移植，保留完整浮点精度）。
   * @param {number} lng 经度（WGS84）
   * @param {number} lat 纬度（WGS84）
   * @param {string} provider 底图标识
   * @returns {number[]} [lng, lat]
   */
  function convert(lng, lat, provider) {
    if (outOfChina(lng, lat)) return [lng, lat];
    var dLatRaw = transformLat(lng - 105.0, lat - 35.0);
    var dLngRaw = transformLng(lng - 105.0, lat - 35.0);
    var radLat = lat / 180.0 * PI;
    var magic = Math.sin(radLat);
    magic = 1 - EE * magic * magic;
    var sqrtMagic = Math.sqrt(magic);
    var dLat = (dLatRaw * 180.0) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI);
    var dLng = (dLngRaw * 180.0) / (A / sqrtMagic * Math.cos(radLat) * PI);
    var gcj = [lng + dLng, lat + dLat];
    if (provider === 'baidu') {
      var x = gcj[0];
      var y = gcj[1];
      var z = Math.sqrt(x * x + y * y) + 0.00002 * Math.sin(y * X_PI);
      var theta = Math.atan2(y, x) + 0.000003 * Math.cos(x * X_PI);
      return [z * Math.cos(theta) + 0.0065, z * Math.sin(theta) + 0.006];
    }
    return gcj;
  }

  /** 坐标索引键（保留 7 位小数，与 building_poi 精度列一致）。 */
  function coordKey(lng, lat) {
    return Number(lng).toFixed(7) + ',' + Number(lat).toFixed(7);
  }

  /**
   * 高德轨 MapProvider 实现。
   * @constructor
   */
  function AmapProvider() {
    this.provider = 'amap';
    this.map = null;
    this.instance = null;
    this.container = null;
    this.script = null;
    this.buildings = [];
    this.coordIndex = {};
    this.onBuildingCb = null;
    this.clickHandler = null;
  }

  /**
   * 初始化：先设 window._AMapSecurityConfig（仅 serviceHost），再动态注入 SDK 脚本。
   * 任何脚本失败 / 5s 未 ready / 实例化异常均 reject，由 index.js 走幂等回退。
   * @param {{container: string, key: string, serviceHost: string, buildings?: Array}} opts 初始化参数
   * @returns {Promise<AmapProvider>} ready 后的适配器实例
   * @throws {Error} SDK_SCRIPT_ERROR / SDK_READY_TIMEOUT / SDK_MISSING / SDK_INIT_FAILED
   */
  AmapProvider.prototype.init = function (opts) {
    var self = this;
    var options = opts || {};
    this.container = options.container || 'map';
    this.buildings = Array.isArray(options.buildings) ? options.buildings : [];
    this.coordIndex = {};
    this.buildings.forEach(function (b) {
      var p = b.properties || {};
      var src = p.centroid_wgs84 || [];
      var dst = b.geometry && b.geometry.coordinates;
      if (src.length === 2 && Array.isArray(dst)) self.coordIndex[coordKey(src[0], src[1])] = dst;
    });
    // 只放 serviceHost，绝不放 securityJsCode（该值只存在于后端密文箱）。
    global._AMapSecurityConfig = { serviceHost: String(options.serviceHost || '/_AMapService') };

    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (!settled) {
          settled = true;
          reject(new Error('SDK_READY_TIMEOUT'));
        }
      }, READY_TIMEOUT_MS);
      var script = document.createElement('script');
      script.async = true;
      script.src = SDK_SRC_BASE + encodeURIComponent(String(options.key || ''));
      self.script = script;
      script.onload = function () {
        if (settled) return;
        try {
          if (!global.AMap || !global.AMap.Map) throw new Error('SDK_MISSING');
          self.enforceCompliance();
          self.map = new global.AMap.Map(self.container, {
            zoom: 4,
            center: [108, 34],
            mapStyle: 'amap://styles/normal'
          });
          self.instance = self.map;
          settled = true;
          clearTimeout(timer);
          resolve(self);
        } catch (err) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      };
      script.onerror = function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('SDK_SCRIPT_ERROR'));
      };
      document.head.appendChild(script);
    });
  };

  /**
   * 当前缩放级别（高德标准 Z，恒等口径）。
   * @returns {number} 缩放级别；未初始化返回 0
   */
  AmapProvider.prototype.getZoom = function () {
    if (!this.map || typeof this.map.getZoom !== 'function') return 0;
    return Number(this.map.getZoom()) || 0;
  };

  /**
   * 设置地图中心（入参为已纠偏坐标）。
   * @param {number} lng 经度
   * @param {number} lat 纬度
   * @returns {void}
   */
  AmapProvider.prototype.setCenter = function (lng, lat) {
    if (!this.map || typeof this.map.setCenter !== 'function') return;
    this.map.setCenter([Number(lng), Number(lat)]);
  };

  /**
   * 注册楼栋点击回调：仅当点击要素携带 material_id 时上抛。
   * @param {Function} cb 回调，入参为 unwrapClick(e) 的结果对象
   * @returns {void}
   */
  AmapProvider.prototype.onBuildingClick = function (cb) {
    var self = this;
    this.onBuildingCb = typeof cb === 'function' ? cb : null;
    if (!this.map || typeof this.map.on !== 'function' || this.clickHandler) return;
    this.clickHandler = function (e) {
      var info = self.unwrapClick(e);
      if (!info.material_id || typeof self.onBuildingCb !== 'function') return;
      self.onBuildingCb(info);
    };
    this.map.on('click', this.clickHandler);
  };

  /**
   * 米/像素：高德无官方直接 getter，按 Web Mercator 公式自算（与规格一致）。
   * @returns {number} 当前中心纬度下的米/像素；未初始化返回 0
   */
  AmapProvider.prototype.getMpp = function () {
    if (!this.map) return 0;
    var zoom = this.getZoom();
    var center = (typeof this.map.getCenter === 'function') ? this.map.getCenter() : null;
    var lat = center && typeof center.getLat === 'function' ? Number(center.getLat()) : 34;
    if (!Number.isFinite(zoom) || zoom <= 0) return 0;
    return 156543.03392804097 * Math.cos(lat * PI / 180.0) / Math.pow(2, zoom);
  };

  /**
   * 坐标转换：优先用后端已纠偏下发值，未命中时用同口径公式补齐。
   * @param {number} lng 经度（WGS84）
   * @param {number} lat 纬度（WGS84）
   * @returns {number[]} [lng, lat]（GCJ-02）
   */
  AmapProvider.prototype.toProviderLngLat = function (lng, lat) {
    var cached = this.coordIndex[coordKey(lng, lat)];
    if (Array.isArray(cached) && cached.length === 2) return [Number(cached[0]), Number(cached[1])];
    return convert(Number(lng), Number(lat), 'amap');
  };

  /**
   * 缩放归一化：高德为标准 Z，恒等返回。
   * @param {number} z 缩放级别
   * @returns {number} 原值（非有限值返回 0）
   */
  AmapProvider.prototype.normalizeZoom = function (z) {
    var n = Number(z);
    return Number.isFinite(n) ? n : 0;
  };

  /**
   * 合规校验：境内服务配置存在、不设 showOversea、署名 DOM 与审图号占位串仍在。
   * @returns {boolean} 合规通过返回 true
   * @throws {Error} 代理配置缺失或署名缺失时抛错，触发 offline 回退
   */
  AmapProvider.prototype.enforceCompliance = function () {
    var cfg = global._AMapSecurityConfig || {};
    if (!cfg.serviceHost) throw new Error('高德代理 serviceHost 缺失');
    if ('showOversea' in cfg) delete cfg.showOversea;
    var attr = document.querySelector('.km-attribution');
    if (!attr || String(attr.textContent || '').indexOf('审图号') < 0) {
      throw new Error('合规署名缺失');
    }
    return true;
  };

  /**
   * 解析高德点击事件的楼栋信息。
   * @param {object} e 高德点击事件
   * @returns {{material_id: string, raw: object}} 素材 ID 与原始扩展数据
   */
  AmapProvider.prototype.unwrapClick = function (e) {
    var target = e && e.target;
    var ext = (target && typeof target.getExtData === 'function') ? target.getExtData() : null;
    var materialId = ext && ext.material_id ? String(ext.material_id) : '';
    return { material_id: materialId, raw: ext || {} };
  };

  /**
   * 销毁：解绑监听 → 销毁实例 → 移除脚本节点 → 清 SDK 全局引用，保证回退幂等无双监听。
   * @returns {boolean} 恒返回 true
   */
  AmapProvider.prototype.destroy = function () {
    if (this.map && this.clickHandler && typeof this.map.off === 'function') {
      this.map.off('click', this.clickHandler);
    }
    if (this.map && typeof this.map.destroy === 'function') {
      try { this.map.destroy(); } catch (err) { /* 销毁失败不阻断回退 */ }
    }
    if (this.script && this.script.parentNode) this.script.parentNode.removeChild(this.script);
    this.clickHandler = null;
    this.onBuildingCb = null;
    this.map = null;
    this.instance = null;
    this.script = null;
    try {
      delete global.AMap;
      delete global._AMapSecurityConfig;
    } catch (err) {
      global.AMap = undefined;
      global._AMapSecurityConfig = undefined;
    }
    return true;
  };

  global.KM_MAP_ADAPTERS = global.KM_MAP_ADAPTERS || {};
  global.KM_MAP_ADAPTERS.amap = AmapProvider;
})(window);
