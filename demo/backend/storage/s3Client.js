'use strict';

/**
 * S3 兼容客户端工厂（Cloudflare R2，SigV4，endpoint = https://<ACCOUNT_ID>.r2.cloudflarestorage.com）。
 * SDK 只在 provider=r2 且真正取客户端时才 require；provider=none 全程零 SDK 加载。
 * 对外暴露语义化方法，便于单测注入 Mock S3 而不依赖任何网络或 SDK。
 */

/** R2 endpoint 固定后缀（不含任何凭据）。 */
const R2_ENDPOINT_SUFFIX = '.r2.cloudflarestorage.com';

/**
 * 区域别名：R2 使用 auto，空值与 us-east-1 均别名到 auto。
 * @param {string} region 配置区域
 * @returns {string} 规范化区域
 */
function normalizeRegion(region) {
  const value = String(region || '').trim().toLowerCase();
  return (!value || value === 'us-east-1') ? 'auto' : value;
}

/**
 * 判断 SDK 错误是否为「对象不存在」（404/NotFound/NoSuchKey）。
 * @param {Error} err SDK 异常
 * @returns {boolean} 是否 404
 */
function isNotFound(err) {
  const name = String((err && err.name) || '');
  const status = err && err.$metadata ? Number(err.$metadata.httpStatusCode) : 0;
  return name === 'NotFound' || name === 'NoSuchKey' || status === 404;
}

/**
 * 创建语义化 S3 客户端（懒加载 AWS SDK v3）。
 * @param {{accountId: string, accessKeyId: string, secretAccessKey: string, bucket: string, customDomain: string, region: string}} creds 凭据
 * @returns {{headObject: Function, putObject: Function, multipartUpload: Function, deleteObject: Function, presignGet: Function}}
 *   语义化方法集合
 * @throws {Error} SDK 未安装或凭据非法时抛中文错误，不含凭据值
 */
function createS3Client(creds) {
  const c = creds || {};
  if (!c.accountId || !c.bucket || !c.accessKeyId || !c.secretAccessKey) {
    throw new Error('R2 凭据不完整，无法创建客户端');
  }
  let sdk = null;
  try {
    sdk = {
      s3: require('@aws-sdk/client-s3'),
      lib: require('@aws-sdk/lib-storage'),
      signer: require('@aws-sdk/s3-request-presigner')
    };
  } catch (err) {
    throw new Error('R2 依赖未安装：请执行 npm install 安装 S3 SDK 依赖');
  }
  const client = new sdk.s3.S3Client({
    endpoint: 'https://' + c.accountId + R2_ENDPOINT_SUFFIX,
    region: normalizeRegion(c.region),
    credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey },
    forcePathStyle: false
  });

  /** 统一把非 404 网络/鉴权错误包装为 StorageUnavailable，不暴露 URL/凭据。 */
  const fail = (err) => {
    if (isNotFound(err)) return null;
    const e = new Error('StorageUnavailable: R2 远端不可用或鉴权失败');
    e.causeType = String((err && err.name) || 'Error');
    return e;
  };

  return {
    /**
     * HeadObject：存在返回元信息，不存在返回 null，网络/403 抛 StorageUnavailable。
     * @param {string} key 对象键
     * @returns {Promise<Object|null>} 元信息或 null
     */
    async headObject(key) {
      try {
        const r = await client.send(new sdk.s3.HeadObjectCommand({ Bucket: c.bucket, Key: key }));
        return {
          etag: String(r.ETag || ''),
          contentLength: Number(r.ContentLength || 0),
          contentType: String(r.ContentType || ''),
          metadata: r.Metadata || {}
        };
      } catch (err) {
        const wrapped = fail(err);
        if (wrapped instanceof Error) throw wrapped;
        return null;
      }
    },

    /**
     * PutObject（小对象）。
     * @param {string} key 对象键
     * @param {Buffer|Uint8Array} bytes 字节
     * @param {{mime: string, sha256: string, licenseId: string}} meta 元数据
     * @returns {Promise<{etag: string}>} ETag
     */
    async putObject(key, bytes, meta) {
      const r = await client.send(new sdk.s3.PutObjectCommand({
        Bucket: c.bucket,
        Key: key,
        Body: bytes,
        ContentType: String((meta && meta.mime) || 'application/octet-stream'),
        Metadata: {
          'km-sha256': String((meta && meta.sha256) || ''),
          'km-license-id': String((meta && meta.licenseId) || '')
        }
      }));
      const etag = String((r && r.ETag) || '');
      return { etag };
    },

    /**
     * 分片上传（大对象，≥5MiB 由门面决定调用）。
     * @param {string} key 对象键
     * @param {Buffer|Uint8Array} bytes 字节
     * @param {{mime: string, sha256: string, licenseId: string}} meta 元数据
     * @returns {Promise<{etag: string}>} ETag
     */
    async multipartUpload(key, bytes, meta) {
      const upload = new sdk.lib.Upload({
        client,
        params: {
          Bucket: c.bucket,
          Key: key,
          Body: bytes,
          ContentType: String((meta && meta.mime) || 'application/octet-stream'),
          Metadata: {
            'km-sha256': String((meta && meta.sha256) || ''),
            'km-license-id': String((meta && meta.licenseId) || '')
          }
        },
        queueSize: 3,
        partSize: 8 * 1024 * 1024
      });
      const r = await upload.done();
      return { etag: String((r && r.ETag) || '') };
    },

    /**
     * DeleteObject。
     * @param {string} key 对象键
     * @returns {Promise<void>} 完成
     */
    async deleteObject(key) {
      await client.send(new sdk.s3.DeleteObjectCommand({ Bucket: c.bucket, Key: key }));
    },

    /**
     * 签名 GET URL（presign），签名参数不进入缓存键。
     * @param {string} key 对象键
     * @param {number} ttlSeconds 有效期秒
     * @returns {Promise<string>} 带签名的 URL
     */
    async presignGet(key, ttlSeconds) {
      return getSignedUrlSafe(sdk.signer.getSignedUrl, client, new sdk.s3.GetObjectCommand({
        Bucket: c.bucket,
        Key: key
      }), Number(ttlSeconds) || 300);
    }
  };
}

/** 占位：保留可测试的 URL 签名入口，避免把签名参数拼进缓存键。 */
function getSignedUrlSafe(signer, client, command, expiresIn) {
  return signer(client, command, { expiresIn });
}

module.exports = { createS3Client, normalizeRegion, R2_ENDPOINT_SUFFIX };
