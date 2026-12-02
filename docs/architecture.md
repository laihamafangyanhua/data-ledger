# 架构

> 一句话：**Electron 当壳，本地 HTTP 当后端，原生 ES modules 当前端，SQLite 当账本。**
> 没有前端框架、没有构建步骤、没有运行时依赖（`"dependencies": {}`）。

---

## 1. 进程与分层

```
┌────────────────────────────────────────────────────────────────┐
│ Electron 主进程                     electron/main.mjs          │
│  · 单实例锁（重复双击不再开第二个窗口）                          │
│  · 从 8788 起找空闲端口                                         │
│  · 起本地 HTTP 服务（同进程 import，不 spawn 子进程）            │
│  · BrowserWindow / 托盘 / 下载接管 / 外链用系统浏览器打开        │
└──────────────────────┬─────────────────────────────────────────┘
                       │ http://127.0.0.1:<port>
┌──────────────────────▼─────────────────────────────────────────┐
│ HTTP 层                          src/server.mjs                │
│  30+ 路由，全部 JSON；/api/chat 走 SSE 流式                     │
└──────┬───────────────────────────────┬─────────────────────────┘
       │                               │
┌──────▼──────────────┐      ┌─────────▼──────────────────────────┐
│ 渲染层               │      │ 业务层                              │
│ ui/*.mjs            │      │  src/metrics  纯函数指标 + 结论      │
│ · views/panels 出    │      │  src/db       迁移 + 查询 + 分析     │
│   HTML 字符串        │      │  src/collect  采集框架 + 4 个适配器  │
│ · app.js 状态与路由  │      │  src/chat     SSE 多轮对话          │
│ · hash 路由 / 五主题 │      │  src/llm      一次性解读            │
└─────────────────────┘      │  src/scheduler 定时 + 补跑 + 重试   │
                             │  src/backup    VACUUM INTO          │
                             │  src/export    CSV / ZIP            │
                             └─────────┬──────────────────────────┘
                                       │
                             ┌─────────▼──────────────────────────┐
                             │ SQLite  data/app.db                 │
                             │ 7 张表 · 版本化迁移                  │
                             └────────────────────────────────────┘
```

**为什么不用子进程**：本地服务只在窗口活着时需要，同进程能省掉"端口泄漏 / 僵尸进程 / 信号传递"三类问题。打包后也不会有第二个 exe。

---

## 2. 目录职责

| 路径 | 职责 | 不做什么 |
|---|---|---|
| `electron/main.mjs` | 壳：窗口、托盘、端口、单实例、下载 | 不写业务逻辑 |
| `src/server.mjs` | 路由：解析参数 → 调业务 → 返回 JSON | 不算指标、不拼 SQL |
| `src/db/index.mjs` | 连接、版本化迁移、账号 CRUD、写数据 | 不做业务判断 |
| `src/db/queries.mjs` | 查询与聚合（`overview` / `platformBreakdown` / `analysis` / `trend`） | 不碰 DOM |
| `src/metrics/index.mjs` | **纯函数**：环比、互动率、集中度、峰值… | 不碰 IO，所以能单测 |
| `src/collect/*` | 采集框架：浏览器、翻页、解析、校验、锁、调度 | 不含平台细节 |
| `src/collect/platforms/*` | 每个平台一个适配器：查登录 / 列作品 / 读粉丝 | 不做发布、不做互动 |
| `src/platform-meta.mjs` | 声明"每个平台有哪些指标" | 界面和采集都读它，单一事实源 |
| `ui/views.mjs` `ui/panels.mjs` | 纯渲染：数据进、HTML 字符串出 | 不发请求、不改状态 |
| `ui/app.js` | 状态、hash 路由、事件绑定、主题切换 | 不拼 HTML 片段 |
| `ui/style.css` | 五块令牌 + 规则区 + 主题覆盖区 | 见 [themes.md](themes.md) |

**分层的目的只有一个**：让"数字怎么算"能被测试。指标层和渲染层都是纯函数，`test/` 里 697 项断言大多打在它们身上。

---

## 3. 数据流

### 采集一次

```
定时器 / 点「立即采集」
   ↓
src/scheduler.mjs  选平台、排重、加锁（同一平台不并发）
   ↓
src/collect/runner.mjs
   ├─ 找空闲端口启动/接管 Chrome（CDP，登记在 data/chrome-instance.json）
   ├─ adapter.checkLogin()      → 未登录就抛，界面提示去扫码
   ├─ adapter.listPosts()       → 翻页 + 解析
   ├─ src/collect/validate.mjs  → 数字合法性 / 时间格式 / 必填项
   └─ adapter.readFollowers()
   ↓
src/db/index.mjs  savePosts() / saveFollowers()   （幂等 upsert，按平台+账号+作品 id）
   ↓
data/app.db  +  logs 表写一条采集记录
```

### 打开总览页

```
GET /api/overview?from=&to=&account=
   ↓
src/db/queries.mjs  analysis()
   ├─ 拉区间内的 post_stats / account_daily / followers
   ├─ src/metrics  算环比、互动率、集中度、节奏、峰值、结构
   └─ src/platform-meta.mjs 过滤掉该平台没有的指标
   ↓
JSON  →  ui/views.mjs 出 HTML  →  注入 #app
```

### AI 解读

```
POST /api/chat  (SSE)
   ↓
src/chat.mjs
   ├─ 读 settings（模型 / 地址）+ readSecret('llmApiKey')
   ├─ 把当前区间的**已算好的数字**塞进 system prompt（不让模型自己算）
   ├─ 流式转发 token
   └─ 落库对话记录（不含 key）
```

**关键取舍**：数字全部由代码算好再喂给模型，提示词里明确"只能引用给你的数字"。模型不负责算数，只负责说话。

---

## 4. 采集适配器：加一个平台要做什么

复制 `src/collect/platforms/_template.mjs`，实现三个方法：

```js
export default {
  id: 'bilibili',
  name: 'B 站',
  kind: 'video',                 // video | article
  loginUrl, homeUrl,

  async checkLogin(browser, { tab } = {}) {},  // → { ok } | { ok:false, reason }
  async listPosts(browser) {},                 // → [{ id, title, url, publishedAt, stats... }]
  async readFollowers(browser) {},             // → { total, ... }
}
```

三条铁律（写在模板注释里）：

1. **只做三件事**：查登录、列作品、读粉丝。不做发布、不做互动、不做点赞。
2. **拿不到就留 `null`，绝不填 0**。`null` 在界面上显示 "–"，填 0 会让趋势图出现假谷底。
3. **分不清"真的没数据"和"没读到"时，抛 `EmptyResult` 并写 `reason`**，不要返回空数组。

平台差异全部收敛在适配器里；`registry.mjs` / `runner.mjs` 是框架，不要为某个平台改它们。

---

## 5. 数据库

7 张表：`platforms` / `posts` / `post_stats` / `account_daily` / `followers` / `logs` / `settings`。

- **版本化迁移**：`migrate()` 按 `PRAGMA user_version` 逐步升级，只前进不后退。
- **多账号**：主键带 `account_id`；同一平台多号的数据互不串。
- **幂等写入**：`savePosts()` 用 `INSERT ... ON CONFLICT DO UPDATE`，重复采集不会翻倍。
- **备份**：`VACUUM INTO` 出一个完整副本（比 `cp` 安全，运行中也一致），保留 30 天。

---

## 6. 测试

`npm test` → 697 项，`node:test`，无外部测试框架。

| 文件 | 盯什么 |
|---|---|
| `test/metrics.test.mjs` | 42 项：环比、互动率、分母为 0、缺数据不补 0 |
| `test/visual-spec.test.mjs` | 105 项：五主题令牌齐全、对比度、圆角 / 阴影 / 线宽 / 动效按主题钉死、覆盖区前缀、裸色值、悬停反馈、`datafx` 契约 |
| `test/db.test.mjs` | 迁移、多账号隔离、幂等写入 |
| `test/parse.test.mjs` | 中文单位（万 / 亿 / k）、相对时间（昨天 / 3 天前） |
| `test/render.test.mjs` | 渲染纯函数：不溢出、不丢指标、空态分支 |
| 其余 | 登录会话、备份、导出、调度、诊断脱敏 |

视觉规范测试是这套项目的特色：**设计规范不写在文档里就一定会烂**，所以每条都用断言钉住（"pixel 的阴影模糊必须为 0"、"lines 的四条竖线周期必须互不相同"）。改样式时它比人眼可靠。

---

## 7. 打包

| 目标 | 命令 | 产物 |
|---|---|---|
| **安装包（发行用）** | `npx electron-builder --win nsis` | 约 117MB 的 setup.exe，向导式安装 |
| 便携版（可选） | `npx electron-builder --win portable` | 一个约 106MB 的自解压 exe，不发行 |
| 绿色版（自建，不发行） | `node scripts/build-portable.mjs` | 解压即用的目录，数据跟着目录走，靠 `resources/portable.json` 标记 |

两条经验（都踩过）：

- **不要用 rcedit 改便携版单文件 exe**。它是 NSIS 自解压包，rcedit 一改就把 106MB 压成 300KB，双击报 `Installer integrity check failed`。换图标只需把 `build/icon.ico` 放好，让 electron-builder 自己嵌。
- **本机打 nsis 可能因网络拉不到工具链而 502**。绿色版脚本不依赖网络（直接复制 Electron 运行时 + 打 asar），是更稳的兜底。

---

## 8. 数据存在哪

| 形态 | 数据目录 |
|---|---|
| 开发（源码运行） | `<repo>/data/` |
| 绿色版（仅自建） | `<程序目录>/data/`（跟着文件夹走，可整包拷走；发行包不带这个形态） |
| 安装版 | `%APPDATA%\数据账房\`（数据库、登录态、备份都在这一层） |

用 `数据账房.exe --check-paths` 可以打印实际生效的路径、数据库位置和 Electron 版本，排查"数据到底存哪了"很方便。
