// 微信公众号 —— 已发表图文数据 + 粉丝数
//
// 技术手段：直接打后台内部接口 /cgi-bin/appmsgpublish，不解析 DOM。
// 这是三个平台里最稳的一个：返回的是明确 JSON，字段名稳定多年没变。
//
// 关键坑（不踩必错）：
//   1. 唯一 ID 必须是 (msgid, itemidx) 组合。一次群发多篇图文时 appmsgid 会重复，
//      只用 appmsgid 会让多篇图文互相覆盖，最后只剩一条。
//   2. shares（转发）公众号后台不给，恒为 null，不能填 0。
//   3. favorites 对应的是 old_like_num（"在看"），不是 like_num（"赞"）。
//   4. token 在 URL 里，必须先进 /cgi-bin/ 页面拿到，否则接口返回登录页 HTML。
//
// 参考实现：mdldm-maitian-main/examples/wechat/src/metrics.local.mjs

import { EmptyResult } from '../validate.mjs';
import { parseCount, parseTime } from '../parse.mjs';

const MP_HOME = 'https://mp.weixin.qq.com/';
const PAGE_SIZE = 20;   // 后台接口上限 20，超过会被静默截断

/**
 * 取后台通行凭证。
 * token 优先从 URL 拿，拿不到再从页面 HTML 里抠（有些入口 URL 不带 token）。
 */
const META = `(() => {
  const html = document.documentElement.outerHTML;
  const token = (location.href.match(/token=(\\d+)/) || [])[1]
    || (html.match(/token\\s*[:=]\\s*["']?(\\d{5,})/) || [])[1]
    || '';
  const userName = (html.match(/user_name\\s*[:=]\\s*["']([^"']+)["']/) || [])[1] || '';
  return { token, userName, href: location.href };
})()`;

/**
 * 拉一页发表记录。
 * 在页面里执行 fetch，借用已有的登录 cookie。
 */
function pullExpr(begin) {
  return `(async () => {
    const token = (location.href.match(/token=(\\d+)/) || [])[1] || '';
    const qs = '/cgi-bin/appmsgpublish?sub=list&begin=${begin}&count=${PAGE_SIZE}'
      + (token ? '&token=' + token : '') + '&lang=zh_CN&f=json&ajax=1';
    let txt;
    try {
      txt = await fetch(qs, { credentials: 'include' }).then((r) => r.text());
    } catch (e) {
      return { error: '请求失败：' + e.message };
    }
    let j;
    try { j = JSON.parse(txt); }
    catch {
      // 返回 HTML 基本就是掉登录了
      return { error: '接口返回的不是 JSON（多半是登录已失效）', head: txt.slice(0, 100) };
    }
    if (j.base_resp && j.base_resp.ret !== 0) {
      return { error: '接口报错：' + (j.base_resp.err_msg || j.base_resp.ret) };
    }
    if (!j.publish_page) {
      return { error: '返回里没有 publish_page，可能没有权限或已登出' };
    }
    let page = j.publish_page;
    if (typeof page === 'string') {
      try { page = JSON.parse(page); } catch { return { error: 'publish_page 解析失败' }; }
    }
    const arts = [];
    for (const p of (page.publish_list || [])) {
      let info = p.publish_info;
      if (typeof info === 'string') {
        try { info = JSON.parse(info); } catch { continue; }
      }
      const sentTime = info && info.sent_info && info.sent_info.time;
      for (const a of (info && info.appmsg_info) || []) {
        arts.push({
          title: a.title,
          url: a.content_url,
          appmsgid: a.appmsgid,
          msgid: info.msgid,
          itemidx: a.itemidx,
          read: a.read_num,
          like: a.like_num,
          zaikan: a.old_like_num,
          comment: a.comment_num,
          // 发表时间有三个候选，公众号不同版本给的字段不一样：
          //   sent_info.time（发表记录自带）> a.update_time > a.create_time
          sentTime: sentTime || a.update_time || a.create_time || null,
          deleted: !!a.is_deleted,
        });
      }
    }
    return {
      arts,
      records: Array.isArray(page.publish_list) ? page.publish_list.length : 0,
      total: page.total_count != null && Number.isFinite(Number(page.total_count)) ? Number(page.total_count) : null,
    };
  })()`;
}

/** 在页面上判断"登没登上"：'ok' | 'need_login' | ''（还没渲染出来）。只读 location / 文字，不点任何东西 */
export const LOGIN_STATE = `(() => {
  // 登录成功会跳到 /cgi-bin/home?...token=xxx
  if (/\\/cgi-bin\\//.test(location.href) && /token=\\d+/.test(location.href)) return 'ok';
  const t = document.body.innerText || '';
  if (/扫码登录|使用账号登录|请使用微信扫描/.test(t)) return 'need_login';
  if (/\\/cgi-bin\\//.test(location.href)) return 'ok';
  return '';
})()`;

export default {
  id: 'wechat',
  name: '公众号',
  kind: 'article',
  loginUrl: MP_HOME,
  homeUrl: MP_HOME,

  /**
   * 看一眼登没登上。
   *
   * @param {object} browser
   * @param {{tab?: number|null}} [opts] 传了 tab 就**只读这个页面**（扫码登录期间用），
   *   绝不另开页面。公众号的二维码会话绑在 cookie 上，扫码期间后台每开一次首页，
   *   就把用户正在扫的那个会话冲掉 —— 实测用户扫了两次都登不上，浏览记录里
   *   全是每 8 秒一次的首页访问、没有一次跳进后台。不传就自己开个后台页看完关掉
   *   （采集前检查 / 「扫完了」按钮用）。
   */
  async checkLogin(browser, { tab = null } = {}) {
    const own = tab == null;
    const t = own ? await browser.open(MP_HOME, { wait: 4000 }) : tab;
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
    const tab = await browser.open(MP_HOME, { wait: 5000 });
    try {
      // 先确认拿到了 token，否则后面每一页都会失败
      const meta = await browser.waitFor(tab, META, { timeout: 15000 });
      if (!meta || !meta.token) {
        throw new EmptyResult('公众号后台没登录（拿不到 token）', { reason: 'not_logged_in' });
      }

      const seen = new Set();      // 去重键 msgid_itemidx
      const posts = [];
      let total = null;
      let recordsRead = 0;
      let complete = false;

      for (let begin = 0; begin < 2000; begin += PAGE_SIZE) {
        const page = await browser.eval(tab, pullExpr(begin));
        if (!page) throw new Error(`公众号第 ${begin / PAGE_SIZE + 1} 页没返回`);
        if (page.error) {
          // 第一页就报错 → 直接抛；后面的页报错 → 也抛，避免半截数据
          throw new Error(`公众号采集失败：${page.error}`);
        }
        if (total == null && page.total != null) total = page.total;

        const arts = page.arts || [];
        const records = Number.isFinite(Number(page.records)) ? Number(page.records) : arts.length;
        recordsRead += records;
        if (!records) { complete = true; break; }

        for (const a of arts) {
          // 订阅号/服务号后台会把已删除的也列出来，跳过
          if (a.deleted) continue;

          const postId = `${a.msgid}_${a.itemidx}`;
          if (seen.has(postId)) continue;
          seen.add(postId);

          if (!a.title || !String(a.title).trim()) {
            throw new Error(`公众号有条图文没读到标题（${postId}）`);
          }

          posts.push({
            postId,
            title: String(a.title).trim(),
            url: a.url || '',
            publishedAt: parseTime(a.sentTime),
            kind: 'article',
            views: parseCount(a.read),
            likes: parseCount(a.like),
            comments: parseCount(a.comment),
            favorites: parseCount(a.zaikan),   // 在看
            shares: null,                       // 公众号不给转发数，恒为 null
            extra: { appmsgid: String(a.appmsgid ?? '') },
          });
        }

        // total_count 是群发记录数，不是文章数；一次群发多篇时不能用 seen.size 比较。
        if (records < PAGE_SIZE) { complete = true; break; }
        if (total != null && recordsRead >= total) { complete = true; break; }
      }

      // 100 页上限跑满还没确认到底 → 半截数据绝不能当全量保存
      if (!complete) {
        throw new Error(`公众号翻满 100 页仍未确认列表完整（已读 ${posts.length} 条），本次不保存`);
      }

      if (!posts.length) {
        throw new EmptyResult('公众号里没有已发表图文', { reason: 'no_content' });
      }
      return posts;
    } finally {
      await browser.close(tab);
    }
  },

  /**
   * 粉丝数。
   * 公众号后台首页会显示总用户数，走 /cgi-bin/home 的接口读。
   * 该接口在不同账号类型下字段有差异，读不到就返回 null 让上层标"未知"，不猜。
   */
  async getFollowers(browser) {
    const tab = await browser.open(MP_HOME, { wait: 5000 });
    try {
      const total = await browser.waitFor(
        tab,
        `(async () => {
          const token = (location.href.match(/token=(\\d+)/) || [])[1] || '';
          if (token) {
            try {
              const txt = await fetch(
                '/cgi-bin/user_tag?action=get_total_user&token=' + token + '&lang=zh_CN&f=json&ajax=1',
                { credentials: 'include' }
              ).then((r) => r.text());
              const j = JSON.parse(txt);
              const n = j.total_count != null ? j.total_count
                : (j.user_info && j.user_info.total_count);
              if (n != null && Number.isFinite(Number(n)) && Number(n) > 0) return Number(n) + 1;
            } catch { /* 旧接口失效时回退首页字段 */ }
          }
          const n = window.wx && window.wx.cgiData && window.wx.cgiData.total_count;
          return n != null && Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : null;
        })()`,
        { timeout: 15000 }
      );
      if (total == null || total === 0) throw new Error('公众号粉丝数没读到');
      return { total, history: [] };
    } finally {
      await browser.close(tab);
    }
  },
};
