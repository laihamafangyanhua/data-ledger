// 平台能力声明层 —— 全系统唯一说明"每个平台到底有什么指标"的地方
//
// 为什么单独一层：
//   四个平台的指标口径根本不一样，用一张表硬套必然错。
//     · 抖音   播放 / 赞 / 评 / 收藏 / 转发 —— 五件套齐全
//     · 小红书 播放 / 赞 / 评 / 收藏 / 转发 —— 五件套齐全
//     · 公众号 阅读 / 赞 / 评 / 在看  —— **没有转发**，平台不提供
//     · 视频号 播放 / 赞 / 评 / 收藏 / 转发
//
//   如果界面统一写"收藏"，公众号那个位置其实是"在看"，含义完全不同；
//   如果统一写"转发"，公众号永远显示 0，看起来像"没人转发"，实际是"平台不给"。
//
// 设计原则：
//   1. 指标可用性由这里声明，采集层和界面都读它，不各写一份
//   2. unavailable 的指标在界面上要**明确隐藏或标注**，不能显示成 0
//   3. 显示名由这里给，公众号的 favorites 叫"在看"，别的地方叫"收藏"

/**
 * 指标定义。
 *
 * key     数据库字段名（统一字段，各平台差异在采集层消化）
 * label   默认显示名
 * short   表格列头用的短名
 * field   该指标在 post_stats 表里的列名
 */
export const METRICS = {
  views: { key: 'views', label: '播放量', short: '播放', field: 'views' },
  likes: { key: 'likes', label: '点赞', short: '赞', field: 'likes' },
  comments: { key: 'comments', label: '评论', short: '评', field: 'comments' },
  favorites: { key: 'favorites', label: '收藏', short: '藏', field: 'favorites' },
  shares: { key: 'shares', label: '转发', short: '转', field: 'shares' },
};

/**
 * 各平台的能力声明。
 *
 * available   这个平台有没有这个指标（false = 平台不提供，恒为 null）
 * labels      覆盖默认显示名（比如公众号的 favorites 是"在看"）
 * extra       平台独有的附加指标（存在 post_stats.extra 的 JSON 里）
 * accent      界面主色（和 CSS 变量对应）
 * note        一句话说明这个平台的数据特点，显示在界面上
 */
export const PLATFORMS = {
  douyin: {
    id: 'douyin',
    name: '抖音',
    kind: 'video',
    viewsLabel: '播放量',
    available: { views: true, likes: true, comments: true, favorites: true, shares: true },
    labels: {},
    extra: [],
    accent: 'douyin',
    note: '五件套齐全，可以横向比互动结构',
  },
  xhs: {
    id: 'xhs',
    name: '小红书',
    kind: 'video',
    viewsLabel: '播放量',
    available: { views: true, likes: true, comments: true, favorites: true, shares: true },
    labels: {},
    extra: [],
    accent: 'xhs',
    note: '五件套齐全，收藏权重通常高于点赞',
  },
  wechat: {
    id: 'wechat',
    name: '公众号',
    kind: 'article',
    // 公众号的主指标叫"阅读"，不叫"播放"
    viewsLabel: '阅读量',
    available: {
      views: true,
      likes: true,
      comments: true,
      favorites: true,   // 字段是 favorites，但业务含义是「在看」
      shares: false,     // 平台不提供转发数，恒 null
    },
    labels: {
      views: '阅读',
      favorites: '在看',  // 这是关键：不能显示成"收藏"
    },
    extra: [],
    accent: 'wechat',
    note: '没有转发数；"在看"相当于其他平台的收藏',
  },
  channels: {
    id: 'channels',
    name: '视频号',
    kind: 'video',
    viewsLabel: '播放量',
    available: {
      views: true,
      likes: true,
      comments: true,
      favorites: true,   // 2026-12-01 改版后 Vue 数据提供 favCount
      shares: true,
    },
    labels: {},
    extra: [],
    accent: 'channels',
    note: '五件套齐全',
  },
};

/** 兜底：接新平台但忘了声明时，用最保守的假设（只保证有播放） */
const FALLBACK = {
  kind: 'video',
  viewsLabel: '播放量',
  available: { views: true, likes: false, comments: false, favorites: false, shares: false },
  labels: {},
  extra: [],
  accent: 'unknown',
  note: '',
};

/** 取平台声明，没有则返回保守兜底 */
export function platformMeta(id) {
  const m = PLATFORMS[id];
  if (!m) return { ...FALLBACK, id, name: id };
  return m;
}

/** 这个平台有没有某个指标 */
export function hasMetric(platformId, key) {
  const m = platformMeta(platformId);
  return m.available?.[key] === true;
}

/**
 * 某个指标的显示名。
 * 公众号的 favorites → "在看"，其他平台 → "收藏"。
 */
export function metricLabel(platformId, key, { short = false } = {}) {
  const m = platformMeta(platformId);
  const override = m.labels?.[key];
  if (override) {
    // 短名只取后两个字以便塞进表头
    return short ? (key === 'favorites' ? '在看' : override) : override;
  }
  const def = METRICS[key];
  if (!def) return key;
  return short ? def.short : def.label;
}

/**
 * 某平台的作品表头。
 *
 * 返回该平台**实际有**的列，公众号不会出现"转"。
 * 界面直接照着渲染，不要自己拼。
 *
 * @returns {{ key: string, label: string, short: string }[]}
 */
export function columnsFor(platformId) {
  const m = platformMeta(platformId);
  const cols = [];
  for (const key of ['views', 'likes', 'comments', 'favorites', 'shares']) {
    if (m.available?.[key]) {
      cols.push({ key, label: metricLabel(platformId, key), short: metricLabel(platformId, key, { short: true }) });
    }
  }
  for (const e of m.extra || []) {
    cols.push({ key: e.key, label: e.label, short: e.short, fromExtra: true });
  }
  return cols;
}

/**
 * 全平台指标矩阵：给"对比表"用。
 *
 * 行是平台，列是全部 5 个统一指标，每个格子说明"这个平台有没有"。
 * 没指标的格子渲染成 – 并置灰，让人一眼看出是"平台不给"而不是"数据是 0"。
 */
export function metricMatrix(platformIds) {
  const keys = ['views', 'likes', 'comments', 'favorites', 'shares'];
  return {
    columns: keys.map((k) => ({ key: k, label: METRICS[k].label })),
    rows: platformIds.map((id) => {
      const m = platformMeta(id);
      return {
        platform: id,
        name: m.name,
        viewsLabel: m.viewsLabel,
        cells: keys.map((k) => ({
          key: k,
          // 这个格子该怎么显示：指标名（公众号的 favorites 显示"在看"）
          label: metricLabel(id, k),
          available: m.available?.[k] === true,
        })),
        extra: (m.extra || []).map((e) => ({ key: e.key, label: e.label })),
        note: m.note,
      };
    }),
  };
}

/** 只返回已声明平台的列表（保持声明顺序，界面渲染顺序稳定） */
export function platformList() {
  return Object.values(PLATFORMS).map((m) => ({
    id: m.id,
    name: m.name,
    kind: m.kind,
    viewsLabel: m.viewsLabel,
    accent: m.accent,
    note: m.note,
    available: m.available,
    extra: m.extra,
    columns: columnsFor(m.id),
  }));
}
