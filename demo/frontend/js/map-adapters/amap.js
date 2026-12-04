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
    /** 楼栋覆盖物容器（键为 feature id，值为 AMap.Marker），便于幂等重绘与销毁。 */
    this.buildingMarkers = {};
    /** 闪动定时器句柄（单个，重入先清后建）。 */
    this.flashTimer = null;
    /** 闪动覆盖物数组（每轮结束统一移除）。 */
    this.flashOverlays = [];
    /** 路线覆盖物（AMap.Polyline），由 clearRoute 幂等清理。 */
    this.routeOverlay = null;
    /** 局部 fetch 钩子的原始引用（用于 destroy 幂等恢复）。 */
    this.origFetch = null;
    /** 本实例安装的钩子函数引用（仅当全局 fetch 仍是它时才恢复）。 */
    this.__installedFetch = null;
    /** 降级提示节流时间戳（同一会话 30s 内最多提示一次）。 */
    this.lastDegradedToastMs = 0;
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
    // 局部 fetch 钩子：仅观察 /_AMapService 响应的降级标记，不改响应体、不弹全局 loading。
    this.installFetchHook(String(options.serviceHost || '/_AMapService'));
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
          // 地图 ready 后绘制已下发的楼栋标注（数据为空时本方法静默返回，零回归）。
          self.renderBuildings();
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
   * 安装局部 fetch 钩子：只观察 URL 含 serviceHost（/_AMapService）的响应，
   * 读取 X-KM-Amap-Degraded=1 时弹一次友好 toast（30 秒节流，避免限流期刷屏）。
   * 仅透传原 Response，不改响应体、不干扰其他 fetch、不触发全局 loading
   * （SDK 请求不经过 api.js，属 vendor_request）。重复安装幂等；失败静默降级。
   * @param {string} serviceHost 高德代理前缀（如 /_AMapService）
   * @returns {void}
   */
  AmapProvider.prototype.installFetchHook = function (serviceHost) {
    if (this.origFetch || typeof global.fetch !== 'function') return;
    var self = this;
    var host = String(serviceHost || '/_AMapService');
    var original = global.fetch;
    this.origFetch = original;
    global.fetch = function (input, init) {
      var reqUrl = (typeof input === 'string') ? input : (input && input.url) || '';
      return original.apply(global, arguments).then(function (response) {
        try {
          if (String(reqUrl).indexOf(host) >= 0 && response && typeof response.headers.get === 'function' &&
              response.headers.get('X-KM-Amap-Degraded') === '1') {
            var now = Date.now();
            if (now - self.lastDegradedToastMs >= 30000) {
              self.lastDegradedToastMs = now;
              var api = global.KM_API;
              if (api && typeof api.toast === 'function') {
                api.toast('地图服务繁忙，已自动重试，部分数据可能延迟', 'info');
              }
            }
          }
        } catch (err) {
          /* 观察失败绝不干扰响应本身 */
        }
        return response;
      });
    };
    this.__installedFetch = global.fetch;
  };

  /**
   * 卸载局部 fetch 钩子并复位节流状态（幂等）：destroy/回退时调用，保证无残留监听。
   * 仅当全局 fetch 仍是本实例安装的那一个时才恢复，避免误恢复他人后续安装的钩子。
   * @returns {void}
   */
  AmapProvider.prototype.uninstallFetchHook = function () {
    if (this.origFetch && global.fetch === this.__installedFetch) {
      global.fetch = this.origFetch;
    }
    this.origFetch = null;
    this.__installedFetch = null;
    this.lastDegradedToastMs = 0;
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
   * 设置地图缩放级别（高德标准 Z，入参先经 normalizeZoom 归一化）。
   * @param {number} z 缩放级别；非有限值忽略
   * @returns {void}
   */
  AmapProvider.prototype.setZoom = function (z) {
    if (!this.map || typeof this.map.setZoom !== 'function') return;
    var level = this.normalizeZoom(z);
    if (level > 0) this.map.setZoom(level);
  };

  /**
   * 平滑定位到 WGS84 经纬度：先纠偏到高德坐标，再 setCenter + 街区级缩放。
   * 供 index.js 的 focusPoint 在 amap 轨调用（矢量/Leaflet 轨不走本方法）。
   * @param {number} lat 纬度（WGS84）
   * @param {number} lng 经度（WGS84）
   * @param {number} [zoom] 目标缩放级别，默认 15（街区级）
   * @returns {void}
   */
  AmapProvider.prototype.focusPoint = function (lat, lng, zoom) {
    if (!this.map) return;
    var la = Number(lat);
    var ln = Number(lng);
    if (!Number.isFinite(la) || !Number.isFinite(ln)) return;
    var providerXY = this.toProviderLngLat(ln, la);
    this.setCenter(providerXY[0], providerXY[1]);
    this.setZoom(zoom === undefined ? 15 : zoom);
  };

  /**
   * 把后端下发的楼栋 FeatureCollection 绘制为可点击 AMap.Marker。
   * 坐标取 properties.centroid_wgs84 经 toProviderLngLat 纠偏；每个 Marker 用
   * setExtData({material_id, ...}) 挂载素材 ID，供现有 unwrapClick 点击复用。
   * 数据为空/字段不全/SDK 未 ready 时静默返回，保证 offline 轨零回归。
   * @param {Array<Object>} [features] GeoJSON Feature 数组；省略时用 init 传入的 this.buildings
   * @returns {number} 实际绘制的楼栋数量
   */
  AmapProvider.prototype.renderBuildings = function (features) {
    if (!this.map || typeof global.AMap === 'undefined' || !global.AMap.Marker) return 0;
    var list = Array.isArray(features) ? features : (Array.isArray(this.buildings) ? this.buildings : []);
    var self = this;
    // 幂等：先移除上一轮楼栋 Marker，避免重复绘制叠加。
    Object.keys(this.buildingMarkers).forEach(function (key) {
      try { self.map.remove(self.buildingMarkers[key]); } catch (err) { /* 移除失败不阻断重绘 */ }
    });
    this.buildingMarkers = {};
    var drawn = 0;
    list.forEach(function (feature, idx) {
      if (!feature || feature.type !== 'Feature') return;
      var props = feature.properties || {};
      var centroid = props.centroid_wgs84 || [];
      var xy = null;
      var geom = feature.geometry || {};
      if (geom.type === 'Point' && Array.isArray(geom.coordinates) && geom.coordinates.length === 2) {
        // 后端已按当前 provider 纠偏下发，优先直接用 geometry.coordinates。
        xy = [Number(geom.coordinates[0]), Number(geom.coordinates[1])];
      } else if (Array.isArray(centroid) && centroid.length === 2) {
        xy = self.toProviderLngLat(centroid[0], centroid[1]);
      }
      if (!xy || !Number.isFinite(xy[0]) || !Number.isFinite(xy[1])) return;
      var materialId = props.material_id ? String(props.material_id) : '';
      var label = props.name ? String(props.name) : '楼栋';
      try {
        var marker = new global.AMap.Marker({
          position: xy,
          title: label,
          // 自定义内容：红色楼栋方块 + 名称，完全本地生成，不请求任何外部资源。
          content: '<div class="km-building-marker"><span class="km-building-dot"></span>' +
            '<span class="km-building-label">' + label.replace(/[<>&"]/g, '') + '</span></div>',
          offset: new global.AMap.Pixel(-8, -8),
          raiseOnDrag: false
        });
        // 挂载素材 ID 与原始属性：点击时 unwrapClick 直接读取，复用既有详情链路。
        marker.setExtData({ material_id: materialId, name: label, category: props.category || '' });
        // 高德中 Marker 点击事件 target 才是 Marker，需单独绑定；构造与 map click 同形事件复用 unwrapClick。
        marker.on('click', function () {
          var info = self.unwrapClick({ target: marker });
          if (info.material_id && typeof self.onBuildingCb === 'function') self.onBuildingCb(info);
        });
        self.map.add(marker);
        var key = props.id || props.poi_id || ('b_' + idx);
        self.buildingMarkers[key] = marker;
        drawn += 1;
      } catch (err) {
        /* 单个 Marker 构造失败不影响其他楼栋 */
      }
    });
    return drawn;
  };

  /**
   * 点位闪动：在纠偏坐标处放置脉冲文字 + 光圈，3.9 秒后自动移除。
   * 供 index.js 的 flashPoint/flashRegion 在 amap 轨调用。
   * @param {string} name 展示名称（行政区名或点位名）
   * @param {number} lat 纬度（WGS84）
   * @param {number} lng 经度（WGS84）
   * @returns {void}
   */
  AmapProvider.prototype.flash = function (name, lat, lng) {
    if (!this.map || typeof global.AMap === 'undefined') return;
    this.clearFlash();
    var la = Number(lat);
    var ln = Number(lng);
    if (!Number.isFinite(la) || !Number.isFinite(ln)) return;
    var xy = this.toProviderLngLat(ln, la);
    var self = this;
    try {
      var label = String(name || '知识点').replace(/[<>&"]/g, '');
      var marker = new global.AMap.Marker({
        position: xy,
        content: '<div class="km-region-pulse">' + label + '</div>',
        offset: new global.AMap.Pixel(-40, -14),
        interactive: false
      });
      var circle = new global.AMap.Circle({
        center: xy,
        radius: 260,
        strokeColor: '#B23A2E',
        strokeWeight: 2,
        fillColor: '#B23A2E',
        fillOpacity: 0.2
      });
      this.map.add([marker, circle]);
      this.flashOverlays = [marker, circle];
      this.flashTimer = setTimeout(function () { self.clearFlash(); }, 3900);
    } catch (err) {
      /* 闪动失败不影响定位主链路 */
    }
  };

  /** 清除当前闪动覆盖物与定时器（幂等）。 */
  AmapProvider.prototype.clearFlash = function () {
    if (this.flashTimer) {
      clearTimeout(this.flashTimer);
      this.flashTimer = null;
    }
    if (this.map && this.flashOverlays.length) {
      try { this.map.remove(this.flashOverlays); } catch (err) { /* 移除失败忽略 */ }
    }
    this.flashOverlays = [];
  };

  /**
   * 绘制路线折线：用 AMap.Polyline 一次性绘制（高德原生对象，无需额外插件）。
   * 兼容性对齐矢量轨 drawRoute 接口；路线点先纠偏到高德坐标。
   * @param {Object} route 路线对象，path 为 [{lat, lng}, ...]
   * @returns {void}
   */
  AmapProvider.prototype.drawRoute = function (route) {
    this.clearRoute();
    if (!this.map || typeof global.AMap === 'undefined' || !global.AMap.Polyline) return;
    if (!route || !Array.isArray(route.path) || route.path.length < 2) return;
    var self = this;
    var path = route.path.map(function (p) {
      return self.toProviderLngLat(Number(p.lng), Number(p.lat));
    });
    try {
      this.routeOverlay = new global.AMap.Polyline({
        path: path,
        strokeColor: '#B23A2E',
        strokeWeight: 4,
        strokeOpacity: 0.95
      });
      this.map.add(this.routeOverlay);
      if (typeof this.map.setFitView === 'function') {
        this.map.setFitView([this.routeOverlay], false, [60, 60, 60, 60]);
      }
    } catch (err) {
      this.routeOverlay = null;
    }
  };

  /** 清除路线覆盖物（幂等）。 */
  AmapProvider.prototype.clearRoute = function () {
    if (this.map && this.routeOverlay) {
      try { this.map.remove(this.routeOverlay); } catch (err) { /* 移除失败忽略 */ }
    }
    this.routeOverlay = null;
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
    // 恢复原始 fetch 并清节流状态，保证回退 offline 后无残留钩子。
    this.uninstallFetchHook();
    // 先清联动覆盖物，再销毁实例，保证回退后无残留监听与定时器。
    this.clearFlash();
    this.clearRoute();
    var self = this;
    Object.keys(this.buildingMarkers).forEach(function (key) {
      try { self.map.remove(self.buildingMarkers[key]); } catch (err) { /* 忽略 */ }
    });
    this.buildingMarkers = {};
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
