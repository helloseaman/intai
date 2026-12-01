'use strict';

/**
 * 抖/B/快手工录入适配器：只建「链接索引」，不抓平台页面、不下载视频/音频字节。
 * 平台官方域名固定白名单；平台外域名一律拒绝，避免把任意链接伪造成平台作品。
 */

/** 允许手工录入的平台与官方域名（非凭据，仅域名）。 */
const PLATFORM_HOSTS = {
  douyin: ['douyin.com', 'iesdouyin.com'],
  bilibili: ['bilibili.com', 'b23.tv'],
  kuaishou: ['kuaishou.com', 'chenzhongtech.com']
};

/**
 * 校验平台与 URL 是否属于该平台官方域名。
 * @param {string} platform 平台标识
 * @param {string} url 作品链接
 * @returns {boolean} 是否官方域名
 */
function isOfficialLink(platform, url) {
  const hosts = PLATFORM_HOSTS[String(platform || '').trim().toLowerCase()] || [];
  try {
    const parsed = new URL(String(url || ''));
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return hosts.some((base) => host === base || host.slice(-(base.length + 1)) === '.' + base);
  } catch (err) {
    return false;
  }
}

/**
 * 从请求体构造手工录入 raw item；只产生索引字段，不做任何网络请求。
 * @param {Object} body 管理端入参 {platform,platform_item_id,source_url,title,cover_url,summary,author}
 * @returns {Object} raw item
 * @throws {Error} 平台/作品 ID/官方域名缺失时抛中文错误
 */
function fromManual(body) {
  const b = body || {};
  const platform = String(b.platform || '').trim().toLowerCase();
  const platformItemId = String(b.platform_item_id || b.platformItemId || '').trim();
  const sourceUrl = String(b.source_url || b.sourceUrl || '').trim();
  if (!PLATFORM_HOSTS[platform]) throw new Error('平台仅支持 douyin/bilibili/kuaishou 的手工录入');
  if (!platformItemId) throw new Error('缺少平台内作品 ID（platform_item_id）');
  if (!isOfficialLink(platform, sourceUrl)) throw new Error('source_url 不是该平台官方域名');
  return {
    platform,
    platform_item_id: platformItemId,
    title: String(b.title || '').trim() || platform + ':' + platformItemId,
    summary: String(b.summary || '').trim(),
    source_url: sourceUrl,
    cover_url: String(b.cover_url || b.coverUrl || '').trim(),
    author: String(b.author || '').trim(),
    license_type: String(b.license_type || '未知'),
    authorization_status: String(b.authorization_status || 'none'),
    interaction_snapshot: b.interaction_snapshot || {},
    source: 'manual'
  };
}

module.exports = { fromManual, isOfficialLink, PLATFORM_HOSTS };
