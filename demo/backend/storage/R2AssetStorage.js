'use strict';

/**
 * Cloudflare R2 对象存储门面（继承 AssetStorage 六方法契约）。
 *
 * 设计：SDK 与凭据均懒加载——构造实例不 require AWS SDK、不解密凭据；
 * 只有真正调用远端方法且 provider=r2 时才初始化客户端。
 * 支持注入语义化 s3 适配器（单测 Mock），从而在无真实账号时验证 exists/put/getUrl/remove/getMeta 语义。
 * 签名参数不进入 CDN 缓存键；remove 必须 purgeCdn=true，否则拒绝，避免残留可访问副本。
 */
const config = require('../config');
const AssetStorage = require('./AssetStorage');
const r2Secrets = require('./r2Secrets');
const s3Client = require('./s3Client');

/** 分片上传阈值（字节）：≥5MiB 走 multipart。 */
const MULTIPART_THRESHOLD = 5 * 1024 * 1024;
/** exists 本地缓存 TTL（毫秒）：复用短 TTL 常量，不得超过该值。 */
const EXISTS_CACHE_TTL_MS = Number(config.R2_CACHE_TTL_M3U8_S || 60) * 1000;

class R2AssetStorage extends AssetStorage {
  /**
   * 创建 R2 门面（不加载 SDK、不读取凭据）。
   * @param {{s3?: Object, credentials?: Object, customDomain?: string}} options 可注入依赖（仅测试/高级用法）
   */
  constructor(options) {
    const opts = options || {};
    super('r2');
    /** @type {Object|null} 语义化 S3 客户端（懒加载） */
    this._s3 = opts.s3 || null;
    /** @type {Object|null} 可注入凭据（缺省从密文箱读取） */
    this._credentials = opts.credentials || null;
    /** @type {string} 公开自定义域名（生产不得用 r2.dev） */
    this.customDomain = String(opts.customDomain || '');
    /** @type {Map<string, {at: number, exists: boolean}>} exists 短 TTL 缓存 */
    this._existsCache = new Map();
    /** @type {Array<Object>} CDN purge 队列（实际 Cloudflare API Token 接入属 P1） */
    this._purgeQueue = [];
  }

  /**
   * 懒加载语义化 S3 客户端；无凭据时抛明确错误（不加载 SDK 也能报错）。
   * @returns {Object} 语义化客户端
   * @throws {Error} 凭据缺失或 SDK 未安装
   */
  _client() {
    if (!this._s3) {
      const creds = this._credentials || r2Secrets.loadR2Credentials();
      this._s3 = s3Client.createS3Client(creds);
      if (!this.customDomain) this.customDomain = String(creds.customDomain || '');
    }
    return this._s3;
  }

  /**
   * 能力探测：返回 R2 真实能力描述。
   * @returns {{maxKeyBytes: number, lifecycle: boolean, purgeSupported: boolean, authModes: string[]}}
   */
  capabilities() {
    return {
      maxKeyBytes: Number(config.R2_MAX_KEY_BYTES || 1024),
      lifecycle: true,
      purgeSupported: true,
      authModes: ['public', 'signed']
    };
  }

  /**
   * 内容寻址去重检查：HeadObject 远端查证，404→false；403/网络错误→抛 StorageUnavailable。
   * @param {string} key 内容寻址键
   * @returns {Promise<boolean>} 远端是否存在
   * @throws {Error} 远端不可用（不得按「不存在」处理）
   */
  async exists(key) {
    const cached = this._existsCache.get(String(key));
    if (cached && Date.now() - cached.at <= EXISTS_CACHE_TTL_MS) return cached.exists;
    const head = await this._client().headObject(String(key));
    if (!head) {
      this._existsCache.set(String(key), { at: Date.now(), exists: false });
      return false;
    }
    this._existsCache.set(String(key), { at: Date.now(), exists: true });
    return true;
  }

  /**
   * 上传对象：同 key 同 sha256 直接返回既有结果（幂等）；sha 不匹配抛 HashMismatch。
   * @param {string} key 内容寻址键
   * @param {Buffer|Uint8Array} bytes 对象字节
   * @param {{sha256: string, sizeBytes: number, mime: string, licenseId: string, copyright: Object}} meta 元数据
   * @returns {Promise<{key: string, sha256: string, sizeBytes: number, etag: string, createdAt: string, idempotent: boolean}>}
   *   上传结果
   * @throws {Error} HashMismatch / StorageUnavailable
   */
  async put(key, bytes, meta) {
    const m = meta || {};
    const sha = String(m.sha256 || '');
    const existing = await this.getMeta(key);
    if (existing) {
      if (existing.sha256 && sha && existing.sha256 !== sha) {
        throw new Error('HashMismatch: 同键已存在不同 sha256，禁止覆盖（key=' + String(key) + '）');
      }
      return {
        key: String(key),
        sha256: existing.sha256 || sha,
        sizeBytes: Number(existing.sizeBytes || m.sizeBytes || 0),
        etag: existing.etag || '',
        createdAt: existing.createdAt || '',
        idempotent: true
      };
    }
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || Buffer.alloc(0));
    const payload = { mime: String(m.mime || 'application/octet-stream'), sha256: sha, licenseId: String(m.licenseId || '') };
    const client = this._client();
    const r = buf.length >= MULTIPART_THRESHOLD
      ? await client.multipartUpload(String(key), buf, payload)
      : await client.putObject(String(key), buf, payload);
    this._existsCache.set(String(key), { at: Date.now(), exists: true });
    return {
      key: String(key),
      sha256: sha,
      sizeBytes: Number(m.sizeBytes || buf.length),
      etag: String(r.etag || ''),
      createdAt: new Date().toISOString(),
      idempotent: false
    };
  }

  /**
   * 取分发 URL：签名参数/时间不进入 CDN 缓存键；内容寻址版本 v 保留在 query 中。
   * @param {string} key 内容寻址键
   * @param {{ttlSeconds: number, auth: 'signed'|'public', v?: string, variant?: string}} opts 取址选项
   * @returns {Promise<{url: string, expiresAt: string, cacheKey: string}>} URL、过期时间与缓存键
   * @throws {Error} 签名失败或凭据缺失
   */
  async getUrl(key, opts) {
    const o = opts || {};
    const ttl = Number(o.ttlSeconds || 300);
    const version = String(o.v || '');
    let base = '';
    if (o.auth === 'public') {
      if (!this.customDomain) throw new Error('R2 公开分发缺少自定义域名（生产不得使用 r2.dev）');
      base = this.customDomain.replace(/\/$/, '') + '/' + String(key);
    } else {
      base = await this._client().presignGet(String(key), ttl);
    }
    const url = base + (base.indexOf('?') >= 0 ? '&' : '?') + 'v=' + encodeURIComponent(version);
    return {
      url,
      expiresAt: new Date(Date.now() + (o.auth === 'public'
        ? Number(config.R2_CACHE_TTL_IMMUTABLE_S || 31536000) * 1000
        : ttl * 1000)).toISOString(),
      // 缓存键只由对象键与内容版本决定，排除签名参数/时间戳，避免同对象多份缓存。
      cacheKey: String(key) + '|v=' + version
    };
  }

  /**
   * 删除对象：purgeCdn 必须显式为 true，否则拒绝执行（防残留可访问副本）。
   * @param {string} key 内容寻址键
   * @param {{purgeCdn: boolean, reason: string, takedownId: string}} opts 删除选项
   * @returns {Promise<{removed: boolean, purgeQueued: boolean}>} 删除与 purge 入队结果
   * @throws {Error} purgeCdn !== true 时抛参数错误
   */
  async remove(key, opts) {
    const o = opts || {};
    if (o.purgeCdn !== true) {
      throw new Error('参数错误：remove 必须显式 purgeCdn=true，禁止留下可访问副本');
    }
    await this._client().deleteObject(String(key));
    this._existsCache.delete(String(key));
    this._purgeQueue.push({
      key: String(key),
      reason: String(o.reason || ''),
      takedownId: String(o.takedownId || ''),
      at: new Date().toISOString()
    });
    return { removed: true, purgeQueued: true };
  }

  /**
   * 读取对象元数据：无对象返回 null（与 exists 的网络失败语义区分）。
   * @param {string} key 内容寻址键
   * @returns {Promise<Object|null>} AssetMeta 或 null
   * @throws {Error} 远端不可用
   */
  async getMeta(key) {
    const head = await this._client().headObject(String(key));
    if (!head) return null;
    const md = head.metadata || {};
    return {
      key: String(key),
      sha256: String(md['km-sha256'] || ''),
      licenseId: String(md['km-license-id'] || ''),
      sizeBytes: Number(head.contentLength || 0),
      mime: String(head.contentType || ''),
      etag: String(head.etag || ''),
      createdAt: ''
    };
  }

  /**
   * CDN 缓存清除入口（P1 接 Cloudflare API Token；当前入队并可对账）。
   * @param {string} shaPrefix 内容哈希前缀（目录级 purge）
   * @returns {Promise<number>} 当前 purge 队列长度
   */
  async _cachePurge(shaPrefix) {
    this._purgeQueue.push({ key: String(shaPrefix || '') + '/*', at: new Date().toISOString() });
    return this._purgeQueue.length;
  }
}

module.exports = R2AssetStorage;
