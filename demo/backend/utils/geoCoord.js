'use strict';

/**
 * 坐标转换工具（纯数学、零依赖）。
 *
 * 坐标口径：输入一律为 WGS84（GPS 原始经纬度，十进制度）；输出按调用方指定的
 * 底图坐标系返回。中国大陆范围内（粗判 bbox）走标准偏移公式，境外点原样返回。
 * 责任边界（评审 A-1）：自有标注的坐标纠偏由本项目负责，地图厂商只纠偏其自有底图。
 * 本模块不 require 任何模块（包括 config.js），可安全用于任何依赖层。
 */

/** 圆周率常量。 */
const PI = Math.PI;
/** Krassovsky 椭球长半轴（米），GCJ-02 偏移算法常量。 */
const A = 6378245.0;
/** 第一偏心率平方，GCJ-02 偏移算法常量。 */
const EE = 0.00669342162296594323;
/** BD-09 转换使用的弧度系数：PI * 3000 / 180。 */
const X_PI = PI * 3000.0 / 180.0;

/**
 * 粗判坐标点是否在中国大陆范围之外（境外点不做任何偏移，原样返回）。
 * 口径：经度 73.66 < lng < 135.05 且纬度 3.86 < lat < 53.55 视为境内。
 * @param {number} lng 经度（十进制度）
 * @param {number} lat 纬度（十进制度）
 * @returns {boolean} true 表示境外（或边界外），调用方应原样返回输入坐标
 */
function outOfChina(lng, lat) {
  return lng < 73.66 || lng > 135.05 || lat < 3.86 || lat > 53.55;
}

/**
 * GCJ-02 纬度偏移量中间量（标准火星坐标算法辅助函数，不对外导出）。
 * @param {number} x 经度相对 105° 的差值
 * @param {number} y 纬度相对 35° 的差值
 * @returns {number} 未归一化的纬度偏移中间量
 */
function transformLat(x, y) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
  ret += (20.0 * Math.sin(y * PI) + 40.0 * Math.sin(y / 3.0 * PI)) * 2.0 / 3.0;
  ret += (160.0 * Math.sin(y / 12.0 * PI) + 320 * Math.sin(y * PI / 30.0)) * 2.0 / 3.0;
  return ret;
}

/**
 * GCJ-02 经度偏移量中间量（标准火星坐标算法辅助函数，不对外导出）。
 * @param {number} x 经度相对 105° 的差值
 * @param {number} y 纬度相对 35° 的差值
 * @returns {number} 未归一化的经度偏移中间量
 */
function transformLng(x, y) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0;
  ret += (20.0 * Math.sin(x * PI) + 40.0 * Math.sin(x / 3.0 * PI)) * 2.0 / 3.0;
  ret += (150.0 * Math.sin(x / 12.0 * PI) + 300.0 * Math.sin(x / 30.0 * PI)) * 2.0 / 3.0;
  return ret;
}

/**
 * WGS84 经纬度转换为 GCJ-02（火星坐标系）。
 * 口径：中国境内（bbox 73.66<lng<135.05 且 3.86<lat<53.55）走标准偏移公式；境外原样返回。
 * 责任：自有标注纠偏由本项目负责，厂商只纠偏其自有底图（评审 A-1）。
 * @param {number} lng 经度（WGS84，十进制度）
 * @param {number} lat 纬度（WGS84，十进制度）
 * @returns {number[]} [gcjLng, gcjLat]，保留完整浮点精度，不在函数内提前 rounding
 */
function wgs84ToGcj02(lng, lat) {
  if (outOfChina(lng, lat)) return [lng, lat];

  const dLatRaw = transformLat(lng - 105.0, lat - 35.0);
  const dLngRaw = transformLng(lng - 105.0, lat - 35.0);
  const radLat = lat / 180.0 * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);

  const dLat = (dLatRaw * 180.0) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI);
  const dLng = (dLngRaw * 180.0) / (A / sqrtMagic * Math.cos(radLat) * PI);

  return [lng + dLng, lat + dLat];
}

/**
 * GCJ-02 经纬度转换为 BD-09（百度坐标系）。
 * 口径：输入必须是 GCJ-02；中国境内走百度二次偏移公式（x_pi=PI*3000/180，
 * 经度加 0.0065、纬度加 0.006），境外原样返回。
 * 参照 wandergis/coordtransform 的 gcj02tobd09 权威实现。
 * 百度点位只能用于百度底图；下发其他底图前须先按 provider 选择正确口径。
 * @param {number} lng 经度（GCJ-02，十进制度）
 * @param {number} lat 纬度（GCJ-02，十进制度）
 * @returns {number[]} [bdLng, bdLat]，保留完整浮点精度
 */
function gcj02ToBd09(lng, lat) {
  if (outOfChina(lng, lat)) return [lng, lat];

  const x = lng;
  const y = lat;
  const z = Math.sqrt(x * x + y * y) + 0.00002 * Math.sin(y * X_PI);
  const theta = Math.atan2(y, x) + 0.000003 * Math.cos(x * X_PI);

  return [z * Math.cos(theta) + 0.0065, z * Math.sin(theta) + 0.006];
}

/**
 * 按地图 provider 把 WGS84 坐标转换为该厂商底图所需坐标系。
 * 口径：offline/amap/tencent 走 WGS84→GCJ-02；baidu 走 WGS84→GCJ-02→BD-09；境外点原样返回。
 * 未知 provider 直接抛错，避免静默降级导致标注偏移（评审 A-1）。
 * @param {number} lng 经度（WGS84，十进制度）
 * @param {number} lat 纬度（WGS84，十进制度）
 * @param {string} provider 底图标识：offline/amap/tencent/baidu
 * @returns {number[]} [lng, lat]，已转换为该 provider 底图坐标系
 * @throws {Error} provider 不是受支持的四值之一时抛出中文错误
 */
function toProviderLngLat(lng, lat, provider) {
  if (provider === 'offline' || provider === 'amap' || provider === 'tencent') {
    return wgs84ToGcj02(lng, lat);
  }
  if (provider === 'baidu') {
    const gcj = wgs84ToGcj02(lng, lat);
    return gcj02ToBd09(gcj[0], gcj[1]);
  }
  throw new Error(`不支持的地图 provider：${String(provider)}；仅支持 offline/amap/tencent/baidu`);
}

module.exports = { wgs84ToGcj02, gcj02ToBd09, toProviderLngLat };
