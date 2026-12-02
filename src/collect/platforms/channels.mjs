// 微信视频号 —— 作品数据 + 关注者数
//
// ⚠️ 实验性（experimental: true）：与前端框架（wujie 微前端 + Vue2）耦合。
//
// 2026-12-01 平台改版后的实测结构（旧版滚动加载写法已失效）：
//   - 顶页 /platform 改成 light DOM 渲染（shadow 里只剩样式/模板），
//     未登录会跳 /login.html 营销页（营销正文也含"内容管理/互动管理"，
//     所以登录判据必须锚 URL + 顶页专属词，不能只认关键词）。
//   - 作品列表 /platform/post/list 直接深链会被弹回顶页，必须从顶页
//     SPA 点击「内容管理 → 视频」进入；列表内容仍在 wujie-app 的 shadowRoot 里。
//   - 列表是**分页**（每页 20 条 + "下一页"锚点），不是无限滚动；
//     末页"下一页"消失。页签「视频 (N)」给总数，做交叉校验。
//     注意 shadow 里还有一套**隐藏合集表**的分页，它的"下一页"永远在，
//     取分页必须按可见性（getClientRects）过滤，否则末页永远判"还有下一页"。
//   - 卡片 DIV.post-feed-item 挂 Vue2 实例 __vue__，_data.post 里是原始整数
//     （readCount 46511 而不是页面上的"4.7万"），还有平台稳定 ID objectId。
//
// 采集失败时明确报错，不做任何猜测。这个平台采不到就是采不到，
// 不许用别的平台的数糊弄。

import { EmptyResult, ValidationError } from '../validate.mjs';
import { parseCount } from '../parse.mjs';

const HOME_URL = 'https://channels.weixin.qq.com/platform';

/** 顶页 SPA 导航：内容管理 → 视频。深链 post/list 会被弹回顶页（实测）。 */
export const NAV_CLICK = `(() => {
  const pops = [...document.querySelectorAll('.finder-ui-desktop-menu__popup_menu')];
  for (const p of pops) {
    const leaf = [...p.querySelectorAll('*')].find(e => e.children.length === 0 && (e.innerText || '').trim() === '视频');
    if (leaf) { leaf.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })); return true; }
  }
  return false;
})()`;

/** 点"下一页"。shadow 里有两套分页：作品列表（可见）+ 合集表（隐藏，
 *  它的"下一页"永远不消失）。只认可见分页（getClientRects 非空），2026-12-01 实测。 */
export const NEXT_CLICK = `(() => {
  const host = document.querySelector('wujie-app');
  const root = host && host.shadowRoot;
  if (!root) return false;
  const pag = [...root.querySelectorAll('.weui-desktop-pagination')].find(e => e.getClientRects().length > 0);
  if (!pag) return false;
  const next = [...pag.querySelectorAll('a')].find(e => (e.innerText || '').trim() === '下一页');
  if (!next || /disabled/.test(String(next.className))) return false;
  next.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
  return true;
})()`;

/**
 * 读当前页：shadow 里每张卡片的 Vue _data.post 取最小字段集回 Node 侧校验。
 * 不在页内做口径判断（纯函数 mapFeed 在 Node 侧，便于单测钉死）。
 */
export const READ_PAGE = `(() => {
  const host = document.querySelector('wujie-app');
  const root = host && host.shadowRoot;
  if (!root) return null;
  const cards = [...root.querySelectorAll('.post-feed-item')];
  if (!cards.length) {
    const t = root.textContent || '';
    if (/暂无视频|还没有发布|暂无内容/.test(t)) return { items: [], empty: true, next: false, total: 0, signature: '' };
    return null;
  }
  const items = [];
  const text = (x) => (typeof x === 'string' ? x.trim() : '');
  for (const el of cards) {
    const v = el.__vue__;
    const p = v && ((v._data && v._data.post) || (v.$props && v.$props.post));
    if (!p) return { error: '视频号卡片读不到 Vue 数据（页面结构已改版）' };
    const id = String(p.objectId || p.exportId || '');
    if (!id) return { error: '视频号作品 ID 读不到（objectId/exportId 缺失）' };
    // 标题（2026-12-02 修）：视频号的标题有多个来源，desc.title 经常是空串，
    // 真正的文案在 desc.description / p.description 里；都没有再从卡片文字里挑第一行。
    // 以前只读 desc.title，空了就拿 objectId（export/...）当标题，界面上全是英文乱码。
    const desc = p.desc || {};
    const lines = String(el.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean);
    const domTitle = lines.find((s) =>
      !/^\\d{4}[-/.年]/.test(s) &&
      !/^[\\d.,]+\\s*(万|w|W)?$/.test(s) &&
      !/^(刚刚|\\d+\\s*(分钟|小时|天)前)$/.test(s) &&
      !/^(播放|阅读|赞|评论|转发|收藏|推荐|置顶|已发表|审核)/.test(s)
    ) || '';
    const title =
      text(desc.title) || text(desc.description) || text(p.title) ||
      text(p.description) || text(p.caption) || domTitle;
    items.push({
      id,
      title,
      create: p.createTime,
      read: p.readCount, like: p.likeCount, comment: p.commentCount,
      fwd: p.forwardCount, fav: p.favCount,
    });
  }
  const pag = [...root.querySelectorAll('.weui-desktop-pagination')].find(e => e.getClientRects().length > 0);
  const nextEl = pag && [...pag.querySelectorAll('a')].find(e => (e.innerText || '').trim() === '下一页');
  const next = !!nextEl && !/disabled/.test(String(nextEl.className));
  const bodyText = (root.querySelector('.app-body') || root).innerText || '';
  const m = bodyText.match(/视频\\s*\\(([0-9]+)\\)/);
  return {
    items,
    next,
    total: m ? Number(m[1]) : null,
    signature: items.map((r) => r.id).join('~'),
  };
})()`;

/** 在页面上判断"登没登上"：'ok' | 'need_login' | ''（还没渲染出来）。
 *  未登录跳 /login.html 营销页，营销正文含"内容管理/互动管理"但没有"视频号ID/关注者"；
 *  已登录顶页的导航词藏在隐藏菜单里（innerText 读不到），专属词是"视频号ID + 关注者"
 *  （2026-12-01 双 profile 实测）。所以先锚 URL，再要求两个专属词同时出现。 */
export const LOGIN_STATE = `(() => {
  if (/login\\.html|\\/login(\\?|$)/.test(location.href)) return 'need_login';
  const t = document.body.innerText || '';
  if (/扫码登录|请使用微信扫码|登录后查看|微信扫码登录/.test(t)) return 'need_login';
  if (/视频号ID/.test(t) && /关注者/.test(t)) return 'ok';
  return '';
})()`;

/** 页签「视频 (N)」总数。读不到返回 null（完整性校验会据此抛错）。 */
export function parseTabTotal(text) {
  const m = String(text || '').match(/视频\s*\(([0-9]+)\)/);
  return m ? Number(m[1]) : null;
}

/**
 * 单条作品 → 入库结构。纯函数。
 * 指标 null = 平台没给，绝不填 0；全 null / 非法 → 报错整批不保存。
 */
export function mapFeed(r, now = Date.now()) {
  if (!r || typeof r !== 'object' || !r.id) return { error: '视频号作品数据格式已变化（缺 ID）' };
  const create = Number(r.create);
  if (Number.isFinite(create) && create * 1000 > now) return { skip: true };
  const metric = (x) => {
    if (x == null) return null;
    if (typeof x === 'number') return x;
    if (typeof x === 'string' && /^\d+$/.test(x)) return Number(x);
    return NaN;
  };
  const m = {
    views: metric(r.read),
    likes: metric(r.like),
    comments: metric(r.comment),
    favorites: metric(r.fav),
    shares: metric(r.fwd),
  };
  const vals = Object.values(m);
  if (vals.every((x) => x == null)) return { error: `视频号作品"${String(r.title).slice(0, 20)}"一个指标都没读到` };
  if (vals.some((x) => x != null && (!Number.isSafeInteger(x) || x < 0))) {
    return { error: '视频号作品统计数据格式已变化' };
  }
  return {
    post: {
      postId: String(r.id),
      // 标题为空就留空，界面显示「无标题」。
      // 绝不能退回 objectId —— 那是 export/... 这样的内部 ID，不是给人看的标题。
      title: String(r.title || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      // 视频号没有公开的单条作品链接（只能在微信里看），留空
      url: '',
      publishedAt: Number.isFinite(create) && create > 0 ? new Date(create * 1000).toISOString() : null,
      kind: 'video',
      ...m,
      extra: {},
    },
  };
}

/**
 * 完整性判定（纯函数）：
 *   - 还有"下一页" → continue
 *   - 没有"下一页"且 去重条数 === 页签总数 → complete
 *   - 没有"下一页"但对不上（或读不到总数） → fail（抛错不保存）
 */
export function completion({ next, unique, total }) {
  if (next) return 'continue';
  if (total != null && unique === total) return 'complete';
  return 'fail';
}

export default {
  id: 'channels',
  name: '视频号',
  kind: 'video',
  experimental: true,   // 界面会据此显示"实验性"标签
  loginUrl: 'https://channels.weixin.qq.com/',
  homeUrl: HOME_URL,

  /**
   * 查登录态。传 { tab } 就只读那个页面（扫码登录期间用），不另开页面。
   * 改版后顶页是 light DOM，直接读 body 文字 + URL。
   */
  async checkLogin(browser, { tab = null } = {}) {
    const own = tab == null;
    const t = own ? await browser.open(HOME_URL, { wait: 6000 }) : tab;
    try {
      const state = own
        ? await browser.waitFor(t, LOGIN_STATE, { timeout: 20000 })
        : await browser.eval(t, LOGIN_STATE).catch(() => 'tab_gone');
      if (state === 'ok') return { ok: true };
      if (state === 'need_login') return { ok: false, reason: '未登录' };
      if (state === 'tab_gone') return { ok: false, reason: 'tab_gone' };
      return { ok: false, reason: '页面没加载出来' };
    } finally {
      if (own) await browser.close(t);
    }
  },

  /**
   * 列作品：顶页 SPA 进列表 → shadow 卡片 Vue 数据 → 点"下一页"翻满，
   * 末页按钮消失且条数 === 页签总数才认完整。
   */
  async listPosts(browser) {
    const tab = await browser.open(HOME_URL, { wait: 6000 });
    try {
      const state = await browser.waitFor(tab, LOGIN_STATE, { timeout: 20000 });
      if (state === 'need_login') throw new Error('视频号未登录');
      if (state !== 'ok') throw new EmptyResult('视频号顶页没渲染出来', { reason: 'not_loaded' });
      const nav = await browser.eval(tab, NAV_CLICK);
      if (!nav) throw new EmptyResult('视频号导航未识别（内容管理→视频）', { reason: 'not_loaded' });

      const readOnce = async () => {
        for (let i = 0; i < 20; i++) {
          const p = await browser.eval(tab, READ_PAGE).catch((e) => ({ error: e.message }));
          if (p && (p.error || p.empty || (p.items && p.items.length))) return p;
          await browser.sleep(800);
        }
        return null;
      };

      const seen = new Map();
      let complete = false;
      let page = await readOnce();
      for (let round = 0; round < 100; round++) {
        if (!page) throw new EmptyResult('视频号列表没渲染出来', { reason: 'not_loaded' });
        if (page.error) throw new ValidationError(page.error);
        if (page.empty) throw new EmptyResult('视频号账号里没有作品', { reason: 'no_content' });
        for (const r of page.items) seen.set(r.id, r);

        const outcome = completion({ next: page.next, unique: seen.size, total: page.total });
        if (outcome === 'complete') { complete = true; break; }
        if (outcome === 'fail') {
          throw new EmptyResult(
            `视频号列表条数对不上（读到 ${seen.size}，页签总数 ${page.total}），本次不保存`,
            { reason: 'not_loaded' }
          );
        }
        const before = page.signature;
        const clicked = await browser.eval(tab, NEXT_CLICK);
        if (!clicked) {
          throw new EmptyResult('视频号"下一页"点不动且未确认完整', { reason: 'not_loaded' });
        }
        page = null;
        for (let i = 0; i < 20; i++) {
          await browser.sleep(800);
          const p = await browser.eval(tab, READ_PAGE).catch((e) => ({ error: e.message }));
          if (p && (p.error || p.empty || (p.items && p.items.length && p.signature !== before))) { page = p; break; }
        }
        if (!page) {
          throw new EmptyResult(`视频号翻页后没有新内容（已读 ${seen.size} 条），本次不保存`, { reason: 'not_loaded' });
        }
      }
      if (!complete) throw new EmptyResult('视频号翻满 100 页仍没到底，本次不保存半截', { reason: 'not_loaded' });

      const posts = [];
      for (const r of seen.values()) {
        const mapped = mapFeed(r);
        if (mapped.error) throw new ValidationError(mapped.error);
        if (!mapped.skip) posts.push(mapped.post);
      }
      if (!posts.length) throw new EmptyResult('视频号账号里没有作品', { reason: 'no_content' });
      return posts;
    } finally {
      await browser.close(tab);
    }
  },

  /**
   * 关注者数。改版后顶页 light DOM 直接给精确数（"关注者2662"），
   * 不再依赖慢且会深链弹回的粉丝页。视频号后台不提供粉丝历史趋势，靠每天快照自己攒。
   */
  async getFollowers(browser) {
    const tab = await browser.open(HOME_URL, { wait: 6000 });
    try {
      let total = null;
      for (let i = 0; i < 15; i++) {
        const text = await browser.eval(tab, `document.body.innerText || ''`).catch(() => '');
        const m = text.match(/关注者\s*([\d,.万]+)/);
        if (m) { total = parseCount(m[1]); if (total != null) break; }
        await browser.sleep(1500);
      }
      // 失败必须抛错，不能返回 0 —— 0 是合法粉丝数（新账号）
      if (total == null) throw new Error('视频号粉丝数没读到（顶页结构可能已改版），本次不保存粉丝数');
      return { total, history: [] };
    } finally {
      await browser.close(tab);
    }
  },
};