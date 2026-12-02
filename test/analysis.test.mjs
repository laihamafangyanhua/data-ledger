// 分析层单测
//
// 这一层是"数据可视化"的数据源，一旦算错，界面上的图表全是错的，
// 而且**不会报错**——只会让人看着觉得"我的号还行"或"我的号完了"。
// 所以每个派生指标都要测边界：分母为 0、只有一天数据、全 null。
//
// 测法：用固定日期写入可预期的数据，再断言算出来的值。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, savePosts, saveFollowers, bjDay } from '../src/db/index.mjs';
import { analysis } from '../src/db/queries.mjs';

const P = 'an_test';   // 专用平台 id，避免和其他测试数据混

/** 清掉本测试用的数据 */
function clean() {
  for (const t of ['posts', 'post_stats', 'account_daily', 'followers']) {
    db.prepare(`DELETE FROM ${t} WHERE platform = ?`).run(P);
  }
}

/** 写入某一天的快照。posts 是 [{id, views, likes, comments, favorites, shares}] */
function seedDay(day, posts) {
  savePosts(
    P,
    posts.map((p) => ({
      postId: p.id,
      title: `测试${p.id}`,
      kind: 'video',
      views: p.views ?? null,
      likes: p.likes ?? 0,
      comments: p.comments ?? 0,
      favorites: p.favorites ?? 0,
      shares: p.shares ?? 0,
      publishedAt: p.publishedAt ?? `${day}T00:00:00.000Z`,
    })),
    { collectedAt: `${day}T12:00:00.000Z` }
  );
}

// ---------------------------------------------------- 基础结构

test('分析：空库时结构完整且不报错', () => {
  clean();
  const a = analysis({ days: 30, platform: P });
  assert.ok(Array.isArray(a.series));
  assert.ok(Array.isArray(a.mix));
  assert.ok(a.wow);
  assert.ok(a.concentration);
  assert.ok(a.cadence);
  assert.ok(a.fans);
  assert.ok(a.coverage);
});

test('分析：没有数据时各项为 null，不是 0', () => {
  clean();
  const a = analysis({ days: 30, platform: P });
  assert.equal(a.wow.thisWeek, null);
  assert.equal(a.wow.change, null);
  assert.equal(a.peak, null);
  assert.equal(a.average, null);
  assert.equal(a.concentration.ratio, null);
  assert.equal(a.fans.current, null);
});

// ---------------------------------------------------- 环比

test('环比：只有一天数据时算不出环比（不能拿 0 当上周）', () => {
  clean();
  const today = bjDay();
  seedDay(today, [{ id: 'a', views: 1000 }]);

  const a = analysis({ days: 30, platform: P });
  assert.equal(a.wow.thisWeek, 1000);
  assert.equal(a.wow.lastWeek, null, '上周没数据必须是 null');
  assert.equal(a.wow.change, null, '上周为 null 时不该算出变化率');
  assert.equal(a.wow.text, '–');
});

test('环比：两周都有数据时能算出涨跌', () => {
  clean();
  const now = Date.now();
  // 14 天前到 8 天前（上周）：每天 100，共 700
  for (let d = 14; d >= 8; d--) {
    seedDay(bjDay(new Date(now - d * 86400e3)), [{ id: `p${d}`, views: 100 }]);
  }
  // 7 天前到今天（本周）：每天 200，共 1400
  for (let d = 6; d >= 0; d--) {
    seedDay(bjDay(new Date(now - d * 86400e3)), [{ id: `c${d}`, views: 200 }]);
  }

  const a = analysis({ days: 30, platform: P });
  assert.equal(a.wow.thisWeek, 1400);
  assert.equal(a.wow.lastWeek, 700);
  assert.equal(a.wow.changeAbs, 700);
  assert.equal(a.wow.direction, 'up');
  assert.match(a.wow.text, /100\.0%/);
});

test('环比：下跌时方向为 down，变化率为负', () => {
  clean();
  const now = Date.now();
  for (let d = 14; d >= 8; d--) {
    seedDay(bjDay(new Date(now - d * 86400e3)), [{ id: `p${d}`, views: 300 }]);
  }
  for (let d = 6; d >= 0; d--) {
    seedDay(bjDay(new Date(now - d * 86400e3)), [{ id: `c${d}`, views: 100 }]);
  }

  const a = analysis({ days: 30, platform: P });
  assert.equal(a.wow.direction, 'down');
  assert.ok(a.wow.change < 0);
  assert.equal(a.wow.changeAbs, -1400);
});

test('环比：两周完全一样时方向是 flat', () => {
  clean();
  const now = Date.now();
  for (let d = 14; d >= 8; d--) seedDay(bjDay(new Date(now - d * 86400e3)), [{ id: `p${d}`, views: 100 }]);
  for (let d = 6; d >= 0; d--) seedDay(bjDay(new Date(now - d * 86400e3)), [{ id: `c${d}`, views: 100 }]);

  const a = analysis({ days: 30, platform: P });
  assert.equal(a.wow.direction, 'flat');
  assert.equal(a.wow.changeAbs, 0);
});

// ---------------------------------------------------- 峰值与均值

test('峰值：取总播放最高的那天', () => {
  clean();
  const now = Date.now();
  seedDay(bjDay(new Date(now - 2 * 86400e3)), [{ id: 'x', views: 500 }]);
  seedDay(bjDay(new Date(now - 1 * 86400e3)), [{ id: 'y', views: 2000 }]);
  seedDay(bjDay(new Date(now)), [{ id: 'z', views: 800 }]);

  const a = analysis({ days: 30, platform: P });
  assert.ok(a.peak);
  assert.equal(a.peak.total, 2000);
  assert.equal(a.peak.day, bjDay(new Date(now - 1 * 86400e3)));
});

test('均值：只对有好数据的天下平均，不用 0 补空缺的天', () => {
  clean();
  const now = Date.now();
  // 只有两天有数：600 和 400，均值应为 500（不是 600+400+0+0... 的均值）
  seedDay(bjDay(new Date(now - 1 * 86400e3)), [{ id: 'a', views: 600 }]);
  seedDay(bjDay(new Date(now)), [{ id: 'b', views: 400 }]);

  const a = analysis({ days: 30, platform: P });
  assert.equal(a.average, 500);
});

// ---------------------------------------------------- 结构分析

test('结构：单篇平均播放算得对', () => {
  clean();
  const today = bjDay();
  seedDay(today, [
    { id: 'a', views: 1000 },
    { id: 'b', views: 3000 },
  ]);

  const a = analysis({ days: 30, platform: P });
  const row = a.mix.find((m) => m.platform === P);
  assert.ok(row);
  assert.equal(row.views, 4000);
  assert.equal(row.posts, 2);
  assert.equal(row.avgPerPost, 2000);
});

test('结构：按播放降序排列，没数据的排最后', () => {
  clean();
  const today = bjDay();
  seedDay(today, [
    { id: 'a', views: 100 },
    { id: 'b', views: 5000 },
    { id: 'c', views: 900 },
  ]);

  const a = analysis({ days: 30, platform: P });
  for (let i = 1; i < a.mix.length; i++) {
    const prev = a.mix[i - 1].views ?? -1;
    const cur = a.mix[i].views ?? -1;
    assert.ok(prev >= cur, 'mix 必须按播放降序');
  }
});

test('结构：互动率分母为 0 时返回 null，不是 Infinity', () => {
  clean();
  const today = bjDay();
  seedDay(today, [{ id: 'a', views: 0, likes: 10, comments: 2 }]);

  const a = analysis({ days: 30, platform: P });
  const row = a.mix.find((m) => m.platform === P);
  assert.equal(row.rate, null, '播放为 0 时互动率算不出来');
  assert.equal(row.rateText, '–');
});

test('结构：播放缺失时单篇均值是 null，不是 0', () => {
  clean();
  const today = bjDay();
  seedDay(today, [{ id: 'a', views: null }]);

  const a = analysis({ days: 30, platform: P });
  const row = a.mix.find((m) => m.platform === P);
  assert.equal(row.views, null);
  assert.equal(row.avgPerPost, null);
});

// ---------------------------------------------------- 集中度

test('集中度：前 3 篇占比算得对', () => {
  clean();
  const today = bjDay();
  // 总 1000，前 3 是 500+300+100=900，占 90%
  seedDay(today, [
    { id: 'a', views: 500 },
    { id: 'b', views: 300 },
    { id: 'c', views: 100 },
    { id: 'd', views: 100 },
  ]);

  const a = analysis({ days: 30, platform: P });
  assert.equal(a.concentration.top3Views, 900);
  assert.equal(a.concentration.totalViews, 1000);
  assert.match(a.concentration.text, /90\.0%/);
});

test('集中度：作品不足 3 篇也不会报错', () => {
  clean();
  const today = bjDay();
  seedDay(today, [{ id: 'only', views: 42 }]);

  const a = analysis({ days: 30, platform: P });
  assert.equal(a.concentration.top3Views, 42);
  assert.match(a.concentration.text, /100\.0%/);
});

// ---------------------------------------------------- 发布节奏

test('节奏：算得出平均发布间隔', () => {
  clean();
  const now = Date.now();
  // 间隔 3 天发 3 篇
  seedDay(bjDay(new Date(now - 6 * 86400e3)), [{ id: 'a', views: 1, publishedAt: new Date(now - 6 * 86400e3).toISOString() }]);
  seedDay(bjDay(new Date(now - 3 * 86400e3)), [{ id: 'b', views: 1, publishedAt: new Date(now - 3 * 86400e3).toISOString() }]);
  seedDay(bjDay(new Date(now)), [{ id: 'c', views: 1, publishedAt: new Date(now).toISOString() }]);

  const a = analysis({ days: 30, platform: P });
  assert.equal(a.cadence.count, 3);
  assert.equal(a.cadence.avgGapDays, 3);
});

test('节奏：只有 1 篇时平均间隔为 null（算不出间隔）', () => {
  clean();
  seedDay(bjDay(), [{ id: 'a', views: 1 }]);

  const a = analysis({ days: 30, platform: P });
  assert.equal(a.cadence.count, 1);
  assert.equal(a.cadence.avgGapDays, null);
});

// ---------------------------------------------------- 粉丝

test('粉丝：区间增长算得对', () => {
  clean();
  const now = Date.now();
  saveFollowers(P, { total: 1000 }, { collectedAt: new Date(now - 5 * 86400e3).toISOString() });
  saveFollowers(P, { total: 1200 }, { collectedAt: new Date(now - 2 * 86400e3).toISOString() });
  saveFollowers(P, { total: 1350 }, { collectedAt: new Date(now).toISOString() });

  const a = analysis({ days: 30, platform: P });
  assert.equal(a.fans.current, 1350);
  assert.equal(a.fans.startOfPeriod, 1000);
  assert.equal(a.fans.gainInPeriod, 350);
  assert.equal(a.fans.gainText, '+350');
});

test('粉丝：掉粉时是负数', () => {
  clean();
  const now = Date.now();
  saveFollowers(P, { total: 1000 }, { collectedAt: new Date(now - 3 * 86400e3).toISOString() });
  saveFollowers(P, { total: 900 }, { collectedAt: new Date(now).toISOString() });

  const a = analysis({ days: 30, platform: P });
  assert.equal(a.fans.gainInPeriod, -100);
  assert.equal(a.fans.gainText, '-100');
});

// ---------------------------------------------------- 覆盖度

test('覆盖度：报告有几天有效数据，让人知道分析可信度', () => {
  clean();
  const now = Date.now();
  seedDay(bjDay(new Date(now - 2 * 86400e3)), [{ id: 'a', views: 10 }]);
  seedDay(bjDay(new Date(now - 1 * 86400e3)), [{ id: 'b', views: 20 }]);

  const a = analysis({ days: 30, platform: P });
  assert.equal(a.coverage.daysWithData, 2);
  assert.equal(a.coverage.firstDay, bjDay(new Date(now - 2 * 86400e3)));
  assert.equal(a.coverage.lastDay, bjDay(new Date(now - 1 * 86400e3)));
});

// ---------------------------------------------------- 不做假数据

test('分析：全程不出现 NaN / Infinity', () => {
  clean();
  const today = bjDay();
  // 各种极端情况混在一起
  seedDay(today, [
    { id: 'zero', views: 0, likes: 0, comments: 0, favorites: 0, shares: 0 },
    { id: 'nulls', views: null, likes: null, comments: null, favorites: null, shares: null },
    { id: 'normal', views: 100, likes: 5 },
  ]);

  const a = analysis({ days: 30, platform: P });
  const json = JSON.stringify(a);
  assert.ok(!/NaN/.test(json), '分析结果里出现 NaN：' + json.match(/.{40}NaN.{40}/)?.[0]);
  assert.ok(!/Infinity/.test(json), '分析结果里出现 Infinity');
});
