# 贡献指南

谢谢你想改进数据账房。这个项目的采集层依赖各平台页面结构，平台一改版就会失效——所以**改版修复**和**新平台适配器**是最有价值的贡献。

---

## 先跑起来

```bash
git clone https://github.com/laihamafangyanhua/data-ledger.git
cd data-ledger
npm install
npm start          # 起服务 + 界面
npm test           # 700 项测试
```

要求 Node.js ≥ 22.13、Google Chrome。零运行时依赖。

项目背景、设计决策、踩坑记录都在 [AGENTS.md](AGENTS.md)——**动手前先读「四个平台的指标不一样」那一节**，那里写了本项目最容易做错的地方。

---

## 三条不能破的规矩

1. **数字归代码，解释归模型**。不要让大模型自己算百分比或编造因果。模型只拿程序算好的快照。
2. **绝不跨平台加总**。各平台口径不同（播放量 vs 阅读量），加总没有意义。平台卡、作品榜、份额都按平台各自算。
3. **失败不写半截数据**。采集不完整就整批抛错，保留上次成功数据。`src/collect/validate.mjs` 是最后一道关。

---

## 提交前检查

```bash
npm test                      # 必须全绿
npm run pack                  # 确认能打包
```

PR 里请说明：

- 改了什么、为什么
- 是否有平台页面结构变化（附证据：字段路径、DOM 结构、接口响应）
- 新增/修改了哪些测试

---

## 如何新增一个平台适配器

1. 复制 `src/collect/platforms/_template.mjs`，实现 `checkLogin` / `listPosts` / `getFollowers`
2. 在 `src/collect/registry.mjs` 注册
3. 在 `src/platform-meta.mjs` 声明该平台**真有**的指标能力——界面只显示声明过的指标
4. 加测试 `test/<平台>.test.mjs`：至少覆盖登录态判定、分页终点、指标解析、失败路径
5. 在 `README.md` 的平台表格里加一行

**采集完整性是硬要求**：翻页未确认到底、条数与页签总数对不上、翻满上限未到底——一律抛错，不能返回半截数据。

---

## 平台改版修复怎么取证

这类修复最容易"我觉得改好了"但实际没验证。推荐流程：

1. 用**真实登录态的副本**（不要拿用户主库试）
2. 开 CDP 直接读页面结构/Vue 数据/接口响应，把字段名和值记下来
3. 改适配器，补测试钉死新字段
4. 解包打包后的 `app.asar`，把探针放进去直跑——**保证测的就是打包进去的代码**

`AGENTS.md` 里 1.1.5 那节有完整的实测记录，可以照着做。

---

## 安全相关

- 不要在测试、截图、issue 里放真实 API Key、Cookie、登录态
- 本地调试用的 `data/`、`dist/`、`_archive/` 已在 `.gitignore` 里排除
- 安全漏洞按 [SECURITY.md](SECURITY.md) 的私有通道报告

---

## 代码风格

- 原生 ES modules，不引框架；前端渲染函数返回 HTML 字符串
- 纯函数与 IO 分离（`src/metrics/` 是纯函数，`src/db/` 管 IO）
- 注释写"为什么"，不只写"做了什么"——这个项目踩过很多坑，注释是给未来的自己看的
- 中文注释和中文 UI 文案是本项目的默认语言

---

## 想加一套新主题？

看 [docs/themes.md](docs/themes.md) 最后一节，那里写了五步流程和七类会自动报错的断言。

要点：五块令牌必须**同名齐全**（少一个，切过去那一项就掉回默认值），覆盖区里每条选择器都要以 `[data-theme="新主题名"]` 开头，加完在 `ui/app.js` 的四张表里登记。

---

## 文档在哪

| 想了解 | 看 |
|---|---|
| 整体架构、数据流、分层取舍 | [docs/architecture.md](docs/architecture.md) |
| 五套 UI 设计语言（令牌 / 形状 / 动效 / 悬停） | [docs/themes.md](docs/themes.md) |
| 接下来要做什么、为什么不做某些事 | [docs/roadmap.md](docs/roadmap.md) |
| 数据存哪、发哪些网络请求 | [docs/privacy.md](docs/privacy.md) |
| 开发期踩过的坑（很值钱） | [AGENTS.md](AGENTS.md) |
