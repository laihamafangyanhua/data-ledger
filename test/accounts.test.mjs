// 多账号单测：账号槽的增删改查 + 查询层按账号过滤 + 日期区间归一化
//
// 要钉死的语义：
//   1. 同名账号不重复建（created:false，返回已有 id）
//   2. account_id 只能是 [a-z0-9-_]，中文名只进 label（因为它要当 Chrome profile 目录名）
//   3. 默认账号（default）不能删 —— 老数据全挂在它下面
//   4. 删账号 = 连同它的全部数据一起删，且返回删了几条
//   5. 查询层：account=null 是全部账号合并；给了 account 就只看那一个
//   6. normRange：给了合法 from/to 就用；没给按 days 往前推，days=30 正好 30 天；from>to 自动对调
//   7. 账号列表：主号（default）永远排第一，其余按创建时间

import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  db, bjDay, DEFAULT_ACCOUNT, slugAccountId, ensurePlatforms, addAccount, listAccounts,
  renameAccount, setAccountEnabled, removeAccount, savePosts, platformName,
} from '../src/db/index.mjs';
import * as q from '../src/db/queries.mjs';

// 本文件专用平台 id。注意不能叫 unit_test_xxx：db.test.mjs 的 before() 会清掉
// 整个 unit_test_% 前缀，而多个测试文件是并行进程跑的，撞上就把这里的数据删了。
const P = 'acct_test';

before(() => {
  for (const table of ['posts', 'post_stats', 'account_daily', 'followers', 'logs']) {
    db.prepare(`DELETE FROM ${table} WHERE platform = ?`).run(P);
  }
  db.prepare('DELETE FROM platforms WHERE id = ?').run(P);
  ensurePlatforms([P]);
});

const mk = (id, views) => ({
  postId: id,
  title: `作品${id}`,
  url: `https://example.com/${id}`,
  publishedAt: '2026-11-01T00:00:00.000Z',
  kind: 'video',
  views,
  likes: 10,
  comments: 2,
  favorites: 3,
  shares: 1,
});

// ---------------------------------------------------------------- slug

test('slugAccountId：只留 [a-z0-9-_]，大写转小写，中文整段变空', () => {
  assert.equal(slugAccountId('Main-Account_01'), 'main-account_01');
  assert.equal(slugAccountId('  Spaced  Name  '), 'spaced-name');
  assert.equal(slugAccountId('小号'), '');
  assert.equal(slugAccountId('---'), '');
  assert.equal(slugAccountId(DEFAULT_ACCOUNT), '', 'default 是保留字，不能当新账号 id');
  assert.equal(slugAccountId(null), '');
});

// ---------------------------------------------------------------- 增

test('addAccount：中文名建出来是自动编号 acc2', () => {
  const r = addAccount(P, { label: '小号' });
  assert.equal(r.created, true);
  assert.equal(r.accountId, 'acc2');
  const row = listAccounts(P).find((a) => a.account_id === 'acc2');
  assert.equal(row.label, '小号');
});

test('addAccount：同名账号不重复建', () => {
  const r = addAccount(P, { label: '小号' });
  assert.equal(r.created, false);
  assert.equal(r.accountId, 'acc2');
  assert.equal(listAccounts(P).filter((a) => a.label === '小号').length, 1);
});

test('addAccount：指定英文 id 就用指定的；已存在也不重复', () => {
  const r = addAccount(P, { label: 'Second', accountId: 'Second Channel' });
  assert.deepEqual(r, { accountId: 'second-channel', created: true });
  const again = addAccount(P, { label: '随便', accountId: 'second-channel' });
  assert.equal(again.created, false);
  assert.equal(again.accountId, 'second-channel');
});

test('addAccount：跳过已占用的编号', () => {
  addAccount(P, { accountId: 'acc3' });
  const r = addAccount(P, { label: '第三个' });
  assert.equal(r.accountId, 'acc4');
});

test('addAccount：默认账号永远在列表里，且排在最前', () => {
  const ids = listAccounts(P).map((a) => a.account_id);
  assert.equal(ids[0], DEFAULT_ACCOUNT);
});

// ---------------------------------------------------------------- 改

test('renameAccount：改显示名', () => {
  renameAccount(P, 'acc2', '小号·改');
  assert.equal(listAccounts(P).find((a) => a.account_id === 'acc2').label, '小号·改');
});

test('setAccountEnabled：停用后再启用', () => {
  setAccountEnabled(P, 'acc2', false);
  assert.equal(listAccounts(P).find((a) => a.account_id === 'acc2').enabled, 0);
  setAccountEnabled(P, 'acc2', true);
  assert.equal(listAccounts(P).find((a) => a.account_id === 'acc2').enabled, 1);
});

// ---------------------------------------------------------------- 查询层按账号过滤

test('savePosts：数据按账号分开存，互不串', () => {
  savePosts(P, [mk('d1', 100), mk('d2', 50)], { accountId: DEFAULT_ACCOUNT });
  savePosts(P, [mk('s1', 999)], { accountId: 'acc2' });

  const all = q.topPosts({ platform: P, days: 3650, limit: 10 });
  assert.deepEqual(all.map((r) => r.post_id).sort(), ['d1', 'd2', 's1']);

  const only2 = q.topPosts({ platform: P, days: 3650, account: 'acc2', limit: 10 });
  assert.deepEqual(only2.map((r) => r.post_id), ['s1']);
  assert.equal(only2[0].accountId, 'acc2');

  const onlyDefault = q.topPosts({ platform: P, days: 3650, account: DEFAULT_ACCOUNT, limit: 10 });
  assert.deepEqual(onlyDefault.map((r) => r.post_id).sort(), ['d1', 'd2']);
});

test('platformBreakdown：block 里有账号槽清单，每个槽标出窗口内有没有数据', () => {
  const { blocks } = q.platformBreakdown({ days: 3650, only: [P] });
  const slots = Object.fromEntries(blocks[0].accounts.map((a) => [a.accountId, a]));
  assert.ok(slots[DEFAULT_ACCOUNT].hasData, '默认号有数据');
  assert.ok(slots.acc2.hasData, 'acc2 有数据');
  assert.equal(slots.acc3.hasData, false, 'acc3 没数据');
  assert.equal(slots.acc2.label, '小号·改');
  assert.equal(slots.acc2.enabled, true);
  assert.equal(blocks[0].account, null);
});

test('platformBreakdown：传 account 时只算这个账号', () => {
  const { blocks } = q.platformBreakdown({ days: 3650, only: [P], account: 'acc2' });
  assert.equal(blocks[0].account, 'acc2');
  assert.equal(blocks[0].posts.length, 1);
  assert.equal(blocks[0].posts[0].post_id, 's1');
});

test('analysis：按账号过滤后，序列里只剩这个账号的量；不过滤就是多账号合并', () => {
  const today = bjDay();
  const rowOf = (a) => a.series.find((s) => s.day === today);
  const only2 = rowOf(q.analysis({ days: 3650, platform: P, account: 'acc2' }));
  assert.equal(only2.platforms[P], 999);
  assert.equal(only2.total, 999);
  const merged = rowOf(q.analysis({ days: 3650, platform: P }));
  assert.equal(merged.platforms[P], 1149, '999（acc2）+ 150（默认号）');
  assert.equal(merged.total, 1149);
});

// ---------------------------------------------------------------- 删

test('removeAccount：默认账号不能删', () => {
  const r = removeAccount(P, DEFAULT_ACCOUNT);
  assert.equal(r.ok, false);
  assert.match(r.error, /默认账号/);
  assert.ok(listAccounts(P).some((a) => a.account_id === DEFAULT_ACCOUNT), '默认号还在');
});

test('removeAccount：不存在的账号报错', () => {
  const r = removeAccount(P, 'nope');
  assert.equal(r.ok, false);
  assert.equal(r.error, '没有这个账号');
});

test('removeAccount：连同数据一起删，返回删了几条', () => {
  const before = db.prepare('SELECT COUNT(*) c FROM posts WHERE platform = ?').get(P).c;
  const r = removeAccount(P, 'acc2');
  assert.equal(r.ok, true);
  assert.equal(r.removed.posts, 1);
  assert.equal(r.removed.stats, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM posts WHERE platform = ?').get(P).c, before - 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM posts WHERE platform = ? AND account_id = ?').get(P, 'acc2').c, 0);
  assert.equal(listAccounts(P).some((a) => a.account_id === 'acc2'), false);
  // 别的账号的数据不能被误伤
  assert.equal(db.prepare('SELECT COUNT(*) c FROM posts WHERE platform = ? AND account_id = ?').get(P, DEFAULT_ACCOUNT).c, 2);
});

// ---------------------------------------------------------------- 日期区间

test('normRange：没给 from/to 就按 days 往前推，days=30 正好 30 天（含今天）', () => {
  const r = q.normRange({ days: 30 });
  assert.equal(r.to, bjDay());
  assert.equal(r.from, bjDay(new Date(Date.now() - 29 * 86400e3)));
});

test('normRange：给了合法 from/to 就原样用', () => {
  assert.deepEqual(q.normRange({ days: 30, from: '2026-11-02', to: '2026-12-01' }), { from: '2026-11-02', to: '2026-12-01' });
});

test('normRange：from 比 to 晚就自动对调', () => {
  assert.deepEqual(q.normRange({ from: '2026-12-01', to: '2026-11-02' }), { from: '2026-11-02', to: '2026-12-01' });
});

test('normRange：格式不对的 from/to 当没给', () => {
  const r = q.normRange({ days: 7, from: '2026/11/02', to: 'not-a-day' });
  assert.equal(r.to, bjDay());
  assert.equal(r.from, bjDay(new Date(Date.now() - 6 * 86400e3)));
});

test('normRange：days 乱传（0 / 负数 / 字符串）也不会出明天', () => {
  for (const days of [0, -5, 'abc', null]) {
    const r = q.normRange({ days });
    assert.equal(r.to, bjDay(), `days=${days} 时 to 应该是今天`);
    assert.ok(r.from <= r.to, `days=${days} 时 from 不该晚于 to`);
  }
});

test('rangeFromQuery：从 URL 参数读', () => {
  const sp = new URLSearchParams('from=2026-11-02&to=2026-12-01&platform=wechat');
  assert.deepEqual(q.rangeFromQuery(sp), { from: '2026-11-02', to: '2026-12-01' });
  const days = q.rangeFromQuery(new URLSearchParams('days=7'));
  assert.equal(days.to, bjDay());
  assert.equal(days.from, bjDay(new Date(Date.now() - 6 * 86400e3)));
});

test('trend：from/to 窗口裁剪 + account 过滤', () => {
  const today = bjDay();
  savePosts(P, [mk('t1', 100), mk('t2', 50)], { accountId: DEFAULT_ACCOUNT });

  const r = q.trend({ from: today, to: today });
  const row = r.find((s) => s.day === today);
  assert.ok(row, '今天应该有一行');
  assert.equal(row.byPlatform[P], 150);

  // 窗口落在很久以前 → 今天这行不该出现
  const old = q.trend({ from: '2000-01-01', to: '2000-01-02' });
  assert.equal(old.some((s) => s.day === today), false);

  // 按没数据的账号过滤 → 空
  assert.deepEqual(q.trend({ from: today, to: today, account: 'acc3' }), []);
});

// ---------------------------------------------------------------- 顺手：平台名

test('platformName：未知平台回显 id', () => {
  assert.equal(platformName(P), P);
  assert.equal(typeof platformName('wechat'), 'string');
});
