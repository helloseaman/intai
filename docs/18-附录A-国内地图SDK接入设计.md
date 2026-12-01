# 英太文脉 · 增量架构设计附录 A · 国内地图 SDK 接入设计

| 项 | 内容 |
|---|---|
| 文档版本 | **v1.1**（自包含附录，配套 `docs/18-增量架构设计与任务分解.md`；v1.1 覆盖 v1.0） |
| 日期 / 架构师 | 2026-11-30｜高见远（Gao / Bob） |
| 本版修订依据 | 独立技术评审报告（2026-11-30）A-1/A-2/A-3/A-4/A-5/A-6/A-7/A-8/A-9/A-10 及 §3 对照表 #8；仅修评审指出项，待决策项不拍板 |
| 触发决策 | **用户已定稿（团队负责人 2026-12-01 转达）**：楼栋数据源由"方案 D（离线 + 自有楼栋 GeoJSON）"改为**接入国内地图 SDK**；详情入口维持 docs/18 §3 方案②不变；本轮先做"地图楼栋 + 详情新 tab"，采集与音视频只交方案、暂不落地运行时代码。 |
| 上游依据 | `docs/17-增量需求PRD与行业范例.md`、`docs/18-增量架构设计与任务分解.md`、`docs/16-前端视觉重设计方案.md`、`docs/05-架构设计与任务分解.md`、`1. 需求BRD.md` |
| 范围 | **只出设计文档，不改任何代码**；三家数据均来自官方开放平台文档检索（引用日期 2026-11-30），配额等以官方页面为准、查不到标「未核实，需申请时确认」 |
| 铁律继承 | 中文注释/中文备注、loading 收口、前后端一体 trace、合规署名与地图要素不可丢、密钥密文化（AES-256-GCM）、不因本机环境否决选型 |

> **覆盖关系声明**：本附录**推翻** `docs/18` §0.2 中 Q2 的默认假设（"本轮不引入 SDK、按方案 D"）以及 §2.7 中方案 B 的"待用户决策"状态——用户已明确选择接入 SDK。本附录定义新的地图楼栋技术基线。`docs/18` 其余章节（§3 详情新 tab、§4 采集与音视频、§7 任务分解中 T03/T04/T05、Q1/Q3/Q5/Q6/Q7）继续有效；`docs/18` §2 的**比例尺读数、LOD、楼栋 GeoJSON schema、trace/合规铁律**作为可复用资产被本附录继承（SDK 模式下楼栋几何由厂商提供，自有 GeoJSON 降级为"补充标注"通道）。

---

## 1. 厂商选型对比表（逐项，引用日期 2026-11-30）

> 数据均取自三家官方开放平台检索结果；页面自身显示的更新时间单独标注。凡官方未在公开页面给出确定数字的，标 **「未核实，需申请时确认」**——**不凭记忆写死**。

| 对比维度 | 高德地图 JS API 2.0 | 百度地图 JS API（GL 4.0） | 腾讯位置服务 JS API GL |
|---|---|---|---|
| **楼栋级 POI / 建筑轮廓** | 建筑楼块图层 `AMap.Buildings`，独立图层、`zIndex/heightFactor`，3D 楼块；室内图 `showIndoorMap`+`indoor_create`。来源：`https://lbs.amap.com/api/jsapi-v2/guide/layers/official-layers`（**官方页脚"最后更新时间：2024年10月25日"**，S1；引用日期 2026-11-30）、`https://lbs.amap.com/demo/javascript-api-v2/example/personalized-map/building-style` | 3D 楼块默认开启，`map.setDisplayOptions({building:false})` 可关闭；POI 显隐 `poi/poiIcon/poiText`；GL 版支持 3D 棱柱、带高度点、室内图。来源：`https://lbsyun.baidu.com/docs/jsapi?title=jsapi4/guide/concept/render-order`、`https://lbsyun.baidu.com/index.php?title=jspopularGL` | L4 建筑（2D/3D）由 `baseMap.buildingRange` 控制，需 `features` 含 `building2d/building3d`；默认 `[16.5,20]`，`enableExtendZoom` 最高 25（低于 14.5 按 14.5 处理）。来源：`https://lbs.qq.com/article?id=1247`、`https://lbs.qq.com/webDemoCenter/jsAPI/map/MapOperation/buildingRange` |
| **缩放级别 / 20m 尺度** | JS API 2.0 zoom 范围 **[2,20]**；楼块有效级别 **[17,20]**（S1）；标准 18 级≈0.596 m/px；zoom 扩展至 [2,20]（S3）。来源：`https://lbs.amap.com/api/jsapi-v2/guide/layers/official-layers`、`https://lbs.amap.com/api/javascript-api-v2/api/javascript-api-v2/guide/amap-massmarker/api/javascript-api-v2/guide/amap-massmarker/mass-marks`（真实可访问 URL，替换 v1.0 含字面 `...` 的占位符）。**统一口径：20m 比例尺 ≈ Z17–18（标准墨卡托，纬度 28°，0.5–1 m/px；0.5m/px≈Z18.1、1m/px≈Z17.1）**，楼块有效级别 [17,20] 覆盖该区间 | JSAPI 支持 **3–21** 级；以 18 级 1 m/px 为基准，`分辨率=2^(18−zoom)`；`Z_百度≈Z_标准+0.75`，21 级 0.125 m/px=车道级。来源：`https://lbsyun.baidu.com/docs/jsapi?title=jsapi4/guide/concept/zoom`（页面更新 2026/07/02，S7）。**统一口径同上：20m 比例尺 ≈ Z17–18（标准 Z）；百度 Z≈标准 Z+0.75，楼块可达** | 标准版 3–18、**GL 版 3–20**；L4 建筑 16–20（`buildingRange` 默认 [16.5,20]，低于 14.5 按 14.5，`enableExtendZoom` 最高 25，来源 S9）。来源：`https://lbs.qq.com/article?id=1200`、`https://lbs.qq.com/article?id=1229`、`https://lbs.qq.com/article?id=1247`。**统一口径同上：20m 比例尺 ≈ Z17–18，楼块可达**。注：S9 页尾自标"AI 润色输出，仅供参考"，权威级别低于 API Reference，数字待以 `https://lbs.qq.com/webApi/javascriptGL/glDoc/docIndexMap` 交叉校验（待办 P2） |
| **比例尺读数 API** | 提供比例尺控件 `AMap.Scale`（展示"当前层级和纬度下的比例尺"）。来源：`https://lbs.amap.com/api/jsapi-v2/guide/overlays/toolbar`（页面更新 2026/07/01）。**直接返回 m/px 的 getter：未核实，需申请时确认** | 官方已提供 `map.getZoomUnits()` 取当前层级分辨率值（S7，2026/07/02），另有 `map.getZoom()`；**不再标"未核实"**（报告 §3 对照表 #8）。本项目仍统一用 §3.2 公式自算、以该 getter 交叉校验 | GL 版有比例尺能力；**具体 m/px getter：未核实，需申请时确认**。来源：三家官方控件文档 |
| **Web 服务 API 配额（引用页面数字，2026-11-30）** | 基础服务（坐标/地理编码等）个人 **15 万次/月**、企业 **300 万次/月**、技术服务许可 900 万次/月；基础搜索个人 5000/月、企业 5 万/月；搜索 4 接口个人 100/日、企业 1000/日、商用 10000/日；JS 图面初始化个人 150 万/月、企业 3000 万/月。来源：`https://lbs.amap.com/pages/base_service_price`、`https://lbs.amap.com/news/search-interface-adjustment/`。**注：配额与计费随策略调整，签约前以控制台为准** | 认证企业用户获得更高配额（官方 FAQ 明确"认证企业更高配额"）；**具体 JS API 日/月配额数字：未核实，需申请时确认**。来源：`https://lbsyun.baidu.com/index.php?title=jspopular/guide/introduction` | WebService 默认 **1 万次/日/接口/Key、并发 5 次/秒/接口/Key**；地点搜索个人 200/企业 2000/商业授权 50000（每日 PV）；一个账号最多 5 个 Key。来源：`https://lbs.qq.com/faq/accountQuota/faqQuota`（S10，真实可访问；替换 v1.0 含字面 `...` 的占位符）、`https://lbs.qq.com/dev/console/quotaImprove` |
| **商用授权** | 个人认证开发者限研发/测试/学习场景；营运企业主体需企业认证；超限后按流量包/余额计费（基础地图定位 3 元/万次起，分级折扣）。**具体商用授权书要求：未核实，需申请时确认**。来源：`https://lbs.amap.com/faq/account/certification/39670`、`https://lbs.amap.com/upgrade` | 盈利性企业商业使用**需事先取得商用授权书面许可**，**费用 5 万元/年（含税）**、授权对象为公司主体、有效期 1 年、电子表单审核 3–5 工作日；认证与商用授权无直接关联。来源：`https://lbsyun.baidu.com/index.php?title=模板:FAQ-authorization`（页面更新日期见页脚） | 企业/非公益组织持续使用**必须办理商业授权许可**；企业认证后有最长 **180 天"企业开发者-技术公益"测试额度**，正式上线需商业授权，未按时办理将停止调用；商业授权后额度默认提升，配额在腾讯云控制台采买。来源：`https://lbs.qq.com/faq/accountQuota/faqQuota`。**授权费用：未核实，需申请时确认** |
| **审图号 / 合规责任** | 厂商底图自带审图号并在图面展示；**本项目仍需按《地图审核管理规定》对"向社会公开的地图"履行送审义务**，审核通过取得审图号后在地图页面左下角标注。来源：`docs/17` §2.1-9/10（自然资源部地图审核服务指南 2023/02/13；规范 APP 登载使用地图通知 2024/05/11） | 同左：厂商底图合规由厂商承担，**本项目页面合规署名/审图号标注义务不因换 SDK 免除** | 同左：厂商提供审图号，**本项目仍需左下角标注并履行送审/备案** |
| **离线 / 私有化** | **JS API 为在线服务，明确不支持离线/脱机，官方不提供离线部署**；有离线需求须提交商务工单；移动端 SDK 有离线底图包（仅底图，定位/搜索/导航仍需在线）。来源：`https://lbs.amap.com/faq/js-api/map-js-api/create-project/43351`、`https://lbs.amap.com/faq/advisory/others/39843` | **在线服务，需 ak 联网**；**JS API 私有化/离线能力：未核实，需申请时确认**（SDK 类有离线地图能力，Web 端不适用） | **在线服务，需 key 联网**；**私有化/离线能力：未核实，需申请时确认**。来源：三家官方 FAQ |
| **SDK 体积 / 集成方式** | JS API 2.0 WebGL 引擎，异步按需加载插件（`AMap.plugin([...], cb)`）；脚本 URL 带 key + `plugin=...`；体积**未核实，需申请时确认**。来源：`https://lbs.amap.com/api/jsapi-v2/guide/overlays/toolbar` | GL 版 WebGL 渲染，异步加载支持 `callback` 参数；`https://api.map.baidu.com/api?v=...&ak=...&s=1`；体积**未核实，需申请时确认**。来源：`https://lbsyun.baidu.com/index.php?title=jspopular/guide/introduction` | GL 版 `new TMap.Map()`，脚本带 key；标准版 2D、GL 版 3D 为独立引擎；体积**未核实，需申请时确认**。来源：`https://lbs.qq.com/article?id=1200` |

### 1.1 推荐结论

**推荐：高德地图 JS API 2.0（首选），腾讯位置服务 GL（备选），百度 GL（第三）。**

理由（对齐本项目实际）：
1. **楼栋能力直接命中**：`AMap.Buildings` 楼块图层有效级别 `[17,20]`、`zoom [2,20]`，覆盖"20m 比例尺 ≈ Z17–18（标准墨卡托，纬度 28°，0.5–1 m/px）"口径；腾讯 `buildingRange [16.5,20]` 同样可用但需配 `features:['building2d/3d']`。
2. **合规与配额透明**：高德公开了分级月配额与单价（企业认证 JS 图面初始化 3000 万次/月），配额/计费可预算；腾讯 Web 服务默认配额最低（1 万/日/接口）且强制商业授权；百度商用授权明示 5 万/年（含税），成本最高且不因认证减免。
3. **与现有代码亲和**：`js/vector-map.js` 已有 `focusPoint/zoomAt/LOD/标注避让/比例尺读数` 抽象，高德 `AMap.Map` 的 `setZoom/setCenter/zoom` 事件可一一映射，改造量可控；`AMap.Scale` 控件可作为比例尺读数交叉校验。
4. **离线回退必然性**：三家 JS API 均为在线服务（高德官方明确不提供离线部署），因此**无论选哪家，离线 DataV 矢量回退都是必需的兜底**，与本项目"无 key 时离线运行不退化"铁律一致。

> 未决项（不阻塞本轮骨架）：若甲方已有某厂商 Key/商务协议或法务对某家授权条款有偏好，可切换 provider；本附录的 `MAP_PROVIDER` 开关（§3.1）保证切换成本仅为配置 + 适配层。

---

## 2. 合规硬约束清单（换 SDK 后谁承担）

> 依据：`docs/17` §2.1-9/10（自然资源部《地图审核服务指南》2023/02/13、《规范 APP 登载使用地图通知》2024/05/11）、`docs/16` §5.4、`docs/18` §8、`1. 需求BRD.md` §9。

| # | 合规要素 | 厂商承担（底图自带） | 本项目仍需承担（绝不能丢） |
|---|---|---|---|
| C1 | **公开地图送审** | 厂商底图已通过审核并提供审图号 | **本项目不能免除**：向社会公开的地图须送审，审核通过取得**本平台审图号**后使用；未送审前，审图号位置保持现有占位字符串，**不得冒用厂商号或腾讯格式号** |
| C2 | **审图号左下角标注** | 厂商图面自带其审图号 | 本项目合规署名（`index.html:27`、`vector-map.js:15` 的 `ATTRIBUTION_TEXT`）**逐字不改**；取得本平台审图号后按规范标注于页面左下角，有效期 **2 年**，到期复审 |
| C3 | **每 6 个月新增标注备案** | 厂商底图更新由厂商备案 | 本项目新增/变更自有标注（楼栋 POI、路线、知识点）须每 6 个月备案；SDK 模式下自有标注走 `data-material-id` 关联，需保留可审计的标注清单 |
| C4 | **"中国台湾/中国香港/中国澳门"显示名** | 厂商底图按国标显示 | 本项目自有图层/图例/抽屉文案若涉及地名，沿用 `REGION_ALIAS`（中国台湾/中国香港/中国澳门），`data-adcode` 绑定不动；**不得因换 SDK 改为"台湾/香港/澳门"** |
| C5 | **十段线 / 南海诸岛完整性** | 厂商标准底图含十段线/南海诸岛 | **必须保留**：现有离线矢量中的 `JD_ADCODE='100000_JD'` 十段线与南海诸岛要素是合规底线；SDK 模式下若厂商底图已含则保留厂商图面，但**离线回退分支必须继续渲染这二者**；切换到 SDK 时由 `MapProvider.enforceCompliance()` 按厂商参数映射实现（**`showOversea` 是腾讯专有参数，高德/百度无此参数，不得当作通用开关**），不得因隐藏要素导致缺失（A-2） |
| C6 | **合规署名与免责** | 厂商图面署名 | `ATTRIBUTION_TEXT`/`index.html:27` 字符串逐字不改；footer 法律文案（隐私/未成年人保护）保持；新增 SDK 供应商署名由甲方/法务审定后补充，**不覆盖原文** |
| C7 | **`material_valid=false` 不展示** | 与厂商无关 | 铁律不变：后端 40401 → 详情页空态，`material_detail_view` 不上报有效 view |
| C8 | **无境外瓦片** | 厂商为中国境内合规服务 | 严禁引入 OSM/Mapbox/Google/境外 Bing；引入 SDK 后仍需保证**不产生境外瓦片请求**（含厂商海外节点配置）；合规开关由 `MapProvider.enforceCompliance()` 分厂商落地：腾讯 `showOversea:false`，高德/百度用其境内服务配置且不设不存在的同名参数，offline 轨仅用本地矢量（A-2） |

> **审计口径**：任何 SDK 接入分支都不得删除/改写 C1–C8 对应的 DOM 与常量；QA 逐条比对 `index.html:27` 与 `vector-map.js:15` 字符串哈希。

---

## 3. 技术方案：在线 SDK 优先 + 离线矢量回退（双轨）

### 3.1 总体架构与模式开关

```mermaid
flowchart TB
  A["index.html 启动"] --> B["config.js: MAP_PROVIDER<br/>offline|amap|baidu|tencent<br/>默认 offline"]
  B -->|"GET /api/map/sdk-config（KM_API，带trace+loading）"| C["后端 secretBox.load('map')<br/>读 .secrets/map.enc.json（AES-256-GCM）"]
  C --> D{"provider 有效<br/>且 key 可用<br/>且网络可达?"}
  D -->|"是"| E["动态注入 SDK script（带 key）<br/>new AMap.Map / BMap.Map / TMap.Map"]
  D -->|"否/失败/超时"| F["离线回退：现有 VectorMap.init<br/>DataV 省界 + 十段线 + 南海诸岛"]
  E --> G["SDK 楼块 Buildings<br/>Z17–18 楼栋轮廓（20m 比例尺）"]
  E --> H["自有标注层 LabelMarker<br/>extData.material_id 绑定"]
  F --> I["自有 GeoJSON 楼栋标注<br/>（docs/18 §2.5 局部米制视口）"]
  G --> J["统一比例尺读数组件<br/>自算 m/px（两轨同口径）"]
  H --> K["点击 → openDetail / openMaterialDrawer<br/>（docs/18 §3 新 tab 链路）"]
  I --> K
  J --> L["KM_API：所有 POI 数据请求<br/>loading + X-Trace-Id 不破坏"]
  K --> L
```

**模式开关**：`config.js` 新增 `MAP_PROVIDER = process.env.MAP_PROVIDER || 'offline'`，取值 `offline|amap|baidu|tencent`；默认 **offline**（无 key 也能跑）。SDK 适配器置于新目录 `demo/frontend/js/map-adapters/{amap,b.baidu,tencent}.js`（后端不引入 SDK 依赖，仅前端动态加载脚本）。

### 3.2 前端集成点（精确文件/行号 / 函数）

| # | 文件与位置 | 改动 |
|---|---|---|
| F1 | `demo/frontend/index.html:103-107` 脚本区 | **不静态写死 SDK 脚本标签**；由初始化逻辑按 provider 动态创建 `<script>`（key 经接口下发，见 F4）。保留 `api.js → vector-map.js → index.js` 顺序，新增 `map-adapters/*.js` 于 `index.js` 之前按 provider 异步注入 |
| F2 | `demo/frontend/js/index.js:45-63` `initMap()` | 改为"先探测 provider → SDK 优先、失败回退"：`initMap()` 内先 `await api.get('/api/map/sdk-config')`，按返回 provider 调 `map-adapters` 的 `initSdkMap()`；**任何异常（key 无效/超时/网络失败）捕获后调用原 `window.VectorMap.init()` 回退**（`:47-60` 现有回退逻辑保留并复用） |
| F3 | `demo/frontend/js/vector-map.js:1081` `init()` / `:1117` 导出 | **不改内核**；作为 offline 模式的回退实现与合规署名/十段线常量真相源。新增导出 `ATTRIBUTION_TEXT/MAX_SCALE` 供 SDK 模式复用读数与署名 |
| F4 | `demo/frontend/config.js`（后端）:13 附近 | 新增 `MAP_KEY = process.env.MAP_KEY || secretBox.load('map') || ''`（沿用 `secretBox.load('ai')/:13`、`load('pg')` 模式；`.secrets/map.enc.json` 为 AES-256-GCM 密文，新增 `tools/set-map-key.js` 写入工具，参照 `tools/set-ai-key.js`）。**密钥不硬编码** |
| F5 | `demo/backend/routes/publicRoutes.js:23` 附近新增 `GET /api/map/sdk-config` | **安全边界待定：①公开 key + 域名白名单/配额告警 ②后端代理，前端不持 key（二选一，待决策）**，不替用户拍板（A-5）；删除"脱敏下发"表述——脱敏后的 key 无法初始化 SDK。未决策前该接口只返回 `{provider, scaleMode, keyMode:'undecided'}`，**不下发完整 key**；返回结构须中文 JSDoc；该请求走 `KM_API.get` 自动带 loading + X-Trace-Id。决策落地后再定 `key` 字段与是否新增 `/api/map/proxy`（列入 docs/20 待办 A5） |
| F6 | `demo/backend/data/store.js` / `store-pg-mirror.js` | 复用 `docs/18` T01 的 `getBuildings/upsertBuildings` 扩展点；SDK 模式下自有补充标注仍从 `GET /api/map/buildings` 读取（走 KM_API） |
| F7 | `demo/frontend/js/detail.js:15-17` / `index.js:419-430` | **不改**（详情新 tab 沿用 docs/18 §3；楼栋点击回调只调 `openDetailInNewTab(params)`） |

**SDK 楼栋 POI 点击与 `material_id` 绑定（三厂商适配）**：
- 高德：`new AMap.LabelMarker({position, extData:{material_id}}, ...)`，`marker.on('click', e => onBuildingClick(e.target.getExtData().material_id))`。
- 百度：`new BMapGL.Label(...)` 或带高度点，`label.addEventListener('click', ...)`，自定义字段存 `material_id`。
- 腾讯：`new TMap.MultiMarker({styles, geometries:[{position, properties:{material_id}}]})`，`marker.on('click', e => onBuildingClick(e.geometry.properties.material_id))`。
- 统一回调 `onBuildingClick(materialId)` → 复用 `index.js` 的 `openMaterialDrawer(...)或 openDetailInNewTab(...)`（docs/18 §3），**不新增跳转逻辑、不丢失 trace**。

**`MapProvider` 适配器契约（A-1/A-2，四件事必须显式实现，不得由"配置切换"隐式吸收）**：

| 方法 | 语义 | offline | amap | tencent | baidu |
|---|---|---|---|---|---|
| `toProviderLngLat(lng, lat)` | **自有标注坐标转底图坐标系；纠偏由本项目负责，厂商只纠偏自有底图** | WGS84→GCJ-02 | WGS84→GCJ-02 | WGS84→GCJ-02 | WGS84→GCJ-02→BD-09（入口为 GCJ-02→BD-09，见 `normalizeCoord`） |
| `normalizeZoom(z)` | 标准 Z ↔ 厂商 Z | 恒等（标准 Z） | 恒等（标准 Z） | 恒等（标准 Z） | `z + 0.75`（S7：`Z_百度≈Z_标准+0.75`） |
| `enforceCompliance()` | C5/C8 合规要素按厂商参数落地 | 本地矢量保留十段线/南海诸岛，不请求任何境外瓦片 | 无 `showOversea` 参数；用高德境内服务配置，保留其底图十段线 | `showOversea:false`，保留 `JD_ADCODE='100000_JD'` 要素 | 无 `showOversea` 参数；用百度境内配置，不产生境外瓦片 |
| `unwrapClick(event)` | 厂商事件对象归一化为 `{materialId, lng, lat}` | `event.target.dataset.materialId` | `e.target.getExtData().material_id` | `e.geometry.properties.material_id` | `e.target.material_id`（自定义字段） |

- 契约骨架共 10 个方法：`init/getZoom/setCenter/onBuildingClick/getMpp/destroy`（docs/18 附录A §5 原六项）+ 上表四项；`normalizeCoord` 作为 `toProviderLngLat` 的别名保留，语义相同。
- **坐标纠偏责任**：现状 `config.js:130` 明确"经纬度按种子数据标注未做坐标纠偏"，自有楼栋点位为 WGS84（`docs/18 §2.6`）。高德/腾讯中国区底图为 GCJ-02、百度为 BD-09；同一点未转换在 GCJ-02 底图上偏移约 300–600m（武汉黄鹤楼实算 ≈587m），楼栋级（10–30m 地物）完全失效。写入时以 `toProviderLngLat()` 转换后另存 `provider_coord`，`coord_system` 标记源坐标系（默认 `WGS84`）。
- `building_poi` 增两列（详见 `docs/18 §2.6`，每列中文备注）：`coord_system TEXT NOT NULL DEFAULT 'WGS84'`（源坐标口径）、`provider_coord JSONB`（按 provider 缓存的转换结果，形如 `{"amap":[lng,lat],"baidu":[lng,lat]}`）；`GET /api/map/buildings` 下发时按当前 provider 选用 `provider_coord`，无则实时转换。
- **验收（A-1）**：同一点在 offline 与 SDK 两轨的屏幕位置偏差 ≤10px；未按此契约转换的点位不得进入 SDK 轨自有标注层。

**比例尺读数统一（双轨同口径）**：
- 统一组件沿用 `docs/18` §2.3 的 `computeScaleReadout()` 与 `.vm-scale-readout/.vm-scale-bar`（自绘，视觉遵循 docs/16 token）。
- offline 轨：`mpp = 111320/(proj.scale×view.scale×cssFactor)`。
- SDK 轨：优先取厂商"当前缩放 + 纬度"自算 m/px（标准 Web 墨卡托 `156543.03×cos(lat)/2^z`；百度用其 `Z_百度≈Z_标准+0.75` 换算为标准 Z），并用 `AMap.Scale` 控件读数做交叉校验；百度可用官方 `map.getZoomUnits()` 取当前分辨率（S7）交叉校验，高德/腾讯直接 m/px getter 仍标"未核实，需申请时确认"，不强行调用未核实 API。
- 验收口径（A-8 统一）：`20m 比例尺 ≈ Z17–18`（标准墨卡托，纬度 28°，0.5–1 m/px；实算 0.5m/px≈Z18.1、1m/px≈Z17.1），读数与公式 `156543.03×cos(lat)/2^z` 反算误差 ≤10%；**不再使用 Z18–19 旧断言**。

**trace 与 loading 不被破坏**（铁律）：
- SDK 脚本为第三方静态资源请求，**不经过本系统后端**，不纳入本系统 trace（属厂商链路）；埋点标注 `vendor_request` 以豁免"全链路 trace/loading"验收（A-4）。
- 本系统自有请求一律走 `KM_API`：`GET /api/map/sdk-config` 探测配置、`GET /api/map/buildings` 取标注、素材查询/详情/埋点全部保留 `X-Trace-Id` + loading；**禁止为 SDK 单独新开裸 fetch**。
- 楼栋点击导致的素材请求与 `material_detail_view` 埋点与 offline 轨共用同一 trace 语义，PG `events.trace_id` 可查。

### 3.3 双轨切换状态机（失败降级判定）

| 条件 | 行为 |
|---|---|
| `MAP_PROVIDER=offline` 或无 key | 直接用 `VectorMap.init()`，功能与现网一致 |
| provider 有效 + key 下发成功 + 脚本 `onload` + 地图实例创建成功 | 使用 SDK；**自有标注纠偏由本项目 `MapProvider.toProviderLngLat()` 负责，厂商只纠偏其自有底图**（A-1） |
| 脚本加载失败 / key 鉴权失败 / 5s 内未 ready / 运行期异常 | **自动回退 offline**（`initMap()` catch 分支），并 `api.track('map_sdk_fallback', {provider, reason})` 埋点（不弹 loading 阻塞） |
| 网络离线（浏览器无网） | SDK 请求失败 → 回退 offline；自有 GeoJSON 楼栋标注仍展示（docs/18 §2.5） |

**回退状态机（A-3，幂等；"运行期异常"也走此链）**：

```text
provider.destroy()                    // 释放 SDK 自有 _nodes/_listeners
  → container.replaceChildren()      // 清容器残留 DOM（含厂商注入节点）
  → 清 SDK 全局引用                    // delete window.AMap / BMapGL / TMap 及实例引用
  → VectorMap.init()                  // offline 轨重建，署名/十段线/南海诸岛还原
  → api.track('map_sdk_fallback', {provider, reason})   // 带 trace，不弹 loading
```

> 现状 `vector-map.js:1055-1075` 的 `destroy()` 只清自有 `_nodes/_listeners`，不足以清厂商注入；因此必须先 `provider.destroy()` 再 `replaceChildren()`。**验收断言**：回退后 DOM 中合规署名元素**恰好 1 个**、点击/事件监听**恰好 1 套**（重复回退 3 次仍成立）；无白屏、无双署名、无点击双触发。

> **"无 key 时系统必须仍能离线运行且功能不退化"是硬验收项**，由默认 offline + 上述降级链保证。

---

## 4. 前置条件与阻塞项（逐项标注责任方）

| # | 前置项 | 责任方 | 状态 / 说明 |
|---|---|---|---|
| P1 | SDK Key 申请主体（企业/个人、账号归属、域名白名单） | **用户需提供/需申请** | 需甲方以企业主体申请并绑定部署域名；无 key 不阻塞本轮骨架 |
| P2 | 商用授权书（百度明示 5 万/年含税；腾讯强制商业授权；高德企业认证/商务工单） | **用户需提供/需申请** | 上线前必须完成；费用/流程以厂商商务为准，本轮只列待办不采购 |
| P3 | Web 服务 API 配额预算与采购 | **用户需提供/需申请** | 按 §1 引用页面数字估算；正式配额以控制台为准；未核实项申请时确认 |
| P4 | 本平台审图号（送审通过） | **用户需提供/需申请** | 未取得前沿用现有"待甲方送审"占位，**不得冒用** |
| P5 | 域名 **ICP 备案 + HTTPS 可达 + CSP `connect-src`/`script-src` 厂商域名白名单**（A-6） | **用户需提供/需确认** | 影响 SDK 轨是否启用；离线轨不依赖。P5 原仅写"无 CSP 拦截"，范围不足 |
| P6 | 合规署名/新增厂商署名的法务审定 | **用户需提供/需确认** | 原文逐字不改，新增内容单独补充 |
| P7 | 楼栋知识素材与 `material_id` 关联数据 | 用户/运营提供 | 无数据时 SDK 楼块可见但无自有素材绑定，需补关联 |
| P8 | 厂商 m/px getter、SDK 体积、离线部署可行性（高德已明确不支持） | **需申请时确认** | 已在 §1 标「未核实」；不阻塞骨架，按 §3.2 自算方案实现（百度 `getZoomUnits()` 已核实可用） |
| P9 | 楼块 ↔ `material_id` 的**几何—POI 匹配数据**（自有 POI 精确落入厂商楼块） | 用户/运营提供 + 后端适配 | 厂商楼块不自带 `material_id`；精度要求高于"5 位小数"，验收**楼块点击命中率 ≥95%**（A-6），否则楼栋详情闭环只是纸面 |
| P10 | 审图号送审周期 **20 工作日（可延长 10 工作日）** + 每 6 个月备案人力 | **用户/甲方启动并承担** | 阻塞正式上线；占位串不得冒用（A-6、S11） |
| P11 | 高德企业认证/商用工单的具体费用（未核实） | **用户/商务确认** | 阻塞采购与预算，不阻塞骨架（A-6） |
| P12 | Key 下发安全边界二选一（公开 key + 白名单 / 后端代理） | **用户拍板** | 阻塞 `GET /api/map/sdk-config` 的最终返回契约（A-5；见 docs/20 待办 A5） |

> **明确声明**："无本机环境/无 key"**不是**否决 SDK 选型的依据；上述前置项均为**用户需提供/需申请**，本轮按默认 offline 交付骨架，key 到位后仅改配置 + 启用适配器。

---

## 5. 本轮可交付边界（无 key 状态下）

**本轮落地（配置开关 `MAP_PROVIDER` 默认 `offline`）**：
1. **SDK 接入骨架**：`map-adapters/{amap,baidu,tencent}.js` 三个适配层 + 统一 `MapProvider` 接口（`init/getZoom/setCenter/onBuildingClick/getMpp/destroy` + `toProviderLngLat/normalizeZoom/enforceCompliance/unwrapClick`，见 §3.2），默认不加载；`config.js` 的 `MAP_PROVIDER/MAP_KEY` + `.secrets/map.enc.json` 读取 + `tools/set-map-key.js`；后端 `GET /api/map/sdk-config` 接口（带中文注释）。
2. **离线回退保持**：`index.js initMap()` 双轨分支 + 全链路失败回退到 `VectorMap.init()`，无 key/无网功能不退化。
3. **比例尺读数组件**：`computeScaleReadout()` + `.vm-scale-readout/.vm-scale-bar`（继承 docs/18 §2.3，双轨同口径）。
4. **楼栋 POI 数据结构与 API 契约**：楼栋 GeoJSON schema（docs/18 §2.5）、`km_demo.building_poi` 表（docs/18 T01 SQL + `coord_system`/`provider_coord` 两列，每列中文备注）、`GET /api/map/buildings`、`extData.material_id` 绑定约定、点击回调契约。

**本轮不落地**：实际 SDK 脚本加载与地图实例创建（key 到位后启用）、商用采购、审图号替换、采集器运行时代码、音视频运行时代码。

### 5.1 受影响文件清单

| 文件 | 改动性质 |
|---|---|
| `demo/frontend/js/index.html`（`index.html`） | 脚本区按 provider 动态注入（F1）；署名/合规 DOM 不动 |
| `demo/frontend/js/index.js`（`js/index.js`） | `initMap()` 双轨分支 + 回退（F2）、`onBuildingClick` 回调复用详情链路 |
| `demo/frontend/js/vector-map.js` | offline 回退内核与常量真相源，导出补充（F3）；算法不动 |
| `demo/frontend/js/map-adapters/amap.js / baidu.js / tencent.js` | 新建适配层（骨架，默认不加载） |
| `demo/frontend/css/vector-map.css` | 新增 `.vm-scale-readout/.vm-scale-bar`（遵循 docs/16 token） |
| `demo/backend/config.js` | `MAP_PROVIDER/MAP_KEY`（F4） |
| `demo/backend/routes/publicRoutes.js` | `GET /api/map/sdk-config`（F5，中文注释） |
| `demo/backend/tools/set-map-key.js` | 新建密钥写入工具（AES-256-GCM，参照 set-ai-key.js） |
| `demo/backend/db/migrations/003_increment.sql` | `building_poi` 表（docs/18 T01，逐列中文备注） |
| `docs/18-增量架构设计与任务分解.md` | §0.2 Q2 假设被本附录覆盖（本附录声明，不改原文） |

### 5.2 验证方式

| 场景 | 判据 |
|---|---|
| 无 key（默认 offline） | `node server.js` 启动正常；地图与现网一致（省界/十段线/南海诸岛/标注避让/focusPoint/路线/行政区闪动）；QA 49/49 功能 + 39/39 视觉回归全绿；署名逐字一致；无境外瓦片请求 |
| provider 配错 / key 无效 / 脚本超时 | 5s 内自动回退 offline，`map_sdk_fallback` 埋点落库（带 trace）；功能不退化、无白屏、loading 正常收口 |
| 楼栋数据契约 | `GET /api/map/buildings` 返回合规 FeatureCollection（`audit_status=1`），`building_poi` 中文备注自检视图 0 缺项；点击回调能拿到 `material_id` 并打开详情新 tab（docs/18 §3）；**自有 POI 落楼块命中率 ≥95%**；**无 `material_id` 的楼块不注册 click**（A-6/A-10） |
| 坐标系适配（A-1） | 同一点 offline 与 SDK 轨屏幕位置偏差 ≤10px；`building_poi.coord_system` 默认 `WGS84`，`provider_coord` 按 `toProviderLngLat()` 转换结果落库；武汉黄鹤楼 `[114.3023,30.5431]` → GCJ-02 `[114.3077363,30.5406671]` → BD-09 `[114.3143198,30.5463518]`（权威口径 `x_pi=PI*3000/180`、`+0.0065/+0.006`，误差 ≤1e-6；初稿误用 `x_pi=PI` 得到的 `[114.3142034,30.5468670]` 已作废） |
| 回退幂等（A-3） | 连续触发 3 次回退后，DOM 中署名元素**恰好 1 个**、事件监听**恰好 1 套**；`provider.destroy()` + `container.replaceChildren()` + 清 SDK 全局引用均被调用 |
| 楼栋层投影（A-9） | 楼栋层 `<g class="vm-layer vm-layer-buildings">` 挂在 `.vm-viewport` **之外**，自带独立平移/缩放状态，不受 `view.scale` 二次放大；20m 地物≈30px，比例尺读数≈0.67m/px |
| 比例尺读数 | offline 与 SDK 两轨同一地点读数一致、误差 ≤10%；SDK 轨与 `AMap.Scale`（若加载）交叉校验 |
| trace / loading | `GET /api/map/sdk-config`、`/api/map/buildings` 均走 KM_API：业务请求与埋点同 `X-Trace-Id`、PG `events.trace_id` 可查；**所有本系统请求**出现"思考中..."loading；厂商静态资源请求明确豁免并在埋点标注 `vendor_request`，不进本系统 trace（A-4） |
| 合规 | 十段线/南海诸岛/中国港澳台显示名在两轨均完整；`material_valid=false` 不展示；审图号仍为占位串未冒用 |

---

## 6. 待明确事项（本附录新增）

| # | 事项 | 阻塞性 |
|---|---|---|
| A1 | 最终厂商（推荐高德，甲方是否已有其他厂商 Key/协议） | 不阻塞骨架；阻塞 SDK 轨启用 |
| A2 | 甲方企业主体与 Key/域名白名单 | 阻塞 SDK 轨启用（P1） |
| A3 | 商用授权采购与预算（P2/P3） | 阻塞正式上线，不阻塞骨架 |
| A4 | 本平台审图号送审（P4） | 阻塞正式上线；未取得前保持占位 |
| A5 | 厂商直接 m/px getter、SDK 体积、离线部署（§1「未核实」项） | 不阻塞；按自算方案实现 |
| A6 | 自有楼栋素材与 `material_id` 关联数据（P7） | 不阻塞骨架；影响楼栋点击体验（命中率 ≥95%） |
| A7 | **Key 下发安全边界：①公开 key + 域名白名单/配额告警 ②后端代理、前端不持 key（二选一，待决策）**（A-5/P12） | 不阻塞骨架；阻塞 `sdk-config` 最终契约与 SDK 轨启用 |
| A8 | 腾讯 `article?id=1247` 页尾自标"AI 润色输出，仅供参考"，`buildingRange` 数字待以 GL API Reference 交叉校验（A-7） | 不阻塞骨架；阻塞取证定稿 |

---

## 7. 引用来源清单（引用日期均为 2026-11-30）

**高德开放平台**
- 官方图层/楼块：`https://lbs.amap.com/api/jsapi-v2/guide/layers/official-layers`（**官方页脚"最后更新时间：2024年10月25日"**，S1；引用日期 2026-11-30）
- JS API 2.0 概述（zoom [2,20]、Buildings）：`https://lbs.amap.com/api/javascript-api-v2/api/javascript-api-v2/guide/amap-massmarker/api/javascript-api-v2/guide/amap-massmarker/mass-marks`（S3，真实可访问；路径异常但官方可访问）
- 比例尺控件 Scale：`https://lbs.amap.com/api/jsapi-v2/guide/overlays/toolbar`（页面更新 2026/07/01）、`https://lbs.amap.com/api/maps-javascript-api/reference/control/scale`（更新 2026/07/02）
- 认证与配额 FAQ：`https://lbs.amap.com/faq/account/certification/39670`
- 计费说明：`https://lbs.amap.com/pages/base_service_price`、`https://lbs.amap.com/upgrade`
- 搜索配额调整：`https://lbs.amap.com/news/search-interface-adjustment/`
- 离线能力 FAQ：`https://lbs.amap.com/faq/js-api/map-js-api/create-project/43351`、`https://lbs.amap.com/faq/advisory/others/39843`

**百度地图开放平台**
- 地图层级：`https://lbsyun.baidu.com/docs/jsapi?title=jsapi4/guide/concept/zoom`（更新 2026/07/02）
- 渲染顺序/楼块显隐：`https://lbsyun.baidu.com/docs/jsapi?title=jsapi4/guide/concept/render-order`
- JavaScript API GL 服务介绍：`https://lbsyun.baidu.com/index.php?title=jspopularGL`
- JavaScript API 接入/ak/配额：`https://lbsyun.baidu.com/index.php?title=jspopular/guide/introduction`
- 商用授权 FAQ：`https://lbsyun.baidu.com/index.php?title=模板:FAQ-authorization`

**腾讯位置服务**
- L4 建筑渲染/buildingRange：`https://lbs.qq.com/article?id=1247`（S9，**页尾自标"AI 润色输出，仅供参考"，权威级别低于 API Reference**；数字待以 `https://lbs.qq.com/webApi/javascriptGL/glDoc/docIndexMap` 交叉校验后再定稿）、`https://lbs.qq.com/webDemoCenter/jsAPI/map/MapOperation/buildingRange`
- JS API vs GL（缩放范围）：`https://lbs.qq.com/article?id=1200`、`https://lbs.qq.com/article?id=1229`
- 配额 FAQ：`https://lbs.qq.com/faq/accountQuota/faqQuota`（S10，真实可访问；已替换 v1.0 含字面 `...` 的占位 URL）
- 配额表：`https://lbs.qq.com/dev/console/quotaImprove`

**合规**
- `docs/17` §2.1-9/10：自然资源部《地图审核服务指南》《办理要求》（2023/02/13）、《规范 APP 登载使用地图通知》（2024/05/11）

> 交付说明：本附录为设计文档，不含代码改动。所有"需申请时确认"项未凭记忆填数字；所有前置条件按"用户需提供/需申请"标注；无 key 时系统必须仍能离线运行且功能不退化。

>（附录 A 结束 · 架构师 高见远 · 2026-11-30）
