'use strict';

/**
 * geoCoord 坐标转换单元测试（评审 A-1 / S1）。
 * 运行：D:/Program Files/nodejs/node.exe --test demo/backend/utils/geoCoord.test.js
 * 使用 Node 内置 node:test + node:assert/strict，零新增依赖。
 * 基准值由架构师实算：黄鹤楼 WGS84 [114.3023,30.5431] → GCJ-02 → BD-09。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { wgs84ToGcj02, gcj02ToBd09, toProviderLngLat } = require('./geoCoord');

/** 黄鹤楼 WGS84 经纬度（架构师实算基准输入）。 */
const HUANGHELOU_WGS84 = [114.3023, 30.5431];
/** 架构师实算的黄鹤楼 GCJ-02 基准值。 */
const HUANGHELOU_GCJ02 = [114.3077363, 30.5406671];
/**
 * 黄鹤楼 BD-09 权威基准：x_pi=PI*3000/180，z 与 theta 走标准公式，末步 +0.0065/+0.006
 * （对齐 wandergis/coordtransform 参考实现）。全精度实算 [114.3143198155,30.5463517828]。
 * 历史沿革：旧基准 [114.3142034,30.5468670] 系复算时把 x_pi 误用为 PI 所致，已作废；
 * 架构师已更正 docs/20 §2.1 与 docs/18-附录A §5.2，本文件仅保留最终口径。
 */
const HUANGHELOU_BD09 = [114.3143198, 30.5463518];
/** 分量允许绝对误差（约 0.1 米，对应 1e-6 度）。 */
const EPSILON = 1e-6;

/**
 * 断言两个坐标数组逐分量误差不超过给定容差。
 * @param {number[]} actual 实际坐标 [lng, lat]
 * @param {number[]} expected 期望坐标 [lng, lat]
 * @param {number} epsilon 分量允许绝对误差
 * @param {string} label 断言说明
 * @returns {void}
 */
function assertCoordClose(actual, expected, epsilon, label) {
  assert.equal(actual.length, 2, `${label}：应返回两元素数组`);
  assert.ok(
    Math.abs(actual[0] - expected[0]) <= epsilon,
    `${label}：经度误差 ${Math.abs(actual[0] - expected[0])} 应 ≤ ${epsilon}`
  );
  assert.ok(
    Math.abs(actual[1] - expected[1]) <= epsilon,
    `${label}：纬度误差 ${Math.abs(actual[1] - expected[1])} 应 ≤ ${epsilon}`
  );
}

/**
 * 用迭代法求 GCJ-02 → WGS84 的近似逆变换，仅用于往返一致性测试。
 * 算法：以 GCJ 点为初始猜测，反复用正向变换误差修正猜测点，10 次即收敛到浮点精度。
 * @param {number} lng GCJ-02 经度
 * @param {number} lat GCJ-02 纬度
 * @returns {number[]} 近似还原的 WGS84 [lng, lat]
 */
function gcj02ToWgs84Approx(lng, lat) {
  let guessLng = lng;
  let guessLat = lat;
  for (let i = 0; i < 10; i += 1) {
    const forward = wgs84ToGcj02(guessLng, guessLat);
    guessLng -= forward[0] - lng;
    guessLat -= forward[1] - lat;
  }
  return [guessLng, guessLat];
}

test('用例1：wgs84ToGcj02 黄鹤楼坐标符合架构师实算基准', () => {
  const gcj = wgs84ToGcj02(HUANGHELOU_WGS84[0], HUANGHELOU_WGS84[1]);
  assertCoordClose(gcj, HUANGHELOU_GCJ02, EPSILON, '黄鹤楼 WGS84→GCJ-02');
});

test('用例2：gcj02ToBd09 黄鹤楼坐标符合架构师实算基准', () => {
  const bd = gcj02ToBd09(HUANGHELOU_GCJ02[0], HUANGHELOU_GCJ02[1]);
  assertCoordClose(bd, HUANGHELOU_BD09, EPSILON, '黄鹤楼 GCJ-02→BD-09');
});

test('用例3：toProviderLngLat 的 offline/amap/tencent 均走 GCJ-02', () => {
  for (const provider of ['offline', 'amap', 'tencent']) {
    const got = toProviderLngLat(HUANGHELOU_WGS84[0], HUANGHELOU_WGS84[1], provider);
    assertCoordClose(got, HUANGHELOU_GCJ02, EPSILON, `provider=${provider}`);
  }
});

test('用例4：toProviderLngLat 的 baidu 走 GCJ-02→BD-09', () => {
  const got = toProviderLngLat(HUANGHELOU_WGS84[0], HUANGHELOU_WGS84[1], 'baidu');
  assertCoordClose(got, HUANGHELOU_BD09, EPSILON, 'provider=baidu');
});

test('用例5：境外点（东京）各国坐标系均原样返回', () => {
  const tokyo = [139.6917, 35.6895];
  assert.deepEqual(wgs84ToGcj02(tokyo[0], tokyo[1]), tokyo, '境外 GCJ-02 应原样返回');
  assert.deepEqual(gcj02ToBd09(tokyo[0], tokyo[1]), tokyo, '境外 BD-09 应原样返回');
  for (const provider of ['offline', 'amap', 'tencent', 'baidu']) {
    assert.deepEqual(
      toProviderLngLat(tokyo[0], tokyo[1], provider),
      tokyo,
      `境外 provider=${provider} 应原样返回`
    );
  }
});

test('用例6：未知 provider 抛出中文错误', () => {
  assert.throws(
    () => toProviderLngLat(HUANGHELOU_WGS84[0], HUANGHELOU_WGS84[1], 'unknown'),
    (err) => err instanceof Error && /不支持的地图 provider/.test(err.message)
  );
});

test('用例7：WGS84→GCJ-02→近似逆变换 往返一致性', () => {
  const gcj = wgs84ToGcj02(HUANGHELOU_WGS84[0], HUANGHELOU_WGS84[1]);
  const roundTrip = gcj02ToWgs84Approx(gcj[0], gcj[1]);
  assertCoordClose(roundTrip, HUANGHELOU_WGS84, EPSILON, '黄鹤楼往返一致性');
});

test('用例8：黄鹤楼 WGS84→GCJ-02 偏移约 587 米（对齐 A-1 的 300–600m 结论）', () => {
  const gcj = wgs84ToGcj02(HUANGHELOU_WGS84[0], HUANGHELOU_WGS84[1]);
  const radLat = HUANGHELOU_WGS84[1] * Math.PI / 180;
  const metersPerDegLat = 111132.92 - 559.82 * Math.cos(2 * radLat) + 1.175 * Math.cos(4 * radLat);
  const metersPerDegLng = 111412.84 * Math.cos(radLat) - 93.5 * Math.cos(3 * radLat);
  const dx = (gcj[0] - HUANGHELOU_WGS84[0]) * metersPerDegLng;
  const dy = (gcj[1] - HUANGHELOU_WGS84[1]) * metersPerDegLat;
  const offsetMeters = Math.sqrt(dx * dx + dy * dy);
  assert.ok(offsetMeters > 300 && offsetMeters < 600, `偏移量 ${offsetMeters.toFixed(1)}m 应落在 300–600m`);
});
