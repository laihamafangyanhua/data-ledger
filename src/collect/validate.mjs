// 采集结果校验 —— 所有平台的数据进库前必须过这一关
// 设计哲学：宁可整批不写，也不写半截或脏数据。
// 一旦某项不合法，抛错，调用方整批丢弃，保留上次成功数据。

export class ValidationError extends Error {
  constructor(message, { platform, detail } = {}) {
    super(message);
    this.name = 'ValidationError';
    this.platform = platform;
    this.detail = detail;
  }
}

const isPosInt = (v) => Number.isSafeInteger(v) && v >= 0;
const isUrl = (v) => typeof v === 'string' && /^https?:\/\//.test(v);

/**
 * 校验一批作品。
 * 期望结构：[{ postId, title, url, publishedAt, kind, views, likes, comments, favorites, shares, extra }]
 *
 * 规则：
 *   - postId 必填、字符串、批内不重复
 *   - title 必须是字符串；允许为空（视频号确实有读不到标题的作品，界面显示「无标题」），
 *     但不能等于 postId —— 那是 export/... 这类内部 ID，绝不能当标题展示
 *   - url 若给了必须是 http(s)
 *   - publishedAt 若给了必须能解析成合法时间
 *   - 五个指标若给了必须是非负整数（null 允许，表示平台没给）
 */
export function validatePosts(rows, { platform } = {}) {
  if (!Array.isArray(rows)) {
    throw new ValidationError('作品列表格式不对：不是数组', { platform });
  }
  const seen = new Set();
  const METRICS = ['views', 'likes', 'comments', 'favorites', 'shares'];

  for (const [i, r] of rows.entries()) {
    if (!r || typeof r !== 'object') {
      throw new ValidationError(`第 ${i + 1} 条不是对象`, { platform });
    }
    if (typeof r.postId !== 'string' || !r.postId.trim()) {
      throw new ValidationError(`第 ${i + 1} 条缺 postId`, { platform });
    }
    if (seen.has(r.postId)) {
      throw new ValidationError(`作品 ID 重复：${r.postId}`, { platform, detail: r.postId });
    }
    seen.add(r.postId);

    if (typeof r.title !== 'string') {
      throw new ValidationError(`第 ${i + 1} 条（${r.postId}）标题格式不对`, { platform });
    }
    // 空标题允许（视频号抓不到标题时显示「无标题」）。
    // 只拦视频号那种 export/... 内部 ID —— 那是上一版误当标题存进库的脏数据；
    // 抖音等平台有 `desc || id` 的既有兜底，不能一刀切禁掉标题等于 postId。
    if (/^export\//i.test(r.title.trim())) {
      throw new ValidationError(`第 ${i + 1} 条（${r.postId}）标题是内部 ID，不是真标题`, { platform });
    }
    if (r.url != null && r.url !== '' && !isUrl(r.url)) {
      throw new ValidationError(`第 ${i + 1} 条（${r.postId}）链接不是 http(s)`, { platform });
    }
    if (r.publishedAt != null && r.publishedAt !== '') {
      const t = Date.parse(r.publishedAt);
      if (!Number.isFinite(t)) {
        throw new ValidationError(`第 ${i + 1} 条（${r.postId}）发布时间无法解析：${r.publishedAt}`, { platform });
      }
    }
    for (const k of METRICS) {
      const v = r[k];
      if (v != null && !isPosInt(v)) {
        throw new ValidationError(
          `第 ${i + 1} 条（${r.postId}）的 ${k} 不是非负整数：${JSON.stringify(v)}`,
          { platform }
        );
      }
    }
  }
  return rows;
}

/**
 * 校验粉丝数据。
 * 期望结构：{ total, history: [{ day, total?, gain?, loss? }] }
 */
export function validateFollowers(data, { platform } = {}) {
  if (!data || typeof data !== 'object') {
    throw new ValidationError('粉丝数据不是对象', { platform });
  }
  if (!isPosInt(data.total)) {
    throw new ValidationError(`粉丝总数不是非负整数：${JSON.stringify(data.total)}`, { platform });
  }
  const history = data.history ?? [];
  if (!Array.isArray(history)) {
    throw new ValidationError('粉丝历史不是数组', { platform });
  }
  for (const [i, h] of history.entries()) {
    if (!h || typeof h !== 'object') {
      throw new ValidationError(`粉丝历史第 ${i + 1} 条不是对象`, { platform });
    }
    if (typeof h.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(h.day)) {
      throw new ValidationError(`粉丝历史第 ${i + 1} 条日期格式不对：${h.day}`, { platform });
    }
    for (const k of ['total', 'gain', 'loss']) {
      const v = h[k];
      if (v != null && k === 'total' && !isPosInt(v)) {
        throw new ValidationError(`粉丝历史 ${h.day} 的 total 不合法：${JSON.stringify(v)}`, { platform });
      }
      if (v != null && k !== 'total' && !Number.isSafeInteger(v)) {
        throw new ValidationError(`粉丝历史 ${h.day} 的 ${k} 不合法：${JSON.stringify(v)}`, { platform });
      }
    }
  }
  return { total: data.total, history };
}

/**
 * 空列表的判定。
 * 关键：一个账号"真的一条作品都没有"和"没登录/页面没加载出来"看起来都是空数组，
 * 必须区分。采集器必须显式说明是哪种，不许默认返回空数组。
 */
export class EmptyResult extends Error {
  constructor(message, { platform, reason } = {}) {
    super(message);
    this.name = 'EmptyResult';
    this.platform = platform;
    this.reason = reason; // 'no_content' 真空 | 'not_logged_in' 未登录 | 'not_loaded' 没加载出来
  }
}
