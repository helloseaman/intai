# 英太文脉 · 商用能力启用增量 PRD + Cloudflare R2 专项调研

| 项 | 内容 |
|---|---|
| 文档版本 | **v1.0**（增量 PRD，首次成稿） |
| 日期 / 产品经理 | 2026-12-01｜许清楚（产品） |
| Project Name | `yingtai_wenmai_commercial_capability_enablement` |
| Language / Programming Language | 中文 / 沿用现状：Node + Fastify + PostgreSQL（km_demo）+ 原生前端（**不引入新栈**） |
| 上游依据 | `docs/20-不依赖项推进与待办清单.md`（v1.0，待办 B2/B3/A5/SDK-前置/审图号/音视频供应商）；`deliverables/software-company/technical-review-2026-11-30/独立技术评审报告.md`（4 项阻断 B1–B4）；`docs/18-附录A-国内地图SDK接入设计.md` v1.1；`docs/19-素材采集方案-短视频平台定稿.md` v1.1；`docs/18-增量架构设计与任务分解.md` v1.1（§4.5.1 九方法契约、§4.6 十二项不可后补）；`1. 需求BRD.md`；`docs/16-前端视觉重设计方案.md` |
| 本轮边界 | **只出文档，不改任何代码/配置/密钥**。所有规格由工程师在后续任务实施 |
| 引用日期 | 本轮所有外部来源统一标注 **2026-12-01**（页面自身更新时间另注） |
| 密钥红线 | 用户提供的两个 32 位 hex 值**已通过密文箱（secretBox，AES-256-GCM）提供，指纹见后端配置**；本文**不含任何明文 key**，全文不得复述明文。**顺序约定：第一个为 JS API Key，第二个为安全密钥（securityJsCode，待用户在配置工具中确认）** |

---

## 1. 用户决策摘要（本轮拍板，准确复述）

> 总体思路（用户原文要点）：**先不考虑法务风险，正式商用一个月后再考虑，前期注重提升用户体验为主。**

| # | 决策项 | 用户本轮原话要点 → PRD 落地口径 |
|---|---|---|
| 1 | **B2 一期采集来源** | **按评审建议来**：白名单 RSS / 知识论坛做自动采集；抖音 / B站 / 快手由**运营手工录入链接索引**。采集器一期仍以链接索引为主，不自动抓取短视频平台。 |
| 2 | **B3 封面展示** | **暂不考虑法律风险，优先用户体验** —— 即**法务结论出来之前即展示封面**（覆盖 docs/19 v1.1 §2.1 的"默认不展示/不缓存"保守默认）。 |
| 3 | **A5 key 下发方式** | **前端要使用 key 时，由后端 API 接口提供密文，前端解密**。高德 JS API 2.0 官方另有 `securityJsCode` + 服务端代理机制，本文 §4 给出兼容路径与真实安全边界。 |
| 4 | **SDK 前置** | 选**高德**；两个 32 位 hex 值已通过密文箱提供（顺序见文档头「密钥红线」）。明文不落文档/代码/测试/日志/回传文本。 |
| 5 | **音视频供应商 + 区域 / 预算** | 用户指定 **Cloudflare R2**（"据说可以免费，去调研下"）。本文 §3 逐项核实，含国内访问风险与成本重算。 |

### 1.1 风险承担声明（必须随本 PRD 一并生效）

> **明确写清，不得粉饰：**
>
> 1. **法务风险由用户明确拍板承担，商用 1 个月后复核。** 本轮"先不考虑法务风险"**不等于已合规、不等于法务已通过**，只是把风控决策点后移到商用满 1 个月。商用满 1 个月时必须复核：目标平台条款原文、封面展示边界、审图号状态；复核未通过则按 docs/20 保守侧回退（封面恢复不展示、`COLLECTOR_ENABLED=false`）。
> 2. **两条底线继续保留，不因本轮决策取消：**
>    - **审图号不冒用厂商号、不冒用腾讯格式号** —— 未取得本平台审图号前保持占位串；B3 放行封面不改变 C1 合规底线。
>    - **视频/音频文件仍不落地** —— 短视频平台来源仅存"索引 + 封面外链 + 跳原平台观看"，不下载视频字节、不缓存封面字节到对象存储（本轮放行的是**封面在浏览器端展示**，不是字节入库；见 §2.2）。
> 3. **真实安全边界照实写**（见 §4.3）：密文下发提升的是"代码库防硬编码 / 防静态扫描"能力，**不提升运行时安全性**——解密后 key 在浏览器内存中，安全边界依赖域名白名单 + 配额告警，**绝不声称"加密下发即安全"**。
> 4. **R2 国内访问风险照实写**（见 §3.5）：官方 egress 免费属实，但中国大陆普通自助账户直连绕行境外节点；境内加速需 Enterprise + ICP 备案，成本未核实。不因"据说免费"隐去该风险。

---

## 2. 四项能力：用户故事、本轮交付范围与验收口径

### 2.1 B2 · 一期采集来源（按评审建议落地）

**User Stories**
- As a 运营人员, I want 白名单 RSS/知识论坛自动入库 + 抖/B/快链接手工录入, so that 一期就有可检索的知识线索且来源合规口径清晰。
- As a 用户, I want 提问"霍去病"时优先命中已有的线索卡片, so that 不用等待 AI 生成、直接跳原平台观看。

**本轮交付范围（P0，立即实施）**
- 采集器开关 `COLLECTOR_ENABLED` **可置为 true**（前提：B3 封面策略、展示门禁、下架通道同批落地），一期来源 = 白名单 RSS/知识论坛（A 级标准 RSS，含 CDATA）+ 抖/B/快**运营手工录入链接索引**。
- `normalize()` 输出必须生成三键 `sourceKey / cacheKeys[] / routeCode`，缺一不得入库；`recommendService.match()` 对采集候选按 `interaction_snapshot` 热度排序后截断 Top 20。
- 唯一键 `UNIQUE(platform, platform_item_id)`、`content_hash` 取 canonical URL + 平台 ID、`next_retry_at/attempt/dead` 重试持久化、`POST /api/admin/takedown` 下架通道。"Robots 不构成授权、Crawl-delay 为事实扩展"口径照 docs/19 写。

**不做什么**
- 不做抖/B/快自动抓取、不做 `htmlFetcher` 启用、不引入 HTTP 客户端/代理池、不引入任何平台 API 适配器、不下载任何视频/音频字节。
- 不采信未核实的平台条款断言（"B站第5条禁止爬虫""2025 某案 10 万元"仍标未核实）。

**验收口径**
- `COLLECTOR_ENABLED=true` 时仅白名单 RSS/论坛产生抓取；手工录入链接走管理后台，产生 `platform + platform_item_id` 唯一索引冲突时第二次插入被拒。
- 命中链路：`sourceKey 精确 → routeCode → cacheKeys → title.includes`，采集候选先按热度 Top 20 截断；无 `sourceKey` 的历史素材跳过精确匹配。
- 下架：调用 `POST /api/admin/takedown` 后索引/缓存/展示联动失效，`admin_takedown` 埋点可查。
- 所有本系统请求带 `X-Trace-Id` + loading（铁律③④不破）。

### 2.2 B3 · 封面展示（用户拍板：法务结论前即展示）

**User Story**
- As a 用户, I want 线索卡片直接显示封面缩略图, so that 我能一眼判断是不是想看的内容（用户体验优先）。

**本轮交付范围（P0，立即实施）**
- **法务结论前即展示封面**：卡片渲染读取 `cover_url` 外链并展示（覆盖 docs/19 v1.1 §2.1 与 docs/20 待办 B3 的"默认不展示"保守默认）。
- 展示仍走门禁三条件：`materials.material_valid=true AND collect_item.audit_status=1 AND content_landing='link_only'`；**禁止直读 `collect_item` 渲染 C 端**。
- 封面来源限定为 `cover_url` 白名单域名（白名单见 §6 待确认）；点击"前往原平台观看"外链跳转，**视频/音频文件仍不落地、不缓存封面字节到对象存储**。

**不做什么**
- 不下载/不转存封面原图到任何对象存储（含 R2）、不做封面字节的服务端/CDN 缓存（沿用 `no-store` 口径，仅浏览器按外链自然加载）。
- 不把"已展示封面"写成"已合规"；不删除下架通道，投诉到达时封面外链引用与索引必须联动下架。

**验收口径**
- C 端卡片可见封面缩略图；非白名单域名的 `cover_url` 不渲染；`audit_status=2` 的线索不出现在前端。
- 服务端与 CDN 对 `cover_url` 不落对象存储（R2 bucket 内无 cover 对象）；投诉下架后封面外链引用从索引移除。
- **商用满 1 个月复核项**：平台条款原文、封面展示边界；复核不通过恢复保守侧。

### 2.3 A5 + 高德 SDK 轨（后端密文 API + 前端解密）

**User Stories**
- As a 用户, I want 地图能显示楼栋轮廓并可点击看详情, so that 我能获得楼栋级的知识体验（当前仅省界级）。
- As a 运维, I want key 存在后端密文箱、由 API 下发, so that 代码库里查不到明文 key。

**本轮交付范围（P0，立即实施；SDK 轨启用受外部前置约束）**
- 高德 JS API 2.0 优先；`MAP_PROVIDER` 默认 `offline`，取得可启用条件后切 `amap`。
- 密钥走 `secretBox.load('map')`（`.secrets/map.enc.json`，AES-256-GCM），新增后端 `GET /api/map/sdk-config` 返回 key 密文，前端解密后使用（具体兼容路径与安全边界见 §4）。
- 坐标纠偏按 A-1 契约：`toProviderLngLat()` 把自有 WGS84 标注转 GCJ-02；`building_poi` 增 `coord_system/provider_coord`；`normalizeZoom/enforceCompliance/unwrapClick` 四方法齐备；`AMap.Buildings` 有效级别 [17,20]；20m 比例尺 ≈ Z17–18。
- 双轨回退幂等：`provider.destroy() → container.replaceChildren() → 清 SDK 全局引用 → VectorMap.init()`；回退后署名恰好 1 个、监听恰好 1 套；`map_sdk_fallback` 埋点带 trace。
- 合规署名/审图号占位/十段线/南海诸岛/中国港澳台显示名逐字不改；审图号未取得前保持占位、不冒用。

**不做什么**
- 不在任何文档/代码/测试/日志/回传文本出现明文 key；不启用百度/腾讯轨；离线轨功能不退化。
- 不声称"密文下发即安全"；不在无域名白名单/配额告警配置的情况下宣称 SDK 轨"安全"。

**验收口径**
- 无 key（默认 offline）：49/49 功能 + 39/39 视觉回归全绿，署名逐字一致，无境外瓦片请求。
- key 下发：后端 API 返回密文（非明文），前端解密后初始化；`sdk-config` 走 KM_API 带 loading + `X-Trace-Id`；代码库全量检索无明文 key。
- 坐标系：同一点两轨屏幕偏差 ≤10px；黄鹤楼 WGS84 `[114.3023,30.5431]` → GCJ-02 `[114.3077363,30.5406671]`（误差 ≤1e-6）。
- 回退：连续 3 次回退后署名元素恰好 1 个、监听恰好 1 套；脚本超时 5s 内回退。

### 2.4 R2 · 音视频接入（用户指定 Cloudflare R2）

**User Stories**
- As a 运营, I want 取得书面授权的音视频能上传到对象存储并站内播放, so that 用户不用跳出站点。
- As a 用户, I want 视频能拖动进度、首屏秒开, so that 观看体验流畅。

**本轮交付范围（P0 骨架 + P1 接入，受外部前置约束）**
- 实现 docs/18 §4.5.1 的九方法契约（`AssetStorage` 6 方法 + `Transcoder` 3 方法），`exists()` 必须查远端、抛 `NOT_IMPLEMENTED` 而非恒 false；全部中文 JSDoc。
- `ASSET_STORAGE_PROVIDER` 支持 `none|r2`；新增 R2 适配器（S3 API 兼容，endpoint `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`，SigV4，region `auto`），`none` 默认行为不变。
- 桶区域、对象键规范（`orig/var/tmp` + SHA-256）、版权六字段、下架/purge/授权撤销联动（12 项不可后补中的 #1/#2/#4/#8/#9/#10/#11/#12）**本轮冻结**。
- 分阶段：P1 单 MP4/AAC + Range + 封面 + 转写摘要；P2 有真实播放量后再上 360/720 两档 HLS（6s target duration + Closed GOP）。

**不做什么**
- 不在 B2 采集的音视频字节落地（仍仅 link_only）；"未审不分发"保持；不采购其他供应商、不做 DRM、不做三档 ABR、不烧录水印（除授权内容转码阶段）。
- 不把 R2 免费额度当作长期免费承诺（§3.1 明确区分）；不隐去国内访问风险（§3.5）。

**验收口径**
- `capabilities()` 返回真实 R2 能力；`exists/put/getUrl/remove/getMeta` 与 R2 远端实际行为一致；`purgeCdn:false` 的 `remove()` 被拒绝。
- 首帧 P75 ≤2s（4G 弱网模拟）；MP4 拖动进度可用（Range 206，见 §3.3 注意点）；缓存命中率 `X-Cache-Lookup` 可观测 ≥90%。
- 成本按 §3.6 公式可复算；桶区域/计费标签在配置中固化。

---

## 3. Cloudflare R2 专项调研（6 个子维度）

> **取证方式**：WebFetch/WebSearch 官方来源，引用日期统一 **2026-12-01**；页面自身更新时间单列。凡官方未明示者标「未核实」，**不编造数字**。
> **来源清单见表 3.7**。

### 3.1 免费额度 vs 单价（是否"永久免费"）

**结论先行**：R2 "免费"是**每月重置的额度（free tier）**，不是"永久免费无限用"；**出站流量（egress）官方明示免费**，但存储与操作次数超出额度后按量计费，且**免费额度只适用于 Standard 存储，不适用于 Infrequent Access（低频）**。

| 项目 | 免费额度（每月） | 超出后单价（Standard） | 超出后单价（Infrequent Access） | 权威级别 |
|---|---|---|---|---|
| 存储 | **10 GB-month / 月** | **$0.015 / GB-month** | $0.01 / GB-month（另有取回费） | 官方 S1 |
| Class A 操作（写类：PutObject/Multipart/CreateBucket 等） | **100 万次 / 月** | **$4.50 / 百万次** | $9.00 / 百万次 | 官方 S1 |
| Class B 操作（读类：GetObject/HeadObject 等） | **1000 万次 / 月** | **$0.36 / 百万次** | $0.90 / 百万次 | 官方 S1 |
| Egress（出站到 Internet） | **Free（含在套餐内）** | **Free（所有存储层均无 egress 费）** | Free（但有数据取回费 $0.01/GB） | 官方 S1 |
| 桶数量 | 前 10 万个免费 | $0.10 / 桶 / 月（第 10 万零 1 个起） | 同左 | 官方 S1 |
| 数据取回 | — | None | **$0.01 / GB** | 官方 S1 |

**必须写清的边界（避免"据说是免费的"误导）**
- **计费向上取整**：1,000,001 次操作按 200 万次计费；1.1 GB-month 按 2 GB-month 计费（官方 S1）。
- **Egress free 有官方脚注 [1]**（pricing 页正文链到脚注，本轮抓取的正文未展开脚注全文）；落地前须由商务/法务确认该脚注是否含"合理使用/滥用限制"条款，**本 PRD 不替官方解释脚注内容**。
- **低频存储有 30 天最短存储期**，提前删除/移动仍按 30 天计费；且有取回费——本项目的 var 热数据应放 Standard，勿为省 $0.005/GB 把热数据放 IA。
- "免费"≠"无上限"：本项目基线（§3.6）存储 388 GB-month、月请求 22.5 万次，存储超出 10 GB 免费额度约 378 GB × $0.015 ≈ **$5.7/月**——**不是零元账单**。

**URL**：https://developers.cloudflare.com/r2/pricing/（页面 Last updated **2026-10-30**，引用日期 2026-12-01，权威级别：**官方**）

### 3.2 S3 API 兼容

| 维度 | 结论 | 来源 |
|---|---|---|
| Endpoint 格式 | `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` | 官方 S2 |
| Region | `auto`；空值与 `us-east-1` 均别名到 `auto` | 官方 S2 |
| 签名版本 | **SigV4（AWS Signature Version 4）**——S3 API 页本身未逐字写明，但官方博客明示"针对 R2 URL 的 SigV4"，官方 SDK 例程使用 `signatureVersion:"v4"`；推断为 SigV4 兼容，**SigV2 未见官方支持声明，按不支持处理** | 官方 S3（博客） |
| SDK 兼容 | AWS SDK（JS v2/v3、Python boto3 等）标准 S3 客户端可直接配置 endpoint 与凭证使用；R2 官方例程即如此 | 官方 S3（博客/SDK 例程） |
| 分片上传 | **支持**：`CreateMultipartUpload / UploadPart / UploadPartCopy / CompleteMultipartUpload / AbortMultipartUpload / ListMultipartUploads / ListParts` 均已实现。注意：同一 part number 重传会覆盖旧 part，后续上传失败则原 part 丢失需重传 | 官方 S2 |
| 关键限制 | 单对象上限 **5 TiB**；单次上传 5 GiB（single）/ 4.995 TiB（multi）；最多 **10,000** 个 part；同一 key 并发写 **1 次/秒**；对象 key ≤1,024 字节 | 官方 S6 |
| 鉴权 | bucket 默认私有；REST API 限流 1,200 请求/5 分钟（高吞吐走 S3/Workers API） | 官方 S2/S6 |

**URL**：https://developers.cloudflare.com/r2/api/s3/api/ 、https://developers.cloudflare.com/r2/platform/limits/ 、https://blog.cloudflare.com/zh-cn/r2-open-beta （引用日期 2026-12-01，权威级别：**官方**）

### 3.3 CDN 与缓存

| 维度 | 结论 | 来源 |
|---|---|---|
| 是否自带 CDN | **是**。桶通过自定义域名接入 **Cloudflare Cache**（可用 Smart Tiered Cache 在 R2 旁设上层数据中心）；WAF / 缓存 / 访问控制 / Bot Management 均需自定义域名 | 官方 S4 |
| 自定义域名 | 桶默认私有；两种公开方式：①自定义域名（生产推荐）；②`r2.dev` 子域（**非生产、有可变速率限制，超限 429 + 带宽限流**）。域名需加入 Cloudflare 同一账号 zone | 官方 S4/S6 |
| 缓存键 / TTL 配置能力 | 通过 **Cloudflare Cache Rules / Page Rules / Configuration** 配置（非 R2 自身配置）。**默认只缓存特定扩展名**，要缓存全部须设 Cache Everything 页面规则 —— 实施时须显式确认 `.m3u8/.ts/.mp4` 是否被默认缓存 | 官方 S4 |
| Range 请求 | **支持**：Cloudflare CDN 处理 Range（206），R2 Workers API 有 ranged reads、S3 GetObject 支持 Range header。**注意坑**：Safari/iOS 对 MP4 用 weak ETag 处理 range 会失败/黑屏，官方给的解法是" Respect Strong ETags + 后续 bypass cache 规则"（两条规则按顺序）——项目 MP4 分发需照此配置 | 官方 S7 + Workers API |
| CORS | 支持 CORS Policy（`AllowedOrigins / AllowedMethods / AllowedHeaders / ExposeHeaders / MaxAgeSeconds`）；自定义域名自动返回 CORS 响应头；视频播放器若需读 `Content-Length` 须配 `Access-Control-Expose-Headers`；改 CORS 后须 purge 才生效 | 官方 S5 |

**URL**：https://developers.cloudflare.com/r2/buckets/public-buckets/ 、https://developers.cloudflare.com/r2/buckets/cors/ 、https://developers.cloudflare.com/cache/troubleshooting/mp4-videos-on-ios-and-safari/ （引用日期 2026-12-01，权威级别：**官方**）

### 3.4 HLS / 分片加载

| 维度 | 结论 | 来源 |
|---|---|---|
| 可行性 | **可行**：`.m3u8`/`.ts` 作为普通对象存 R2，通过自定义域名 + CDN 分发；沿用 docs/18 的 `var/{sha}/{v}/...m3u8` 内容寻址键 | 官方 S4 + 架构推断 |
| Content-Type | 上传时经 S3 `httpMetadata.contentType` 设置：`.m3u8` = `application/vnd.apple.mpegurl`、`.ts` = `video/mp2t`。**属工程实施口径，R2 官方文档未逐字列出这两个 MIME，按通用规范设置** | 工程常识（标注非官方） |
| 缓存 | 沿用 docs/18 §4.5⑤：`.m3u8` TTL 60s（短，便于换版）、`.ts`/`.mp4` TTL 1 年（内容寻址不可变）；须用 Cache Rules 显式配置，不依赖默认行为 | 项目规范 + 官方 S4 |
| 并发请求数 | **未核实到 R2 对 HLS 并发请求数的专门上限**。已知：`r2.dev` 有可变速率限制（数百 req/s 量级，超限 429）——**不能用 r2.dev 做生产 HLS**；自定义域名无此明确限制；同 key 写并发 1/s（写侧，不影响读分发）。HLS 6s 切片的并发读放大仍需压测 | 官方 S6 + 未核实标注 |

**URL**：https://developers.cloudflare.com/r2/platform/limits/ 、https://developers.cloudflare.com/r2/buckets/public-buckets/ （引用日期 2026-12-01，权威级别：**官方**）

### 3.5 中国大陆访问（必须如实说明的风险）

> **这是用户"据说免费"决策下最需要提醒的一项。结论：普通 R2 + 自定义域名在中国大陆可访问但体验与合规有明确风险；境内加速属于 Enterprise 专属、需 ICP 备案，成本未核实。**

| 维度 | 核实结论 | 来源 / 权威级别 |
|---|---|---|
| 境内节点是否存在 | Cloudflare 官方 network 页面列出 "Mainland China 36" 城市；官方中国网络文档说明其与**京东云（JD Cloud）合作**运营境内数据中心。**但这些节点属于 Cloudflare China Network 产品**，不是自助 R2 账户默认可用 | 官方 S8/S9/S10 |
| 可用性条件 | **China Network 是 Enterprise plan 的独立订阅（separate subscription）**，并非免费/自助套餐默认附带；强制 IPv6；每个 apex 域名须有有效 ICP 备案；境内内容受本地监管；并非所有 Cloudflare 产品都在 China Network 可用（R2 是否包含须签约前确认） | 官方 S8 |
| 普通自助账户大陆访问 | 未接入 China Network 时，R2 自定义域名走 Cloudflare 全球网络，大陆用户访问通常绕行**香港/日本/新加坡/美西**等境外节点，跨境延迟与晚高峰波动明显（第三方实测体感：小图 300ms–2s、几 MB 大图 2–5s 甚至更慢）。**属第三方行业资料，非官方 SLA** | 第三方 S11（行业资料，权威级别低于官方） |
| 备案要求 | 普通 Cloudflare 全球网络 + 境外源站：域名解析在 Cloudflare 侧，**通常不触发国内 CDN 备案要求**，但也享受不到国内节点；要走境内加速则必须 China Network + ICP 备案。是否需为本项目域名做 ICP，取决于主体与接入方式，须甲方确认 | 官方 S8 + 第三方 S11 |
| 稳定性风险 | 跨境链路拥塞、运营商差异、晚高峰抖动；无境内节点时音视频首屏与拖动体验不可控；官方免费套餐无 Uptime SLA | 第三方 S11（非官方） |

**与腾讯云 COS+CDN 对比（本项目原评审建议方案）**

| 维度 | Cloudflare R2 | 腾讯云 COS + CDN | 判定 |
|---|---|---|---|
| 大陆访问延迟 | 绕境外节点，延迟/波动较大（第三方） | 境内节点，延迟低、稳定 | **COS 明显优**（大陆用户场景） |
| 合规 / 备案 | 境内加速需 Enterprise + ICP + IPv6；普通账户无境内节点 | 国内 CDN 加速域名须 ICP 备案；内容审核/监管体系本土化 | COS 更贴合国内合规；R2 需额外签约成本 |
| 审图号 / 内容审核 | 与地图审图号无直接关系；音视频内容审核须另建（本项目"未审不分发"不变） | 同左 | 二者均不免除本项目审核义务 |
| 成本（egress） | 官方 egress 免费（有脚注条件） | 分发按 GB 计费（本轮假设 0.2 元/GB） | R2 理论省 egress；但若前置国内 CDN 回源 R2，国内 CDN 分发费照收 |
| 数据出境 | 对象存境外（区域由 Cloudflare 决定），涉数据出境合规须评估 | 境内区域，无出境问题 | **COS 更稳**（合规敏感场景） |

**URL**：https://developers.cloudflare.com/china-network/ （Last updated 2026-04-30）、https://www.cloudflare.com/network/ 、https://www.cloudflare.com/zh-cn/china-network/ （引用日期 2026-12-01，权威级别：**官方**）；第三方：https://www.779it.com/252.html 、https://www.16idc.com/provider-detail/cloudflare 、https://yanggc.blog.csdn.net/article/details/166371822 （引用日期 2026-12-01，权威级别：**第三方行业资料**）。

### 3.6 成本模型重算（基线 M=20h/月、DAU=5000、播放流量 675GB/月）

**公式（沿用 docs/18 §4.5⑦ / 评审 §4，全部标注来源）**
- `orig_GB/月 = M × 3600 × bitrate_orig(4Mbps) / 8 / 1024`；`var_GB/月 = M × 3600 × bitrate_var(2.8Mbps) / 8 / 1024`〔bitrate 为**假设**〕
- 月均存量 ≈ 月增量 × 6.5〔**假设**〕；播放次数 = DAU × 有播放占比(30%) × 30〔**假设**〕
- R2 存储计费 = max(0, 存量 − 10GB 免费) × $0.015〔单价**官方**，免费额度**官方**〕
- COS 存储费 = orig_avg×0.08 + var_avg×0.12〔单价**第三方博客假设，非官方报价**〕
- COS 分发 = 675GB × 0.20 元/GB〔用户本轮假设〕；回源 = 675GB × (1−90%) × 0.50 元/GB〔回源单价**假设**〕
- 汇率 1 USD = 7.2 CNY〔**假设**，签约前按实时汇率替换〕

**基线计算**

| 量 | 值 |
|---|---|
| orig 增量 | 20×3600×4/8/1024 ≈ **35.2 GB/月**；月均存量 ≈ **228.5 GB** |
| var 增量 | 20×3600×2.8/8/1024 ≈ **24.6 GB/月**；月均存量 ≈ **160.0 GB** |
| 合计存量 | ≈ **388.5 GB-month** |
| 播放次数 | 5000×0.3×30 = **45,000 次/月**；按 5 请求/次 ≈ **225,000 Class B/月**（远低于免费 1000 万次） |

| 成本项 | Cloudflare R2 | 腾讯云 COS + CDN | 性质 |
|---|---|---|---|
| 存储 | (388.5−10)×$0.015 ≈ **$5.7 ≈ 41 元/月** | 228.5×0.08 + 160×0.12 ≈ **37.5 元/月** | R2 单价官方 / COS 单价第三方假设 |
| Class A（写/上传） | 20h 音视频上传 ≈ 几十～几百次 < 100 万免费 → **$0** | 含在存储/请求内，忽略 | R2 免费额度官方 |
| Class B（读/GetObject） | 22.5 万次 < 1000 万免费 → **$0** | — | R2 免费额度官方 |
| Egress / 分发 | 675GB **$0**（egress free，有脚注条件） | 675×0.2 = **135 元/月** | R2 官方 / COS 用户假设 |
| 回源 | 无独立回源费（egress 免费） | 67.5GB×0.5 ≈ **33.8 元/月** | COS 假设 |
| 请求费 | ≈0 | ≈0.2 元 | 假设 |
| **月合计** | **≈ 41 元/月** | **≈ 206 元/月** | — |
| **差额** | **R2 每月省约 165 元（约 80%）** | — | 差额主要来自 egress + 回源 |

**必须同时给出的三个限定条件**
1. **R2 的 $41 里存储费是真金白银**，不是"零元"；免费额度只有 10GB-month，本项目一上线就超出。
2. **若前置国内 CDN 回源 R2 以改善大陆体验，国内 CDN 的分发费照收**，此时 R2 的 egress 免费优势被削弱——"R2 做源 + 国内 CDN 做边"是折中架构（第三方 S11 建议），但成本需重新按国内 CDN 报价计算（**未核实**）。
3. **COS 的 0.2/0.5/0.08/0.12 元单价全是假设值**，不是官方报价；签约前必须以厂商报价替换（沿用评审 §4 结论：真正成本来自授权采购 + 人工审核 + 送审，而非对象存储字节）。

### 3.7 来源清单（引用日期均 2026-12-01）

| # | URL | 页面更新时间 | 权威级别 | 用途 |
|---|---|---|---|---|
| S1 | https://developers.cloudflare.com/r2/pricing/ | 2026-10-30 | **官方** | 免费额度、单价、egress free、取整规则 |
| S2 | https://developers.cloudflare.com/r2/api/s3/api/ | — | **官方** | S3 endpoint、region auto、Multipart |
| S3 | https://blog.cloudflare.com/zh-cn/r2-open-beta | — | **官方博客** | SigV4 认证、bucket 默认私有 |
| S4 | https://developers.cloudflare.com/r2/buckets/public-buckets/ | 2026-11-12 | **官方** | CDN、自定义域名、缓存、r2.dev 限流 |
| S5 | https://developers.cloudflare.com/r2/buckets/cors/ | 2026-09-23 | **官方** | CORS 配置 |
| S6 | https://developers.cloudflare.com/r2/platform/limits/ | 2026-10-30 | **官方** | 对象/分片上限、r2.dev 限流、REST 限流 |
| S7 | https://developers.cloudflare.com/cache/troubleshooting/mp4-videos-on-ios-and-safari/ | — | **官方** | Range/Safari MP4 ETag 坑 |
| S8 | https://developers.cloudflare.com/china-network/ | 2026-04-30 | **官方** | China Network = Enterprise 独立订阅、ICP、IPv6 |
| S9 | https://www.cloudflare.com/network/ | — | **官方** | Mainland China 36 城市节点列表 |
| S10 | https://www.cloudflare.com/zh-cn/china-network/ | — | **官方** | 与京东云合作 30+ 城市 |
| S11 | https://www.779it.com/252.html ；https://www.16idc.com/provider-detail/cloudflare ；https://yanggc.blog.csdn.net/article/details/166371822 | — | **第三方行业资料** | 大陆访问绕境外节点、延迟体感、备案解释 |
| S12 | https://lbs.amap.com/api/jsapi-v2/guide | 2025-06-18 | **厂商官方** | securityJsCode 两种方式、代理推荐 |

---

## 4. 高德 key 下发方案：可行性、安全边界与官方机制兼容性

### 4.1 用户决策与官方机制的张力（必须先讲清事实）

用户要求：**前端要使用 key 时，由后端 API 接口提供密文，前端解密**。
高德官方事实（S12）：
1. **JS API Key 在设计上就是要下发到浏览器的**——它以明文写在 `<script src="https://webapi.amap.com/maps?v=2.0&key=...">` 里，任何打开页面的人都能在网络请求中看到；它**不是秘密**，高德靠**域名白名单**限制滥用。
2. **安全密钥 securityJsCode 才是"应当服务端持有"的那个值**。官方给两种用法：
   - **明文方式**（`window._AMapSecurityConfig = { securityJsCode: "..." }`）——官方明确"**不建议在生产环境使用（不安全）**"；
   - **代理服务器转发**（`serviceHost: "你的域名/_AMapService"`）——官方"**强烈建议使用（安全）**"，securityJsCode 由 Nginx/Node 在服务端以 `&jscode=` 追加到代理请求，**前端永不接触 securityJsCode**。
3. 2021-12-02 之后申请的 key **必须配对 securityJsCode 使用**。

### 4.2 三条可行路径与推荐

| 路径 | 做法 | 与官方机制兼容性 | 安全边界 | 结论 |
|---|---|---|---|---|
| **A（推荐）** | 后端密文 API 只下发 **JS API Key**（密文→前端解密）；**securityJsCode 永不下发前端**，由服务端代理 `_AMapService` 在后端追加 jscode | **完全兼容官方"代理转发"强烈建议** | key 本就公开，域名白名单兜底；securityJsCode 严格留服务端 | **采纳**：满足"后端 API 提供 key + 前端解密"的字面要求，且不破坏官方安全模型 |
| **B（用户字面全量下发）** | 后端密文 API 同时下发 key 与 **securityJsCode**，前端解密后写 `securityJsCode` | 技术上可行（等于官方"明文方式"），但**官方明确不推荐生产使用** | **无提升**：解密后 jscode 在浏览器内存/DOM，DevTools 可定位；等于把服务端密钥公开化 | **不推荐**；若用户坚持，须书面确认风险 |
| C（后端代理一切） | 前端既不持 key 也不持 jscode，所有高德请求走 `/api/map/proxy` 后端代理 | 与"前端要使用 key 时由后端提供密文"的场景不完全对应（前端无需 key） | 最高 | 仅在未来要隐藏 key 存在时考虑；JS API 脚本仍需公开 key，实际不可行 |

**推荐落地（路径 A）的信号流**：
1. `GET /api/map/sdk-config`（KM_API，带 loading + `X-Trace-Id`）→ 后端 `secretBox.load('map')` 读密文箱 → 返回 `{provider:'amap', scaleMode:'standard', keyCipher:'<密文>', keyMode:'server-decrypt'}`。
2. 前端解密得到 **JS API Key**（公开值），用于 `<script src="...&key=...">`；解密逻辑仅防代码库硬编码/静态扫描。
3. 前端设 `window._AMapSecurityConfig = { serviceHost: window.location.origin + '/_AMapService' }`，**不设 securityJsCode**。
4. 后端新增 `/_AMapService/v4/map/styles` 与 `/_AMapService/` 两条代理（Nginx 或 Fastify 等价实现），在服务端追加 `&jscode=<密文箱中的 securityJsCode>` 后转发 `webapi.amap.com` / `restapi.amap.com`；多个 key 时按 key 映射不同 jscode。
5. 脚本加载失败 / key 鉴权失败 / 5s 未 ready → 幂等回退 offline；`map_sdk_fallback` 埋点带 trace。

### 4.3 真实安全边界（必须如实写明，不得夸大）

- **"加密下发"防的是代码库硬编码、仓库扫描、静态审计**；**不防运行时抓取**。前端一旦解密，key 即在浏览器 JS 内存中，DevTools/网络面板可见。
- **真正的安全边界是高德侧的两道配置**：①**域名白名单**（控制台绑定部署域名，非白名单域名调用被拒）；②**配额与用量告警**（控制台设置日/月配额阈值与告警，异常调用及时止损）。
- **securityJsCode 的服务端持有**是第二道防线：路径 A 下它从不进入浏览器，泄漏面最小。
- **因此 PRD 明确禁止**如下表述："密文下发即安全""前端解密后 key 不外泄""已消除 key 泄漏风险"。正确表述：**"密文下发降低静态泄漏面；运行时安全依赖域名白名单 + 配额告警 + securityJsCode 服务端代理"**。

### 4.4 必须配置的高德侧项（SDK 轨启用前完成）

| 项 | 配置要求 | 责任方 | 阻塞 |
|---|---|---|---|
| 域名白名单 | 控制台为 JS API Key 绑定部署域名（含测试/生产域名），非白名单拒绝 | 甲方（key 主体） | 阻断 SDK 轨启用 |
| 配额与告警 | JS 图面初始化配额、搜索接口日配额设阈值与告警；超限有通知 | 甲方 + 运维 | 阻断"安全边界"验收 |
| 商用授权 | 企业主体认证 + 商用授权（高德费用/流程**未核实**，须商务确认） | 甲方/商务 | 阻断正式商用 |
| 审图号 | 本平台送审（20+10 工作日 + 每 6 个月备案），未取得前占位串**不冒用** | 甲方 | 阻断正式上线 |
| key 用途确认 | 两个 hex 值顺序：第一个 JS API Key、第二个 securityJsCode（**待用户在配置工具中确认**）；密文箱指纹见后端配置 | 用户 | 阻断 SDK 轨启用 |

---

## 5. 需求池 P0 / P1 / P2（分「本轮立即实施」与「需外部前置」）

### 5.1 本轮立即实施（不依赖外部前置，工程师可开工）

| 优先级 | 需求 | 验收要点 |
|---|---|---|
| **P0** | B2 采集来源改造：白名单 RSS/论坛 + 抖/B/快手工链接索引；三键生成 + 热度 Top20 + 唯一键 + 下架通道 | §2.1 验收口径全绿 |
| **P0** | B3 封面展示：法务结论前即展示；白名单 `cover_url`；门禁三条件；视频/音频不落地 | §2.2 验收口径全绿 |
| **P0** | A5 后端密文 API：`GET /api/map/sdk-config` 返回 key 密文 + 前端解密；`/ _AMapService` 代理骨架（securityJsCode 服务端持有） | §4.2 路径 A；全库无明文 key |
| **P0** | SDK 适配器契约（amap）：`toProviderLngLat/normalizeZoom/enforceCompliance/unwrapClick` + 坐标迁移 + 幂等回退 | §2.3 验收口径；默认 offline |
| **P0** | R2 存储适配器：九方法契约（§4.5.1）；`ASSET_STORAGE_PROVIDER=none|r2`；`exists()` 查远端 | §2.4 验收口径；`none` 默认不变 |
| **P0** | 风险承担声明与复核节点写入文档体系（本文 §1.1） | 商用满 1 个月复核清单 |
| **P1** | R2 桶区域/计费标签/对象键规范固化；内容审核"未审不分发"流程 | 12 项不可后补冻结 |
| **P1** | P1 单 MP4/AAC + Range + 封面 + 转写摘要的首屏三段式 | 首帧 P75 ≤2s（4G 弱网） |
| **P2** | P2 两档 HLS（360/720）+ 预热 + 雪碧图；`capabilities()` 差异矩阵 | 有真实播放量后再上 |
| **P2** | 成本公式可观测化（命中率 `X-Cache-Lookup` 采样、请求量/存储量月度对账） | §3.6 公式可复算 |

### 5.2 需外部前置（依赖用户提供 / 签约，到位后立即实施）

| 优先级 | 外部前置 | 依赖谁 | 阻塞什么 | 到位后动作 |
|---|---|---|---|---|
| **P0** | 高德两个 key 的用途确认（第一个 JS API Key / 第二个 securityJsCode）+ 密文箱写入 | **用户**（配置工具确认） | A5 + SDK 轨启用 | 写 `.secrets/map.enc.json`，接路径 A |
| **P0** | 域名白名单 + 配额告警配置 | **甲方**（key 主体） | SDK 轨"安全边界"验收 | 控制台配置，`MAP_PROVIDER=amap` |
| **P0** | R2 账号 / 桶创建 / Access Key（最小权限）/ 桶区域 | **用户 + 商务** | R2 真实接入 | 写密文箱，接 R2 适配器 |
| **P0** | 自定义域名（生产用，非 r2.dev）+ Cloudflare zone 接入 | **用户** | R2 生产分发 / Range / CORS | 域名接入 + Cache Rules |
| **P1** | 审图号送审启动（20+10 工作日 + 每 6 个月备案） | **甲方/用户** | 正式上线 | 取得后替换占位串，不冒用 |
| **P1** | 高德企业认证 / 商用授权费用与流程（未核实） | **甲方/商务** | 正式商用 | 完成授权后启用 |
| **P1** | 抖/B/快条款原文 + "2025 某案"案号取证（未核实） | 官方页面 + 法务检索 | 商用满 1 个月复核 | 取得原文/案号后定稿 |
| **P1** | CDN 厂商官方报价（R2 脚注条款、COS 单价）替换假设 | **厂商商务** | 预算定稿 | 用官方报价重算 §3.6 |
| **P1** | 大陆访问方案决策：直连 R2 / R2 做源 + 国内 CDN / China Network（Enterprise + ICP） | **用户 + 商务** | R2 接入架构定稿 | 按决策重算成本与合规 |
| **P2** | 封面外链来源白名单（域名清单） | **用户/运营** | B3 封面渲染白名单 | 写入配置 |
| **P2** | 楼栋 ↔ `material_id` 几何—POI 匹配数据 | 用户/运营 | 楼栋详情闭环（命中率 ≥95%） | 导入匹配表 |

---

## 6. 待确认问题（需用户/甲方回复后关闭）

| # | 问题 | 为什么必须确认 | 建议默认值（未确认前按此执行） |
|---|---|---|---|
| Q1 | **R2 账号 / 桶 / 自定义域名由谁提供？** 桶区域选哪个？Access Key 权限范围？ | 阻断 R2 真实接入；区域真不可后补（12 项 #10），跨区迁移与数据出境成本高 | 用户/商务提供账号与桶；区域先冻结，**待大陆访问方案决策后定**；Access Key 仅给单桶最小权限 |
| Q2 | **两个 hex 值的用途确认**：是否第一个 JS API Key、第二个 securityJsCode？是否已在密文箱写入？ | 阻断 A5 + SDK 轨；写反则鉴权失败 | 按文档头顺序约定；**明文不进任何文档/代码/回传**，仅写"指纹见后端配置" |
| Q3 | **封面外链来源白名单**：允许哪些 `cover_url` 域名渲染？ | 阻断 B3 封面渲染的安全边界 | 仅白名单域名；未确认前用最小集（平台官方 CDN 域名），非白名单不渲染 |
| Q4 | **审图号送审何时启动、谁启动？** | 20+10 工作日 + 每 6 个月备案，阻断正式上线 | 立即启动；未取得前保持占位串，不冒用厂商号/腾讯格式号 |
| Q5 | **key 下发是否接受路径 A**（只下发公开 Key，securityJsCode 走服务端代理）？还是坚持路径 B（前端解密 securityJsCode）？ | 决定 `sdk-config` 最终契约与安全边界表述 | 采纳路径 A；若坚持 B 须书面确认风险并接受官方"不安全"定性 |
| Q6 | **商用满 1 个月复核的具体日期与责任人？** | §1.1 风险承担声明的落地节点 | 商用上线日 + 30 天；责任人由甲方指定 |
| Q7 | **大陆访问方案**：直连 R2 / R2 做源 + 国内 CDN / China Network（Enterprise + ICP）？ | 决定 R2 架构、成本模型与合规口径 | 未确认前按"直连 R2 + 明确风险告知"；境内加速需求出现时再评估 Enterprise |

---

## 7. 一句话结论

**本轮按用户拍板把四项能力从"待办"推进到"可实施"：B2 按评审建议改来源、B3 法务结论前即展示封面（风险由用户承担、1 个月后复核、两条底线保留）、A5 走后端密文 API + 前端解密（推荐 securityJsCode 仍留服务端代理，安全边界靠域名白名单 + 配额告警）、音视频接入指定 Cloudflare R2。R2 的 egress 免费属实但免费额度 ≠ 永久免费、存储仍计费，且大陆访问绕境外节点、境内加速需 Enterprise + ICP——成本基线 R2 约 41 元/月 vs COS+CDN 约 206 元/月，差额主要来自 egress，但一旦前置国内 CDN 则该优势被削弱。**

> 文档结束｜产品经理 许清楚｜2026-12-01｜只出文档，未改任何代码/配置/密钥。
