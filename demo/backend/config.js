'use strict';

/**
 * 全局常量配置。
 * 铁律：本文件只放常量与字典，不 require 任何业务模块，避免循环依赖。
 */
const path = require('node:path');
const secretBox = require('./utils/secretBox');

const DEMO_DIR = path.resolve(__dirname, '..');

/** 密钥只从环境变量或本地密文保险箱读取，任何情况下都不硬编码。 */
const AI_API_KEY = process.env.AI_API_KEY || secretBox.load('ai') || '';

/** 行政区字典：省份中文名 -> GB/T 2260 六位行政区划码（CP-5 校验依据）。 */
const REGION_CODE_MAP = {
  '北京市': '110000',
  '天津市': '120000',
  '河北省': '130000',
  '山西省': '140000',
  '内蒙古自治区': '150000',
  '辽宁省': '210000',
  '吉林省': '220000',
  '黑龙江省': '230000',
  '上海市': '310000',
  '江苏省': '320000',
  '浙江省': '330000',
  '安徽省': '340000',
  '福建省': '350000',
  '江西省': '360000',
  '山东省': '370000',
  '河南省': '410000',
  '湖北省': '420000',
  '湖南省': '430000',
  '广东省': '440000',
  '广西壮族自治区': '450000',
  '海南省': '460000',
  '重庆市': '500000',
  '四川省': '510000',
  '贵州省': '520000',
  '云南省': '530000',
  '西藏自治区': '540000',
  '陕西省': '610000',
  '甘肃省': '620000',
  '青海省': '630000',
  '宁夏回族自治区': '640000',
  '新疆维吾尔自治区': '650000',
  '台湾省': '710000',
  '香港特别行政区': '810000',
  '澳门特别行政区': '820000'
};

/** 埋点事件名，命名规范：模块_动作，严格对齐 PRD 第八章。 */
const EVENTS = {
  SEARCH_QUERY_SUBMIT: 'search_query_submit',
  MAP_POINT_CLICK: 'map_point_click',
  MATERIAL_RECOMMEND_HIT: 'material_recommend_hit',
  AI_GENERATE_START: 'ai_generate_start',
  AI_GENERATE_SUCCESS: 'ai_generate_success',
  AI_GENERATE_FAIL: 'ai_generate_fail',
  AI_SPEC_VALIDATE_FAIL: 'ai_spec_validate_fail',
  AUDIT_PASS: 'audit_pass',
  AUDIT_REJECT: 'audit_reject',
  MATERIAL_DETAIL_VIEW: 'material_detail_view',
  MATERIAL_SCORE_EVICT: 'material_score_evict',
  TTS_PLAY: 'tts_play',
  TTS_PAUSE: 'tts_pause',
  TTS_STOP: 'tts_stop',
  TTS_ERROR: 'tts_error',
  LIKE_CLICK: 'like_click',
  COLLECT_CLICK: 'collect_click',
  SCORE_SUBMIT: 'score_submit',
  COMMENT_SUBMIT: 'comment_submit',
  COMMENT_BLOCKED: 'comment_blocked',
  SHARE_LINK_COPY: 'share_link_copy',
  SHARE_QRCODE_VIEW: 'share_qrcode_view',
  TOPIC_CARD_CLICK: 'topic_card_click',
  TOPIC_POPUP_VIEW: 'topic_popup_view',
  TOPIC_POPUP_CLOSE: 'topic_popup_close',
  ADMIN_LOGIN_SUCCESS: 'admin_login_success',
  ADMIN_LOGIN_FAIL: 'admin_login_fail',
  ADMIN_MATERIAL_OFFLINE: 'admin_material_offline',
  ADMIN_MATERIAL_RESTORE: 'admin_material_restore',
  ADMIN_TOPIC_SAVE: 'admin_topic_save',
  ADMIN_TOPIC_UPDATE: 'admin_topic_update',
  ADMIN_TOPIC_DELETE: 'admin_topic_delete',
  ADMIN_CONFIG_SAVE: 'admin_config_save',
  // 商用能力启用新增埋点：地图 SDK 幂等回退 / 管理端版权下架。
  MAP_SDK_FALLBACK: 'map_sdk_fallback',
  ADMIN_TAKEDOWN: 'admin_takedown'
};

const config = {
  PORT: Number(process.env.PORT || 8080),

  DEMO_DIR,
  BACKEND_DIR: __dirname,
  FRONTEND_DIR: path.join(DEMO_DIR, 'frontend'),
  DATA_DIR: path.join(DEMO_DIR, 'data'),
  SEED_PATH: path.join(DEMO_DIR, 'data', 'seed.json'),
  RUNTIME_PATH: path.join(DEMO_DIR, 'data', 'runtime.json'),

  // AI：默认启用真实供应商（智谱 GLM）；无 key 时 provider 自动降级 mock，Demo 不会白屏。
  // 密钥优先级：AI_API_KEY 环境变量 > 本地 .secrets/ai.enc.json（AES-256-GCM 密文）。
  AI_MODE: process.env.AI_MODE || 'http',
  AI_VENDOR: 'zhipu',
  AI_BASE_URL: process.env.AI_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4',
  AI_API_KEY,
  // 主模型：GLM-5.3-Flash（偶发限流；限流短暂重试后依次走兜底）。
  AI_MODEL: process.env.AI_MODEL || 'GLM-5.3-Flash',
  // 兜底顺序按用户口径：GLM-4.6V-Flash → GLM-4.7-Flash；末位保留 glm-4.5-flash 作最后保险。
  // 实际使用的模型写入素材 aiModel 字段与埋点，限流降级全程可观测。
  AI_FALLBACK_MODELS: (process.env.AI_FALLBACK_MODELS || 'GLM-4.6V-Flash,GLM-4.7-Flash,glm-4.5-flash')
    .split(',').map((s) => s.trim()).filter(Boolean),
  // 偶发限流（HTTP 429 / 1302）在主模型上的短暂重试次数与退避基线（毫秒）。
  AI_RATE_LIMIT_RETRY: Number(process.env.AI_RATE_LIMIT_RETRY || 1),
  AI_RATE_LIMIT_BACKOFF_MS: Number(process.env.AI_RATE_LIMIT_BACKOFF_MS || 1500),
  AI_TIMEOUT_MS: Number(process.env.AI_TIMEOUT_MS || 90000),

  BASE_YEAR: 2026,
  MATERIAL_MIN_SCORE_DEFAULT: 2.0,

  // 轻量鉴权：Demo 固定密钥（生产应走环境变量），HMAC-SHA256 token
  TOKEN_SECRET: process.env.KM_TOKEN_SECRET || 'km-demo-secret-2026-yingtaiwenmai',
  TOKEN_TTL_MS: 8 * 60 * 60 * 1000,
  ADMIN_INIT_USERNAME: 'admin',
  ADMIN_INIT_PASSWORD: 'admin123',

  /* ---------------- 商用能力启用开关（T01，env 优先，默认零回归） ---------------- */
  // 地图轨：offline|amap；本期只启 amap，baidu/tencent 仅保留适配器接口骨架（方法体抛 NOT_IMPLEMENTED）。
  // 未知值一律回落 offline，杜绝拼写错误导致未授权厂商轨被启用。
  MAP_PROVIDER: (function () {
    const v = String(process.env.MAP_PROVIDER || 'offline').trim().toLowerCase();
    return v === 'amap' ? 'amap' : 'offline';
  })(),
  // 采集一期总开关：代码默认 false（安全侧）；需部署侧显式设为字符串 true 才启用。
  COLLECTOR_ENABLED: process.env.COLLECTOR_ENABLED === 'true',
  // 自动采集来源白名单（完整 URL，逗号分隔）：仅白名单 RSS / 知识论坛可抓取；默认空集即不抓任何外部源。
  COLLECTOR_SOURCE_WHITELIST: (process.env.COLLECTOR_SOURCE_WHITELIST || '')
    .split(',').map((s) => s.trim()).filter(Boolean),
  // 封面外链域名白名单（域名，逗号分隔；匹配规则为精确域名或其子域）：未确认前取平台官方 CDN 最小集，非白名单不渲染。
  COVER_URL_WHITELIST: (process.env.COVER_URL_WHITELIST ||
    'i0.hdslb.com,i1.hdslb.com,i2.hdslb.com,byteimg.com,douyincdn.com')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  // 对象存储 provider：none（默认，业务走 link_only 且零 SDK 加载）|r2（S3 兼容门面）。
  ASSET_STORAGE_PROVIDER: (function () {
    const v = String(process.env.ASSET_STORAGE_PROVIDER || 'none').trim().toLowerCase();
    return v === 'r2' ? 'r2' : 'none';
  })(),

  // 高德 SDK 轨：_AMapService 代理前缀（仅本地路径，前端不可传任意 URL）；JS Key 密文封装有效期。
  AMAP_SERVICE_HOST: process.env.AMAP_SERVICE_HOST || '/_AMapService',
  AMAP_PROXY_RATE_PER_MIN: Number(process.env.AMAP_PROXY_RATE_PER_MIN || 60),
  AMAP_PROXY_TIMEOUT_MS: Number(process.env.AMAP_PROXY_TIMEOUT_MS || 8000),
  /**
   * 高德「限流/配额」类业务码（infocode，字符串）白名单，命中即判为 throttled 走透明重试。
   * 来源：高德 Web 服务 API 约定 infocode=10001/10002/10003/10004 等为 KEY 配额/访问频率相关；
   * 这里取其中明确的「请求过于频繁 / 配额不足」类码作默认。不确定具体码时以 HTTP 状态为准，
   * 绝不把普通业务失败（如 INVALID_PARAMS）误判为限流。可用 env 逗号分隔覆盖，便于运维按实际码调整。
   */
  AMAP_THROTTLE_INFOCODES: String(process.env.AMAP_THROTTLE_INFOCODES ||
    '10001,10002,10003,10004').split(',').map((s) => s.trim()).filter(Boolean),
  /** 代理层透明重试次数（同密钥对，默认 2 次；0 关闭重试）。 */
  AMAP_PROXY_RETRY: Number(process.env.AMAP_PROXY_RETRY || 2),
  /**
   * 代理层重试退避序列（毫秒，逗号分隔，逐次递增），第 n 次重试取第 n 项、超出取末项。
   * 默认 150ms/400ms；可用 env 覆盖，重启生效。
   */
  AMAP_PROXY_RETRY_DELAYS: String(process.env.AMAP_PROXY_RETRY_DELAYS || '150,400')
    .split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n >= 0),
  MAP_KEY_TTL_MS: Number(process.env.MAP_KEY_TTL_MS || 5 * 60 * 1000),
  // 前端解密封装用的对称密钥（base64 编码、解码后 32 字节），仅从 env 读取、不落盘、不打印。
  // 注意：该值随前端部署、DevTools 可读，只提升防静态扫描能力，不是密文箱主密钥，也不是运行时安全边界。
  KM_CLIENT_KEY: process.env.KM_CLIENT_KEY || '',

  // R2 缓存/键规范常量（无明文凭据）：m3u8 短 TTL 便于换版；内容寻址不可变对象走长 TTL。
  R2_CACHE_TTL_M3U8_S: Number(process.env.R2_CACHE_TTL_M3U8_S || 60),
  R2_CACHE_TTL_IMMUTABLE_S: Number(process.env.R2_CACHE_TTL_IMMUTABLE_S || 31536000),
  R2_KEY_PREFIX_ORIG: 'orig/',
  R2_KEY_PREFIX_VAR: 'var/',
  R2_KEY_PREFIX_TMP: 'tmp/',
  R2_MAX_KEY_BYTES: 1024,

  // 合规署名审图号：腾讯地图首页公示「GS(2026)1191号」仅作格式参考（来源：map.qq.com 页脚，2026-11-27 查得）。
  // 红线：该号属腾讯，本项目不得冒用。上线须由甲方自行送审并取得本平台审图号后替换。
  ATTRIBUTION:
    '行政区划数据：阿里云 DataV.GeoAtlas ｜ 国界以自然资源部标准地图为准 ｜ 审图号：待甲方送审取得后填写（格式参考 GS(2026)1191号，不得冒用）',
  DISCLAIMER: '经纬度按种子数据标注未做坐标纠偏；生成式 AI 备案 / ICP / 地图审图由甲方自理。',
  // F-34 全站统一法规文案：章节结构参考腾讯隐私保护平台公开文档拟定，经 GET /api/map/points 下发前端 mountFooter()。
  // 参考来源（2026-11-27 查得）：
  //   - 腾讯地图基本功能隐私保护指引 https://privacy.qq.com/document/preview/29cd78d3d9da4da2b340bedb2d186612/v_20230531150203
  //   - 腾讯地图儿童基本功能隐私保护指引 https://privacy.qq.com/document/preview/d5d1a8d990474dba912af290b45e7a64
  //   - 腾讯地图微信小程序隐私保护指引 https://privacy.qq.com/document/preview/d4cd04fac00a4083ac53859781b5b09e
  // 说明：以下为本 Demo 实际数据处理方式的如实描述，非腾讯文本照搬；正式上线须由甲方/法务结合运营主体与真实处理活动审定替换。
  // C-20：CDN 访问日志含 IP/UA/URL 属个人信息，留存 30 天 + IP 哈希脱敏口径同步至隐私文案第四段；ATTRIBUTION/DISCLAIMER（:126-130）合规署名与审图号占位串逐字不改。
  LEGAL_TEXT: {
    privacy: [
      '英太文脉 · 隐私政策（参考腾讯地图隐私保护指引章节结构拟定，正式文本须由运营主体/法务审定后发布）',
      '引言：本政策适用于本平台提供的课外知识地图、素材浏览与互动功能。我们严格遵循合法、正当、必要、诚信原则处理个人信息，并参照《中华人民共和国个人信息保护法》《儿童个人信息网络保护规定》履行保护义务。',
      '一、我们收集哪些信息及如何使用：本 Demo 无需注册登录。为对点赞、评分、收藏、评论去重，我们会在你的浏览器本地生成匿名标识（userToken，存于 localStorage），不采集姓名、手机号、学校、年级等身份信息；同时保存你的互动记录与本机最近浏览记录。地图点位展示不采集你的地理位置或定位权限。',
      '二、我们如何使用这些信息：上述信息仅用于功能演示与互动去重，不做用户画像、不做商业化推送、不用于自动决策。朗读使用浏览器内置语音能力（Web Speech API），不上传你的语音。',
      '三、共享、转移、披露：本 Demo 不向第三方共享或出售你的个人信息，不进行自动化决策展示。AI 生成内容由服务端调用大模型接口产出，提交给模型的仅为知识点关键词，不含你的匿名标识或互动记录。',
      '四、存储与安全：数据以本地 JSON 文件保存在服务本机，采取访问控制与最小必要原则；我们采用合理的技术与管理措施防止信息泄露、损毁、丢失。若今后启用 CDN 分发，CDN 访问日志（含 IP、UA、URL）留存 30 天并按 IP 哈希脱敏，不用于用户画像；投诉/下架查询可回溯 180 天。',
      '五、你如何管理信息：清理浏览器本地存储即可清除匿名标识与最近浏览记录；如需移除你发布的评论，可通过文末渠道联系我们，我们在核实后处理。',
      '六、未成年人保护：本平台面向未成年人提供课外知识拓展，不定向收集不满十四周岁未成年人的个人信息。若我们知悉用户为未成年人，将在监护人陪同与指导下使用，并仅在法律法规允许、监护人明确同意或有必要保护未成年人的情况下处理。监护人对未成年人信息有疑问的，可通过文末渠道联系我们。',
      '七、政策变更：本政策如有修订，我们将在页面更新并标注生效日期；重大变更将通过页面提示另行告知。',
      '八、联系我们：运营主体、联系方式与个人信息保护负责人由甲方在上线前填写；反馈渠道上线后公布。'
    ].join('\n'),
    minor: [
      '英太文脉 · 未成年人保护说明（参考腾讯地图儿童隐私保护指引章节结构拟定，正式文本须由运营主体/法务审定后发布）',
      '引言：我们高度重视未成年人保护，参照《中华人民共和国未成年人保护法》《儿童个人信息网络保护规定》及腾讯地图儿童隐私保护指引的相关做法，落实如下保护措施。',
      '一、年龄分界与监护人同意：不满十四周岁的未成年人使用本平台或向我们提供信息前，应事先取得监护人的授权同意；已满十四周岁未满十八周岁的未成年人，可以事先取得监护人同意或自行同意，并在监护人指导下使用。',
      '二、信息最小化：本 Demo 面向课外知识拓展，不采集未成年人姓名、手机号、学校、年级、精准定位等身份或敏感信息；仅以浏览器本地匿名标识实现互动去重，尽量减少对未成年人信息的收集。',
      '三、内容安全：AI 生成素材与用户评论均经敏感词自动审核，违规内容直接拦截、不展示、不入库；发现不当内容可通过文末渠道反馈，我们将及时处理。',
      '四、无干扰设计：本 Demo 无强制登录、无付费、无消息推送、无用户等级排名、无商业化广告，不诱导未成年人过度使用。',
      '五、监护人权利与陪同：监护人关注未成年人是否在取得同意后使用本平台；对未成年人信息有疑问、需查阅/更正/删除的，可通过文末渠道联系我们，我们核实后依法处理。',
      '六、使用建议：内容为课外拓展，不区分年级，不提供课业辅导或教材同步；建议在家长或老师指导下使用，合理安排时间。',
      '七、联系我们：未成年人保护专属反馈渠道与联系方式由甲方在上线前填写并公布。'
    ].join('\n')
  },

  MAX_RETRY: 2,
  TOPIC_PERMANENT_LIMIT: 6,
  EVENT_FLUSH_THRESHOLD: 20,
  EVENT_FLUSH_INTERVAL_MS: 5000,

  REGION_CODE_MAP,
  EVENTS
};

module.exports = config;
