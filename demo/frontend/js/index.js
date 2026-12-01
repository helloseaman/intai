/**
 * 首页：Leaflet 离线占位底图 / 10 点位 / 路线逐段动画 / 行政区闪动 / 关键词查询 /
 * 常驻话题 / 不定期弹窗 / 今日钩子卡(F-33) / 全交互埋点。
 */
(function () {
  'use strict';

  var api = window.KM_API;
  if (!api) {
    window.alert('api.js 未加载，请检查静态资源路径');
    return;
  }

  var $ = function (id) { return document.getElementById(id); };
  var map = null;
  var vectorMap = null;
  var mapData = null;
  var topicsData = null;
  var routeLayer = null;
  var routeTimer = null;
  var flashLayers = [];
  var autoNavTimer = null;
  var currentMaterialId = null;
  var currentMaterial = null;
  var lastRoute = null;
  var drawerMaterial = null;
  var drawerSpeaking = false;
  var drawerUtterance = null;
  var lastSource = 'keyword';
  var lastRegionCode = '';
  var lastRegionName = '';
  /** 当前 SDK 轨适配器实例（仅 amap 轨可能非空；offline 恒 null）。 */
  var mapProvider = null;
  /** 连续回退计数（诊断用，不参与渲染）。 */
  var fallbackCount = 0;

  /** 纬度取负使「北在上」，配合 CRS.Simple 离线占位底图。 */
  function toLatLng(lat, lng) {
    return L.latLng(-Number(lat), Number(lng));
  }

  function setLoading(flag) {
    var wrap = document.querySelector('.km-map-wrap');
    if (wrap) wrap.classList.toggle('is-loading', Boolean(flag));
    $('mapLoading').classList.toggle('hidden', !flag);
  }

  /**
   * 初始化地图（双轨）：先经 KM_API 探测 sdk-config；拿到 keyCipher 才走 amap 轨，
   * 任何异常（无 key/解密失败/脚本失败/5s 未 ready/运行期异常）均走幂等回退 offline。
   * @returns {Promise<void>} 初始化完成；不抛异常，保证不白屏
   */
  async function initMap() {
    try {
      var cfg = await api.getMapSdkConfig();
      if (cfg && cfg.provider === 'amap' && cfg.keyCipher &&
          window.KM_MAP_KEY && window.KM_MAP_ADAPTERS && window.KM_MAP_ADAPTERS.amap) {
        var keyB64 = (window.KM_CLIENT_CONFIG && window.KM_CLIENT_CONFIG.KM_CLIENT_KEY_B64) || '';
        var jsKey = await window.KM_MAP_KEY.decryptJsApiKey(cfg.keyCipher, keyB64);
        var buildingsResp = await api.getMapBuildings();
        var provider = new window.KM_MAP_ADAPTERS.amap();
        await provider.init({
          container: 'map',
          key: jsKey,
          serviceHost: cfg.serviceHost || '/_AMapService',
          buildings: (buildingsResp && buildingsResp.features) || []
        });
        mapProvider = provider;
        provider.onBuildingClick(onBuildingClick);
        console.info('[地图] 高德 SDK 轨已渲染（securityJsCode 仅服务端持有）');
        return;
      }
    } catch (err) {
      fallbackToOffline('amap', (err && err.message) || 'sdk_error');
      return;
    }
    await initVectorMap();
  }

  /**
   * 幂等回退状态机（A-3，逐字沿用）：provider.destroy() → container.replaceChildren()
   * → 清 SDK 全局引用 → VectorMap.init() → track('map_sdk_fallback', {provider,reason,trace_id})。
   * 连续多次回退后署名元素恰好 1 个、监听恰好 1 套（旧 renderer 先 destroy 再清容器）。
   * @param {string} provider 触发回退的轨名
   * @param {string} reason 回退原因（不携带任何密钥内容）
   * @returns {Promise<void>} 回退完成
   */
  async function fallbackToOffline(provider, reason) {
    if (mapProvider && typeof mapProvider.destroy === 'function') {
      try { mapProvider.destroy(); } catch (err) { /* 销毁失败也必须继续回退 */ }
    }
    mapProvider = null;
    if (vectorMap && typeof vectorMap.destroy === 'function') {
      try { vectorMap.destroy(); } catch (err) { /* 同上 */ }
    }
    vectorMap = null;
    var container = $('map');
    if (container) {
      if (typeof container.replaceChildren === 'function') container.replaceChildren();
      else container.innerHTML = '';
    }
    try {
      delete window.AMap;
      delete window._AMapSecurityConfig;
    } catch (err) {
      window.AMap = undefined;
      window._AMapSecurityConfig = undefined;
    }
    fallbackCount += 1;
    await initVectorMap();
    api.track('map_sdk_fallback', {
      provider: provider || 'unknown',
      reason: String(reason || 'unknown').slice(0, 80),
      trace_id: api.getTraceId()
    });
  }

  /** 初始化离线权威矢量地图；失败时回退原 Leaflet 离线网格，绝不白屏。 */
  async function initVectorMap() {
    var points = (mapData && mapData.points) || [];
    if (window.VectorMap && typeof window.VectorMap.init === 'function') {
      try {
        vectorMap = await window.VectorMap.init({
          container: 'map',
          points: points,
          attribution: false, // 合规署名已在 index.html 固化为静态页脚
          onPointClick: function (p) { onPointClick(p); }
        });
        console.info('[地图] 离线权威矢量中国地图已渲染（省界/城市/十段线/南海诸岛）');
        return;
      } catch (err) {
        console.warn('[地图] 矢量地图初始化失败，回退离线网格：', err);
        vectorMap = null;
      }
    }
    initFallbackMap();
  }

  /**
   * 楼栋点击：复用既有详情新 tab 链路（携带 trace），不另开裸窗口。
   * @param {{material_id: string}} info 适配器 unwrapClick 的输出
   * @returns {void}
   */
  function onBuildingClick(info) {
    var materialId = info && info.material_id ? String(info.material_id) : '';
    if (!materialId) return;
    currentMaterialId = materialId;
    lastSource = 'building';
    api.track('map_point_click', { point_code: materialId, from: 'building' });
    openDetail('building');
  }

  /** 降级分支：原 Leaflet CRS.Simple 离线网格 + divIcon 点位（无境外瓦片请求）。 */
  function initFallbackMap() {
    if (typeof L === 'undefined') {
      $('mapError').classList.remove('hidden');
      api.toast('地图组件未加载', 'error');
      return;
    }
    map = L.map('map', {
      crs: L.CRS.Simple,
      zoomSnap: 0.25,
      minZoom: -2,
      maxZoom: 6,
      attributionControl: true
    });
    L.control.attribution({ prefix: false })
      .addAttribution('离线占位底图 · 合规署名见页脚')
      .addTo(map);

    var points = (mapData && mapData.points) || [];
    if (points.length) {
      var bounds = L.latLngBounds(points.map(function (p) { return toLatLng(p.lat, p.lng); }));
      map.fitBounds(bounds, { padding: [50, 50] });
    } else {
      map.setView(toLatLng(34, 108), 3);
    }

    points.forEach(function (p) {
      var html = '<span class="km-point-dot"></span><span class="km-point-label">' +
        api.escapeHtml(p.name) + '</span>';
      var icon = L.divIcon({
        className: 'km-point-icon',
        html: html,
        iconSize: [0, 0],
        iconAnchor: [0, 0]
      });
      var marker = L.marker(toLatLng(p.lat, p.lng), { icon: icon, title: p.name }).addTo(map);
      marker.on('click', function () { onPointClick(p); });
    });
  }

  /** 清除旧路线与定时器。 */
  function clearRoute() {
    if (routeTimer) {
      clearInterval(routeTimer);
      routeTimer = null;
    }
    if (vectorMap) {
      vectorMap.clearRoute();
      return;
    }
    if (routeLayer && map && map.hasLayer(routeLayer)) {
      map.removeLayer(routeLayer);
    }
    routeLayer = null;
  }

  /** 路线逐段绘制（每 260ms 增加一段），随后 dashArray 动画 1.2s × 3 自动停。 */
  function drawRoute(route) {
    clearRoute();
    if (!route || !route.path || route.path.length < 2) return;
    if (vectorMap) {
      vectorMap.drawRoute(route);
      return;
    }
    if (!map) return;
    var coords = route.path.map(function (p) { return toLatLng(p.lat, p.lng); });
    var drawn = [coords[0], coords[1]];
    routeLayer = L.polyline(drawn, {
      color: '#B23A2E',
      weight: 4,
      opacity: 0.95,
      className: 'km-route-line',
      interactive: false
    }).addTo(map);
    map.fitBounds(L.latLngBounds(coords), { padding: [60, 60] });

    var index = 2;
    routeTimer = setInterval(function () {
      if (index >= coords.length) {
        clearInterval(routeTimer);
        routeTimer = null;
        return;
      }
      drawn.push(coords[index]);
      index += 1;
      routeLayer.setLatLngs(drawn.slice());
    }, 260);
  }

  /** 行政区闪动：divIcon 文字脉冲 + circle 光圈，1.2s × 3 后移除；编码未命中绝不闪。 */
  function flashRegion(province, code, lat, lng) {
    var codeMap = (mapData && mapData.regionCodeMap) || {};
    var codeStr = String(code || '');
    var names = Object.keys(codeMap);
    var name = names.find(function (n) { return codeMap[n] === codeStr; });
    if (!codeStr || !name || (!map && !vectorMap)) return;

    lastRegionCode = codeStr;
    lastRegionName = name || province || '';
    if (vectorMap) {
      vectorMap.flashRegion(lastRegionName, codeStr, lat, lng);
      return;
    }
    var center = toLatLng(lat || 34, lng || 108);
    var icon = L.divIcon({
      className: 'km-region-icon',
      html: '<div class="km-region-pulse">' + api.escapeHtml(lastRegionName) + '</div>',
      iconSize: [0, 0],
      iconAnchor: [0, 0]
    });
    var label = L.marker(center, { icon: icon, interactive: false }).addTo(map);
    var circle = L.circle(center, {
      radius: 28,
      color: '#B23A2E',
      weight: 2,
      fillColor: '#B23A2E',
      fillOpacity: 0.2,
      className: 'km-circle-glow',
      interactive: false
    }).addTo(map);
    flashLayers.push(label, circle);

    setTimeout(function () {
      flashLayers.forEach(function (layer) {
        if (map && map.hasLayer(layer)) map.removeLayer(layer);
      });
      flashLayers = [];
    }, 3900);
  }

  /** 人物/事件 → 关联城市的兜底字典（素材本身没有经纬度时使用）。 */
  var MATERIAL_CITY_ALIAS = {
    '霍去病': '西安', '汉武帝': '西安', '张骞': '西安', '司马迁': '西安',
    '李白': '西安', '杜甫': '长安', '白居易': '西安', '苏轼': '杭州',
    '岳飞': '杭州', '郑和': '南京', '黄鹤楼': '黄鹤楼', '长征': '瑞金'
  };

  /** 素材关键字段的中文展示名（抽屉速览用）。 */
  var DRAWER_FIELD_LABELS = {
    event_name: '事件', year: '年份', years_ago: '距今', ancient_place: '古地名',
    modern_place: '今地名', dynasty_name: '朝代', start_year: '起始年', end_year: '结束年',
    founder: '建立者', last_ruler: '末代君主', title: '篇名', author: '作者',
    author_dynasty: '作者朝代', author_birth_death: '生卒', author_lifespan: '享年',
    writing_background: '创作背景', anecdotes: '轶事', point_name: '地点',
    ancient_names: '古称', local_features: '地理特征', point_code: '点位编码',
    birth_year: '生年', death_year: '卒年', map_region_code: '行政区代码'
  };

  /** 四类素材 content_type 的中文展示名。 */
  var DRAWER_TYPE_LABELS = {
    history_event: '历史事件', dynasty: '朝代更迭', poem: '诗词名篇', geo_point: '地理点位'
  };

  /** 兜底点位闪动：不依赖行政区代码白名单，供关键词/城市匹配调用。 */
  function flashPoint(name, lat, lng) {
    if (!vectorMap && !map) return;
    var la = Number(lat) || 34;
    var ln = Number(lng) || 108;
    var label = String(name || '知识点');
    if (vectorMap) {
      vectorMap.flashRegion(label, '', la, ln);
      return;
    }
    var center = toLatLng(la, ln);
    var icon = L.divIcon({
      className: 'km-region-icon',
      html: '<div class="km-region-pulse">' + api.escapeHtml(label) + '</div>',
      iconSize: [0, 0],
      iconAnchor: [0, 0]
    });
    var marker = L.marker(center, { icon: icon, interactive: false }).addTo(map);
    var circle = L.circle(center, {
      radius: 28,
      color: '#B23A2E',
      weight: 2,
      fillColor: '#B23A2E',
      fillOpacity: 0.2,
      className: 'km-circle-glow',
      interactive: false
    }).addTo(map);
    flashLayers.push(marker, circle);
    setTimeout(function () {
      flashLayers.forEach(function (layer) {
        if (map && map.hasLayer(layer)) map.removeLayer(layer);
      });
      flashLayers = [];
    }, 3900);
  }

  /** 平滑缩放定位到经纬度：矢量地图用 focusPoint 缓动，Leaflet 回退用 flyTo。 */
  function focusPoint(lat, lng) {
    var la = Number(lat);
    var ln = Number(lng);
    if (!isFinite(la) || !isFinite(ln)) return;
    if (vectorMap && typeof vectorMap.focusPoint === 'function') {
      vectorMap.focusPoint(la, ln, 2.4);
    } else if (map && typeof map.flyTo === 'function') {
      map.flyTo(toLatLng(la, ln), 5, { duration: 0.6 });
    }
  }

  /** 把省/市级行政区代码解析为可读省份名；非白名单市级码按前两位归并。 */
  function resolveRegionName(code) {
    var codeStr = String(code || '');
    if (!codeStr) return '';
    var codeMap = (mapData && mapData.regionCodeMap) || {};
    var names = Object.keys(codeMap);
    var direct = names.find(function (name) { return codeMap[name] === codeStr; });
    if (direct) return direct;
    var prefix = codeStr.slice(0, 2);
    return names.find(function (name) { return String(codeMap[name]).slice(0, 2) === prefix; }) || '';
  }

  /** 从素材顶层或 structured 字段中抽取经纬度，优先使用素材自带坐标。 */
  function extractLatLng(material) {
    if (!material) return null;
    var s = (material.structured && typeof material.structured === 'object') ? material.structured : {};
    var candidates = [
      [material.lat, material.lng],
      [s.lat, s.lng],
      [s.latitude, s.longitude],
      [Array.isArray(s.coordinates) ? s.coordinates[1] : null, Array.isArray(s.coordinates) ? s.coordinates[0] : null]
    ];
    for (var i = 0; i < candidates.length; i += 1) {
      var lat = Number(candidates[i][0]);
      var lng = Number(candidates[i][1]);
      if (isFinite(lat) && isFinite(lng) && lat !== 0 && lng !== 0) {
        return { lat: lat, lng: lng };
      }
    }
    return null;
  }

  /** 按省份名找到地图点位作为区域闪动/定位锚点；素材自带坐标优先。 */
  function findRegionLocation(regionName, material) {
    var own = extractLatLng(material);
    if (own) return own;
    var points = (mapData && mapData.points) || [];
    var hit = points.find(function (p) {
      return p.province === regionName || p.name === regionName;
    });
    return hit ? { lat: Number(hit.lat), lng: Number(hit.lng) } : null;
  }

  /** 从标题/正文/标签中匹配地图点位或内置城市，返回可闪烁的坐标。 */
  function findCityMatch(material) {
    if (!material) return null;
    var structuredText = '';
    try { structuredText = JSON.stringify(material.structured || {}); } catch (err) { structuredText = ''; }
    var text = [material.title, material.summary, material.content,
      (material.tags || []).join(' '), structuredText].join(' ');
    var points = (mapData && mapData.points) || [];
    var builtins = [];
    if (vectorMap && vectorMap.cities) {
      builtins = (vectorMap.cities.capitals || []).concat(vectorMap.cities.tier12 || []);
    }
    var pool = points.concat(builtins);
    var hit = pool.find(function (p) {
      return Boolean(p.name && text.indexOf(p.name) >= 0) ||
        Boolean(p.ancientName && text.indexOf(p.ancientName) >= 0);
    });
    if (!hit) {
      var aliasKey = Object.keys(MATERIAL_CITY_ALIAS).find(function (key) {
        return text.indexOf(key) >= 0;
      });
      if (aliasKey) {
        var aliasName = MATERIAL_CITY_ALIAS[aliasKey];
        hit = pool.find(function (p) { return p.name === aliasName; });
      }
    }
    if (!hit) {
      hit = points.find(function (p) {
        return (p.tags || []).some(function (tag) { return text.indexOf(tag) >= 0; });
      });
    }
    return hit ? { name: hit.name, lat: Number(hit.lat), lng: Number(hit.lng) } : null;
  }

  /** 解析素材关联路线：显式 route > routeCode > 关键词命中 seed.routes。 */
  function findRoute(material, externalRoute) {
    if (externalRoute && Array.isArray(externalRoute.path) && externalRoute.path.length > 1) {
      return externalRoute;
    }
    if (!material) return null;
    if (material.route && Array.isArray(material.route.path) && material.route.path.length > 1) {
      return material.route;
    }
    var routes = (mapData && mapData.routes) || {};
    var code = material.routeCode || material.route_code;
    if (code && routes[code]) return routes[code];
    var text = [material.title, material.summary, material.content].join(' ');
    var matched = Object.keys(routes).find(function (key) {
      var route = routes[key] || {};
      return (route.keywords || []).some(function (word) { return text.indexOf(word) >= 0; });
    });
    return matched ? routes[matched] : null;
  }

  /**
   * 素材地图动效统一入口，优先级：路线 > 行政区高亮 > 点位闪烁。
   * @param {Object} material 素材对象。
   * @param {Object} externalRoute 查询接口随包返回的路线对象（可选）。
   * @returns {string} 动效类型：route / region / point / none。
   */
  function playMaterialMapMotion(material, externalRoute) {
    var route = findRoute(material, externalRoute);
    if (route) {
      drawRoute(route);
      return 'route';
    }
    var code = material && material.map_region_code ? String(material.map_region_code) : '';
    var regionName = resolveRegionName(code);
    if (regionName) {
      var loc = findRegionLocation(regionName, material);
      var provinceCode = code.slice(0, 2) + '0000';
      flashRegion(regionName, provinceCode, loc && loc.lat, loc && loc.lng);
      if (vectorMap && typeof vectorMap.highlightRegion === 'function') {
        vectorMap.highlightRegion(code);
      }
      if (loc) focusPoint(loc.lat, loc.lng);
      return 'region';
    }
    var own = extractLatLng(material);
    var match = own ? { name: material.title, lat: own.lat, lng: own.lng } : findCityMatch(material);
    if (match && isFinite(match.lat) && isFinite(match.lng)) {
      flashPoint(match.name, match.lat, match.lng);
      focusPoint(match.lat, match.lng);
      return 'point';
    }
    return 'none';
  }

  /**
   * B3 封面外链白名单判定：仅 https、仅白名单域名及其子域；非白名单绝不渲染。
   * @param {string} raw 封面 URL
   * @returns {boolean} 是否允许浏览器端直连展示
   */
  function isCoverUrlAllowed(raw) {
    try {
      var url = new URL(String(raw || ''), location.href);
      if (url.protocol !== 'https:') return false;
      var host = url.hostname.toLowerCase();
      var list = (mapData && mapData.coverUrlWhitelist) || [];
      return list.some(function (base) {
        var b = String(base || '').trim().toLowerCase();
        return Boolean(b) && (host === b || host.slice(-(b.length + 1)) === '.' + b);
      });
    } catch (err) {
      return false;
    }
  }

  /**
   * B3 展示门禁三条件：material_valid=true、audit_status=1、content_landing='link_only'，
   * 并额外排除已下架条目；audit_status=2 绝不出现在前端。
   * @param {Object} material 素材/线索对象
   * @returns {boolean} 是否可展示封面
   */
  function canShowCover(material) {
    if (!material || Number(material.audit_status) !== 1) return false;
    if (material.material_valid === false || material.takedown_status === 1) return false;
    if (material.content_landing && material.content_landing !== 'link_only') return false;
    return isCoverUrlAllowed(material.cover_url);
  }

  /**
   * 渲染封面缩略图：浏览器端直连第三方 CDN，我方不代理/不缓存字节（no-store 语义）。
   * 不下载原图、不写对象存储；音视频文件同样不落地。
   * @param {Object} material 当前卡片素材
   * @returns {void}
   */
  function renderCardCover(material) {
    var card = $('queryResult');
    var old = card.querySelector('.km-result-cover-host');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    if (!canShowCover(material)) return;
    var img = document.createElement('img');
    img.className = 'km-result-cover';
    img.src = String(material.cover_url);
    img.alt = '封面缩略图（第三方外链）';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.setAttribute('data-no-store', '1');
    var host = document.createElement('div');
    host.className = 'km-result-cover-host';
    host.appendChild(img);
    var actions = card.querySelector('.km-query-result-actions');
    if (actions) card.insertBefore(host, actions);
    else card.appendChild(host);
  }

  /** 展示查询/点位结果卡。 */
  function showResultCard(material, fromPool, msg) {
    $('queryResult').classList.remove('hidden');
    if (!material) {
      $('queryResultTitle').textContent = '暂时没有找到合适素材';
      $('queryResultDesc').textContent = msg || '请更换关键词重试';
      $('queryResultBadge').textContent = '降级提示';
      $('openDetailBtn').classList.add('hidden');
      $('autoNavTip').textContent = '';
      currentMaterialId = null;
      currentMaterial = null;
      renderCardCover(null);
      return;
    }
    $('openDetailBtn').classList.remove('hidden');
    renderCardCover(material);
    $('queryResultTitle').textContent = material.title || '';
    $('queryResultDesc').textContent = String(material.summary || material.content || '').slice(0, 52);
    $('queryResultBadge').textContent = fromPool ? '推荐池命中' : 'AI 生成';
    currentMaterialId = material.id;
    currentMaterial = material;
  }

  /** 打开详情页，携带 source 与命中行政区信息。 */
  function openDetail(source) {
    if (!currentMaterialId) return;
    if (autoNavTimer) clearTimeout(autoNavTimer);
    var params = new URLSearchParams();
    params.set('id', currentMaterialId);
    params.set('source', source || lastSource || 'keyword');
    if (lastRegionCode) {
      params.set('region', lastRegionName);
      params.set('code', lastRegionCode);
    }
    openDetailInNewTab(params);
  }

  /**
   * 在新标签页打开素材详情：用虚拟 <a target=_blank rel=noopener> 触发，
   * 优于 JS window.open（弹窗拦截场景更稳），且不改变按钮元素类型与事件委托。
   * trace 兜底：把当前页链路 ID 追加到 URL，供详情页回写 sessionStorage（见架构 §3.5）。
   * @param {URLSearchParams} params 已构造的查询参数（id/source/region/code）
   */
  function openDetailInNewTab(params) {
    var trace = window.KM_API && window.KM_API.getTraceId ? window.KM_API.getTraceId() : '';
    if (trace) params.set('trace', trace);
    var url = '/material-detail.html?' + params.toString();
    var a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  /* --------------------------- 素材速览抽屉 --------------------------- */
  /** 把素材写入本机最近浏览（F-35 链路，最多 3 条）。 */
  function recordDrawerRecent(material) {
    try {
      var arr = JSON.parse(localStorage.getItem('km_recent') || '[]');
      if (!Array.isArray(arr)) arr = [];
      arr = arr.filter(function (item) { return item.id !== material.id; });
      arr.unshift({ id: material.id, title: material.title || '素材' });
      localStorage.setItem('km_recent', JSON.stringify(arr.slice(0, 3)));
    } catch (err) {
      return;
    }
  }

  /** 抽屉打开时沿用详情页北极星埋点参数。 */
  function trackDrawerDetailView(material) {
    api.track(
      'material_detail_view',
      {
        material_id: material.id,
        content_type: material.content_type || '',
        source: lastSource,
        material_valid: material.material_valid === true
      },
      { source: lastSource }
    );
  }

  /** 渲染抽屉关键字段徽标，全部 textContent 输出防 XSS。 */
  function renderDrawerMeta(material) {
    var box = $('drawerMeta');
    box.innerHTML = '';
    var structured = (material.structured && typeof material.structured === 'object') ? material.structured : {};
    var entries = [];
    Object.keys(DRAWER_FIELD_LABELS).forEach(function (key) {
      var value = structured[key];
      if (value === undefined || value === null || value === '') return;
      if (Array.isArray(value) && !value.length) return;
      var text = Array.isArray(value) ? value.join('、') : String(value);
      if (text.length > 60) text = text.slice(0, 60) + '…';
      entries.push({ label: DRAWER_FIELD_LABELS[key], value: text });
      if (entries.length >= 6) return;
    });
    entries.slice(0, 6).forEach(function (entry) {
      var chip = document.createElement('span');
      chip.className = 'km-drawer-meta-item';
      var label = document.createElement('span');
      label.className = 'km-drawer-meta-label';
      label.textContent = entry.label;
      var value = document.createElement('span');
      value.className = 'km-drawer-meta-value';
      value.textContent = entry.value;
      chip.appendChild(label);
      chip.appendChild(value);
      box.appendChild(chip);
    });
  }

  /** 渲染抽屉正文段落与标签，按行分段并保留【】小标题样式。 */
  function renderDrawerBody(material) {
    var box = $('drawerBody');
    box.innerHTML = '';
    var lines = String(material.content || material.summary || '').split('\n');
    lines.forEach(function (line) {
      var p = document.createElement('p');
      p.className = 'km-drawer-para';
      if (!line.trim()) {
        p.classList.add('km-drawer-para-blank');
      } else {
        p.textContent = line;
        if (/^【.*】/.test(line)) p.classList.add('km-drawer-para-head');
      }
      box.appendChild(p);
    });
    var tags = Array.isArray(material.tags) ? material.tags : [];
    if (tags.length) {
      var tagBox = document.createElement('div');
      tagBox.className = 'km-drawer-tags';
      tags.slice(0, 8).forEach(function (tag) {
        var chip = document.createElement('span');
        chip.className = 'km-drawer-tag';
        chip.textContent = String(tag);
        tagBox.appendChild(chip);
      });
      box.appendChild(tagBox);
    }
  }

  /** 停止抽屉朗读并复位按钮文案。 */
  function stopDrawerTts() {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    drawerUtterance = null;
    drawerSpeaking = false;
    $('drawerSpeakBtn').textContent = '朗读';
  }

  /** 朗读按钮：播放/停止当前素材正文，沿用详情页 TTS 埋点。 */
  function toggleDrawerTts() {
    if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
      api.toast('当前浏览器不支持朗读', 'error');
      return;
    }
    if (drawerSpeaking) {
      stopDrawerTts();
      if (drawerMaterial) api.track('tts_stop', { material_id: drawerMaterial.id });
      return;
    }
    var text = String((drawerMaterial && drawerMaterial.content) || '');
    if (!text) {
      api.toast('该素材暂无可朗读内容');
      return;
    }
    // 先取消上一段朗读并复位状态，再创建新 utterance，避免被复位逻辑清空引用。
    stopDrawerTts();
    drawerUtterance = new SpeechSynthesisUtterance(text);
    drawerUtterance.lang = 'zh-CN';
    drawerUtterance.rate = 1;
    drawerUtterance.onend = function () { stopDrawerTts(); };
    drawerUtterance.onerror = function () { stopDrawerTts(); };
    window.speechSynthesis.speak(drawerUtterance);
    drawerSpeaking = true;
    $('drawerSpeakBtn').textContent = '停止朗读';
    if (drawerMaterial) api.track('tts_play', { material_id: drawerMaterial.id });
  }

  /** 复制当前素材的详情页链接，保留剪贴板与 execCommand 两种路径。 */
  function copyDrawerLink() {
    if (!drawerMaterial) return;
    var params = new URLSearchParams();
    params.set('id', drawerMaterial.id);
    params.set('source', lastSource || 'keyword');
    var url = location.origin + '/material-detail.html?' + params.toString();
    function done(fallback) {
      api.toast(fallback ? '请手动复制链接：' + url : '链接已复制');
      api.track('share_link_copy', { material_id: drawerMaterial.id, fallback: Boolean(fallback) });
    }
    function manual() {
      var ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      document.body.removeChild(ta);
      done(!ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () { done(false); }).catch(manual);
    } else {
      manual();
    }
  }

  /**
   * 打开素材抽屉：渲染详情、触发地图联动、记录最近浏览与埋点。
   * @param {Object} material 素材对象。
   * @param {Object} options 可选参数 { badge, route, source }。
   */
  function openMaterialDrawer(material, options) {
    if (!material) return;
    var opts = options || {};
    drawerMaterial = material;
    currentMaterial = material;
    currentMaterialId = material.id || currentMaterialId;
    if (opts.source) lastSource = opts.source;
    $('drawerTitle').textContent = material.title || '未命名素材';
    $('drawerBadge').textContent = opts.badge || (opts.fromPool ? '推荐池命中' : 'AI 生成');
    $('drawerContentType').textContent = DRAWER_TYPE_LABELS[material.content_type] || '';
    renderDrawerMeta(material);
    renderDrawerBody(material);
    var motion = playMaterialMapMotion(material, opts.route || lastRoute);
    var tips = {
      route: '已播放路线动画',
      region: '已在地图上高亮相关行政区',
      point: '已定位并闪烁关联点位',
      none: '该素材暂无地理坐标'
    };
    $('drawerMotionTip').textContent = '地图联动：' + (tips[motion] || '已完成');
    recordDrawerRecent(material);
    trackDrawerDetailView(material);
    stopDrawerTts();
    var drawer = $('materialDrawer');
    drawer.classList.add('is-open');
    drawer.setAttribute('aria-hidden', 'false');
    $('drawerClose').focus();
  }

  /** 关闭素材抽屉：半透明遮罩淡出，抽屉右侧滑出，同时停止朗读。 */
  function closeMaterialDrawer() {
    var drawer = $('materialDrawer');
    if (!drawer.classList.contains('is-open')) return;
    stopDrawerTts();
    drawer.classList.remove('is-open');
    drawer.setAttribute('aria-hidden', 'true');
  }

  /** 关键词提问（推荐池优先，未命中后端转 AI）。 */
  async function onSearch() {
    var keyword = $('keyword').value.trim();
    if (!keyword) {
      api.toast('请输入关键词');
      $('keyword').focus();
      return;
    }
    lastSource = 'keyword';
    setLoading(true);
    api.track('search_query_submit', { keyword: keyword }, { source: 'keyword' });
    try {
      var data = await api.post('/api/material/query', {
        keyword: keyword,
        userToken: api.userToken(),
        sessionId: api.sessionId()
      });
      setLoading(false);
      lastRoute = null;
      if (data.fallback) {
        showResultCard(data.guess || null, false, data.msg);
        if (data.guess) {
          $('queryResultBadge').textContent = '猜你想看';
          $('openDetailBtn').classList.remove('hidden');
          $('autoNavTip').textContent = '点击卡片查看素材详情';
        }
        return;
      }
      lastRoute = data.route || null;
      showResultCard(data.material, data.fromPool);
      playMaterialMapMotion(data.material, data.route);
      $('autoNavTip').textContent = '点击卡片查看素材详情';
    } catch (err) {
      setLoading(false);
      $('mapError').classList.remove('hidden');
      api.toast(err.message || '查询失败', 'error');
    }
  }

  /** 地图点位点击。 */
  async function onPointClick(point) {
    lastSource = 'point';
    api.track('map_point_click', { point_code: point.pointCode }, { source: 'point' });
    setLoading(true);
    try {
      var url = '/api/material/point/' + encodeURIComponent(point.pointCode) +
        '?userToken=' + encodeURIComponent(api.userToken()) +
        '&sessionId=' + encodeURIComponent(api.sessionId());
      var data = await api.get(url);
      setLoading(false);
      if (data.fallback || !data.material) {
        api.toast(data.msg || '暂时无法生成该内容', 'error');
        return;
      }
      currentMaterialId = data.material.id;
      lastRoute = data.route || null;
      if (data.map_region_code) flashRegion(data.province, data.map_region_code, point.lat, point.lng);
      showResultCard(data.material, data.fromPool);
      $('autoNavTip').textContent = '点击卡片查看素材详情';
      openMaterialDrawer(data.material, { badge: '地图点位', source: 'point', route: data.route });
    } catch (err) {
      setLoading(false);
      api.toast(err.message || '点位查询失败', 'error');
    }
  }

  /** 常驻话题卡片。 */
  async function loadTopics() {
    try {
      var data = await api.get('/api/topics');
      topicsData = data;
      var list = data.permanent || [];
      var panel = $('topicsPanel');
      panel.innerHTML = '';
      if (!list.length) {
        $('topicsEmpty').classList.remove('hidden');
      } else {
        $('topicsEmpty').classList.add('hidden');
        list.forEach(function (topic) {
          var card = document.createElement('button');
          card.type = 'button';
          card.className = 'km-topic-card';
          var title = document.createElement('span');
          title.className = 'km-topic-title';
          title.textContent = topic.title || '';
          var desc = document.createElement('span');
          desc.className = 'km-topic-desc';
          desc.textContent = topic.description || '';
          card.appendChild(title);
          card.appendChild(desc);
          card.addEventListener('click', function () { onTopicClick(topic); });
          panel.appendChild(card);
        });
      }
      showOccasional();
    } catch (err) {
      $('topicsEmpty').classList.remove('hidden');
    }
  }

  /** 点击话题：用绑定的 sourceKey 走同一查询链路。 */
  async function onTopicClick(topic) {
    api.track('topic_card_click', { topic_id: topic.id });
    if (!topic.sourceKey) {
      api.toast('该话题内容准备中');
      return;
    }
    lastSource = 'keyword';
    setLoading(true);
    try {
      var data = await api.post('/api/material/query', {
        keyword: topic.sourceKey,
        userToken: api.userToken(),
        sessionId: api.sessionId()
      });
      setLoading(false);
      if (data.fallback || !data.material) {
        api.toast(data.msg || '内容准备中');
        return;
      }
      currentMaterialId = data.material.id;
      lastRoute = data.route || null;
      if (data.route) drawRoute(data.route);
      showResultCard(data.material, data.fromPool);
      openMaterialDrawer(data.material, { badge: '话题推荐', source: 'keyword', route: data.route });
    } catch (err) {
      setLoading(false);
      api.toast(err.message || '话题加载失败', 'error');
    }
  }

  /** F-33 今日钩子卡：按日期取模选一个点位，复用话题卡组件。 */
  function renderToday() {
    var points = (mapData && mapData.points) || [];
    var box = $('todayCard');
    box.innerHTML = '';
    if (!points.length) {
      var empty = document.createElement('div');
      empty.className = 'km-state km-state-empty';
      empty.textContent = '今日暂无推荐';
      box.appendChild(empty);
      return;
    }
    var index = new Date().getDate() % points.length;
    var point = points[index];
    var card = document.createElement('button');
    card.type = 'button';
    card.className = 'km-topic-card today';
    var title = document.createElement('span');
    title.className = 'km-topic-title';
    title.textContent = '今日一城：' + point.name;
    var desc = document.createElement('span');
    desc.className = 'km-topic-desc';
    desc.textContent = point.summary || '';
    card.appendChild(title);
    card.appendChild(desc);
    card.addEventListener('click', function () { onPointClick(point); });
    box.appendChild(card);
  }

  /** F-12 不定期话题弹窗：会话内首弹，关闭后 sessionStorage 标记不再弹。 */
  function showOccasional() {
    var list = (topicsData && topicsData.occasional) || [];
    if (!list.length || sessionStorage.getItem('km_occasional_closed')) return;
    var topic = list[0];
    $('occasionalTitle').textContent = topic.title || '不定期话题';
    $('occasionalDesc').textContent = topic.description || '';
    $('occasionalModal').classList.remove('hidden');
    api.track('topic_popup_view', { topic_id: topic.id });
  }

  function closeOccasional() {
    $('occasionalModal').classList.add('hidden');
    sessionStorage.setItem('km_occasional_closed', '1');
    var list = (topicsData && topicsData.occasional) || [];
    api.track('topic_popup_close', { topic_id: list.length ? list[0].id : 0 });
  }

  /** 加载基础数据（首次 init / 失败重试共用，避免重复初始化 Leaflet）。 */
  async function loadData() {
    var data = await api.get('/api/map/points');
    mapData = data;
    if (!map && !vectorMap) await initMap();
    await loadTopics();
    renderToday();
  }

  function bindEvents() {
    $('searchBtn').addEventListener('click', onSearch);
    $('keyword').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') onSearch();
    });
    $('retryBtn').addEventListener('click', function () {
      $('mapError').classList.add('hidden');
      loadData().catch(function (err) {
        $('mapError').classList.remove('hidden');
        api.toast(err.message || '重试失败', 'error');
      });
    });
    $('openDetailBtn').addEventListener('click', function () { openDetail(lastSource); });
    // 结果卡本体点击改为打开右侧抽屉；卡内「查看完整素材」仍保留直达详情页能力。
    $('queryResult').addEventListener('click', function (event) {
      if (event.target && event.target.closest &&
          (event.target.closest('#openDetailBtn') || event.target.closest('#queryResultClose'))) return;
      if (!currentMaterial) return;
      openMaterialDrawer(currentMaterial, { badge: $('queryResultBadge').textContent, route: lastRoute });
    });
    /** 关闭左下角结果卡：仅隐藏卡片，不清除地图动效与联动状态。 */
    $('queryResultClose').addEventListener('click', function () {
      $('queryResult').classList.add('hidden');
    });
    $('drawerClose').addEventListener('click', closeMaterialDrawer);
    $('drawerMask').addEventListener('click', closeMaterialDrawer);
    $('drawerDetailBtn').addEventListener('click', function () { openDetail(lastSource); });
    $('drawerSpeakBtn').addEventListener('click', toggleDrawerTts);
    $('drawerCopyBtn').addEventListener('click', copyDrawerLink);
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && $('materialDrawer').classList.contains('is-open')) {
        closeMaterialDrawer();
      }
    });
    $('occasionalClose').addEventListener('click', closeOccasional);
    $('occasionalOpen').addEventListener('click', function () {
      var list = (topicsData && topicsData.occasional) || [];
      closeOccasional();
      if (list.length) onTopicClick(list[0]);
    });
  }

  /** 启动。 */
  api.mountFooter();
  bindEvents();
  setLoading(true);
  loadData()
    .catch(function (err) {
      $('mapError').classList.remove('hidden');
      api.toast(err.message || '首页加载失败', 'error');
    })
    .then(function () {
      setLoading(false);
    });
})();
