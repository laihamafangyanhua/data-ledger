# AGENTS.md

给后续接手的 AI / 开发者：读完这份就能直接干活，不用重读全部代码。

## 这是什么

国内多平台**数据账房**：每天从抖音、公众号、小红书、视频号后台抄回播放/阅读、点赞、粉丝，存本地 SQLite，出看板，可选接大模型做解释。

**不做**：发布、填表、评论私信、互动自动化、服务器、多用户。

## 现在到哪一步了

| 层 | 状态 | 文件 |
|---|---|---|
| 配置层 | ✅ | `src/config.mjs` |
| 数据库层 | ✅ | 7 张表 + 版本化迁移，`src/db/index.mjs` |
| **指标层** | ✅ | 纯函数 + 42 个单测，`src/metrics/index.mjs` |
| 采集框架 | ✅ | 校验器 + 注册表 + 调度，`src/collect/` |
| 浏览器驱动 | ✅ | CDP 遥控真 Chrome，`src/collect/browser.mjs` |
| 解析层 | ✅ | 中文单位/时间解析，`src/collect/parse.mjs` |
| 翻页器 | ✅ | 通用翻页，`src/collect/paginate.mjs` |
| 查询层 | ✅ | `src/db/queries.mjs`（含 `analysis()` 分析层 + `platformBreakdown()` 平台分栏） |
| **平台能力层** | ✅ | `src/platform-meta.mjs` 各平台指标声明，界面和采集都读它 |
| HTTP 服务 | ✅ | 30+ 个路由，`src/server.mjs`（读接口都接受 `from/to/account`） |
| **多账号** | ✅ | 每平台多个账号槽，主键带 `account_id`，每账号独立 Chrome 登录态；`src/db/index.mjs` 账号 CRUD + `ui/views.mjs` 的 `accountBar()` |
| **日期区间** | ✅ | DeepSeek 同款选择器 `ui/datepicker.mjs`（左预设 + 右双月日历）+ 后端 `normRange()` 全链路 `from/to` |
| **导出** | ✅ | `src/export.mjs`：CSV（带 BOM）+ 零依赖 zip；`GET /api/export.csv` / `/api/export.zip` |
| 界面 | ✅ | **V6 五主题**（2026-12-02）：新野兽派（默认）/ 像素动漫风 / 粘土软糖 / 量化线场 / 新拟物派，顶栏「主题」菜单 350ms 丝滑切换；顶部标签切平台 + 账号栏 + 日期条 + 右侧对话三态（见「界面 V5」一节 + 「视觉规范 V6」一节） |
| **登录链路** | ✅ | `src/collect/browser.mjs`：连接 5s 超时、登记簿 `data/chrome-instance.json` 只认领自己起的 pid、外部实例自动换端口不接管、不再弹原生 alert；便携版数据目录跟 exe 走（`src/paths.mjs`）。**1.1.1 修了"扫了码还转圈"**：扫码期间只读登录页、绝不开后台页（后台开首页会把公众号的二维码会话冲掉）；登录页连续 2 轮说登上了才开一个后台页验 cookie；关 Chrome 走 CDP `Browser.close`（Windows 上 `kill('SIGTERM')` 就是硬杀，cookie 没落盘就丢）；`onEvent` 把 login-success / login-timeout / login-tab-gone 写进 `logs`。`test/login-session.test.mjs` 钉死 |
| **品牌署名 / 关于卡** | ✅ | 创意 ID「糖果城的小母牛」+ `ui/assets/logo.jpg`：顶栏、对话头像、空态、悬浮按钮、页脚印章、favicon、窗口标题。设置页「关于」卡 **1.1.1 改成开源门面**（准备挂 GitHub）：「开源 / 免费 / 单机」三枚 pill + 欢迎语 + 自介 + 一段玩笑（`.about-joke`）+ 作者/开源/版本/数据位置；仓库地址填 `views.mjs` 的 `GITHUB_URL`，没填就显示"整理中"；版本和数据目录来自 `/api/status` 的 `appVersion` / `dataDir` |
| **可视化原语** | ✅ | `ui/viz.mjs`：sparkline/bars/stackBar/ring/rankBars/全局 tooltip，零依赖内联 SVG |
| **页面渲染** | ✅ | `ui/views.mjs`：纯函数出 HTML（总览 / 单平台 / 空态 / 设置 / 账号栏 / 日期条 / 关于卡），Node 可测 |
| **平台卡渲染** | ✅ | `ui/panels.mjs`：四平台各一卡，只显示各自有的指标 |
| **分析结论** | ✅ | `ui/insights.mjs`：环比/集中度/节奏/峰值/结构，算得出来才写 |
| **对话面板** | ✅ | `ui/chat.mjs`：豆包式消息流 + 模型/思考强度切换 + 流式渲染 + **收起 / 侧栏 / 放大三态** |
| **抖音适配器** | ✅ | `src/collect/platforms/douyin.mjs` |
| **公众号适配器** | ✅ | `src/collect/platforms/wechat.mjs`（已验证可采） |
| **小红书适配器** | ✅ | `src/collect/platforms/xhs.mjs` + 校准工具 |
| **视频号适配器** | ⚠️ 实验性 | `src/collect/platforms/channels.mjs`（Vue 卡片数据 + 分页；平台方 2026-12-01 改版后重写） |
| **大模型层** | ✅ | `src/llm.mjs`（一次性解读）+ `src/chat.mjs`（多轮流式对话、7 家供应商预置） |
| **定时采集** | ✅ | `src/scheduler.mjs`（每天固定时间 + 补跑 + 重试） |
| **备份/恢复** | ✅ | `src/backup.mjs`（VACUUM INTO） |
| **诊断/自检** | ✅ | `src/diagnose.mjs`（凭证零泄漏） |
| Electron 打包 | ✅ | `npm run dist`（nsis + portable），见「桌面版」一节 |

**测试 700 个全绿（2026-12-02，1.1.9h）。** 历史：1.1.5 时 612 个 → 1.1.7 时 633 个 → 1.1.8 时 637 个 → 开源体检后 648 个 → 补安全加固 + AI 解读 + 线场 hover + 作品榜区间后 673 个 → 加新拟物派主题后 689 个（1.1.9）→ 数据卡片悬停反馈后 696 个（1.1.9e）→ 新野兽派四色统计卡后 697 个（1.1.9h）→ 安装版数据目录修正后 700 个。

## 立刻能跑的

```bash
npm test                        # 700 个测试，含前端渲染 + 视觉规范断言（按五主题逐块校验）+ 日期选择器 + 多账号 + 导出 + 防伪标识 + 作品榜区间行为测试
npm start                       # 起服务 http://127.0.0.1:8788（含定时采集）
npm run start:no-scheduler      # 起服务但不开定时采集
npm run start:no-open           # 起服务但不自动开浏览器
npm run app                     # 用 Electron 开桌面窗口（开发模式）
npm run dist                    # 打包 nsis 安装包 + 便携版 exe 到 dist/
node scripts/seed-demo.mjs      # 造 30 天演示数据（默认写 data/demo.db，不碰主库）
node scripts/seed-demo.mjs --force  # 写主库（会先自动备份）
node scripts/clear-demo.mjs     # 一键清掉演示数据
node scripts/calibrate-xhs.mjs  # 小红书校准（上线前必做）
```

**注意入口是 `src/main.mjs`，不是 `src/server.mjs`。** `server.mjs` 只导出 `startServer()`，直接 `node src/server.mjs` 会瞬间退出（不报错，容易误判）。

**开发时截图验证**（Electron 离屏，五主题一套脚本）：

```powershell
$env:LEDGER_PORT=8791; Start-Process node -ArgumentList 'src/main.mjs','--no-open','--no-scheduler'   # 先起服务
$env:SHOOT_BASE='http://127.0.0.1:8791'; $env:SHOOT_OUT='.shots/v6'
$env:SHOOT_SPECS='lines-overview=/?theme=lines|lines-wechat=/?theme=lines#wechat|lines-menu=/?theme=lines#wechat|lines-settings-tall=/?theme=lines#settings'
.\node_modules\.bin\electron.cmd scripts/shoot-themes.mjs
```

名字含 `-menu` 会先点开主题菜单；以 `-tall` 结尾窗口拉到 1600 高；参数**必须走环境变量**（Electron 命令行里传 `http://...` 脚本会直接不执行）。
老的无头 Chrome 法子（`chrome.exe --headless=new --screenshot=...`）也能用，只是点不了菜单。

**深链参数必须放在 `#` 之前**（`/?theme=lines#wechat` ✓，`/#wechat?theme=lines` ✗ 整段会变成 hash）：

| 参数 | 作用 | 是否持久化 |
|---|---|---|
| `#wechat` / `#settings` / 空 | hash 路由：单平台页 / 设置页 / 总览 | — |
| `?theme=brutal\|pixel\|clay\|lines\|neu` | 强制主题（预览 / 截图用） | 否（只影响本次打开；有这个参数时顶栏选主题也不写 localStorage） |
| `?chat=docked\|wide\|hidden` | 对话面板三态 | 否 |
| `?dp=1` | 进页面就打开日期选择器 | 否 |

截图放 `.shots\v6\`（每主题 overview / wechat / menu / settings-tall，1x 1442 宽）。线场按钮 hover 悬浮动效的对比截图在 `.shots\qf-hover\`（`lines-overview` 静态 / `lines-overview-hover` 与 `lines-wechat-hover` hover 态）；`scripts/shoot-themes.mjs` 的 spec 名字加 `-hover` 标记会用真实鼠标事件移到第一个线场按钮再截，触发 CSS `:hover`。

## 界面 V5（2026-12-01，新野兽派；V6 只换皮不换骨）

用户六条诉求 → 对应实现：

| 诉求 | 实现 |
|---|---|
| 换风格，不要看板感 | **新野兽派**（默认）：奶油纸底 `#fffdf5` + 墨黑 3px 直角边框 + 零模糊硬阴影（3/5/8px）+ 粉/青柠/青/橘四支高饱和强调色 + Archivo Black 展示字 + 等宽数字 |
| 取消黑白切换，内置多主题、丝滑切换 | V6：顶栏「主题 · <名> ▾」菜单选 **新野兽派 / 像素动漫风 / 粘土软糖 / 量化线场**，写 `<html data-theme>`，`html.theme-switching` 做 350ms 过渡，选择存 localStorage `ledger.theme`；详见「视觉规范 V6」 |
| 豆包式对话框，能大能小 | `.shell` 三态：`docked`（400px 侧栏）/ `wide`（对话占 3fr，内容 2fr）/ `nochat`（收起成右下角 `.chat-fab`）；`CHAT_MODE` 存 localStorage，顶栏按钮 + 面板 `⤢`/`×` 都能切 |
| 两个公众号怎么收纳 | 平台标签下方 `.acct-bar`：「全部 n」+ 每个账号一个 chip（`.ok/.bad/.warn/.off` 状态点，没数据标「没数据」）+「添加账号」；选中具体账号才出现「登录 / 改名 / 启停 / 删除」；切平台标签自动重置为「全部」 |
| DeepSeek 式日期选择器 | `ui/datepicker.mjs`：左列预设（今天/昨天/近 7/30/90 天/本月/上月）+ 右侧双月日历点两下定区间 + 底部「共 N 天 / 回到今天」；未来日期不响应；Esc / 点外面关 |
| 导出 CSV / zip | 日期条右侧「导出 ▾」菜单：`#exp-csv` → `/api/export.csv`、`#exp-zip` → `/api/export.zip`，自动带上当前 from/to/platform/account |
| 嵌入 logo 当署名（原"防伪标签"） | `views.mjs` 顶部 `BRAND_ID = '糖果城的小母牛'`、`LOGO_SRC = '/ui/assets/logo.jpg'`；出现在顶栏、对话头像/空态、悬浮按钮、设置页「关于」卡（logo 96px + 「开源 / 免费 / 单机」pill + 欢迎/自介/玩笑 + 作者/开源/版本/数据位置，1.1.1 起不再写"防伪"）、页脚 `.foot-stamp`、favicon、`document.title` |

### 文件分工

```
ui/
├── app.js          应用壳：状态（TAB / SETTINGS / RANGE / ACCOUNT / CHAT_MODE）、hash 路由、事件绑定、日期选择器挂载、
│                   导出菜单、账号增删改、登录 / 采集流程、自绘输入弹窗（Electron 没有 prompt）、30s 自动刷新
├── views.mjs       纯渲染：overviewPage / platformPage / settingsPage / rangeBar / accountBar / aboutCard / missingBanner
├── datepicker.mjs  ★ 上半纯函数（presets / monthGrid / clickDay / fmtRange …）可在 Node 测；下半 createRangePicker() 画 DOM
├── chat.mjs        对话面板三态：createChat() → { mount, refresh, unmount, send, getState }，SSE 流式
├── shared.mjs      PLATFORM_COLORS / PLATFORM_NAMES / timeText / reasonText / niceMax
├── panels.mjs      总览页的平台卡（platformGrid）+ 指标对照表
├── insights.mjs    分析结论
├── viz.mjs         图表原语
├── linefield.mjs   线场主题按钮上的四档像素点（installLineField / refreshLineField）
├── datafx.mjs      卡片指针坐标层：只把指针位置写成 --mx / --my，clay / lines / neu 的光效靠它
├── assets/logo.jpg 「糖果城的小母牛」像素风 logo（940×940）
└── style.css       五块令牌 + 规则区 + 文件末尾主题覆盖区
```

### 状态与路由

- `TAB`：`'overview'` 或平台 id；`SHOW_SETTINGS`：是否设置页；hash 优先级：设置页 > 平台页 > 总览
- `RANGE = { from, to, preset, days }`：localStorage `ledger-range`。**滚动预设（近 30 天等）每天按今天重算**，所以存的只是 preset，不是死日期
- `ACCOUNT`：当前选中的账号 id（`null` = 全部）；**换平台标签就重置**，不然会选到一个别的平台才有的账号
- `CHAT_MODE`：`'docked' | 'wide' | 'hidden'`，localStorage `ledger-chat-mode`
- `rangeQuery(extra)` 是唯一拼 from/to(+account) 的地方，所有请求都走它，别自己拼

### 对话面板三态

```
shell.docked   grid: minmax(0,1fr) 400px      侧栏
shell.wide     grid: minmax(0,2fr) minmax(0,3fr)   对话放大（内容区被挤到 ~560px，靠容器查询改版式）
shell.nochat   grid: 单列 + .chat-fab 悬浮按钮     收起
```

`chat.getState()` 返回 `{ platform, account, accountLabel, from, to, days, rangeText, chatMode, llm }`，`POST /api/chat` 把 `from/to/account` 一起发给后端，模型看到的范围和界面一致。

### 日期选择器的状态机

`clickDay(sel, day)`：没有起点或已经选完整段 → 这次是新起点；有起点没终点 → 这次是终点（比起点早就当新起点）；点同一天 = 单日区间。`matchPreset()` 对得上预设就返回 id，对不上是 `'custom'`。

日期一律用本地时区的 `'YYYY-MM-DD'` 字符串传来传去，和后端 `normRange` 的 from/to 对齐；跨 0 点、跨月的比较用字符串比大小最不容易出错。

### 对话面板的数据流

```
chat.send(text)
  → POST /api/chat { message, history: 最近 12 轮, from, to, platform, account, model, effort }
  → server: chatStream()  → 拼上下文快照（buildChatContext）→ 供应商 SSE
  → 逐块 emit { type: 'reasoning' | 'text' | 'usage' | 'error' | 'end' }
  → 前端 80ms 节流 patchStreaming()
```

**模型/强度在面板里改是临时的**（只影响本次会话的请求参数），设置页里的才是持久化默认值。

### 趋势图的数据门槛

`drawTrend()`（总览）和 `platformPage()`（单平台）都遵守：**有效天数 ≥3 才画图，否则显示"N 天数据还看不出趋势"的空态**。
只有 2 个点时面积图会铺满整个宽度变成实心矩形，实测踩过，别把门槛降回 2。

### 多账号在界面上怎么表现

- 总览页默认**全部账号合并**（`account=null`），各平台块里 `accounts[]` 带每个槽的 `hasData`
- 「N 个账号还没数据」横幅按账号逐行列，每行有自己的「去登录 / 只采它」（带 `data-account`）
- 单平台页顶部账号栏：选了具体账号，整页（hero / 指标 / 趋势 / 作品榜 / 对话上下文 / 导出）都只看这个账号
- 账号顺序：**主号（default）永远第一**，其余按创建时间（`listPlatforms()` 和 `platformBlock()` 的 `accountSlots` 两处都要保持一致）

### 内容区容器查询（放大态靠它）

`.content { container-type: inline-size; container-name: content }`，`@container content (max-width: 760px)` 里：hero 变两列、侧栏跨整行、`.wb-hint` 隐藏、`.two-col` 单列、日期弹层改成单列 100cqw。**为什么不只用 `@media`**：对话放大时窗口还是 1440 宽，但内容区只有 560，按窗口宽判断永远不会触发。

### 两个布局陷阱（都已踩过）

1. **`.panel.span2` 是 `grid-column: 1 / -1`**。单平台页的作品表不能带这个类，否则横跨两列把侧栏挤到下一行。
2. **`display: flex` 的元素 `hidden` 属性无效**。`.legend[hidden] { display: none }` 是补的这一刀。
3. **`.banner-main{flex:1 1 240px}` 在纵向的 `.miss-banner` 里会变成 240px 高**，要加 `.miss-banner .banner-main{flex:none}`。

## 三种空结果必须区分开

这是整个系统最容易被写错的地方。界面上三种情况提示完全不同：

| 情况 | 怎么表示 | 界面表现 |
|---|---|---|
| 账号真没作品 | 抛 `EmptyResult(..., {reason:'no_content'})` | 提示"账号里确实没有作品" |
| 没登录 | 抛 `EmptyResult(..., {reason:'not_logged_in'})` | 标红，提示去扫码 |
| 页面没加载 | 抛 `EmptyResult(..., {reason:'not_loaded'})` | 提示网络/后台慢 |

**绝对不许用 `return []` 来表示没登录。** 那会让人以为账号真的空的。

### 采集状态口径与排障（2026-12-01）

- **「今天还没数据」不等于「从未采集成功」**。查询层必须区分 `error`（最近失败）、`stale`（有历史数据但今天缺）、`empty`（从未成功）；空态空页据此显示最近错误、上次数据日或「还没采集成功过」。总览覆盖率按**账号**统计，不混用平台数。
- **登录成功必须先关 Chrome、等 cookie 落盘，再发布 success 和触发自动采集**。自动采集始终显式传 `[accountId || 'default']`；`accounts=null` 在 runner 里表示全部账号，登录主号后绝不能因此触发别的账号。
- **采集失败必须显式提示**，不能只写控制台。登录失效要提示重新扫码；成功要显示账号数和作品数。后端负责结果和口径，前端只渲染。
- **API Key 保存后清空输入框是安全处理，不是 Key 丢失**。Key 只存本机 `secret.json`，设置接口只返回 `keyConfigured` / `configured`，不回传 Key；模型列表接口必须能用输入框里尚未保存的临时 Key 验证，且临时 Key 不落盘。
- **排障先确认用户跑的是不是最新构建**。对比源码与 `dist/win-unpacked/resources/app.asar` 里的实际文案/逻辑；同名 exe 不会因为源码更新而自动更新。2026-12-01 的截图仍是旧的「N/4 平台有数据」，13:30 的 app.asar 也仍是旧文案，而源码已改为「账号有数据」。此时不能用新源码替旧包的行为下结论。

## 四个平台的实现差异（重要）

技术路线**刻意不同**，因为每个平台后台给数据的方式不同。改之前先搞清它走哪条路。

### 抖音：页内打 work_list 接口（1.1.5 起）

```js
/janus/douyin/creator/pc/work_list?scene=star_atlas&device_platform=android&status=0&count=40&max_cursor=N
```

**为什么改接口**：2026-12-01 平台改版，卡片类名改名、分页控件移除（旧 DOM/fiber 读法全废）。页内 fetch 带 cookie 直接打列表接口，拿 `aweme_list` 原始整数（不是页面上的"1.2万"），不需要额外签名。旧"挖 React fiber"路线已删除。

**完整性判据**：末页 `has_more=false` 为终点；`total` 是**全审核状态口径**（页签"作品 (65)"），默认采集口径 status=0 只有 47，**不能等值校验**，total 只作上界（读到的比它多 → 抛错）。cursor 不前进 / 空页 / 翻满 30 页 → 抛错不保存。

**跳过的作品**：`status.in_reviewing`（审核中）、`publish_time > now`（定时发布）。私密作品在默认口径内、指标真实为 0，照采。

**风险**：接口路径/参数改版会失败。**失败是显式抛错**，不会静默少采。`test/douyin-list-api.test.mjs` 钉死 URL 参数、口径与终点判据。

### 公众号：打后台 JSON 接口

```js
/cgi-bin/appmsgpublish?sub=list&begin=N&count=20&token=xxx
```

四个平台里最稳的一个。返回明确 JSON，字段名多年未变。

**四个必踩的坑**：

1. **唯一 ID 必须是 `${msgid}_${itemidx}`**。一次群发多篇图文时 `appmsgid` 会重复，只用它会让多篇互相覆盖，最后只剩一条。
2. **`shares` 恒为 null**。公众号后台不给转发数，不能填 0。
3. **`favorites` 对应 `zaikan`（在看）**，不是赞。
4. **必须先进 `/cgi-bin/` 页面拿 token**，否则接口返回登录页 HTML（表现为 "not-json" 错误）。

**分页终止条件**（三个都要判）：
- 当前页条数 < 20 → 最后一页
- 一整页全是重复/已删除 → 到底了
- 去重后数量 ≥ `total_count` → 采完了

### 小红书：按位置读数字 ⚠️

```js
views: stats[0], comments: stats[1], likes: stats[2], favorites: stats[3], shares: stats[4]
```

**这是四个平台里唯一「会静默写错数」的**。平台调整图标顺序或增删图标，这套映射就全错，**且不报任何错**，界面上看起来一切正常。

**所以上线前必须做校准**（不是可选项）：

```bash
# 1. 先采一次数据
# 2. 列出需要核对的笔记
node scripts/calibrate-xhs.mjs

# 3. 至少核对 3 条：打开后台，把真实数字填进去
node scripts/calibrate-xhs.mjs --set <笔记ID>

# 4. 以后每次采完检查是否偏离基线
node scripts/calibrate-xhs.mjs --check
```

**核对原理**：后台数据只会增长，比基线小说明读错了字段。校准状态会显示在界面「采集状态」面板（未校准会挂「未校准」标签）。

**突变告警**：某字段一天翻倍或减半 → `detectDrift` 会标出来。基数 < 10 的不算（1 变 2 没有意义）。

### 视频号：shadow DOM 里的 Vue 卡片数据 + 分页 ⚠️ 实验性

```js
document.querySelector('wujie-app').shadowRoot   // 列表仍在 wujie 微前端 shadow DOM 里
```

**为什么标实验性**：唯一没有稳定选择器的平台，而且平台方会不打招呼改版（2026-12-01 当天整体改版一次，旧滚动逻辑全废）。顶页 `/platform` 已是 light DOM，列表内容仍在 shadow 里。

**现行结构（2026-12-01 实测，1.1.5）**：

- **登录态**：先锚 URL（`/login.html`、`/login` → 未登录），再要求顶页专属词「视频号ID + 关注者」**同时**出现在 body。导航词（内容管理/互动管理）藏在隐藏菜单里 innerText 读不到；营销页反而有导航词、没有专属词 —— 两边都实测取证过。
- **入口**：深链 `/platform/post/list` 会被弹回顶页，必须从顶页 SPA 点「内容管理 → 视频」（`.finder-ui-desktop-menu__popup_menu` 里的叶子节点）。
- **数据**：每张卡片 `DIV.post-feed-item` 挂 Vue2 `__vue__._data.post`，给**原始整数**（readCount 46511，不是页面上的"4.7万"）+ 平台稳定 ID `objectId`。不再按图标类名 / 缩写文本解析。
- **分页**：每页 20 条 + "下一页"锚点，末页锚点消失；页签「视频 (N)」给总数做交叉校验：**去重条数 === 总数 且 没有下一页**才认完整。
- **坑（实测踩过）**：shadow 里有**两套分页** —— 作品列表（可见）+ 合集表（隐藏，`getClientRects()` 为空，它的"下一页"永远不消失）。取分页必须按可见性过滤，否则末页永远判"还有下一页"→ 翻页停滞抛错、140 条采满也存不进去。

**已知限制**：

1. 没有公开的单条作品链接（只能在微信里看），`url` 留空。
2. 收藏数现在有（`favCount`），不再恒 null。
3. 平台改版 = 适配器失效：读不到 Vue 数据 / 缺 ID 一律整批抛错，不猜不糊弄。

**失败行为**：任一作品一个指标都读不到 → 整批抛错；条数对不上页签总数 / 翻页停滞 / 翻满 100 页 → 抛错不保存。宁可没数据也不要错数据。`test/channels-list.test.mjs` + `test/channels-login.test.mjs` 钉死这些分支。

### 2026-12-01 全面体检修复（1.1.3 / 1.1.4）

视频号修完后做了一轮全库体检，修掉的都是**同一类病：失败伪装成成功 / 半截数据当全量**。全部有 `test/robustness.test.mjs` + `test/collect-integrity.test.mjs` + `test/restore-entry.test.mjs` + `test/channels-login.test.mjs` + `test/login-state-marketing.test.mjs` 钉死：

| 缺陷 | 根因 | 修法 |
|---|---|---|
| 抖音粉丝数被覆盖成 0 | `getFollowers` 页面脚本接口失败时返回 `0`，而 0 是合法粉丝数，校验器放行 | 失败返回 `null`，Node 侧 `null` 即抛错；真实 0 粉丝（新账号）仍能存 |
| 翻页器半截保存 | `paginate` 在「下一页点不动」「连续空页」时直接返回已读部分，authoritative 保存淘汰其余作品 | 未确认完整（done / total 凑齐）一律抛错 |
| 公众号 100 页上限静默截断 | 翻满 `begin<2000` 循环后直接返回 | 加 `complete` 标志，跑满上限未到底 → 抛错 |
| 定时采集失败后每分钟重试风暴 | 失败不置 `lastRunDay`，`shouldRunNow` 12 小时窗口内一直返回 run；旧 30 分钟退避分支要求 verdict=skip（成功日），永远走不到 | 失败设 `nextRetryAt` 冷却 30 分钟，tick 先查冷却；删掉走不到的旧分支 |
| 手动+定时采集互踩 Chrome | 两边各查各的 running 标志，可同时跑两个 collectAll，finally 互关对方浏览器 | 新增 `src/collect/lock.mjs` 共用一把锁，两边 acquire/release；`/api/collect` 也挡定时 |
| 全失败被当"今天已采" | runner 无论成败都记 `batch-done`，重启后 loadLastRun 误判 | 全失败记 `batch-failed`，只有成功才记 `batch-done` |
| CSV 公式注入 | 标题以 `= + - @` 开头会被 Excel 当公式执行 | 危险前缀加 `'` 强制文本；纯数字（含负数）不加，保住数值列 |
| 备份目录可能写到程序外 | `path.resolve('./data/backups')` 依赖 cwd，打包后 cwd 不保证是 exe 目录 | 默认用 `paths.mjs` 的 `BACKUP_DIR`（DATA_DIR/backups），只有显式绝对路径才自定义 |
| 恢复无退路覆盖 | restore 的安全备份失败仍继续覆盖当前库 | 安全备份失败即中止 |
| 采集按钮永久卡死 | `runCollect` 的 fetch 没 try/catch，断连时 COLLECTING 永远 running，30 秒刷新也被守卫暂停 | 包 try/catch，失败复位 + 中文提示 |
| 聊天草稿被刷新清空 | 整页重绘重建 textarea；且 `#chat` 容器是新建的，render 前从旧节点捞值捞到空 | 草稿存模块级 `draft`，input 时记录、重绘后恢复、发送后清空；自动刷新守卫加 `chatTyping()` |
| 第二实例污染启动日志 | 单实例失败分支 `app.quit()` 后顶层代码继续跑 | 补 `process.exit(0)` |
| logs 状态查询全表扫 | `MAX(ts) WHERE action=?` 无 action 索引，前端 30 秒轮询 | 加 `idx_logs_action(action, ts DESC)` |
| logs 表无限增长 | config 的 `retentionDays:1095` 是死配置，没有清理代码 | 新增 `pruneLogs(keepDays)`，定时采集成功备份后按 retentionDays 修剪 |
| 采集完成 toast 前端求和 | `app.js` 用 `reduce` 加总作品数，违反"前端不做计算" | runner 返回 `totalPosts`（后端加总），toast 直接读 |
| 500 错误泄露内部细节 | server 兜底 catch 把原始 `e.message`（可能含 SQL / 完整路径）回传前端 | 详情写日志（scope=ui, action=request-error），前端只收固定中文提示 |
| 刷新失败静默展示旧数据 | quiet 刷新失败只置 `LOAD_ERROR`，界面无任何提示 | 顶栏加「数据可能过期」警示 pill |
| 备份恢复没有入口 | `restore()` 写好但零调用：无 API 路由、无界面按钮，出事只能手动拷文件 | 设置页备份行加「恢复」→ 危险确认 → `POST /api/restore`（confirm 必填、文件名防穿越、采集锁互斥）→ 桌面版 `app.relaunch()+quit()` 自动重启；`log()` 容忍库已关 |
| 视频号没扫码被判"已登录"（1.1.4） | `LOGIN_STATE` 用关键词认登录，而未登录顶页 `/login.html` 是营销页，正文含"视频号 / 发表 / 数据中心"（无头实测取证）；checkLogin 误判 ok 并写 `login_at`，随后 listPosts 报"列表没渲染出来" | 登录页 URL 直接判 need_login；'ok' 必须在 wujie-app 的 shadowRoot 里认后台导航词（营销页没有 shadowRoot）；`test/channels-login.test.mjs` 8 条钉死 |
| 抖音骨架期被判"已登录"（1.1.4，间歇） | manage 页未登录**不跳 URL**：0~0.3s 加载中 → 0.6~1.2s 营销顶页（含"创作者中心/发布视频"等 ok 词、登录浮层未挂载）→ 1.2s 后浮层才出现扫码词（逐 300ms 实测）；waitFor 撞进窗口就误判 | 营销页专属词（我是创作者/我是MCN机构/一站式创作与服务平台）先判 need_login；checkLogin 判 ok 后等 1.5s 复核一次再认（真登录态不变）；`test/login-state-marketing.test.mjs` 12 条钉死四平台 |

**体检时疑似违反铁律、核实后不改的**（防止下次体检再误报）：
- 总览堆叠面积图（`app.js drawTrend` 的 `acc+=v`）：核实后**不是违规**。总览层的"播放 / 阅读"混合总量是后端明示口径（`queries.mjs` 的 `cards.views`、`sharesByPlatform` 份额），堆叠图只是把后端给的各平台值画出来；前端堆叠几何与已测试的图表原语 `stackBar`（`viz.mjs:144` 同样前端求和算占比）是同一模式。"绝不横向加总"铁律的落点是**平台卡 / `platformBreakdown()`**（blocks 一块一平台，块内只算自己的），那里没有跨平台加总。若哪天要把总览混合总量也去掉，那是改产品口径（KPI 卡 + 份额 + 趋势图一起改），不是修 bug。

### 2026-12-01 平台方改版修复（1.1.5）

用户在 1.1.4 便携版重登四平台后抖音仍报"页面内容没加载出来"、视频号报翻页停滞。取证结论：**两个平台当天服务端改版**，旧 DOM 逻辑全部失效（不是登录态问题，副本登录态实测有效）。

| 平台 | 改版内容（实测） | 修法 | 验证 |
|---|---|---|---|
| 抖音 | 卡片类名改名（`video-card-info` 消失）、分页控件移除改内层容器无限滚动；服务端 cursor 链到 47 条 `has_more=false` 终止，页面自己也显示"没有更多作品" | `listPosts` 改页内 `work_list` 接口分页（fetch 带 cookie，count 上限 40）；完整性判据 = 末页 `has_more=false` 且去重条数 ≤ total | 副本登录态实采 47 条 + 粉丝 298；`test/douyin-list-api.test.mjs` 19 条 |
| 视频号 | 顶页改 light DOM；深链列表弹回顶页；滚动加载改分页；卡片挂 Vue2 原始数据；shadow 里多一套隐藏合集分页 | SPA 导航 + shadow Vue 卡片 + **可见**分页翻页 + 页签总数交叉校验；登录态改 URL 锚 + 专属词 | 副本登录态实采 140 条 + 粉丝 2662（7 页 × 20 = 页签总数）；`test/channels-list.test.mjs` 26 条 + `channels-login.test.mjs` 9 条 |

**口径注意**：抖音页签「作品 (65)」是**全审核状态**口径（含审核中/私密等），默认采集口径（status=0）是 47，两者**不能做等值校验**；total 只作上界 sanity（读到的比 total 多 → 抛错），终点判据是 `has_more=false`。视频号页签「视频 (140)」与采集口径一致，可以等值校验。

**验证方法（发版必做）**：解包绿色版 `resources/app.asar`（`@electron/asar.extractAll`），把采集探针放进解包目录、`LEDGER_DATA` 指向副本登录态直跑 —— 保证"测的就是打包进去的代码"，而不是源码目录。1.1.5 双平台均这样验过。

### 2026-12-01 全平台与安装包复核（1.1.6）

续查 1.1.5 便携版时，发现并修复两处指标声明与真实页面不一致的问题：

| 问题 | 实证 | 修法 |
|---|---|---|
| 视频号收藏数采到了却被清成 null | 新卡片 Vue 数据有 `favCount`（实测首条 329），但 `platform-meta.mjs` 仍声明 `favorites:false`，查询层按声明强制清 null | 改为 `favorites:true`，分栏、单篇均值、作品表和界面恢复显示收藏 |
| 视频号“推荐”列没有数据来源 | 卡片 `post` 全部字段实测无 recommend / 曝光来源字段，旧声明却一直渲染推荐列 | 删除空指标声明与对应测试/文档，不再展示恒为空的列 |

验证：`platform-meta` / `ui-render` / `adapters` / `channels-list` 共 103 项定向测试通过；全量 612 项通过；隔离数据启动真实界面，视频号卡和作品表均显示「藏」，均不显示「推荐」。

### 2026-12-02 用户反馈四项修复（1.1.7）

用户实测 1.1.6 后报的四个问题，逐条取证、逐条修：

| # | 现象 | 根因 | 修法 |
|---|---|---|---|
| 1a | 视频号作品标题全是英文 | `channels.mjs` 取 `p.desc.title`，但视频号卡片的 `desc` 结构里**没有 `title`**，真标题在 `desc.description`；取不到时 `String(undefined)` 走到了 `postId`，于是显示 `export/UzFf...` 这类内部 ID | 标题按 `desc.description → desc.title → DOM 内文本 → 空串` 四级兜底；DOMParser 从卡片可见文本补一层（Vue 数据缺字段时不至于空）；全空时存**空串**不存 ID，界面显示「（无标题）」 |
| 1b | 视频号卡片把旁边卡片顶出去 | 「作品」列表用 `table` 无 `table-layout`，标题是不换行的长串 → 表宽被内容撑开，溢出卡片 | `.pf-posts` 加滚动容器；`table-layout: fixed`；标题列 `max-width: 0` + 省略号；单元格 `overflow: hidden`。**任何长度标题都在卡片内** |
| 1c | 历史脏标题 | 旧版已把 `export/...` 写进库 | 新增 `migrate-v3`：`platform='channels'` 且 `title` 匹配内部 ID 形态的，清成空串（可撤销式改数据，不动其它字段） |
| 2 | 大模型 API 一直报错 | ① 服务端按 `\n\n` 切 SSE，但很多网关用 `\r\n\r\n` → 整段当一条事件、JSON 解析全失败、界面永远空白；② `stream_options` / `thinking` / `reasoning_effort` 等参数被不支持的供应商 400 拒掉后直接失败；③ baseURL 带不带 `/v1`、带尾斜杠都会拼错；④ 切换供应商时把模型输入框写成 `innerHTML` 的 `<option>` 文本，输入框值丢失 | 统一 `sseSplit()` 兼容 `\r\n`/`\n`/`\r`，跨 chunk 残留缓冲；参数不支持 → 剥离后自动重试一次（只重试 400 且命中参数错误）；`normalizeBaseURL()` 按供应商补 `/v1`、去尾斜杠、识别用户误贴的 `/chat/completions`；切供应商只重建 `datalist` 不动 input；新增 `POST /api/llm-test` + 设置页「测试连接」按钮，报错全部翻成可执行中文（Key 错、余额、模型名、地址、参数不支持） |
| 3 | 项目文件夹乱 | 一次性审计/探针目录、6 个旧构建、根目录游荡的 `server.mjs` 副本、工作区 `.test-portable` 都堆在项目里 | 旧审计 → `_archive/audit-2026-12-01/`；探针 → `_archive/probe/`；旧截图 → `_archive/shots/`；1.1.6 三个构建 → `_archive/builds-1.1.6/`；旧 server 副本 → `_archive/legacy-server-2026-12-01.mjs`；验收截图按日期存 `docs/screens/YYYY-MM-DD/`；`dist/` 只留当前 1.1.7 绿色版 + 单文件便携版 + 用户数据 `dist/data`，旧构建进 `dist/_old/` |
| 4 | 量化线场缺"小像素点会动"的按钮 | 主题只有配色，没有《风格参考/量化线场.md》要求的线场动效 | 新增 `ui/linefield.mjs`：在主要交互按钮（立即采集 / 发送 / 进入 / 选中的平台标签）内叠一层 canvas，按文档实现四档量化亮度 + 缓慢流动噪声 + 指针弹簧响应；DPR 自适应、离屏暂停（IntersectionObserver）、`prefers-reduced-motion` 静止；主题菜单里加「线场动效 · 开/关」开关（可键盘操作、记忆在 localStorage） |

**验证**：全量 633 项测试通过（修复前基线 20 fail / 14 cancelled，根因是 `openLoginWithTimeout` 里的 `timer.unref()` 让挂起的 Promise 不再阻住测试进程，已去掉）。新增 `test/llm-api.test.mjs` 钉死 SSE 切分、参数剥离重试、baseURL 归一化；`channels-list.test.mjs` 补标题四级兜底与长标题不溢出。真实数据副本截图验收见 `docs/screens/2026-12-02/`。

### 2026-12-02 对话被踢回设置页（1.1.8）

用户实测 1.1.7：「API 显示是通了，但一和对话框对话就跳到设置」。取证：服务端 `/api/settings` 返回 `configured:true`、真实 Key 跑 `testConnection` 和 `chatStream` 都成功、日志里**没有任何 `chat-failed`/`chat-ok`**——对话请求根本没发出去，是前端在 `send()` 开头就拦下来跳了设置。

**根因**：设置页和对话页互斥（`render()` 在 `SHOW_SETTINGS` 分支不挂 `#chat`），而 `ui/chat.mjs` 的 `llmCfg` 是模块级缓存。启动对话时缓存了 `configured=false` 的旧对象；用户在设置页保存新 Key 后 `SETTINGS` 换了新对象，但 `chat` 下一次 `mount()` 里 `if (!llmCfg) llmCfg = await ensureSettings()` 因为 `llmCfg` 非空直接跳过，永远不刷新。用户在设置页反复改配置/测试连接，chat 里的缓存纹丝不动。

**修法**：
- `send()` 每次都 `llmCfg = await ensureSettings()` 重读；未配置时先打 `/api/llm-config` 向服务端复核，确认真没配好才 `onNeedSettings()`。
- 新增 `chat.refreshConfig()`：丢缓存 + 拉服务端最新配置 + 重置模型列表；保存设置成功后 `app.js` 主动调用。
- 测试连接用临时 Key 不落盘，成功后 toast 改成「连接正常，记得点『保存设置』才会生效」。

**验证**：构造精确场景（清空 Key 启动 → chat 缓存 false → 设置页保存 Key → 关设置 → 对话），修复前必跳设置，修复后模型正常回复。新增 `test/chat-config-refresh.test.mjs` 4 项静态接线断言钉死这三条线；全量 637 项通过。1.1.8 asar 解包确认 `refreshConfig` 接线都在。

### 2026-12-02 开源前体检（三路审查 + 修复）

用户准备开源到 GitHub，要求挑刺。三路并行审查（安全合规 / 健壮性 / 产品可维护性），关键结论本地复核取证。完整报告 `open-source-readiness-data-ledger-2026-12-02.md` 已随敏感数据治理移出仓库，备份在 `F:\AI 工作台\_私密备份-不要提交\`（报告含本机路径，不宜公开）。

**已修（本轮全部有测试）**：

| 问题 | 根因 / 修法 |
|---|---|
| 空标题作品让整批采集作废（回归） | 1.1.7 让适配器存 `''`，但 `validate.mjs` 仍判"缺标题"抛错 → runner 整批丢弃。改成允许空标题、只拦 `export/` 前缀内部 ID；抖音的数字 ID 兜底保留（不能一刀切） |
| `.gitignore` 泄露真实凭据 | 原规则只挡 `data/`，而 `_archive/`、`dist/` 里有 101 个真实 Cookie / Login Data / secret.json。已补 `_archive/ dist/ build/ secret.json Cookies chrome-profile/` 等规则；`build.files` 也排除 `_archive/`、`deliverables/` |
| `lastSyncAt` 取错字段 | `queries.mjs:142` 用 `s.lastSyncAt`（库里是 `s.last_sync_at`），条件恒假，多账号显示旧时间。改用下划线字段并取 MAX |
| SSE 客户端断开仍烧 token | `chatStream` 加 `signal` 参数；服务端把 `req/res close` 信号透传，`emit` 检查 `res.destroyed`；取消报「请求已取消」不是超时 |
| `load()` 竞态 | 加 `loadSeq` 自增序号，过期响应直接丢弃（切标签/改区间/30s 刷新并发时，旧响应不再盖新视图） |
| 用户配置损坏启动即崩 | `config.mjs` 的用户配置读取原本没有 try/catch（默认配置有）。已补；写入改原子（临时文件 + rename） |
| 对话 TOCTOU | `streaming=true` 提到所有 await 之前；提前 return 处复位；新增可选 `onError` 依赖 |
| 粉丝 null 显示 `+–` | `buildChatContext` 加 `signed()`，`null` 显示破折号且不加号 |
| 诊断包含本机绝对路径 | `db.path` / `backups.dir` 改 `<DATA_DIR>` 占位符 |

**敏感数据处理**：`_archive/` 里 3GB、101 个真实凭据文件已完整备份到仓库外 `F:\AI 工作台\_私密备份-不要提交\_archive-2026-12-02`（robocopy 校验零遗漏），项目内对应文件已逐个截断为空（保留骨架、内容脱敏）。少数被锁的 app.asar 无法移走，但已脱敏且被 `.gitignore` 排除。

**开源文档**：新增 `README.md` / `LICENSE` / `SECURITY.md` / `CONTRIBUTING.md`；`package.json` 补 repository（占位 `REPLACE_ME`，等确定用户名后替换）、homepage、bugs、keywords，`private` 改 false。

**待办（未修，报告里有详情）**：
- 🟠 采集依赖平台未公开接口、无频率控制、反检测话术 —— 开源合规风险，README 已加免责声明（产品定位取舍，非 bug）
- 🟠 部分历史测试仍是"读源码匹配正则"，逻辑改坏也可能全绿（`robustness.test.mjs` / `ui-render.test.mjs`）—— 新补的测试一律走行为级（真建库 / 真算值）

### 2026-12-02 开源体检后续（用户："把剩下的修掉"）

体检报告里标 🔴/🟡 的三项本轮全部修掉，改动都带测试：

| 问题 | 修法 / 接线 |
|---|---|
| 🔴 API Key 明文存 `data/secret.json` | `config.mjs` 加 `encodeSecret/decodeSecret/getSafeStorage`：Electron 下走 `safeStorage` 加密写 `enc:v1:` 前缀，非 Electron / 不可用时回退明文并告警，旧明文 Key 读时兼容。`test/secret-encryption.test.mjs` 8 项 |
| 🔴 本地服务无 Host/Origin 校验 + baseURL 可外带 Key | `server.mjs` 加 `checkLocalRequest()`：Host 必须是 `127.0.0.1/localhost/[::1]`，写请求校验 Origin；`chat.mjs` 加 `validateBaseURL()`（禁明文 http 外域 / 禁 URL 内账号密码 / 识别误贴 chat/completions），测试连接用临时 Key 不打陌生地址。`test/server-security.test.mjs` |
| 🟡 `/api/analyze` 死接口 | `ui/insights.mjs` 加 `aiInsightSection()`，总览页接入；`app.js` 加 `AI_INSIGHT`/`runAiInsight()`，区间变化清空；README 改为"已有 AI 解读入口"。`test/ai-insight-ui.test.mjs` 4 项 |
| 🟠 作品榜不受区间约束 | `queries.mjs` 的 `platformBlock()` 作品榜子查询 `MAX(day)` 加 `s2.day BETWEEN f AND t`；切"近 7 天"作品榜跟着变，不再串全时段数据。`test/breakdown-range.test.mjs` 2 项真实 SQLite 行为测试（已验证：回退 SQL 会红） |

**量化线场按钮 hover 悬浮动效**（用户截图要求）：原来 `.qf-host.qf-lift` 基础态和 `:hover` 都写 `translateY(-3px)`，等于按钮默认就浮着、hover 没变化。改为基础态归位、hover 才上浮 3px，`::after` 底板下移 3px 形成 6px 净视差；`pf-enter` 用 `qf-anchor` 保留 `translateY(-50%)` 定位。JS 侧 `linefield.mjs` 加 `hover` 状态：进入/移动/按下置真、脉冲衰减留 `hoverBase` 下限（鼠标停住点阵不死）、亮度提 `hoverLift` 一档、按下脉冲 1.6 做波纹；仍守四档点径不渐变。Electron 离屏实测：基础态 `translateY(0)`/底板 `opacity:0` → hover `translateY(-3px)`/底板 `opacity:1` 且 `translateY(3px)` → 移开复位。`test/visual-spec.test.mjs` 加 2 项接线断言。`scripts/shoot-themes.mjs` 支持 `-hover` 标记用真实鼠标事件触发 `:hover`。

**验证**：全量 673 项测试通过（0 fail）；`dist` 便携版 / 绿色版曾按 1.1.9 重打包并校验 asar。

### 2026-12-02 新增第五主题「新拟物派」（`neu`，1.1.9）

用户给了 `风格参考/新拟物派.md`，要求"再加一个主题"。核心约束：**同一基底 + 固定左上光源的双向阴影**，凸起 / 凹陷只靠阴影方向区分，不靠描边或色块；blurple 是唯一主色。

实现要点：

- **令牌**：`[data-theme="neu"]` 块给齐全部令牌名；`--paper/--surface/--surface-2/--sunken` 四层**同色** `#e0e5ec`（这是新拟物的命门——表面有深浅差就不是新拟物了）；圆角 16/24/24/16；线宽 1/0/0（几乎无描边）；`--tf-hover/--tf-active` 都是 `none`（零位移）；200ms ease-out；Inter + 600 + -0.01em。
- **阴影**：亮 `-8 -8 16 #ffffff` + 暗 `8 8 16 #b8bcc2` 成对出现；`--shadow-inset*` 是真凹陷（方向翻转）。
- **交互**：按钮 hover **缩阴影**（远→近，零位移）、按下翻 inset；输入框恒凹；开关凹轨 + 凸钮；选中态内凹；焦点用 2px blurple 外环 + 内白描边。
- **状态横幅**：`.banner.*` / `.chat-warn` / `.pf-blank-head` 一律**同色凹陷条 + 功能色文字**，禁止整条实色（否则破坏低对比材质）；小徽章（tab-badge / cell-yes / acct-chip.on / dp-preset.on / chip-stat.accent / exp-item b）同色底 + 功能色前景，避免同色底上浅字看不见。
- **AA 约束**：`--accent-on-soft` 在软底上按项目要求 ≥5.5，blurple 文字压深到 `#4736b5`（保留色相、留余量）。
- **接线**：`app.js` 的 `THEMES/THEME_NAME/THEME_HINT/THEME_COLOR_SCHEME` 四表加 `neu`；`index.html` 防闪白名单加 `neu: 'light'`；主题菜单加色板预览。
- **截图脚本**顺带修了两个坑：`-hover` 目标从线场专用 `.qf-host` 改成通用主按钮优先（否则非线场主题截不到 hover）；每次截图前 `clearCache()` + 给 stylesheet 加时间戳（否则 Electron 磁盘缓存会截到旧 CSS——这个坑排查了很久，计算样式是新的、截图是旧的）。

**验证**：`test/visual-spec.test.mjs` 从 79 项扩到 97 项（五主题循环 + neu 专项：同色表面 / 双向柔影 / 圆角 / 零位移 / Inter 600）；全量 **689 项通过**；`.shots/neu/` 五张验收图（总览 / hover / 平台页 / 设置页 / 菜单）逐张核对。

### 2026-12-02 数据展示元素的悬停反馈（1.1.9e）

用户反馈：统计卡、面板、平台卡这些**点不动的**数据展示，鼠标压上去毫无反应，"像一张截图"；只有新野兽派的按钮有反馈，其余四个主题"交互性太弱"。诉求很明确：**不是要能点，是要有"我正在看这块"的确认感**，每个主题用自己的视觉语言表达。

做法是三层，缺一层就会变成"某个主题没反应"：

1. **基座（规则区，一条）**——`:is(.panel, .stat, .pf-card):hover` + `:is(.panel, .pf-card):focus-within` 只写 `transform: var(--tf-hover)` 和 `box-shadow: var(--shadow-lg)`。**brutal 的味道就是这么长出来的**：它的 `--tf-hover` 是 `translate(-2px,-2px)`、`--shadow-lg` 是更长的硬影，不需要任何覆盖块（覆盖区也不许出现 brutal，测试会拦）。
2. **主题覆盖（每个主题 1~3 条）**——见下表。四套 hover 声明体必须**互不相同**，测试直接比对字符串，防止有人复制粘贴把主题化做没了。
3. **指针坐标层 `ui/datafx.mjs`**——只有 clay / lines / neu 需要"光跟着鼠标"。它只做一件事：把指针在卡片内的坐标写成 `--mx` / `--my`（px），再由 `<html data-fx="on">` 门控 CSS 收放。

| 主题 | 卡片 hover 的语言 | 大数字 `.stat-value` | 表格行 | 图例 | 图表柱 |
|---|---|---|---|---|---|
| brutal | 整卡硬位移 + 硬影变长（令牌自然长出来） | 不额外加戏 | 左侧 4px 强调色 | 提亮一档 | 不透明打满 |
| pixel | **不位移**，外圈 4px 金框 + 硬投影 + 底色提亮（精灵被选中） | 2px 金币字影 | 左侧 6px 金条 | 金币实底 + 深蓝字 | 2px 金描边 |
| clay | 浮起 + 玫粉长影（`--shadow-lg` 的黑影在奶油底上发脏），表面一层跟指针的暖粉柔光 | `scale(1.04)` 鼓出来 | 左侧 6px 玫粉糖条 | 粉彩实底 | 软投影，不描边 |
| lines | 浮起 + 1px 电蓝内框，**准星**（竖线跟 x、横线跟 y，两端淡出） | 电蓝细线从 0 长到满宽 | 左侧 3px（配合 1px 线感） | 浅灰底 + 1px 电蓝内框 | 1.5px 电蓝描边 |
| neu | 影子拉长一档（10/20 → 14/28），**光源漂移**：白光跟指针、冷灰影永远镜像在正对面 | 刻进材质（右下灰 + 左上白） | 上下各一道明暗凹槽 | 同色底 + 抬起的小方块 | 同向软影 |

**六条不能破的规则**：

- **`.p-hero`（平台页主视觉）故意不加入**。它本来就占半屏、`--shadow-lg` 常年浮着，鼠标扫过整块浮动会很吵；反馈留给"扫视时在一排卡片里找目标"的场景。别好心把它加进 `:is()` 列表。
- **`.insight` 绝不位移**。它是"卡中卡"，外层 `.panel` 的 hover 会同时命中它，一位移就叠成双重上浮。它只许换一层表面。
- **有 `background-image` 的卡片只能用 `background-color`**。pixel 的四角 8×8 角标、clay 的白→奶油渐变都画在 `background-image` 上，一写 `background` 简写就全没了。
- **`.stat.lead` 在 pixel 要单独处理**。它是珊瑚粉底 + 深蓝字，跟着普通卡"提亮成深 navy"会把字吞掉，所以它单独给一圈深色描边。
- **`--mx` / `--my` 必须 `@property` 注册**（`inherits: true` + `initial-value: 50%`）。不注册的话：`inherits: false` 会让 `::before/::after` 读不到宿主写的值；没有初始值时，某个从没被指过的卡片会让整条声明作废。测试盯着这三条。
- **减少动效时整层关掉**（六个伪元素 `display: none !important`），并且 `datafx` 连监听都不挂——装饰不是功能，说不要就不要。

**验证方式（比看截图硬）**：`getComputedStyle` 读不到"屏幕真的变了"，所以用 Electron `capturePage` 截同一块区域两次（指针躲到角落 = 静止态，压进卡片 = 悬停态），逐像素算平均差。顺带发现过一个坑：**上一张页面留下的合成指针会让卡片一直 `:hover`**，静止态和悬停态读到同一个值，白测——必须先 `mouseMove(4,4)` 再读。五主题 × (小卡 / 面板) 十组全部有反应，像素差 3.8~89（线条主题的准星只有 0.22 透明度，天然最轻）。

**顺带修的真 bug**：`scripts/seed-demo.mjs` 和 `clear-demo.mjs` 用 `new URL(import.meta.url).pathname` 拼路径，中文路径在里面是 `%E5%A4%9A…` 百分号编码，结果在**盘根**建了一整棵字面量叫 `AI%20%E5%B7%A5…` 的目录树。改成 `fileURLToPath()` 后正常。

### 2026-12-02 用户反馈返工：颜色被冲掉 + 图标（1.1.9f / 1.1.9g）

用户原话："尤其这个新野兽派，一眼看过去颜色全没了……之前还有那个阴影稍微有点若隐若现，现在怎么全没了，你还不如不改。"

三条都是真问题，全是上一轮（1.1.9e）加 hover 时引入的：

1. **新野兽派 hover 时阴影没动**。基座只写了 `transform: var(--tf-hover)`（`-2px,-2px`）和 `box-shadow: var(--shadow-lg)`，而 `--shadow-lg` 静止态就是 hover 态的值 → 卡片和影子一起平移，**相对距离零变化**，看着就是"什么都没发生"。修法：让 `--shadow-lg` 在 hover 时临时变长（8px → 10px），卡片离板子更远：
   ```css
   html:not([data-theme]) :is(.panel, .stat, .pf-card):hover,
   [data-theme="brutal"] :is(.panel, .stat, .pf-card):hover {
     --shadow-lg: 10px 10px 0 0 var(--shadow-color);
   }
   ```
   走变量覆盖而不是直接写 `box-shadow`，是因为基座必须继续吃 `--shadow-lg` 令牌（测试锁着，也保证其它主题不会被硬编码色污染）。
2. **Clay 主题把粉色主数字卡冲成灰色**。`.stat:hover` 无差别写了 `background-color: var(--surface-2)`，`.stat.lead`（珊瑚粉）也被命中。修法：`:not(.lead)` 排除，`.stat.lead:hover` 单独保留 `--pink`。**教训：给"所有卡片"加 hover 时，先 grep 一遍哪些卡本来就有专属底色**（`.stat.lead` 用 `--pink`，`.pf-card` / `.p-hero` 用 `--pc` 平台色），别用一条规则扫全场。
3. **客户端图标换成用户提供的「糖果城的小母牛」**。`build/icon.ico`（16/32/48/256 四档）+ `build/icon.png`（256）+ `ui/assets/logo.jpg`（页面 logo / favicon / 窗口图标都读它）。

**两个必须记住的打包坑（这次真把用户坑到了）**：

- **绝对不要用 rcedit 改便携版单文件 exe**。那是个 NSIS 自解压包，rcedit 只认普通 PE，一改就把 106MB 压成 317KB，双击直接 `NSIS Error: Installer integrity check has failed`。要换图标就把 `build/icon.ico` 放好，让 electron-builder 自己嵌（它会给 win-unpacked 里的 exe 和外壳都写图标）。
- **替换 dist 根目录的 exe 后必须核对大小**。上一轮我把 rcedit 弄坏的 317KB 文件误拷到 `dist/数据账房-便携版-1.1.9.exe`，用户双击就是这个报错。现在交付前固定做三件事：`ls -lh` 看大小（≈106MB）、`sha256sum` 与构建目录一致、实拖一次看是否有 4 个 `数据账房.exe` 进程起来。
- 附带一条：报错对话框还开着时，exe 会被那个卡住的进程锁住（`cp: Device or resource busy`），得先结束它再覆盖。

**图标是否真的嵌进去了，怎么验**（不用看图）：从 `build/icon.ico` 里取出 256px 那一块原始字节，在 exe 里做 `indexOf`，能找到就说明图标资源确实写进去了。这次便携版外壳 / 便携版内 exe / 绿色版 exe 三处都命中。

### 2026-12-02 第三轮：四张统计卡要"真的有色"（1.1.9h）

用户第三次反馈，截图指着总览页那四张卡："这几个颜色还是没有呀"。前两轮我都理解错了方向——他说的不是阴影、不是 hover 的描边，是**这四张卡本身要一眼看得到颜色**。

**结论：新野兽派那四支高饱和色（粉 / 柠 / 青 / 橘）要分给四张统计卡**，这是设计语言里本来就写着的（"奶油纸底 + 粉柠青橘四色"），只是之前只落在标签和小徽章上，卡片本身全是白纸。

做法（`ui/style.css` 规则区，`[data-theme="brutal"]` 前缀）：

| | 卡 1（播放/阅读，本来是粉底） | 卡 2 / 3 / 4 |
|---|---|---|
| 静态 | 左边 8px **墨色**边条 | 左边 8px **柠 / 青 / 橘**边条 |
| hover | 整块压黑、字转粉、阴影换粉 | 整块翻成自己的颜色、字转墨色 |

三个实现要点：

- **用 `border-left` 而不是 inset 阴影**：`box-sizing: border-box` 下卡宽不变，只有内容右移 4px，四列栅格不会歪（inset 阴影会和 `--shadow-*` 的硬影抢同一个属性）。
- **翻成实色底后必须把灰字转墨色**：`.stat-label` / `.stat-foot` 平时是 `--ink-2`，压在柠/青/橘上直接糊。同理 `.delta` / `.stat-tag` 这两块小牌要翻成纸白。
- **`[data-theme="brutal"]` 是规则区里唯一一处主题前缀**。四色是 brutal 独有的语言；pixel 用金框、clay 用柔光、lines 用准星、neu 用光源，套同一批彩色会串味。测试里专门有一条断言"四色翻底不许出现在非 brutal 选择器下"。

**为什么先做错了两轮**：前两轮我把"颜色"读成了"hover 时的视觉反馈"，于是加阴影、加位移、加描边——用户要的其实是静态就看得见的色块。**教训：用户说"没有颜色"时，先把页面截图里的元素按"本来该是什么色"对照设计语言查一遍，别急着往交互上想。**

**验证**：`visual-spec.test.mjs` 104 → 105 项（四色分配 / 彩条 8px / hover 翻色 / 主卡反相 / 只作用于 brutal）；全量 697 项通过。截图 + 像素采样确认（卡 3 静态左条 `#00d9ff`、hover 整块 `#00d9ff`；卡 2 hover `#ccff00`）。包：`release-1.1.9h` + `green-1.1.9`，根目录便携版 106MB、sha256 与构建目录一致、实拖有 4 个进程。


## 四个平台的指标不一样，展示必须分开设计

这是本项目最容易做错的地方，单独立一节。

### 各平台到底有哪些指标

| 平台 | 主指标 | 赞 | 评 | 藏 | 转 | 独有 |
|---|---|---|---|---|---|---|
| 抖音 | 播放量 | ✓ | ✓ | 收藏 | ✓ | — |
| 小红书 | 播放量 | ✓ | ✓ | 收藏 | ✓ | — |
| 公众号 | **阅读量** | ✓ | ✓ | **在看** | **永远没有** | — |
| 视频号 | 播放量 | ✓ | ✓ | 收藏 | ✓ | — |

### 三条不能破的规矩

**1. 平台之间绝不横向加总**

公众号的"阅读"和抖音的"播放"不是同一个东西。加起来得到的数没有业务含义。

代码里没有 `total` 这种跨平台字段，也不许加。`platformBreakdown()` 返回的是 `blocks` 数组，一个平台一块，块内只算自己的。

**2. 缺的指标整列不渲染，不是显示 0**

公众号的卡里不该出现"转发"那一格；视频号的卡里只显示已实测有来源的五件套，不保留空指标列。

实现方式：列定义全部来自 `src/platform-meta.mjs` 的 `columnsFor(platformId)`，前端 `ui/panels.mjs` 只遍历这个数组，**不自己判断平台**。

```js
// 对：照着后端给的列渲染
b.metrics.map(m => `<th>${m.short}</th>`)

// 错：写死列，然后靠 if 判断平台
`<th>播放</th><th>赞</th><th>评</th><th>藏</th><th>转</th>`  // 公众号就错了
```

**3. 指标名跟着平台走**

公众号的 `favorites` 字段业务含义是「在看」，不是「收藏」。
这个映射在 `src/platform-meta.mjs` 的 `labels` 里定义，后端算好后随 `metrics` 数组下发，前端直接用。

### 相关文件

| 文件 | 职责 |
|---|---|
| `src/platform-meta.mjs` | **唯一真相**：各平台有哪些指标、叫什么名、有没有独有指标 |
| `src/db/queries.mjs` 的 `platformBreakdown()` | 按平台各算一份，脏数据强制归 null |
| `ui/panels.mjs` | 平台卡渲染，只遍历后端给的列 |
| `ui/viz.mjs` | 图表原语（sparkline/bars/stackBar/ring/rankBars/tooltip） |
| `ui/insights.mjs` | 环比/集中度/节奏/结构，算得出来才写结论 |

### 接新平台时要做什么

1. 在 `src/platform-meta.mjs` 的 `PLATFORMS` 里加一项，**如实声明** `available`
2. 采集适配器返回统一字段，平台不提供的填 `null`（不是 0）
3. 其余全部自动适配 —— 列、指标名、图表都会跟着 `columnsFor()` 走，前端不用改

### 可视化的几条原则（照 mdldm-maitian 的做法）

- **没有数据就不画**。缺数据的日期画虚线底座，不画高度为 0 的柱子。
- **Y 轴取整**。用 `niceMax()`，刻度落成 1/1.5/2/3/4/5/7.5/10 × 10ⁿ。
- **SVG 拉伸不变形**。`preserveAspectRatio="none"` + `vector-effect="non-scaling-stroke"`，**两个都要有**，缺一个线就会被拉成面条。
- **提示用事件委托**。`[data-tip]` 挂在元素上，`installTooltip()` 委托到 `document`，图表重绘后依然有效。
- **算得出来才写结论**。`ui/insights.mjs` 里每条结论都必须有具体数字支撑，样本不够就不出这条。

## 视觉规范 V6（2026-12-01 起，五主题，改样式前必读）

**演进史**：V1 三等分白卡 → V2 编辑部纸感 → V3 现代数据看板（靛蓝 + 圆角 + 分层阴影）
→ V5 新野兽派（用户："不要看板感，要有态度"）→ **V6 四主题**（用户："取消黑白切换，内置多主题，丝滑切换"）→ **V6.1 五主题**（2026-12-02 加新拟物派）。
V3 的靛蓝 / 6-10-14px 圆角 / 模糊阴影 / 冷灰底**已经被否掉**，别往回改。
V5 的 `light-dark()` 明暗双主题**已经整体拆掉**，`test/visual-spec.test.mjs` 见到 `light-dark(` 直接红。

### 五个主题各是什么

| id | 中文名 | 一句话 | 色板文件 |
|---|---|---|---|
| `brutal` | 新野兽派 | 奶油纸底 + 墨黑粗直角框 + 零模糊硬阴影 + 四支高饱和色 + 黑体展示字 + 等宽数字（**默认**，`:root` 就是它） | — |
| `pixel` | 像素动漫风 | GBA 时代 JRPG：夜紫页面、深蓝对话框、白 4px 边框、金币黄高亮、勇者蓝主行动、全等宽像素字、零圆角零模糊、75ms 硬切、8px 网格底 + 四角角标 | `风格参考/像素动漫风.md` |
| `clay` | 粘土软糖 | 粉彩、超大圆角（卡 32 / 钮 24 / 输入 16 / 主视觉 48）、内外四段软阴影、按下去会扁（scaleX 1.05 / scaleY 0.9）、300ms 弹簧缓动 | `风格参考/粘土拟态.md` |
| `lines` | 量化线场 | 暖白纸面、1px 细线、衬线标题（Georgia / 宋体，400 字重）、Inter 正文、胶囊按钮、卡 17 / 输入 12、卡下垫同尺寸薄板代替阴影、hover 才给 8% 软影并上浮 4px、电蓝 `#2152e7` 是唯一的彩色场、检测蓝 `#267dff` 只做焦点环；**主交互按钮另有四档像素点阵底纹**（`ui/linefield.mjs`），hover 上浮 3px + 底板视差 + 点阵提亮呼吸，按下一次波纹 | `风格参考/量化线场.md` |
| `neu` | 新拟物派 | 灰蓝 `#e0e5ec` 同色材质，凸起/凹陷**只靠固定左上光源的双向柔影**区分、无彩色描边；按钮 hover 缩阴影、按下翻 inset，输入框恒凹，开关凹轨+凸钮，主按钮 blurple 是唯一实色；状态横幅一律同色凹陷 + 功能色文字（不留整条实色） | `风格参考/新拟物派.md` |

### 一句话定调（brutal）

奶油纸底 + 墨黑粗直角框 + **零模糊硬阴影** + 四支高饱和强调色 + 黑体展示字 + 等宽数字。
一个主色块一页只放一个，高矮不齐才是对的。

### 令牌层：`ui/style.css` 顶部五块（`:root` + 四个 `[data-theme=…]`）

五块**必须同名齐全**（少一个令牌，切过去那一项就掉回 brutal 的值，测试会红）。字号 / 间距只在 `:root` 定义，主题块里不许出现 `--fs-*` / `--s-*`。

| 类别 | 令牌 | brutal（默认） | 其它主题的差异 |
|---|---|---|---|
| 底/表面 | `--paper` `--surface` `--surface-2` `--sunken` | `#fffdf5 / #fff / #f3ead3 / #e8dfc6` | pixel 夜紫 `#2d1b69`；clay 奶油 `#fff7ec`；lines 纸白 `#fafaf8`；neu 四层**同色** `#e0e5ec`（凹凸只靠阴影） |
| 线 | `--rule` `--rule-strong` | `#1a1a1a / #000` | 线宽另见 `--bw-*` |
| 墨色三级 | `--ink-1/2/3` | `#111 / #3a3a3a / #5c5c5c` | 每个主题都要在 paper / surface / surface-2 三种底上 ≥4.5:1，相邻两级差 ≥8% |
| 四支强调色 | `--pink` `--lime` `--cyan` `--tangerine` | `#ff006e / #ccff00 / #00d9ff / #ff9500` | pixel 金黄 / 勇者蓝 / 翡翠 / 橘；clay、lines 压成粉彩（字改墨色） |
| 强调分工 | `--accent` `--accent-text` `--accent-on-soft` `--accent-soft` `--accent-ink` `--accent-fill` | 画图形 / 写字 / 软底上写字 / 软底 / 墨色版 / **主按钮实底** | pixel `--accent-fill` = 勇者蓝、`--on-accent` 深紫；clay `--accent-fill` = 粉彩粉、字用玫红 |
| **彩色底上的字** | `--on-accent` `--on-band` `--band-bad-fg` | 全是 `#111111`（横幅、`.tab.on`、`.btn.primary`、`.acct-chip.on`、`.send`、`.dp-preset.on`、`.stat.lead`） | clay：平台色托不住白字就换玫红字、平台色调浅；lines：粉彩块上一律墨色，只有主按钮和跌红横幅是白字 |
| 语义 | `--rise` `--rise-soft` `--fall` `--fall-soft` `--warn` `--warn-soft` | 涨=红 跌=绿（中国习惯） | 涨跌两色亮度差必须 >0.03（灰度 / 色盲分得开）；clay 涨绿压到 `#186642` 就是为此 |
| 平台 | `--p-douyin` `--p-xhs` `--p-wechat` `--p-channels/bilibili/kuaishou` `--p-unknown` | cyan / pink / `#9be500` / tangerine / `#6b6b6b` | JS 只传 `var(--p-xxx)`；`--on-accent` 在每个平台色上 ≥4.5，在 unknown 上 ≥3 |
| 字号 | `--fs-xs .8125rem / --fs-sm 1rem / --fs-base 1.0625rem / --fs-num-sm 1.25rem / --fs-num-md 1.625rem / --fs-num-lg 2.25rem` | 13/16/17/20/26/36，六档，相邻差 ≥1.2 倍 | 五主题共用 |
| 间距 | `--s-1 … --s-8` | .25/.5/.75/1/1.25/1.5/1.75/2rem，全部 4px 网格 | 五主题共用 |
| 圆角 | `--r` `--r-card` `--r-hero` `--r-input` | 全 0 | pixel 全 0；clay 24 / 32 / 48 / 16；lines 999（胶囊）/ 17 / 17 / 12；neu 16 / 24 / 24 / 16（柔和但不过圆） |
| 线宽 | `--bw-sm` `--bw` `--bw-lg` | 2 / 3 / 4px | pixel 3/4/4；clay 1/0/4（卡片无描边靠阴影）；lines 1/1/2；neu 1/0/0（几乎无描边，全靠阴影） |
| 阴影 | `--shadow-sm/md/lg` `--shadow-accent` `--shadow-tab` `--shadow-chip` `--shadow-color` `--shadow-inset(-focus/-bad)` | 只位移不模糊（`3px 3px 0 0`），`--shadow-inset*` = none | clay 内外四段全带模糊 + inset；lines 薄板 `0 6px 0 0` 零模糊、`--shadow-lg` 才带 32px 淡影（alpha ≤.1）、tab/inset = none；neu 固定左上光源双向柔影（亮 `-8 -8 16 #fff` + 暗 `8 8 16 #b8bcc2`），inset 是真凹陷 |
| 动效 | `--dur` `--ease` `--tf-hover` `--tf-active` | 120ms / `translate(-2px,-2px)` / 阴影归零 | pixel 75ms linear、hover 不位移；clay 300ms 弹簧、按下压扁；lines 150ms ease-out、hover `translateY(-4px)`、按下回原位；neu 200ms ease、hover 缩阴影不位移、按下翻 inset |
| 字体 | `--font-display` `--font-mono` `--weight-display` `--tracking-display` | Archivo Black / Space Grotesk / Arial Black + 中文黑体；数字一律等宽；900 / -0.02em | pixel 全 `Press Start 2P` + monospace；clay Nunito/Quicksand 无等宽；lines `Georgia,"Songti SC",…,serif` + Inter 正文、**400** / -0.02em；neu Inter + 中文黑体、**600** / 0 |
| 提示浮层 | `--tip-bg` `--tip-fg` | 反色 | 必须和页面底反着来（≥3:1），字底对比 ≥7 |

### 几条 brutal 的硬规矩（其它主题靠文件末尾的覆盖区改掉）

- **圆角为零**。任何卡片、按钮、chip、输入框、弹层都是直角。
- **阴影是"第二张纸"**：只位移不模糊，颜色是 `--ink-1`。hover 时元素位移 `translate(-2px,-2px)` 阴影变大，像被拿起来。
- **一个主色块一页只放一个**：总览的 `.stat.lead`（粉）或单平台的 `.p-hero`（平台色左边条）。
- **标签是胶囊里的黑字 / 反色小方块**（`.tab-badge` 黑底纸色字），不是灰色圆点。
- **彩色横幅四色分明**：`.banner.warn`（橘）`.info`（青）`.good`（青柠）`.bad`（红，字反白），横幅里的说明字和幽灵按钮都用 `--on-accent`。
- **按钮分四档**：`.btn.primary`（`--accent-fill`）/ `.btn`（纸底带硬影）/ `.btn.ghost`（透明底无阴影，横幅里用）/ `.btn.danger`（软红底红框，删除类操作）。hover / active 走 `--tf-hover` / `--tf-active`。

### 字号为什么是这六档

13 / 16 / 17 / 20 / 26 / 36，相邻比 1.23 / 1.06 / 1.18 / 1.3 / 1.38。
`--fs-base`(17) 只给 `body` 兜底，不参与阶梯比较（测试里排除了它）。
中文在 13px 以下笔画糊，所以最小就是 13；36 是首屏主数字专用，一个页面只允许一个。

### 三个必守的可访问性红线

1. **对比度实测，不靠估算**。正文 ≥4.5:1，大字和图标 ≥3:1。`test/visual-spec.test.mjs` 会重算，不达标直接红。
2. **状态不能只用颜色**。涨跌必须配 `↑↓` 箭头，账号状态点旁边必须有文字（「没数据 / 登录失效 / 未登录」）。
3. **图形色和文字色分开**。`--accent` 画边框圆点，`--accent-text` 写小字，`--accent-on-soft` 在软底上写。取值由**最难的那一种底色**决定。

### 多主题怎么切（V6，取代 V5 的明暗双主题）

- **真相只有一个**：`<html data-theme="brutal|pixel|clay|lines|neu">`。CSS 五块令牌靠它选，文件末尾的覆盖区每条都带 `[data-theme=…]` 前缀。
- **规则区只写 `var(--xxx)`**：不许写死颜色 / 圆角 / 位移 / 缓动，否则切主题时那一处不动。裸十六进制色和写死圆角都有测试守着（覆盖区、令牌块、色卡、打印块例外）。
- **覆盖区只放令牌表达不了的东西**：字体大小写 / 字重、渐变、网格、角标、`body::before` 底纹、焦点环。brutal 是默认值，不写覆盖块。
- **`ui/index.html` 的内联脚本只防闪**：放在 `<link rel=stylesheet>` 之后、不能加 `type=module`；读 URL `?theme=` → 读 localStorage `ledger.theme` → 默认 brutal，写进 `dataset.theme`，再顺手改 `<meta name="color-scheme">`（只有 pixel 是 dark，原生下拉框 / 滚动条才跟着变深）。整段 `try/catch` 包住。
- **`ui/app.js`**：`THEMES` 数组、`THEME_NAME`（中文名）、`THEME_HINT`（菜单里的一句提示）、`THEME_COLOR_SCHEME` 四张表要同步加；`applyTheme(t)` 先给 `<html>` 挂 `theme-switching` 类 → 换 `data-theme` → 改 meta → 420ms 后摘掉。顶栏「主题 · <名> ▾」按钮 + 下拉菜单（`.theme-opt[data-theme-opt]` + `aria-pressed` + 色卡），`setThemeMenu()` / `syncThemeControls()` 直接改 DOM 不整页重绘；点外面 / Esc 关闭。
- **丝滑过渡**：`html.theme-switching *` 给颜色 / 边框 / 圆角 / 阴影做 350ms 过渡（`!important`），只在切换的那 420ms 里生效，平时不开。
- **`?theme=` 深链存在时不写 localStorage**（截图 / 预览不能污染用户选择）。
- **色板对比度是手算过的**（`test/visual-spec.test.mjs` 按主题循环重算）：pixel 的红 / 绿 / 金字在 `--accent-fill #4a90d9` 上都清晰；clay 平台色调浅后白字换玫红字；lines 三级墨在 `--surface-2 #eeeeeb` 上 `--ink-3` 约 4.63:1 临界，再浅就不达标。

### 各主题的特例

| 东西 | brutal / pixel | clay | lines | neu | 为什么 |
|---|---|---|---|---|---|
| 彩色底上的字 | `#111` / 深紫 | 平台色上玫红、粉彩块上玫红 | 粉彩块上一律墨色，只有主按钮 / 跌红横幅白字 | 同色底上只留功能色文字（coral / mint / blurple），实色块只剩主按钮 | 粉彩 / 灰蓝底都托不住白字 |
| 硬阴影 | 墨黑 | 换成内外四段软阴影 | 换成卡下薄板 | **固定左上光源的双向柔影**（亮 + 暗成对），凸起与凹陷只靠方向翻转 | 黑纸上的黑阴影看不见；纸面上硬影太冲；新拟物没有阴影就没有形态 |
| 提示浮层 | 深底浅字 | 浅底深字 | 墨底纸字 | 浅底深字 + 双向柔影 | `--tip-bg/fg` 必须和页面底反着来 |
| hover | 位移 `-2px,-2px` / 不位移 | 不位移（弹簧只给按钮） | 上浮 4px + 8% 软影 | **缩阴影**（远→近），零位移 | 各主题手感不同 |
| 标题 | 黑体 900 大写 | 圆体 800 | **衬线 400，去大写** | Inter **600**，去大写 | 线场是"账本"味，不要喊；新拟物要软而不弱 |
| 聚焦 | 2px 黑环 | inset 高光 + 环 | **2px 检测蓝 `#267dff` 外环 offset 4** | 2px blurple 外环 + 内白描边 | 检测蓝只做焦点环 / 线，不做填充 |

### 版式：主动打破等分

- **禁止三张以上等宽等高卡片并排**。`.stats-row` 是「一大三小」：`.stat.lead` 占一列但颜色和阴影压过其他三张。
- 分析卡用 6 列栅格按权重分配（周环比/集中度各 2 列，节奏/峰值各 1 列）。
- 单平台 `.p-hero` 三列：平台名 + 主数字 + 侧注，左边 12px 平台色条。
- 底部工作区 `.two-col` 用 `3fr / 2fr`，不是对半。

### 两个 `align-items: start`（都很关键）

默认 `stretch` 会把内容短的卡硬撑成和邻居一样高：`.pf-grid` 空平台卡被撑成 496px、`.two-col` 采集状态卡凭空多出 380px 空白。**高矮不齐才是对的**。

### 响应式：两层

1. **`@media (max-width: 1180px / 820px)`** 管整个窗口变窄：对话面板变成右下角浮窗、标签条折行。
2. **`@container content (max-width: 760px)`** 管**内容区**变窄（对话放大态）：
   hero 两列、侧栏跨整行、`.wb-hint` 隐藏、`.two-col` 单列、日期弹层单列 `100cqw`。
   `.content` 上声明 `container-type: inline-size; container-name: content`。

所有 `grid-template-columns` 一律 `minmax(0, 1fr)`，不写裸 `1fr`；表格必须包 `.table-scroll`。

### 其他容易忘的

- 字号一律用 `rem`；`line-height` 用无单位数（`1.6`）；正文 ≥1.5。
- 标题 `text-wrap: balance`，正文 `text-wrap: pretty`，不要用在 `*` 上。
- 长文本限宽 `max-inline-size: 72ch`（横幅 / 说明）。
- `prefers-reduced-motion: reduce` 关动画；`prefers-contrast: more` 把线和墨色拉到纯黑纯白；`print` 去掉阴影 / 顶栏 / 对话 / 导出 / 页脚印章。
- 中文不要用斜体。
- **`html, body {}` 不要合并写**：测试按选择器找 body 的行高，合并写会读错位置。

### 视觉规范有测试守着：`test/visual-spec.test.mjs`（105 条，按五主题循环）

| 测试守什么 | 碰坏了会怎样 |
|---|---|
| 五块主题令牌同名齐全（字号 / 间距除外，只许在 `:root`）；没有 `light-dark(` 残留 | 切到某个主题时那一项掉回 brutal 的值 |
| 四个非默认主题块必须存在、顺序在规则区之前 | 规则区 `var()` 被后写的块覆盖顺序干扰 |
| `--ink-1/2/3` 在三种底色上都 ≥4.5:1，相邻两级差 ≥8%（每主题） | 灰字看不清 / 三级挤成两级 |
| `--accent` 画图形必须 ≥3:1；`--accent-text` 四种底色 ≥4.5:1；`--accent-on-soft` 软底上 ≥5.5 | 强调色分工乱 |
| `--on-accent` 在 `--accent-fill` 和六个平台色上 ≥4.5、在 unknown 上 ≥3；`--on-band` 在四支强调色上 ≥4.5；`--band-bad-fg` 在 `--fall` 上 ≥4.5 | 彩色底上的字糊成一片 |
| 涨跌两色亮度差 >0.03；涨跌必须带 `↑↓` 箭头 | 灰度 / 色盲分不出涨跌 |
| 字号恰好六档（排除 base），相邻差 ≥1.2 倍 | 层级消失 |
| 圆角令牌只有四个，各主题钉死（brutal/pixel 全 0；clay 32/48/16/24；lines 17/17/12/999；neu 16/24/24/16）；规则区不许写死圆角 | 冒出 6px/10px 散值 |
| 阴影按主题钉死：brutal/pixel 零模糊无 inset；clay 每段都有模糊且有 inset；lines 薄板只往下垫零模糊、lg 模糊 ≤32 且 alpha ≤.1、tab/inset = none；neu 双向柔影（亮暗成对）+ inset 是真凹陷 | 退回看板感的软阴影 / 线场显脏 / 新拟物失去凹凸 |
| 线宽：brutal 2/3/4，pixel 3/4/4，clay 1/0/4，lines 1/1/2，neu 1/0/0（几乎无描边） | 1px 细线在不该出现的地方回来了 / 新拟物冒出实色边框 |
| 动效：pixel 75ms linear 不位移，clay 300ms 弹簧按扁，brutal 120ms 位移，lines 150ms ease-out 上浮 4px，neu 200ms ease-out 缩阴影不位移、按下 inset | 手感串味 |
| 字体：pixel `Press Start 2P`+monospace，clay 无 monospace，lines 标题含 Georgia + Songti、正文 Inter、字重 400、字距 -0.02em，neu Inter + 600 / -0.01em | 衬线 / 等宽用错主题 |
| 覆盖区每条规则都带 `[data-theme="pixel\|clay\|lines\|neu"]` 前缀；pixel 有 8px 网格、clay 有白→奶油渐变、lines 有 1/2/3/4px 四条不同周期的竖线 + 2px 检测蓝焦点环 + 去大写、neu 有同色凹陷状态条 + 凹轨开关 + blurple 焦点环 | 覆盖区的样式漏到别的主题 |
| 规则区不许出现裸十六进制色 | 切主题时那一处颜色不动 |
| `index.html` 防闪脚本认识五个主题、写在 `<link>` 之后模块之前；`app.js` 的 `THEMES` / `THEME_COLOR_SCHEME` / `THEME_NAME` / `THEME_HINT` 四张表齐全、有 `theme-switching` | 主题菜单显示 undefined / 切换闪白 |
| `html.theme-switching` 过渡块放文件最后，含颜色 / 边框 / 圆角 / 阴影 350ms | 切换变成硬跳 |
| `.pf-grid` / `.two-col` 必须有 `align-items: start` | 卡片被拉齐，白占上千 px |
| 栅格不许用裸 `1fr`；表格必须包 `.table-scroll` | 手机上表格撑破整页 |
| 所有 `var()` 引用的令牌必须有定义；没有引用的令牌必须删掉 | 拼错静默失效 / 死令牌堆积 |
| 卡片悬停基座存在且只吃 `--tf-hover` / `--shadow-lg`；四个主题的卡片 hover 声明体**互不相同**；`.insight:hover` 不许有 `transform` | 某主题没反应 / 四个主题抄成一份 / 卡中卡双重上浮 |
| pixel 的 hover 只许用 `background-color`（不许 `background` 简写） | 四角 8×8 角标被刷掉 |
| 行 / 图例 / 图表柱三处反馈，四个主题各覆盖至少两处 | 只有大卡有反应 |
| `datafx.mjs` 只写 `--mx` / `--my`、只认 `pointerType === 'mouse'`、`passive`、rAF 合帧、reduced-motion 不挂监听；`--mx/--my` 有 `@property` 注册（`inherits: true` + `initial-value: 50%`）；所有 `[data-fx="on"]` 选择器都以 `[data-theme=…][data-fx="on"]` 开头 | 触摸屏乱闪 / 滚动手感变差 / 伪元素读不到坐标 / 没 JS 时留一坨死光 |
| 字号、间距、圆角以外的尺寸也要在 4px 网格上 | 随手写 13px 间距 |
| 必须有 reduced-motion / contrast / print / focus-visible 分支 | 无障碍退化 |
| 正文行高 ≥1.5 | 中文排版挤 |

**跑之前先看失败信息**：每条断言都写了「为什么会红」和「应该怎么改」。
测试里的阴影解析器接受裸 `0`（`0 4px 0 0` 和 `0px 4px 0px 0px` 都行），`@media print` 用括号配对整块抠掉，别再用懒匹配正则。

## 硬约束（改代码前必读）

### 1. 数字归代码，解释归模型

任何加减乘除只能出现在 `src/metrics/`。模型只接收算好的结果。

`src/llm.mjs` 有三道防线，**不要拆掉任何一道**：

1. `SYSTEM_PROMPT` 六条硬规则（不许算数、缺失说没采到、不许编因果、不给建议清单、不用黑话、150 字内）
2. `buildContext()` 只喂算好的数字，null 渲染成"未采到"
3. `auditOutput()` 事后拦截越界（自己算百分比 / 编因果 / 给清单 / 超长）

`/api/analyze` 会把 `context` 一起返回前端，让人能展开核对模型有没有瞎说。**这个设计是故意的，别省掉。**

### 2. 算不出来就返回 null，绝不用 0 冒充

```js
// 对
return valid.length ? valid.reduce(...) : null;
// 错 —— 这会让界面显示 "0 播放"，而实际是"没采到"
return valid.reduce(..., 0);
```

前端 `fmt()` / `pct()` 会把 null 渲染成 `–`。

**总播放尤其严格**：只有**全部**作品都有播放数才求和，差一条就是 `null`。

### 3. 采集失败不写脏数据

`validatePosts()` 校验不过就整批抛错，`savePosts()` 整批事务回滚。**不许"先存一部分"**。

翻页器同理：**翻页后内容没变、签名重复、超页数上限，一律抛错不保存**。宁可没数据，也不要半截数据被当成全量。

### 4. 只用登录态，不存密码

所有平台靠用户自己扫码登录，登录态在 `data/chrome-profile/`。

### 5. 前端不做计算

`ui/app.js` / `ui/panels.mjs` / `ui/insights.mjs` 只做字符串拼接。发现前端有 `+` `-` `*` `/` 就是 bug。

唯一的例外是 `ui/viz.mjs` 里的**几何映射**（把数值映射成 SVG 坐标）。它算的是"画在哪个像素"，不是"业务指标是多少"，这个可以放在前端。业务数字一律来自后端。

### 5.1 authoritative：什么时候敢把作品标成下架

`savePosts(platform, rows, { authoritative })` 这个开关**默认 false**，只有真实整轮采集才传 true。

```js
// 真实采集（runner.mjs）：拿到的是完整在架列表，可以淘汰
savePosts(id, posts, { collectedAt: startedAt, authoritative: true });

// 补历史 / 按天分批写 / 导数据：绝对不能淘汰
savePosts(id, posts, { collectedAt: someDay });   // 默认 false
```

**为什么必须有这个开关**（真实踩过的坑）：

原来无条件执行 `UPDATE posts SET active = 0 WHERE platform = ?`，逻辑是"先把全部标下架，再把这批的置回在架，没出现的就自然淘汰"。

这个逻辑只在"这批就是平台当前的完整列表"时成立。**按天分批写入历史数据时，写第二天的数据会把第一天的作品全标成下架**，连带：

- 发布节奏 `avgGapDays` 算错（只数到最后一篇）
- 作品排行榜漏掉大部分作品
- 集中度分析完全失真

症状极隐蔽：`analysis.test.mjs` 里"平均发布间隔应为 3 天"算出来是 1 天，查了半天才发现 `posts` 表里历史作品的 `active` 全是 0。

### 6. 改指标必须同步改测试

`src/metrics/` 改一处，`test/metrics.test.mjs` 必须跟着改。**测试文件就是口径的定义**。

### 7. 诊断包不许带凭证

`src/diagnose.mjs` 是"发给别人看"的文件。只能带布尔值和错误文本，不许带 cookie / token / apiKey / chrome-profile 路径。

`test/diagnose.test.mjs` 里有一条 canary 测试：写一个假 key 进去，然后扫全 JSON 确认搜不到。改这个文件后必须跑它。

### 8. 状态更新必须 upsert

`setPlatformState()` 用 `ON CONFLICT DO UPDATE`，不是 `UPDATE`。

**踩过的坑**：用 `UPDATE` 时，如果平台还没进 `platforms` 表（第一次采集，或 `ensurePlatforms` 没跑到），更新会**静默匹配 0 行**——登录时间和错误信息全丢，界面永远显示"未登录"，很难查。

## 目录

```
src/
├── config.mjs                配置读取（env 可覆盖）
├── main.mjs                  启动入口（建表 → 起服务 → 起定时器）
├── server.mjs                HTTP 服务 + 30+ 个 API 路由（读接口统一 from/to/account）
├── platform-meta.mjs         ★ 各平台指标能力声明（唯一真相）
├── export.mjs                CSV（BOM / 转义 / CRLF）+ 零依赖 zip（store/deflate）+ 列定义
├── llm.mjs                   大模型解释层（含防幻觉三道防线）
├── chat.mjs                  多轮对话上下文（拼区间 / 账号快照）+ SSE
├── scheduler.mjs             定时采集（补跑 + 重试 + 状态查询）
├── backup.mjs                备份/恢复（VACUUM INTO）
├── diagnose.mjs              诊断包 + 自检
├── db/
│   ├── index.mjs             建表、迁移（v2 多账号）、读写、账号槽 CRUD、测试库隔离
│   └── queries.mjs           查询 + normRange 区间 + analysis() + platformBreakdown()（含账号槽）+ 导出原始行
├── metrics/
│   └── index.mjs             全部口径（纯函数，无 IO）
└── collect/
    ├── browser.mjs           CDP 驱动（含真实鼠标点击、条件等待、按账号分 profile、实例登记簿 / 5s 超时 / 不接管外部实例）
    ├── registry.mjs          适配器注册表
    ├── runner.mjs            调度（失败隔离，真实采集传 authoritative:true，按账号跑）
    ├── validate.mjs          校验器
    ├── parse.mjs             中文单位/时间解析
    ├── paginate.mjs          通用翻页器
    ├── calibrate.mjs         小红书校准
    └── platforms/
        ├── _template.mjs     接新平台照抄这个
        ├── index.mjs         注册入口（同时写入 platforms 表）
        ├── douyin.mjs        抖音（页内 work_list 接口）
        ├── wechat.mjs        公众号（JSON 接口）
        ├── xhs.mjs           小红书（按位置）
        └── channels.mjs      视频号（shadow DOM，实验性）
ui/
├── index.html                 骨架（favicon = logo.jpg，标题带品牌 ID，防闪白：?theme= / localStorage → <html data-theme>）
├── app.js                     主壳：状态 / hash 路由 / 日期选择器挂载 / 导出菜单 / 账号增删改 / 登录采集 / 三态对话 / 主题菜单 / toastError·askConfirm
├── views.mjs                  ★ 纯渲染：总览 / 单平台 / 设置 / rangeBar / accountBar / aboutCard（BRAND_ID / LOGO_SRC）
├── datepicker.mjs             ★ 日期区间选择器：纯函数 + createRangePicker()
├── chat.mjs                   对话面板三态 + SSE 流式（`sseSplit()` 兼容 CRLF）
├── linefield.mjs              量化线场按钮像素点动效（canvas，四档量化 + 流动噪声 + 指针弹簧；离屏暂停 / 尊重 reduced-motion / 主题菜单开关）
├── shared.mjs                 颜色 / 名称 / 文案 / niceMax
├── viz.mjs                    ★ 图表原语：sparkline/bars/stackBar/ring/rankBars/tooltip
├── panels.mjs                 ★ 平台分栏：四平台各一卡，只显示各自有的指标
├── insights.mjs               ★ 分析结论：环比/集中度/节奏/结构（算得出来才写）
├── assets/logo.jpg            「糖果城的小母牛」logo（防伪标识）
└── style.css                  ★ 设计系统 V6：五块令牌（:root=brutal / pixel / clay / lines / neu）+ 全令牌化规则区 + 主题菜单 + 覆盖区 + 丝滑过渡
scripts/
├── seed-demo.mjs              演示数据（默认写 demo.db，--force 才碰主库）
├── clear-demo.mjs             清演示数据
├── calibrate-xhs.mjs          小红书校准命令行
└── shoot-themes.mjs           五主题截图（Electron 离屏，参数走环境变量 SHOOT_BASE / SHOOT_OUT / SHOOT_SPECS）
```

**带 ★ 的文件是"平台差异化展示"这条线的核心，改之前先读上面那一节。**

## 数据流

```
适配器 listPosts()
    ↓ 返回统一结构 [{postId, title, views, ...}]
validatePosts()  ← 校验，不过就整批抛错
    ↓
savePosts()      ← 事务写入 posts + post_stats + account_daily
    ↓
queries.overview() ← 读出来 + 算好指标
    ↓ HTTP JSON
ui/app.js        ← 只渲染，不算数
```

可选支路：

```
queries → llm.buildContext() → 模型 → llm.auditOutput() → 界面（附原始 context 供核对）
```

## 接口（30+ 个）

**读接口统一接受 `from` / `to`（`YYYY-MM-DD`）/ `account`（账号 id，空 = 全部合并）**；只传 `days` 时按 `days=30 → [今天-29, 今天]` 算，和界面「近 30 天」一个口径。

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/overview` | 首页卡片 + 平台占比 + 缺失账号（`missing[].{accountId,label}`）+ `accounts[]` |
| GET | `/api/trend?from=&to=` | 趋势 |
| GET | `/api/top-posts?from=&to=&limit=20` | 作品排行 |
| GET | `/api/post?platform=&postId=` | 单作品曲线 |
| GET | `/api/analysis?from=&to=` | 全局分析：环比/峰值/结构/集中度/节奏/粉丝/覆盖度 |
| GET | `/api/platform-breakdown?from=&to=` | **按平台分栏**：每平台一块（含 `accounts[]` 账号槽 + `hasData`），指标按各自能力声明，不跨平台加总 |
| GET | `/api/status` | 平台 + 日志 + 采集任务 + 定时状态 + **登录会话 `login`** |
| GET | `/api/platforms` | 已注册平台（含实验性/校准标记 + 指标能力声明） |
| GET | `/api/accounts` | 全部账号槽（按平台分组，主号在前） |
| POST | `/api/accounts` | 新增账号 `{platform, label}`；同名 409 |
| POST | `/api/accounts/rename` | `{platform, accountId, label}` |
| POST | `/api/accounts/toggle` | `{platform, accountId, enabled}` 启停（停用 = 不采集、不进汇总，数据保留） |
| POST | `/api/accounts/delete` | `{platform, accountId, confirm:true}` **真删**，连数据一起；默认号 400 |
| GET | `/api/export.csv?from=&to=&platform=&account=` | 作品表 CSV（UTF-8 BOM，`attachment` 文件名带区间） |
| GET | `/api/export.zip?from=&to=&platform=&account=` | 整包：`posts.csv` / `daily.csv` / `followers.csv` / `manifest.json` |
| GET | `/api/settings` | 采集时间、自动开关、模型配置（**含 `llm.{provider,model,effort,profiles[]}`**） |
| POST | `/api/settings` | 改设置（会校验时间格式；接受 `body.llm`） |
| POST | `/api/analyze` | AI 一次性解读（返回 text + context + audit） |
| GET | `/api/llm-config` | 当前大模型配置 + 供应商预置表 |
| GET | `/api/models` | 从供应商拉模型列表（失败退回预置，`source:'preset'`） |
| POST | `/api/chat` | **多轮流式对话**（SSE），body `{message, history, from, to, platform, account, model, effort}` |
| GET | `/api/backups` | 备份列表 |
| POST | `/api/backup` | 立刻备份 |
| GET | `/api/self-check` | 逐项自检 |
| POST | `/api/diagnose` | 导出诊断包 |
| GET | `/api/diagnose/download?file=` | 下载诊断包 |
| POST | `/api/collect` | 开始采集（异步，202），body `{platforms[], accounts[]}` |
| POST | `/api/scheduler/run` | 手动触发定时流程（含备份） |
| POST | `/api/login` | **开始登录会话** `{platform, accountId}`：打开登录页（不抢前台）+ 后台轮询，成功自动关窗；每账号独立 Chrome profile |
| POST | `/api/login/cancel` | 取消登录会话 |
| POST | `/api/login/dismiss` | 收起"已登录/失败"横幅 |
| POST | `/api/login/done` | 旧版手动收尾接口，保留兼容 |

### `/api/platform-breakdown` 返回结构

这是"平台差异化界面"的数据来源，**不要往里面加跨平台汇总字段**：

```js
{
  days: 30, from: '2026-11-02', to: '2026-12-01',
  account: null,                    // 当前过滤的账号；null = 全部合并
  blocks: [{
    platform: 'wechat',
    account: null,
    name: '公众号',
    viewsLabel: '阅读量',          // 主指标叫阅读不叫播放
    metrics: [                     // ← 界面照着这个渲染列，不要自己写死
      { key: 'views',     label: '阅读', short: '阅读' },
      { key: 'likes',     label: '点赞', short: '赞'   },
      { key: 'comments',  label: '评论', short: '评'   },
      { key: 'favorites', label: '在看', short: '在看' },  // 公众号特有命名
    ],                             // 注意：没有 shares，平台不给
    available: { views: true, likes: true, comments: true, favorites: true, shares: false },
    accounts: [                    // ← 账号栏照这个渲染，主号在前
      { accountId: 'default', label: null, enabled: true, loginAt: '…', lastSyncAt: '…', lastError: null, hasData: true },
      { accountId: 'acc2', label: '小号', enabled: true, …, hasData: false },
    ],
    hasData: true,
    totals: { views: 785, likes: 94, comments: 12, favorites: 32, shares: null },
    perPost: { ... },              // 单篇均值，平台没有的指标为 null
    series: [{ day: '2026-11-30', total: 785, posts: 33 }],
    wow: { thisWeek, lastWeek, change, text, direction },
    posts: [{ ...每篇都带 columns 定义 }],
    cadence: { count, avgGapDays, last7Days },
    fans: { current, startOfPeriod, gainInPeriod },
  }, /* 其他平台同理 */],
  matrix: { columns: [...], rows: [...] },  // 指标对照表
  note: '各平台指标口径不同，不做跨平台加总…',
}
```

## 数据库

`data/app.db`，`node:sqlite` 内置，**不需要原生模块、不需要 electron-rebuild**。

加表/改字段：在 `src/db/index.mjs` 的 `MIGRATIONS` 数组**末尾追加**一个函数，不要改历史版本。
当前 schema v2 = 多账号：所有数据表加 `account_id` 列并进主键，老数据归到 `default`（迁移前自动备份 `data/app.db.bak-v1-*`）。

| 表 | 用途 | 主键 |
|---|---|---|
| `platforms` | **账号槽**（一个平台一行一个账号）：登录、同步、错误、`label` 显示名、`enabled` | `(id, account_id)` |
| `posts` | 作品主表 | `(platform, account_id, post_id)` |
| `post_stats` | 每日快照 | `(day, platform, account_id, post_id)` |
| `account_daily` | 每日汇总（算日增用，多账号一天多行，查询层按天合并） | `(day, platform, account_id)` |
| `followers` | 粉丝历史 | 含 `account_id` |
| `settings` | 键值配置 + schema 版本 | |
| `logs` | 操作日志 | |

### 多账号的几条规矩

- `account_id` 只允许 `[a-z0-9-_]`（`slugAccountId()`），因为它直接当 Chrome profile 目录名；中文只存 `label`。
- `default` 是保留 id，代表"主号"，**不能删**（`removeAccount()` 返回 `{ok:false}`）。
- 同名 `label` 不重复建（`addAccount()` 返回 `created:false` + 已有 id）；没指定 id 就自动编号 `acc2 / acc3 …`。
- 查询层 `account=null` 表示**全部账号合并**；给了就只看那一个。多账号合并是 `SUM` 到平台维度，不是简单拼接。
- 停用（`enabled=0`）的账号：不采集、不进汇总，但数据保留。
- **账号顺序两处要一致**：`listPlatforms()` 和 `platformBlock()` 的 `accountSlots` 都是「主号第一，其余按 `created_at`」。

**必须每天存快照**，不能只存最新值——否则算不出趋势和日增。

## 定时采集的逻辑

不引 cron 库，每分钟醒一次自己判断。看着笨，但能正确处理真实场景：

| 场景 | 行为 |
|---|---|
| 到点 | 跑 |
| 电脑睡眠错过（10 分钟内） | 醒来补跑 |
| 错过很久但还在当天 | 仍然跑（比一天没数据好） |
| 凌晨 1 点才开电脑 | 等第二天正常时间（不打扰） |
| 今天已经跑过 | 跳过 |
| 采集失败 | 30 分钟后重试**一次**，只一次 |
| 程序重启 | 从 `logs` 表读上次成功日，仍知道今天跑没跑过 |

采集成功后自动备份 + 清理超过 `keepDays` 的旧备份。

`shouldRunNow()` 是纯函数，`test/scheduler.test.mjs` 有 15 个用例覆盖这些场景，改逻辑先改测试。

## 测试

```bash
npm test
# 等价于 node --test "test/*.test.mjs"
```

Windows 下必须用 glob，`node --test test/` 会报 MODULE_NOT_FOUND。

### 测试库自动隔离（重要）

`src/db/index.mjs` 检测到 `NODE_TEST_CONTEXT` 环境变量时，会改用 **`data/test.db`** 而不是 `data/app.db`，并自动建表。

**为什么要这样**：`test/collect.test.mjs` 里的调度测试会真的调 `savePosts()` 落库。早期没隔离时，每跑一次测试就往真实库里塞一个假平台（历史上塞出过 `good`），界面上凭空多出不存在的平台，得手工清。

**验证隔离是否生效**：

```bash
npm test
# 跑完检查主库，应该只有 douyin/wechat/xhs/channels
```

`data/test.db` 可以随时删，跑测试会重建。

| 文件 | 用例数 | 覆盖 |
|---|---|---|
| `metrics.test.mjs` | 42 | 指标口径 |
| `db.test.mjs` | 38 | 建表/写入/null 语义/查询层/时区 |
| `visual-spec.test.mjs` | 30 | 新野兽派视觉合同（令牌双值 / 对比度 / 零圆角 / 零模糊阴影 / 线宽三档 / 死令牌…） |
| `ui-render.test.mjs` | 39 | viz / panels / insights 纯渲染 + views.mjs 的日期条 / 账号栏 / 关于卡 / **防伪标识（品牌 ID + logo 文件存在）** |
| `collect.test.mjs` | 23 | 校验器/注册表/调度 |
| `accounts.test.mjs` | 23 | 多账号：slug / 增删改查 / 同名去重 / 默认号不可删 / 查询层按账号过滤 / `normRange` 区间 |
| `llm.test.mjs` | 22 | 上下文组装 + 越界拦截 |
| `platform-meta.test.mjs` | 21 | 各平台指标声明 |
| `parse.test.mjs` | 21 | 中文单位与时间解析 |
| `analysis.test.mjs` | 20 | 分析层 |
| `diagnose.test.mjs` | 19 | 诊断包 + 凭证零泄漏 + 自检 |
| `datepicker.test.mjs` | 18 | 日期选择器纯函数：预设 / 月历 42 格 / 点击状态机 / 文案 / 天数 |
| `backup.test.mjs` | 18 | VACUUM 产出 / 快照语义 / 恢复防护 |
| `paginate.test.mjs` | 18 | 翻页异常 + 校准 |
| `adapters.test.mjs` | 17 | 适配器契约 + 注册表完整性 |
| `scheduler.test.mjs` | 16 | 时间判断边界 |
| `export.test.mjs` | 13 | CSV BOM/转义/CRLF；zip 结构（签名/中央目录/CRC/deflate 解回原文）；列定义 |
| `browser-modes.test.mjs` | 10 | 无头/有头模式切换、登录互斥 |
| `paths.test.mjs` | 7 | 数据只能在 exe 同级 data/ |
| `startup.test.mjs` | 4 | 全新空库启动顺序 |
| `channels-login.test.mjs` | 9 | 视频号登录态判定：营销页 URL 锚 / 顶页专属词（视频号ID+关注者）缺一不可 |
| `channels-list.test.mjs` | 28 | 视频号分页 + Vue 卡片数据 + **标题四级兜底/长标题不溢出** + 隐藏合集分页过滤 + 完整性交叉校验 + 粉丝数 |
| `douyin-list-api.test.mjs` | 19 | 抖音页内接口分页：has_more 终点 / total 上界 / cursor 停滞 / 指标口径 |
| `login-state-marketing.test.mjs` | 12 | 四平台登录态判定 vs 营销页 / 骨架屏（含抖音 ok 复核接线） |
| `llm-api.test.mjs` | 9 | **SSE 切分（CRLF/CR/跨 chunk 残留）/ 思考参数不被支持时剥离重试 / baseURL 归一化 / 错误翻译** |

> 实际运行以 `npm test` 输出为准（部分文件有循环生成的用例；visual-spec 按五主题循环）。

**测试文件并行跑，共用 `data/test.db`**：每个文件只能清理**自己专用前缀**的平台 id（`unit_test_%` / `an_test` / `pm_test_%` / `acct_test` …）。用了别人的前缀就会被对方在跑的中途清掉数据，表现为"偶发挂、重跑就好"。

**适配器契约测试**（`adapters.test.mjs`）的作用：适配器里的解析逻辑写在页面字符串里，Node 侧测不到；但"返回结构对不对"能测。这是适配器和框架之间唯一的契约，改了适配器返回值必须同步改这里。

## 常见翻车点

| 现象 | 原因 | 解法 |
|---|---|---|
| 起服务瞬间退出且不报错 | 直接跑了 `src/server.mjs` | 用 `npm start`（指向 `main.mjs`） |
| `EADDRINUSE` | 上次没退干净 | `netstat -ano \| grep ":8788" \| grep LISTENING` 找 PID 后 kill |
| `MODULE_NOT_FOUND` | 测试用目录 | 改成 `"test/*.test.mjs"` |
| 数据恢复后还是空的 | WAL 未合并 | 先停服务再复制；`restore()` 已自动删 `-wal`/`-shm` |
| 界面显示英文平台 id | 测试遗留假数据 | 跑测试已自动隔离；历史遗留的 `DELETE` 四张表（`platforms`/`followers`/`post_stats`/`account_daily`） |
| 实现了新平台但界面看不到 | 只注册到内存没写库 | `registerAll()` 已改为同时 `ensurePlatforms()`；有回归测试守着 |
| 采集后粉丝数不变 | 粉丝是次要数据，失败不影响主体 | 看 `logs` 表的 `followers-failed` |
| 恢复备份后文件被占用删不掉 | 校验时异常没关连接 | `restore()` 已改为 `finally { close() }` |
| 测试之间互相影响 | 测试库在多次运行间保留数据 | 断言前先清理对应 id，别依赖"空库"前提 |
| **点「立即采集」没反应 / 采完界面不变** | `renderTopbar()` 被调用但没定义 → `ReferenceError`，整条流程断在那一步 | 已补上定义（`ui/app.js`）；`bindTop()` 单独负责重建后的重新绑事件。**这类"函数被调用但根本不存在"的错误只会出现在运行时**，改完前端一定要用 `--dump-dom` 开一次页面看有没有 `.banner.bad` |
| **历史作品被标成下架，排行/节奏/集中度全错** | `savePosts()` 无条件把全平台标 `active=0`，分批写入时把前一天的作品也标掉了 | 传 `authoritative: true` 才会淘汰，默认 `false`。见"硬约束 5.1" |
| **公众号的"收藏"其实是"在看"** | 统一字段 `favorites` 在不同平台业务含义不同 | 显示名由 `src/platform-meta.mjs` 的 `labels` 声明，前端不判断平台 |
| **公众号显示"转发 0"，好像没人转发** | 平台不给转发数，被当成了 0 | 公众号 `available.shares = false`，那一列整列不渲染；`totals.shares` 强制归 null |
| **界面被一套统一表格硬套，指标对不上** | 四平台口径不同却用同一套表头 | 走 `platformBreakdown()` + `columnsFor()`，每平台一套列 |
| **视频号「已读 5 条」却报滚动没加载、本次不保存** | 旧逻辑只向上找 8 层且只认 `auto/scroll`，漏掉页面级滚动和 `hidden` 溢出容器 | 1.1.2 检查完整祖先链和页面滚动元素，用 `scrollOutcome()` 判定到底；未到底/加载中/超 40 轮仍不保存 |
| **源码已修但用户截图还是旧文案 / 旧行为** | 用户运行的 exe / app.asar 是修复前构建，源码修改不会进旧包 | 先核对构建时间和 asar 内容，再重新打包交付；不要把旧包现象当新代码回归 |
| **改完前端一片空白，什么错都不报** | ES module 里某个函数抛错，`catch` 把错误写进 `.banner.bad`，页面看着像"没数据" | 用 Chrome `--headless --dump-dom` 抓一次，grep `banner bad` / `NaN` / `undefined` |
| **迷你曲线被拉成面条** | 少了 `vector-effect="non-scaling-stroke"` | SVG 拉伸必须同时有 `preserveAspectRatio="none"` 和 `vector-effect="non-scaling-stroke"` |
| **图表提示不显示** | 逐元素绑了 `mouseover`，重绘后失效 | 用 `[data-tip]` + `installTooltip()` 事件委托，一次安装永久有效 |
| **再启动一次甩一屏 `EADDRINUSE` 堆栈** | 端口被占用时没拦，Node 直接抛未捕获异常 | `main.mjs` 的 `startWithPortGuard()`：先探端口，已有本程序在跑就提示"已经开着了"并**退出码 0**；被别的程序占就说清怎么换端口 |
| **连点两次「立即备份」，第一次的备份消失** | 备份文件名 `stamp()` 只精确到**分钟**，同 tag 同分钟撞名；`backupNow()` 里 `if (exists) unlink()` 直接把前一个删了 | ① `stamp()` 精确到秒；② 撞名时 `uniqueName()` 加 `-2`/`-3` 序号，**绝不删已有备份** |
| **测试偶发挂 1 个，重跑就好** | ① 测试库跨运行累积真实平台数据；② 备份文件名同分钟撞名；③ **用了别的测试文件的清理前缀**（`unit_test_%` 被 db.test 在并行进程里顺手清掉） | 测试里凡是验证具体平台行为的都用**自己文件专用**的带前缀假 id；需要真实平台 id 时只做**结构性断言**（字段为 null），不断言数值 |
| **整页停在「加载中…」，控制台没报错** | `datepicker.mjs` 里 `parseDay` 少了一个右括号 → 模块语法错误 → `app.js` 整个没执行 | 改完 `.mjs` 先 `node --check`（或 `node -e "import('./ui/datepicker.mjs')"`）再开页面 |
| **`?chat=wide` 深链永远无效** | 模块顶部 `let CHAT_MODE = readChatMode()` 调用时，`CHAT_FROM_URL` 还在下面没声明 → 暂时性死区抛错，被 `catch` 吞掉返回默认值 | 先声明 `let CHAT_MODE='docked'`，在函数定义之后再 `CHAT_MODE = readChatMode()`。**模块顶层的 `let` 不要依赖后面才声明的变量** |
| **`?dp=1` 打开一下就被关掉** | boot 第一次 render 打开了选择器，hash 恢复重绘时 `render()` 开头 `dp.close()` 又关了 | 深链打开放到 boot 里 hash 恢复**之后** |
| **截图深链参数不生效** | 写成 `/#wechat?dp=1`，整段被当成 hash | 查询串必须在 `#` 之前：`/?dp=1#wechat` |
| **「N 个账号还没数据」横幅里的按钮被撑成 240px 高** | `.banner-main{flex:1 1 240px}` 在纵向布局的 `.miss-banner` 里 240 变成了高度 | `.miss-banner .banner-main{flex:none}` |
| **visual-spec「正文行高」误报** | `html, body {}` 合并写，测试按选择器找 body 时读到别处的 `1.2` | 拆成 `html{}` + body 显式 `line-height:1.6` |
| **彩色横幅里的灰字看不清 / 粉色主卡上的「较昨日」黑底黑字** | ① 横幅说明字用 `--ink-2`，压在更亮的橙色上；② 小标签底是 `--surface` 却用了 `--on-accent` 墨黑字 | 彩色底上的字统一 `--on-accent` / `--on-band`；**底色跟主题走的小标签**要用 `--ink-1`，别用 `--on-accent` |
| **切到 clay / lines 后粉彩块上的白字看不见** | 四支强调色在粉彩主题里压浅了，`--on-accent` 还是白字 | 主题覆盖区把粉彩块（`.stat.lead` / `.acct-chip.on` / `.dp-preset.on` / `.cell-yes` …）的字改成 `--ink-1`；白字只留给 `--accent-fill` 实底和跌红横幅 |
| **切主题时某一处颜色 / 圆角不动** | 规则区写死了 `#xxx` 或 `12px`，没走令牌 | 改成 `var(--xxx)`；只有文件末尾的主题覆盖区可以写具体值 |
| **扫码登录一直转圈，再点一次弹原生「正在登录」框** | 旧包 `launch()` 探到 9333 端口有活着的 CDP（残留僵尸 Chrome）就当"外部实例"接管，`connect()` 裸 `new WebSocket` 没超时永远挂着；409 用原生 `alert()` 阻塞 | `Cdp.port/pid/probe()` 5s 超时、登记簿 `data/chrome-instance.json` 只认领自己起的 pid（还得是 chrome.exe），否则自动换端口自起**绝不接管**；前端 `toastError()` / `askConfirm()` 替代所有 alert / confirm，`startLogin` 45s `AbortSignal.timeout` |
| **便携版备份数据写到 C 盘临时目录** | Electron 默认 `app.getPath('userData')` 落在 `%TEMP%\随机串` | `src/paths.mjs` 的 `portableExeDir()`：便携版（有 `PORTABLE_EXECUTABLE_DIR`）数据目录 = **exe 所在文件夹 `/data`**；`electron/main.mjs` 把 userData / sessionData 都指过去 |
| **对话放大态 hero 叠字、日期条折行** | 内容区只有 560px，但窗口 1440，`@media` 不触发 | `.content` 加 `container-type:inline-size`，`@container content (max-width:760px)` 改版式 |
| **Electron 里 `prompt()` 没反应** | Electron 不支持 `window.prompt` | `askText()` 自绘 `.nb-modal` 输入弹窗 |
| **导出点下去在 Electron 里直接打开了 CSV** | `<a>` 没带 `download`，或者 Electron 没接管下载 | 链接带 `download`；Electron 默认会弹保存对话框（没装 `will-download` 处理器） |

## 待定的事（问过再动）

1. **`group_key` 怎么填**（同一期发多平台时归组用）——表里有字段，逻辑没写
2. **大模型默认接哪家**——代码是 OpenAI 兼容，云端/本地 Ollama 都能用，但还没定默认
3. **熟人怎么拿到更新**（手动覆盖 vs 做个检查更新按钮）
4. ~~Electron 打包~~ —— **已完成**，见下方「桌面版」章节
5. ~~桌面版没有启动定时采集~~ —— **已修**：`electron/main.mjs` 现在也调 `startScheduler()`，和命令行入口一致
6. **exe 图标还是旧的**：用户没要求换成小牛 logo，没动。要换的话 `npm run icon`（`scripts/make-ico.mjs`）
7. ~~导出在 Electron 里直接打开~~ —— **已修**：`setupDownloads()` 接管 `will-download`，弹「另存为」对话框（默认文件名带日期区间），不再开新窗口
8. **量化线场的 exe 图标 / 启动画面**：主题只换了皮，窗口图标和任务栏还是旧的；要不要跟主题走，没问过

## 桌面版（Electron 便携包）

### 交付物

```
data-ledger/
├── src/ ui/ electron/ config/ test/ scripts/   ← 源码，只有这一份（根目录不再放 server.mjs 副本）
├── README.md / LICENSE / SECURITY.md / CONTRIBUTING.md  ← 开源门面（2026-12-02 补）
├── AGENTS.md                  ← 本文件，给接手 AI / 开发者看
├── docs/screens/YYYY-MM-DD/   ← 每次修复的验收截图，按日期归档
├── deliverables/gstack/       ← 审查报告（开源前体检等），不进 asar
├── _archive/                  ← 历史留档，不参与构建；含被锁的 app.asar，敏感内容已脱敏
└── dist/                      ← 只放行交付物与用户数据，已被 .gitignore 排除
    ├── 数据账房-便携版-1.1.9.exe  ★ 当前单文件便携版（2026-12-02 17:30 重打：新拟物派主题 + 安全加固 + AI 解读 + 作品榜区间 + 线场 hover；9/9 关键改动 + 13/13 源文件哈希与仓库一致）
    ├── green-1.1.9/win-unpacked/  ★ 当前绿色版（同批构建，13/13 源文件哈希一致；--check-paths 确认数据目录跟 exe 走）
    ├── release-1.1.9d/           便携版构建中间目录（含解包 win-unpacked，可清）
    ├── data/                     用户真实数据（app.db / chrome-profile / secret.json / backups）
    └── _old/                     旧构建、半成品、被锁的旧目录，全部塞这儿
```

`dist/data` 是**用户真实数据，不要动**。旧构建统一进 `dist/_old/`，别在 `dist` 根目录散着放。

**开源前注意**：`package.json` 的 repository / homepage / bugs 里还是 `REPLACE_ME` 占位符，确定 GitHub 用户名后必须替换。真实凭据的完整备份在仓库外 `F:\AI 工作台\_私密备份-不要提交\_archive-2026-12-02`，不要拷回仓库。

构建：`npm run dist`（electron-builder 26.x，2026-12-01 本机跑通，含 nsis + portable）；
网络抽风时退回手写脚本 `node scripts/build-portable.mjs`（只出绿色文件夹，没有安装包）。
**2026-12-01 打 1.1.2 时 builder 又被 Windows 文件锁卡死**（`default_app.asar` EBUSY / 重命名 EPERM，杀毒在扫新复制的文件）：
别杀进程、别硬删，直接用 `node scripts/build-portable.mjs --out dist/green-<新版本号>` 打到**全新目录**，一次过（1.1.2 / 1.1.3 / 1.1.4 均实测）。
**单文件便携版被同一把锁卡住时的绕法（2026-12-01 1.1.4 实测一次过）**：锁点在「解压 electron zip → 改名 → 删临时目录」链上（杀毒扫新解出的 `default_app.asar`）。
给 builder 指一个**已解压、已被杀毒扫过的** electron 目录，走 copyDir 直拷、绕开整条链：
```bash
ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/' ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/' \
npx electron-builder --win portable --config.directories.output=dist/release-<新版本号> --config.electronDist=node_modules/electron/dist
```
输出目录也要每次全新（复用旧目录会撞旧 `app.asar` 的锁）。绿色版脚本会先 rm 输出目录，旧目录被锁时同样换全新 `--out`。
**单文件便携版每次发版必须重打**：绿色文件夹更新不会进单文件 exe。2026-12-01 用户反复测出"问题非常大"，根子就是双击的一直是 13:33 的 1.1.1 单文件便携版（修复只进了绿色版）。交付时单文件 exe 放 dist 根目录（数据继承 dist\data），旧单文件 exe 移进「旧版…别装」文件夹。
残留的 `dist/win-unpacked.tmp`、`dist/release-1.1.2/1.1.3/1.1.3b/1.1.3c/1.1.4/1.1.4b` 是失败/中间构建的半成品，杀毒对 asar 的持锁可能很久（实测数小时），锁释放后可删；被锁改不了名的旧交付目录内放「旧构建-别用.txt」警示。
**`npm run dist` 卡在 `packaging` 十分钟后报 `Timeout awaiting 'request' for 600000ms`**：是去 GitHub 拉 Electron 校验和 / 工具包超时。
先设两个镜像环境变量再跑（2026-12-01 实测一次过）：
```powershell
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'
npm run dist
```
自检：`数据账房.exe --check-paths`（只打印路径 JSON，不开窗口；便携版跑出来 `dir` 必须是 **exe 所在文件夹\data**）。
版本号在 `package.json`，文件名跟着走；旧版本安装包别和新版本并排放：1.0.0 在 `dist\旧版1.0.0-登录会转圈-别装\`，1.1.0 在 `dist\旧版1.1.0-扫码会转圈-别装\`。
**`dist\data\` 是用户便携版的真实数据（app.db、chrome-profile、electron、startup.log），打包/冒烟都别碰它**；冒烟只用 `win-unpacked\data` 并随手删掉。
截图：`scripts/shoot-themes.mjs`（环境变量驱动，`SHOOT_SPECS` 用 `|` 分隔，名字带 `-tall` 拉高到 1600，带 `-hover` 用真实鼠标事件触发 hover 再截，带 `-menu` 先点开主题菜单）；脚本每次 `clearCache()` 并给 stylesheet 加时间戳，避免截到磁盘缓存的旧 CSS。1.1.1 的截图在 `.shots\v7\`；1.1.9 线场 hover 在 `.shots\qf-hover\`、新拟物派五图在 `.shots\neu\`。

**打包后冒烟怎么做**（不开定时采集，所以安全）：
```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE, Env:NODE_OPTIONS -ErrorAction SilentlyContinue   # 见下方坑
$p = Start-Process "dist\win-unpacked\数据账房.exe" -PassThru
Start-Sleep 12
Invoke-WebRequest http://127.0.0.1:8788/                       # <title>数据账房 · 糖果城的小母牛</title>
Invoke-WebRequest http://127.0.0.1:8788/ui/assets/logo.jpg     # 200 image/jpeg
Invoke-WebRequest "http://127.0.0.1:8788/api/export.zip?from=2026-11-02&to=2026-12-01"
taskkill /PID $p.Id /T /F                                       # 必须杀进程树，Electron 有一堆子进程
Remove-Item dist\win-unpacked\data -Recurse -Force             # 冒烟生成的空库，别留在交付物里
```

### 三条不可动摇的规矩

1. **数据只能在 exe 同级 `data/`**。`process.defaultApp` 判打包状态；
   `resourcesPath` 不含 `app.asar`，拿它判断会永远为 false。
   已彻底删除 `os.tmpdir()` 兜底 —— 宁可报错也不把数据藏进系统临时目录。
   **便携版**（环境里有 `PORTABLE_EXECUTABLE_DIR`）由 `src/paths.mjs` 的 `portableExeDir()` 兜底：
   数据目录 = exe 所在文件夹 `/data`；`electron/main.mjs` 把 `userData` / `sessionData` 也指到 `data/electron`，
   否则 Electron 自己的 `userData`（缓存、备份、下载记录）会落到 `%TEMP%\随机串\`——用户一眼看到 C 盘路径就会问"备份是不是在 C 盘"。
2. **采集永远无头，只有登录才弹窗，而且登录窗口不抢前台**。
   `runCollect()` 默认 `headless: true`，手动采集和定时采集都不弹窗口。
   四个平台串行开页面时如果是可见窗口，用户会看到抖音→公众号→小红书→视频号
   一个接一个切，像被"顶掉"（真实投诉）。登录由 `/api/login` 单独处理，
   一次一个：`openLoginPage()` 传 `foreground:false`（Chrome 只在任务栏闪一下，
   不盖住应用），`beginLoginSession()` 每 4 秒跑一轮 `pollLoginOnce()`，
   检测到登录成功就 `shutdownBrowser()` 自动关窗并置 `status:'success'`，
   前端收到后自动触发该平台采集；5 分钟没扫置 `failed`；登录页连续 3 轮读不到置 `failed`（窗口被关）。
   **扫码期间的铁律（1.1.1，血泪）：只读登录页本身，绝不另开页面。** 适配器 `checkLogin(browser, { tab })`
   传了 `tab` 就只 `eval` 那个页面、不 open 不 close；旧逻辑每轮后台打开平台首页"验 cookie"，
   公众号的二维码会话绑在 cookie 上，被后台首页冲掉——用户扫了两次都登不上，Chrome 浏览记录里全是每 8 秒一次的首页访问。
   现在的顺序：登录页连续 2 轮说 ok → 才开**一个**后台页验 cookie → 验过才算 success。
   **用户不需要回来点任何按钮**（旧版的「扫完了，关闭」已删）。
   `ownInstance` 标记谁拉起的，用户自己开的 Chrome 绝不杀；
   **关 Chrome 先走 CDP `Browser.close`**（Chrome 自己把 cookie / 历史写回 profile 再退，等 5 秒），
   不通再 kill。⚠ Windows 上 Node 的 `kill('SIGTERM')` 就是 `TerminateProcess`，进程当场死，
   刚扫码拿到的 cookie 还在内存里没落盘就一起没了——这是"登录失效：未登录"的另一个来源。
   `shutdown()` 里 `closeAll()` 必须排在 `Browser.close` 之后，否则 websocket 先断了指令发不出去。
   登录事件通过 `onEvent` 回调由 server 写 `logs`（scope `login`：login-success / login-timeout / login-tab-gone），
   browser.mjs 不 import db（测试里 import 它不能顺手把库打开）；`loginSessionState()` 带 `lastCheck` 方便取证。
   两种模式共用一个实例，模式不匹配时只对自己拉起的实例做 force 切换；
   采集/登录互斥（`/api/login` 在 `job.running` 时返回 409）。
   **实例归属只认登记簿**（`data/chrome-instance.json` 里的 pid 活着且进程名是 chrome.exe 才算自己的），
   探到端口上有 CDP 但登记簿不认 → 视为外部实例，自动换 `port+1` 自己起一个，**绝不接管**。
   所有 CDP 连接 / 握手 / 打开登录页都有超时（`Cdp.probe()` 5s、`connect()` 5s、`openLoginPage` 30s），
   前端 `startLogin` 45s `AbortSignal.timeout`，超时一律走 `toastError()` 中文提示。
   **不许再用原生 `alert()` / `confirm()`**（Electron 里会阻塞渲染，表现为"一直转圈"），统一 `toastError()` / `askConfirm()`。
3. **启动顺序 `migrate()` → `registerAll()` → `listen()`**。见下方事故表。

### 打包环境的两个坑

- **environment**：某些宿主环境（以 Node 模式启动 Electron 的 IDE / 工具）会注入 `ELECTRON_RUN_AS_NODE=1`，让 Electron 退化成纯 Node。
  跑 exe 前必须 `unset ELECTRON_RUN_AS_NODE` 和 `unset NODE_OPTIONS`。
- **asar 只读**：打包后 `import.meta.url` 指向 asar 内部，往旁边写文件会**静默失败**。
  诊断包下载必须用 `DIAGNOSE_DIR`，不能拼 `ROOT/data`。

### 桌面版事故表

| 现象 | 根因 | 修复 |
|---|---|---|
| **数据跑到 C 盘 Temp**（"拜托，你干嘛把数据放我 C 盘"） | `IS_PACKAGED` 用 `resourcesPath.includes('app.asar')` 判断，恒为 false；写不进只读 asar 后降级到 `os.tmpdir()` | 改判 `process.defaultApp`；删除 tmpdir 兜底；`test/paths.test.mjs` 7 条钉死 |
| **便携版「数据备份」路径显示 `%TEMP%\3Mr0OJ…\data\backups`**（"这个数据备份应该不是 C 盘吧？"） | 应用数据是跟着 exe 走了，但 Electron 自带的 `userData` 没指过去，备份目录按 Electron 的 userData 算 | `portableExeDir()` + `app.setPath('userData'/'sessionData', data/electron)`；打包后用 `--check-paths` 核对 |
| **扫码登录一直转圈 / 报错，再点弹「正在登录 wechat」原生框** | 9333 端口残留僵尸 Chrome 被当"外部实例"接管，`new WebSocket` 无超时永远挂；409 用原生 `alert` 阻塞 | 登记簿 + 5s 超时 + 不接管自起；`toastError` / `askConfirm` 替代 alert / confirm；`src/collect/browser.mjs` 顶部有注释说明 |
| **1.1.0 扫了码还是转圈，提示条一直"已打开"，空态"登录失效：未登录"**（"还是这个问题"） | 轮询每 4 秒后台打开公众号首页验 cookie，把绑在 cookie 上的二维码会话冲掉——用户扫了等于白扫。取证：`dist\data\app.db` 的 logs 只有 open-login / login-cancel，`chrome-profile\Default\History` 里 `mp.weixin.qq.com` 每 8 秒访问一次、从未跳到 `cgi-bin/home?token=`。另一个隐患：登录成功 4 秒内就 `kill` Chrome，Windows 上等于硬杀，cookie 没落盘 | 扫码期间只读登录页（`checkLogin(browser,{tab})`），连续 2 轮 ok 才开一个后台页验 cookie；关 Chrome 走 CDP `Browser.close`；`onEvent` 写 logs + `lastCheck`，下次不用翻 History 取证；`test/login-session.test.mjs` 39 条钉死 |
| **双击 exe 弹 `no such table: platforms`**（"报错1"） | `startServer()` 里 `registerAll()` 跑在 `migrate()` 前面。开发机有老库所以不炸，**全新环境必炸** | 调整顺序为 `migrate` → `registerAll` → `listen`；`test/startup.test.mjs` 用全新空库复现 |
| **没扫码却显示已登录 / 空登录态写 login_at**（1.1.4 隔离验证抓到） | 登录态判定认营销页文案 / 骨架屏：视频号未登录顶页含"数据中心/发表"；抖音 manage 页未登录不跳 URL，0.6~1.2s 骨架窗口含 ok 词 | 视频号改 URL + shadowRoot 判据；抖音营销专属词先判 need_login + ok 后 1.5s 复核；见修复表与 `channels-login` / `login-state-marketing` 两测试 |
| **登录了但采集报"没加载出来"**（1.1.5） | 抖音/视频号当天服务端改版：抖音卡片类名改名 + 分页控件移除；视频号顶页 light DOM 化 + 深链弹回 + 滚动改分页 + 隐藏合集分页的"下一页"永远在 | 抖音改页内接口分页（has_more 终点、total 只作上界）；视频号改 SPA 导航 + Vue 卡片 + 可见分页 + 总数交叉校验；见 1.1.5 修复表与 `douyin-list-api` / `channels-list` 测试 |
| **用户反复测"问题非常大"，修复像没生效** | 用户双击的是旧单文件便携版 exe；修复只进了绿色文件夹，单文件 exe 从没重打 | 单文件便携版每次发版必须重打并放 dist 根目录；排障先核 `/api/status` 的 appVersion 与用户实际双击的文件 |
| **点采集四个平台页面互相顶掉**（"还没扫码就被顶掉了"） | 手动采集走有头 Chrome + `foreground: true`，4 个平台串行开页面，在可见窗口里一个接一个切 | `runCollect()` 默认无头；登录独立成「去登录」一次一个 + 「扫完了，关闭」收尾；模式不匹配时对自己拉起的实例 force 切换；`test/browser-modes.test.mjs` 9 条钉死 |
| 关掉应用后 Chrome 还在后台 | 早期用 `detached + unref`，拿不到退出事件 | 去掉 detached，`before-quit` 里先 SIGTERM 后 SIGKILL，5 秒兜底 |
| 测试里改坏顺序却照样全绿 | `node --test` 注入 `NODE_TEST_CONTEXT`，子进程 `IS_TEST=true`，模块导入时自动 migrate，把顺序问题掩盖了 | `test/startup.test.mjs` 的 `cleanEnv()` 显式清掉测试标记 |
| 全量测试偶发挂 `canWrite 探测不留垃圾文件` | 并行测试进程各自的探针被误判成残留 | 只检查自己 PID 的探针文件 |
| 跨 0 点后 `db.test.mjs` 挂两条 | `post_stats` 主键带 `day`，固定测试 id 跨天累积 | 测试开头 `DELETE FROM ... WHERE platform LIKE 'unit_test_%'` |
| electron-builder 下载 502 | 网络访问 winCodeSign/nsis 源失败 | 手写 `scripts/build-portable.mjs`：复制运行时 + `@electron/asar` + rcedit |
| `fs.cpSync` 卡死 / asar CLI 报 `'F:\AI' 不是内部命令` | 前者 Windows 目录兼容问题；后者 `.cmd` 把带空格路径拆开 | 逐文件复制；改用 `@electron/asar` 的 Node API |

## 下一步建议顺序

1. **先跑通抖音**——代码最完整，风险中等，能验证整条链路
2. 再跑公众号——最稳，主要验证 token 获取
3. 然后小红书——**先做校准再采**，不然采了也不敢信
4. 最后视频号——实验性，做好"随时可能失败"的心理准备
5. 四个都通了再配大模型（可选，不影响数据正确性）


### 2026-12-02 交付形态定为"只发安装包" + 安装版数据目录修正

用户决定：GitHub Releases **只放 NSIS 安装包**，不再提供便携版/绿色版（体积大、形态多，容易让人选错）。
同时点出一个此前没人验过的问题：安装版的数据到底落在哪。

**查下来是真 bug**：`resolveDataDir()` 原本对所有打包形态一视同仁 —— 只要 exe 所在目录可写，就把 `data/` 建在旁边。
安装版装到 `%LOCALAPPDATA%\Programs\数据账房`，那里是可写的，于是数据库、Chrome 登录态、备份全落在**安装目录**里。
而 electron-builder 的 NSIS 卸载脚本里有：

```
# node_modules/app-builder-lib/templates/nsis/uninstaller.nsh
RMDir /r $INSTDIR
```

—— 用户点一次"卸载"，数据跟着整个目录一起删，且没有任何提示。
`deleteAppDataOnUninstall: false` 只保护 `%APPDATA%`，保护不了安装目录。

**修法**：把"该用哪种形态"抽成纯函数 `planDataDir()`（可单测），三种形态分开：

| 形态 | 判据 | 数据位置 |
|---|---|---|
| 单文件便携版 | 有 `PORTABLE_EXECUTABLE_DIR` 环境变量 | 用户双击的那个 exe 旁边 |
| 绿色版（自建） | `resources/portable.json` 存在 | 程序目录下的 `data/` |
| 安装版 | 以上都没有 | `%APPDATA%\数据账房` |

绿色版标记由 `scripts/build-portable.mjs` 打包时写入；安装版天然没有，所以落到 APPDATA。
`test/paths.test.mjs` 加三条断言，其中一条专门钉死"安装版的数据目录不能落在安装目录里"。

**顺带加的入口**：菜单「文件 → 在浏览器中打开」。
界面本来就是本地 HTTP 页面，Electron 只是套壳；给个入口让用户用自己惯用的浏览器打开（多标签、收藏、分屏），
采集与数据库仍是同一份、仍在本机。这是"网页版"能成立的最大范围 ——
纯云端网页版做不了：采集要启动本机 Chrome 走 CDP、要读写本地 SQLite，浏览器沙箱给不了这些权限，
而且数据上云会推翻项目前提。

**验证**：700 项测试（+3）；安装包解出来的 exe 跑 `--check-paths` 显示 `installed / %APPDATA%\数据账房`；
单文件便携版实测会在 exe 旁建 `data/app.db`；asar 内代码与仓库逐项比对（菜单入口 / installed 分支 / portable.json 判断）。
交付目录 `dist/release-1.1.9h/` 只保留 `data-ledger-1.1.9-setup.exe`（117MB，ASCII 文件名）。
