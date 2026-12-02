// 小红书创作服务平台 —— 笔记数据 + 粉丝数
//
// 技术手段：读 .note-card 卡片，按 .note-card__stat 的顺序取数字。
//
// ⚠️ 这是四个平台里唯一"会静默写错数"的一个。原因见 src/collect/calibrate.mjs 顶部注释：
//    数字靠位置取，平台换图标顺序就全错，且不报错。
//    所以这个适配器上线前必须先用 calibrate.mjs 建人工基线。
//
// 参考实现：mdldm-maitian-main/src/account-xhs.mjs（65 行）

import { EmptyResult } from '../validate.mjs';
import { paginate } from '../paginate.mjs';
import { parseCount, parseTime } from '../parse.mjs';

const MANAGE_URL = 'https://creator.xiaohongshu.com/new/note-manager';
const FANS_URL = 'https://creator.xiaohongshu.com/statistics/fans-data';

// 下一页按钮：小红书的按钮不是标准 <button>，按文字和 class 一起找
const NEXT_BTN = `([...document.querySelectorAll('button,[role="button"],a')].find((e) => {
  const r = e.getBoundingClientRect();
  const label = e.getAttribute('aria-label') || e.getAttribute('title') || e.innerText || '';
  return r.width > 0 && r.height > 0
    && (/下一页|next page/i.test(label) || /btn-next|pagination-next|next-page/.test(String(e.className)));
}))`;

const READ_PAGE = `(() => {
  const text = document.body.innerText || '';
  const cards = [...document.querySelectorAll('.note-card')];

  if (/\\/login(?:[/?#]|$)/.test(location.href)) return { error: '小红书未登录' };
  if (!cards.length) {
    if (/扫码登录|手机号登录|验证码登录/.test(text)) return { error: '小红书未登录' };
    if (/暂无笔记|还没有发布|暂无内容|暂无数据/.test(text)) {
      return { items: [], empty: true, done: true };
    }
    return null;   // 还在渲染
  }

  const next = ${NEXT_BTN};
  const totalMatch = text.match(/共\\s*(\\d+)\\s*(?:条|篇)|全部\\s*(\\d+)/);

  return {
    items: cards.map((c) => {
      let id = '';
      try {
        id = JSON.parse(c.getAttribute('data-impression')).noteTarget.value.noteId;
      } catch { /* 读不到 ID 留给外层判错 */ }

      const t = c.innerText || '';
      return {
        id,
        title: ((c.querySelector('.note-card__title') || {}).innerText || '').trim(),
        // 审核中/草稿/已删除的笔记指标不完整，跳过
        unpublished: /审核中|审核未通过|定时发布|笔记未通过|未发布|草稿|已删除/.test(t),
        time: (t.match(/\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}/) || [])[0] || '',
        stats: [...c.querySelectorAll('.note-card__stat')].map((e) => e.innerText.trim()),
      };
    }),
    signature: cards.map((c) => {
      try { return JSON.parse(c.getAttribute('data-impression')).noteTarget.value.noteId; }
      catch { return '?'; }
    }).join('|'),
    next: !!next,
    done: !next || next.disabled || next.getAttribute('aria-disabled') === 'true'
          || /disabled/.test(String(next.className))
          || /没有更多了|暂无更多|已全部加载|已经到底|已到底/.test(text),
    total: totalMatch ? Number(totalMatch[1] ?? totalMatch[2]) : null,
  };
})()`;

/** 在页面上判断"登没登上"：'ok' | 'need_login' | ''（还没渲染出来）。只读 location / 文字，不点任何东西 */
export const LOGIN_STATE = `(() => {
  if (/\\/login(?:[/?#]|$)/.test(location.href)) return 'need_login';
  const t = document.body.innerText || '';
  if (/扫码登录|手机号登录|验证码登录/.test(t)) return 'need_login';
  if (document.querySelector('.note-card') || /笔记管理|数据中心|发布笔记/.test(t)) return 'ok';
  return '';
})()`;

export default {
  id: 'xhs',
  name: '小红书',
  kind: 'video',
  loginUrl: 'https://creator.xiaohongshu.com/',
  homeUrl: MANAGE_URL,

  /**
   * 查登录态。传 { tab } 就只读那个页面（扫码登录期间用），不另开页面 —— 不去打扰正在扫的码。
   * 注意：登录页本身可能在 /login，但用户扫码后页面会自己跳到笔记管理页，看 location 就行。
   */
  async checkLogin(browser, { tab = null } = {}) {
    const own = tab == null;
    const t = own ? await browser.open(MANAGE_URL, { wait: 5000 }) : tab;
    try {
      const state = own
        ? await browser.waitFor(t, LOGIN_STATE, { timeout: 15000 })
        : await browser.eval(t, LOGIN_STATE).catch(() => 'tab_gone');
      if (state === 'ok') return { ok: true };
      if (state === 'need_login') return { ok: false, reason: '未登录' };
      if (state === 'tab_gone') return { ok: false, reason: 'tab_gone' };
      return { ok: false, reason: '页面没加载出来' };
    } finally {
      if (own) await browser.close(t);
    }
  },

  async listPosts(browser) {
    const tab = await browser.open(MANAGE_URL, { wait: 6000 });
    try {
      const raw = await paginate({
        browser,
        tab,
        settle: 15000,
        keyOf: (x) => x.id,
        readPage: (b, t) => b.eval(t, READ_PAGE),
        gotoNext: async (b, t) =>
          b.eval(
            t,
            `(() => {
              const next = ${NEXT_BTN};
              if (!next || next.disabled || next.getAttribute('aria-disabled') === 'true') return false;
              next.click();
              return true;
            })()`
          ),
      });

      const posts = [];
      for (const c of raw) {
        if (!c.id || !/^[\w-]+$/.test(c.id)) {
          throw new Error('小红书笔记 ID 没读到，本次不保存');
        }
        if (c.unpublished) continue;
        if (!c.title) {
          throw new Error(`小红书笔记没读到标题（${c.id}）`);
        }
        // 卡片上必须有 5 个指标。少于 5 个说明界面变了，直接报错而不是少读
        if (!Array.isArray(c.stats) || c.stats.length < 5) {
          throw new Error(
            `小红书笔记 ${c.id} 只读到 ${c.stats ? c.stats.length : 0} 个指标（应为 5 个），界面可能已改版`
          );
        }

        // ⚠️ 位置映射：改这里之前先看 calibrate.mjs
        const views = parseCount(c.stats[0]);
        const comments = parseCount(c.stats[1]);
        const likes = parseCount(c.stats[2]);
        const favorites = parseCount(c.stats[3]);
        const shares = parseCount(c.stats[4]);

        if (views == null) {
          throw new Error(`小红书笔记 ${c.id} 的播放数解析失败：${c.stats[0]}`);
        }

        posts.push({
          postId: c.id,
          title: c.title,
          url: `https://www.xiaohongshu.com/explore/${c.id}`,
          publishedAt: parseTime(c.time),
          kind: 'video',
          views,
          likes,
          comments,
          favorites,
          shares,
          extra: { rawStats: c.stats },
        });
      }

      if (!posts.length) {
        throw new EmptyResult('小红书账号里没有已发布笔记', { reason: 'no_content' });
      }
      return posts;
    } finally {
      await browser.close(tab);
    }
  },

  /**
   * 粉丝数 + 30 天历史。
   * 小红书后台自带 30 天涨粉/掉粉明细，顺手补进历史，
   * 这样第一次采集就能看到趋势，不用等攒 30 天。
   */
  async getFollowers(browser) {
    const tab = await browser.open(FANS_URL, { wait: 6000 });
    try {
      const data = await browser.waitFor(
        tab,
        `fetch('/api/galaxy/creator/data/fans/overall_new', { credentials: 'include' })
           .then((r) => r.json())
           .then((j) => {
             const d = j && j.data && j.data.thirty;
             if (!d) return 0;
             const toMap = (arr) => Object.fromEntries((arr || []).map((i) => [i.date, i.count]));
             const rises = toMap(d.rise_fans_list);
             const leaves = toMap(d.leave_fans_list);
             return {
               total: d.fans_count,
               list: (d.fans_list || []).map((i) => ({
                 date: i.date, total: i.count,
                 gain: rises[i.date] ?? null, loss: leaves[i.date] ?? null,
               })),
             };
           })
           .catch(() => 0)`,
        { timeout: 20000 }
      );
      if (!data || data.total == null) throw new Error('小红书粉丝数没读到');

      // 接口日期是毫秒时间戳，转成 YYYY-MM-DD（北京时间）
      const history = (data.list || [])
        .map((x) => {
          const d = new Date(typeof x.date === 'number' ? x.date : NaN);
          if (!Number.isFinite(d.getTime())) return null;
          const bj = new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 10);
          return { day: bj, total: x.total ?? null, gain: x.gain, loss: x.loss };
        })
        .filter(Boolean);

      return { total: data.total, history };
    } finally {
      await browser.close(tab);
    }
  },
};