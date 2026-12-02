// 采集完整性回归：失败绝不能伪装成"采完了"或"粉丝数是 0"
//
// 背景（2026-12-01 体检）：
//   1. 抖音 getFollowers 的页面脚本在接口失败时返回 0，而 0 是合法粉丝数，
//      校验器放行 → 真实粉丝数被覆盖成 0。违反"采集失败不写脏数据"。
//   2. paginate 在"下一页按钮点不动"和"连续空页"时直接返回已读部分，
//      上层 authoritative 保存会把没采到的作品全部淘汰。
//   3. 公众号翻满 100 页上限后静默返回半截列表。
// 这一组把三条路全部钉死：未确认完整 → 抛错，不保存。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { paginate } from '../src/collect/paginate.mjs';
import douyin from '../src/collect/platforms/douyin.mjs';
import wechat from '../src/collect/platforms/wechat.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const fakeBrowser = { sleep: async () => {} };

// ---------------------------------------------------- 抖音粉丝数：失败 ≠ 0

function followerBrowser(value) {
  return {
    async open() { return 1; },
    async waitFor() { return value; },
    async close() {},
    async sleep() {},
  };
}

test('抖音粉丝：接口失败（null）必须抛错，不能落库', async () => {
  await assert.rejects(() => douyin.getFollowers(followerBrowser(null)), /没读到/);
});

test('抖音粉丝：真实的 0 粉丝（新账号）要能正常保存', async () => {
  const r = await douyin.getFollowers(followerBrowser(0));
  assert.equal(r.total, 0);
});

test('抖音粉丝：正常数字原样返回', async () => {
  const r = await douyin.getFollowers(followerBrowser(12800));
  assert.equal(r.total, 12800);
});

test('抖音粉丝：页面脚本失败分支返回 null 而不是 0', () => {
  const s = src('src/collect/platforms/douyin.mjs');
  const body = s.slice(s.indexOf('async getFollowers'));
  assert.match(body, /\.catch\(\(\) => null\)/);
  assert.doesNotMatch(body, /\.catch\(\(\) => 0\)/);
  assert.doesNotMatch(body, /follower_count === 'number' \? j\.user\.follower_count : 0/);
});

// ---------------------------------------------------- 翻页器：点不动 / 空页 ≠ 采完

test('翻页：下一页按钮点不动且未确认完整 → 抛错，不返回半截', async () => {
  let i = 0;
  const readPage = async () => {
    const ids = [['a', 'b'], ['c', 'd']][Math.min(i++, 1)];
    return { items: ids.map((x) => ({ id: x })), signature: ids.join('|'), done: false };
  };
  await assert.rejects(
    () => paginate({
      browser: fakeBrowser, tab: 1, readPage,
      gotoNext: async () => false, keyOf: (x) => x.id,
    }),
    /翻页按钮点不动/
  );
});

test('翻页：点不动但平台已说 done → 正常返回（最后一页按钮本来就点不动）', async () => {
  const readPage = async () => ({ items: [{ id: 'a' }], signature: 'a', done: true });
  const r = await paginate({
    browser: fakeBrowser, tab: 1, readPage,
    gotoNext: async () => false, keyOf: (x) => x.id,
  });
  assert.deepEqual(r.map((x) => x.id), ['a']);
});

test('翻页：连续空页但平台没说完了 → 抛错，不能当最后一页', async () => {
  let i = 0;
  const readPage = async () => {
    i++;
    return i === 1
      ? { items: [{ id: 'a' }], signature: 'a', done: false }
      : { items: [], signature: '', done: false };
  };
  await assert.rejects(
    () => paginate({
      browser: fakeBrowser, tab: 1, readPage,
      gotoNext: async () => true, keyOf: (x) => x.id,
    }),
    /连续读到空页/
  );
});

test('翻页：空页但 total 已凑齐 → 正常返回', async () => {
  let i = 0;
  const readPage = async () => {
    i++;
    return i === 1
      ? { items: [{ id: 'a' }, { id: 'b' }], signature: 'a|b', done: false, total: 2 }
      : { items: [], signature: '', done: false, total: 2 };
  };
  const r = await paginate({
    browser: fakeBrowser, tab: 1, readPage,
    gotoNext: async () => true, keyOf: (x) => x.id,
  });
  assert.equal(r.length, 2);
});

// ---------------------------------------------------- 公众号：100 页上限 ≠ 采完

function wechatBrowser({ pages }) {
  let call = 0;
  return {
    async open() { return 1; },
    async waitFor() { return { token: '12345', userName: 'gh_test' }; },
    async eval(tab, expr) {
      if (!expr.includes('appmsgpublish')) return null;
      const p = pages[Math.min(call++, pages.length - 1)];
      return p;
    },
    async close() {},
    async sleep() {},
  };
}

function fullPage(n) {
  return {
    arts: Array.from({ length: 20 }, (_, k) => ({
      title: `文章${n}-${k}`, url: '', appmsgid: `${n}${k}`, msgid: `${n}${k}`, itemidx: 1,
      read: 100, like: 10, zaikan: 5, comment: 1, sentTime: 1764000000, deleted: false,
    })),
    total: null,
  };
}

test('公众号：翻满 100 页仍没到底 → 抛错，不保存半截', async () => {
  const pages = Array.from({ length: 100 }, (_, n) => fullPage(n));
  await assert.rejects(
    () => wechat.listPosts(wechatBrowser({ pages })),
    /翻满 100 页/
  );
});

test('公众号：最后一页不足 20 条 → 正常完成', async () => {
  const last = fullPage(1);
  last.arts = last.arts.slice(0, 3);
  const r = await wechat.listPosts(wechatBrowser({ pages: [fullPage(0), last] }));
  assert.equal(r.length, 23);
});

test('公众号：total 凑齐 → 正常完成', async () => {
  const p = fullPage(0);
  p.total = 20;
  const r = await wechat.listPosts(wechatBrowser({ pages: [p] }));
  assert.equal(r.length, 20);
});

test('公众号：total 是群发记录数，多图文不能拿文章数提前停', async () => {
  const first = fullPage(0);
  first.arts = Array.from({ length: 33 }, (_, k) => ({
    ...first.arts[k % 20], msgid: `g${Math.floor(k / 2)}`, itemidx: (k % 2) + 1,
  }));
  first.records = 20;
  first.total = 26;
  const second = fullPage(1);
  second.arts = second.arts.slice(0, 6);
  second.records = 6;
  second.total = 26;
  const r = await wechat.listPosts(wechatBrowser({ pages: [first, second] }));
  assert.equal(r.length, 39);
});

test('公众号：粉丝旧接口失败时回退首页 total_count，不把失败写成 0', () => {
  const s = src('src/collect/platforms/wechat.mjs');
  const body = s.slice(s.indexOf('async getFollowers'));
  assert.match(body, /window\.wx && window\.wx\.cgiData && window\.wx\.cgiData\.total_count/);
  assert.doesNotMatch(body, /if \(!token\) return 0/);
  assert.doesNotMatch(body, /catch \{ return 0; \}/);
});