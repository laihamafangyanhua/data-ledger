// 指标口径 —— 全系统唯一真相
// 铁律：
//   1. 这里只做纯计算，不碰数据库、不发请求、不读配置
//   2. 算不出来一律返回 null，由调用方渲染成 "–"，绝不用 0 冒充
//   3. 所有除法的分母为 0 或 null 时返回 null
//
// 字段语义（各平台差异已在采集层消化，这里只见统一字段）：
//   views     播放 / 阅读
//   likes     赞
//   comments  评
//   favorites 藏 / 在看
//   shares    转（公众号永远为 null）

/** 互动量：只累加非 null 的项。全为 null 时返回 null，不是 0 */
export function interactions(m) {
  if (!m) return null;
  const parts = [m.likes, m.comments, m.favorites, m.shares];
  const valid = parts.filter((v) => v != null);
  if (!valid.length) return null;
  return valid.reduce((s, v) => s + v, 0);
}

/** 互动率 = 互动量 / 播放。播放为 null 或 0 时返回 null */
export function interactionRate(m) {
  const inter = interactions(m);
  if (inter == null || !m || !m.views) return null;
  return inter / m.views;
}

/** 平台占比：某平台播放 / 全平台播放。分母不含 null */
export function platformShare(platformViews, allViews) {
  if (platformViews == null || allViews == null || !allViews) return null;
  return platformViews / allViews;
}

/**
 * 日增：今日累计 - 昨日累计。
 * 任一侧为 null 返回 null（首次采集当天不硬算）。
 */
export function dayGain(today, yesterday) {
  if (today == null || yesterday == null) return null;
  return today - yesterday;
}

/**
 * 同期对比：本期发布第 N 天 vs 上期发布第 N 天。
 * 两边都要有数据，否则 null。
 */
export function sameAgeRatio(curViews, prevViews) {
  if (curViews == null || prevViews == null || !prevViews) return null;
  return curViews / prevViews;
}

/** 涨粉：今日总数 - 昨日总数。平台直接给 gain 时优先用平台的 */
export function followerGain(today, yesterday, platformGain = null) {
  if (platformGain != null) return platformGain;
  if (today == null || yesterday == null) return null;
  return today - yesterday;
}

/** 周环比：本周 vs 上周。上周为 null 或 0 时返回 null */
export function weekOverWeek(thisWeek, lastWeek) {
  if (thisWeek == null || lastWeek == null || !lastWeek) return null;
  return (thisWeek - lastWeek) / lastWeek;
}

/**
 * 异常判定：当日日增偏离近 7 日均值超过阈值倍数。
 * 只给信号，不下结论。样本不足 3 天不判。
 * @returns null | { direction: 'high'|'low', ratio: number }
 */
export function anomaly(dailyGains, { threshold = 3, minSamples = 3 } = {}) {
  const valid = (dailyGains || []).filter((v) => v != null);
  if (valid.length < minSamples) return null;
  const today = valid[valid.length - 1];
  const history = valid.slice(0, -1);
  if (!history.length) return null;
  const avg = history.reduce((s, v) => s + v, 0) / history.length;
  if (!avg) return null;
  const ratio = today / avg;
  if (ratio >= threshold) return { direction: 'high', ratio };
  if (ratio <= 1 / threshold) return { direction: 'low', ratio };
  return null;
}

// ------------------------------------------------------------ 汇总

/**
 * 汇总一组统计行（同一天、多平台）。
 * rows: [{ platform, views, likes, comments, favorites, shares }]
 * 只累加有值的；某指标全为 null 时该指标为 null。
 */
export function summarize(rows) {
  const sumOf = (key) => {
    const valid = rows.map((r) => r[key]).filter((v) => v != null);
    return valid.length ? valid.reduce((s, v) => s + v, 0) : null;
  };
  const views = sumOf('views');
  const likes = sumOf('likes');
  const comments = sumOf('comments');
  const favorites = sumOf('favorites');
  const shares = sumOf('shares');
  const inter = interactions({ likes, comments, favorites, shares });
  return {
    views,
    likes,
    comments,
    favorites,
    shares,
    interactions: inter,
    rate: views && inter != null ? inter / views : null,
  };
}

/** 各平台占比，返回 [{ platform, views, share }]，share 为 null 表示无法计算 */
export function sharesByPlatform(rows) {
  const total = rows.map((r) => r.views).filter((v) => v != null).reduce((s, v) => s + v, 0) || null;
  return rows.map((r) => ({
    platform: r.platform,
    views: r.views ?? null,
    share: r.views != null ? platformShare(r.views, total) : null,
  }));
}

// ------------------------------------------------------------ 格式化
// 只做显示转换，不参与计算。放在这里是为了让前端不做任何算数。

/** 12345 → "12,345"；nul/undefined → "–" */
export function fmtNum(n) {
  if (n == null || Number.isNaN(n)) return '–';
  return Math.round(n).toLocaleString('en-US');
}

/** 0.1234 → "12.3%"；null → "–" */
export function fmtPct(ratio, digits = 1) {
  if (ratio == null || Number.isNaN(ratio)) return '–';
  return (ratio * 100).toFixed(digits) + '%';
}

/** 1.5 → "1.5x"；0.6 → "60%"（不足 1 倍时用百分比，读起来更直观） */
export function fmtRatio(ratio, digits = 1) {
  if (ratio == null || Number.isNaN(ratio)) return '–';
  if (ratio >= 1) return ratio.toFixed(digits) + 'x';
  return (ratio * 100).toFixed(0) + '%';
}
