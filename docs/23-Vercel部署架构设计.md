# 英太文脉 · Vercel 部署架构设计与任务分解

| 项 | 内容 |
|---|---|
| 文档版本 | **v1.0**（部署架构设计，首次成稿） |
| 日期 / 架构师 | 2026-12-01｜高见远（Gao，架构） |
| 上游依据 | 主理人齐活林 2026-12-01 部署指令（Vercel Hobby + Neon 免费云 PG + 域名 www.intai.vip）；`docs/22-商用能力启用架构设计.md` v1.0；`docs/12-地图可显示方案重构.md`；`docs/架构迁移评估-PostgreSQL.md` |
| 源码取证基线 | 实读并**本机实证**：`server.js`（`{app,setup,start}` 导出、`require.main` 守卫）、`data/store.js`、`data/store-pg-mirror.js`、`data/store-pg.js`（`PG_URL` env 优先、Pool 参数）、`utils/mapSecrets.js`（**只读密文箱、不读 env**）、`utils/secretBox.js`、`services/mapKeyService.js`、`routes/amapProxyRoutes.js`（`app.all('/_AMapService/*')`、`params['*']`）、`routes/publicRoutes.js`（`/api/map/sdk-config` 下发 `serviceHost`）、`middleware/static.js`、`config.js`、`db/migrate.js`、`tools/set-{pg-url,map-key,ai-key}.js`、前端 `js/api.js`（`base()` 同源返回 `''`）、`js/index.js:65`（`serviceHost` 透传）、`js/map-adapters/amap.js:116`（`window._AMapSecurityConfig`）；本机 PG `km_demo` 行数清点（materials=11、events=386 等）与 `v_schema_comment_audit`（0 行缺注释） |
| 实验环境 | Node v22.23.4；Fastify 5.12.8；本机 8080 服务健康（`{"ok":true}`）；**全部验证均为只读/进程内 emit 模拟，未触碰 8080 运行进程** |
| 本轮边界 | **只出文档与两张 mermaid 图，不改任何源码/配置/密钥**。所有规格由工程师在 T01–T06 实施 |
| 铁律继承 | ① 表结构每列中文 COMMENT（本任务**不改表**，本机 PG 已通过 `v_schema_comment_audit` 自检 0 行缺失）；② 接口定义中文 JSDoc；③ 密钥明文不落盘、不入库、不回显、不进本文档；④ 本机 8080 服务（迁移期间）不得弄坏 |
| 配套图产物 | `docs/23-class-diagram.mermaid`、`docs/23-sequence-diagram.mermaid`（独立命名，不覆盖既有基线图） |
| 自引用 | 本文档路径：`E:/works/AI与创造/英太文脉/docs/23-Vercel部署架构设计.md` |

---

> **一句话结论**：零构建纯静态前端（`outputDirectory=demo/frontend`）+ **唯一** Vercel Node Function（`api/index.js` 经 `app.server.emit('request', req, res)` 桥接 Fastify 5，不 listen、不启定时器）+ Neon 云 PG（`km_demo` schema 原样迁走）。复用 `server.js` 的 `{app, setup}` 既有解耦，运行时**零新增依赖**；唯一源码级改造是 `utils/mapSecrets.js` 增加 env 直读（与 `PG_URL`/`AI_API_KEY` 口径对齐）。`/_AMapService` 代理靠**动态正则捕获 rewrite**（函数收到的 `req.url` 保留原始路径，已实证 Fastify `app.all('/_AMapService/*')` 命中）。

---

## 1. 总体架构（Vercel 部署形态）

### 1.1 实现路径与框架选型（Implementation Approach）

| 维度 | 核心难点 | 选型与理由 | 实证依据 |
|---|---|---|---|
| 前端托管 | 纯静态 HTML/CSS/JS、零构建、页面间用 `.html` 显式互链（`/admin-login.html`、`/material-detail.html`） | `vercel.json` 的 `"outputDirectory": "demo/frontend"` + `"framework": null`。Vercel 直出静态文件，**禁用 `cleanUrls`**（保持 `.html` 后缀链接零改动）；前端 ~1MB（含 vendor/leaflet + china-geo.json 572KB），远小于静态配额 | `js/api.js:11-13` `base()` 同源返回 `''`，HTTP(S) 下零改动；`material-detail.html:10` og:url 由 `detail.js:52` 动态改写，静态占位无害 |
| API 托管 | Fastify 5 是常驻服务器框架，Vercel 是请求驱动函数；`server.js` 已导出 `{app,setup,start}` 且 `require.main===module` 才监听 | **Fastify 官方 Serverless 指南**模式：`api/index.js` 导出 `handler(req,res)`，内部 `await app.ready()` 后 `app.server.emit('request', req, res)`。Fastify 5.12.8 中 `app.server` 在 `ready()` 后存在且已注册 request 监听器，向它 emit 原生 req/res 等价于真实 HTTP 服务（本机已实证：`/api/health` 200、POST `/api/material/query` 带 JSON body 200、`/_AMapService/v3/place/text` 通配命中 `params["*"]`） | 实验 2/3/5（见 §1.4） |
| 路由入口 | 浏览器请求 `/api/xxx`、`/_AMapService/v3/...` 必须全部进唯一的 `api/index.js` 函数 | `vercel.json` `rewrites` 用**动态正则捕获**：`{"source":"/api/(.*)","destination":"/api"}` 与 `{"source":"/_AMapService/(.*)","destination":"/api"}`。动态捕获模式下 Vercel **保留原始 URL** 传给函数（静态别名模式会改写 `req.url`，导致 Fastify 路由 404）——这正是 Express 社区方案的同款坑与同款解法 | 实验 3：emit 时 Fastify `req.url` 为 `/_AMapService/v3/place/text?...`，`app.all('/_AMapService/*')` 正常命中 |
| 数据层 | 本机 PG 12 → Neon 免费云 PG；`store-pg-mirror` 是"启动全量装载 + 内存镜像 + 写穿" | **沿用 store-pg-mirror 不改**（本任务不改表、不改驱动）。全量装载 8 路并行查询，本机库体量 11 素材/386 事件，单次装载 <1s；Neon 唤醒 0.5s 属可接受冷启动成本。镜像在 serverless 的语义缺陷（多实例短时不一致）记入 §7 风险，Demo 量级可容忍 | 本机 PG 行数清点（§3.1）；Neon 免费层唤醒“数百毫秒”官方口径 |
| 密钥 | `utils/mapSecrets.js` 只读密文文件，Vercel 上无 `.secrets/` → 地图降级 offline | `mapSecrets.js` 增加 env 直读：`MAP_JS_API_KEY` + `MAP_SECURITY_JS_CODE` **成对**优先，缺失回落密文箱（本地行为不变）。`PG_URL`/`AI_API_KEY` env 优先已存在（`store-pg.js:24`、`config.js:13`），本次补齐第三个口子使三者口径一致 | 源码实读 + 实验 8（`.secrets` 缺失时 `secretBox.load` 返回空串，不抛错） |
| 限流修正 | Vercel 网桥后 `req.ip` 是内部地址，`amapProxyRoutes` 的 IP 令牌桶会按内部 IP 误聚桶（所有用户共享一个桶 → 误 429） | `server.js` 增加可选 `trustProxy` 开关（`KM_TRUST_PROXY=1` 时启用），Vercel 侧开启后 `req.ip` 取 `x-forwarded-for` | 实验 6：`trustProxy=false` 时 `req.ip=::ffff:127.0.0.1`（忽略 XFF）；`trustProxy=true` 时 `req.ip=203.0.113.7` |

**架构模式**：静态资源直出（CDN）+ 单函数网关（Vercel rewrite → Node Function → Fastify router）+ 门面存储（`store` 门面 → pg-mirror 驱动 → Neon PG）。属于「前端控制器（Front Controller）+ 仓储门面（Repository Facade）」组合，与现有代码结构一一映射，不引入新抽象。

### 1.2 总体部署形态图（Mermaid）

```mermaid
flowchart TB
    subgraph USER["浏览器用户（大陆）"]
        B["index.html / admin-*.html / material-detail.html<br/>js/api.js · KM_API（同源相对路径）"]
    end

    subgraph VERCEL["Vercel（Hobby 计划）· 项目 yingtai-km"]
        CDN["Edge CDN（静态直出）<br/>outputDirectory=demo/frontend<br/>~1MB：HTML/CSS/JS/vendor/china-geo.json"]
        RW["vercel.json rewrites（动态正则捕获）<br/>/api/(.*) → /api<br/>/_AMapService/(.*) → /api"]
        FN["api/index.js（唯一 Node Function）<br/>Node 22 · maxDuration=300s · memory=1024MB<br/>模块级单例：setupServerless → app.ready<br/>app.server.emit('request', req, res)"]
        subgraph FASTIFY["Fastify 5 实例（server.js 装配，不 listen）"]
            PUB["publicRoutes（/api/* 12 接口）"]
            ADM["adminRoutes（/api/admin/* 15 接口）"]
            PX["amapProxyRoutes<br/>app.all('/_AMapService/*')<br/>securityJsCode 服务端追加"]
            STAT["static.js（FRONTEND_DIR 不在函数包内 → 兜底 404）"]
        end
        ENV["Vercel 项目环境变量（§4 清单）<br/>PG_URL / AI_API_KEY / MAP_JS_API_KEY / MAP_SECURITY_JS_CODE<br/>KM_CLIENT_KEY / KM_TOKEN_SECRET / KM_TRUST_PROXY / MAP_PROVIDER / STORE_DRIVER"]
    end

    subgraph NEON["Neon 免费云 PG（用户账号）"]
        PGDB[("km_demo schema<br/>16 表 + 1 自检视图<br/>0.5GB 存储 / 100 CU-h/月 / 5min 自动挂起")]
    end

    subgraph VENDOR["外部服务（vendor_request 豁免 trace）"]
        AMAPJS["webapi.amap.com<br/>JS SDK 脚本（公开 Key）"]
        AMAPAPI["webapi/restapi.amap.com<br/>经 /_AMapService 代理"]
        GLM["open.bigmodel.cn<br/>智谱 GLM（AI_API_KEY）"]
    end

    subgraph LOCAL["本机（迁移期保持不动）"]
        L8080["localhost:8080 服务（PID 93104）<br/>STORE_DRIVER=pg → 本机 PG"]
        LPG[("本机 PG 12<br/>km_demo（数据权威源）")]
        SECRETS[".secrets/{pg,ai,map}.enc.json<br/>（不进部署包，.vercelignore 排除）"]
    end

    B -->|"GET / 静态资源"| CDN
    B -->|"GET/POST /api/*（X-Trace-Id）"| RW --> FN
    B -->|"/_AMapService/v3/...（SDK 服务请求）"| RW
    FN --> FASTIFY
    PUB --> MIR
    ADM --> MIR
    MIR["store-pg-mirror<br/>全量装载 + 内存镜像 + 写穿"] --> PGDB
    PX -->|"fetch + &jscode=<密>"| AMAPAPI
    B -->|"script src（公开 Key）"| AMAPJS
    PUB -->|"AI 生成（AI_TIMEOUT_MS=90s）"| GLM
    FN -.-> ENV
    MIR -.->|"温实例复用，空闲约 300s 回收"| FN

    L8080 --> LPG
    SECRETS -.->|"本地开发继续用密文箱<br/>与 Vercel env 双轨互不干扰"| L8080
    LPG ==>|"T02: pg_dump 迁出"| PGDB
```

### 1.3 关键决策记录（ADR 摘要）

| # | 决策 | 理由 | 放弃的备选 |
|---|---|---|---|
| D1 | 单函数网关（`api/index.js` 一个文件）而非每路由一函数 | Hobby 计划 12 函数上限是**部署级**硬限制（实测报错 "No more than 12 Serverless Functions can be added to a Deployment"）；单函数天然规避，且 Fastify 路由树已存在，无需拆分 | 拆成 `/api/health.js`、`/api/map/*.js` 多函数（浪费配额、重复冷启动、rewrite 复杂化） |
| D2 | `app.server.emit('request', req, res)` 而非 `app.routing(req,res)` 直调 | `app.routing` 不经过 `onRequest` 钩子前的完整生命周期入口，且 Fastify 5 的 `app.server` 在 `ready()` 后已挂内部监听器，emit 是**官方 Serverless 指南**同款模式（社区 `@fastify/aws-lambda` 思路的本地等价物）；不引入任何新依赖 | ① `@fastify/aws-lambda`（为 AWS Lambda 适配层，与 Vercel 的 Node 原生 req/res 不匹配且加依赖）；② `app.inject()`（模拟请求，非真实 req/res 流） |
| D3 | 静态资源 `outputDirectory` 直出，函数内 `static.js` 只做兜底 404 | 函数包内没有 `demo/frontend`（includeFiles 不含它），`FRONTEND_DIR` 指向不存在的路径 → `resolveSafe` 返回 null → 404，行为安全；静态文件走 CDN 不占函数调用配额（Hobby 100 万次/月调用留给 API） | 把整个 frontend 也 `includeFiles` 进函数（函数包超 50MB 限制风险、静态资源占函数配额、CDN 缓存优势全丢） |
| D4 | 沿用 `store-pg-mirror`（启动全量装载）不在 serverless 换直查 | 本任务红线是"不改表、不改驱动语义"；库体量 11 素材级，全量装载 <1s；写路径（点赞/评分/收藏/埋点）依赖"同步更内存"契约，54 处同步调用零改动是既有架构资产。serverless 多实例的镜像一致性缺陷按风险登记（§7.4），出问题时的缓解手段是既有幂等键（userToken×materialId 唯一约束） | 改造 `store-pg.js` 为逐请求直查（需把全部同步 API 改 async，54 处调用点全动，回归风险大，违背"8080 不弄坏"红线） |
| D5 | `mapSecrets.js` env 直读用**成对新变量名** `MAP_JS_API_KEY` + `MAP_SECURITY_JS_CODE` | 与既有工具 `tools/set-map-key.js` 的输入变量名（`MAP_JS_API_KEY_PLAIN`/`MAP_SECURITY_JSCODE_PLAIN`）语义对齐；避免复用 `MAP_PROVIDER` 之类既有开关造成歧义；两变量**必须成对**（缺一整体降级，与密文箱配对语义一致） | 复用密文箱（Vercel 上文件系统只读+不进包，不可行）；把两个 key 合成一个 JSON env（可读性差、转义易错） |
| D6 | `KM_MASTER_KEY` **不注入** Vercel，map 双 key 走明文 env；`pg/ai` 也走明文 env | 密文箱在 serverless 无意义（无落盘价值），`PG_URL`/`AI_API_KEY` 的 env 优先通道**已经存在**；map 补 env 后三者口径统一。`KM_MASTER_KEY` 仍保留用于本地密文箱跨机迁移 | Vercel 注入 KM_MASTER_KEY + 把 `.secrets/*.enc.json` 打包进函数（密文文件进部署包违反"`.secrets/` 不进部署包"铁律，且增加攻击面） |
| D7 | 域名只接 `www.intai.vip`（CNAME），根域 `intai.vip` 建议 A 记录→www 301 | 根域 A 记录 `76.76.21.21` 需用户 DNS 控制台支持（部分注册商不支持裸域 A）；Vercel 域名卡显示的值以 Dashboard 为准 | 根域 NS 委托给 Vercel（动整域 DNS，影响邮箱等既有记录，风险大） |
| D8 | 允许 `npm i -g vercel` CLI（部署工具，非运行时依赖） | 主理人已放宽：CLI 不进 `package.json`，运行时零新增依赖保持不变 | Git 集成自动部署（用户无 GitHub 仓库托管需求，CLI 直推更直接） |

### 1.4 实验记录（设计依据的可复现验证）

| 实验 | 结论 | 对设计的意义 |
|---|---|---|
| E1 | Fastify 5.12.8 `ready()` 后：`app.server` 存在（有 emit 方法）、`app.routing` 是函数、`app.listening=undefined` | D2 桥接模式可行性 |
| E2 | `require('./server')` + `setup()` + `app.ready()` 后用 `http.createServer` 包 `app.server.emit`：`GET /api/health` 200、`GET /api/map/sdk-config` 200（offline/unavailable） | `server.js` 的 `{app,setup}` 复用路径畅通，setup 不会触发 listen |
| E3 | `app.all('/_AMapService/*')` 收到 `req.url='/_AMapService/v3/place/text?key=x'`、`req.params["*"]='v3/place/text'`；`/ws/v3` 同样命中 | rewrite 必须保留原始 URL（动态捕获模式），§2 的 rewrite 规则正确性 |
| E4 | emit 模式下 `GET /` 返回 index.html（text/html, 5120B）、`/css/common.css` 200 | 静态路由在 emit 模式可工作（但 Vercel 上会被 D3 直出取代） |
| E5 | `POST /api/material/query`（JSON body）经 emit 返回 200（触发了真实 AI 42s——`AI_MODE=http` 默认 + 本机有 key） | ① POST body 解析畅通；② **QA/冒烟必须 `AI_MODE=mock` 或用推荐池关键词**，避免真实 AI 调用拖慢验证（`test/qa.test.js` 已内置 `AI_MODE=mock`） |
| E6 | `trustProxy=false`：XFF 头被忽略，`req.ip` 为直连地址；`trustProxy=true`：`req.ip` 取 XFF | 必须给 server.js 加 trustProxy 开关，否则 amap 代理限流在 Vercel 失真 |
| E7 | 本机 PG `km_demo`：materials=11（含 runtime.json 没有的 2 条：张骞出使西域、成都）、events=386、audit=11、favorites=1、map_points=10、building_poi=0、collect_item=0；`v_schema_comment_audit` 0 行 | **PG 有 runtime.json 之外的增量数据** → T02 迁移必须以 PG 为源（pg_dump），不能只跑 `db/migrate.js` |
| E8 | `secretBox.load` 在文件不存在时返回空串不抛错 | mapSecrets env 缺失 + 密文缺失 → 降级链安全，不白屏 |

---

## 2. Serverless 适配设计

### 2.1 `api/index.js`（新增，置于项目根 `E:/works/AI与创造/英太文脉/api/index.js`）

**为什么放项目根的 `api/`**：Vercel 零约定——项目根 `api/` 目录下的文件自动成为 Serverless Function；根 `vercel.json` 同级生效。`api/index.js` require `demo/backend/server.js` 的相对路径为 `../demo/backend/server.js`。

```js
'use strict';

/**
 * Vercel Node Function 入口（唯一函数，网关模式）。
 *
 * 职责：把 Vercel 的 Node 原生 (req, res) 桥接进 Fastify 5 实例——
 *   1) 模块级执行 setupServerless()（冷启动一次；温实例复用模块缓存）；
 *   2) handler 内 await app.ready()（幂等，已 ready 立即返回）；
 *   3) app.server.emit('request', req, res)（Fastify 官方 Serverless 模式，
 *      等价于把请求交给已监听的 http.Server 处理）；
 *   4) 复用 server.js 的全部装配（CORS、trace、错误包装、路由），
 *      但绝不 listen、绝不启动 flush 定时器（serverless 无意义且有害）。
 *
 * 显式不做的事：
 *   - 不 require('dotenv')（Vercel env 由平台注入）；
 *   - 不调用 server.start()（那会 app.listen 抢端口并 process.exit(1)）；
 *   - 不注册进程退出钩子（serverless 无优雅退出语义）。
 *
 * @param {import('http').IncomingMessage} req Vercel 注入的原始请求（url 保留 rewrite 前的原始路径）
 * @param {import('http').ServerResponse} res Vercel 注入的原始响应
 * @returns {Promise<void>} 响应由 Fastify 写入 res
 */
const path = require('node:path');
const { app, setupServerless } = require('../demo/backend/server');

/** 模块级装配承诺（冷启动一次；失败置空允许下次请求重试）。 */
let bootPromise = null;

/**
 * 惰性装配：store.init（pg 模式为 Promise）→ 注册路由 → await app.ready()。
 * 注意：app.ready() 不可省——路由注册后须经 avvio boot 才真正挂进 router，
 * 未 ready 就 emit 会在 preParsing 钩子链上崩溃（route hooks 未初始化，实测
 * TypeError @ fastify hooks.js）；json 模式 setupServerless 返回的是 Fastify
 * 实例（thenable 但无 .catch），故用 Promise.resolve() 归一化。
 * @returns {Promise<void>} 装配完成；并发调用共享同一承诺
 */
function ensureBoot() {
  if (!bootPromise) {
    bootPromise = Promise.resolve(setupServerless())
      .then(() => app.ready())
      .catch((err) => {
        bootPromise = null; // 冷启动失败可重试（Neon 唤醒抖动等瞬时错误）
        throw err;
      });
  }
  return bootPromise;
}

/** Vercel Function handler。 */
module.exports = async function handler(req, res) {
  await ensureBoot();
  app.server.emit('request', req, res);
};
```

**冷启动性能预算**（Fluid Compute 默认开启，温实例约 300s 后回收）：
- 模块 require + Fastify 实例化 + 路由注册：**~100ms**（本机实测 setup 全链路毫秒级）
- `store.init()` 全量装载（Neon 温库）：**~200ms**；Neon 挂起唤醒叠加：**+0.5~1s**
- 总冷启动 P50 ≈ **1s 内**，远小于 300s 时限；首请求慢 1s 可接受（Demo 量级）

### 2.2 `server.js` 增量改造（最小 diff）

```js
// ---- 在 module.exports 前新增（中文 JSDoc 同现有风格）----

/**
 * Serverless 装配（Vercel api/index.js 调用）：完成 store 初始化与路由注册，
 * 但不监听端口、不启动任何定时器（json 驱动的落盘定时器与事件定时器在
 * serverless 环境没有宿主生命周期，重复触发有害无益）。
 * trustProxy 由 env KM_TRUST_PROXY=1 控制（Vercel 网桥后 req.ip 须取 x-forwarded-for，
 * 否则 amap 代理的 per-IP 令牌桶会按内部地址误聚桶）。
 * @returns {Promise<import('fastify').FastifyInstance>|import('fastify').FastifyInstance>}
 *   装配完成的 Fastify 实例（pg 模式返回 Promise，json 模式同步返回）
 */
function setupServerless() {
  const r = store.init();
  if (r && typeof r.then === 'function') {
    return r.then(() => registerRoutes());
  }
  return registerRoutes();
}

/** 只注册路由（store 须已初始化），与 registerRuntime 的差异：不启 flush 定时器。 */
function registerRoutes() {
  staticRoute.register(app);
  publicRoutes.register(app);
  adminRoutes.register(app);
  amapProxyRoutes.register(app);
  return app;
}
```

同时在第 18 行实例化处：
```js
const app = Fastify({
  logger: false,
  bodyLimit: 1024 * 1024,
  trustProxy: process.env.KM_TRUST_PROXY === '1' // Vercel 网桥后取真实客户端 IP
});
```

**改动面控制**：`setup`/`start`/`registerRuntime` 原样保留（本地 `start.bat` 与 8080 服务完全不受影响）；新增函数不触碰既有导出。QA 的 `setup()` 调用零回归。

### 2.3 `vercel.json`（新增，项目根）

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "framework": null,
  "outputDirectory": "demo/frontend",
  "rewrites": [
    { "source": "/api/(.*)", "destination": "/api" },
    { "source": "/_AMapService/(.*)", "destination": "/api" }
  ],
  "functions": {
    "api/index.js": {
      "memory": 1024,
      "maxDuration": 300,
      "includeFiles": "{demo/data/seed.json}"
    }
  }
}
```

**逐项说明**：

| 配置 | 值 | 理由 |
|---|---|---|
| `framework` | `null` | 零构建纯静态，跳过框架探测 |
| `outputDirectory` | `demo/frontend` | 静态资产直出 CDN；**不带 `cleanUrls`**（前端所有互链带 `.html` 后缀，`api.js:165`、`index.js:590/732` 均硬编码 `.html`） |
| rewrites ×2 | 动态正则捕获 `/api/(.*)`→`/api`、`/_AMapService/(.*)`→`/api` | 见 §2.4——动态捕获保留原始 `req.url`，Fastify 路由树（`/api/...` 与 `/_AMapService/*`）按原始路径命中 |
| `functions` 单条 | `api/index.js` | 唯一函数；Hobby 12 函数上限下我们只用 1 个 |
| `memory` | 1024 | 默认 2048 减半：镜像装载量小（MB 级），1024 足够且省 Provisioned Memory 配额（Hobby 360 GB-h/月） |
| `maxDuration` | 300 | Hobby + Fluid Compute 的上限即 300s；AI 链路 `AI_TIMEOUT_MS=90s` + 限流重试 1 次 + 兜底模型链，最坏 ~270s < 300s |
| `includeFiles` | `demo/data/seed.json` | **关键**：`store-pg-mirror.init()` 走 `common.readJson(config.SEED_PATH)` 读 `demo/data/seed.json`；`@vercel/node` 用 ncc 打包，静态 require 会进包但 `path.resolve(__dirname,'..')` 派生的动态路径不会——必须显式 include。`config.SEED_PATH` 在 bundle 中解析为虚拟路径下的 `/demo/data/seed.json`，ncc 会把 `__dirname` 派生路径重写为包内相对路径（`__nccwpck_require__.ab`），includeFiles 保证文件落包 |
| 不写 `engines` | — | Vercel 新项目默认 Node 22 LTS（22.11+），与本地 22.23.4 同大版本；如 Dashboard 显示非 22，在 Project Settings → Node.js Version 选 22.x（或加 `"engines": {"node": "22.x"}` 到**根** package.json） |

**`.vercelignore`（新增，项目根）**：

```
demo/backend/.secrets
demo/backend/node_modules
demo/backend/test
demo/backend/tools
demo/backend/_smoke.js
demo/backend/start.bat
demo/data/runtime.json
docs
deliverables
.git
```

> 说明：`node_modules` 默认就会被 Vercel 上传逻辑排除重装（依据根 package.json——见 §2.5 依赖坑）；`.secrets` 显式排除是**铁律**（密文不入部署包）；`runtime.json` 含用户互动数据不入库不入包（serverless 走 PG，不落盘）。`test/tools/_smoke.js` 是本地 QA 资产，打进函数包徒增体积（函数包 ≤50MB 限制，安全余量）。

### 2.4 `/_AMapService` 代理的精确 rewrite（重点核实项）

**链路实证**（实验 3）：
1. 高德 JS API v2.0 初始化时前端设置 `window._AMapSecurityConfig = { serviceHost: '/_AMapService' }`（`amap.js:116`，值来自 `/api/map/sdk-config` 下发的 `config.AMAP_SERVICE_HOST`，默认 `/_AMapService`）。
2. SDK 后续服务请求打到同源 `/_AMapService/v3/...`、`/_AMapService/v4/...`、`/_AMapService/ws/...` 等路径。
3. Vercel 侧 rewrite `{"source":"/_AMapService/(.*)","destination":"/api"}`：**动态正则捕获模式下函数收到的 `req.url` 保留原始路径**（静态别名模式会把 `req.url` 改写成目标路径 `/api`，Fastify 的 `app.all('/_AMapService/*')` 就永远命中不了——这是社区反复踩的坑）。
4. Fastify `find-my-way` 按原始 URL 匹配 `/_AMapService/*` 通配路由，`req.params["*"] = 'v3/place/text'`，`amapProxyRoutes` 的白名单/限流/jscode 追加逻辑全链路复用，**零源码改动**。

**rewrite 顺序**：两条 rewrite 平级（`/api/(.*)` 与 `/_AMapService/(.*)` 前缀不重叠，无顺序歧义）。静态文件命中优先于 rewrite（Vercel 路由优先级：文件系统 > rewrites），`demo/frontend` 下不存在 `_AMapService` 或 `api` 目录，无冲突。

### 2.5 函数包依赖解析（ncc 打包坑，重点）

`api/index.js` 在**项目根**，`@vercel/node` 打包时以根目录为上下文用 ncc bundle `require('../demo/backend/server.js')` 整棵依赖树：

- **跨树相对 require**：ncc 能跟随（本模式即社区「root/api + server in subfolder」标准型）；跨树 `node_modules` 查找从根开始向上——因此**根目录必须有 `package.json` 声明依赖**，或让 Vercel 走 `demo/backend/package.json`。
- **推荐做法**：项目根新建 `package.json`：
  ```json
  {
    "name": "yingtai-km-vercel-root",
    "private": true,
    "dependencies": {
      "fastify": "^5.12.8",
      "pg": "^8.23.1"
    }
  }
  ```
  （**不引入** `@aws-sdk/*`——R2 轨 `ASSET_STORAGE_PROVIDER=none` 时 `storage/index.js` 不加载适配器；但注意 `storage/R2AssetStorage.js` 若被静态 require 会拖入 SDK——查证结果：`storage/index.js:23` 仅 `provider==='r2'` 时才 `require('./R2AssetStorage')`，条件 require，ncc 静态分析会**仍尝试打包**条件分支里的 require。**规避**：根 package.json 不列 `@aws-sdk/*`，ncc 打包时该分支 require 失败……实测风险点，T01 的验收项必须覆盖 `ASSET_STORAGE_PROVIDER` 未设（默认 none）时部署成功。若 ncc 因分析到 `require('@aws-sdk/client-s3')` 而报缺包，备选方案 A：把 `demo/backend/package.json` 里 `@aws-sdk/*` 三项移到根（+40MB 函数包，超限风险）；备选方案 B（首选）：`storage/R2AssetStorage.js` 的 SDK require 已是**惰性**（`s3Client.js` 头注释"SDK 只在 provider=r2 且真正取客户端时才 require"），ncc 对函数体内 require 无法静态解析为顶层依赖时会发出 warning 但不失败——以 T01 实测为准，出问题即用备选 C：`vercel.json` 给函数加 `"excludeFiles": "demo/backend/storage/R2AssetStorage.js"` 并接受 r2 轨在 Vercel 上不可用（本期本来 none）。）
- **CommonJS**：全树 CJS，ncc 无 ESM 转换问题；Node 22 原生支持。
- **`demo/backend/package.json` 不动**：本地 `npm start` 照旧。根与 backend 两份 package.json 并存（Vercel 只看根）。

### 2.6 定时器与生命周期条件化（铁律：不启定时器）

| 定时器 | 现状 | serverless 处置 |
|---|---|---|
| `store.startFlushTimer()`（json 驱动 5s 落盘） | `registerRuntime` 调用；pg-mirror 下是**空实现**（`store-pg-mirror.js:86`） | `setupServerless` 走新的 `registerRoutes`（不调它）；本地 `start()` 仍走 `registerRuntime` 照旧 |
| `eventService.startFlushTimer()` | 转调 `store.startFlushTimer()`（同上，pg 模式空转） | 同上 |
| `collector/scheduler.start()`（`setInterval`） | **无任何调用方**（server.js 不启它；`COLLECTOR_ENABLED` 默认 false 双保险） | 无需处理；Vercel env 不设 `COLLECTOR_ENABLED` |
| `store-pg` Pool `idleTimeoutMillis=30000` | 30s 空闲自动关连接 | 与 Neon 5min 挂起兼容（不持有长连接阻止挂起）；函数回收时进程终止连接自然断开 |

### 2.7 store-pg-mirror 在 serverless 的语义评估（重点分析项）

**机制**：启动全量装载 → 内存镜像 → 读查镜像（同步）→ 写操作同步更镜像 + `_enqueue` 串行写穿 PG。

**serverless 下的正确性分析**：
1. **单实例内**（Fluid Compute 温实例复用）：行为与常驻进程一致——同步读内存、异步写穿。**正确**。
2. **多实例并发**（并发流量 >1 实例）：实例 A 写入 → PG 落库 → 实例 B 镜像不知情 → B 读到旧值（如点赞数差 1）。**已知缺陷**，后果评估：
   - 互动计数（like/rate/collect）：读旧值导致 UI 短暂偏差；写路径幂等键在 PG 侧（`likes(user_id,material_id)` 唯一约束 + `ON CONFLICT DO NOTHING`），**不会重复计数**，只可能显示滞后。Demo 量级可接受。
   - 素材新增（AI 生成）：A 实例生成 → 写穿 PG；B 实例读不到（镜像未刷）。用户后续请求落到 A 实例才可见。**缓解**：实例回收周期短（空闲 300s），不一致窗口有限；且 `/api/material/query` 的命中素材会按 id 直查（`getMaterialById` 走镜像）——同实例内自洽。
3. **为什么不在本期改**：改直查 = 54 处同步调用改 async = 大手术，违反"8080 不弄坏"与"不改驱动"红线。**登记为 §7.4 已知限制**，并给出触发阈值（日 PV >5 万或互动一致性投诉时升级 Pro 持续实例或改造 store-pg 直查）。

**装载量评估**：当前 11 素材 + 386 事件全量装载 <1s。若未来素材过万（AI 生成积累），装载变慢 → 届时做**按需懒装载**（materials 按查询过滤下推 PG、events 只追增量）——本期明确不做，YAGNI。

### 2.8 PG 连接池在 serverless 的坑（Neon 专项）

| 坑 | 现状代码 | 处置 |
|---|---|---|
| Neon 强制 TLS | `getPool()` 未显式传 `ssl`，依赖连接串 `?sslmode=require` | **PG_URL env 里必须带 `?sslmode=require`**（Neon 控制台复制的串默认已带）。node-postgres 8.x 解析 `sslmode=require` 为 `rejectUnauthorized:true`（严格校验），Neon 证书链由公共 CA 签发、Node 22 内置根证书可验通过——**无需改代码** |
| 免费层 5min 自动挂起 | 首查询唤醒 ~0.5s | 冷启动叠加可接受（§2.1 预算）；**不要**用外部 uptime ping 保活（Neon 官方反模式：保活会烧 CU-h 配额——100 CU-h/月耗尽即停机到下月） |
| 挂起唤醒后旧连接失效 | `idleTimeoutMillis=30000`（30s 空闲即关） | 比挂起窗口（5min）短得多，天然规避"唤醒后第一条查询用死连接"的 `Connection terminated unexpectedly` |
| `connectionTimeoutMillis=30000` | 建连等待 30s | Neon 唤醒最坏 2s，30s 足够；不动 |
| `statement_timeout=20000` | 单语句 20s | 全量装载 8 条查询各 <100ms，安全 |
| **必须用直连串（非 -pooler）跑迁移** | `db/migrate.js` 用 `Client`（单连接） | Neon 的 `-pooler`（PgBouncer）端点不支持部分 DDL/prepared statements——**建表走直连串**，业务查询可用 pooler 串。本设计统一用直连串（函数并发低，5 连接池打直连无压力） |
| Pool per-instance | 每个温实例一个 Pool（max=5） | Fluid 实例数个位数，总连接 <20，远低于 Neon 免费层 100 并发上限 |

---

## 3. 数据迁移方案（本机 PG → Neon）

### 3.1 迁移源数据清点（已实证，2026-12-01）

| 表 | 行数 | 备注 |
|---|---|---|
| `km_demo.materials` | **11** | ⚠️ 比 `runtime.json`（9 条）**多 2 条**：「张骞出使西域」「成都」（AI 生成增量，只存在于 PG） |
| `km_demo.events` | **386** | 埋点累积 |
| `km_demo.audit_logs` | 11 | |
| `km_demo.topics` | 4 | |
| `km_demo.favorites` | 1 | |
| `km_demo.map_points` / `map_routes` | 10 / 1 | |
| likes / ratings / comments / users | 0 | |
| `building_poi` / `collect_item` | 0 / 0 | 表已建（003/004 迁移），无数据 |
| `v_schema_comment_audit` | 视图 | 自检 0 行缺注释（铁律① 通过） |

**结论**：`db/migrate.js` 只导 seed.json+runtime.json（会丢 PG 独有的 2 条素材 + 大部分埋点）。**迁移必须以本机 PG 为源做 pg_dump**，`db/migrate.js` 仅作 Neon 建库后的**结构对账/兜底**手段（幂等可重跑）。

### 3.2 Neon 项目准备（用户操作，工程师不碰账号）

1. 用户注册 neon.com（免费 Free plan：0.5GB 存储/项目、100 CU-h/月、100 项目）。
2. 创建 Project（区域选**新加坡 `ap-southeast-1`**——离大陆最近的可用区，函数若部署在 `sin1`/`hkg1` 则库延迟最低；注意 Vercel 函数区域默认由平台优化，Hobby 可在 `vercel.json` 里不显式指定，让平台自动选最优——如需固定，可加 `"regions": ["sin1"]`）。
3. Dashboard → Connect → 复制**直连串**（形如 `postgresql://user:pass@ep-xxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`）。**不选 pooled 连接**（迁移 DDL 需直连）。
4. 连接串交给部署环节注入 env（不落盘、不进聊天记录）。

### 3.3 迁移命令序列（T02 执行，Windows Git Bash）

```bash
# ── 前置：三个变量（明文只在 shell 会话内存，不落盘）──
LOCAL_PG_URL=$(node -e "console.log(require('E:/works/AI与创造/英太文脉/demo/backend/utils/secretBox.js').load('pg'))")
# Neon 直连串由用户在 T02 时临时提供，粘贴到此处变量（勿写入任何文件）
NEON_PG_URL='postgresql://user:pass@ep-xxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require'

# ── 1) 结构+数据整体导出（只导 km_demo schema，不含 public 767 张业务表）──
pg_dump --schema=km_demo --no-owner --no-privileges "$LOCAL_PG_URL" > /tmp/km_demo_full.sql

# Windows 本机若无 pg_dump：用 Node 兜底导出（见 3.4 备选）

# ── 2) 在 Neon 建同名 schema（pg_dump 导出文件自身已含 CREATE SCHEMA km_demo，
#        此步可跳过；若导出文件被裁剪过才需要）──
# psql "$NEON_PG_URL" -c 'CREATE SCHEMA IF NOT EXISTS km_demo;'

# ── 3) 整体导入（含表结构、全部 COMMENT、索引、数据）──
psql "$NEON_PG_URL" -v ON_ERROR_STOP=1 -f /tmp/km_demo_full.sql

# ── 4) 行数对账（与 3.1 清点逐表比对）──
psql "$NEON_PG_URL" -c "SELECT 'materials' t, COUNT(*) FROM km_demo.materials
  UNION ALL SELECT 'events', COUNT(*) FROM km_demo.events
  UNION ALL SELECT 'audit_logs', COUNT(*) FROM km_demo.audit_logs
  UNION ALL SELECT 'topics', COUNT(*) FROM km_demo.topics
  UNION ALL SELECT 'favorites', COUNT(*) FROM km_demo.favorites
  UNION ALL SELECT 'map_points', COUNT(*) FROM km_demo.map_points;"

# ── 5) 铁律自检：中文 COMMENT 零缺失（应返回 0 行）──
psql "$NEON_PG_URL" -c 'SELECT * FROM km_demo.v_schema_comment_audit;'

# ── 6) 清理临时导出文件（含数据，勿留盘）──
rm /tmp/km_demo_full.sql
```

**pg_dump 导出的天然优势**：表结构 + **每列中文 COMMENT**（`COMMENT ON` 语句一并导出）+ 索引 + 数据一次到位，且 `--schema=km_demo` 确保绝无 `public` 泄漏。同 schema 名迁移（km_demo→km_demo）**无需任何 sed 改写**（无跨 schema 重命名风险）。

### 3.4 Windows 无 psql/pg_dump 时的 Node 兜底导出

本机已装 PostgreSQL 12（`server_version: 12.12` 实测），`pg_dump` 大概率在 `C:\Program Files\PostgreSQL\12\bin\`。若 PATH 缺失，直接用全路径调用；完全不可用时，写一次性 Node 脚本走 `pg_dump --schema-only` 的等价物（`001+002+004` 三个迁移 SQL 手动执行 + 数据用 `COPY (SELECT ...) TO STDOUT` 逐表导出导入）——**兜底方案不作为主路径**，T02 验收以 pg_dump 主路径为准。

### 3.5 迁移期本机 8080 保护（红线）

- 迁移全程对本地 PG **只读**（pg_dump / SELECT COUNT）。
- 8080 服务（PID 93104）继续跑本机 PG；Neon 导入完成后**不切流**——切流动作（改本机 `PG_URL` env 指向 Neon）完全可选，由用户后续自行决定。本设计默认本机继续用本机 PG，双库并行。
- ⚠️ 若 8080 迁移窗口内继续产生写入（用户互动/AI 生成），Neon 侧会缺增量——**处理**：正式切换前重跑一次 §3.3 的 dump→import（pg_dump 幂等性差，需先 `DROP SCHEMA km_demo CASCADE; CREATE SCHEMA km_demo;` 再导入，或改用追加式：只导 dump 时间戳之后的 events/materials）。T02 验收后若 8080 持续使用，建议**切流当天**做最终增量对账。

---

## 4. 环境变量清单（Vercel Project Settings → Environment Variables，Production 环境）

| 变量 | 必填 | 值从哪来 | 说明 |
|---|---|---|---|
| `PG_URL` | ✅ | 用户提供的 **Neon 直连串**（含 `?sslmode=require`） | `store-pg.js:24` env 优先于密文箱；serverless 无密文箱，此值即唯一来源。**不用 `-pooler` 串**（§2.8） |
| `STORE_DRIVER` | ✅ | 固定值 `pg` | `data/store.js` 门面分发；不设默认 json 会在函数内尝试写 runtime.json（只读文件系统崩溃） |
| `AI_API_KEY` | ✅ | 复用本机密文箱 `ai.enc.json` 的明文（用户经 `tools/set-ai-key.js` 曾注入；T05 时用户从密文箱**重新取出**：`node -e "console.log(require('.../secretBox').load('ai'))"` 输出后粘贴进 Vercel env UI，过程不落盘） | `config.js:13` env 优先。不注入则 AI 降级 mock，功能退化 |
| `MAP_PROVIDER` | ✅ | 固定值 `amap` | `config.js:132` 未知值回落 offline |
| `MAP_JS_API_KEY` | ✅ | 用户从 map 密文箱取明文（jsApiKey，32 位）；或直接用高德控制台原始值 | **新增**（T03 改 mapSecrets 后生效）；与下条**成对** |
| `MAP_SECURITY_JS_CODE` | ✅ | 用户从 map 密文箱取明文（securityJsCode，32 位） | **新增**；仅 `/_AMapService` 代理服务端使用，绝不下发 |
| `KM_CLIENT_KEY` | ✅ | 32 字节密钥的 base64（可 `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` 生成新值） | `mapKeyService` 封装密钥；**必须与前端 `js/km-client-config.js` 的 `KM_CLIENT_KEY_B64` 同值成对**（T04 注入前端） |
| `KM_TOKEN_SECRET` | ⚠️ 强烈建议 | 新随机串（`node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`） | admin 登录 HMAC 签名密钥。不设则用源码内默认值（`config.js:124` 明文写死——公网部署**必须换**，但换掉后本地 8080 与 Vercel 的 admin token 不互通，属预期行为） |
| `KM_TRUST_PROXY` | ✅ | 固定值 `1` | §2.2 trustProxy 开关，Vercel 网桥后取真实客户端 IP（限流正确性依赖） |
| `KM_MASTER_KEY` | ❌ 不注入 | — | 密文箱主密钥仅本地用；Vercel 走明文 env 通道（D6） |
| `AI_MODE` / `AI_MODEL` / `AI_FALLBACK_MODELS` | ❌ 可选 | — | 默认 `http`/`GLM-5.3-Flash`/兜底链，与本地一致，无需显式设 |
| `AMAP_SERVICE_HOST` | ❌ 不设 | — | 默认 `/_AMapService`，与 rewrite 匹配 |
| `COLLECTOR_ENABLED` | ❌ 不设 | — | 保持 false（serverless 不跑采集调度器） |
| `ASSET_STORAGE_PROVIDER` | ❌ 不设 | — | 默认 none，R2 轨不在本期（§2.5 打包注意） |
| `PG_POOL_MAX` | ❌ 可选 | 需要时 `2` | 默认 5；函数并发低用不满 |

**注入方式**：Vercel Dashboard → Project → Settings → Environment Variables 逐条添加（Production 环境）；或 CLI：`vercel env add PG_URL production`（交互输入值，不进 shell 历史）。**敏感（Sensitive）类型**勾选，避免部署日志回显。

**与本地开发的共存**：本地 `start.bat`/`node server.js` 不读 Vercel env——本地继续走 `.secrets/` 密文箱（`mapSecrets` env 缺失时回落密文，行为不变）；`PG_URL` 本地未设 env 时 `store-pg.js` 也回落密文箱指向本机 PG。**双轨互不干扰**。

---

## 5. `mapSecrets` env 直读改造设计（T03，最小 diff）

```js
// utils/mapSecrets.js —— readMapSecret 函数头部新增 env 优先逻辑（其余零改动）

/**
 * 读取完整地图密钥对象。
 * 优先级：环境变量（MAP_JS_API_KEY + MAP_SECURITY_JS_CODE，两者必须成对，与密文箱配对语义一致）
 *        > 本地密文箱 .secrets/map.enc.json。
 * Vercel 等无密文文件的部署环境走 env；本地开发不设 env 则回落密文箱，行为不变。
 * 密钥明文不打印、不回显、不写日志；env 与密文都不可用时返回 null，由调用方降级 offline。
 * @returns {{jsApiKey: string, securityJsCode: string}|null} 密钥对象；不可用返回 null
 */
function readMapSecret() {
  const envJsApiKey = String(process.env.MAP_JS_API_KEY || '').trim();
  const envSecurityJsCode = String(process.env.MAP_SECURITY_JS_CODE || '').trim();
  // env 直读分支：两值成对才生效（缺任一视为未配置，避免半套密钥错配）。
  if (envJsApiKey && envSecurityJsCode) {
    return { jsApiKey: envJsApiKey, securityJsCode: envSecurityJsCode };
  }
  // ……原有密文箱读取逻辑原样保留（secretBox.load('map') → JSON.parse → 校验字段）……
}
```

**下游零改动验证**（源码实读）：
- `mapKeyService.issueKeyCipher()` → `readJsApiKey()` → `readMapSecret()`：✅ 自动获得 env 能力。
- `amapProxyRoutes`（`routes/amapProxyRoutes.js:118`）→ `readSecurityJsCode()` → 同上：✅。
- 两个调用方**没有任何其他读密入口**（全仓 grep 验证：`readJsApiKey`/`readSecurityJsCode`/`readMapSecret` 仅上述两处消费 + mapSecrets 自身）。

**secretBox 文档边界更新**（T03 附带）：`secretBox.js` 头注释补一句"Vercel 部署不携带密文箱，密钥经环境变量注入（PG_URL / AI_API_KEY / MAP_JS_API_KEY / MAP_SECURITY_JS_CODE），env 优先级在各消费模块实现"。

---

## 6. 域名接入步骤（www.intai.vip）

| 步骤 | 操作 | 说明 |
|---|---|---|
| 1 | `vercel domains add www.intai.vip yingtai-km`（或 Dashboard → Settings → Domains → Add） | 域名挂到项目；Vercel 显示所需 DNS 值（域名卡） |
| 2 | 用户 DNS 控制台：`www` CNAME → `cname.vercel-dns.com`（**以域名卡显示值为准**，个别项目会给 `d1d4fc829fe7bc7c...vercel-dns-01x.com` 形式的项目专属目标） | TTL 建议 300s 加快生效 |
| 3 | 根域 `intai.vip`（建议但可选）：`@` A 记录 → `76.76.21.21`（**以域名卡为准**，新项目可能分配其他 anycast IP）+ Vercel 侧把 `www` 设为主域、根域 301 跳转到 www | 裸域 CNAME 被 RFC 禁止（与 SOA/NS 冲突），只能 A 记录；若注册商不支持裸域 A（如部分 .vip 注册商），可不做根域，仅 www 可达 |
| 4 | `vercel domains verify www.intai.vip --project yingtai-km` 验证 DNS 生效 | SSL 证书自动签发（Let's Encrypt，含 www 与根域 SAN） |
| 5 | 验收：`curl -I https://www.intai.vip` 返回 200 + `server: Vercel` | 若域名卡显示 Invalid Configuration：核对 CNAME 值拼写、删除 www 下冲突的旧记录 |

**大陆访问注意**：`*.vercel.app` 与 Vercel anycast 在大陆时通时断（无 SLA）；**自定义域名 `www.intai.vip` 走 Vercel 边缘节点 + 国内 DNS 解析，可用性通常好于裸 vercel.app 域**，但仍非境内 CDN（无 ICP 备案无法上国内节点）。速度预期：首次连接 300~800ms，静态资源缓存后可接受。这是 Hobby + 免费方案的固有边界，正式运营期再评估国内加速。

---

## 7. 风险与限制

### 7.1 Vercel Hobby 计划限制

| 限制 | 量 | 对本项目影响 | 缓解 |
|---|---|---|---|
| 函数数/部署 | **12 个** | 我们只用 1 个（单函数网关） | 无 |
| 单函数时长 | 300s（Fluid Compute） | AI 链路最坏 ~270s | 已设 `maxDuration:300`；AI 超时 90s+重试兜底 |
| 带宽 | 100 GB/月 | 静态 ~1MB/首访 + 增量缓存；API 响应 KB 级。≈10 万次完整首访 | 超 100GB 暂停 30 天——Demo 量级难触顶 |
| 函数调用 | 100 万次/月 | 每页面 ~5-10 次 API（含埋点） | ≈10-20 万 PV 触顶；够 Demo |
| Active CPU | 4 CPU-h/月 | 函数 CPU 时间（IO 等待不计） | 每请求 CPU ~10ms 级，百万调用才 ~3 CPU-h；AI await 不计 CPU |
| **商用条款** | Hobby **禁止商业用途** | 「英太文脉」若对外运营收费即违规 | **关键风险**：当前定位 Demo/演示合规；正式商用必须升 Pro（$20/月）——已在 PRD 层面与用户确认 Demo 阶段 |
| 部署/天 | 100 次 | 迭代频率低 | 无 |
| 构建时长 | 45 min | 零构建 + 小包 | 无 |

### 7.2 大陆访问速度

- Vercel 边缘无中国大陆节点（需 ICP 备案）；`www.intai.vip` 解析到 Vercel anycast，大陆用户延迟 300~800ms，体验"能用但不快"。
- 静态资源带 ETag 缓存，回访加载快；`/_AMapService` 代理与 AI 调用是动态链路，大陆→函数区域（大概率亚太）→高德/智谱，链路长。
- 若用户反馈慢：① `vercel.json` 加 `"regions": ["hkg1"]` 固定香港函数区域（离大陆最近）；② 静态资源换国内 CDN（需备案）；③ 整体迁国内主机。均属后续演进。

### 7.3 Neon 免费层

| 限制 | 量 | 影响 |
|---|---|---|
| 存储 | 0.5 GB/项目 | 当前库 <10MB；AI 素材累积 + 埋点增速评估：每素材 ~5KB + 每埋点 ~0.5KB，10 万埋点 ~50MB，**余量充足** |
| 计算 | 100 CU-h/月 | 挂起 5min 免计算；唤醒后按 CU 计——日均 100 次访问×30s 活跃 ≈ 0.25 CU × 时长，**极低**。切记不要 uptime ping 保活（会烧配额） |
| 出口流量 | 5 GB/月 | 函数↔库同区流量极小 |
| 挂起唤醒 | ~0.5s | 冷启动叠加，首请求慢 1s 内 |

### 7.4 架构性已知限制（登记不修复）

1. **store-pg-mirror 多实例镜像不一致**（§2.7）：并发 >1 函数实例时读滞后；幂等键保证不重复计数。触发升级阈值：日 PV >5 万或一致性投诉。
2. **`static.js` 在函数内不可用**（FRONTEND_DIR 不在包内）：Vercel 上静态 404 由平台返回；`resolveSafe` 安全逻辑无副作用，保留不改（本地仍需要）。
3. **`runtime.json` 通道在 serverless 语义失效**：`STORE_DRIVER=pg` 下 json 落盘路径不触达；若误设 `STORE_DRIVER=json`，函数启动即抛错（只读 FS）——env 清单已强制 `pg`。
4. **admin token 本地/线上不互通**（若 `KM_TOKEN_SECRET` 换新）：各自登录即可，无迁移需求。
5. **`_smoke.js` / `test/*` 不在部署包**：线上冒烟用公网 URL curl 代替（T05 验收清单）。

### 7.5 vercel.json 与本地开发共存（已验证）

- `vercel.json` / `api/index.js` / `.vercelignore` / 根 `package.json` 均为**纯增量文件**，本地运行链路（`start.bat` → `node demo/backend/server.js` → `require.main===module` → `start()` → listen 8080）**零触碰**。
- `server.js` 的唯一改动是**新增** `setupServerless`/`registerRoutes` 两个函数 + `trustProxy` 一行（env 门控，本地不设 `KM_TRUST_PROXY` 时行为与现在完全一致——`trustProxy:false` 是 Fastify 默认值）。8080 服务进程在改动部署后重启前不受影响；重启后行为不变（实验 6 双向验证）。
- QA `test/qa.test.js` 走 `setup()`（不动），49 用例零回归。

---

## 8. 任务分解（T01–T06，按依赖排序）

> 粒度：每个任务 = 一组可独立验收的交付物。铁律：**不改表**（全部 16 表 + 中文 COMMENT 原样迁走）、新代码中文 JSDoc、密钥明文不落盘不入库不回显。

### T01 部署骨架：api/index.js + vercel.json + .vercelignore + 根 package.json + server.js 增量

- **源文件**（新建 4 + 修改 1）：
  - `api/index.js`（新建，§2.1 全文）
  - `vercel.json`（新建，§2.3 全文）
  - `.vercelignore`（新建，§2.3 末尾）
  - `package.json`（项目根新建，§2.5：fastify+pg 两依赖）
  - `demo/backend/server.js`（修改：新增 `setupServerless()`/`registerRoutes()` 导出 + `trustProxy` 一行，中文 JSDoc；`setup/start/registerRuntime` 原样）
- **依赖**：无（首任务）
- **优先级**：P0
- **验证**：
  1. 本机 `node -e "const {app,setupServerless}=require('./demo/backend/server'); setupServerless().then(()=>app.ready()).then(()=>console.log('OK')).catch(e=>{console.error(e);process.exit(1)})"`（json 模式，STORE_DRIVER 默认）输出 OK；
  2. `cd demo/backend && node test/qa.test.js` 49 用例全绿（回归）；
  3. `curl http://localhost:8080/api/health` 依旧 200（8080 未受影响——注意 8080 正在跑旧代码，本步只验证源码树健康，不要求热重载）；
  4. `npx vercel --dry` 本地干跑构建无致命错误（需先 `npm i -g vercel` + `vercel login`）；
  5. 真实 `vercel` 部署 Preview（env 先只给 `STORE_DRIVER=pg`+`PG_URL` 指本机 PG 的公网可达串？——**不可**，本机 PG 不可公网访问。**首次部署验证用 `STORE_DRIVER=json`** 临时跑通静态+函数链路：`curl https://<preview>.vercel.app/api/health` 200 + `curl https://<preview>.vercel.app/` HTML 200。json 模式下函数只读 seed.json（includeFiles 已含）不写盘——`store-json` 会尝试写 runtime.json 抛 EROFS？**验收注意**：`writeJsonAtomic` 失败仅在 flush 定时器触发时；`setupServerless` 不启定时器，**读路径全部安全**，仅 POST 互动类接口会 500——Preview 阶段只验收 GET 类接口。**T02 完成后立即切 env 为 pg。**

### T02 数据迁移：本机 PG → Neon（pg_dump 主路径）

- **源文件**：无代码改动（纯数据操作 + 一份操作记录）
- **依赖**：T01（无需，可并行；但 T01 验收需要 Neon 才切 pg，故排 T01 后）
- **优先级**：P0
- **操作**：§3.2 用户注册 Neon → §3.3 命令序列（pg_dump → psql import → 行数对账 → COMMENT 自检 → 清临时文件）
- **验证**：
  1. 对账表逐行匹配 §3.1（materials=11、events=386、audit=11、topics=4、favorites=1、map_points=10、map_routes=1）；
  2. `SELECT * FROM km_demo.v_schema_comment_audit` 返回 **0 行**（铁律① 迁移后仍成立）；
  3. 本机 8080 服务全程健康（`curl localhost:8080/api/health` 间隔抽查）；
  4. 从本机用 Neon 串跑 `node demo/backend/db/migrate.js`（`PG_URL` env 指 Neon）——幂等导入 seed+runtime 应**零行新增**（对账既有数据一致性；若 materials 变 9 说明 PG 独有数据没迁到——**期望 11 不变**）。

### T03 mapSecrets env 直读（最小 diff）+ secretBox 文档边界

- **源文件**（修改 1）：
  - `demo/backend/utils/mapSecrets.js`（`readMapSecret` 头部插入 env 成对优先分支，§5 全文；`readJsApiKey`/`readSecurityJsCode` 零改动）
  - `demo/backend/utils/secretBox.js`（仅头注释补 Vercel env 边界说明，零逻辑改动）
- **依赖**：T01（可与 T02 并行）
- **优先级**：P0
- **验证**：
  1. 本机（env 未设）：`node -e "const m=require('./demo/backend/utils/mapSecrets'); const s=m.readMapSecret(); console.log('env未设→密文箱:', s?'命中(不回显)':'null')"` → 命中（本地行为不变）；
  2. 本机（临时 env 只设一个）：`MAP_JS_API_KEY=x node -e "...readMapSecret()"` → null（半套不生效，成对语义）；
  3. 本机（临时 env 成对）：`MAP_JS_API_KEY=a MAP_SECURITY_JS_CODE=b node -e "...readMapSecret()"` → 返回 env 值（a/b 测试值，验证后清 env）；
  4. QA 回归：`node test/qa.test.js` 全绿。

### T04 Vercel 项目配置 + 前端 KM_CLIENT_KEY 注入 + 正式部署

- **源文件**（修改 1）：
  - `demo/frontend/js/km-client-config.js`（`KM_CLIENT_KEY_B64: ''` 占位注入实际值——base64 32B；与 Vercel env `KM_CLIENT_KEY` 同源同值）
- **依赖**：T01 + T02 + T03
- **优先级**：P0
- **操作**：
  1. Vercel Dashboard/CLI 注入 §4 全部 env（`PG_URL` 用 Neon 串、`STORE_DRIVER=pg`、`AI_API_KEY`、`MAP_PROVIDER=amap`、`MAP_JS_API_KEY`、`MAP_SECURITY_JS_CODE`、`KM_CLIENT_KEY`、`KM_TOKEN_SECRET`、`KM_TRUST_PROXY=1`；Sensitive 勾选）；
  2. 前端 `km-client-config.js` 注入与 `KM_CLIENT_KEY` 成对的 base64 值（该值随前端部署公开，属既定安全边界——只防静态扫描）；
  3. `vercel --prod` 生产部署。
- **验证**（生产 URL 冒烟清单）：
  1. `curl https://<prod>/api/health` → `{"code":200,...}`（函数+Neon 链路通）；
  2. `curl https://<prod>/` → HTML 200（静态直出）；
  3. `curl https://<prod>/api/map/sdk-config` → `provider:'amap'` + `keyCipher` 非空（env 双 key 生效）；
  4. `curl -I 'https://<prod>/_AMapService/v3/config/jscode?key=test'` → 非 404（代理路由通；无效 key 会被高德拒，但**函数层已命中**——验证 rewrite 正确性）；
  5. 浏览器打开 `https://<prod>/`：高德底图渲染（GCJ-02 纠偏点位正确）、离线回退链路不触发；DevTools Network 确认 `_AMapService` 请求走同源代理；
  6. POST 冒烟：`curl -X POST https://<prod>/api/material/<id>/like -d '{"userToken":"vc-smoke"}' -H 'content-type: application/json'` → 200 且 Neon 侧 `SELECT like_count` 变化（写穿链路通）；
  7. admin 登录冒烟：`curl -X POST .../api/admin/login -d '{"username":"admin","password":"***"}'` → token 下发（KM_TOKEN_SECRET 生效）。

### T05 域名接入（www.intai.vip）

- **源文件**：无（平台/DNS 操作）
- **依赖**：T04（生产部署已就绪才有意义）
- **优先级**：P1
- **操作**：§6 五步（domains add → 用户 CNAME → 根域建议 → verify → curl 验收）
- **验证**：`curl -I https://www.intai.vip` 200 + SSL 证书有效（`vercel certs list`）；https 强制跳转生效（Vercel 默认 HSTS/redirect）。

### T06 文档与移交（可选，收尾）

- **源文件**：`docs/23-Vercel部署架构设计.md`（本文档）状态更新 + `.gitignore` 补充 `api/`、`vercel.json`（视版本策略——建议**入库**，无密钥内容）
- **依赖**：T04
- **优先级**：P2
- **验证**：文档自引用路径有效；验收记录（冒烟清单结果）回填本文档 §8。

### 任务依赖图

```mermaid
graph LR
    T01["T01 部署骨架<br/>api/index.js + vercel.json<br/>server.js 增量"] --> T04["T04 项目配置 + 密钥注入<br/>正式部署"]
    T02["T02 数据迁移<br/>本机 PG → Neon"] --> T04
    T03["T03 mapSecrets<br/>env 直读"] --> T04
    T04 --> T05["T05 域名接入<br/>www.intai.vip"]
    T04 --> T06["T06 文档收尾"]
    T01 -.->|可并行| T02
    T01 -.->|可并行| T03
```

---

## 9. Anything UNCLEAR（待明确事项）

| # | 事项 | 当前假设 | 需要谁确认 |
|---|---|---|---|
| U1 | **Neon 连接串**：注册后由用户提供（直连串，含 sslmode=require） | T02/T04 时用户提供，只在 env 注入环节出现，不落盘 | 用户 |
| U2 | **Vercel 账号与 token**：CLI 登录由用户本机完成（`vercel login` 浏览器授权），或提供 token 给部署环节 | 用户本机 CLI 登录（不外发 token） | 用户 |
| U3 | **AI_API_KEY 取出方式**：密文箱明文需要用户在 T04 从本机 `secretBox.load('ai')` 取出粘贴 Vercel env UI | 用户操作（密钥红线：AI 不得代取代传明文） | 用户 |
| U4 | **KM_TOKEN_SECRET 是否换新**：换新则本地/线上 admin token 不互通 | 换新（公网安全优先），不互通已登记为预期行为 | 用户可否决 |
| U5 | **根域 intai.vip 是否接入**：需注册商支持裸域 A 记录 | 接入（A→76.76.21.21 + 301 到 www）；不支持则仅 www | 用户（看 DNS 控制台能力） |
| U6 | **ncc 对 `storage/R2AssetStorage.js` 惰性 require 的打包行为**：条件 require 里的 `@aws-sdk/*` 可能触发 ncc warning 或缺包失败 | 根 package.json 不含 aws-sdk；如部署失败按 §2.5 备选 C（excludeFiles R2 适配器，Vercel 上 R2 轨不可用——本期 none 无影响） | T01 实测定论 |
| U7 | **Vercel 函数区域**：默认由平台自动选（大概率美西 iad1） | 先默认；若大陆延迟差，T05 后加 `"regions": ["hkg1"]`（Neon 库在 ap-southeast-1，同区最优是 sin1/hkg1 函数） | T04 首测后定 |
| U8 | **本机 8080 切流 Neon 时点**：本设计不切（双库并行）；用户若要本机也用 Neon，改本机 `PG_URL` env 即可 | 不切，本机保持本机 PG | 用户后续决定 |
| U9 | **Hobby 商用条款**：Demo 阶段合规；若后续对外收费运营须升 Pro | 当前 Demo 定位不变 | 用户（运营决策） |
| U10 | **preview 部署的 env 继承**：T01 首次 Preview 用 `STORE_DRIVER=json` 验证链路，T02 后 Production env 切 pg——Preview 与 Production env 独立配置 | Preview 也补齐 pg env（T04 一并注入 Production + Preview） | 工程师执行时注意 |

---

## 附：验收对照表（交付定义）

| 交付物 | 验收命令/标准 |
|---|---|
| `api/index.js` | §2.1 注释完整（中文 JSDoc）；生产 URL `/api/health` 200 |
| `vercel.json` | `npx vercel --dry` 通过；rewrite 两条生效（`/api/*` 与 `/_AMapService/*` 均达函数且 Fastify 路由命中） |
| `server.js` 增量 | `setupServerless` 存在且不触发 listen/定时器；QA 49 用例全绿；8080 重启后行为不变 |
| `mapSecrets.js` | §5 验证 1-4 四条全过 |
| Neon 库 | §3.1 行数逐表一致 + COMMENT 自检 0 行 + `db/migrate.js` 幂等重跑零新增 |
| 生产部署 | T04 冒烟清单 7 条全过 |
| 域名 | `https://www.intai.vip` 200 + 有效 SSL |
| 本机 8080 | 全程健康（每任务验收时抽查 `/api/health`） |

——完——
