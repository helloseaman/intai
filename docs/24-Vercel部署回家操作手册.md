# Vercel 部署回家操作手册

> 生成时间：2026-12-02 11:30（公司网做完全部技术侧工作，本手册只含需浏览器/账号的手工步骤）
> 前置状态：代码已推 GitHub（github.com/helloseaman/intai，commit `aeea401`）；迁移 SQL 已备好并验证；9 条 env 值已定稿。

---

## 第一步：Neon 注册 + 拿连接串（约 5 分钟）

1. 浏览器打开 `https://neon.com`（昨天家里浏览器 ERR_TUNNEL，今天换节点后应可开；不行就用 GitHub 账号登录通道）
2. 右上 **Sign Up** → 选 **Continue with GitHub**（用 helloseaman 账号，免邮箱验证）
3. 创建 Project：
   - Project name: `yingtai-km`（随意）
   - **Postgres version: 默认（16+）**
   - **Region: Singapore (ap-southeast-1)**（离大陆最近）
4. 项目页点 **Connect** → 复制连接串，注意：
   - 选 **Unpooled connection**（直连，不用 -pooler）
   - 形如 `postgresql://neondb_owner:xxx@ep-xxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`
   - 确保带 `?sslmode=require`
5. 这个串就是下表 `PG_URL` 的值

## 第二步：Neon 导入数据（约 2 分钟）

方式 A（推荐，SQL Editor 网页操作）：
1. Neon Dashboard → **SQL Editor**
2. 打开本机文件 `E:/works/AI与创造/英太文脉/demo/backend/db/km_demo_export.sql`，全选复制，粘贴进 Editor，**Run**
3. 验证：跑 `SELECT * FROM km_demo.v_schema_comment_audit;` 应返回 0 行（注释零缺失）

方式 B（本机命令行，回家网络能连 Neon 时）：
```
cd E:/works/AI与创造/英太文脉/demo/backend
"D:/Program Files/nodejs/node.exe" -e "const {Client}=require('pg');const fs=require('fs');(async()=>{const c=new Client({connectionString:'<粘贴Neon串>',ssl:{rejectUnauthorized:false}});await c.connect();await c.query(fs.readFileSync('db/km_demo_export.sql','utf8'));const r=await c.query('SELECT COUNT(*)::int n FROM km_demo.materials');console.log('materials 行数(期望 11):',r.rows[0].n);await c.end();})()"
```

导入后对账基线（必须一致）：
| 表 | 行数 |
|---|---|
| admin | 1 |
| app_config | 1 |
| topics | 4 |
| materials | 11 |
| map_points | 10 |
| map_routes | 1 |
| audit_logs | 11 |
| events | 386 |
| favorites | 1 |
| 其余 6 表 | 0 |

## 第三步：Vercel 网页部署（约 5 分钟）

1. 浏览器打开 `https://vercel.com` → **Continue with GitHub** 登录（helloseaman）
   - 若仍 403：换 devSidecar 节点或直连手机热点再试（昨天 sin1 节点封了你公司网出口 IP）
2. **Add New → Project → Import Git Repository → 选 `helloseaman/intai`**
3. 配置页：
   - Framework Preset: **Other**（自动识别，无需改）
   - Root Directory: **默认（不改）**
   - **先别点 Deploy**——点 **Environment Variables** 展开，逐条添加下表 9 条（环境勾 Production + Preview）
4. 点 **Deploy** → 等 1-2 分钟构建完成 → 得到 `intai-xxx.vercel.app` 域名
5. 验证（浏览器开 `https://intai-xxx.vercel.app/api/health` 应返回 `{"code":200...}`）

**9 条环境变量（值已定稿，直接粘贴）**：

| # | 变量 | 值 |
|---|---|---|
| 1 | `STORE_DRIVER` | `pg` |
| 2 | `PG_URL` | 第一步拿到的 Neon 直连串（带 sslmode=require） |
| 3 | `AI_API_KEY` | `df2d9e5ca3274e668ab11055366f7f60.vqCpyTT4wfVUMuoW` |
| 4 | `MAP_PROVIDER` | `amap` |
| 5 | `MAP_JS_API_KEY` | `5b59588e7431c85283bcff5952183970` |
| 6 | `MAP_SECURITY_JS_CODE` | `d66e4a91c73a604b842fd30b5e5d0c4e` |
| 7 | `KM_CLIENT_KEY` | `mdxc28CnmH/gc52IRKPpyYUpyi6vp/RKi7PZ12Zbn0w=` |
| 8 | `KM_TOKEN_SECRET` | `bbad12dd68b6a7e86986573ae8b3613eed566024241c6bf2` |
| 9 | `KM_TRUST_PROXY` | `1` |

（同值备份在 `demo/backend/.secrets/vercel-env-note.txt`，该文件不入 git）

## 第四步：域名绑定 www.intai.vip（约 10 分钟 + DNS 生效等待）

1. Vercel 项目页 → **Settings → Domains → Add** → 输入 `www.intai.vip`
2. Vercel 显示域名卡（Required DNS Record），形如：
   - `www` CNAME → `cname.vercel-dns.com`（个别项目会给专属目标，以卡片显示为准）
3. 到你的域名 DNS 控制台（intai.vip 在哪家注册就进哪家的 DNS 管理）：
   - 添加记录：类型 `CNAME`，主机 `www`，值 `cname.vercel-dns.com`（以域名卡为准），TTL 300
   - 可选根域：类型 `A`，主机 `@`，值 `76.76.21.21`（以域名卡为准；.vip 不支持裸域 A 的话就跳过，仅 www 可达）
4. 回 Vercel 域名卡点 **Verify/Refresh**（DNS 生效一般几分钟到几小时）
5. SSL 证书自动签发（Let's Encrypt，含 www SAN）

## 第五步：线上冒烟（回公司网/本机告诉我域名，我来跑全量验证）

部署完成后把 `intai-xxx.vercel.app` 或 `www.intai.vip` 发我，我跑 7 条冒烟：
1. `/api/health` 200（函数 + Neon 链路通）
2. `/` HTML 200（静态直出）
3. `/api/map/sdk-config` → provider=amap + keyCipher 非空
4. `/_AMapService/v3/config/jscode?key=test` 非路由 404（代理命中）
5. 浏览器开首页高德底图渲染
6. POST `/api/material/<id>/like` 200 且 Neon 侧 like_count 变化（写穿链路）
7. admin 登录 token 下发

---

## 故障排查速查

| 症状 | 原因 | 处理 |
|---|---|---|
| vercel.com 仍 403 | Vercel 边缘封出口 IP | 换 devSidecar 节点 / 手机热点 |
| neon.com ERR_TUNNEL | 浏览器代理没接管 | 开 devSidecar 系统代理或换热点 |
| Deploy 构建失败 | 查函数日志（Deployments → 详情 → Functions） | 把错误发我 |
| /api/health 500 | PG_URL 错或 Neon 没导入 | 核对连接串与第二步导入 |
| 地图不渲染 | env 5/6/7 任一错 | 核对三条 amap 值与前端 key 成对 |
| 域名 Invalid Configuration | CNAME 值不对或旧记录冲突 | 以域名卡显示值为准，删冲突记录 |
| 部署 Blocked + `Invalid git email address` | commit author 邮箱非 GitHub 账号关联邮箱（如 `yingtai@local`） | 本地 `git config user.email "helloseaman@qq.com"` + `user.name "helloseaman"`，追加一个正常 author 的 commit 后 push，Vercel 会用新 commit 触发部署 |

## 当前项目状态（技术侧全部就绪）

- GitHub `helloseaman/intai` main 分支：commit `aeea401`（前端 KM_CLIENT_KEY_B64 已注入、导出工具已含）
- 迁移 SQL：`demo/backend/db/km_demo_export.sql`（913 行，426 行数据，142 列注释 + 15 表注释，回灌验证 PASS，本机隔离 schema 试验场已清理）
- 本机 8080 服务：已拉起（PG + amap 模式，健康 200）
- 密钥清单：`demo/backend/.secrets/vercel-env-note.txt`（不入 git）
