// 数据库层：建表、迁移、写入
//
// 这一层只管"怎么存"，不算任何指标。指标计算在 queries.mjs。
//
// v2（多账号）：五张数据表全部加了 account_id 维度。
//   为什么：一个用户可能有两个公众号。两个号的作品、粉丝、登录态必须完全分开，
//   否则 A 号的作品会被当成 B 号的，汇总数就是错的。
//   account_id = 'default' 是老数据迁移后的默认值，也是第一次扫码用的那个号。
//   每个账号一个独立的 Chrome profile 目录（paths.profileDirFor），登录态互不干扰。

import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import { DB_PATH, DATA_DIR } from '../paths.mjs';

/**
 * 测试模式：用独立的库，不碰用户真实数据。
 *
 * 两个判据：
 *   - NODE_TEST_CONTEXT：`node --test` 跑每个测试文件时 Node 自动设的，这是主判据。
 *     ⚠ 不能只看 LEDGER_TEST —— 那个环境变量默认是空的，只看它会让测试跑到真实库上。
 *   - LEDGER_TEST：手动指定（比如调试单个文件时）。
 */
export const IS_TEST = !!process.env.LEDGER_TEST || !!process.env.NODE_TEST_CONTEXT;

const dbFile = IS_TEST
  ? process.env.LEDGER_DB || path.join(DATA_DIR, 'test.db')
  : DB_PATH;

if (!IS_TEST) fs.mkdirSync(path.dirname(dbFile), { recursive: true });

export const db = new DatabaseSync(dbFile);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA synchronous = NORMAL');
db.exec('PRAGMA foreign_keys = ON');
// 多个进程同时开这个库时（node --test 每个文件一个进程，全部指向同一个 test.db），
// 默认 busy_timeout 是 0 —— 一碰到别人持有的锁立刻报 SQLITE_BUSY，整组测试就挂了。
// 等 5 秒再放弃，正常情况下毫秒级就能拿到锁。
db.exec('PRAGMA busy_timeout = 5000');

/** 当前实际在用的库文件路径（测试模式是 test.db，正常是 app.db）。备份 / 诊断要用 */
export const dbPath = dbFile;
/** 是否测试库。测试库不备份 —— 假数据没有备份价值，还会挤掉真实备份 */
export const isTestDb = IS_TEST;

/** 北京时间的 ISO 字符串 */
export function nowIso() {
  return new Date().toISOString();
}

/** 北京时间的 YYYY-MM-DD。所有"日"概念都用这个 */
export function bjDay(date = new Date()) {
  const t = new Date(date.getTime() + 8 * 3600e3);
  return t.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- 迁移

/**
 * v2 表结构：五张数据表都带 account_id。
 * 写成一个函数，建新库和迁移老库用同一份 DDL，不会两边漂移。
 *
 * 全部用 IF NOT EXISTS：迁移老库时 logs/settings 没改名还在，
 * 这里只需要把五张改名走的数据表重新建出来。
 */
function ddlV2() {
  return `
    CREATE TABLE IF NOT EXISTS platforms (
      id            TEXT NOT NULL,
      account_id    TEXT NOT NULL DEFAULT 'default',
      name          TEXT NOT NULL,
      label         TEXT,
      enabled       INTEGER NOT NULL DEFAULT 1,
      login_at      TEXT,
      last_sync_at  TEXT,
      last_error    TEXT,
      created_at    TEXT NOT NULL,
      PRIMARY KEY (id, account_id)
    );

    CREATE TABLE IF NOT EXISTS posts (
      platform      TEXT NOT NULL,
      account_id    TEXT NOT NULL DEFAULT 'default',
      post_id       TEXT NOT NULL,
      title         TEXT NOT NULL,
      url           TEXT,
      published_at  TEXT,
      kind          TEXT NOT NULL DEFAULT 'video',
      group_key     TEXT,
      first_seen_at TEXT NOT NULL,
      active        INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (platform, account_id, post_id)
    );

    CREATE TABLE IF NOT EXISTS post_stats (
      day          TEXT NOT NULL,
      platform     TEXT NOT NULL,
      account_id   TEXT NOT NULL DEFAULT 'default',
      post_id      TEXT NOT NULL,
      views        INTEGER,
      likes        INTEGER,
      comments     INTEGER,
      favorites    INTEGER,
      shares       INTEGER,
      extra        TEXT NOT NULL DEFAULT '{}',
      collected_at TEXT NOT NULL,
      PRIMARY KEY (day, platform, account_id, post_id)
    );

    CREATE TABLE IF NOT EXISTS account_daily (
      day          TEXT NOT NULL,
      platform     TEXT NOT NULL,
      account_id   TEXT NOT NULL DEFAULT 'default',
      total_views  INTEGER,
      post_count   INTEGER NOT NULL,
      collected_at TEXT NOT NULL,
      PRIMARY KEY (day, platform, account_id)
    );

    CREATE TABLE IF NOT EXISTS followers (
      day          TEXT NOT NULL,
      platform     TEXT NOT NULL,
      account_id   TEXT NOT NULL DEFAULT 'default',
      total        INTEGER NOT NULL,
      gain         INTEGER,
      loss         INTEGER,
      source       TEXT NOT NULL DEFAULT 'snapshot',
      collected_at TEXT NOT NULL,
      PRIMARY KEY (day, platform, account_id)
    );

    CREATE TABLE IF NOT EXISTS logs (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      ts       TEXT NOT NULL,
      scope    TEXT NOT NULL,
      platform TEXT,
      action   TEXT NOT NULL,
      result   TEXT
    );

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_stats_day     ON post_stats(day);
    CREATE INDEX IF NOT EXISTS idx_stats_post    ON post_stats(platform, account_id, post_id, day);
    CREATE INDEX IF NOT EXISTS idx_posts_pub     ON posts(platform, account_id, published_at DESC);
    CREATE INDEX IF NOT EXISTS idx_followers_day ON followers(platform, account_id, day);
    CREATE INDEX IF NOT EXISTS idx_logs_ts       ON logs(ts DESC);
    CREATE INDEX IF NOT EXISTS idx_logs_action   ON logs(action, ts DESC);
  `;
}

/** 老库（v1）的列 → 新表列的映射。迁移时按这个名字搬数据（列清单必须和 select 的值一一对应） */
const REBUILD = [
  {
    table: 'platforms',
    cols: ['id', 'account_id', 'name', 'label', 'enabled', 'login_at', 'last_sync_at', 'last_error', 'created_at'],
    select: `id, 'default', name, NULL, enabled, login_at, last_sync_at, last_error, strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
  },
  {
    table: 'posts',
    cols: ['platform', 'account_id', 'post_id', 'title', 'url', 'published_at', 'kind', 'group_key', 'first_seen_at', 'active'],
    select: `platform, 'default', post_id, title, url, published_at, kind, group_key, first_seen_at, active`,
  },
  {
    table: 'post_stats',
    cols: ['day', 'platform', 'account_id', 'post_id', 'views', 'likes', 'comments', 'favorites', 'shares', 'extra', 'collected_at'],
    select: `day, platform, 'default', post_id, views, likes, comments, favorites, shares, extra, collected_at`,
  },
  {
    table: 'account_daily',
    cols: ['day', 'platform', 'account_id', 'total_views', 'post_count', 'collected_at'],
    select: `day, platform, 'default', total_views, post_count, collected_at`,
  },
  {
    table: 'followers',
    cols: ['day', 'platform', 'account_id', 'total', 'gain', 'loss', 'source', 'collected_at'],
    select: `day, platform, 'default', total, gain, loss, source, collected_at`,
  },
];

const MIGRATIONS = [
  // v1：核心表（直接建成 v2 结构）
  () => db.exec(ddlV2()),
  // v2：老库加 account_id。新库跑完 v1 已经有这列，这里只做检查直接跳过。
  () => {
    const cols = db.prepare('PRAGMA table_info(posts)').all().map((c) => c.name);
    if (cols.includes('account_id')) return;

    // SQLite 改主键只能重建表：建新表 → 搬数据 → 删旧表 → 改名。
    // 整个过程在一个事务里（migrate 外层已经 BEGIN），失败整体回滚，老表原样保留。
    //
    // 索引会跟着旧表一起被改名，名字还占着，先删掉（新表建好后 DDL 会重建）
    for (const idx of ['idx_stats_day', 'idx_stats_post', 'idx_posts_pub', 'idx_followers_day', 'idx_logs_ts', 'idx_logs_action']) {
      db.exec(`DROP INDEX IF EXISTS ${idx}`);
    }
    for (const t of REBUILD) {
      db.exec(`ALTER TABLE ${t.table} RENAME TO ${t.table}__old`);
    }
    // 重新建表（logs / settings 没改名，IF NOT EXISTS 会跳过）
    db.exec(ddlV2());
    for (const t of REBUILD) {
      db.exec(`INSERT INTO ${t.table} (${t.cols.join(', ')}) SELECT ${t.select} FROM ${t.table}__old`);
      db.exec(`DROP TABLE ${t.table}__old`);
    }
    db.prepare(
      `INSERT INTO logs (ts, scope, platform, action, result) VALUES (?, 'db', NULL, 'migrate-v2', ?)`
    ).run(nowIso(), '五张表已加 account_id，老数据归入 default 账号');
  },
  // v3：视频号历史脏标题。旧适配器读不到标题时拿 objectId（export/...）顶上，
  // 界面上全是一串英文 ID。这里把「标题 === 作品 ID」的行清成空串，
  // 界面显示「（无标题）」，等下次采集用真标题覆盖；绝不留着 ID 冒充标题。
  () => {
    const n = db.prepare("UPDATE posts SET title = '' WHERE title = post_id").run().changes;
    if (n) {
      db.prepare(
        `INSERT INTO logs (ts, scope, platform, action, result) VALUES (?, 'db', NULL, 'migrate-v3', ?)`
      ).run(nowIso(), `${n} 条作品的标题是作品 ID，已清空等重新采集`);
    }
  },
];

function currentVersion() {
  const row = db.prepare("SELECT value FROM settings WHERE key='schema_version'").get();
  return row ? Number(row.value) : 0;
}

/** 跑所有未执行的迁移；返回实际执行到哪个版本 */
export function migrate({ quiet = false } = {}) {
  // settings 表要先有，才能存版本号。用 IF NOT EXISTS 兜住
  db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  let from = currentVersion();
  const target = MIGRATIONS.length;
  if (from >= target) {
    if (!quiet) console.log(`数据库已是最新版（v${from}）`);
    return from;
  }
  for (let v = from; v < target; v++) {
    db.exec('BEGIN');
    try {
      MIGRATIONS[v]();
      db.prepare(
        `INSERT INTO settings (key, value) VALUES ('schema_version', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).run(String(v + 1));
      db.exec('COMMIT');
      if (!quiet) console.log(`迁移 v${v + 1} 完成`);
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`迁移 v${v + 1} 失败：${e.message}`);
    }
  }
  return target;
}

export const schemaVersion = currentVersion;

// 测试库是全新的空文件，必须自动建表，否则测试会报 "no such table"。
// 放在这里而不是让每个测试文件自己调 migrate()：漏一个就会挂，而且报错难懂。
if (IS_TEST) {
  try {
    migrate({ quiet: true });
  } catch (e) {
    throw new Error(`测试数据库初始化失败：${e.message}`);
  }
}

// ---------------------------------------------------------------- 日志

export function log(scope, action, { platform = null, result = '' } = {}) {
  // 恢复备份会先关掉主连接再换库文件，这期间的日志写不进去。
  // 日志只是辅助记录，绝不能因为它把请求处理搞崩，所以写不进就丢弃。
  try {
    db.prepare('INSERT INTO logs (ts, scope, platform, action, result) VALUES (?,?,?,?,?)').run(
      nowIso(),
      scope,
      platform,
      action,
      String(result).slice(0, 2000)
    );
  } catch { /* 库已关闭等场景 */ }
}

export const recentLogs = (n = 50) =>
  db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT ?').all(n);

/**
 * 修剪过期日志。logs 表只增不减，几年下来会拖慢全库备份和查询。
 * 保留天数走 config.collect.retentionDays（默认 1095 天），之前是死配置没人用。
 * @returns {number} 删掉的行数
 */
export function pruneLogs(keepDays = 1095) {
  if (!(keepDays > 0)) return 0;
  const cutoff = new Date(Date.now() - keepDays * 86400e3).toISOString();
  return db.prepare('DELETE FROM logs WHERE ts < ?').run(cutoff).changes;
}

// ---------------------------------------------------------------- settings

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?,?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, String(value));
}

// ---------------------------------------------------------------- 平台 / 账号

const PLATFORM_NAMES = {
  douyin: '抖音',
  wechat: '公众号',
  xhs: '小红书',
  channels: '视频号',
  bilibili: 'B站',
  kuaishou: '快手',
};

/** 平台 id → 中文名。查不到就返回 id 本身 */
export const platformName = (id) => PLATFORM_NAMES[id] || id;

/** 默认账号 id。老数据迁移后全部归到这个号下面 */
export const DEFAULT_ACCOUNT = 'default';

/**
 * account_id 只允许 [a-z0-9-_]，因为它会被当成 Chrome profile 的目录名。
 * 用户起的中文名只存 label，不进路径。
 */
export function slugAccountId(s) {
  const slug = String(s || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return slug && slug !== DEFAULT_ACCOUNT ? slug : '';
}

export function ensurePlatforms(ids) {
  const ins = db.prepare(
    `INSERT INTO platforms (id, account_id, name, enabled, created_at) VALUES (?,?,?,1,?)
     ON CONFLICT(id, account_id) DO NOTHING`
  );
  const now = nowIso();
  for (const id of ids) ins.run(id, DEFAULT_ACCOUNT, PLATFORM_NAMES[id] || id, now);
}

/** 确保某个账号槽存在（不覆盖已有的 label / 登录态） */
export function ensureAccount(platform, accountId = DEFAULT_ACCOUNT, label = null) {
  db.prepare(
    `INSERT INTO platforms (id, account_id, name, label, enabled, created_at) VALUES (?,?,?,?,1,?)
     ON CONFLICT(id, account_id) DO NOTHING`
  ).run(platform, accountId, PLATFORM_NAMES[platform] || platform, label, nowIso());
}

/** 全部账号槽，按平台、账号排序。每行 = 一个 (平台, 账号) 组合
 *  顺序：主号（default）永远排第一，其余按创建时间 */
export const listPlatforms = () =>
  db
    .prepare('SELECT * FROM platforms ORDER BY id, (account_id = ?) DESC, created_at, account_id')
    .all(DEFAULT_ACCOUNT)
    .map((r) => ({ ...r, accountId: r.account_id }));

/** 某个平台下的全部账号槽 */
export const listAccounts = (platform) =>
  listPlatforms().filter((r) => r.id === platform);

/**
 * 新增一个账号槽。
 * @param {string} platform
 * @param {object} [opts]
 * @param {string} [opts.label] 显示名（可以是中文）
 * @param {string} [opts.accountId] 指定 id；不传就按 label 转拼音/自动编号
 * @returns {{ accountId, created: boolean }}
 */
export function addAccount(platform, { label = null, accountId = null } = {}) {
  const existingRows = listAccounts(platform);
  const existing = new Set(existingRows.map((r) => r.account_id));
  // 同名账号不重复建（中文 label 转不成 slug，不能靠 slug 去重）
  if (label) {
    const dup = existingRows.find((r) => r.label === label);
    if (dup) return { accountId: dup.account_id, created: false };
  }
  let id = slugAccountId(accountId) || slugAccountId(label);
  if (!id) {
    let n = 2;
    while (existing.has(`acc${n}`)) n += 1;
    id = `acc${n}`;
  }
  if (existing.has(id)) return { accountId: id, created: false };
  ensureAccount(platform, id, label);
  log('account', 'add', { platform, result: `${id} / ${label || ''}` });
  return { accountId: id, created: true };
}

/** 改账号显示名 */
export function renameAccount(platform, accountId, label) {
  db.prepare('UPDATE platforms SET label = ? WHERE id = ? AND account_id = ?').run(
    label || null,
    platform,
    accountId
  );
}

/** 启用 / 停用一个账号（停用 = 不采集、不进汇总，但数据保留） */
export function setAccountEnabled(platform, accountId, enabled) {
  db.prepare('UPDATE platforms SET enabled = ? WHERE id = ? AND account_id = ?').run(
    enabled ? 1 : 0,
    platform,
    accountId
  );
}

/**
 * 删除一个账号槽，连同它的全部数据。
 *
 * ⚠ 这是真删，调用方必须先让用户确认。默认账号不能删（删了老数据就无处安放）。
 * @returns {{ ok: boolean, error?: string, removed?: object }}
 */
export function removeAccount(platform, accountId) {
  if (!accountId || accountId === DEFAULT_ACCOUNT) {
    return { ok: false, error: '默认账号不能删除' };
  }
  const exists = db
    .prepare('SELECT 1 FROM platforms WHERE id = ? AND account_id = ?')
    .get(platform, accountId);
  if (!exists) return { ok: false, error: '没有这个账号' };

  const count = (sql) => db.prepare(sql).get(platform, accountId).c;
  const removed = {
    posts: count('SELECT COUNT(*) c FROM posts WHERE platform = ? AND account_id = ?'),
    stats: count('SELECT COUNT(*) c FROM post_stats WHERE platform = ? AND account_id = ?'),
    daily: count('SELECT COUNT(*) c FROM account_daily WHERE platform = ? AND account_id = ?'),
    followers: count('SELECT COUNT(*) c FROM followers WHERE platform = ? AND account_id = ?'),
  };
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const t of ['posts', 'post_stats', 'account_daily', 'followers']) {
      db.prepare(`DELETE FROM ${t} WHERE platform = ? AND account_id = ?`).run(platform, accountId);
    }
    db.prepare('DELETE FROM platforms WHERE id = ? AND account_id = ?').run(platform, accountId);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  log('account', 'remove', { platform, result: `${accountId} ${JSON.stringify(removed)}` });
  return { ok: true, removed };
}

/**
 * 更新某个账号槽的状态（登录时间 / 同步时间 / 错误）。
 *
 * 注意：必须用 upsert 而不是 UPDATE。
 * 历史坑：采集流程里 checkLogin 成功后调 setPlatformState(loginAt)，
 * 但如果这个平台还没进 platforms 表（第一次采集、或 ensurePlatforms 没跑到），
 * UPDATE 会静默匹配 0 行，登录时间和错误信息全部丢掉，
 * 界面上表现为"登录过但一直显示未登录"，排查很久才发现。
 */
export function setPlatformState(id, { loginAt, syncAt, error } = {}, { accountId = DEFAULT_ACCOUNT } = {}) {
  const fields = { login_at: loginAt, last_sync_at: syncAt, last_error: error };
  const sets = [];
  const vals = [];
  for (const [col, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    sets.push(`${col} = excluded.${col}`);
    vals.push(v);
  }
  if (!sets.length) return;
  db.prepare(
    `INSERT INTO platforms (id, account_id, name, enabled, login_at, last_sync_at, last_error, created_at)
     VALUES (?,?,?,1,?,?,?,?)
     ON CONFLICT(id, account_id) DO UPDATE SET ${sets.join(', ')}`
  ).run(
    id,
    accountId,
    PLATFORM_NAMES[id] || id,
    loginAt === undefined ? null : loginAt,
    syncAt === undefined ? null : syncAt,
    error === undefined ? null : error,
    nowIso()
  );
}

// ---------------------------------------------------------------- 作品

/**
 * 保存一批作品。整批事务，任一校验失败全部回滚。
 * rows 已在采集层校验过格式，这里只做落库。
 *
 * @param {string} platform 平台 id
 * @param {object[]} rows 作品数组
 * @param {object} [opts]
 * @param {string} [opts.accountId] 账号 id，默认 'default'
 * @param {string} [opts.collectedAt] 采集时间
 * @param {boolean} [opts.authoritative] 这批是否就是平台的"完整在架列表"
 *
 * ⚠️ authoritative 是这套地基里最容易埋雷的一个开关，必须说清楚：
 *   - true  只给**真实整轮采集**用。此时把本平台**本账号**所有作品先标 active=0，
 *           再把这批里的置回 1 —— 没出现在列表里的，就是真的下架了。
 *           只动本账号，另一个号的同名作品不受影响。
 *   - false 默认值，任何"补历史""导数据""按天分批写入"都必须用它。
 *           否则写第二天的数据会把第一天的作品全标成下架，
 *           连带发布节奏、排行、集中度三个分析全部算错。
 */
export function savePosts(platform, rows, { accountId = DEFAULT_ACCOUNT, collectedAt = nowIso(), authoritative = false } = {}) {
  const day = bjDay(new Date(collectedAt));
  const upPost = db.prepare(
    `INSERT INTO posts (platform, account_id, post_id, title, url, published_at, kind, group_key, first_seen_at, active)
     VALUES (?,?,?,?,?,?,?,?,?,1)
     ON CONFLICT(platform, account_id, post_id) DO UPDATE SET
       title        = excluded.title,
       url          = excluded.url,
       published_at = COALESCE(excluded.published_at, posts.published_at),
       kind         = excluded.kind,
       active       = 1`
  );
  const upStat = db.prepare(
    `INSERT INTO post_stats (day, platform, account_id, post_id, views, likes, comments, favorites, shares, extra, collected_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(day, platform, account_id, post_id) DO UPDATE SET
       views        = excluded.views,
       likes        = excluded.likes,
       comments     = excluded.comments,
       favorites    = excluded.favorites,
       shares       = excluded.shares,
       extra        = excluded.extra,
       collected_at = excluded.collected_at`
  );

  db.exec('BEGIN IMMEDIATE');
  try {
    // 只有"这一批就是完整在架列表"时，才敢把没出现的作品标成下架。
    // 补历史 / 按天分批写入时绝不能执行，否则会把历史作品误判为已删除。
    if (authoritative) {
      db.prepare('UPDATE posts SET active = 0 WHERE platform = ? AND account_id = ?').run(platform, accountId);
      // 同一天重采时，已下架作品可能还留着上一轮的统计行；只删当天，历史快照保留。
      db.prepare(
        `DELETE FROM post_stats
         WHERE day = ? AND platform = ? AND account_id = ?
           AND post_id IN (
             SELECT post_id FROM posts
             WHERE platform = ? AND account_id = ? AND active = 0
           )`
      ).run(day, platform, accountId, platform, accountId);
    }
    for (const r of rows) {
      upPost.run(
        platform, accountId, r.postId, r.title, r.url ?? null,
        r.publishedAt ?? null, r.kind ?? 'video', r.groupKey ?? null, collectedAt
      );
      upStat.run(
        day, platform, accountId, r.postId,
        r.views ?? null, r.likes ?? null, r.comments ?? null,
        r.favorites ?? null, r.shares ?? null,
        JSON.stringify(r.extra || {}), collectedAt
      );
    }
    // 汇总当天：只有全部作品都有播放数才算总播放，否则存 NULL
    const allHaveViews = rows.length > 0 && rows.every((r) => r.views != null);
    const totalViews = allHaveViews ? rows.reduce((s, r) => s + r.views, 0) : null;
    db.prepare(
      `INSERT INTO account_daily (day, platform, account_id, total_views, post_count, collected_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(day, platform, account_id) DO UPDATE SET
         total_views  = excluded.total_views,
         post_count   = excluded.post_count,
         collected_at = excluded.collected_at`
    ).run(day, platform, accountId, totalViews, rows.length, collectedAt);
    db.exec('COMMIT');
    return { day, count: rows.length, totalViews };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// ---------------------------------------------------------------- 粉丝

export function saveFollowers(platform, { total, history = [] }, { accountId = DEFAULT_ACCOUNT, collectedAt = nowIso() } = {}) {
  const day = bjDay(new Date(collectedAt));
  const up = db.prepare(
    `INSERT INTO followers (day, platform, account_id, total, gain, loss, source, collected_at)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(day, platform, account_id) DO UPDATE SET
       total        = excluded.total,
       gain         = COALESCE(excluded.gain, followers.gain),
       loss         = COALESCE(excluded.loss, followers.loss),
       source       = excluded.source,
       collected_at = excluded.collected_at`
  );
  db.exec('BEGIN IMMEDIATE');
  try {
    // 今天：既是实测值，也是差值来源。只看**本账号**的历史，别拿别的号的粉丝数算差
    const prev = db
      .prepare(
        `SELECT total FROM followers
         WHERE platform = ? AND account_id = ? AND day < ?
         ORDER BY day DESC LIMIT 1`
      )
      .get(platform, accountId, day);
    const gainToday = prev ? total - prev.total : null;
    up.run(day, platform, accountId, total, gainToday, null, 'snapshot', collectedAt);
    // 历史：平台自带趋势，只补没有实测值的日子
    for (const h of history) {
      if (!h.day || h.day >= day || h.total == null) continue;
      const exists = db
        .prepare('SELECT source FROM followers WHERE platform = ? AND account_id = ? AND day = ?')
        .get(platform, accountId, h.day);
      if (exists && exists.source === 'snapshot') continue;
      up.run(h.day, platform, accountId, h.total, h.gain ?? null, h.loss ?? null, 'platform', collectedAt);
    }
    db.exec('COMMIT');
    return { day, total, gainToday };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
