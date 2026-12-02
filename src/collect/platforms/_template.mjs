// 适配器模板：接一个新平台时复制这个文件，改里面的三个方法即可。
// 不要改 registry.mjs 和 runner.mjs —— 那是框架，坏了所有平台一起坏。
//
// 三条铁律：
//   1. 只做三件事：查登录、列作品、读粉丝。不做发布、不做互动、不做点赞。
//   2. 数字拿不到就留 null，绝不填 0。null 在界面上会显示成 "–"。
//   3. 拿不准是不是"真的没数据"时，抛 EmptyResult 并说明 reason，不要返回空数组。

import { EmptyResult } from '../validate.mjs';

export default {
  id: 'template',
  name: '模板平台',
  kind: 'video', // video | article
  loginUrl: 'https://example.com/login',
  homeUrl: 'https://example.com/creator',

  // 查登录态：返回 { ok: true } 或 { ok: false, reason: '未登录' }
  // 可选第二参 { tab }：传了就只读这个现成页面、绝不另开页面（扫码登录期间用，别去打扰正在扫的码）
  async checkLogin(browser, { tab = null } = {}) {
    // browser.open(url) -> tab；browser.eval(tab, expression) -> 结果
    const own = tab == null;
    const t = own ? await browser.open(this.homeUrl, { wait: 3000 }) : tab;
    let text = '';
    try {
      text = await browser.eval(t, 'document.body.innerText');
    } catch {
      return { ok: false, reason: own ? '页面没加载出来' : 'tab_gone' };
    } finally {
      if (own) await browser.close(t).catch(() => {});
    }
    if (!text || !text.trim()) return { ok: false, reason: '页面没加载出来' };
    if (/扫码登录|请先登录/.test(text)) {
      return { ok: false, reason: '未登录' };
    }
    return { ok: true };
  },

  // 列作品：返回统一结构的数组
  async listPosts(browser) {
    const tab = await browser.open(this.homeUrl, { wait: 5000 });
    try {
      const rows = await browser.eval(tab, '(() => { /* 平台特定的读法 */ return []; })()');
      if (!rows || !rows.length) {
        throw new EmptyResult('没有读到作品', { reason: 'not_loaded' });
      }
      // 必须映射成统一字段
      return rows.map((r) => ({
        postId: String(r.id),
        title: r.title,
        url: r.url,
        publishedAt: r.publishedAt,
        kind: this.kind,
        views: r.views ?? null,
        likes: r.likes ?? null,
        comments: r.comments ?? null,
        favorites: r.favorites ?? null,
        shares: r.shares ?? null,  // 平台不给就留 null
        extra: {},
      }));
    } finally {
      await browser.close(tab);
    }
  },

  // 读粉丝
  async getFollowers(browser) {
    const tab = await browser.open(this.homeUrl, { wait: 4000 });
    try {
      const total = await browser.eval(tab, '0 /* 平台特定的读法 */');
      return { total, history: [] };
    } finally {
      await browser.close(tab);
    }
  },
};
