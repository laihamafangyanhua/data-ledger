// 抖音列表接口分页回归（2026-12-01 改版修复）
//
// 背景：抖音把作品管理改成无限滚动，DOM 滚动实测在 47/65 条处提前终止
// 且显示"没有更多作品"。拿 DOM 当完整性判据会静默少采并误淘汰。
// 现改为页内调 work_list 接口（带登录 cookie），has_more=false（服务端明确终点，
// 与页面"没有更多作品"标记同口径）才认完整；total 是全审核状态计数（实测 65≠在架 47），
// 只做上限 sanity。这一组把口径钉死。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import douyin, {
  buildListUrl, mapApiItem, assemblePages, fetchPageExpr,
} from '../src/collect/platforms/douyin.mjs';
import { EmptyResult, ValidationError } from '../src/collect/validate.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const item = (id, over = {}) => ({
  aweme_id: id,
  desc: '作品' + id,
  create_time: Math.floor(NOW / 1000) - 86400,
  statistics: { play_count: 10, digg_count: 2, comment_count: 1, collect_count: 0, share_count: 0 },
  ...over,
});
const page = (items, over = {}) => ({
  status_code: 0,
  has_more: false,
  max_cursor: 0,
  total: Array.isArray(items) ? items.length : 0,
  items,
  ...over,
});

// ------------------------------------------------------------ URL 与页内脚本

test('buildListUrl：路径与页面自身请求参数一致（status=0、count=40、max_cursor）', () => {
  const u = buildListUrl(0);
  assert.ok(u.startsWith('/janus/douyin/creator/pc/work_list?'));
  assert.match(u, /status=0/);
  assert.match(u, /count=40/);
  assert.match(u, /max_cursor=0/);
  assert.match(buildListUrl(1786179621000), /max_cursor=1786179621000/);
});

test('fetchPageExpr：带登录 cookie、失败返回 null 而不是空数组', () => {
  const expr = fetchPageExpr(buildListUrl(0));
  assert.match(expr, /credentials: 'include'/);
  assert.match(expr, /\.catch\(\(\) => null\)/);
  assert.doesNotMatch(expr, /=> \[\]/);
});

// ------------------------------------------------------------ 单条映射口径

test('mapApiItem：原始整数指标原样入库，标题/链接/发布时间齐全', () => {
  const r = mapApiItem(item('7300000000000000001'), NOW);
  assert.equal(r.post.postId, '7300000000000000001');
  assert.equal(r.post.views, 10);
  assert.equal(r.post.likes, 2);
  assert.equal(r.post.url, 'https://www.douyin.com/video/7300000000000000001');
  assert.equal(r.post.publishedAt, new Date(NOW - 86400000).toISOString());
  assert.equal(r.post.kind, 'video');
});

test('mapApiItem：平台没给的指标是 null，绝不填 0', () => {
  const v = item('1');
  delete v.statistics.share_count;
  const r = mapApiItem(v, NOW);
  assert.equal(r.post.shares, null);
  assert.equal(r.post.views, 10);
});

test('mapApiItem：私密作品平台给全 0 是真实值，正常入库', () => {
  const v = item('2', { statistics: { play_count: 0, digg_count: 0, comment_count: 0, collect_count: 0, share_count: 0 } });
  const r = mapApiItem(v, NOW);
  assert.equal(r.post.views, 0);
});

test('mapApiItem：统计全 null / 负数 / 非整数 → 报错，不写脏数据', () => {
  assert.match(mapApiItem(item('3', { statistics: {} }), NOW).error, /全为空/);
  assert.match(mapApiItem(item('4', { statistics: { play_count: -1 } }), NOW).error, /格式已变化/);
  assert.match(mapApiItem(item('5', { statistics: { play_count: 1.5 } }), NOW).error, /格式已变化/);
  assert.match(mapApiItem(item('6', { statistics: null }), NOW).error, /未读到/);
});

test('mapApiItem：审核中 / 定时未发布 → skip；aweme_id 非法 → 报错', () => {
  assert.equal(mapApiItem(item('7', { status: { in_reviewing: true } }), NOW).skip, true);
  assert.equal(mapApiItem(item('8', { create_time: Math.floor(NOW / 1000) + 86400 }), NOW).skip, true);
  assert.match(mapApiItem({ aweme_id: 'abc' }, NOW).error, /aweme_id/);
});

test('mapApiItem：图文作品（image_list 非空）kind 为 image', () => {
  const r = mapApiItem(item('9', { image_list: [{}] }), NOW);
  assert.equal(r.post.kind, 'image');
});

// ------------------------------------------------------------ 完整性判据

test('assemblePages：两页翻完 has_more=false 且条数===total → 完整返回', () => {
  const posts = assemblePages([
    page([item('1'), item('2')], { has_more: true, max_cursor: 123, total: 3 }),
    page([item('3')], { total: 3 }),
  ]);
  assert.deepEqual(posts.map((p) => p.postId), ['1', '2', '3']);
});

test('assemblePages：has_more 仍为 true → 抛错，不保存半截', () => {
  assert.throws(
    () => assemblePages([page([item('1')], { has_more: true, total: 5 })]),
    (e) => e instanceof EmptyResult && /未确认完整/.test(e.message)
  );
});

test('assemblePages：total 是全状态口径（实测 65≠在架 47），seen<total 且 has_more=false → 完整', () => {
  const posts = assemblePages([page([item('1')], { total: 65 })]);
  assert.equal(posts.length, 1);
});

test('assemblePages：读到比 total 还多 → 口径异常抛错，不保存', () => {
  assert.throws(
    () => assemblePages([page([item('1'), item('2')], { total: 1 })]),
    (e) => e instanceof EmptyResult && /超过平台总数/.test(e.message)
  );
});

test('assemblePages：被跳过的审核中作品仍计入 total 口径', () => {
  const posts = assemblePages([
    page([item('1'), item('2', { status: { in_reviewing: true } }), item('3')], { total: 3 }),
  ]);
  assert.deepEqual(posts.map((p) => p.postId), ['1', '3']);
});

test('assemblePages：重复作品 / status_code 异常 / items 缺失 → 抛 ValidationError', () => {
  assert.throws(() => assemblePages([page([item('1'), item('1')])]), ValidationError);
  assert.throws(() => assemblePages([page([item('1')], { status_code: 8 })]), ValidationError);
  assert.throws(() => assemblePages([page(null)]), ValidationError);
});

// ------------------------------------------------------------ listPosts 接线

function apiBrowser(pages) {
  const calls = { open: 0, close: 0, urls: [] };
  let i = 0;
  return {
    calls,
    async open() { calls.open++; return 9; },
    async close() { calls.close++; },
    async sleep() {},
    async eval(tab, expr) {
      calls.urls.push(expr);
      const p = pages[Math.min(i++, pages.length - 1)];
      return typeof p === 'function' ? p() : p;
    },
  };
}

test('listPosts：按 max_cursor 翻两页凑齐 total → 返回完整列表，开关页各一次', async () => {
  const b = apiBrowser([
    page([item('1'), item('2')], { has_more: true, max_cursor: 123, total: 3 }),
    page([item('3')], { total: 3 }),
  ]);
  const posts = await douyin.listPosts(b);
  assert.equal(posts.length, 3);
  assert.match(b.calls.urls[0], /max_cursor=0/);
  assert.match(b.calls.urls[1], /max_cursor=123/);
  assert.equal(b.calls.open, 1);
  assert.equal(b.calls.close, 1);
});

test('listPosts：接口没响应（null）→ 抛错，绝不返回空数组冒充没作品', async () => {
  const b = apiBrowser([null]);
  await assert.rejects(() => douyin.listPosts(b), /没响应/);
});

test('listPosts：has_more=true 但空页 / cursor 不动 → 抛停滞错', async () => {
  await assert.rejects(
    () => douyin.listPosts(apiBrowser([page([], { has_more: true, max_cursor: 5, total: 9 })])),
    /停滞/
  );
  await assert.rejects(
    () => douyin.listPosts(apiBrowser([page([item('1')], { has_more: true, max_cursor: 0, total: 9 })])),
    /停滞/
  );
});

test('listPosts：total=0 且 has_more=false → 抛"没有作品"（no_content），不是静默空列表', async () => {
  await assert.rejects(
    () => douyin.listPosts(apiBrowser([page([], { total: 0 })])),
    (e) => e instanceof EmptyResult && e.reason === 'no_content'
  );
});

test('listPosts：翻满 30 页仍 has_more=true → 抛错，不存半截', async () => {
  let n = 0;
  const b = apiBrowser([() => page([item(String(++n))], { has_more: true, max_cursor: n, total: 999 })]);
  await assert.rejects(() => douyin.listPosts(b), /翻满 30 页/);
  assert.equal(b.calls.urls.length, 30);
});