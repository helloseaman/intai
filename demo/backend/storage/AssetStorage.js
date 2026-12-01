'use strict';

/**
 * 对象存储门面（一期空实现骨架）。
 *
 * 统一封装能力探测 / 存在性检查 / 上传 / 取址 / 删除 / 元数据六项契约。
 * 默认 provider=none，业务层完全走 link_only，不触达本门面；
 * 九个方法的完整参数 / 返回 / 异常 / 幂等语义见 docs/18 §4.5.1「C.5 最小接口契约」。
 * 本文件不 require 任何 SDK，不产生 HTTP 调用，不引入任何新依赖。
 */
class AssetStorage {
  /**
   * 创建空实现门面实例。
   * @param {string} [provider='none'] 存储提供方标识，一期仅 none（空实现）
   */
  constructor(provider = 'none') {
    /** @type {string} 当前门面标识，仅供诊断；一期恒为 none */
    this.provider = provider;
  }

  /**
   * 能力探测（同步，不抛异常）：返回全零降级值，供业务层按能力降级（C-19）。
   * 口径：none provider 不支持任何对象存储能力；每次调用返回全新对象，避免调用方改脏共享常量。
   * @returns {{maxKeyBytes: number, lifecycle: boolean, purgeSupported: boolean, authModes: string[]}}
   *   能力描述：maxKeyBytes=0 无键长上限承诺；lifecycle=false 不支持生命周期；
   *   purgeSupported=false 不支持 CDN 目录级清除；authModes=[] 无鉴权模式
   */
  capabilities() {
    return { maxKeyBytes: 0, lifecycle: false, purgeSupported: false, authModes: [] };
  }

  /**
   * 内容寻址去重检查：必须查远端对象存储，不得恒 false（C-1）。
   * 口径：网络失败应抛 StorageUnavailable，调用方不得据此判定「对象不存在」；
   * 结果本地缓存不得超过 TTL。一期为空骨架，直接拒绝调用以免静默误判。
   * @param {string} key 内容寻址键（sha256 派生）
   * @returns {Promise<boolean>} 接入实现后返回远端是否存在；一期不返回
   * @throws {Error} 恒抛 NOT_IMPLEMENTED，强制接入方实现真实远端检查
   */
  async exists(key) {
    throw new Error(`NOT_IMPLEMENTED: AssetStorage.exists 必须查远端对象存储，不得恒 false（key=${String(key)}）`);
  }

  /**
   * 上传对象：一期空实现。
   * 口径：同 key 同 sha256 必须直接返回既有对象（幂等，不重复写）；
   * sha256 与已有对象不匹配必须抛 HashMismatch，禁止覆盖；
   * meta 含 {sha256,sizeBytes,mime,licenseId,copyright:六字段}，落库须中文备注。
   * @param {string} key 内容寻址键
   * @param {Buffer|Uint8Array} bytes 对象字节内容
   * @param {{sha256: string, sizeBytes: number, mime: string, licenseId: string, copyright: Object}} meta 对象元数据
   * @returns {Promise<{key: string, sha256: string, sizeBytes: number, etag: string, createdAt: string}>}
   *   接入实现后返回上传结果；一期不返回
   * @throws {Error} 恒抛 NOT_IMPLEMENTED；接入实现时 sha 不匹配抛 HashMismatch
   */
  async put(key, bytes, meta) {
    throw new Error(`NOT_IMPLEMENTED: AssetStorage.put 未接入对象存储，禁止静默成功（key=${String(key)}）`);
  }

  /**
   * 取分发 URL：一期空实现。
   * 口径：opts.auth='signed' 时签名参数不得进入 CDN 缓存键（cacheKey 按 §4.5⑤ 规则生成），
   * 否则同一对象会因签名变化产生多份缓存；opts.variant 为可选转码档位。
   * @param {string} key 内容寻址键
   * @param {{ttlSeconds: number, auth: 'signed'|'public', variant?: string}} opts 取址选项
   * @returns {Promise<{url: string, expiresAt: string, cacheKey: string}>} 接入实现后返回 URL 与缓存键；一期不返回
   * @throws {Error} 恒抛 NOT_IMPLEMENTED
   */
  async getUrl(key, opts) {
    throw new Error(`NOT_IMPLEMENTED: AssetStorage.getUrl 未接入对象存储/CDN（key=${String(key)}）`);
  }

  /**
   * 删除对象：一期空实现。
   * 口径：必须联动版权下架事务（C-3/C-9），按「下线引用→CDN purge→按保留期物理删除」顺序执行；
   * opts.purgeCdn=false 必须拒绝执行并抛错，避免残留可访问副本；返回是否入 purge 队列。
   * @param {string} key 内容寻址键
   * @param {{purgeCdn: boolean, reason: string, takedownId: string}} opts 删除选项
   * @returns {Promise<{removed: boolean, purgeQueued: boolean}>} 接入实现后返回删除与 purge 入队结果；一期不返回
   * @throws {Error} 恒抛 NOT_IMPLEMENTED；接入实现时 purgeCdn=false 抛参数错误
   */
  async remove(key, opts) {
    throw new Error(`NOT_IMPLEMENTED: AssetStorage.remove 未接入对象存储/CDN（key=${String(key)}）`);
  }

  /**
   * 读取对象元数据：一期空实现。
   * 口径：用于重转与版权审计；无对象时返回 null 且不抛异常（与 exists 的网络失败语义区分）。
   * @param {string} key 内容寻址键
   * @returns {Promise<Object|null>} 接入实现后返回 AssetMeta，无对象返回 null；一期不返回
   * @throws {Error} 恒抛 NOT_IMPLEMENTED
   */
  async getMeta(key) {
    throw new Error(`NOT_IMPLEMENTED: AssetStorage.getMeta 未接入对象存储（key=${String(key)}）`);
  }
}

module.exports = AssetStorage;
