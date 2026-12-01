-- ============================================================
-- 英太文脉知识地图平台 · PostgreSQL 初始化迁移（v1）
-- 目标库：zhongran_test_db（共享业务库，含 767 张现有表）
-- 隔离策略：全部对象建在独立 schema km_demo，绝不触碰 public.*
-- 幂等：可重复执行
-- ============================================================

CREATE SCHEMA IF NOT EXISTS km_demo;

-- ---------- 素材池 ----------
CREATE TABLE IF NOT EXISTS km_demo.materials (
  id              TEXT PRIMARY KEY,
  source_key      TEXT,
  type            TEXT,
  title           TEXT NOT NULL,
  content         TEXT,
  content_type    TEXT,
  structured      JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary         TEXT,
  route_code      TEXT,
  map_region_code TEXT,
  status          SMALLINT NOT NULL DEFAULT 1,
  recommend       BOOLEAN NOT NULL DEFAULT TRUE,
  is_delete       BOOLEAN NOT NULL DEFAULT FALSE,
  material_valid  BOOLEAN NOT NULL DEFAULT TRUE,
  ai_model        TEXT,
  ai_vendor       TEXT,
  ai_degraded     BOOLEAN,
  tags            TEXT[] NOT NULL DEFAULT '{}',
  like_count      INTEGER NOT NULL DEFAULT 0,
  collect_count   INTEGER NOT NULL DEFAULT 0,
  rate_count      INTEGER NOT NULL DEFAULT 0,
  score_sum       NUMERIC NOT NULL DEFAULT 0,
  liked_users     TEXT[] NOT NULL DEFAULT '{}',
  collected_users TEXT[] NOT NULL DEFAULT '{}',
  rated_users     JSONB NOT NULL DEFAULT '{}'::jsonb,
  create_time     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_materials_source_key ON km_demo.materials(source_key) WHERE source_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_materials_status_recommend ON km_demo.materials(status, recommend);
CREATE INDEX IF NOT EXISTS ix_materials_created ON km_demo.materials(create_time DESC);
CREATE INDEX IF NOT EXISTS ix_materials_tags ON km_demo.materials USING GIN(tags);

-- ---------- 话题 ----------
CREATE TABLE IF NOT EXISTS km_demo.topics (
  id          INTEGER PRIMARY KEY,
  title       TEXT NOT NULL,
  type        TEXT,
  sort        INTEGER NOT NULL DEFAULT 0,
  enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT,
  cover       TEXT,
  source_key  TEXT
);
CREATE INDEX IF NOT EXISTS ix_topics_type_sort ON km_demo.topics(type, sort);

-- ---------- 用户账号（本期占位，P1 启用注册登录） ----------
CREATE TABLE IF NOT EXISTS km_demo.users (
  id            BIGSERIAL PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  role          TEXT NOT NULL DEFAULT 'user',
  status        SMALLINT NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ix_users_status ON km_demo.users(status);

-- ---------- 互动明细（唯一约束在 DB 层强制幂等） ----------
CREATE TABLE IF NOT EXISTS km_demo.likes (
  id          BIGSERIAL PRIMARY KEY,
  user_id     TEXT NOT NULL,
  material_id TEXT NOT NULL REFERENCES km_demo.materials(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ux_likes_user_material UNIQUE (user_id, material_id)
);
CREATE INDEX IF NOT EXISTS ix_likes_material ON km_demo.likes(material_id);

CREATE TABLE IF NOT EXISTS km_demo.favorites (
  id          BIGSERIAL PRIMARY KEY,
  user_id     TEXT NOT NULL,
  material_id TEXT NOT NULL REFERENCES km_demo.materials(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ux_favorites_user_material UNIQUE (user_id, material_id)
);
CREATE INDEX IF NOT EXISTS ix_favorites_user ON km_demo.favorites(user_id);

CREATE TABLE IF NOT EXISTS km_demo.ratings (
  id          BIGSERIAL PRIMARY KEY,
  user_id     TEXT NOT NULL,
  material_id TEXT NOT NULL REFERENCES km_demo.materials(id) ON DELETE CASCADE,
  score       SMALLINT NOT NULL CHECK (score BETWEEN 1 AND 5),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ux_ratings_user_material UNIQUE (user_id, material_id)
);
CREATE INDEX IF NOT EXISTS ix_ratings_material ON km_demo.ratings(material_id);

CREATE TABLE IF NOT EXISTS km_demo.comments (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  material_id TEXT NOT NULL REFERENCES km_demo.materials(id) ON DELETE CASCADE,
  content     TEXT NOT NULL,
  status      SMALLINT NOT NULL DEFAULT 1,
  hit_word    TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_comments_material_status ON km_demo.comments(material_id, status, created_at);
CREATE INDEX IF NOT EXISTS ix_comments_user ON km_demo.comments(user_id);

-- ---------- 审批审计日志（append-only） ----------
CREATE TABLE IF NOT EXISTS km_demo.audit_logs (
  id          TEXT PRIMARY KEY,
  biz_type    TEXT,
  source_key  TEXT,
  result      TEXT,
  reason      TEXT,
  hit_words   TEXT,
  actor_id    TEXT,
  prev_hash   TEXT NOT NULL DEFAULT '',
  row_hash    TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_audit_created ON km_demo.audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS ix_audit_biz ON km_demo.audit_logs(biz_type);

-- append-only 触发器：禁止 UPDATE / DELETE
CREATE OR REPLACE FUNCTION km_demo.fn_audit_no_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only: % not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_no_update ON km_demo.audit_logs;
CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON km_demo.audit_logs
  FOR EACH ROW EXECUTE FUNCTION km_demo.fn_audit_no_mutation();
DROP TRIGGER IF EXISTS trg_audit_no_delete ON km_demo.audit_logs;
CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON km_demo.audit_logs
  FOR EACH ROW EXECUTE FUNCTION km_demo.fn_audit_no_mutation();

-- ---------- 埋点事件 ----------
CREATE TABLE IF NOT EXISTS km_demo.events (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  ts         TIMESTAMPTZ NOT NULL,
  anon_id    TEXT,
  session_id TEXT,
  source     TEXT,
  page       TEXT,
  props      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_events_ts ON km_demo.events(ts DESC);
CREATE INDEX IF NOT EXISTS ix_events_name_ts ON km_demo.events(name, ts DESC);
CREATE INDEX IF NOT EXISTS ix_events_props ON km_demo.events USING GIN(props);

-- ---------- 配置 ----------
CREATE TABLE IF NOT EXISTS km_demo.app_config (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- 管理员 ----------
CREATE TABLE IF NOT EXISTS km_demo.admin (
  username      TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'admin',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- 地图点位/路线（只读种子，可选入库） ----------
CREATE TABLE IF NOT EXISTS km_demo.map_points (
  code TEXT PRIMARY KEY,
  data JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS km_demo.map_routes (
  code TEXT PRIMARY KEY,
  data JSONB NOT NULL
);

-- ============================================================
-- 中文备注（项目铁律：表结构含列必须有中文说明；幂等，可重复执行）
-- ============================================================
-- 素材池：知识素材主表，承载 AI 生成/种子导入的素材内容与互动汇总
COMMENT ON TABLE km_demo.materials IS '知识素材池：存放 AI 生成或种子导入的素材正文、结构化字段、审核状态与互动计数汇总';
COMMENT ON COLUMN km_demo.materials.id IS '素材唯一标识';
COMMENT ON COLUMN km_demo.materials.source_key IS '素材来源关键字（推荐池命中键），唯一约束';
COMMENT ON COLUMN km_demo.materials.type IS '素材主题类型（历史/地理/诗词/通识等）';
COMMENT ON COLUMN km_demo.materials.title IS '素材标题，非空';
COMMENT ON COLUMN km_demo.materials.content IS '面向用户展示的素材正文';
COMMENT ON COLUMN km_demo.materials.content_type IS '内容规范类型（history_event/dynasty/poem/geography 等），对应 CP 校验规则';
COMMENT ON COLUMN km_demo.materials.structured IS 'AI 结构化输出原文（JSONB），用于规范校验与重渲染';
COMMENT ON COLUMN km_demo.materials.summary IS '素材摘要';
COMMENT ON COLUMN km_demo.materials.route_code IS '关联路线编码';
COMMENT ON COLUMN km_demo.materials.map_region_code IS '关联行政区代码（GB/T 2260 六位），供地图闪动定位';
COMMENT ON COLUMN km_demo.materials.status IS '审核状态：1=通过展示，0=待审/下线';
COMMENT ON COLUMN km_demo.materials.recommend IS '是否进入推荐池';
COMMENT ON COLUMN km_demo.materials.is_delete IS '逻辑删除标记';
COMMENT ON COLUMN km_demo.materials.material_valid IS '素材是否通过 CP-1~CP-6 规范校验';
COMMENT ON COLUMN km_demo.materials.ai_model IS '实际生成该素材的 AI 模型名，用于降级可观测';
COMMENT ON COLUMN km_demo.materials.ai_vendor IS '实际生成该素材的 AI 供应商';
COMMENT ON COLUMN km_demo.materials.ai_degraded IS '是否发生模型降级（非主模型或未走真实 AI）';
COMMENT ON COLUMN km_demo.materials.tags IS '素材标签数组';
COMMENT ON COLUMN km_demo.materials.like_count IS '点赞数汇总（冗余计数）';
COMMENT ON COLUMN km_demo.materials.collect_count IS '收藏数汇总（冗余计数）';
COMMENT ON COLUMN km_demo.materials.rate_count IS '评分人数';
COMMENT ON COLUMN km_demo.materials.score_sum IS '评分总和，配合 rate_count 算均分';
COMMENT ON COLUMN km_demo.materials.liked_users IS '点赞用户匿名标识数组（兼容旧版聚合字段）';
COMMENT ON COLUMN km_demo.materials.collected_users IS '收藏用户匿名标识数组（兼容旧版聚合字段）';
COMMENT ON COLUMN km_demo.materials.rated_users IS '评分用户匿名标识与分值映射（兼容旧版聚合字段）';
COMMENT ON COLUMN km_demo.materials.create_time IS '素材创建时间';

-- 话题：首页话题卡片
COMMENT ON TABLE km_demo.topics IS '话题卡片配置：首页话题弹窗的内容与排序';
COMMENT ON COLUMN km_demo.topics.id IS '话题唯一标识';
COMMENT ON COLUMN km_demo.topics.title IS '话题标题';
COMMENT ON COLUMN km_demo.topics.type IS '话题类型（定期/不定期）';
COMMENT ON COLUMN km_demo.topics.sort IS '展示排序值，越小越靠前';
COMMENT ON COLUMN km_demo.topics.enabled IS '是否启用展示';
COMMENT ON COLUMN km_demo.topics.description IS '话题描述';
COMMENT ON COLUMN km_demo.topics.cover IS '话题封面地址';
COMMENT ON COLUMN km_demo.topics.source_key IS '话题关联素材来源关键字';

-- 用户账号：本期占位
COMMENT ON TABLE km_demo.users IS '用户账号表：本期占位，P1 启用注册登录与正式用户体系';
COMMENT ON COLUMN km_demo.users.id IS '用户主键，自增';
COMMENT ON COLUMN km_demo.users.username IS '登录用户名，唯一';
COMMENT ON COLUMN km_demo.users.password_hash IS '密码哈希（scrypt），不存明文';
COMMENT ON COLUMN km_demo.users.role IS '用户角色（user/admin）';
COMMENT ON COLUMN km_demo.users.status IS '账号状态：1=正常，0=禁用';
COMMENT ON COLUMN km_demo.users.created_at IS '账号创建时间';
COMMENT ON COLUMN km_demo.users.last_login_at IS '最近一次登录时间';

-- 互动明细
COMMENT ON TABLE km_demo.likes IS '点赞明细：用户与素材的多对多关系，唯一约束保证幂等';
COMMENT ON COLUMN km_demo.likes.id IS '点赞记录主键';
COMMENT ON COLUMN km_demo.likes.user_id IS '用户匿名标识（guest:token）或正式用户 ID';
COMMENT ON COLUMN km_demo.likes.material_id IS '被点赞素材 ID，外键关联 materials';
COMMENT ON COLUMN km_demo.likes.created_at IS '点赞时间';

COMMENT ON TABLE km_demo.favorites IS '收藏明细：用户与素材的多对多关系，唯一约束保证幂等';
COMMENT ON COLUMN km_demo.favorites.id IS '收藏记录主键';
COMMENT ON COLUMN km_demo.favorites.user_id IS '用户匿名标识或正式用户 ID';
COMMENT ON COLUMN km_demo.favorites.material_id IS '被收藏素材 ID，外键关联 materials';
COMMENT ON COLUMN km_demo.favorites.created_at IS '收藏时间';

COMMENT ON TABLE km_demo.ratings IS '评分明细：每用户每素材一条评分，1~5 分';
COMMENT ON COLUMN km_demo.ratings.id IS '评分记录主键';
COMMENT ON COLUMN km_demo.ratings.user_id IS '用户匿名标识或正式用户 ID';
COMMENT ON COLUMN km_demo.ratings.material_id IS '被评分素材 ID，外键关联 materials';
COMMENT ON COLUMN km_demo.ratings.score IS '评分分值，CHECK 约束 1~5';
COMMENT ON COLUMN km_demo.ratings.updated_at IS '最近一次评分时间';

COMMENT ON TABLE km_demo.comments IS '评论明细：用户评论正文与敏感词审核结果';
COMMENT ON COLUMN km_demo.comments.id IS '评论唯一标识';
COMMENT ON COLUMN km_demo.comments.user_id IS '评论用户匿名标识或正式用户 ID';
COMMENT ON COLUMN km_demo.comments.material_id IS '被评论素材 ID，外键关联 materials';
COMMENT ON COLUMN km_demo.comments.content IS '评论正文';
COMMENT ON COLUMN km_demo.comments.status IS '审核状态：1=通过展示，0=拦截';
COMMENT ON COLUMN km_demo.comments.hit_word IS '命中的敏感词，未命中为空串';
COMMENT ON COLUMN km_demo.comments.created_at IS '评论时间';

-- 审批审计日志：append-only
COMMENT ON TABLE km_demo.audit_logs IS '审批审计日志：append-only，数据库触发器禁止 UPDATE/DELETE，保证不可篡改';
COMMENT ON COLUMN km_demo.audit_logs.id IS '审计记录唯一标识';
COMMENT ON COLUMN km_demo.audit_logs.biz_type IS '业务类型（审核/话题变更/配置变更等）';
COMMENT ON COLUMN km_demo.audit_logs.source_key IS '关联业务对象来源关键字';
COMMENT ON COLUMN km_demo.audit_logs.result IS '审批结果（pass/reject 等）';
COMMENT ON COLUMN km_demo.audit_logs.reason IS '审批说明或原因';
COMMENT ON COLUMN km_demo.audit_logs.hit_words IS '命中的敏感词列表';
COMMENT ON COLUMN km_demo.audit_logs.actor_id IS '操作人标识';
COMMENT ON COLUMN km_demo.audit_logs.prev_hash IS '哈希链前一记录摘要，预留完整性校验';
COMMENT ON COLUMN km_demo.audit_logs.row_hash IS '本行摘要，预留哈希链校验';
COMMENT ON COLUMN km_demo.audit_logs.created_at IS '审计记录写入时间';

-- 埋点事件
COMMENT ON TABLE km_demo.events IS '埋点事件表：记录 PRD 第八章定义的全链路用户与后台行为';
COMMENT ON COLUMN km_demo.events.id IS '事件唯一标识';
COMMENT ON COLUMN km_demo.events.name IS '事件名（模块_动作），对齐 PRD 第八章';
COMMENT ON COLUMN km_demo.events.ts IS '事件发生时间（客户端或服务端时间戳）';
COMMENT ON COLUMN km_demo.events.anon_id IS '匿名用户标识';
COMMENT ON COLUMN km_demo.events.session_id IS '会话标识';
COMMENT ON COLUMN km_demo.events.source IS '事件来源（web/api 等）';
COMMENT ON COLUMN km_demo.events.page IS '事件发生页面';
COMMENT ON COLUMN km_demo.events.props IS '事件自定义属性（JSONB）';
COMMENT ON COLUMN km_demo.events.created_at IS '事件落库时间';

-- 配置
COMMENT ON TABLE km_demo.app_config IS '应用配置表：后台可编辑的运行参数（如素材最低分阈值）';
COMMENT ON COLUMN km_demo.app_config.key IS '配置项键名，主键';
COMMENT ON COLUMN km_demo.app_config.value IS '配置项值（JSONB）';
COMMENT ON COLUMN km_demo.app_config.updated_at IS '配置最近更新时间';

-- 管理员
COMMENT ON TABLE km_demo.admin IS '管理员账号表：存储后台登录凭据（scrypt 哈希）';
COMMENT ON COLUMN km_demo.admin.username IS '管理员用户名，主键';
COMMENT ON COLUMN km_demo.admin.password_hash IS '管理员密码哈希，不存明文';
COMMENT ON COLUMN km_demo.admin.role IS '管理员角色，默认 admin';
COMMENT ON COLUMN km_demo.admin.updated_at IS '管理员信息最近更新时间';

-- 地图种子
COMMENT ON TABLE km_demo.map_points IS '地图点位只读种子：以 JSONB 保存完整点位对象';
COMMENT ON COLUMN km_demo.map_points.code IS '点位编码，主键（对应 pointCode）';
COMMENT ON COLUMN km_demo.map_points.data IS '点位完整数据（JSONB）';

COMMENT ON TABLE km_demo.map_routes IS '地图路线只读种子：以 JSONB 保存完整路线对象';
COMMENT ON COLUMN km_demo.map_routes.code IS '路线编码，主键';
COMMENT ON COLUMN km_demo.map_routes.data IS '路线完整数据（JSONB）';

-- 备注完整性自检视图（供 QA 核验：无缺备注的表/列应为 0）
CREATE OR REPLACE VIEW km_demo.v_schema_comment_audit AS
SELECT 'TABLE' AS obj_type, c.relname AS obj_name,
       COALESCE(obj_description(c.oid), '') AS comment_text
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'km_demo' AND c.relkind = 'r'
  AND COALESCE(obj_description(c.oid), '') = ''
UNION ALL
SELECT 'COLUMN' AS obj_type, c.relname || '.' || a.attname AS obj_name,
       COALESCE(col_description(c.oid, a.attnum), '') AS comment_text
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid
WHERE n.nspname = 'km_demo' AND c.relkind = 'r'
  AND a.attnum > 0 AND NOT a.attisdropped
  AND COALESCE(col_description(c.oid, a.attnum), '') = '';
COMMENT ON VIEW km_demo.v_schema_comment_audit IS '铁律自检视图：列出 km_demo 下所有缺少中文备注的表与列，正常应返回 0 行';

-- ============================================================
-- 增量（幂等）：素材可命中别名键，用于别名/不同表述直接命中缓存，避免重复调用 LLM。
-- 采用 ALTER TABLE ... ADD COLUMN IF NOT EXISTS，已建库可安全重复执行；
-- 原有 CREATE TABLE 语句保持不变。
-- ============================================================
ALTER TABLE km_demo.materials
  ADD COLUMN IF NOT EXISTS cache_keys TEXT[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN km_demo.materials.cache_keys IS '素材可命中别名键数组：原始词/规范化词/标题/结构化别名，用于缓存命中避免重复调用 LLM';

-- 同步刷新备注完整性自检视图：新增列已补中文备注，核验仍应为 0 行。
CREATE OR REPLACE VIEW km_demo.v_schema_comment_audit AS
SELECT 'TABLE' AS obj_type, c.relname AS obj_name,
       COALESCE(obj_description(c.oid), '') AS comment_text
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'km_demo' AND c.relkind = 'r'
  AND COALESCE(obj_description(c.oid), '') = ''
UNION ALL
SELECT 'COLUMN' AS obj_type, c.relname || '.' || a.attname AS obj_name,
       COALESCE(col_description(c.oid, a.attnum), '') AS comment_text
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid
WHERE n.nspname = 'km_demo' AND c.relkind = 'r'
  AND a.attnum > 0 AND NOT a.attisdropped
  AND COALESCE(col_description(c.oid, a.attnum), '') = '';
COMMENT ON VIEW km_demo.v_schema_comment_audit IS '铁律自检视图：列出 km_demo 下所有缺少中文备注的表与列（含素材 cache_keys 新增列），正常应返回 0 行';

-- ---------- 链路追踪字段（前后端一体 trace，借鉴 SkyWalking Trace/Span，幂等） ----------
ALTER TABLE km_demo.events ADD COLUMN IF NOT EXISTS trace_id TEXT NOT NULL DEFAULT '';
ALTER TABLE km_demo.events ADD COLUMN IF NOT EXISTS span_id  TEXT NOT NULL DEFAULT '';
COMMENT ON COLUMN km_demo.events.trace_id IS '链路追踪 ID：前端请求头 X-Trace-Id 传入或后端生成，串起请求→处理→埋点全链路';
COMMENT ON COLUMN km_demo.events.span_id IS '链路追踪 Span ID：单次请求的 server span 标识，用于分段计时';
