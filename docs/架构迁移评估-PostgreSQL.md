# 架构迁移评估：英太文脉知识地图平台（JSON 单文件 → PostgreSQL）

> 评估人：Bob（架构师）｜对象：已交付 Demo（Node 22 + Fastify 5 + CommonJS，单进程 8080）
> 方法：实测读取 `demo/backend/**` 源码与 `demo/data/*.json`，不臆断库侧事实。
> 修订记录：v1.1（2026-11-27）按用户明确原则修订——**"本机运行环境不构成架构选型依据"**。见 §0。
> 修订记录：v1.2（2026-11-27）新凭据实测通过，库侧事实全部验证（PG 12.12 / DDL 权限 / 767 张现有表），§2.3 待验证表更新为已验证，新增 §3.0 schema 隔离决策。
> 修订记录：v1.3（2026-11-27）**P0 已落地**：迁移脚本、建表、数据导入、pg 驱动 + 门面、密文连接串全部完成并验证，新增 §6 实施记录。

---

## 0. 选型原则声明（用户明确要求，优先于全文）

用户 2026-11-27 明确指示：**评估系统架构合理性时，不受本机当前运行环境左右**。本机缺 Java / Docker / 数据库客户端 / 某依赖，都只是当前状态，后期可以安装；依赖安装与环境搭建属于**实施步骤/前置条件**，不进入架构合理性评估的扣分项。

据此，本报告已做如下修订，避免重犯"因本机环境而草率降级架构"的错误：

| 原 v1.0 表述（已废弃） | v1.1 修订后 |
|---|---|
| 把"本机 Java8/Docker 不可用、零新增依赖"当作选 JSON 单文件的理由 | **删除该项作为选型依据**。JSON 方案当年只是 Demo 当晚可落地的阶段性选择，不代表目标形态的最优架构 |
| "零新增依赖/零构建"作为否决 PG 驱动的重要考量 | 降级为"实施成本提示"，**不影响 PG 选型结论**；`pg` 安装是实施动作，本机已实测可装 |
| "本机无 psql 客户端"暗示迁移受阻 | 客户端可安装；已用临时 `pg` 驱动完成连通性实测，证明本机具备验证能力 |
| SQLite 因"Node 内置、零依赖"被高看 | 明确零依赖只是本机便利，**不是系统架构优劣标准**；多实例/一致性才是标准 |

**选型唯一依据**：目标形态本身——数据一致性、并发与多实例、事务、关联查询、审计不可篡改、可维护性与体量扩展。

---

## 结论先行

| 问题 | 结论 |
|---|---|
| 纯 JSON 单文件是否够用？ | **Demo 够用，目标形态不够。** 不是"数据库更高级"，而是当前实现有 4 个硬伤：全量重写 O(N²) 写放大、多实例无锁会丢数据、互动数据无约束/无关联、审计日志可篡改。 |
| 是否迁 PostgreSQL？ | **推荐 PG。** 相较 SQLite 更适合多实例中心化；相较 MySQL 在 JSONB/约束/复杂查询上更契合。但**当前连不上库（28P01）**，所有库侧结论均为待验证。 |
| 怎么迁不破坏 46 QA？ | **保留 `store.js` 门面 + 可插拔后端**（`STORE_DRIVER=json\|pg`）。QA 的隔离机制依赖"删 runtime.json 从 seed 重建"，故 QA 继续在 json 模式原样全绿；PG 模式另建契约测试。HTTP API 与 `{code,msg,data}` 零改动。 |
| "零新增依赖/零构建"冲击？ | 按用户原则（§0），**本机依赖多寡不构成选型依据**，故此项不影响结论。仅作实施提示：`pg` 是纯 JS 驱动、无原生编译、无构建步骤，安装成本低；本机已实测可装。 |
| 分阶段 | **P0** 只做骨架/凭据/探针/建表，不切生产流量；**P1** 用户体量上来再切 PG 主库。 |

---

## 1. 判断：纯 JSON 单文件是否已经不够

以下均基于源码事实（`data/store.js`、`utils/common.js`、`services/interactionService.js`、`services/auditService.js`、`demo/data/runtime.json`）：

| 维度 | 当前事实（代码级） | 目标形态下的具体后果 |
|---|---|---|
| **写放大 / 性能** | `store.flush()` → `common.writeJsonAtomic()` → `JSON.stringify(this.data, null, 2)` **全量序列化整份 runtime.json**，写 `.tmp` 再 `rename`。当前 19.7KB / 7 条素材，每次点赞都重写全部。 | 互动与素材同文件：N 条互动 = N 次全量重写，总 IO 量 O(N²)。体量上来后单次点赞从毫秒级退化到秒级；事件缓冲（每 20 条 / 5s）还会放大全量重写频率。 |
| **并发写 / 多实例** | 临时文件名固定为 `runtime.json.tmp`；**无文件锁、无进程间互斥**。单进程内靠 Node 单线程同步写侥幸安全。 | 起 2 个实例（PM2 cluster / 多副本）时，两进程同时写同名 `.tmp` 并各自 `rename` → **丢更新甚至文件损坏**。多实例扩展路径被直接堵死。 |
| **事务 / 一致性** | `rate()` 中依次改 `ratedUsers`→`rateCount`→`scoreSum`，再判断阈值、再 `upsertMaterial()`；多次内存赋值 + 一次全量落盘，**无事务**。 | 评分与"低分自动淘汰"、审计写入与埋点写入不在同一原子边界。任一环节失败会留下半一致状态：计数对不上、淘汰未生效、审计缺失。 |
| **唯一约束 / 去重** | `like()` 用 `likedUsers.includes(token)`、`collect()` 用 `indexOf`、`ratedUsers` 是对象键。**数据层零约束**，正确性全靠应用代码。 | ① 去重 O(N) 线性扫描，互动量大后变慢；② 无 `UNIQUE(user,material)` 兜底，任何并发或代码 bug 都能造重复点赞；③ 多实例"读-改-写"竞态必然重复。 |
| **关联查询 / 数据模型** | 互动数据是塞在 material 对象里的数组/字典；**无 user 表**，仅单个 admin（scrypt hash 在 runtime.json）。 | "查某用户全部收藏/评论"须遍历所有素材；无外键，删素材即丢全部互动；用户账号体系（注册/登录/角色/状态）在现有结构里无处安放。 |
| **审计不可篡改 / 恢复** | `auditLogs[]`、`events[]` 就是同一可写 JSON 里的普通数组，`addAuditLog` 用 `unshift` + 全量重写；`writeFileSync`+`renameSync` 无 `fsync`。 | ① 审计可被任何有文件写权限者静默改写/删除，无 append-only、无哈希链，不满足"审批审计日志需要保留"的合规语义；② 一次全量重写失败可同时损坏业务数据与审计历史，无法按表/按时段恢复；③ 断电时 rename 已生效但数据未必落盘。 |

**判断**：对当前 Demo（7 素材、单进程、免登录匿名 token）JSON 方案合理且已验证可用；但对"账号体系 + 互动 + 素材池 + 审批审计 + 用户体量"目标形态，**不是"会不会变慢"，而是多实例会丢数据、审计不具不可篡改性、用户模型无处落地**。结论：应当迁移，但按可插拔方式平滑迁。

---

## 2. PostgreSQL 选型

### 2.1 是否合理

| 需求 | PG 对应能力 |
|---|---|
| 账号体系 | `users` 表 + 唯一索引 + 角色字段；scrypt/argon2 hash 存列 |
| 收藏/点赞/评分唯一性 | `UNIQUE(user_id, material_id)` 在 DB 层强制去重 |
| 计数一致性 | 事务内 `UPDATE ... SET like_count = like_count + 1`，或从明细表 `COUNT(*)` 派生 |
| 素材池/审批 | 素材 `status` 状态机 + 审批流水，事务保证"审核通过 + 状态变更"原子 |
| 审计不可篡改 | append-only 表 + 触发器禁 UPDATE/DELETE + 可选哈希链 |
| 灵活结构 | `JSONB` 承载 `structured`、`tags`、事件 `props`，保留 Demo 的 schema 弹性 |
| 复杂查询 | 用户画像/素材热度/审计检索走 SQL + 索引，不再遍历全文件 |
| 多实例 | 中心化 DB，天然支持多副本水平扩展 |

### 2.2 与 SQLite / MySQL 取舍

| 方案 | 优势 | 劣势 | 适配度 |
|---|---|---|---|
| **PostgreSQL** | 约束/事务/JSONB/索引完备；`pg` 纯 JS 免编译；多实例共享；与用户已有服务器一致 | 需网络连通与独立运维；本次连接失败待解决 | **推荐（P1）** |
| **SQLite** | 单文件 + 事务/约束比裸 JSON 强得多；部署简单 | 单写者 + 文件锁；多实例各写各文件、无法中心化；不适合"用户体量上来"+多副本 | 仅适合 P0 单机过渡，非目标形态 |
| **MySQL** | 生态成熟、团队熟悉 | JSONB 与约束表达弱于 PG；复杂审计/事件查询不如 PG 顺手；同样需服务器 | 可用但非首选 |

> 说明（按 §0 原则）：不因"`node:sqlite` 在 Node 22 内置、零依赖"而高看 SQLite；零依赖只是本机便利，不是架构优劣标准。SQLite 落选的真实原因是**单写者 + 无法中心化**，与本机环境无关。

### 2.3 JDBC URL 与 Node.js 的关系（必须向用户澄清）

| 项 | 说明 |
|---|---|
| `jdbc:postgresql://...` | **Java JDBC 规范**的连接串前缀，只有 Java/JDBC Driver 认识。 |
| Node `pg` 驱动 | **不接受 `jdbc:` 前缀**。 |
| 正确形式（对象） | `{ host:'172.17.34.238', port:5432, database:'zhongran_test_db', user:'…', password:'…', connectionTimeoutMillis:30000 }` |
| 正确形式（URL） | `postgresql://<user>:<password>@172.17.34.238:5432/zhongran_test_db`（去掉 `jdbc:`） |
| 高延迟链路 | OpenVPN 握手约 8s → 必须设 `connectionTimeoutMillis:30000`；配 `Pool({max:5~10, idleTimeoutMillis, keepAlive})`。 |

**连接状态（v1.2 实测，全部已验证）**

| 项 | 状态 |
|---|---|
| TCP 5432 可达 | ✅ 已验证（OpenVPN，握手 9~11s；timeout 设 30s 足够） |
| 用户名/密码认证 | ✅ **已通过**：`zhongran_test / zhongran_test`（旧凭据 `zhongran_test_db` 报 28P01，已作废旧用） |
| PG 版本 | ✅ **PostgreSQL 12.12**（x86_64 Linux，GCC 4.8.5） |
| 建表权限（DDL） | ✅ **具备**：`has_database_privilege(CREATE)=true`、`has_schema_privilege(public,CREATE)=true`、`CREATE TEMP TABLE` 实测成功 |
| SSL | ✅ **off**（无需 `sslmode=require`；内网明文链路，凭据仍需密文存储） |
| 库内现有表结构 | ✅ **767 张业务表**（act_/cf_/con_/ms_mc_/ord_/product_/pu_/sa_/qrtz_ 等中燃 ERP 表），505MB，owner 均为 zhongran_test；本文规划的 11 张表**零冲突** |

> 结论：阻塞已解除，迁移可启动。因目标库是**共享业务库而非专用库**，采用独立 schema 隔离（见 §3.0），不碰 `public` 下任何现有表。

---

## 3. 迁移策略（不破坏 46 QA 与现有 API）

### 3.0 Schema 隔离决策（v1.2 新增，基于实测）

目标库 `zhongran_test_db` 是**共享业务库**：public schema 已有 767 张中燃 ERP 表、505MB。为绝不污染现有业务：

| 决策 | 说明 |
|---|---|
| 用独立 schema `km_demo` | 本平台所有表建在 `km_demo.*`，与 `public.*` 完全隔离；连接串加 `options=-csearch_path%3Dkm_demo` 或建表时显式 schema 前缀 |
| 账号沿用 zhongran_test | 该账号对 public 有 CREATE 权限，但**代码层绝不使用 public**；仅用 `km_demo` |
| 只读 public 也不做 | 不查、不改、不删任何现有表；上线前由 DBA 复核权限最小化（可另建专用账号仅授权 km_demo） |
| 建表幂等 | `CREATE SCHEMA IF NOT EXISTS km_demo;` + `CREATE TABLE IF NOT EXISTS km_demo.xxx` |

> 风险提示：当前账号对 public 有 CREATE 权限属"权限过大"，生产应由 DBA 建最小权限专用账号，仅 grant `km_demo` 使用权。本文 P0 用现有账号验证可行性，不改动其权限。

### 3.1 核心思路：store.js 门面 + 可插拔后端

```
services/* 与 routes/*（零改动）
        │ 调用 store.xxx()（契约不变）
        ▼
data/store.js —— 门面/分发：STORE_DRIVER = json | pg
        ├── store-json.js  现有实现原样搬迁
        └── store-pg.js    pg.Pool + SQL
```

**关键约束（实测 QA 机制）**：`test/qa.test.js` 用 `app.inject` 做 HTTP 级断言（46 例 / 152 断言），但其隔离策略是"备份 runtime.json → 删除 → setup() 从 seed 重建 → 结束还原"，且直接引用 `store`/`eventService`。因此：

- ✅ 保留 `json` 驱动，QA 用 `STORE_DRIVER=json` **原样跑，46 条必须全绿**；
- ⚠️ PG 驱动需**另建**同构契约测试（QA 的文件删除隔离手段不适用于 DB）；
- ✅ 对外 HTTP 路径/方法/状态码/`{code,msg,data}` 全部不动 → 前端零改动。

**异步化**：现 store 方法同步（`getMaterialById()` 直接返回对象），PG 查询异步。推荐把 store 方法改 `async`、services 加 `await` —— **内部签名变、HTTP 契约不变、QA 不受影响**。不推荐"内存镜像保同步签名"（牺牲水平扩展一致性）。

### 3.2 数据初始化与迁移

| 步骤 | 做法 |
|---|---|
| 1. 建表 | 幂等迁移脚本 `migrations/001_init.sql`（`CREATE TABLE IF NOT EXISTS`），不引 ORM/迁移框架 |
| 2. 种子导入 | 复用 `seed.json`：points/routes → `map_points`/`map_routes`；materials → `materials`；topics → `topics` |
| 3. 运行时导入 | 一次性脚本映射 `runtime.json` 的 materials/topics/auditLogs/events/config/admin；互动数组拆成 likes/favorites/ratings/comments 明细，`userToken` 先映射为 `guest:<token>` 占位用户 |
| 4. 双写校验（可选） | 过渡期 json 与 pg 双写，对比关键计数，一致后切流 |
| 5. 回退 | `STORE_DRIVER=json` 一键回退，runtime.json 保持最新备份 |

### 3.3 新增表清单（最小可用集）

| 表名 | 关键字段 | 约束 / 索引 |
|---|---|---|
| `users` | `id BIGSERIAL PK`, `username UNIQUE`, `password_hash`, `role`, `status`, `created_at`, `last_login_at` | `UNIQUE(username)`；可选 `UNIQUE(email)`；`idx_users_status` |
| `materials` | `id TEXT PK`, `source_key`, `type`, `title`, `content`, `content_type`, `structured JSONB`, `summary`, `route_code`, `map_region_code`, `status SMALLINT`, `recommend BOOL`, `is_delete BOOL`, `ai_model`, `tags TEXT[]`, `like_count/collect_count/rate_count INT`, `score_sum NUMERIC`, `created_at TZ` | `UNIQUE(source_key)`；`idx_materials_status_recommend`；`idx_materials_created`；`GIN(tags)` |
| `topics` | `id INT PK`, `title`, `type`, `sort`, `enabled`, `description`, `cover`, `source_key` | `idx_topics_type_sort(type,sort)` |
| `favorites` | `id BIGSERIAL PK`, `user_id FK→users`, `material_id FK→materials`, `created_at TZ` | **`UNIQUE(user_id,material_id)`**；`idx_favorites_user` |
| `likes` | `id BIGSERIAL PK`, `user_id FK`, `material_id FK`, `created_at TZ` | **`UNIQUE(user_id,material_id)`**；`idx_likes_material` |
| `ratings` | `id BIGSERIAL PK`, `user_id FK`, `material_id FK`, `score SMALLINT CHECK(1..5)`, `updated_at TZ` | **`UNIQUE(user_id,material_id)`**；`ON CONFLICT DO UPDATE` 覆盖旧值 |
| `comments` | `id TEXT PK`, `user_id FK`, `material_id FK`, `content`, `status`, `hit_word`, `created_at TZ` | `idx_comments_material_status(material_id,status,created_at)`；`idx_comments_user` |
| `audit_logs` | `id BIGSERIAL PK`, `biz_type`, `source_key`, `result`, `reason`, `hit_words`, `actor_id FK`, `created_at TZ`, `prev_hash`, `row_hash` | `idx_audit_created`；`idx_audit_biz`；**触发器禁 UPDATE/DELETE（append-only）** + 哈希链 |
| `events` | `id TEXT PK`, `name`, `ts TZ`, `anon_id`, `session_id`, `source`, `page`, `props JSONB`, `created_at TZ` | `idx_events_ts`；`idx_events_name_ts`；`GIN(props)`；体量上来后按月分区 |
| `app_config` | `key TEXT PK`, `value JSONB`, `updated_at TZ` | — |
| `map_points` / `map_routes` | seed 原样 | `UNIQUE(code)`；可选（继续留 seed.json 亦可） |

> 事务边界建议：`rate()` 的"改评分 + 重算 + 触发淘汰 + 写审计"包一个事务；`comment()` 的"敏感词通过 → 写评论 → 写审核日志"包一个事务。这是 JSON 方案给不了的。

---

## 4. 依赖与风险

| 风险项 | 评估与对策 |
|---|---|
| **依赖与构建成本**（按 §0 仅为实施提示，非选型依据） | `pg@^8` 纯 JS、无原生模块、无 node-gyp、无构建，`npm i pg` 即可；本机已实测安装成功。保持 CommonJS + `node server.js`，不引 ORM。依赖数量不构成否决 PG 的理由。 |
| **凭据安全存储** | 复用 `utils/secretBox.js`（AES-256-GCM，密文 `.secrets/*.enc.json`，0600）：`secretBox.save('pg', connStr)`，读取优先级 `PG_URL` 环境变量 > `secretBox.load('pg')`。**注意**：secretBox 主密钥默认机器绑定，跨机迁移解不开 → 新机器必须显式注入 `KM_MASTER_KEY`。`.gitignore` 已排除 `.secrets/` 与 `.env`。 |
| **连接失败降级** | **不要静默降级**（否则"以为写 PG 其实写本地 JSON"的分裂脑）。推荐 `STORE_DRIVER=pg` 连不上 → fail-fast 启动失败并明确报错；如要求 Demo 不白屏，提供显式 `STORE_DRIVER=json` 离线模式 + 醒目日志。运行中断连：Pool 有限退避重试，写请求返回 5xx 而非落本地。 |
| **OpenVPN 高延迟** | 握手约 8s → `connectionTimeoutMillis=30000`；`Pool({max:5~10})` 避免打满服务端 `max_connections`；`idleTimeoutMillis` 回收；keepAlive。**终局应同机房/内网直连**，OpenVPN 仅作过渡与运维通道。 |
| **性能与计数** | 不要各实例自维护内存计数。用 DB 触发器维护，或取消冗余列改 `COUNT(*)` + 索引（配合物化视图/定时汇总）。 |
| **审计不可篡改边界** | append-only 触发器 + 哈希链能防应用误改，但 **DBA/superuser 仍可改**；合规级需 WORM/独立日志系统/定期外部归档。要说明这是"显著提升"而非"绝对防篡改"。 |
| **QA 回归** | 46 条 QA 的隔离依赖 `runtime.json` 删除重建。**必须保留 json 驱动并让 QA 在 json 模式全绿**；PG 模式另建契约用例。切驱动后先跑 QA(json) + PG 一致性用例，再切流。 |

---

## 5. 分阶段建议

### P0（现在，不动生产流量）

| # | 动作 | 产出 / 验收 |
|---|---|---|
| 1 | 请 DBA 确认/重置 `zhongran_test_db` 凭据，授予 DDL 权限，告知 PG 版本/SSL 要求 | 解除 28P01 阻塞（**最高优先级，未解决则后续全部待验证**） |
| 2 | 不改 services，把 `store.js` 重构成门面，抽出 `store-json.js`（原样搬迁），加 `STORE_DRIVER` 开关 | 可插拔骨架；**QA 46/46 保持全绿** |
| 3 | 用 `secretBox` 存 PG 连接串（去掉 `jdbc:`），设 `connectionTimeoutMillis=30000` | 凭据不落明文；适配 OpenVPN 延迟 |
| 4 | 写 `migrations/001_init.sql`（上述表）+ `seed.json`→PG 导入脚本，在测试库建表导入 | 表结构与种子就绪，PG 模式可跑通 |
| 5 | 写 5~10 条 PG 契约冒烟（点赞幂等、评分覆盖、审计 append-only） | 证明 PG 后端行为等价 |

**P0 验收线**：QA 46/46（json 模式）+ PG 冒烟全绿；生产仍跑 json。

### P1（用户体量上来）

| # | 动作 | 产出 |
|---|---|---|
| 1 | 账号体系落地：`users` + 注册/登录/角色；匿名 `userToken` 迁移为正式 `user_id`（保留 `guest:<token>` 映射过渡） | 真实用户体系 |
| 2 | 切流：`STORE_DRIVER=pg`，双写校验一致后摘掉 json 主写；json 仅作显式离线降级 | PG 成为唯一写源 |
| 3 | 计数改 DB 触发器/物化视图；`events` 按月分区；审计加哈希链 + 定期外部归档 | 性能与合规加固 |
| 4 | 应用多副本部署，连接池上限按 PG `max_connections` 规划（必要时 pgbouncer） | 水平扩展能力 |
| 5 | 应用与 DB 改内网/同机房直连，OpenVPN 退居运维通道 | 消除高延迟链路 |

---

## 待验证清单（不臆断）

1. PG 凭据正确值、DDL 权限、PG 版本、SSL 要求 —— 认证失败，全部无法验证。
2. 目标库 `zhongran_test_db` 是否已有表、是否与本文命名冲突 —— 待 DBA 提供。
3. ~~`pg` 在 Windows 10 + Node 22 下的实际安装~~ —— ✅ 已实测：`pg@8` 安装成功；TCP 链路可达（握手约 8s），凭据认证失败见第 1 项。**本机环境不再列为选型风险**（按 §0 原则）。
4. 用户体量具体量级（DAU、互动 QPS、审计留存年限）—— 影响分区策略与连接池上限，需产品/甲方给出。

---

## 6. P0 实施记录（v1.3，2026-11-27 已完成）

### 6.1 落地清单

| # | 交付物 | 状态 | 说明 |
|---|---|---|---|
| 1 | `demo/backend/package.json` + `pg@8.23.1` | ✅ | 正式依赖（纯 JS，无构建）；临时探测目录已清理 |
| 2 | `tools/set-pg-url.js` + `.secrets/pg.enc.json` | ✅ | 连接串 AES-256-GCM 密文落盘，0600；指纹 `b7588331`；明文不落盘 |
| 3 | `config.js` 无需改动 | ✅ | 连接串由驱动从密文箱/环境变量读取 |
| 4 | `db/migrations/001_init.sql` | ✅ | 13 张表全建在 `km_demo`；append-only 触发器 + 索引 + 约束 |
| 5 | `db/migrations/002_fix_audit_id.sql` | ✅ | `audit_logs.id` BIGSERIAL→TEXT（对齐 `randomId('a')`），幂等 |
| 6 | `db/migrate.js` | ✅ | seed+runtime 全量导入，ON CONFLICT 幂等；事务包裹 |
| 7 | `data/store.js` 门面 + `store-json.js` + `store-pg.js` | ✅ | `STORE_DRIVER=json\|pg` 分发；默认 json 零回归 |
| 8 | 46 条 QA 回归 | ✅ **46/46 全绿** | json 驱动原样搬迁，门面默认 json |
| 9 | PG 契约冒烟 | ✅ **15/15 全绿** | 驱动全方法读写 + append-only + 事件/审计 |

### 6.2 实测数据

| 项 | 结果 |
|---|---|
| 连接 | ✅ `zhongran_test@zhongran_test_db`，握手 9~11s，timeout 30s 足够 |
| 版本 / SSL | PostgreSQL 12.12 / ssl=off |
| DDL 权限 | ✅ dbcreate + schemacreate + CREATE TEMP TABLE 均通过 |
| schema 隔离 | ✅ `km_demo` 13 张表；`public` 仍为 767 张，**零改动** |
| 导入行数 | materials 7 / topics 4 / audit_logs 1 / events 10 / map_points 10 / map_routes 1 / admin 1 / app_config 1 |
| append-only | ✅ UPDATE / DELETE 审计日志均被引擎拒绝 |
| 唯一约束 | ✅ 重复 `likes(user,material)` 被 `ON CONFLICT` 幂等吸收 |
| 服务可用性 | ✅ 默认 json 模式首页 HTTP 200，46 QA 全绿 |

### 6.3 切流方式（P1）

```bash
# 当前：默认 json（生产演示不变）
node demo/backend/server.js

# 切 PG：
set STORE_DRIVER=pg
# 连接串从 .secrets/pg.enc.json 读取；如需覆盖：set PG_URL=postgresql://...
node demo/backend/server.js
```

**切流前置条件**（P1 执行，P0 未做）：
1. `services/*` 与部分 `routes/*` 的 store 调用补 `await`（PG 驱动为 async；json 驱动同步方法 `await` 兼容）。
2. 匿名 `userToken` → `guest:<token>` 正式用户映射（互动明细表已按此写入）。
3. DBA 建最小权限专用账号，仅授权 `km_demo`（当前账号对 public 有 CREATE，权限过大）。
4. 双写校验一致后摘 json 主写；`events` 按月分区；审计哈希链 + 外部归档。

### 6.4 未做（明确边界，避免过度承诺）

- ❌ 未把生产流量切到 PG（按 P0 定义，生产仍跑 json，46 QA 作安全网）。
- ❌ 未做 services/routes 的 async 适配（属 P1 切流工作）。
- ❌ 未改数据库账号权限（属 DBA 职责，仅建议）。
- ❌ 未引入 ORM / 迁移框架（保持 CommonJS + 裸 SQL，零构建）。

---

## 7. 生产切流完成（v1.4，2026-11-27）

> 用户指令「现在就切到 PG 模式」，本节覆盖 §6.4 中"未切流"的旧表述。

### 7.1 切流方案：内存镜像 + 异步写穿（替代全链路 async 化）
| 决策点 | 结论 |
|---|---|
| 为何不全链路 async 化 | 54 处 service/route 同步调用 store，全部改 `await` 牵动面大、回归风险高；QA 49 条依赖同步契约 |
| 采用方案 | 新增 `data/store-pg-mirror.js`：启动时 await PG 全量装载到内存镜像；对外暴露与 json 驱动**完全一致的同步 API**；写操作同步更内存 + 异步串行写穿 PG |
| 权威源 | PG（`km_demo`）。重启重新从 PG 装载；写穿失败记录错误日志（不静默），可重试/重启恢复 |
| 一致性 | 写穿队列串行化，避免并发覆盖；进程内读己之写（先更内存） |
| 回退 | `STORE_DRIVER=json` 一键回退本地文件模式（`start.bat json`） |

### 7.2 实测验证
| 项 | 结果 |
|---|---|
| 启动 | `[store] driver=pg` → `[store-pg-mirror] loaded materials=9 topics=4 events=25` → server ready |
| QA 回归 | 49/49 全绿（json 模式，业务契约零改动） |
| 缓存命中 | 「霍去病」「霍将军」「介绍下霍去病」三种表述全部 `fromPool:true`，零 LLM |
| 写穿落库 | 新生成「张骞出使西域」4s 后查 `km_demo.materials` 命中，含 `cache_keys` 与 `ai_model` |
| 中文备注 | `v_schema_comment_audit` 缺备注对象 0（13 表 91+1 列全有备注） |
| 首页 | HTTP 200 |
| public 隔离 | 767 张现有业务表零改动 |

### 7.3 启动方式
- `demo/backend/start.bat`：默认 PG 模式；`start.bat json` 切本地文件模式。
- 手动：`set STORE_DRIVER=pg && node server.js`（Windows）/ `STORE_DRIVER=pg node server.js`（bash）。

### 7.4 仍属 P1（体量上来再做，非本期阻塞）
- services/routes 全链路 async 化（目前用镜像层规避，单进程 Demo 足够；多实例写穿需改真 async）。
- DBA 建最小权限账号仅授权 `km_demo`（当前账号对 public 有 CREATE）。
- `events` 按月分区；审计哈希链 + 外部归档。
