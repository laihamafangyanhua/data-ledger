// 平台作品榜区间一致性（行为测试，不是读源码匹配正则）
//
// 踩过的坑：platformBreakdown 的累计值、时间序列都按用户选的区间 [from,to] 过滤，
// 唯独作品榜用全库 MAX(day) —— 用户切到"近 7 天"，作品榜还是全时段的最新快照，
// 和旁边按区间算的数对不上，看起来像区间没生效。
//
// 这里用真实 SQLite 写入两天的快照，断言窄区间的作品榜取到的是那一天的旧值，
// 而不是另一天的新值。若有人把 MAX(day) 的区间约束删掉，这条会立刻红。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 每个测试进程用独立临时库，和共享的 test.db 彻底隔开，避免并行污染。
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-breakdown-'));
process.env.LEDGER_TEST = '1';
process.env.LEDGER_DB = path.join(tmpDir, 'breakdown.db');

const { db, savePosts } = await import('../src/db/index.mjs');
const { platformBreakdown, normRange } = await import('../src/db/queries.mjs');

const P = 'douyin'; // 真实平台 id，platformBlock 才会认；只写这个平台的测试数据
const ACCT = 'breakdown_range_acct';

function seed(day, views, accountId = ACCT) {
  savePosts(
    P,
    [{ postId: 'range_post', title: '区间测试作品', kind: 'video', views, likes: 1, comments: 1, favorites: 1, shares: 1 }],
    { accountId, collectedAt: `${day}T12:00:00.000Z`, authoritative: true }
  );
}

test('作品榜取所选区间内的最新快照，不串到区间外的新数据', () => {
  // 早期 100 播放，晚期 900 播放
  seed('2026-01-01', 100);
  seed('2026-01-10', 900);

  const blockOf = (from, to) => {
    const b = platformBreakdown({ from, to, only: [P], account: ACCT });
    return b.blocks.find((x) => x.platform === P);
  };

  // 宽区间：最新是 1-10 的 900
  const wide = blockOf('2026-01-01', '2026-01-10');
  const widePost = wide.posts.find((p) => p.post_id === 'range_post');
  assert.ok(widePost, '宽区间应有这条作品');
  assert.equal(widePost.views, 900, '宽区间取最新的 900');

  // 窄区间只到 1-05：区间内最新是 1-01 的 100，不能串到 1-10 的 900
  const narrow = blockOf('2026-01-01', '2026-01-05');
  const narrowPost = narrow.posts.find((p) => p.post_id === 'range_post');
  assert.ok(narrowPost, '窄区间应有这条作品（1-01 在区间内）');
  assert.equal(narrowPost.views, 100, '窄区间必须取区间内的 100，不能是区间外的 900');

  // 完全落在数据之前的区间：作品榜应为空，而不是把后来的作品翻出来
  const before = blockOf('2025-12-01', '2025-12-31');
  assert.equal(before.posts.some((p) => p.post_id === 'range_post'), false, '区间内无数据就不该出现作品');
});

test('normRange 换算出的区间是自洽的，作品榜与累计值用同一对 from/to', () => {
  // 只钉一个契约：normRange 返回的区间 start<=end、from/to 都是合法日期，
  // 且 breakdown 原样回显这对值。防止以后有人给作品榜单独算一套区间。
  const r = normRange({ from: '2026-01-08', to: '2026-01-10' });
  assert.equal(r.from, '2026-01-08');
  assert.equal(r.to, '2026-01-10');
  assert.match(r.from, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(r.from <= r.to);

  const acct2 = 'breakdown_range_acct_2';
  seed('2026-01-09', 500, acct2);
  const b = platformBreakdown({ ...r, only: [P], account: acct2 });
  const block = b.blocks.find((x) => x.platform === P);
  assert.ok(block, '区间内的平台块应存在');
  assert.equal(b.from, r.from, 'breakdown 回显的区间要与传入一致');
  assert.equal(b.to, r.to);
  assert.ok(block.posts.some((p) => p.post_id === 'range_post'), '区间内的作品应出现在榜上');
});

test.after(() => {
  try { db.close(); } catch { /* already closed */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响测试 */ }
});
