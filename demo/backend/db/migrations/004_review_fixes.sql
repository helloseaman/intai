-- 004_review_fixes.sql：独立技术评审 A-1 / B-4 / B-5 / B-9 整改迁移。
-- 目标 schema：km_demo（demo 库，非生产）。全部 DDL 幂等，可重复执行。
--
-- 前置说明：docs/20 §2.2 以 003_increment.sql 已建 building_poi / collect_item 为前提；
-- 当前 demo 库尚未执行该前置脚本，故本文件开头以 CREATE TABLE IF NOT EXISTS 幂等补齐基础表，
-- 基础表不预置本迁移负责的 004 增列，保证「加列不丢数据」语义成立。
-- 铁律：每一列、每张表均有中文 COMMENT；文件末尾刷新 v_schema_comment_audit 自检视图。

-- ============================================================
-- 0. 前置基础表（幂等；若 003 已执行则全部跳过，不影响既有数据）
-- ============================================================

-- A-1 基础表：楼栋级自有 POI/轮廓（坐标口径列由下方 004 增列负责）
CREATE TABLE IF NOT EXISTS km_demo.building_poi (
  id            TEXT PRIMARY KEY,
  poi_id        TEXT,
  adcode        TEXT NOT NULL,
  name          TEXT NOT NULL,
  category      TEXT,
  geometry      JSONB NOT NULL,
  centroid_lng  NUMERIC(10,7),
  centroid_lat  NUMERIC(10,7),
  floor_count   INTEGER,
  height_m      NUMERIC(8,2),
  precision_m   NUMERIC(6,2) NOT NULL DEFAULT 1.00,
  material_id   TEXT,
  source        TEXT NOT NULL DEFAULT '自有',
  audit_status  SMALLINT NOT NULL DEFAULT 0,
  enabled       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_building_adcode ON km_demo.building_poi(adcode);
CREATE INDEX IF NOT EXISTS ix_building_centroid ON km_demo.building_poi(centroid_lat, centroid_lng);

COMMENT ON TABLE km_demo.building_poi IS '自有楼栋级 POI/轮廓：方案D的楼栋标注数据源，仅审核通过的楼栋展示';
COMMENT ON COLUMN km_demo.building_poi.id IS '楼栋唯一标识';
COMMENT ON COLUMN km_demo.building_poi.poi_id IS '外部或自有 POI 编号';
COMMENT ON COLUMN km_demo.building_poi.adcode IS '行政区划代码，绑定地图 data-adcode';
COMMENT ON COLUMN km_demo.building_poi.name IS '楼栋或建筑标注名称';
COMMENT ON COLUMN km_demo.building_poi.category IS '楼栋类别（古建筑/学校/遗址等）';
COMMENT ON COLUMN km_demo.building_poi.geometry IS 'GeoJSON geometry（Point 或 Polygon），真实经纬度';
COMMENT ON COLUMN km_demo.building_poi.centroid_lng IS '中心点经度（WGS84，保留7位小数约1米）';
COMMENT ON COLUMN km_demo.building_poi.centroid_lat IS '中心点纬度（WGS84，保留7位小数约1米）';
COMMENT ON COLUMN km_demo.building_poi.floor_count IS '建筑层数';
COMMENT ON COLUMN km_demo.building_poi.height_m IS '建筑高度（米）';
COMMENT ON COLUMN km_demo.building_poi.precision_m IS '坐标精度（米），用于图例声明不冒用权威测绘精度';
COMMENT ON COLUMN km_demo.building_poi.material_id IS '关联素材ID，点击楼栋标注时打开';
COMMENT ON COLUMN km_demo.building_poi.source IS '数据来源（自有/甲方提供）';
COMMENT ON COLUMN km_demo.building_poi.audit_status IS '审核状态：1=通过展示，0=待审，2=驳回';
COMMENT ON COLUMN km_demo.building_poi.enabled IS '是否展示';
COMMENT ON COLUMN km_demo.building_poi.created_at IS '记录创建时间';
COMMENT ON COLUMN km_demo.building_poi.updated_at IS '最近更新时间';

-- B-4/B-5/B-9 基础表：采集条目（004 增列由下方负责）
-- cover_url / interaction_snapshot / authorization_ref 为 docs/19 v1.1 六个补充字段的其余三项，
-- 写在基础表中；platform / platform_item_id / content_landing 由下方 004 增列负责。
CREATE TABLE IF NOT EXISTS km_demo.collect_item (
  id             TEXT PRIMARY KEY,
  subscription_id INTEGER,
  source_id      INTEGER,
  title          TEXT NOT NULL,
  summary        TEXT,
  source_url     TEXT,
  author         TEXT,
  license_type   TEXT,
  authorization_status TEXT,
  cover_url      TEXT,
  interaction_snapshot JSONB,
  authorization_ref VARCHAR(256),
  content_hash   TEXT NOT NULL,
  simhash        TEXT,
  near_duplicate BOOLEAN NOT NULL DEFAULT FALSE,
  audit_status   SMALLINT NOT NULL DEFAULT 0,
  material_id    TEXT,
  crawl_time     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_collect_hash ON km_demo.collect_item(content_hash);

COMMENT ON TABLE km_demo.collect_item IS '采集条目：记录来源、去重哈希、授权与审核轨迹，可追溯可下架';
COMMENT ON COLUMN km_demo.collect_item.id IS '采集条目唯一标识';
COMMENT ON COLUMN km_demo.collect_item.subscription_id IS '所属主题订阅ID';
COMMENT ON COLUMN km_demo.collect_item.source_id IS '采集来源ID';
COMMENT ON COLUMN km_demo.collect_item.title IS '条目标题';
COMMENT ON COLUMN km_demo.collect_item.summary IS '摘要（不超过200字）';
COMMENT ON COLUMN km_demo.collect_item.source_url IS '采集原始链接，用户跳转观看的权威来源（权威字段名，B-6）';
COMMENT ON COLUMN km_demo.collect_item.author IS '原作者署名，展示与版权追溯（权威字段名，B-6）';
COMMENT ON COLUMN km_demo.collect_item.license_type IS '授权类型（CC-BY/官方授权/未知）';
COMMENT ON COLUMN km_demo.collect_item.authorization_status IS '授权状态（none/granted/pending）';
COMMENT ON COLUMN km_demo.collect_item.cover_url IS '封面缩略图外链：不下载原图入库，仅存URL；法务结论前不展示、不缓存';
COMMENT ON COLUMN km_demo.collect_item.interaction_snapshot IS '采集时点赞/评论/收藏等互动数快照JSONB，用于匹配热度排序Top20（B-8）';
COMMENT ON COLUMN km_demo.collect_item.authorization_ref IS '书面授权凭证引用编号；content_landing=authorized_asset 时必填';
COMMENT ON COLUMN km_demo.collect_item.content_hash IS '内容SHA-256：基于跟随跳转后的canonical URL与平台ID计算，唯一约束保证幂等去重';
COMMENT ON COLUMN km_demo.collect_item.simhash IS 'SimHash 近似重复指纹（64位十六进制）';
COMMENT ON COLUMN km_demo.collect_item.near_duplicate IS '是否近似重复（为真不直接入库，待人工确认）';
COMMENT ON COLUMN km_demo.collect_item.audit_status IS '审核状态：0待审，1通过，2驳回；C端展示门禁条件之一';
COMMENT ON COLUMN km_demo.collect_item.material_id IS '入库后关联的素材ID，强制关联materials供C端取数';
COMMENT ON COLUMN km_demo.collect_item.crawl_time IS '采集时间（ISO8601 UTC）';
COMMENT ON COLUMN km_demo.collect_item.created_at IS '记录创建时间';
COMMENT ON INDEX km_demo.ux_collect_hash IS '按内容哈希唯一去重，保留兼容历史行；不再作为平台作品唯一依据';

-- ============================================================
-- 1. A-1：楼栋自有标注坐标口径与按 provider 的转换结果（004 正式增列）
-- ============================================================
ALTER TABLE km_demo.building_poi
  ADD COLUMN IF NOT EXISTS coord_system  TEXT NOT NULL DEFAULT 'WGS84',
  ADD COLUMN IF NOT EXISTS provider_coord JSONB;
COMMENT ON COLUMN km_demo.building_poi.coord_system IS '源坐标口径：默认WGS84；厂商只纠偏自有底图，自有标注纠偏由本项目toProviderLngLat负责';
COMMENT ON COLUMN km_demo.building_poi.provider_coord IS '按provider缓存的坐标转换结果JSONB：amap/tencent为GCJ-02，baidu为BD-09；下发时按当前provider选用';
COMMENT ON TABLE km_demo.building_poi IS '自有楼栋级 POI/轮廓：方案D的楼栋标注数据源，仅审核通过的楼栋展示；含004新增源坐标口径与provider转换结果';

-- ============================================================
-- 2. B-4/B-5/B-9：采集条目标识、去重、展示门禁、重试、下架字段（共10列）
-- ============================================================
ALTER TABLE km_demo.collect_item
  ADD COLUMN IF NOT EXISTS platform        TEXT,
  ADD COLUMN IF NOT EXISTS platform_item_id TEXT,
  ADD COLUMN IF NOT EXISTS content_landing VARCHAR(16) NOT NULL DEFAULT 'link_only',
  ADD COLUMN IF NOT EXISTS summary_hash    TEXT,
  ADD COLUMN IF NOT EXISTS next_retry_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS attempt         INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dead            BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS takedown_status SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS takedown_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS takedown_reason TEXT;

COMMENT ON COLUMN km_demo.collect_item.platform IS '来源平台：douyin/bilibili/kuaishou/forum/official，与platform_item_id组成唯一去重键';
COMMENT ON COLUMN km_demo.collect_item.platform_item_id IS '平台内作品唯一ID（视频ID/动态ID），与platform组成唯一键';
COMMENT ON COLUMN km_demo.collect_item.content_landing IS '内容落地方式：link_only默认/authorized_asset，C端展示门禁条件之一';
COMMENT ON COLUMN km_demo.collect_item.summary_hash IS '标准化正文/摘要SHA-256，与canonical URL的content_hash分列存储';
COMMENT ON COLUMN km_demo.collect_item.next_retry_at IS '指数退避后的下次重试时间，进程重启后据此续跑不重复上报';
COMMENT ON COLUMN km_demo.collect_item.attempt IS '已重试次数，超过MAX_RETRY(2)置dead进死信队列';
COMMENT ON COLUMN km_demo.collect_item.dead IS '是否进入死信队列：true不再自动重试';
COMMENT ON COLUMN km_demo.collect_item.takedown_status IS '下架状态：0正常，1已下架（版权投诉/授权撤销联动）';
COMMENT ON COLUMN km_demo.collect_item.takedown_at IS '下架发生时间（ISO8601 UTC）';
COMMENT ON COLUMN km_demo.collect_item.takedown_reason IS '下架原因：投诉/授权撤销/法务要求等，供审计追溯';
COMMENT ON TABLE km_demo.collect_item IS '采集条目：记录来源、去重哈希、授权与审核轨迹，可追溯可下架；含004新增去重键、展示门禁、重试与下架字段';

-- B-5：平台+平台ID 部分唯一索引（兼容历史 NULL 行；写入侧由 normalize 保证非空）
CREATE UNIQUE INDEX IF NOT EXISTS ux_collect_platform_item
  ON km_demo.collect_item(platform, platform_item_id)
  WHERE platform IS NOT NULL AND platform_item_id IS NOT NULL;
COMMENT ON INDEX km_demo.ux_collect_platform_item IS '平台+平台ID唯一去重键，防止短链跳转与改标题导致的重复入库';

-- ============================================================
-- 3. 刷新铁律自检视图（沿用 001_init.sql 定义，CREATE OR REPLACE）
-- ============================================================
CREATE OR REPLACE VIEW km_demo.v_schema_comment_audit AS
SELECT 'TABLE' AS obj_type, c.relname AS obj_name,
       COALESCE(obj_description(c.oid), '') AS comment_text
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'km_demo' AND c.relkind = 'r'
  AND COALESCE(obj_description(c.oid), '') = ''
UNION ALL
SELECT 'COLUMN' AS obj_type, c.relname || '.' || a.attname AS obj_name,
       COALESCE(col_description(c.oid, a.attnum), '') AS comment_text
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid
WHERE n.nspname = 'km_demo' AND c.relkind = 'r'
  AND a.attnum > 0 AND NOT a.attisdropped
  AND COALESCE(col_description(c.oid, a.attnum), '') = '';
COMMENT ON VIEW km_demo.v_schema_comment_audit IS '铁律自检视图：列出km_demo下缺少中文备注的表与列（含004新增列），正常应返回0行';
