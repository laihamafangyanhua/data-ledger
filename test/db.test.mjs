// 数据层单测：建表 / 写入 / 查询 / null 语义
//
// 这一层是地基，一旦出错上面全错，但出错时**不报错**——
// 表现只是"界面数字不对"。所以必须用测试把语义钉死：
//   1. 全部作品都有播放数才算总播放，差一条就是 null（不是部分和）
//   2. 缺失值存 null，不存 0
//   3. 同一作品同一天重复采集要覆盖，不是插两条
//   4. 下架的作品 active 会变 0，再上架会变回 1
//   5. setPlatformState 对未入库的平台也要生效（upsert）
//   6. 查询层算好的数字没有 NaN / undefined 泄漏

import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  db, bjDay, savePosts, saveFollowers, ensurePlatforms, setPlatformState, addAccount,
  listPlatforms, platformName, getSetting, setSetting, log, schemaVersion,
} from '../src/db/index.mjs';
import * as q from '../src/db/queries.mjs';

// ---------------------------------------------------- 测试隔离
//
// 这些用例用固定的平台 ID（unit_test_a、unit_test_dup …），
// 而 post_stats 的主键里带 day。跨过北京时间 0 点后，
// 昨天写进去的行不会被今天的写入覆盖，COUNT 就从 2 变成 4 ——
// 2026-11-30 23:59 跑全量测试时真实踩到过。
//
// 每次跑之前清掉本文件自己的数据，保证用例和"当前几点"无关。
before(() => {
  for (const table of ['posts', 'post_stats', 'account_daily', 'followers', 'logs']) {
    db.prepare(`DELETE FROM ${table} WHERE platform LIKE 'unit_test_%'`).run();
  }
  db.prepare("DELETE FROM platforms WHERE id LIKE 'unit_test_%'").run();
});

// ---------------------------------------------------- 表结构

test('建表：7 张核心表都在', () => {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all()
    .map((r) => r.name);
  for (const t of ['platforms', 'posts', 'post_stats', 'account_daily', 'followers', 'logs', 'settings']) {
    assert.ok(tables.includes(t), `缺表 ${t}`);
  }
});

test('建表：schema_version 已写入', () => {
  assert.ok(schemaVersion() >= 1);
});

test('建表：5 个索引都在', () => {
  const idx = db
    .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%'")
    .all()
    .map((r) => r.name);
  for (const i of ['idx_stats_day', 'idx_stats_post', 'idx_posts_pub', 'idx_followers_day', 'idx_logs_ts']) {
    assert.ok(idx.includes(i), `缺索引 ${i}`);
  }
});

// ---------------------------------------------------- settings

test('settings：写入后能读回', () => {
  setSetting('testKey', 'abc');
  assert.equal(getSetting('testKey'), 'abc');
  assert.equal(getSetting('notExists', 'fallback'), 'fallback');
});

test('settings：重复写同一个 key 是覆盖不是插入', () => {
  setSetting('dupKey', '1');
  setSetting('dupKey', '2');
  const n = db.prepare("SELECT COUNT(*) c FROM settings WHERE key='dupKey'").get().c;
  assert.equal(n, 1);
  assert.equal(getSetting('dupKey'), '2');
});

// ---------------------------------------------------- 平台表

test('平台：ensurePlatforms 会建档且不重复', () => {
  ensurePlatforms(['douyin', 'xhs']);
  ensurePlatforms(['douyin', 'xhs']);
  const rows = listPlatforms().filter((p) => ['douyin', 'xhs'].includes(p.id));
  assert.equal(rows.length, 2);
});

test('平台：中文名映射正确', () => {
  assert.equal(platformName('douyin'), '抖音');
  assert.equal(platformName('wechat'), '公众号');
  assert.equal(platformName('xhs'), '小红书');
  assert.equal(platformName('channels'), '视频号');
  // 未知 id 原样返回，不能变成 undefined
  assert.equal(platformName('unknown_xyz'), 'unknown_xyz');
});

test('平台：setPlatformState 对未入库的平台也能生效（upsert，不是 UPDATE）', () => {
  const id = 'brand_new_platform';
  // 测试库在多次运行间会保留数据，先清掉这个 id，保证"未入库"这个前提成立
  db.prepare('DELETE FROM platforms WHERE id = ?').run(id);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM platforms WHERE id = ?').get(id).c, 0);

  setPlatformState(id, { loginAt: '2026-11-30T00:00:00.000Z' });
  const row = db.prepare('SELECT * FROM platforms WHERE id = ?').get(id);
  assert.ok(row, '未入库的平台调 setPlatformState 后应该有记录');
  assert.equal(row.login_at, '2026-11-30T00:00:00.000Z');

  // 清掉，避免污染后面的自检类断言
  db.prepare('DELETE FROM platforms WHERE id = ?').run(id);
});

test('平台：setPlatformState 只更新指定字段，不覆盖其他', () => {
  const id = 'partial_upd';
  setPlatformState(id, { loginAt: '2026-01-01T00:00:00.000Z' });
  setPlatformState(id, { syncAt: '2026-02-02T00:00:00.000Z' });
  const row = db.prepare('SELECT * FROM platforms WHERE id = ?').get(id);
  assert.equal(row.login_at, '2026-01-01T00:00:00.000Z', 'login_at 不该被清空');
  assert.equal(row.last_sync_at, '2026-02-02T00:00:00.000Z');
});

test('平台：error 传 null 是"清空错误"，不是"不更新"', () => {
  const id = 'err_clear';
  setPlatformState(id, { error: '出错了' });
  assert.equal(db.prepare('SELECT last_error FROM platforms WHERE id = ?').get(id).last_error, '出错了');
  setPlatformState(id, { error: null });
  assert.equal(db.prepare('SELECT last_error FROM platforms WHERE id = ?').get(id).last_error, null);
});

// ---------------------------------------------------- 作品写入

const mk = (id, over = {}) => ({
  postId: id,
  title: `作品${id}`,
  url: `https://example.com/${id}`,
  publishedAt: '2026-11-01T00:00:00.000Z',
  kind: 'video',
  views: 100, likes: 10, comments: 2, favorites: 3, shares: 1,
  ...over,
});

test('写入：作品和统计都能落库', () => {
  const r = savePosts('unit_test_a', [mk('p1'), mk('p2')]);
  assert.equal(r.count, 2);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM posts WHERE platform='unit_test_a'").get().c, 2);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM post_stats WHERE platform='unit_test_a'").get().c, 2);
});

test('写入：全部有播放数时才算总播放', () => {
  const r = savePosts('unit_test_b', [mk('a', { views: 100 }), mk('b', { views: 250 })]);
  assert.equal(r.totalViews, 350);
});

test('写入：有一条播放是 null，总播放必须是 null（不能算部分和）', () => {
  const r = savePosts('unit_test_c', [mk('a', { views: 100 }), mk('b', { views: null })]);
  assert.equal(r.totalViews, null, '有缺失值时不得用 0 补齐再求和');
  const row = db
    .prepare("SELECT total_views FROM account_daily WHERE platform='unit_test_c'")
    .get();
  assert.equal(row.total_views, null);
});

test('写入：空作品列表算出 null 总播放，不是 0', () => {
  const r = savePosts('unit_test_empty', []);
  assert.equal(r.count, 0);
  assert.equal(r.totalViews, null);
});

test('写入：同一天重复采集是覆盖，不是插两条', () => {
  savePosts('unit_test_dup', [mk('x', { views: 100 })]);
  savePosts('unit_test_dup', [mk('x', { views: 999 })]);
  const n = db
    .prepare("SELECT COUNT(*) c FROM post_stats WHERE platform='unit_test_dup' AND post_id='x'")
    .get().c;
  assert.equal(n, 1);
  const v = db
    .prepare("SELECT views FROM post_stats WHERE platform='unit_test_dup' AND post_id='x'")
    .get().views;
  assert.equal(v, 999, '应该被最新值覆盖');
});

test('写入：这次没出现的作品会被标成下架（仅 authoritative 采集）', () => {
  savePosts('unit_test_active', [mk('keep'), mk('gone')], { authoritative: true });
  assert.equal(
    db.prepare("SELECT active FROM posts WHERE platform='unit_test_active' AND post_id='gone'").get().active,
    1
  );
  // 第二次只出现 keep
  savePosts('unit_test_active', [mk('keep')], { authoritative: true });
  assert.equal(
    db.prepare("SELECT active FROM posts WHERE platform='unit_test_active' AND post_id='gone'").get().active,
    0,
    '下架作品应标 active=0'
  );
  // 再出现又置回 1
  savePosts('unit_test_active', [mk('keep'), mk('gone')], { authoritative: true });
  assert.equal(
    db.prepare("SELECT active FROM posts WHERE platform='unit_test_active' AND post_id='gone'").get().active,
    1,
    '重新出现应恢复 active=1'
  );
});

test('写入：authoritative 重采删除已下架作品的当天统计，但保留历史快照', () => {
  savePosts('unit_test_active', [mk('keep'), mk('gone')], {
    authoritative: true, collectedAt: '2026-11-30T08:30:00.000Z',
  });
  savePosts('unit_test_active', [mk('keep')], {
    authoritative: true, collectedAt: '2026-12-01T08:30:00.000Z',
  });
  assert.equal(
    db.prepare("SELECT COUNT(*) c FROM post_stats WHERE platform='unit_test_active' AND post_id='gone' AND day='2026-11-30'").get().c,
    1,
    '历史快照必须保留'
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) c FROM post_stats WHERE platform='unit_test_active' AND post_id='gone' AND day='2026-12-01'").get().c,
    0,
    '当天已下架作品不得残留统计'
  );
});

test('写入：非 authoritative（补历史/分批）不得把已有作品标下架', () => {
  // 这是真实踩过的坑：按天补数据时写第二天，把第一天的作品全标下架，
  // 连带发布节奏、排行、集中度三个分析全部算错。
  savePosts('unit_test_batch', [mk('d1')]);
  savePosts('unit_test_batch', [mk('d2')]);
  const rows = db
    .prepare("SELECT post_id, active FROM posts WHERE platform='unit_test_batch' ORDER BY post_id")
    .all();
  assert.equal(rows.length, 2);
  assert.equal(rows.every((r) => r.active === 1), true, '两天分批写入，两条都应保持 active=1');
});

test('写入：标题更新能覆盖，发布时间不会被 null 冲掉', () => {
  savePosts('unit_test_title', [mk('t', { title: '旧标题', publishedAt: '2026-11-01T00:00:00.000Z' })]);
  savePosts('unit_test_title', [mk('t', { title: '新标题', publishedAt: null })]);
  const row = db.prepare("SELECT title, published_at FROM posts WHERE platform='unit_test_title' AND post_id='t'").get();
  assert.equal(row.title, '新标题');
  assert.equal(row.published_at, '2026-11-01T00:00:00.000Z', '发布时间不该被 null 覆盖');
});

test('写入：extra 原样保存成 JSON', () => {
  savePosts('unit_test_extra', [mk('e', { extra: { rawStats: ['1', '2', '3'] } })]);
  const row = db
    .prepare("SELECT extra FROM post_stats WHERE platform='unit_test_extra' AND post_id='e'")
    .get();
  assert.deepEqual(JSON.parse(row.extra), { rawStats: ['1', '2', '3'] });
});

// ---------------------------------------------------- 粉丝写入

test('粉丝：首次写入没有涨粉数（因为没得比）', () => {
  const r = saveFollowers('unit_fans_a', { total: 1000, history: [] }, { collectedAt: '2026-11-28T00:00:00.000Z' });
  assert.equal(r.total, 1000);
  assert.equal(r.gainToday, null, '第一次采集不该有涨粉数');
});

test('粉丝：第二次能算出涨粉', () => {
  saveFollowers('unit_fans_b', { total: 1000 }, { collectedAt: '2026-11-27T00:00:00.000Z' });
  const r = saveFollowers('unit_fans_b', { total: 1035 }, { collectedAt: '2026-11-28T00:00:00.000Z' });
  assert.equal(r.gainToday, 35);
});

test('粉丝：掉粉时是负数', () => {
  saveFollowers('unit_fans_c', { total: 1000 }, { collectedAt: '2026-11-27T00:00:00.000Z' });
  const r = saveFollowers('unit_fans_c', { total: 970 }, { collectedAt: '2026-11-28T00:00:00.000Z' });
  assert.equal(r.gainToday, -30);
});

test('粉丝：平台给的历史只补空缺，不覆盖实测值', () => {
  const d1 = '2026-11-26T00:00:00.000Z';
  saveFollowers('unit_fans_d', { total: 900 }, { collectedAt: d1 });
  // 平台历史里这一天给个不同值，不能覆盖实测
  saveFollowers(
    'unit_fans_d',
    { total: 950, history: [{ day: '2026-11-26', total: 111 }] },
    { collectedAt: '2026-11-27T00:00:00.000Z' }
  );
  const row = db
    .prepare("SELECT total, source FROM followers WHERE platform='unit_fans_d' AND day='2026-11-26'")
    .get();
  assert.equal(row.total, 900, '实测值不该被平台历史覆盖');
  assert.equal(row.source, 'snapshot');
});

test('粉丝：平台给的历史会补进去，标 source=platform', () => {
  saveFollowers(
    'unit_fans_e',
    { total: 1000, history: [{ day: '2026-11-20', total: 880 }] },
    { collectedAt: '2026-11-30T00:00:00.000Z' }
  );
  const row = db
    .prepare("SELECT total, source FROM followers WHERE platform='unit_fans_e' AND day='2026-11-20'")
    .get();
  assert.ok(row);
  assert.equal(row.total, 880);
  assert.equal(row.source, 'platform');
});

// ---------------------------------------------------- 日志

test('日志：能写入并按时间倒序读出', () => {
  const before = db.prepare('SELECT COUNT(*) c FROM logs').get().c;
  log('unit', 'test-action', { result: 'ok' });
  const after = db.prepare('SELECT COUNT(*) c FROM logs').get().c;
  assert.equal(after, before + 1);
  const last = db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT 1').get();
  assert.equal(last.scope, 'unit');
  assert.equal(last.action, 'test-action');
});

test('日志：result 超长会被截断，不会把库撑爆', () => {
  log('unit', 'long', { result: 'x'.repeat(5000) });
  const last = db.prepare('SELECT result FROM logs ORDER BY id DESC LIMIT 1').get();
  assert.ok(last.result.length <= 2000);
});

// ---------------------------------------------------- 查询层

test('查询：overview 结构完整，且没有 undefined 泄漏', () => {
  const o = q.overview({});
  assert.ok(o.day);
  assert.ok('dataUntil' in o);
  assert.ok(o.cards.views && o.cards.followers && o.cards.rate);
  assert.ok(Array.isArray(o.platforms));
  assert.ok(Array.isArray(o.missing));
  // 逐字段扫一遍，不允许出现 undefined（JSON 序列化后会变成字段消失）
  const walk = (v, path = '') => {
    if (v === undefined) assert.fail(`overview 出现 undefined：${path}`);
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
    }
  };
  walk(o, 'overview');
});

test('查询：今天缺数据会区分历史成功、从未成功和最近失败', () => {
  const id = 'unit_test_coverage';
  ensurePlatforms([id]);
  addAccount(id, { accountId: 'coverage_acc' });
  const yesterday = new Date(Date.now() - 86400e3).toISOString();
  savePosts(id, [mk('history')], { collectedAt: yesterday, accountId: 'default' });
  const o = q.overview({});
  const main = o.missing.find((m) => m.platform === id && m.accountId === 'default');
  const empty = o.missing.find((m) => m.platform === id && m.accountId === 'coverage_acc');
  assert.equal(main.status, 'stale');
  assert.equal(main.hasHistory, true);
  assert.equal(main.lastDataDay, bjDay(new Date(yesterday)));
  assert.equal(empty.status, 'empty');
  assert.equal(empty.hasHistory, false);
  assert.equal(o.coverage.total, o.coverage.withData + o.missing.length);
  assert.ok(o.coverage.withData >= 1);
  assert.ok(o.coverage.total >= 2);
});

test('查询：没有数据时所有指标是 null 或 "–"，不是 0', () => {
  // 用一个肯定没数据的日期
  const o = q.overview({ day: '1999-01-01' });
  assert.equal(o.cards.views.value, null);
  assert.equal(o.cards.rate.formatted, '–');
  assert.equal(o.interactions, null);
});

test('查询：trend 返回按日期升序的数组', () => {
  const t = q.trend({ days: 30 });
  assert.ok(Array.isArray(t));
  for (let i = 1; i < t.length; i++) {
    assert.ok(t[i].day >= t[i - 1].day, 'trend 必须按 day 升序');
  }
});

test('查询：topPosts 不会返回 null 的 viewsText', () => {
  const rows = q.topPosts({ days: 3650, limit: 5 });
  for (const r of rows) {
    assert.equal(typeof r.viewsText, 'string');
    assert.ok(r.viewsText.length > 0);
    assert.equal(typeof r.rateText, 'string');
    assert.ok(r.rateText.length > 0);
  }
});

test('查询：topPosts 按播放降序', () => {
  const rows = q.topPosts({ days: 3650, limit: 20 }).filter((r) => r.views != null);
  for (let i = 1; i < rows.length; i++) {
    assert.ok(rows[i - 1].views >= rows[i].views, 'topPosts 必须按 views 降序');
  }
});

test('查询：topPosts 支持按平台过滤', () => {
  const rows = q.topPosts({ days: 3650, limit: 5, platform: 'douyin' });
  for (const r of rows) assert.equal(r.platform, 'douyin');
});

test('查询：postSeries 首日 gain 是 null，之后才有差值', () => {
  savePosts('unit_series', [
    { ...mk('s'), views: 100 },
  ], { collectedAt: '2026-11-28T00:00:00.000Z' });
  savePosts('unit_series', [
    { ...mk('s'), views: 160 },
  ], { collectedAt: '2026-11-29T00:00:00.000Z' });

  const rows = q.postSeries('unit_series', 's');
  assert.ok(rows.length >= 2);
  assert.equal(rows[0].gain, null, '首日没有前一日可比');
  assert.equal(rows[1].gain, 60);
});

test('查询：status 返回平台、日志、上次采集时间', () => {
  const s = q.status();
  assert.ok(Array.isArray(s.platforms));
  assert.ok(Array.isArray(s.logs));
  assert.ok('lastRun' in s);
});

test('查询：dayRows 对没有数据的日子返回空数组而不是报错', () => {
  assert.deepEqual(q.dayRows('1999-01-01'), []);
});

test('查询：platformTotal 对不存在的日期返回 null', () => {
  assert.equal(q.platformTotal('1999-01-01', 'douyin'), null);
});

// ---------------------------------------------------- bjDay 时区

test('bjDay：用的是北京时间，不是 UTC', () => {
  // UTC 2026-11-30 17:00 = 北京 2026-12-01 01:00
  const d = new Date('2026-11-30T17:00:00.000Z');
  assert.equal(bjDay(d), '2026-12-01');
});

test('bjDay：北京 00:00 前后分属不同的日', () => {
  assert.equal(bjDay(new Date('2026-11-30T15:59:00.000Z')), '2026-11-30'); // 北京 23:59
  assert.equal(bjDay(new Date('2026-11-30T16:00:00.000Z')), '2026-12-01'); // 北京 00:00
});
