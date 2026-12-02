# 上传 GitHub 前的检查清单

> 第一次上传开源项目，按这个顺序走一遍就行。每一步都写了"为什么"。

---

## 〇、先认识这个目录

```
.
├─ README.md                  ← 仓库门面，GitHub 首页显示的就是它
├─ LICENSE                    ← MIT，保留版权行
├─ CONTRIBUTING.md            ← 别人想改代码时看这个
├─ SECURITY.md                ← 漏洞怎么私下报给你
├─ CHANGELOG.md               ← 每个版本改了什么（比 commit 历史好读）
├─ AGENTS.md                  ← 开发/接手指南：架构取舍 + 踩过的坑（很值钱，别删）
│
├─ package.json               ← 依赖、脚本、electron-builder 配置
├─ package-lock.json          ← 锁版本，必须提交
├─ config/default.json        ← 默认配置（不含任何密钥）
│
├─ electron/main.mjs          ← Electron 壳
├─ src/                       ← 后端：服务 / 数据库 / 采集 / 指标 / AI
├─ ui/                        ← 前端：零框架，纯 ES modules
├─ test/                      ← 697 项测试
├─ scripts/                   ← 打包、截图、演示数据
├─ build/                     ← 图标与 NSIS 脚本（打包用，要提交）
│
├─ docs/
│  ├─ architecture.md         ← 架构详解
│  ├─ themes.md               ← 五套 UI 设计语言
│  ├─ roadmap.md              ← 路线图
│  ├─ privacy.md              ← 隐私与数据
│  ├─ publish-checklist.md    ← 本文件
│  └─ screenshots/            ← README 用的图（演示数据，不含真实账号）
│
└─ .github/
   ├─ workflows/test.yml      ← CI：提交即跑测试
   ├─ ISSUE_TEMPLATE/         ← 提 Issue 时自动带模板
   └─ PULL_REQUEST_TEMPLATE.md
```

**不该出现在仓库里的**：`node_modules/`、`dist/`、`data/`、`*.db`、`secret.json`、`.shots/`、任何 exe。
这些 `.gitignore` 已经拦住，但提交前还是要亲眼看一遍。

---

## 一、替换占位符

仓库地址还不知道，所以代码里留了占位：

| 文件 | 现在是 | 改成 |
|---|---|---|
| `package.json` → `repository.url` / `homepage` / `bugs.url` | `https://github.com/REPLACE_ME/data-ledger` | 你的真实仓库地址 |
| `ui/views.mjs` → `GITHUB_URL` | `''`（空字符串，关于卡显示"整理中"） | 你的真实仓库地址 |

改完 `ui/views.mjs` 后，设置页「关于」卡里的仓库地址会变成可点链接。

---

## 二、清掉密钥（最重要）

```bash
# 1. 确认没有敏感文件被跟踪
git status --short
git ls-files | grep -iE 'secret|\.db$|cookie|chrome-profile|\.env'
#    ↑ 这条命令应该没有任何输出

# 2. 全仓扫一遍疑似密钥
grep -rInE 'sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|Bearer [A-Za-z0-9._-]{20,}' \
  --exclude-dir=node_modules --exclude-dir=.git .
#    ↑ 只应命中 test/llm.test.mjs 里的 'temporary-key'（测试桩）
```

如果 `data/secret.json` 曾经被提交过：**改 `.gitignore` 不够**，历史里还在。要么用 `git filter-repo` 重写，要么直接删库重来，并且立刻去模型服务商吊销那个 key。

---

## 三、本地初始化并确认内容

```bash
cd Github            # 就是本目录
git init
git add .
git status           # 逐屏看一遍：有没有 data/、dist/、*.db
git commit -m "chore: 初始开源版本 1.1.9"
```

提交前确认三件事：

1. `git ls-files | wc -l` 大约 60~90 个文件——如果上千，说明 `node_modules` 混进来了
2. `git ls-files -s | sort -k4` 里没有超过 1MB 的文件（exe 走 Releases，不进仓库）
3. `docs/screenshots/` 里的图是用演示数据截的，没有真实账号名

---

## 四、在 GitHub 建仓库并推上去

网页操作（最直观）：

1. 右上角 **+ → New repository**
2. 名字：`data-ledger`（或你想要的中文拼音 / 英文名）
3. **不要**勾 "Add a README / .gitignore / license"——本地已经有了，勾了会冲突
4. Create → 复制它给的 `git remote add origin ...` 两行命令，在本地执行

```bash
git remote add origin https://github.com/<你的用户名>/data-ledger.git
git branch -M main
git push -u origin main
```

> 第一次 push 会让你登录。推荐用 **Personal Access Token** 当密码（GitHub 已不支持账号密码），
> 或者装 GitHub CLI 后 `gh auth login`，最省事。

---

## 五、仓库设置（决定别人第一眼看到什么）

| 设置项 | 建议值 |
|---|---|
| Description | `本地优先的多平台数据账房：抖音 / 小红书 / 公众号 / 视频号，五套 UI 主题` |
| Topics | `electron` `sqlite` `data-visualization` `douyin` `xiaohongshu` `wechat` `design-system` `local-first` `chinese` |
| Website | 留空，或填 Releases 页 |
| Features → Issues | 开（收 bug 与反馈） |
| Features → Discussions | 开（用法问答、主题想法） |
| Releases | 把安装包（setup.exe）传到这里，**不要**提交进仓库 |

**Release 怎么发**（别人就是在这里下载 exe 的）：

1. 仓库右侧 **Releases → Draft a new release**
2. **Choose a tag** 输入 `v1.1.9` → 点 `Create new tag`
3. 标题填 `数据账房 v1.1.9`
4. 说明直接粘贴 `dist/release-1.1.9h/RELEASE-NOTES.md` 的内容（里面有下载指引、第一次使用步骤、SHA-256）
5. 把安装包 **拖进** "Attach binaries by dropping them here"（只传 setup.exe，别传便携版 / 绿色版）
6. **Publish release**

**为什么必须走 Releases，不能放进仓库**：

- GitHub **普通仓库**单文件硬上限 **100 MB**，超过直接 push 失败。我们的安装包 **117 MB**，已经超了——不是"不建议"，是"推不上去"。
- Release 附件单文件上限 **2 GB**，而且**不进入 git 历史**：别人 clone 仓库不会拖 117MB 下来，仓库永远保持 3MB 出头。
- 如果哪天有人误 `git add` 了大文件，用 `git rm --cached <文件>` 撤回；已经 push 过就得 `git filter-repo` 重写历史。

**文件名用英文**（已经改好）：`data-ledger-1.1.9-setup.exe`。
中文文件名会让下载链接变成一大串 `%E6%95%B0%E6%8D%AE…`，在别人复制粘贴、写进教程、贴到群里时都会出问题。`package.json` 里 `build.nsis.artifactName` 已经设成 ASCII，下次打包自动就是英文名。

**固定下载链接**（写进 README 或发给朋友都能用）：

```
https://github.com/<用户名>/data-ledger/releases/latest
```

想要"点一下直接开始下载"，用带文件名的形式（注意版本号写死，所以每次发版都要改）：

```
https://github.com/<用户名>/data-ledger/releases/download/v1.1.9/data-ledger-1.1.9-setup.exe
```

**SmartScreen 提醒**：没有代码签名证书，别人第一次运行会看到"Windows 已保护你的电脑"。这是未签名程序的通用行为，不是文件坏了。发布说明里已经写了引导语（更多信息 → 仍要运行）。想根治只能买代码签名证书（一年几千块），个人开源项目通常不买。

---

## 六、可选但建议做的

- **分支保护**：Settings → Branches → 保护 `main`，要求 PR + CI 通过（一个人开发时可以不开）
- **Actions**：`.github/workflows/test.yml` 已经写好，push 后自动跑测试。第一次跑会下载 Electron，约 2~3 分钟
- **SECURITY.md 里的联系方式**：确认邮箱是你常用的，漏洞报告不该发在公开 Issue 里
- **LICENSE 的版权行**：现在是「蓓多康信息服务部」，按需改成个人名或组织名

---

## 七、常见坑

| 现象 | 原因 | 处理 |
|---|---|---|
| push 被拒 `file is 106MB` | exe 被提交了 | `git rm --cached <exe>`，加进 `.gitignore`，走 Releases |
| 首页 README 图片裂了 | 路径大小写或目录名不对 | README 里用的是 `docs/screenshots/xx.png`，确认文件真实存在 |
| CI 红了 | 只在 Windows 验证过 | workflow 已指定 `windows-latest`；若换 Linux 需自己补路径适配 |
| 别人 clone 后 `npm start` 报错 | 少了 `data/` 目录 | 程序首次启动会自动建，若没有请检查 `src/paths.mjs` 的权限逻辑 |
| 提交历史里出现 `data/app.db` | 早期没加 `.gitignore` | `git filter-repo --path data/ --invert-paths` 后强推，并轮换所有密钥 |
