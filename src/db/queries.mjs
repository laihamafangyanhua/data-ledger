// 查询层：从数据库读，算好指标再交给前端
// 铁律：前端不做任何算数。这里返回的每个数字都是算好的，null 表示"没有数据"。
//
// v2：所有查询统一接受 { from, to, account }
//   - from/to：日期区间（YYYY-MM-DD，含两端）。不传就按 days 往前推。
//   - account：账号 id。null = 该平台所有账号汇总；指定 = 只看这个账号。
//   两个公众号的"阅读"是同口径的，所以同平台可以加总；跨平台仍然不加。

import { db, bjDay } from './index.mjs';
import { summarize, sharesByPlatform, dayGain, interactionRate, interactions, fmtNum, fmtPct } from '../metrics/index.mjs';
import { platformMeta, columnsFor, metricMatrix, platformList, PLATFORMS } from '../platform-meta.mjs';

// ---------------------------------------------------------------- 参数归一化

/**
 * 日期区间归一化。
 * 优先用 from/to（用户在日历上选的）；没给就按 days 往前推。
 * days=30 → [今天-29, 今天]，正好 30 天，和界面"近 30 天"预设一个口径
 * （老写法 date('now','-30 day') 是 31 天，和界面标签对不上，已改）。
 */
export function normRange({ days = 30, from = null, to = null } = {}) {
  const today = bjDay();
  const end = validDay(to) ? to : today;
  const n = Math.max(1, Number(days) || 0);
  const start = validDay(from) ? from : bjDay(new Date(Date.now() - (n - 1) * 86400e3));
  return start <= end ? { from: start, to: end } : { from: end, to: start };
}

const validDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** 把 URL 参数解析成 from/to（给 server 用） */
export function rangeFromQuery(sp, fallbackDays = 30) {
  return normRange({
    days: Number(sp.get('days')) || fallbackDays,
    from: sp.get('from'),
    to: sp.get('to'),
  });
}

/** account 为 null → 不加过滤（所有账号汇总）；否则只看这个账号 */
function acct(account) {
  return account ? { sql: ' AND account_id = ?', params: [account] } : { sql: '', params: [] };
}

/** 把多行按 (day) 合并求和：多账号时 account_daily 一天有多行 */
function sumBy(rows, keyOf, valOf) {
  const m = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (!m.has(k)) m.set(k, 0);
    const v = valOf(r);
    if (v != null) m.set(k, m.get(k) + v);
  }
  return m;
}

// ---------------------------------------------------------------- 基础查询

/** 某天的全部平台统计（各账号已合并到平台） */
export function dayRows(day = bjDay()) {
  return db
    .prepare(
      `SELECT platform,
              SUM(views)     AS views,
              SUM(likes)     AS likes,
              SUM(comments)  AS comments,
              SUM(favorites) AS favorites,
              SUM(shares)    AS shares
       FROM post_stats
       WHERE day = ?
       GROUP BY platform`
    )
    .all(day);
}

/** 某天有数据的 (平台, 账号) 组合。判断"某个账号今天有没有采到"要用它 */
function dayAccounts(day) {
  return db
    .prepare('SELECT DISTINCT platform, account_id FROM post_stats WHERE day = ?')
    .all(day)
    .map((r) => `${r.platform}/${r.account_id}`);
}

/** 某平台某天的总播放（来自 account_daily，比按作品求和更可靠）。多账号求和 */
export function platformTotal(day, platform) {
  const row = db
    .prepare('SELECT SUM(total_views) s FROM account_daily WHERE day = ? AND platform = ?')
    .get(day, platform);
  return row && row.s != null ? row.s : null;
}

/**
 * 首页看板数据。
 * 返回的每一项都是"算好的"，前端直接渲染。
 */
export function overview({ day = bjDay() } = {}) {
  const rows = dayRows(day);
  const summary = summarize(rows);
  const have = new Set(dayAccounts(day));

  // 前一个有数据的日子：只用来算日增，不做展示
  const prevDay = db
    .prepare('SELECT day FROM account_daily WHERE day < ? ORDER BY day DESC LIMIT 1')
    .get(day)?.day;
  const prevTotal = prevDay
    ? db.prepare('SELECT SUM(total_views) s FROM account_daily WHERE day = ?').get(prevDay).s
    : null;

  const followerToday = db
    .prepare('SELECT SUM(total) s FROM followers WHERE day = ?')
    .get(day).s;
  const followerPrev = prevDay
    ? db.prepare('SELECT SUM(total) s FROM followers WHERE day = ?').get(prevDay).s
    : null;

  // 账号槽：每行 = 一个 (平台, 账号)。按平台归组给界面
  const slots = db
    .prepare('SELECT * FROM platforms ORDER BY id, account_id')
    .all()
    .map((r) => ({ ...r, accountId: r.account_id }));
  const lastSync = db.prepare('SELECT MAX(collected_at) t FROM post_stats').get()?.t || null;
  const history = new Map(db.prepare(
    'SELECT platform, account_id, MAX(day) day FROM post_stats GROUP BY platform, account_id'
  ).all().map((r) => [`${r.platform}/${r.account_id}`, r.day]));

  const byPlatform = new Map();
  for (const s of slots) {
    if (!byPlatform.has(s.id)) {
      const info = platformMeta(s.id);
      byPlatform.set(s.id, {
        platform: s.id,
        name: s.name || info.name || s.id,
        accounts: [],
        enabled: false,
        lastError: null,
        lastSyncAt: null,
      });
    }
    const p = byPlatform.get(s.id);
    p.enabled = p.enabled || s.enabled === 1;
    p.lastError = p.lastError || s.last_error;
    // 多账号时取最近一次同步时间（ISO 字符串可直接按字典序比较）。
    // 注意：源字段是下划线形式 last_sync_at，不是驼峰 —— 写错会让条件恒假，
    // 页面显示成最后一个账号的旧时间。
    const t = s.last_sync_at || null;
    if (t && (!p.lastSyncAt || t > p.lastSyncAt)) p.lastSyncAt = t;
    p.accounts.push({
      accountId: s.account_id,
      label: s.label || null,
      enabled: s.enabled === 1,
      loginAt: s.login_at || null,
      lastSyncAt: s.last_sync_at || null,
      lastError: s.last_error || null,
      hasDataToday: have.has(`${s.id}/${s.account_id}`),
      hasHistory: history.has(`${s.id}/${s.account_id}`),
      lastDataDay: history.get(`${s.id}/${s.account_id}`) || null,
    });
  }

  return {
    day,
    dataUntil: lastSync,
    // 三张卡
    cards: {
      views: { value: summary.views, label: '播放 / 阅读', gain: dayGain(summary.views, prevTotal) },
      followers: {
        value: followerToday ?? null,
        label: '粉丝总数',
        gain: followerToday != null && followerPrev != null ? followerToday - followerPrev : null,
      },
      rate: { value: summary.rate, label: '互动率', formatted: fmtPct(summary.rate) },
    },
    interactions: summary.interactions,
    // 平台占比
    platforms: sharesByPlatform(rows).map((r) => {
      const p = byPlatform.get(r.platform);
      return {
        platform: r.platform,
        name: p?.name || r.platform,
        views: r.views,
        share: r.share,
        shareText: fmtPct(r.share),
        enabled: !!p?.enabled,
        lastError: p?.lastError || null,
        lastSyncAt: p?.lastSyncAt || null,
        accounts: p?.accounts || [],
      };
    }),
    // 没数据的账号槽也要列出来，让人知道是"没采到"而不是"没有这个账号"
    missing: slots
      .filter((s) => s.enabled === 1 && !have.has(`${s.id}/${s.account_id}`))
      .map((s) => ({
        platform: s.id,
        accountId: s.account_id,
        name: s.name || platformMeta(s.id).name || s.id,
        label: s.label || null,
        lastError: s.last_error || null,
        hasHistory: history.has(`${s.id}/${s.account_id}`),
        lastDataDay: history.get(`${s.id}/${s.account_id}`) || null,
        status: s.last_error ? 'error' : history.has(`${s.id}/${s.account_id}`) ? 'stale' : 'empty',
      })),
    accounts: slots,
    coverage: {
      withData: slots.filter((s) => s.enabled === 1 && have.has(`${s.id}/${s.account_id}`)).length,
      total: slots.filter((s) => s.enabled === 1).length,
      accounts: slots.filter((s) => s.enabled === 1).length,
    },
  };
}

/** 趋势：区间内各平台总播放（多账号合并到平台） */
export function trend({ days = 30, from = null, to = null, account = null } = {}) {
  const { from: f, to: t } = normRange({ days, from, to });
  const a = acct(account);
  const rows = db
    .prepare(
      `SELECT day, platform, total_views
       FROM account_daily
       WHERE day BETWEEN ? AND ?${a.sql}
       ORDER BY day`
    )
    .all(f, t, ...a.params);
  const byDay = new Map();
  for (const r of rows) {
    if (!byDay.has(r.day)) byDay.set(r.day, { day: r.day, total: null, byPlatform: {} });
    const d = byDay.get(r.day);
    if (r.total_views != null) {
      d.byPlatform[r.platform] = (d.byPlatform[r.platform] || 0) + r.total_views;
      d.total = (d.total || 0) + r.total_views;
    } else if (d.byPlatform[r.platform] == null) {
      d.byPlatform[r.platform] = null;
    }
  }
  return [...byDay.values()];
}

/** 作品排行：按播放降序 */
export function topPosts({ days = 30, from = null, to = null, limit = 20, platform = null, account = null } = {}) {
  const { from: f, to: t } = normRange({ days, from, to });
  const params = [f, t];
  let sql = `
    SELECT p.platform, p.account_id, p.post_id, p.title, p.url, p.published_at,
           s.views, s.likes, s.comments, s.favorites, s.shares, s.day
    FROM posts p
    JOIN post_stats s ON s.platform = p.platform AND s.account_id = p.account_id AND s.post_id = p.post_id
    WHERE p.active = 1 AND s.day BETWEEN ? AND ?`;
  if (platform) {
    sql += ' AND p.platform = ?';
    params.push(platform);
  }
  if (account) {
    sql += ' AND p.account_id = ?';
    params.push(account);
  }
  sql += ' ORDER BY s.views DESC NULLS LAST LIMIT ?';
  params.push(limit);

  return db.prepare(sql).all(...params).map((r) => ({
    ...r,
    accountId: r.account_id,
    interactions: interactions(r),
    rate: interactionRate(r),
    viewsText: fmtNum(r.views),
    rateText: fmtPct(interactionRate(r)),
  }));
}

/** 单个作品的每日曲线 */
export function postSeries(platform, postId, account = null) {
  const a = acct(account);
  const rows = db
    .prepare(
      `SELECT day, views, likes, comments, favorites, shares
       FROM post_stats
       WHERE platform = ? AND post_id = ?${a.sql}
       ORDER BY day`
    )
    .all(platform, postId, ...a.params);
  return rows.map((r, i) => ({
    ...r,
    gain: i > 0 ? dayGain(r.views, rows[i - 1].views) : null,
  }));
}

/** 采集状态 */
export function status() {
  const platforms = db
    .prepare('SELECT * FROM platforms ORDER BY id, account_id')
    .all()
    .map((r) => ({ ...r, accountId: r.account_id }));
  const logs = db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT 20').all();
  const lastRun = db.prepare('SELECT MAX(ts) t FROM logs WHERE action = ?').get('batch-done')?.t || null;
  return { platforms, logs, lastRun };
}

// ================================================================
// 分析层
//
// 这一层存在的理由：原来的看板只有"今天多少"，没有对比、没有分布、没有排行，
// 看完不知道自己的号是好是坏。这里把数据分析需要的维度全部算好，
// 前端只负责画。仍然遵守铁律：算不出来返回 null，不用 0 冒充。
// ================================================================

/**
 * 核心分析：环比、结构、集中度、发布节奏。
 *
 * 所有除法都做了分母保护：分母为 null 或 0 时返回 null。
 *
 * @param {object} [opts]
 * @param {number} [opts.days] 统计窗口（没给 from/to 时用）
 * @param {string} [opts.from] 区间起（含）
 * @param {string} [opts.to]   区间止（含）
 * @param {string|null} [opts.platform] 只分析某个平台；null 表示全部
 * @param {string|null} [opts.account] 只分析某个账号；null 表示全部
 */
export function analysis({ days = 30, from = null, to = null, platform = null, account = null } = {}) {
  const { from: f, to: t } = normRange({ days, from, to });

  // 平台 / 账号过滤：拼到 SQL 里而不是取出后再过滤，避免大表全量读出
  const whereP = platform ? ' AND platform = ?' : '';
  const argP = platform ? [platform] : [];
  const a = acct(account);
  const rangeArgs = [f, t];

  // ---------- 1. 整体时间序列（按平台汇总，多账号合并）
  const seriesRows = db
    .prepare(
      `SELECT day, platform, SUM(total_views) AS total_views, SUM(post_count) AS post_count
       FROM account_daily
       WHERE day BETWEEN ? AND ?${whereP}${a.sql}
       GROUP BY day, platform
       ORDER BY day`
    )
    .all(...rangeArgs, ...argP, ...a.params);

  const byDay = new Map();
  for (const r of seriesRows) {
    if (!byDay.has(r.day)) byDay.set(r.day, { day: r.day, total: null, posts: 0, platforms: {} });
    const d = byDay.get(r.day);
    d.platforms[r.platform] = r.total_views;
    d.posts += r.post_count || 0;
    if (r.total_views != null) d.total = (d.total || 0) + r.total_views;
  }
  const series = [...byDay.values()];

  // ---------- 2. 环比：最近 7 天 vs 前 7 天
  const sumRange = (arr, from, to) => {
    const slice = arr.slice(from, to);
    const vals = slice.map((d) => d.total).filter((v) => v != null);
    return vals.length ? vals.reduce((s, v) => s + v, 0) : null;
  };
  const n = series.length;
  const last7 = n >= 1 ? sumRange(series, Math.max(0, n - 7), n) : null;
  const prev7 = n >= 8 ? sumRange(series, Math.max(0, n - 14), n - 7) : null;
  const wow = {
    thisWeek: last7,
    lastWeek: prev7,
    // 变化率：上周为 null 或 0 时算不出来
    change: prev7 && last7 != null ? (last7 - prev7) / prev7 : null,
    changeAbs: prev7 != null && last7 != null ? last7 - prev7 : null,
    text: prev7 && last7 != null ? fmtPct((last7 - prev7) / prev7) : '–',
    direction: prev7 && last7 != null ? (last7 > prev7 ? 'up' : last7 < prev7 ? 'down' : 'flat') : null,
  };

  // ---------- 3. 峰值与均值：判断"哪天真爆了"
  const validSeries = series.filter((d) => d.total != null);
  let peak = null;
  let average = null;
  if (validSeries.length) {
    peak = validSeries.reduce((a, b) => (b.total > a.total ? b : a));
    average = Math.round(validSeries.reduce((s, d) => s + d.total, 0) / validSeries.length);
  }

  // ---------- 4. 结构分析：各平台区间内的累计与效率
  const periodRows = db
    .prepare(
      `SELECT platform,
              SUM(views)     AS views,
              SUM(likes)     AS likes,
              SUM(comments)  AS comments,
              SUM(favorites) AS favorites,
              SUM(shares)    AS shares,
              COUNT(DISTINCT account_id || '/' || post_id) AS posts
       FROM post_stats
       WHERE day BETWEEN ? AND ?${whereP}${a.sql}
       GROUP BY platform`
    )
    .all(...rangeArgs, ...argP, ...a.params);

  const totalPeriodViews = periodRows
    .map((r) => r.views)
    .filter((v) => v != null)
    .reduce((s, v) => s + v, 0) || null;

  const mix = periodRows.map((r) => {
    const inter = interactions(r);
    return {
      platform: r.platform,
      views: r.views ?? null,
      posts: r.posts,
      likes: r.likes ?? null,
      comments: r.comments ?? null,
      favorites: r.favorites ?? null,
      shares: r.shares ?? null,
      interactions: inter,
      // 单篇平均播放：衡量"内容效率"，比总量更能反映质量
      avgPerPost: r.views != null && r.posts ? Math.round(r.views / r.posts) : null,
      // 互动率
      rate: r.views && inter != null ? inter / r.views : null,
      rateText: fmtPct(r.views && inter != null ? inter / r.views : null),
      share: totalPeriodViews && r.views != null ? r.views / totalPeriodViews : null,
      shareText: fmtPct(totalPeriodViews && r.views != null ? r.views / totalPeriodViews : null),
    };
  });
  // 按播放降序，没数据的排最后
  mix.sort((a, b) => (b.views ?? -1) - (a.views ?? -1));

  // ---------- 5. 集中度：前 3 篇占了多少播放（判断是否靠爆款撑着）
  const top3 = db
    .prepare(
      `SELECT SUM(views) s FROM (
         SELECT views FROM post_stats
         WHERE day BETWEEN ? AND ? AND views IS NOT NULL${whereP}${a.sql}
         ORDER BY views DESC LIMIT 3
       )`
    )
    .get(...rangeArgs, ...argP, ...a.params).s;

  const concentration = {
    top3Views: top3 ?? null,
    totalViews: totalPeriodViews,
    // 集中度：前 3 篇 / 全部。>50% 说明高度依赖少数爆款
    ratio: top3 != null && totalPeriodViews ? top3 / totalPeriodViews : null,
    text: fmtPct(top3 != null && totalPeriodViews ? top3 / totalPeriodViews : null),
  };

  // ---------- 6. 发布节奏：区间内发了几篇、间隔多久
  const pubRows = db
    .prepare(
      `SELECT published_at FROM posts
       WHERE active = 1 AND published_at IS NOT NULL
         AND published_at >= ?${whereP}${a.sql}
       ORDER BY published_at`
    )
    .all(f, ...argP, ...a.params);

  let avgGapDays = null;
  if (pubRows.length >= 2) {
    const times = pubRows.map((r) => Date.parse(r.published_at)).filter(Number.isFinite);
    if (times.length >= 2) {
      let gaps = 0;
      for (let i = 1; i < times.length; i++) gaps += times[i] - times[i - 1];
      avgGapDays = Math.round((gaps / (times.length - 1) / 86400e3) * 10) / 10;
    }
  }
  const cadence = {
    count: pubRows.length,
    avgGapDays,
    // 近 7 天发了几篇
    last7Days: pubRows.filter((r) => Date.parse(r.published_at) >= Date.now() - 7 * 86400e3).length,
  };

  // ---------- 7. 粉丝：当日总量与变动（多账号按天合并）
  const fanRows = db
    .prepare(
      `SELECT day, platform, SUM(total) AS total FROM followers
       WHERE day BETWEEN ? AND ?${whereP}${a.sql}
       GROUP BY day, platform
       ORDER BY day`
    )
    .all(...rangeArgs, ...argP, ...a.params);

  const fanByDay = new Map();
  for (const r of fanRows) {
    if (!fanByDay.has(r.day)) fanByDay.set(r.day, { day: r.day, total: 0, platforms: {} });
    const d = fanByDay.get(r.day);
    d.platforms[r.platform] = r.total;
    d.total += r.total;
  }
  const fanSeries = [...fanByDay.values()];

  const fanNow = fanSeries.length ? fanSeries[fanSeries.length - 1].total : null;
  const fanStart = fanSeries.length >= 2 ? fanSeries[0].total : null;
  const fanGainPeriod = fanNow != null && fanStart != null ? fanNow - fanStart : null;

  return {
    days,
    from: f,
    to: t,
    platform,
    account,
    series,
    wow,
    peak: peak ? { day: peak.day, total: peak.total } : peak,
    average,
    mix,
    concentration,
    cadence,
    fans: {
      series: fanSeries,
      current: fanNow,
      startOfPeriod: fanStart,
      gainInPeriod: fanGainPeriod,
      gainText: fanGainPeriod == null ? '–' : (fanGainPeriod > 0 ? '+' : '') + fanGainPeriod,
    },
    // 数据覆盖情况：让人知道这些分析是基于几天的数据算的
    coverage: {
      daysWithData: validSeries.length,
      firstDay: validSeries.length ? validSeries[0].day : null,
      lastDay: validSeries.length ? validSeries[validSeries.length - 1].day : null,
    },
  };
}

// ================================================================
// 按平台分栏 —— 解决"四个平台指标不一样，不能塞进一张表"
//
// 核心约束：
//   1. 平台之间**不做横向相加**。公众号的"阅读"和抖音的"播放"不是同一个东西，
//      加起来得到的数没有业务含义。所以这里按平台各算一份，绝不合并。
//      （同一平台的多个账号是同口径，可以合并 —— account=null 时就是合并。）
//   2. 每个平台只返回它**真的有的**指标。公众号没有 shares，返回的字段就是 null，
//      并且 available 里明确标 false，界面据此隐藏整列而不是显示 0。
//   3. 显示名跟着平台走。公众号的 favorites 叫"在看"，不叫"收藏"。
// ================================================================

/**
 * 单个平台（可指定账号）的完整分析块。
 *
 * @param {string} id 平台 id
 * @param {object} opts { from, to, account }
 */
function platformBlock(id, { from = null, to = null, account = null } = {}) {
  const meta = platformMeta(id);
  const { from: f, to: t } = normRange({ from, to });
  const a = acct(account);

  // ---------- 累计指标（窗口内所有日期的最后一个快照值之和）
  // 注意：post_stats 是"每天一条快照"，累计播放要取每篇的**最新值**再求和，
  // 不能把历史快照加总——那是把增长过程重复计算了。
  // 多账号时 post_id 可能撞，所以"每篇最新"要按 (account_id, post_id) 分组。
  const latest = db
    .prepare(
      `WITH last AS (
         SELECT account_id, post_id, MAX(day) AS day
         FROM post_stats
         WHERE platform = ? AND day BETWEEN ? AND ?${a.sql}
         GROUP BY account_id, post_id
       )
       SELECT s.account_id, s.post_id, s.views, s.likes, s.comments, s.favorites, s.shares, s.extra, s.day
       FROM post_stats s
       JOIN last l ON l.account_id = s.account_id AND l.post_id = s.post_id AND l.day = s.day
       WHERE s.platform = ?`
    )
    .all(id, f, t, ...a.params, id);

  // 累加保护：某个指标全是 null 时，结果是 null，不是 0
  const sumOf = (key) => {
    const vals = latest.map((r) => r[key]).filter((v) => v != null);
    return vals.length ? vals.reduce((s, v) => s + v, 0) : null;
  };
  const avgOf = (key) => {
    const vals = latest.map((r) => r[key]).filter((v) => v != null);
    return vals.length ? Math.round(vals.reduce((s, v) => s + v, 0) / vals.length) : null;
  };

  const totals = {
    views: sumOf('views'),
    likes: sumOf('likes'),
    comments: sumOf('comments'),
    favorites: sumOf('favorites'),
    shares: sumOf('shares'),
  };
  // 平台不提供的指标，强制归 null（防止历史脏数据漏出来）
  for (const key of Object.keys(totals)) {
    if (meta.available?.[key] !== true) totals[key] = null;
  }

  const inter = interactions(totals);

  // ---------- 时间序列：这个平台每天的总播放（多账号按天合并）
  const seriesRows = db
    .prepare(
      `SELECT day, SUM(total_views) AS total_views, SUM(post_count) AS post_count
       FROM account_daily
       WHERE platform = ? AND day BETWEEN ? AND ?${a.sql}
       GROUP BY day
       ORDER BY day`
    )
    .all(id, f, t, ...a.params);

  const series = seriesRows.map((r) => ({
    day: r.day,
    total: r.total_views,
    posts: r.post_count,
  }));

  // ---------- 环比
  const validSeries = series.filter((d) => d.total != null);
  const n = validSeries.length;
  const sumSlice = (from, to) => {
    const vals = validSeries.slice(from, to).map((d) => d.total);
    return vals.length ? vals.reduce((s, v) => s + v, 0) : null;
  };
  const last7 = n >= 1 ? sumSlice(Math.max(0, n - 7), n) : null;
  const prev7 = n >= 8 ? sumSlice(Math.max(0, n - 14), n - 7) : null;

  // ---------- 作品排行（这个平台自己的榜；多账号时每个号各自取最新）
  // MAX(day) 必须限在所选区间内，否则切到"近 7 天"作品榜还是全时段数据，
  // 和同函数里已按区间过滤的累计值 / 时间序列对不上（用户会以为区间没生效）。
  const posts = db
    .prepare(
      `SELECT p.account_id, p.post_id, p.title, p.url, p.published_at,
              s.views, s.likes, s.comments, s.favorites, s.shares, s.extra, s.day
       FROM posts p
       JOIN post_stats s ON s.platform = p.platform AND s.account_id = p.account_id AND s.post_id = p.post_id
       WHERE p.platform = ? AND p.active = 1
         AND s.day = (SELECT MAX(day) FROM post_stats s2
                      WHERE s2.platform = p.platform AND s2.account_id = p.account_id AND s2.post_id = p.post_id
                        AND s2.day BETWEEN ? AND ?)${account ? ' AND p.account_id = ?' : ''}
       ORDER BY s.views DESC NULLS LAST
       LIMIT 10`
    )
    .all(id, f, t, ...(account ? [account] : []))
    .map((r) => {
      let extra = {};
      try { extra = JSON.parse(r.extra || '{}'); } catch { extra = {}; }
      // 平台不提供的指标一律返回 null，界面拿不到脏数据
      const clean = { ...r, extra };
      for (const key of ['views', 'likes', 'comments', 'favorites', 'shares']) {
        if (meta.available?.[key] !== true) clean[key] = null;
      }
      const ci = interactions(clean);
      return {
        ...clean,
        accountId: r.account_id,
        interactions: ci,
        rate: clean.views && ci != null ? ci / clean.views : null,
        rateText: fmtPct(clean.views && ci != null ? ci / clean.views : null),
        // 每篇都带自己的指标列定义，界面不用猜
        columns: columnsFor(id),
      };
    });

  // ---------- 粉丝（多账号按天合并）
  const fanRows = db
    .prepare(
      `SELECT day, SUM(total) AS total FROM followers
       WHERE platform = ? AND day BETWEEN ? AND ?${a.sql}
       GROUP BY day
       ORDER BY day`
    )
    .all(id, f, t, ...a.params);
  const fanNow = fanRows.length ? fanRows[fanRows.length - 1].total : null;
  const fanStart = fanRows.length >= 2 ? fanRows[0].total : null;

  // ---------- 发布节奏
  const pubRows = db
    .prepare(
      `SELECT published_at FROM posts
       WHERE platform = ? AND active = 1 AND published_at IS NOT NULL
         AND published_at >= ?${a.sql}
       ORDER BY published_at`
    )
    .all(id, f, ...a.params);
  let avgGapDays = null;
  if (pubRows.length >= 2) {
    const times = pubRows.map((r) => Date.parse(r.published_at)).filter(Number.isFinite);
    if (times.length >= 2) {
      let gaps = 0;
      for (let i = 1; i < times.length; i++) gaps += times[i] - times[i - 1];
      avgGapDays = Math.round((gaps / (times.length - 1) / 86400e3) * 10) / 10;
    }
  }

  // ---------- 各指标的平均值（判断"一条内容值多少"）
  const perPost = {};
  for (const key of ['views', 'likes', 'comments', 'favorites', 'shares']) {
    perPost[key] = meta.available?.[key] === true ? avgOf(key) : null;
  }

  // ---------- 数据新鲜度
  const lastCollected = db
    .prepare(`SELECT MAX(collected_at) t FROM post_stats WHERE platform = ?${a.sql}`)
    .get(id, ...a.params)?.t || null;

  // ---------- 这个平台下的账号槽（给界面上方"账号切换"用）
  // 主号排第一，其余按创建时间 —— 和 db.listPlatforms 的顺序一致
  const accountSlots = db
    .prepare(
      `SELECT account_id, label, enabled, login_at, last_sync_at, last_error
       FROM platforms WHERE id = ?
       ORDER BY (account_id = 'default') DESC, created_at, account_id`
    )
    .all(id)
    .map((r) => ({
      accountId: r.account_id,
      label: r.label || null,
      enabled: r.enabled === 1,
      loginAt: r.login_at || null,
      lastSyncAt: r.last_sync_at || null,
      lastError: r.last_error || null,
      // 这个账号在窗口内有没有数据
      hasData: !!db
        .prepare('SELECT 1 FROM post_stats WHERE platform = ? AND account_id = ? AND day BETWEEN ? AND ? LIMIT 1')
        .get(id, r.account_id, f, t),
    }));

  return {
    platform: id,
    account,
    name: meta.name,
    kind: meta.kind,
    // 主指标名："播放量" 还是 "阅读量"
    viewsLabel: meta.viewsLabel,
    accent: meta.accent,
    note: meta.note,
    // 指标可用性 + 显示名，界面照着渲染
    metrics: columnsFor(id),
    available: meta.available,
    extra: meta.extra || [],
    accounts: accountSlots,

    // 有没有数据
    hasData: validSeries.length > 0 || posts.length > 0,
    lastCollected,

    totals,
    perPost,
    interactions: inter,
    rate: totals.views && inter != null ? inter / totals.views : null,
    rateText: fmtPct(totals.views && inter != null ? inter / totals.views : null),

    series,
    wow: {
      thisWeek: last7,
      lastWeek: prev7,
      changeAbs: last7 != null && prev7 != null ? last7 - prev7 : null,
      change: prev7 && last7 != null ? (last7 - prev7) / prev7 : null,
      text: prev7 && last7 != null ? fmtPct((last7 - prev7) / prev7) : '–',
      direction: prev7 && last7 != null ? (last7 > prev7 ? 'up' : last7 < prev7 ? 'down' : 'flat') : null,
    },

    posts,
    cadence: {
      count: pubRows.length,
      avgGapDays,
      last7Days: pubRows.filter((r) => Date.parse(r.published_at) >= Date.now() - 7 * 86400e3).length,
    },
    fans: {
      current: fanNow,
      startOfPeriod: fanStart,
      gainInPeriod: fanNow != null && fanStart != null ? fanNow - fanStart : null,
    },
  };
}

/**
 * 按平台分栏的全部数据。
 *
 * 这个接口是给"平台差异化界面"用的：每个平台一个独立数据块，
 * 块内只含它自己的指标，绝不跨平台相加。
 *
 * @param {object} [opts]
 * @param {number} [opts.days] 统计窗口（没给 from/to 时用）
 * @param {string} [opts.from] / [opts.to] 区间
 * @param {string[]|null} [opts.only] 只看这些平台
 * @param {string|null} [opts.account] 只看这个账号（对所有平台生效，一般配合 only 用）
 */
export function platformBreakdown({ days = 30, from = null, to = null, only = null, account = null } = {}) {
  // 库里出现过的平台 + 已声明但还没数据的平台，都要列出来
  const inDb = db.prepare('SELECT DISTINCT platform FROM posts').all().map((r) => r.platform);
  const declared = platformList().map((p) => p.id);
  const ids = only
    ? only
    : [...new Set([...declared, ...inDb])].filter((id) => PLATFORMS[id]);

  const blocks = ids.map((id) => platformBlock(id, { from, to, account }));

  // 有数据的排前面，同组内按播放降序
  blocks.sort((a, b) => {
    if (a.hasData !== b.hasData) return a.hasData ? -1 : 1;
    return (b.totals.views ?? -1) - (a.totals.views ?? -1);
  });

  const { from: f, to: t } = normRange({ days, from, to });
  return {
    days,
    from: f,
    to: t,
    account,
    blocks,
    // 对比表：谁有什么指标，一目了然
    matrix: metricMatrix(blocks.map((b) => b.platform)),
    // 明确告诉界面：这些数**不可相加**
    note: '各平台指标口径不同，不做跨平台加总。公众号没有转发数，缺的显示 – 而不是 0。',
  };
}

// ================================================================
// 导出 —— 给 CSV / zip 用，返回原始行，前端和导出脚本都不用再拼 SQL
// ================================================================

/** 作品表：每篇作品的最新快照（窗口内） */
export function exportPosts({ days = 30, from = null, to = null, platform = null, account = null } = {}) {
  const { from: f, to: t } = normRange({ days, from, to });
  const params = [f, t];
  let where = 'WHERE p.active = 1 AND s.day BETWEEN ? AND ?';
  if (platform) { where += ' AND p.platform = ?'; params.push(platform); }
  if (account) { where += ' AND p.account_id = ?'; params.push(account); }
  const rows = db
    .prepare(
      `SELECT p.platform, p.account_id, p.post_id, p.title, p.url, p.published_at, p.kind,
              s.day, s.views, s.likes, s.comments, s.favorites, s.shares, s.extra
       FROM posts p
       JOIN post_stats s ON s.platform = p.platform AND s.account_id = p.account_id AND s.post_id = p.post_id
       ${where}
       ORDER BY p.platform, p.account_id, s.day, s.views DESC`
    )
    .all(...params);
  return rows.map((r) => ({ ...r, interactions: interactions(r), rate: interactionRate(r) }));
}

/** 每日汇总 */
export function exportDaily({ days = 30, from = null, to = null, platform = null, account = null } = {}) {
  const { from: f, to: t } = normRange({ days, from, to });
  const params = [f, t];
  let where = 'WHERE day BETWEEN ? AND ?';
  if (platform) { where += ' AND platform = ?'; params.push(platform); }
  if (account) { where += ' AND account_id = ?'; params.push(account); }
  return db
    .prepare(`SELECT day, platform, account_id, total_views, post_count, collected_at FROM account_daily ${where} ORDER BY platform, account_id, day`)
    .all(...params);
}

/** 粉丝快照 */
export function exportFollowers({ days = 30, from = null, to = null, platform = null, account = null } = {}) {
  const { from: f, to: t } = normRange({ days, from, to });
  const params = [f, t];
  let where = 'WHERE day BETWEEN ? AND ?';
  if (platform) { where += ' AND platform = ?'; params.push(platform); }
  if (account) { where += ' AND account_id = ?'; params.push(account); }
  return db
    .prepare(`SELECT day, platform, account_id, total, gain, loss, source FROM followers ${where} ORDER BY platform, account_id, day`)
    .all(...params);
}
