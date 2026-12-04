/**
 * 离线权威矢量中国地图渲染内核（零第三方依赖）。
 *
 * 数据源：本地 GeoJSON（阿里云 DataV.GeoAtlas 100000_full.json 副本），
 * 由调用方以 config.geo 传入，或从 config.geoUrl 本地静态路由加载。
 * 渲染：手写等距圆柱投影 -> 原生 SVG path；省界、十段线、城市点、知识点、路线、图例、提示。
 *
 * 全局导出：window.VectorMap = { init, ChinaGeoData, Projection, VectorMapRenderer, CityDataset, ATTRIBUTION_TEXT }
 */
(function (global) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var JD_ADCODE = '100000_JD';
  var ATTRIBUTION_TEXT = '行政区划数据：阿里云 DataV.GeoAtlas ｜ 国界以自然资源部标准地图为准 ｜ 审图号：待甲方送审取得后填写（格式参考 GS(2026)1191号，不得冒用）';

  /** 地图式交互参数：滚轮/双指缩放 1~8 倍，拖拽阈值 4px。 */
  var MIN_SCALE = 1;
  var MAX_SCALE = 8;
  var ZOOM_STEP = 1.25;
  var DRAG_THRESHOLD = 4;
  var MAX_PAN = 70;

  /**
   * 标注分级：数字越小优先级越高（碰撞时低优先级隐藏）。
   * 缩放阈值控制「概览看省名、放大看城市名」，与常见在线地图一致。
   */
  var LABEL_TYPES = {
    capital:        { priority: 0, font: 12.5, minScale: 0,    maxScale: 99, color: '#B23A2E', weight: '800' },
    knowledge:      { priority: 1, font: 11,   minScale: 1.3,  maxScale: 99, color: '#8A6A1F', weight: '700' },
    provinceCapital:{ priority: 2, font: 11,   minScale: 0,    maxScale: 99, color: '#2F6B8A', weight: '600' },
    tier12:         { priority: 3, font: 11,   minScale: 1.35, maxScale: 99, color: '#416B54', weight: '500' },
    province:       { priority: 4, font: 10.5, minScale: 0,    maxScale: 2.2, color: '#4B5C62', weight: '500' }
  };
  var LABEL_PAD = 2;

  /** 无 getBBox 环境下的近似字宽（CJK 全角，其余 0.55 倍）。 */
  function estimateTextWidth(text, fontSize) {
    var w = 0;
    for (var i = 0; i < text.length; i += 1) {
      w += /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef]/.test(text.charAt(i)) ? fontSize : fontSize * 0.55;
    }
    return w;
  }

  /** 省界填充色带（低饱和，保证标注可读）。 */
  var PROVINCE_PALETTE = [
    '#E3ECE9', '#D5E4E2'
  ];

  /** 港澳台显示名归一化：内部保留权威行政区名，显示统一加「中国」。 */
  var REGION_ALIAS = {
    '台湾省': '中国台湾',
    '香港特别行政区': '中国香港',
    '澳门特别行政区': '中国澳门',
    '中国台湾': '中国台湾',
    '中国香港': '中国香港',
    '中国澳门': '中国澳门',
    '中国香港特别行政区': '中国香港',
    '中国澳门特别行政区': '中国澳门'
  };

  /**
   * 34 个首都 / 省级行政中心。坐标为公开行政中心参考值（WGS84），
   * 与行政区数据同源投影；全国视野下不区分坐标微调。
   */
  var CAPITALS = [
    { name: '北京', level: 'capital', lng: 116.4074, lat: 39.9042, region: '北京市' },
    { name: '天津', level: 'province', lng: 117.3616, lat: 39.3434, region: '天津市' },
    { name: '石家庄', level: 'province', lng: 114.5149, lat: 38.0428, region: '河北省' },
    { name: '太原', level: 'province', lng: 112.5489, lat: 37.8706, region: '山西省' },
    { name: '呼和浩特', level: 'province', lng: 111.7492, lat: 40.8426, region: '内蒙古自治区' },
    { name: '沈阳', level: 'province', lng: 123.4315, lat: 41.8057, region: '辽宁省' },
    { name: '长春', level: 'province', lng: 125.3235, lat: 43.8171, region: '吉林省' },
    { name: '哈尔滨', level: 'province', lng: 126.5349, lat: 45.8038, region: '黑龙江省' },
    { name: '上海', level: 'province', lng: 121.4737, lat: 31.2304, region: '上海市' },
    { name: '南京', level: 'province', lng: 118.7969, lat: 32.0603, region: '江苏省' },
    { name: '杭州', level: 'province', lng: 120.1551, lat: 30.2741, region: '浙江省' },
    { name: '合肥', level: 'province', lng: 117.2272, lat: 31.8206, region: '安徽省' },
    { name: '福州', level: 'province', lng: 119.2965, lat: 26.0745, region: '福建省' },
    { name: '南昌', level: 'province', lng: 115.8579, lat: 28.6820, region: '江西省' },
    { name: '济南', level: 'province', lng: 117.1201, lat: 36.6512, region: '山东省' },
    { name: '郑州', level: 'province', lng: 113.6254, lat: 34.7466, region: '河南省' },
    { name: '武汉', level: 'province', lng: 114.3055, lat: 30.5928, region: '湖北省' },
    { name: '长沙', level: 'province', lng: 112.9388, lat: 28.2282, region: '湖南省' },
    { name: '广州', level: 'province', lng: 113.2644, lat: 23.1291, region: '广东省' },
    { name: '南宁', level: 'province', lng: 108.3669, lat: 22.8170, region: '广西壮族自治区' },
    { name: '海口', level: 'province', lng: 110.1999, lat: 20.0442, region: '海南省' },
    { name: '重庆', level: 'province', lng: 106.5516, lat: 29.5630, region: '重庆市' },
    { name: '成都', level: 'province', lng: 104.0668, lat: 30.5728, region: '四川省' },
    { name: '贵阳', level: 'province', lng: 106.6302, lat: 26.6470, region: '贵州省' },
    { name: '昆明', level: 'province', lng: 102.7183, lat: 25.0389, region: '云南省' },
    { name: '拉萨', level: 'province', lng: 91.1721, lat: 29.6520, region: '西藏自治区' },
    { name: '西安', level: 'province', lng: 108.9398, lat: 34.3416, region: '陕西省' },
    { name: '兰州', level: 'province', lng: 103.8343, lat: 36.0611, region: '甘肃省' },
    { name: '西宁', level: 'province', lng: 101.7782, lat: 36.6171, region: '青海省' },
    { name: '银川', level: 'province', lng: 106.2309, lat: 38.4872, region: '宁夏回族自治区' },
    { name: '乌鲁木齐', level: 'province', lng: 87.6168, lat: 43.8256, region: '新疆维吾尔自治区' },
    { name: '台北', level: 'province', lng: 121.5654, lat: 25.0330, region: '中国台湾' },
    { name: '中国香港', level: 'province', lng: 114.1694, lat: 22.3193, region: '中国香港特别行政区' },
    { name: '中国澳门', level: 'province', lng: 113.5439, lat: 22.1987, region: '中国澳门特别行政区' }
  ];

  /** 14 个非省会一二线代表城市。 */
  var TIER12 = [
    { name: '深圳', level: 'tier12', lng: 114.0579, lat: 22.5431, region: '广东省' },
    { name: '苏州', level: 'tier12', lng: 120.5853, lat: 31.2989, region: '江苏省' },
    { name: '青岛', level: 'tier12', lng: 120.3826, lat: 36.0671, region: '山东省' },
    { name: '宁波', level: 'tier12', lng: 121.5440, lat: 29.8683, region: '浙江省' },
    { name: '厦门', level: 'tier12', lng: 118.0894, lat: 24.4798, region: '福建省' },
    { name: '大连', level: 'tier12', lng: 121.6147, lat: 38.9140, region: '辽宁省' },
    { name: '东莞', level: 'tier12', lng: 113.7518, lat: 23.0207, region: '广东省' },
    { name: '佛山', level: 'tier12', lng: 113.1214, lat: 23.0218, region: '广东省' },
    { name: '无锡', level: 'tier12', lng: 120.3119, lat: 31.4912, region: '江苏省' },
    { name: '温州', level: 'tier12', lng: 120.6994, lat: 27.9938, region: '浙江省' },
    { name: '洛阳', level: 'tier12', lng: 112.4540, lat: 34.6197, region: '河南省' },
    { name: '烟台', level: 'tier12', lng: 121.4479, lat: 37.4638, region: '山东省' },
    { name: '泉州', level: 'tier12', lng: 118.6757, lat: 24.8741, region: '福建省' },
    { name: '唐山', level: 'tier12', lng: 118.1802, lat: 39.6305, region: '河北省' }
  ];

  /** 归一化行政区显示名（港澳台统一冠以「中国」）。 */
  function normalizeRegionName(name) {
    var key = String(name == null ? '' : name);
    return Object.prototype.hasOwnProperty.call(REGION_ALIAS, key) ? REGION_ALIAS[key] : key;
  }

  /** 计算要素集合的经纬度包围盒：[minLng, minLat, maxLng, maxLat]。 */
  function computeBBox(features) {
    var box = [Infinity, Infinity, -Infinity, -Infinity];
    function walk(coords) {
      if (!coords || !coords.length) return;
      if (typeof coords[0] === 'number') {
        var lng = Number(coords[0]);
        var lat = Number(coords[1]);
        if (!isFinite(lng) || !isFinite(lat)) return;
        if (lng < box[0]) box[0] = lng;
        if (lat < box[1]) box[1] = lat;
        if (lng > box[2]) box[2] = lng;
        if (lat > box[3]) box[3] = lat;
        return;
      }
      for (var i = 0; i < coords.length; i += 1) walk(coords[i]);
    }
    features.forEach(function (feature) {
      if (feature && feature.geometry) walk(feature.geometry.coordinates);
    });
    if (!isFinite(box[0])) return [73.5, 3.4, 135.1, 53.56];
    return box;
  }

  /**
   * GeoJSON 数据封装与前置校验。
   * 校验失败必须拒绝渲染，防止误用缺十段线/诸岛的非 _full 数据。
   */
  function ChinaGeoData(json) {
    this.json = json || null;
    this.features = (json && Array.isArray(json.features)) ? json.features : [];
  }

  ChinaGeoData.prototype.validate = function () {
    if (!this.json || this.json.type !== 'FeatureCollection') {
      throw new Error('GeoJSON 类型不是 FeatureCollection');
    }
    if (this.features.length !== 35) {
      throw new Error('GeoJSON 要素数应为 35，实际为 ' + this.features.length);
    }
    if (!this.getNineDash()) {
      throw new Error('GeoJSON 缺少 adcode=100000_JD 的十段线要素');
    }
    var required = ['710000', '810000', '820000', '460000'];
    var self = this;
    required.forEach(function (code) {
      var hit = self.features.some(function (f) {
        return String(f.properties && f.properties.adcode) === code;
      });
      if (!hit) throw new Error('GeoJSON 缺少行政区要素 ' + code);
    });
    return true;
  };

  ChinaGeoData.prototype.getProvinces = function () {
    return this.features.filter(function (f) {
      return String(f.properties && f.properties.adcode) !== JD_ADCODE;
    });
  };

  ChinaGeoData.prototype.getNineDash = function () {
    for (var i = 0; i < this.features.length; i += 1) {
      if (String(this.features[i].properties && this.features[i].properties.adcode) === JD_ADCODE) {
        return this.features[i];
      }
    }
    return null;
  };

  /** 等距圆柱投影（按中纬度余弦校正横向比例），保证所有图层同一函数。 */
  function Projection(width, height) {
    this.width = Number(width) || 960;
    this.height = Number(height) || 600;
    this.padding = 18;
    this.minLng = 73.5;
    this.maxLng = 135.1;
    this.minLat = 3.4;
    this.maxLat = 53.56;
    this.k = 1;
    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;
  }

  Projection.prototype.fitBounds = function (features) {
    var box = computeBBox(features);
    this.minLng = box[0];
    this.minLat = box[1];
    this.maxLng = box[2];
    this.maxLat = box[3];
    var midLat = (this.minLat + this.maxLat) / 2;
    this.k = Math.cos(midLat * Math.PI / 180) || 1;
    var spanX = (this.maxLng - this.minLng) * this.k;
    var spanY = this.maxLat - this.minLat;
    var availW = Math.max(1, this.width - 2 * this.padding);
    var availH = Math.max(1, this.height - 2 * this.padding);
    this.scale = Math.min(availW / spanX, availH / spanY);
    this.offsetX = (availW - spanX * this.scale) / 2 + this.padding;
    this.offsetY = (availH - spanY * this.scale) / 2 + this.padding;
  };

  Projection.prototype.project = function (lng, lat) {
    var x = this.offsetX + (Number(lng) - this.minLng) * this.k * this.scale;
    var y = this.offsetY + (this.maxLat - Number(lat)) * this.scale;
    return { x: x, y: y };
  };

  /** CityDataset：分级城市数据与显示名归一化。 */
  function CityDataset() {
    this.capitals = CAPITALS.slice();
    this.tier12 = TIER12.slice();
    this.knowledge = [];
  }

  CityDataset.prototype.setKnowledge = function (points) {
    var list = Array.isArray(points) ? points : [];
    this.knowledge = list.map(function (p) {
      return {
        id: String(p.pointCode || p.id || p.name || ''),
        pointCode: String(p.pointCode || p.id || ''),
        name: String(p.name || ''),
        level: 'knowledge',
        lng: Number(p.lng),
        lat: Number(p.lat),
        region: String(p.province || ''),
        summary: String(p.summary || '')
      };
    }).filter(function (p) {
      return isFinite(p.lng) && isFinite(p.lat) && p.name;
    });
    return this.knowledge;
  };

  CityDataset.prototype.normalizeRegionName = normalizeRegionName;

  /** 创建 SVG 元素（统一命名空间）。 */
  function svgEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs || {}).forEach(function (key) {
      el.setAttribute(key, String(attrs[key]));
    });
    return el;
  }

  /** 把 Polygon / MultiPolygon 的所有环转成单条 SVG path。 */
  function geometryToPath(geometry, proj) {
    if (!geometry) return '';
    var polygons = geometry.type === 'Polygon'
      ? [geometry.coordinates]
      : (geometry.type === 'MultiPolygon' ? geometry.coordinates : []);
    var parts = [];
    polygons.forEach(function (polygon) {
      if (!Array.isArray(polygon)) return;
      polygon.forEach(function (ring) {
        if (!Array.isArray(ring) || ring.length < 3) return;
        var seg = [];
        for (var i = 0; i < ring.length; i += 1) {
          var pt = proj.project(ring[i][0], ring[i][1]);
          seg.push((i === 0 ? 'M' : 'L') + pt.x.toFixed(1) + ',' + pt.y.toFixed(1));
        }
        parts.push(seg.join('') + 'Z');
      });
    });
    return parts.join('');
  }

  /** 沿 parentNode 向上找带指定属性的最近元素（兼容 SVG 元素）。 */
  function closestWithAttr(node, attr) {
    var cur = node;
    while (cur && cur !== document) {
      if (cur.getAttribute && cur.getAttribute(attr) != null) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  /**
   * 渲染器：容器 -> SVG -> 省界/十段线/城市/知识点 -> 图例/tooltip。
   */
  function VectorMapRenderer(config, geoData, container) {
    this.config = config || {};
    this.container = container;
    this.geo = geoData;
    this.proj = new Projection(
      container.clientWidth || Number(this.config.width) || 960,
      container.clientHeight || Number(this.config.height) || 600
    );
    this.cities = new CityDataset();
    this.cities.setKnowledge(this.config.points);
    this._nodes = [];
    this._listeners = [];
    this._routeTimer = null;
    this._flashTimer = null;
    this._regionTimer = null;
    this._focusRAF = null;
    this._onTooltipMove = null;
    this._onTooltipLeave = null;
    this.viewport = null;
    this._view = { scale: 1, x: 0, y: 0 };
    this._pointers = {};
    this._dragStart = null;
    this._pinchStart = null;
    this._suppressClick = false;
    this._zoomControl = null;
    this._zoomInBtn = null;
    this._zoomOutBtn = null;
    this._zoomResetBtn = null;
    this._scaleLabel = null;
    this._labelDefs = [];
    this._anchors = [];
    this._labelSeq = 0;
  }

  VectorMapRenderer.prototype._track = function (node) {
    this._nodes.push(node);
    return node;
  };

  VectorMapRenderer.prototype._listen = function (target, type, handler, options) {
    target.addEventListener(type, handler, options);
    this._listeners.push([target, type, handler, options]);
  };

  /**
   * 创建屏幕空间锚定组：内部尺寸（圆点半径/字号/偏移）不随地图缩放变化，
   * 但锚点位置随地图一起缩放平移。这样放大后标注不会变大、也不会因相对位移而重叠。
   */
  VectorMapRenderer.prototype._makeAnchor = function (ax, ay) {
    var g = svgEl('g', { 'class': 'vm-anchor' });
    this._anchors.push({ node: g, ax: ax, ay: ay });
    return g;
  };

  /** 注册一个标注定义，供碰撞检测与分级显示使用。 */
  VectorMapRenderer.prototype._addLabel = function (def) {
    var type = LABEL_TYPES[def.type] || LABEL_TYPES.provinceCapital;
    var node = svgEl('text', {
      'class': 'vm-label vm-label-' + def.type,
      'x': (def.ax + (def.offsetX || 0)).toFixed(2),
      'y': (def.ay + (def.offsetY || 3)).toFixed(2),
      'text-anchor': def.anchor || 'start'
    });
    node.setAttribute('fill', type.color);
    node.setAttribute('font-size', type.font);
    node.setAttribute('font-weight', type.weight);
    node.textContent = def.text;
    def.node = node;
    def.cfg = type;
    def.seq = this._labelSeq++;
    def.priority = type.priority;
    def.fontSize = type.font;
    this._labelDefs.push(def);
    return node;
  };

  VectorMapRenderer.prototype.render = function () {
    this.proj.fitBounds(this.geo.features);
    this._buildRoot();
    this.bindMapInteraction();
    this.renderZoomControl();
    this.renderProvinces();
    this.renderNineDashLine();
    this.renderCities(this.cities.capitals.concat(this.cities.tier12));
    this.renderKnowledgePoints(this.cities.knowledge);
    this.measureLabels();
    this._applyView();
    this.renderLegend();
    this.bindTooltip();
    if (this.config.attribution) this._renderAttribution();
    return this;
  };

  VectorMapRenderer.prototype._buildRoot = function () {
    this.container.classList.add('vm-root');
    var svg = svgEl('svg', {
      'class': 'vm-svg',
      'viewBox': '0 0 ' + this.proj.width + ' ' + this.proj.height,
      'preserveAspectRatio': 'xMidYMid meet',
      'role': 'img',
      'aria-label': '中国行政区矢量地图（含十段线与南海诸岛）'
    });

    var bg = svgEl('rect', { 'class': 'vm-ocean', x: 0, y: 0, width: this.proj.width, height: this.proj.height });
    svg.appendChild(bg);

    // 所有地理图层放进同一个 viewport，缩放/平移只改它的 transform。
    var viewport = svgEl('g', { 'class': 'vm-viewport' });
    this.layerProvinces = svgEl('g', { 'class': 'vm-layer vm-layer-provinces' });
    // 高亮描边单独成层，绘制在所有省填充之上：SVG 按文档顺序绘制，
    // 若直接在 .vm-province:hover 上加粗描边，会被后绘制的邻省填充盖掉外半段（如湖北被湖南/重庆/陕西遮盖），
    // 表现为 hover 边沿线缺一段。此层只画轮廓、不填充，保证高亮描边完整。
    this.layerHighlight = svgEl('g', { 'class': 'vm-layer vm-layer-highlight' });
    this.highlightOutline = svgEl('path', { 'class': 'vm-highlight-outline', d: '' });
    this.layerHighlight.appendChild(this.highlightOutline);
    this.layerNineDash = svgEl('g', { 'class': 'vm-layer vm-layer-nine-dash' });
    this.layerLabels = svgEl('g', { 'class': 'vm-layer vm-layer-labels' });
    this.layerRoute = svgEl('g', { 'class': 'vm-layer vm-layer-route' });
    this.layerCities = svgEl('g', { 'class': 'vm-layer vm-layer-cities' });
    this.layerKnowledge = svgEl('g', { 'class': 'vm-layer vm-layer-knowledge' });
    this.layerFlash = svgEl('g', { 'class': 'vm-layer vm-layer-flash' });
    viewport.appendChild(this.layerProvinces);
    viewport.appendChild(this.layerHighlight);
    viewport.appendChild(this.layerNineDash);
    viewport.appendChild(this.layerRoute);
    viewport.appendChild(this.layerCities);
    viewport.appendChild(this.layerKnowledge);
    viewport.appendChild(this.layerLabels);
    viewport.appendChild(this.layerFlash);
    svg.appendChild(viewport);
    this.viewport = viewport;
    this.container.appendChild(svg);
    this._track(svg);
    this.svg = svg;

    var tooltip = document.createElement('div');
    tooltip.className = 'vm-tooltip';
    tooltip.setAttribute('role', 'status');
    this.container.appendChild(tooltip);
    this._track(tooltip);
    this.tooltip = tooltip;
  };

  VectorMapRenderer.prototype.renderProvinces = function () {
    var self = this;
    var provinces = this.geo.getProvinces();
    provinces.forEach(function (feature, index) {
      var props = feature.properties || {};
      var adcode = String(props.adcode || '');
      var official = String(props.name || '');
      var display = normalizeRegionName(official);
      var d = geometryToPath(feature.geometry, self.proj);
      if (!d) return;
      var path = svgEl('path', {
        'class': 'vm-province',
        'd': d,
        'fill': PROVINCE_PALETTE[index % PROVINCE_PALETTE.length],
        'data-tip': display + '（' + official + '） · 行政代码 ' + adcode,
        'data-adcode': adcode
      });
      self.layerProvinces.appendChild(path);
    });

    // 省名标签：优先用几何中心 centroid 与省会错开；港澳面积过小单独上下错位。
    provinces.forEach(function (feature) {
      var props = feature.properties || {};
      var center = (Array.isArray(props.centroid) && props.centroid.length >= 2) ? props.centroid : props.center;
      if (!Array.isArray(center) || center.length < 2) return;
      var pt = self.proj.project(center[0], center[1]);
      var adcode = String(props.adcode || '');
      var offsetY = -7;
      if (adcode === '810000') offsetY = -14;
      if (adcode === '820000') offsetY = 12;
      var anchor = self._makeAnchor(pt.x, pt.y);
      anchor.appendChild(self._addLabel({
        type: 'province',
        text: normalizeRegionName(props.name),
        ax: pt.x, ay: pt.y,
        offsetX: 0, offsetY: offsetY, anchor: 'middle'
      }));
      self.layerLabels.appendChild(anchor);
    });
  };

  VectorMapRenderer.prototype.renderNineDashLine = function () {
    var feature = this.geo.getNineDash();
    if (!feature) return;
    // name 为空，必须按 adcode 取要素并显式绘制，不能按名称过滤。
    var d = geometryToPath(feature.geometry, this.proj);
    if (!d) return;
    var path = svgEl('path', {
      'class': 'vm-nine-dash',
      'd': d,
      'data-tip': '南海十段线（示意，依权威数据绘制）',
      'data-adcode': JD_ADCODE
    });
    this.layerNineDash.appendChild(path);
  };

  VectorMapRenderer.prototype.renderCities = function (cities) {
    var self = this;
    (cities || []).forEach(function (city) {
      var pt = self.proj.project(city.lng, city.lat);
      var group = svgEl('g', {
        'class': 'vm-city vm-city-' + city.level,
        'data-tip': city.name + ' · ' + (city.level === 'capital' ? '首都' : (city.level === 'tier12' ? '一二线城市' : '省级行政中心')) + ' · ' + normalizeRegionName(city.region)
      });
      var radius = city.level === 'capital' ? 5.6 : (city.level === 'province' ? 4.2 : 3.2);
      var anchor = self._makeAnchor(pt.x, pt.y);
      anchor.appendChild(svgEl('circle', { 'class': 'vm-city-dot', cx: pt.x.toFixed(1), cy: pt.y.toFixed(1), r: radius }));
      var type = city.level === 'capital' ? 'capital' : (city.level === 'tier12' ? 'tier12' : 'provinceCapital');
      var text = city.name === '北京' ? '北京（首都）' : city.name;
      anchor.appendChild(self._addLabel({
        type: type,
        text: text,
        ax: pt.x, ay: pt.y,
        offsetX: radius + 3, offsetY: 3.2, anchor: 'start'
      }));
      group.appendChild(anchor);
      self.layerCities.appendChild(group);
    });
  };

  VectorMapRenderer.prototype.renderKnowledgePoints = function (points) {
    var self = this;
    var onClick = typeof this.config.onPointClick === 'function' ? this.config.onPointClick : null;
    (points || []).forEach(function (p) {
      var pt = self.proj.project(p.lng, p.lat);
      var tip = p.name + (p.region ? ' · ' + normalizeRegionName(p.region) : '') + ' · 知识点';
      var group = svgEl('g', {
        'class': 'vm-knowledge',
        'data-tip': tip + (p.summary ? '：' + p.summary.slice(0, 40) : '')
      });
      var anchor = self._makeAnchor(pt.x, pt.y);
      anchor.appendChild(svgEl('circle', { 'class': 'vm-knowledge-halo', cx: pt.x.toFixed(1), cy: pt.y.toFixed(1), r: 8 }));
      anchor.appendChild(svgEl('circle', { 'class': 'vm-knowledge-dot', cx: pt.x.toFixed(1), cy: pt.y.toFixed(1), r: 3.6 }));
      anchor.appendChild(self._addLabel({
        type: 'knowledge',
        text: p.name,
        ax: pt.x, ay: pt.y,
        offsetX: 10, offsetY: 3, anchor: 'start'
      }));
      group.appendChild(anchor);
      if (onClick) {
        group.style.cursor = 'pointer';
        self._listen(group, 'click', function () { onClick(p); });
      }
      self.layerKnowledge.appendChild(group);
    });
  };

  /**
   * 渲染图例：左上角紧凑圆形图标按钮，hover / focus 时悬浮展开详情，不常驻遮挡地图。
   * 外层保留 .vm-legend 类名，兼容既有静态断言与调用方。
   */
  VectorMapRenderer.prototype.renderLegend = function () {
    if (this.config.legend === false) return;
    var legend = document.createElement('div');
    legend.className = 'vm-legend';
    legend.setAttribute('tabindex', '0');
    legend.setAttribute('role', 'button');
    legend.setAttribute('aria-label', '地图图例，悬停或聚焦查看详情');
    legend.setAttribute('title', '图例');
    legend.innerHTML =
      '<span class="vm-legend-icon" aria-hidden="true">' +
        '<svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true" focusable="false">' +
          '<path d="M2 3h6v6H2zM12 3h6v4h-6zM2 12h6v5H2zM12 10h6v7h-6z" fill="currentColor" opacity="0.82"/>' +
        '</svg>' +
        '<span class="vm-legend-caption">图例</span>' +
      '</span>' +
      '<div class="vm-legend-popover" role="tooltip">' +
        '<div class="vm-legend-title">地图图例</div>' +
        '<div class="vm-legend-row"><i class="vm-lg vm-lg-capital"></i><span>首都</span></div>' +
        '<div class="vm-legend-row"><i class="vm-lg vm-lg-province"></i><span>省级行政中心</span></div>' +
        '<div class="vm-legend-row"><i class="vm-lg vm-lg-tier12"></i><span>一二线城市</span></div>' +
        '<div class="vm-legend-row"><i class="vm-lg vm-lg-knowledge"></i><span>知识点位</span></div>' +
        '<div class="vm-legend-row"><i class="vm-lg vm-lg-nine"></i><span>南海十段线</span></div>' +
        '<div class="vm-legend-note">滚轮/双击缩放、拖拽平移；放大后展开城市与知识点名称，重叠标注自动避让；南海诸岛随海南省权威数据呈现；港澳台标注为「中国台湾 / 中国香港 / 中国澳门」</div>' +
      '</div>';
    this.container.appendChild(legend);
    this._track(legend);
    this.legend = legend;
  };

  VectorMapRenderer.prototype._renderAttribution = function () {
    var bar = document.createElement('div');
    bar.className = 'km-attribution';
    bar.textContent = ATTRIBUTION_TEXT;
    this.container.appendChild(bar);
    this._track(bar);
  };

  /**
   * 绑定地图提示与省份 hover 高亮：把命中省份的完整 path 同步到顶层高亮描边层，
   * 确保轮廓不被后绘制的邻省填充遮盖；离开省份时清空描边。
   * @returns {void} 无返回值；监听挂在 svg 上，由 destroy 统一解绑
   */
  VectorMapRenderer.prototype.bindTooltip = function () {
    var self = this;
    this._onTooltipMove = function (event) {
      var host = closestWithAttr(event.target, 'data-tip');
      if (!host) {
        self.tooltip.classList.remove('is-visible');
        self.highlightOutline.setAttribute('d', '');
        return;
      }
      // 省界要素才画高亮描边（用 data-adcode 判定，排除十段线/城市点等带 data-tip 的节点）。
      var adcode = host.getAttribute && host.getAttribute('data-adcode');
      var isProvince = host.classList && host.classList.contains('vm-province');
      self.highlightOutline.setAttribute('d', (isProvince && adcode && adcode !== JD_ADCODE) ? (host.getAttribute('d') || '') : '');
      self.tooltip.textContent = host.getAttribute('data-tip') || '';
      var rect = self.container.getBoundingClientRect();
      var left = event.clientX - rect.left + 14;
      var top = event.clientY - rect.top + 12;
      var maxLeft = Math.max(0, self.container.clientWidth - self.tooltip.offsetWidth - 8);
      var maxTop = Math.max(0, self.container.clientHeight - self.tooltip.offsetHeight - 8);
      self.tooltip.style.left = Math.min(left, maxLeft) + 'px';
      self.tooltip.style.top = Math.min(top, maxTop) + 'px';
      self.tooltip.classList.add('is-visible');
    };
    this._onTooltipLeave = function () {
      self.tooltip.classList.remove('is-visible');
      self.highlightOutline.setAttribute('d', '');
    };
    this._listen(this.svg, 'mousemove', this._onTooltipMove);
    this._listen(this.svg, 'mouseleave', this._onTooltipLeave);
  };

  /** 客户端坐标 -> SVG 根坐标系（自动处理 viewBox 留白）。 */
  VectorMapRenderer.prototype._svgPoint = function (clientX, clientY) {
    var svg = this.svg;
    if (svg && typeof svg.createSVGPoint === 'function') {
      var pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      var ctm = svg.getScreenCTM();
      if (ctm) {
        var p = pt.matrixTransform(ctm.inverse());
        return { x: p.x, y: p.y };
      }
    }
    var rect = (svg || this.container).getBoundingClientRect();
    return {
      x: (clientX - rect.left) * (this.proj.width / Math.max(1, rect.width)),
      y: (clientY - rect.top) * (this.proj.height / Math.max(1, rect.height))
    };
  };

  VectorMapRenderer.prototype._pinchState = function () {
    var ids = Object.keys(this._pointers);
    if (ids.length < 2) return null;
    var a = this._pointers[ids[0]];
    var b = this._pointers[ids[1]];
    var dx = a.x - b.x;
    var dy = a.y - b.y;
    return {
      dist: Math.max(1, Math.sqrt(dx * dx + dy * dy)),
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    };
  };

  VectorMapRenderer.prototype._clampView = function () {
    var s = this._view.scale;
    var w = this.proj.width;
    var h = this.proj.height;
    this._view.x = Math.max(w * (1 - s) - MAX_PAN, Math.min(MAX_PAN, this._view.x));
    this._view.y = Math.max(h * (1 - s) - MAX_PAN, Math.min(MAX_PAN, this._view.y));
    return this;
  };

  VectorMapRenderer.prototype._applyView = function () {
    if (!this.viewport) return this;
    var v = this._view;
    this.viewport.setAttribute(
      'transform',
      'translate(' + v.x.toFixed(2) + ' ' + v.y.toFixed(2) + ') scale(' + v.scale.toFixed(4) + ')'
    );
    this._applyAnchors();
    this._layoutLabels();
    if (this._scaleLabel) this._scaleLabel.textContent = Math.round(v.scale * 100) + '%';
    if (this._zoomOutBtn) this._zoomOutBtn.disabled = v.scale <= MIN_SCALE + 0.0001;
    if (this._zoomInBtn) this._zoomInBtn.disabled = v.scale >= MAX_SCALE - 0.0001;
    return this;
  };

  /** 测量标注本地包围盒（不含 viewport/anchor 变换），用于屏幕空间碰撞检测。 */
  VectorMapRenderer.prototype.measureLabels = function () {
    this._labelDefs.forEach(function (def) {
      var box = null;
      try { box = def.node.getBBox(); } catch (err) { box = null; }
      if (box && box.width > 0 && box.height > 0) {
        def.rx = box.x - def.ax;
        def.ry = box.y - def.ay;
        def.width = box.width;
        def.height = box.height;
      } else {
        def.width = estimateTextWidth(def.text, def.fontSize);
        def.height = def.fontSize * 1.15;
        def.rx = def.offsetX || 0;
        def.ry = (def.offsetY || 3) - def.fontSize * 0.85;
        if (def.anchor === 'middle') def.rx -= def.width / 2;
      }
    });
    return this;
  };

  /** 锚定组内部反向缩放：标注字号、圆点半径在屏幕上保持恒定。 */
  VectorMapRenderer.prototype._applyAnchors = function () {
    var inv = 1 / this._view.scale;
    this._anchors.forEach(function (a) {
      a.node.setAttribute(
        'transform',
        'translate(' + a.ax.toFixed(2) + ' ' + a.ay.toFixed(2) + ') scale(' + inv.toFixed(5) +
        ') translate(' + (-a.ax).toFixed(2) + ' ' + (-a.ay).toFixed(2) + ')'
      );
    });
    return this;
  };

  VectorMapRenderer.prototype._labelVisible = function (def, scale) {
    return scale >= def.cfg.minScale && scale <= def.cfg.maxScale;
  };

  /** 按优先级停放标注：包围盒碰撞时隐藏低优先级标注，视口外标注也隐藏。 */
  VectorMapRenderer.prototype._layoutLabels = function () {
    if (!this._labelDefs.length) return this;
    var v = this._view;
    var w = this.proj.width;
    var h = this.proj.height;
    var occupied = [];
    var defs = this._labelDefs.slice().sort(function (a, b) {
      return a.priority - b.priority || a.seq - b.seq;
    });
    defs.forEach(function (def) {
      var node = def.node;
      if (!node || !node.parentNode) return;
      if (!this._labelVisible(def, v.scale)) { node.style.display = 'none'; return; }
      var left = v.x + def.ax * v.scale + def.rx;
      var top = v.y + def.ay * v.scale + def.ry;
      var box = {
        left: left - LABEL_PAD, top: top - LABEL_PAD,
        right: left + def.width + LABEL_PAD, bottom: top + def.height + LABEL_PAD
      };
      if (box.right < -10 || box.left > w + 10 || box.bottom < -10 || box.top > h + 10) {
        node.style.display = 'none';
        return;
      }
      for (var i = 0; i < occupied.length; i += 1) {
        var o = occupied[i];
        if (box.left < o.right && box.right > o.left && box.top < o.bottom && box.bottom > o.top) {
          node.style.display = 'none';
          return;
        }
      }
      node.style.display = '';
      occupied.push(box);
    }, this);
    return this;
  };

  /** 以地图坐标 (cx, cy) 为锚点缩放，锚点保持不动。 */
  VectorMapRenderer.prototype.zoomAt = function (cx, cy, factor) {
    var old = this._view.scale;
    var next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, old * Number(factor)));
    if (Math.abs(next - old) < 0.0001) return this;
    var ratio = next / old;
    this._view.x = cx - (cx - this._view.x) * ratio;
    this._view.y = cy - (cy - this._view.y) * ratio;
    this._view.scale = next;
    this._clampView();
    return this._applyView();
  };

  VectorMapRenderer.prototype.zoomBy = function (factor) {
    return this.zoomAt(this.proj.width / 2, this.proj.height / 2, factor);
  };

  VectorMapRenderer.prototype.resetView = function () {
    this._view.scale = 1;
    this._view.x = 0;
    this._view.y = 0;
    return this._applyView();
  };

  VectorMapRenderer.prototype._onPointerDown = function (event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    var p = this._svgPoint(event.clientX, event.clientY);
    this._pointers[event.pointerId] = {
      x: p.x, y: p.y, clientX: event.clientX, clientY: event.clientY
    };
    try { this.svg.setPointerCapture(event.pointerId); } catch (err) { /* 老浏览器忽略 */ }
    var count = Object.keys(this._pointers).length;
    if (count === 1) {
      this._dragStart = { x: p.x, y: p.y, tx: this._view.x, ty: this._view.y, moved: 0 };
      this._pinchStart = null;
      this.svg.classList.add('is-dragging');
    } else if (count === 2) {
      this._pinchStart = this._pinchState();
      this._dragStart = null;
    }
  };

  VectorMapRenderer.prototype._onPointerMove = function (event) {
    var prev = this._pointers[event.pointerId];
    if (!prev) return;
    var p = this._svgPoint(event.clientX, event.clientY);
    prev.x = p.x;
    prev.y = p.y;
    prev.clientX = event.clientX;
    prev.clientY = event.clientY;

    var ids = Object.keys(this._pointers);
    if (ids.length >= 2) {
      var st = this._pinchState();
      if (this._pinchStart && st) {
        var old = this._view.scale;
        var next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, old * (st.dist / this._pinchStart.dist)));
        var mid = this._pinchStart.mid;
        if (Math.abs(next - old) >= 0.0001) {
          var ratio = next / old;
          this._view.x = mid.x - (mid.x - this._view.x) * ratio;
          this._view.y = mid.y - (mid.y - this._view.y) * ratio;
          this._view.scale = next;
        }
        this._view.x += st.mid.x - mid.x;
        this._view.y += st.mid.y - mid.y;
        this._clampView();
        this._applyView();
      }
      return;
    }

    if (this._dragStart) {
      var dx = p.x - this._dragStart.x;
      var dy = p.y - this._dragStart.y;
      this._dragStart.moved = Math.max(this._dragStart.moved, Math.abs(dx) + Math.abs(dy));
      if (this._dragStart.moved > DRAG_THRESHOLD) {
        this._view.x = this._dragStart.tx + dx;
        this._view.y = this._dragStart.ty + dy;
        this._clampView();
        this._applyView();
      }
    }
  };

  VectorMapRenderer.prototype._onPointerUp = function (event) {
    if (!this._pointers[event.pointerId]) return;
    if (this._dragStart && this._dragStart.moved > DRAG_THRESHOLD) this._suppressClick = true;
    delete this._pointers[event.pointerId];
    try { this.svg.releasePointerCapture(event.pointerId); } catch (err) { /* 忽略 */ }
    var ids = Object.keys(this._pointers);
    if (ids.length < 2) this._pinchStart = null;
    if (ids.length === 1) {
      var p = this._pointers[ids[0]];
      this._dragStart = { x: p.x, y: p.y, tx: this._view.x, ty: this._view.y, moved: 0 };
    } else if (ids.length === 0) {
      this._dragStart = null;
      this.svg.classList.remove('is-dragging');
      var self = this;
      setTimeout(function () { self._suppressClick = false; }, 0);
    }
  };

  /** 滚轮缩放 + 拖拽平移 + 双指捏合（交互手感对齐常见在线地图）。 */
  VectorMapRenderer.prototype.bindMapInteraction = function () {
    var self = this;
    var svg = this.svg;
    svg.classList.add('vm-svg-interactive');
    svg.style.touchAction = 'none';

    this._listen(svg, 'wheel', function (event) {
      event.preventDefault();
      var p = self._svgPoint(event.clientX, event.clientY);
      var factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
      if (event.ctrlKey) factor = Math.exp(-event.deltaY / 160);
      self.zoomAt(p.x, p.y, factor);
    }, { passive: false });

    this._listen(svg, 'pointerdown', function (event) { self._onPointerDown(event); });
    this._listen(svg, 'pointermove', function (event) { self._onPointerMove(event); });
    this._listen(svg, 'pointerup', function (event) { self._onPointerUp(event); });
    this._listen(svg, 'pointercancel', function (event) { self._onPointerUp(event); });
    this._listen(svg, 'dblclick', function (event) {
      event.preventDefault();
      var p = self._svgPoint(event.clientX, event.clientY);
      self.zoomAt(p.x, p.y, 1.5);
    });

    // 拖拽结束后的 click 不应触发点位详情。
    this._listen(svg, 'click', function (event) {
      if (!self._suppressClick) return;
      event.preventDefault();
      event.stopPropagation();
      self._suppressClick = false;
    }, true);
    return this;
  };

  VectorMapRenderer.prototype.renderZoomControl = function () {
    if (this.config.zoomControl === false) return this;
    var self = this;
    var ctrl = document.createElement('div');
    ctrl.className = 'vm-zoom-control';
    ctrl.innerHTML =
      '<button type="button" class="vm-zoom-btn vm-zoom-in" aria-label="放大地图" title="放大">＋</button>' +
      '<span class="vm-zoom-level" aria-live="polite">100%</span>' +
      '<button type="button" class="vm-zoom-btn vm-zoom-out" aria-label="缩小地图" title="缩小">－</button>' +
      '<button type="button" class="vm-zoom-btn vm-zoom-reset" aria-label="复位地图" title="复位">复位</button>';
    this.container.appendChild(ctrl);
    this._track(ctrl);
    this._zoomControl = ctrl;
    this._zoomInBtn = ctrl.querySelector('.vm-zoom-in');
    this._zoomOutBtn = ctrl.querySelector('.vm-zoom-out');
    this._zoomResetBtn = ctrl.querySelector('.vm-zoom-reset');
    this._scaleLabel = ctrl.querySelector('.vm-zoom-level');

    this._listen(this._zoomInBtn, 'click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      self.zoomBy(ZOOM_STEP);
    });
    this._listen(this._zoomOutBtn, 'click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      self.zoomBy(1 / ZOOM_STEP);
    });
    this._listen(this._zoomResetBtn, 'click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      self.resetView();
    });
    this._applyView();
    return this;
  };

  /** 路线接口兼容：按 260ms 逐段绘制 SVG 折线。 */
  VectorMapRenderer.prototype.drawRoute = function (route) {
    this.clearRoute();
    if (!route || !Array.isArray(route.path) || route.path.length < 2) return;
    var self = this;
    var coords = route.path.map(function (p) { return self.proj.project(p.lng, p.lat); });
    var line = svgEl('polyline', { 'class': 'vm-route-line', points: '' });
    this.layerRoute.appendChild(line);
    var index = 2;
    function paint(count) {
      var pts = coords.slice(0, count).map(function (p) { return p.x.toFixed(1) + ',' + p.y.toFixed(1); }).join(' ');
      line.setAttribute('points', pts);
    }
    paint(2);
    this._routeTimer = setInterval(function () {
      if (index >= coords.length) {
        clearInterval(self._routeTimer);
        self._routeTimer = null;
        return;
      }
      index += 1;
      paint(index);
    }, 260);
  };

  VectorMapRenderer.prototype.clearRoute = function () {
    if (this._routeTimer) {
      clearInterval(this._routeTimer);
      this._routeTimer = null;
    }
    if (this.layerRoute) this.layerRoute.textContent = '';
  };

  /** 行政区闪动接口兼容：在投影后的位置脉冲显示行政区名。 */
  VectorMapRenderer.prototype.flashRegion = function (name, code, lat, lng) {
    var self = this;
    this.clearFlash();
    var pt = this.proj.project(lng || 108, lat || 34);
    var group = svgEl('g', { 'class': 'vm-flash' });
    group.appendChild(svgEl('circle', { cx: pt.x.toFixed(1), cy: pt.y.toFixed(1), r: 12 }));
    var text = svgEl('text', { 'class': 'vm-flash-text', x: pt.x.toFixed(1), y: (pt.y - 18).toFixed(1), 'text-anchor': 'middle' });
    text.textContent = normalizeRegionName(name || code || '');
    group.appendChild(text);
    this.layerFlash.appendChild(group);
    this._flashTimer = setTimeout(function () { self.clearFlash(); }, 3900);
  };

  VectorMapRenderer.prototype.clearFlash = function () {
    if (this._flashTimer) {
      clearTimeout(this._flashTimer);
      this._flashTimer = null;
    }
    if (this.layerFlash) this.layerFlash.textContent = '';
  };

  /**
   * 行政区高亮：按 GB/T 2260 六位代码给省级 path 加脉冲高亮，3.9s 后自动移除。
   * 市级代码（如 410200）自动归并到所属省级（410000）后再高亮。
   * @param {string} code 行政区代码。
   */
  VectorMapRenderer.prototype.highlightRegion = function (code) {
    var self = this;
    var codeStr = String(code || '');
    if (!codeStr || !this.layerProvinces) return this;
    if (this._regionTimer) {
      clearTimeout(this._regionTimer);
      this._regionTimer = null;
    }
    Array.prototype.forEach.call(this.layerProvinces.querySelectorAll('.vm-province'), function (path) {
      path.classList.remove('vm-region-highlight');
    });
    var provinceCode = codeStr.slice(0, 2) + '0000';
    var target = null;
    Array.prototype.some.call(this.layerProvinces.querySelectorAll('.vm-province'), function (path) {
      var adcode = String(path.getAttribute('data-adcode') || '');
      if (adcode === codeStr || adcode === provinceCode) {
        target = path;
        return true;
      }
      return false;
    });
    if (target) {
      target.classList.add('vm-region-highlight');
      this._regionTimer = setTimeout(function () {
        target.classList.remove('vm-region-highlight');
        self._regionTimer = null;
      }, 3900);
    }
    return this;
  };

  /**
   * 清除行政区高亮与定时器（幂等）：供外部统一清场时调用，复位所有省级 path 的脉冲样式。
   * @returns {VectorMapRenderer} 实例本身，便于链式调用
   */
  VectorMapRenderer.prototype.clearHighlight = function () {
    if (this._regionTimer) {
      clearTimeout(this._regionTimer);
      this._regionTimer = null;
    }
    if (this.layerProvinces) {
      Array.prototype.forEach.call(this.layerProvinces.querySelectorAll('.vm-province'), function (path) {
        path.classList.remove('vm-region-highlight');
      });
    }
    return this;
  };

  /**
   * 平滑定位到指定经纬度：在 520ms 内缓动缩放并平移，使该点居中显示。
   * @param {number} lat 纬度。
   * @param {number} lng 经度。
   * @param {number} scale 目标缩放倍数，默认 2.4（限制在 1~8）。
   */
  VectorMapRenderer.prototype.focusPoint = function (lat, lng, scale) {
    var targetScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Number(scale) || 2.4));
    var pt = this.proj.project(Number(lng) || 108, Number(lat) || 35);
    var targetX = this.proj.width / 2 - pt.x * targetScale;
    var targetY = this.proj.height / 2 - pt.y * targetScale;
    targetX = Math.max(this.proj.width * (1 - targetScale) - MAX_PAN, Math.min(MAX_PAN, targetX));
    targetY = Math.max(this.proj.height * (1 - targetScale) - MAX_PAN, Math.min(MAX_PAN, targetY));
    var from = { scale: this._view.scale, x: this._view.x, y: this._view.y };
    var to = { scale: targetScale, x: targetX, y: targetY };
    var self = this;
    if (this._focusRAF) {
      cancelAnimationFrame(this._focusRAF);
      this._focusRAF = null;
    }
    var start = null;
    var duration = 520;
    function step(timestamp) {
      if (start === null) start = timestamp;
      var t = Math.min(1, (timestamp - start) / duration);
      var eased = 1 - Math.pow(1 - t, 3);
      self._view.scale = from.scale + (to.scale - from.scale) * eased;
      self._view.x = from.x + (to.x - from.x) * eased;
      self._view.y = from.y + (to.y - from.y) * eased;
      self._applyView();
      if (t < 1) {
        self._focusRAF = requestAnimationFrame(step);
      } else {
        self._focusRAF = null;
      }
    }
    this._focusRAF = requestAnimationFrame(step);
    return this;
  };

  VectorMapRenderer.prototype.destroy = function () {
    this.clearRoute();
    this.clearFlash();
    if (this._regionTimer) {
      clearTimeout(this._regionTimer);
      this._regionTimer = null;
    }
    if (this._focusRAF) {
      cancelAnimationFrame(this._focusRAF);
      this._focusRAF = null;
    }
    this._listeners.forEach(function (item) {
      item[0].removeEventListener(item[1], item[2], item[3]);
    });
    this._listeners = [];
    this._nodes.forEach(function (node) {
      if (node.parentNode) node.parentNode.removeChild(node);
    });
    this._nodes = [];
    this.container.classList.remove('vm-root');
  };

  /**
   * 初始化入口。返回 Promise<VectorMapRenderer>；任何失败都 reject，
   * 由调用方决定是否回退其他视图，绝不白屏。
   */
  function init(config) {
    var options = config || {};
    var container = typeof options.container === 'string'
      ? document.getElementById(options.container)
      : options.container;
    if (!container) {
      return Promise.reject(new Error('VectorMap.init: 容器不存在'));
    }

    var source;
    if (options.geo) {
      source = Promise.resolve(options.geo);
    } else if (typeof fetch === 'function') {
      var url = options.geoUrl || '/data/china-geo.json';
      source = fetch(url).then(function (res) {
        if (!res.ok) throw new Error('加载 GeoJSON 失败：HTTP ' + res.status);
        return res.json();
      });
    } else {
      source = Promise.reject(new Error('未提供 GeoJSON 且环境无 fetch'));
    }

    return source.then(function (geo) {
      var data = new ChinaGeoData(geo);
      data.validate();
      var renderer = new VectorMapRenderer(options, data, container);
      try {
        renderer.render();
      } catch (err) {
        renderer.destroy();
        throw err;
      }
      return renderer;
    });
  }

  global.VectorMap = {
    init: init,
    ChinaGeoData: ChinaGeoData,
    Projection: Projection,
    VectorMapRenderer: VectorMapRenderer,
    CityDataset: CityDataset,
    normalizeRegionName: normalizeRegionName,
    ATTRIBUTION_TEXT: ATTRIBUTION_TEXT,
    MAX_SCALE: MAX_SCALE
  };
})(typeof window !== 'undefined' ? window : globalThis);
