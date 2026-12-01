'use strict';

/**
 * 商用能力启用新增单测（T01–T05，零新增测试依赖）。
 * 运行：D:/Program Files/nodejs/node.exe --test test/commercial.test.js
 * 本文件不含任何明文 key / 凭据；所有随机值在运行时生成。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const config = require('../config');
const proxy = require('../routes/amapProxyRoutes');
const normalize = require('../collector/normalize');
const dedupe = require('../collector/dedupe');
const compliance = require('../collector/compliance');
const recommend = require('../services/recommendService');
const R2AssetStorage = require('../storage/R2AssetStorage');
const AssetStorage = require('../storage/AssetStorage');
const secretBox = require('../utils/secretBox');

test('T01 默认开关与安全侧降级', () => {
  if (!process.env.MAP_PROVIDER) assert.equal(config.MAP_PROVIDER, 'offline');
  if (!process.env.COLLECTOR_ENABLED) assert.equal(config.COLLECTOR_ENABLED, false);
  if (!process.env.ASSET_STORAGE_PROVIDER) assert.equal(config.ASSET_STORAGE_PROVIDER, 'none');
  assert.equal(config.EVENTS.MAP_SDK_FALLBACK, 'map_sdk_fallback');
  assert.equal(config.EVENTS.ADMIN_TAKEDOWN, 'admin_takedown');
});

test('T02 代理路径白名单与服务端 jscode 覆盖', () => {
  assert.equal(proxy.checkPathWhitelist('v3/place/text').allowed, true);
  assert.equal(proxy.checkPathWhitelist('ws/location').allowed, true);
  assert.equal(proxy.checkPathWhitelist('../../admin').allowed, false);
  assert.equal(proxy.checkPathWhitelist('v9/unknown').allowed, false);
  const serverSide = crypto.randomBytes(12).toString('hex');
  const query = proxy.appendJscode('a=1&jscode=client_supplied_value', serverSide);
  assert.ok(query.indexOf('jscode=' + serverSide) >= 0);
  assert.ok(query.indexOf('client_supplied_value') < 0);
});

test('T02 IP 令牌桶超限拒绝', () => {
  proxy.resetRateLimiter();
  const max = Number(config.AMAP_PROXY_RATE_PER_MIN) || 60;
  const ip = 'test-' + crypto.randomBytes(4).toString('hex');
  for (let i = 0; i < max; i += 1) assert.equal(proxy.rateLimit(ip, 'tr_' + ip), true);
  assert.equal(proxy.rateLimit(ip, 'tr_' + ip), false);
  proxy.resetRateLimiter();
});

test('T04 normalize 三键齐备且 canonical URL 去抖', () => {
  const item = normalize.normalize({
    platform: 'bilibili',
    platform_item_id: 'BV9',
    title: '霍去病',
    summary: '西汉名将',
    source_url: 'https://www.bilibili.com/video/BV9?spm=1#anchor'
  }, 'manual', { seedRoutes: { r1: { keywords: ['霍去病'] } } });
  assert.equal(item.sourceKey, 'bilibili:BV9');
  assert.ok(Array.isArray(item.cacheKeys) && item.cacheKeys.length > 0);
  assert.equal(item.routeCode, 'r1');
  assert.equal(item.source_url.indexOf('#'), -1);
  assert.equal(item.content_landing, 'link_only');
  assert.equal(item.audit_status, 0);
  assert.throws(() => normalize.normalize({ title: '缺 ID' }, 'manual'), /三键不全/);
});

test('T04 SimHash 近重与唯一键去重', () => {
  const a = dedupe.simhash('霍去病西汉名将出使西域');
  const b = dedupe.simhash('霍去病西汉名将出使西域');
  assert.equal(a, b);
  assert.equal(dedupe.hammingDistance(a, b), 0);
  assert.equal(dedupe.dedupe({}, { id: 'existing' }).ok, false);
  assert.equal(dedupe.dedupe({ title: 'x', summary: 'y' }, null).ok, true);
});

test('T04 robots Allow/Disallow 与域名白名单', () => {
  const robots = 'User-agent: *\nDisallow: /private\nAllow: /public\nCrawl-delay: 2';
  assert.equal(compliance.evaluateRobots(robots, '/private/a').allowed, false);
  assert.equal(compliance.evaluateRobots(robots, '/public/a').allowed, true);
  assert.equal(compliance.evaluateRobots(robots, '/').crawlDelayMs, 2000);
  assert.equal(compliance.isAllowedHost('https://i0.hdslb.com/a.jpg', ['i0.hdslb.com']), true);
  assert.equal(compliance.isAllowedHost('https://evil.example.com/a.jpg', ['i0.hdslb.com']), false);
  assert.equal(compliance.isAllowedHost('http://i0.hdslb.com/a.jpg', ['i0.hdslb.com']), false);
});

test('T04 采集候选按热度截断 Top20', () => {
  const candidates = Array.from({ length: 25 }, (_, i) => ({
    id: 'c' + i,
    interaction_snapshot: { likes: i, comments: 0, favorites: 0 }
  }));
  const top = recommend.top20ByHeat(candidates);
  assert.equal(top.length, 20);
  assert.equal(top[0].id, 'c24');
  assert.equal(recommend.heat({ interaction_snapshot: { likes: 2, comments: 3 } }), 8);
});

/** 语义化 Mock S3：只在内存记录调用，不触网、不加载 AWS SDK。 */
function mockS3(options) {
  const opts = options || {};
  const objects = new Map();
  return {
    calls: [],
    async headObject(key) {
      this.calls.push('head:' + key);
      if (opts.notFound) return null;
      const hit = objects.get(String(key));
      if (!hit) return null;
      return {
        etag: 'etag1',
        contentLength: Number(hit.size || 3),
        contentType: 'video/mp4',
        metadata: { 'km-sha256': hit.sha }
      };
    },
    async putObject(key, bytes, meta) {
      this.calls.push('put:' + key);
      objects.set(String(key), { sha: String(meta.sha256 || ''), size: bytes.length });
      return { etag: 'etag1' };
    },
    async multipartUpload(key, bytes, meta) {
      this.calls.push('multipart:' + key);
      objects.set(String(key), { sha: String(meta.sha256 || ''), size: bytes.length });
      return { etag: 'etag1' };
    },
    async deleteObject(key) { this.calls.push('delete:' + key); },
    async presignGet(key) {
      this.calls.push('sign:' + key);
      return 'https://cdn.example.test/' + key + '?X-Amz-Signature=abc&X-Amz-Date=123';
    }
  };
}

test('T05 R2 六方法契约（Mock S3）', async () => {
  const fake = mockS3();
  const storage = new R2AssetStorage({
    s3: fake,
    customDomain: 'https://cdn.example.test',
    credentials: null
  });
  assert.ok(storage instanceof AssetStorage);
  assert.deepEqual(storage.capabilities(), {
    maxKeyBytes: 1024, lifecycle: true, purgeSupported: true, authModes: ['public', 'signed']
  });

  const sha = crypto.randomBytes(16).toString('hex');
  assert.equal(await storage.exists('k1'), false);
  assert.ok(fake.calls.indexOf('head:k1') >= 0);

  const first = await storage.put('k1', Buffer.from('abc'), {
    sha256: sha, sizeBytes: 3, mime: 'video/mp4', licenseId: 'lic1', copyright: {}
  });
  assert.equal(first.idempotent, false);
  const second = await storage.put('k1', Buffer.from('abc'), {
    sha256: sha, sizeBytes: 3, mime: 'video/mp4', licenseId: 'lic1', copyright: {}
  });
  assert.equal(second.idempotent, true);
  await assert.rejects(
    storage.put('k1', Buffer.from('abc'), { sha256: crypto.randomBytes(16).toString('hex') }),
    /HashMismatch/
  );

  const signed = await storage.getUrl('k1', { ttlSeconds: 60, auth: 'signed', v: 'v1' });
  assert.ok(signed.url.indexOf('X-Amz-Signature') >= 0);
  assert.ok(signed.url.indexOf('v=v1') >= 0);
  assert.equal(signed.cacheKey, 'k1|v=v1');

  await assert.rejects(storage.remove('k1', { purgeCdn: false }), /purgeCdn/);
  const removed = await storage.remove('k1', { purgeCdn: true, reason: '投诉', takedownId: 't1' });
  assert.deepEqual(removed, { removed: true, purgeQueued: true });

  assert.equal(await storage.getMeta('missing'), null);
  const missing = new R2AssetStorage({ s3: mockS3({ notFound: true }) });
  assert.equal(await missing.getMeta('missing'), null);
  const meta = await storage.getMeta('k1');
  assert.equal(meta.sha256, sha);
  assert.equal(meta.sizeBytes, 3);
});

test('T05 无凭据时明确报错，且错误文本不含任何值', () => {
  const r2File = path.join(secretBox.SECRETS_DIR, 'r2.enc.json');
  if (fs.existsSync(r2File)) {
    // 部署侧已写入密文箱时本用例不适用（避免触碰真实凭据）。
    return;
  }
  const storage = new R2AssetStorage();
  assert.throws(() => storage._client(), /R2 凭据缺失/);
});
