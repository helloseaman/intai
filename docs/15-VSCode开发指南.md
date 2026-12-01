# VS Code 开发指南 · 英太文脉课外知识地图平台

> 适用：在 VS Code 中继续开发/调试本项目 Demo。版本 v1.0｜2026-11-27。
> 目标：打开即用、一键启动、可断点调试、前后端同源、PG 主库在线。

---

## 1. 前置环境（本机已核实）

| 软件 | 版本/路径 | 用途 |
|---|---|---|
| Node.js | `D:\Program Files\nodejs\node.exe`（v22.x） | 后端运行与调试 |
| npm | `D:\Program Files\nodejs\npm.cmd` | 安装依赖 |
| Git | `D:\Program Files\Git`（系统 PATH 可用） | 版本管理 |
| PostgreSQL | 内网 `172.17.34.238:5432/zhongran_test_db`（PG 12.12） | 主库（schema `km_demo`） |
| VS Code | 任意版本 | IDE |

前端为原生 HTML/CSS/JS，**零构建、零 npm 安装**；后端依赖仅 `fastify` + `pg`（已装）。

## 2. 打开项目

1. VS Code → `文件` → `打开文件夹` → 选 `E:\works\AI与创造\英太文脉`。
2. 建议安装扩展（非必需）：
   - `ESLint` / `Prettier`（代码规范）
   - `JavaScript Debugger`（微软官方，断点调试）
   - `Chinese (Simplified) Language Pack`
3. 工作区结构速览：
   ```
   英太文脉/
   ├─ 1.需求BRD.md / 2.需求PRD.md / 3.技术开发方案.md
   ├─ docs/                     # 架构/评估/设计/本指南
   ├─ deliverables/             # 交付报告、独立单文件地图
   └─ demo/
      ├─ backend/               # Node 后端（server.js 为入口）
      │  ├─ data/               # store 门面 + json/pg 双驱动 + 镜像层
      │  ├─ db/migrations/      # PG 建表 SQL（含中文备注）
      │  ├─ utils/secretBox.js  # 密钥密文箱
      │  └─ .secrets/           # ai.enc.json / pg.enc.json（密文，勿提交）
      └─ frontend/              # 原生前端（index.html 为入口）
         ├─ js/ css/ vendor/ data/
   ```

## 3. 安装依赖（仅首次）

在 VS Code 集成终端（PowerShell 或 Git Bash）：

```powershell
cd E:\works\AI与创造\英太文脉\demo\backend
"D:\Program Files\nodejs\npm.cmd" install
```

`node_modules` 已存在则可跳过。无需构建步骤。

## 4. 启动服务（三种方式）

### 方式 A：双击启动脚本（最简）
`demo/backend/start.bat`：默认 **PG 主库模式**；`start.bat json` 切本地文件模式。

### 方式 B：终端命令
```powershell
cd E:\works\AI与创造\英太文脉\demo\backend
# PG 主库模式（当前生产）
$env:STORE_DRIVER = "pg"
& "D:\Program Files\nodejs\node.exe" server.js
# 本地 JSON 模式（离线/QA）
$env:STORE_DRIVER = "json"
& "D:\Program Files\nodejs\node.exe" server.js
```
Git Bash 写法：`STORE_DRIVER=pg "D:/Program Files/nodejs/node.exe" server.js`

启动成功标志：
```
[km-demo] server ready at http://localhost:8080
[km-demo] AI provider: zhipu / GLM-5.3-Flash（key 已加载（脱敏））
```
浏览器打开 `http://localhost:8080/`。

### 方式 C：VS Code 断点调试（推荐开发时用）
在项目根创建 `.vscode/launch.json`（内容见 §5），然后 `F5` 启动，可打断点、看变量。

## 5. 断点调试配置

新建 `.vscode/launch.json`：

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "type": "node",
      "request": "launch",
      "name": "启动后端（PG 模式）",
      "program": "${workspaceFolder}/demo/backend/server.js",
      "cwd": "${workspaceFolder}/demo/backend",
      "env": { "STORE_DRIVER": "pg", "KM_TRACE_LOG": "1", "KM_VERBOSE": "1" },
      "console": "integratedTerminal",
      "skipFiles": ["<node_internals>/**", "**/node_modules/**"]
    },
    {
      "type": "node",
      "request": "launch",
      "name": "启动后端（JSON 离线模式）",
      "program": "${workspaceFolder}/demo/backend/server.js",
      "cwd": "${workspaceFolder}/demo/backend",
      "env": { "STORE_DRIVER": "json" },
      "console": "integratedTerminal",
      "skipFiles": ["<node_internals>/**", "**/node_modules/**"]
    }
  ]
}
```

断点点在 `demo/backend/routes/publicRoutes.js` 的路由处理器、`services/queryService.js` 的 `resolve()`、`ai/httpProvider.js` 的 `callApi()`，可跟踪一次提问的完整链路。

## 6. 关键配置与密钥

| 项 | 位置 | 说明 |
|---|---|---|
| AI 密钥 | `demo/backend/.secrets/ai.enc.json` | AES-256-GCM 密文；明文不落盘 |
| PG 连接串 | `demo/backend/.secrets/pg.enc.json` | 密文；含 schema `km_demo` 的 search_path |
| 环境变量覆盖 | 启动前设置 | `AI_MODE`、`AI_MODEL`、`AI_FALLBACK_MODELS`、`STORE_DRIVER`、`PG_URL`、`KM_TRACE_LOG=1`、`KM_VERBOSE=1` |
| 更换 AI Key | 终端 | `set AI_API_KEY_PLAIN=<新key> && node demo/backend/tools/set-ai-key.js` |
| 更换 PG 串 | 终端 | `set PG_URL_PLAIN=<新串> && node demo/backend/tools/set-pg-url.js` |

**禁止**把明文密钥写进代码/文档/提交。

## 7. 数据库操作（PG 主库）

连接串（Node `pg` 格式，非 JDBC）：
```
postgresql://zhongran_test:zhongran_test@172.17.34.238:5432/zhongran_test_db
```
> 注意：JDBC URL `jdbc:postgresql://...` 是 Java 规范，Node 驱动不认 `jdbc:` 前缀。

- 独立 schema `km_demo`（13 表），**绝不触碰** public 下 767 张现有业务表。
- 重跑建表/迁移：`cd demo/backend && node db/migrate.js`（幂等）。
- 铁律：新增表/列必须补中文 `COMMENT`；自检 `SELECT * FROM km_demo.v_schema_comment_audit`（应返回 0 行）。
- 本机无 psql 客户端，可用 VS Code 插件 `PostgreSQL` 直连，或写一个临时 Node 脚本用 `pg` 查询（临时脚本别提交）。

## 8. 常见开发任务

| 任务 | 入口文件 | 提示 |
|---|---|---|
| 改前端样式 | `demo/frontend/css/*.css` | 首页 `index.css`、地图 `vector-map.css`、全局 `common.css` |
| 改前端交互 | `demo/frontend/js/index.js`、`vector-map.js` | 抽屉逻辑在 `index.js`；地图 API 在 `vector-map.js` |
| 改 API | `demo/backend/routes/*.js` → `services/*.js` | 所有 `/api/*` 返回 `{code,msg,data}` |
| 改 AI 生成 | `demo/backend/ai/prompt.js`、`httpProvider.js` | 主模型 `GLM-5.3-Flash`，兜底见 `config.js` |
| 改存储 | `demo/backend/data/store.js`（门面）+ `store-json.js` / `store-pg-mirror.js` / `store-pg.js` | 保持同步契约，遵守铁律 |
| 改法规文案 | `demo/backend/config.js` → `LEGAL_TEXT` / `ATTRIBUTION` | 审图号不得冒用腾讯号 |
| 看链路追踪 | 启动加 `KM_TRACE_LOG=1`，观察 `[trace]` 日志；events 表 `trace_id` 列 | 设计见 `docs/14` |

## 9. 测试

```powershell
cd E:\works\AI与创造\英太文脉\demo\backend
& "D:\Program Files\nodejs\node.exe" test\qa.test.js
```
- 当前 **49/49 PASS**；脚本用 `app.inject()` 内存请求，不占 8080 端口。
- QA 会临时重建 `runtime.json` 并在结束时还原，不污染数据。
- 静态断言检查 `index.html`/`material-detail.html` 结构，改 HTML 时注意同步。

## 10. 排错速查

| 现象 | 原因/处理 |
|---|---|
| `EADDRINUSE :8080` | 已有实例占用；`Get-NetTCPConnection -LocalPort 8080` 找 PID 并 `Stop-Process`，或换实例 |
| 二维码报「组件未加载」 | `material-detail.html` 漏引 `/vendor/qrcode.min.js`（已修复，勿删该行） |
| AI 生成 429/1113 | 主模型无资源包，自动兜底 `glm-4.6v-flash` 等；开通资源包后自动切回 |
| 首页地图空白 | 检查 `data/china-geo.json` 是否存在；看控制台是否有 JS 报错 |
| PG 连接失败 | 检查 OpenVPN 链路（握手 ~8s，timeout 30s）；密文连接串是否有效 |
| 改了代码没生效 | 前端硬刷新（Ctrl+F5）；后端需重启服务 |
| 中文乱码 | 文件统一 UTF-8；终端 `chcp 65001` |

## 11. 代码铁律（务必遵守）

1. 数据库表结构（含每一列）必须有中文备注说明。
2. 源代码接口定义必须有中文功能介绍备注。
3. 任何与后端接口交互的前端操作必须有 loading（「思考中...」+ icon），在 `api.js` 收口；埋点除外。
4. 架构必须具备前后端一体链路跟踪（Trace/Span，借鉴 SkyWalking），详见 `docs/14`。
