'use strict';

/**
 * 存储 / 转码空接口骨架单元测试（评审 C-1 / C-2 / C-19 / S3）。
 * 运行：D:/Program Files/nodejs/node.exe --test demo/backend/storage/storage.test.js
 * 使用 Node 内置 node:test + node:assert/strict，零新增依赖。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const storage = require('./index');
const AssetStorage = require('./AssetStorage');
const Transcoder = require('./Transcoder');

/** 全部空实现方法：除 capabilities 外的 8 个契约方法。 */
const NOT_IMPLEMENTED_CALLS = [
  ['AssetStorage.exists', () => storage.assetStorage.exists('k1')],
  ['AssetStorage.put', () => storage.assetStorage.put('k1', Buffer.from('x'), {})],
  ['AssetStorage.getUrl', () => storage.assetStorage.getUrl('k1', {})],
  ['AssetStorage.remove', () => storage.assetStorage.remove('k1', { purgeCdn: true })],
  ['AssetStorage.getMeta', () => storage.assetStorage.getMeta('k1')],
  ['Transcoder.submit', () => storage.transcoder.submit('k1', {}, {})],
  ['Transcoder.status', () => storage.transcoder.status('t1')],
  ['Transcoder.cancel', () => storage.transcoder.cancel('t1')]
];

test('默认 provider 为 none，导出实例类型正确', () => {
  assert.equal(process.env.ASSET_STORAGE_PROVIDER || 'none', storage.provider, '未设置环境变量时默认 none');
  assert.equal(storage.provider, 'none', 'provider 应为 none');
  assert.ok(storage.assetStorage instanceof AssetStorage, 'assetStorage 应为 AssetStorage 实例');
  assert.ok(storage.transcoder instanceof Transcoder, 'transcoder 应为 Transcoder 实例');
});

test('capabilities() 同步返回全零 / 空数组降级值，且不抛异常', () => {
  const caps = storage.assetStorage.capabilities();
  assert.deepEqual(caps, {
    maxKeyBytes: 0,
    lifecycle: false,
    purgeSupported: false,
    authModes: []
  });
  // 每次返回新对象，调用方改脏不应污染后续探测结果。
  caps.authModes.push('signed');
  assert.deepEqual(storage.assetStorage.capabilities().authModes, [], '后续调用应仍为空数组');
});

test('exists() 确实抛 NOT_IMPLEMENTED，不得恒返回 false', async () => {
  await assert.rejects(
    storage.assetStorage.exists('k1'),
    (err) => err instanceof Error && /^NOT_IMPLEMENTED: AssetStorage\.exists/.test(err.message)
  );
});

test('其余 7 个空实现方法均抛 NOT_IMPLEMENTED', async () => {
  for (const [label, call] of NOT_IMPLEMENTED_CALLS.slice(1)) {
    await assert.rejects(
      call(),
      (err) => err instanceof Error && /NOT_IMPLEMENTED/.test(err.message),
      `${label} 应抛 NOT_IMPLEMENTED`
    );
  }
});

test('空实现骨架不产生真实网络调用（methods 均为直接抛错）', async () => {
  for (const [label, call] of NOT_IMPLEMENTED_CALLS) {
    await assert.rejects(call(), /NOT_IMPLEMENTED/, `${label}`);
  }
});
