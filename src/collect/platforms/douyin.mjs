// 抖音创作者中心 —— 作品数据 + 粉丝数
//
// 技术手段：在页面里调平台自己的列表接口 work_list（带登录 cookie，不碰密码）。
// 为什么不用 DOM：2026-12-01 实测抖音改版后卡片类名换了（video-card-info 没了）、
// 分页控件没了改无限滚动，旧选择器读 0 张卡片 → 报"页面内容没加载出来"。
// 接口响应自带 has_more / max_cursor / total：has_more=false 是服务端明确的终点
// （与页面自己的"没有更多作品"结束标记一致），比 DOM 滚动判据少一层猜测。
// 注意 total 口径：实测 total=65 是全审核状态计数，而在架列表链 47 条就
// has_more=false（平台 UI 自己也在 47 条显示"没有更多作品"；status=1/4 各仅 1 条、
// 合集均 0 个作品，凑不出 65）。所以 total 只做上限 sanity，不做等值判据。
// 接口数据与原来 fiber 里的 statistics 同源（fiber 就是这份响应渲染出来的），
// 指标仍是原始整数，不是页面上的"1.2万"。
//
// 风险提示：接口路径 / 参数若再改，这里显式抛错（不会静默少采），届时改 buildListUrl。

import { EmptyResult, ValidationError } from '../validate.mjs';

const MANAGE_URL = 'https://creator.douyin.com/creator-micro/content/manage';
const HOME_URL = 'https://creator.douyin.com/creator-micro/home';

const LIST_API = '/janus/douyin/creator/pc/work_list';
const PAGE_SIZE = 40;   // 实测传 count=70 也只回 40，服务端单页上限
const MAX_PAGES = 30;   // 1200 条保险上限；翻满仍没到底 = 抛错，不存半截

/** 列表接口 URL。status=0 与页面自身请求一致（含私密作品，实测私密在列）。 */
export function buildListUrl(cursor = 0, count = PAGE_SIZE) {
  const p = new URLSearchParams({
    scene: 'star_atlas',
    device_platform: 'android',
    status: '0',
    count: String(count),
    max_cursor: String(cursor),
  });
  return `${LIST_API}?${p.toString()}`;
}

/** 页内执行：带登录态拉一页。失败返回 null（绝不能返回空数组冒充"没作品"）。 */
export const fetchPageExpr = (url) => `fetch(${JSON.stringify(url)}, { credentials: 'include' })
  .then((r) => r.json())
  .then((j) => ({
    status_code: j.status_code,
    has_more: j.has_more,
    max_cursor: j.max_cursor,
    total: j.total,
    items: j.aweme_list || j.items || null,
  }))
  .catch(() => null)`;

/**
 * 单条作品 → 入库结构。纯函数，便于单测钉死口径。
 * 返回 { post } / { skip: true }（审核中、定时未发布）/ { error }。
 * 每个指标单独判：null 就是"平台没给"，绝不能填 0；私密作品平台给全 0，那是真实值。
 */
export function mapApiItem(v, now = Date.now()) {
  if (!v || typeof v !== 'object') return { error: '抖音作品数据格式已变化（空对象）' };
  const id = String(v.aweme_id || '');
  if (!/^\d+$/.test(id)) return { error: '抖音作品数据格式已变化（aweme_id 读不到）' };

  const published = Number(v.publish_time || v.create_time);
  if (v.status && v.status.in_reviewing) return { skip: true };
  if (Number.isFinite(published) && published * 1000 > now) return { skip: true };

  const stat = v.statistics;
  if (!stat || typeof stat !== 'object') return { error: '抖音作品统计数据未读到' };
  const metric = (k) => {
    const x = stat[k];
    if (x == null) return null;
    if (typeof x === 'number') return x;
    if (typeof x === 'string' && /^\d+$/.test(x)) return Number(x);
    return NaN;
  };
  const m = {
    views: metric('play_count'),
    likes: metric('digg_count'),
    comments: metric('comment_count'),
    favorites: metric('collect_count'),
    shares: metric('share_count'),
  };
  const vals = Object.values(m);
  if (vals.every((x) => x == null)) return { error: '抖音作品统计全为空' };
  if (vals.some((x) => x != null && (!Number.isSafeInteger(x) || x < 0))) {
    return { error: '抖音作品统计数据格式已变化' };
  }

  return {
    post: {
      postId: id,
      title: String(v.item_title || v.desc || id),
      url: 'https://www.douyin.com/video/' + id,
      publishedAt: Number.isFinite(published) && published > 0
        ? new Date(published * 1000).toISOString()
        : null,
      kind: Array.isArray(v.image_list) && v.image_list.length ? 'image' : 'video',
      ...m,
      extra: {},
    },
  };
}

/**
 * 把翻到的各页组装成完整列表。完整性判据（缺一不可）：
 *   1. 每页 status_code === 0 且 items 是数组
 *   2. 末页 has_more === false（服务端明确终点，与页面"没有更多作品"标记同口径）
 *   3. 翻页 cursor 严格前进、无重复作品（listPosts 里判停滞，这里判重复）
 * total 是全审核状态计数（实测 65 ≠ 在架链 47），只做上限 sanity：读到比 total 还多必有问题。
 * 任何一条不满足 → 抛错，整批不保存。
 */
export function assemblePages(pages) {
  if (!pages.length) throw new EmptyResult('抖音列表接口一页都没读到', { reason: 'not_loaded' });
  const seen = new Set();
  const posts = [];
  for (const p of pages) {
    if (!p || p.status_code !== 0) {
      throw new ValidationError(`抖音列表接口 status_code 异常（${p && p.status_code}）`);
    }
    if (!Array.isArray(p.items)) throw new ValidationError('抖音列表接口 items 字段缺失');
    for (const v of p.items) {
      const r = mapApiItem(v);
      if (r.error) throw new ValidationError(r.error);
      const id = String((v && v.aweme_id) || '');
      if (seen.has(id)) throw new ValidationError('抖音列表翻页出现重复作品（cursor 失效）');
      seen.add(id);
      if (!r.skip) posts.push(r.post);
    }
  }
  const last = pages[pages.length - 1];
  if (last.has_more !== false) {
    throw new EmptyResult('抖音列表未确认完整（has_more 仍为 true）', { reason: 'not_loaded' });
  }
  if (typeof last.total === 'number' && seen.size > last.total) {
    throw new EmptyResult(
      `抖音列表条数超过平台总数（读到 ${seen.size}，total ${last.total}），口径异常，本次不保存`,
      { reason: 'not_loaded' }
    );
  }
  return posts;
}

/** 在页面上判断"登没登上"：'ok' | 'need_login' | ''（还没渲染出来）。只读 location / 文字，不点任何东西
 *  未登录时 manage 页不跳 URL：先渲染营销顶页（正文含"创作者中心/发布视频"等词），
 *  约 0.6~1.2s 后登录浮层才挂载（2026-12-01 逐 300ms 实测）。
 *  所以营销页专属词必须先判 need_login，否则骨架期会被误判成已登录。 */
export const LOGIN_STATE = `(() => {
  const t = document.body.innerText || '';
  if (/扫码登录|手机号登录|验证码登录|请先登录|我是创作者|我是MCN机构|一站式创作与服务平台/.test(t)) return 'need_login';
  if (/\\/login|passport/.test(location.href)) return 'need_login';
  if (/数据总览|作品管理|创作者中心|发布视频/.test(t)) return 'ok';
  return '';
})()`;

export default {
  id: 'douyin',
  name: '抖音',
  kind: 'video',
  loginUrl: 'https://creator.douyin.com/',
  homeUrl: MANAGE_URL,

  /**
   * 查登录态：创作者中心没登录会跳到登录页。
   * 传 { tab } 就只读那个页面（扫码登录期间用），不另开页面 —— 不去打扰正在扫的码。
   */
  async checkLogin(browser, { tab = null } = {}) {
    const own = tab == null;
    const t = own ? await browser.open(HOME_URL, { wait: 3000 }) : tab;
    try {
      const state = own
        ? await browser.waitFor(t, LOGIN_STATE, { timeout: 15000 })
        : await browser.eval(t, LOGIN_STATE).catch(() => 'tab_gone');
      if (state === 'ok') {
        // 营销顶页/骨架屏会短暂命中 ok 词（实测窗口约 0.6~1.2s），登录浮层挂载后就变 need_login。
        // 真登录态不会变，所以等 1.5s 复核一次再认。扫码轮询走 okStreak 两轮，不需要这里复核。
        if (own) {
          await browser.sleep(1500);
          const again = await browser.eval(t, LOGIN_STATE).catch(() => null);
          if (again !== 'ok') {
            return { ok: false, reason: again === 'need_login' ? '未登录' : '页面没加载出来' };
          }
        }
        return { ok: true };
      }
      if (state === 'need_login') return { ok: false, reason: '未登录' };
      if (state === 'tab_gone') return { ok: false, reason: 'tab_gone' };
      return { ok: false, reason: '页面没加载出来' };
    } finally {
      if (own) await browser.close(t);
    }
  },

  /** 列全部作品：页内接口按 max_cursor 翻页，has_more=false 确认终点后才返回 */
  async listPosts(browser) {
    const tab = await browser.open(MANAGE_URL, { wait: 5000 });
    try {
      const pages = [];
      let cursor = 0;
      for (let i = 0; i < MAX_PAGES; i++) {
        const page = await browser.eval(tab, fetchPageExpr(buildListUrl(cursor)));
        if (!page) {
          throw new EmptyResult('抖音列表接口没响应（登录失效或接口已变化）', { reason: 'not_loaded' });
        }
        pages.push(page);
        if (page.has_more === false) break;
        const next = Number(page.max_cursor);
        if (!Array.isArray(page.items) || !page.items.length || !Number.isFinite(next) || next === cursor) {
          throw new EmptyResult('抖音列表翻页停滞（has_more 为 true 但没有新数据）', { reason: 'not_loaded' });
        }
        cursor = next;
      }
      if (pages[pages.length - 1].has_more !== false) {
        throw new EmptyResult(`抖音翻满 ${MAX_PAGES} 页仍没到底，本次不保存半截`, { reason: 'not_loaded' });
      }
      const posts = assemblePages(pages);
      if (!posts.length) throw new EmptyResult('抖音账号里没有作品', { reason: 'no_content' });
      return posts;
    } finally {
      await browser.close(tab);
    }
  },

  /**
   * 粉丝数。
   * 走后台自己的接口 /web/api/media/user/info/，比读页面文字准（页面是"1.2万"）。
   */
  async getFollowers(browser) {
    const tab = await browser.open(HOME_URL, { wait: 4000 });
    try {
      // 失败必须返回 null，不能返回 0 —— 0 是合法粉丝数（新账号），
      // 接口挂了也返回 0 的话，校验器分不清，会把真实粉丝数覆盖成 0。
      const total = await browser.waitFor(
        tab,
        `fetch('/web/api/media/user/info/', { credentials: 'include' })
           .then((r) => r.json())
           .then((j) => (j && j.user && typeof j.user.follower_count === 'number' ? j.user.follower_count : null))
           .catch(() => null)`,
        { timeout: 15000 }
      );
      if (total == null) throw new Error('抖音粉丝数没读到（接口失败或字段缺失），本次不保存粉丝数');
      // 抖音后台不提供粉丝历史趋势，只能靠每天快照自己攒
      return { total, history: [] };
    } finally {
      await browser.close(tab);
    }
  },
};