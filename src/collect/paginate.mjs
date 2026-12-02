// 通用翻页器：把"一页一页读完所有作品"这件事做成可复用的骨架。
//
// 为什么值得单独抽：抖音、小红书、公众号后台的分页逻辑各写一遍，
// 每处都会漏掉某一种"到底了"的判断，然后静默少采。抽出来就只有一个地方要写对。
//
// 三条纪律（都是踩过的坑）：
//   1. 翻页后内容没变 → 立刻抛错，不能当"最后一页"。否则少采而无声。
//   2. 某一页的签名重复出现 → 说明进入死循环，抛错。
//   3. 达到页数上限 → 抛错。宁可没数据，也不要半截数据被当成全量。
//
// 调用方只需提供：
//   readPage(browser, tab) -> { items, done, signature? }
//   gotoNext(browser, tab) -> boolean（点成功没有）

import { EmptyResult } from './validate.mjs';

/** 翻页的绝对上限。正常账号远达不到，纯粹防死循环 */
const MAX_PAGES = 200;

/**
 * 一直翻到读不出新内容。
 *
 * @param {object}   opts
 * @param {object}   opts.browser   浏览器门面
 * @param {number}   opts.tab       标签页
 * @param {Function} opts.readPage  读当前页，返回 { items, done, signature? }
 * @param {Function} [opts.gotoNext] 翻到下一页，返回是否点到了
 * @param {number}   [opts.maxPages]
 * @param {number}   [opts.settle]  翻页后等待新内容的时间
 * @param {Function} [opts.keyOf]   从 item 取唯一键，用于去重
 * @returns {Promise<Array>} 去重后的全部条目
 */
export async function paginate({
  browser,
  tab,
  readPage,
  gotoNext = null,
  maxPages = MAX_PAGES,
  settle = 2500,
  keyOf = (x) => x.postId ?? x.id,
}) {
  const collected = new Map();   // key -> item，Map 保证顺序且天然去重
  const seenSignatures = new Set();
  let previousSignature = null;
  let emptyStreak = 0;

  for (let page = 0; page < maxPages; page++) {
    // 等页面出内容，最多 settle 毫秒
    let state = await poll(readPage, browser, tab, settle);
    if (!state) {
      throw new EmptyResult('页面内容没加载出来', { reason: 'not_loaded' });
    }
    if (state.error) throw new Error(state.error);

    const items = Array.isArray(state.items) ? state.items : [];
    const signature = state.signature ?? items.map(keyOf).join('|');
    const total = state.total != null && Number.isFinite(Number(state.total)) ? Number(state.total) : null;

    // 第一页就是空的，且平台明确说"没有内容" → 真空账号
    if (!items.length && page === 0 && state.empty) {
      throw new EmptyResult('账号里确实没有作品', { reason: 'no_content' });
    }

    // 翻页后签名没变 → 页面没动。这是最常见的静默少采原因
    if (page > 0 && signature && signature === previousSignature) {
      throw new Error(`翻到第 ${page + 1} 页时内容没有变化，本次不保存`);
    }
    if (signature && seenSignatures.has(signature)) {
      throw new Error(`检测到分页重复（第 ${page + 1} 页），本次不保存`);
    }
    if (signature) seenSignatures.add(signature);

    for (const it of items) {
      const k = keyOf(it);
      if (k != null) collected.set(String(k), it);
    }

    // 结束条件优先级：平台明确说完了 > 总数凑齐。
    // done 与 total 矛盾时也必须失败：authoritative 保存会把没采到的作品全部淘汰。
    if (state.done) {
      if (total != null && collected.size < total) {
        throw new Error(`平台说已读完但总数未齐（已读 ${collected.size} 条，平台说共 ${total} 条），本次不保存`);
      }
      return [...collected.values()];
    }
    if (total != null && collected.size >= total) {
      return [...collected.values()];
    }
    if (!items.length) {
      if (++emptyStreak >= 2) {
        throw new Error(`连续读到空页但平台没说"完了"（已读 ${collected.size} 条），本次不保存`);
      }
    } else {
      emptyStreak = 0;
    }

    // 该翻页了。没有翻页能力时，只有 total 已凑齐才能安全返回。
    if (!gotoNext) {
      throw new Error(
        `没有翻页能力且列表未确认完整（已读 ${collected.size} 条${total != null ? `，平台说共 ${total} 条` : ''}），本次不保存`
      );
    }
    previousSignature = signature;
    const advanced = await gotoNext(browser, tab);
    if (!advanced) {
      throw new Error(
        `翻页按钮点不动但列表未确认完整（已读 ${collected.size} 条${total != null ? `，平台说共 ${total} 条` : ''}），本次不保存`
      );
    }
    // 给页面一点时间换内容，下一次循环的 poll 会再确认
    await browser.sleep(600);
  }

  throw new Error(`作品超过 ${maxPages} 页，本次不保存。请先确认账号作品数`);
}

/**
 * 反复读页面直到读到"有内容 / 平台明确说空 / 超时"。
 * 内部用，处理首屏异步渲染。
 */
async function poll(readPage, browser, tab, timeout) {
  const deadline = Date.now() + timeout;
  let last = null;
  for (;;) {
    last = await readPage(browser, tab).catch((e) => ({ error: e.message }));
    if (last && (last.error || last.done || last.empty || (last.items && last.items.length))) {
      return last;
    }
    if (Date.now() > deadline) return last;
    await browser.sleep(500);
  }
}
