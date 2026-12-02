// 平台差异化测试
//
// 这个文件守的是用户明确提出的那条要求：
//   "这几个平台的数据都不一样，展示界面也应该好好设计下"
//
// 守什么：
//   1. 公众号的 favorites 必须叫「在看」，不能叫「收藏」
//   2. 公众号永远不出现「转发」列（平台不给）
//   3. 视频号有「收藏」
//   4. 平台之间绝不横向相加
//   5. 缺指标渲染成 null，不是 0

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_TEST_CONTEXT = '1';

const { savePosts, db } = await import('../src/db/index.mjs');
const {
  platformMeta, hasMetric, metricLabel, columnsFor, metricMatrix, platformList, PLATFORMS,
} = await import('../src/platform-meta.mjs');
const { platformBreakdown } = await import('../src/db/queries.mjs');

const DAY = 86400e3;

/**
 * 隔离用的平台 id 前缀。
 *
 * 为什么必须做隔离：
 *   这份测试要验证"公众号没有转发、视频号有收藏"，
 *   但 test.db 是**跨多次运行累积**的，里面会有之前测试留下的 douyin/xhs/wechat 数据。
 *   如果直接用真实平台 id 落库再断言总量，结果会随残留量漂移 ——
 *   表现为"跑十次偶发挂一次"，极难查。
 *
 *   所以：凡是需要验证具体平台行为的用例，都把平台 id 换成带前缀的假 id，
 *   并在 after() 里按前缀精确清除。
 *
 *   但 platformBreakdown() 是按平台声明过滤的，假 id 不在 PLATFORMS 里会被跳过，
 *   所以"分栏能不能认出公众号"这类用例仍要用真实 id ——
 *   这类用例只做**结构性断言**（字段为 null、列不含 shares），
 *   不做数值断言，就不会被残留数据影响。
 */
const TEST_PREFIX = 'pm_test_';

/** 精确清掉本文件造的所有数据 */
function cleanup() {
  const ids = Object.keys(PLATFORMS).concat(
    db.prepare("SELECT DISTINCT platform FROM posts WHERE platform LIKE ?").all(TEST_PREFIX + '%').map((r) => r.platform)
  );
  for (const p of ids) {
    db.prepare('DELETE FROM post_stats WHERE platform = ? AND (post_id LIKE ? OR post_id LIKE ?)').run(p, TEST_PREFIX + '%', 'pm_%');
    db.prepare('DELETE FROM posts WHERE platform = ? AND (post_id LIKE ? OR post_id LIKE ?)').run(p, TEST_PREFIX + '%', 'pm_%');
  }
  db.prepare('DELETE FROM posts WHERE platform LIKE ?').run(TEST_PREFIX + '%');
  db.prepare('DELETE FROM post_stats WHERE platform LIKE ?').run(TEST_PREFIX + '%');
  db.prepare('DELETE FROM account_daily WHERE platform LIKE ?').run(TEST_PREFIX + '%');
}

before(cleanup);

// ------------------------------------------------------------ 指标声明

test('声明：四个平台都已声明，顺序稳定', () => {
  const ids = platformList().map((p) => p.id);
  assert.deepEqual(ids, ['douyin', 'xhs', 'wechat', 'channels']);
});

test('声明：公众号没有转发数', () => {
  assert.equal(hasMetric('wechat', 'shares'), false, '公众号不提供转发数');
  assert.equal(hasMetric('wechat', 'views'), true);
  assert.equal(hasMetric('wechat', 'favorites'), true);
});

test('声明：视频号有收藏数', () => {
  assert.equal(hasMetric('channels', 'favorites'), true, '改版后 Vue 数据提供 favCount');
  assert.equal(hasMetric('channels', 'shares'), true);
});

test('声明：抖音和小红书五件套齐全', () => {
  for (const id of ['douyin', 'xhs']) {
    for (const k of ['views', 'likes', 'comments', 'favorites', 'shares']) {
      assert.equal(hasMetric(id, k), true, `${id} 应该有 ${k}`);
    }
  }
});

test('显示名：公众号的收藏字段必须叫「在看」', () => {
  assert.equal(metricLabel('wechat', 'favorites'), '在看', '业务含义是在看，不是收藏');
  assert.equal(metricLabel('wechat', 'favorites', { short: true }), '在看');
  // 其他平台还是叫收藏
  assert.equal(metricLabel('douyin', 'favorites'), '收藏');
  assert.equal(metricLabel('xhs', 'favorites'), '收藏');
});

test('显示名：公众号的主指标叫「阅读」不叫「播放」', () => {
  assert.equal(metricLabel('wechat', 'views'), '阅读');
  assert.equal(platformMeta('wechat').viewsLabel, '阅读量');
  assert.equal(platformMeta('douyin').viewsLabel, '播放量');
});

// ------------------------------------------------------------ 列定义

test('列：公众号不出现「转」，出现「在看」', () => {
  const cols = columnsFor('wechat').map((c) => c.key);
  assert.equal(cols.includes('shares'), false, '公众号不能有转发列');
  assert.equal(cols.includes('favorites'), true);
  const fav = columnsFor('wechat').find((c) => c.key === 'favorites');
  assert.equal(fav.label, '在看');
});

test('列：视频号出现「藏」，没有无数据来源的推荐', () => {
  const cols = columnsFor('channels').map((c) => c.key);
  assert.equal(cols.includes('favorites'), true, '视频号不能漏掉收藏列');
  assert.equal(cols.includes('recommend'), false, '卡片数据没有推荐字段，不能展示空列');
});

test('列：抖音五列齐全且没有推荐', () => {
  const cols = columnsFor('douyin').map((c) => c.key);
  assert.deepEqual(cols, ['views', 'likes', 'comments', 'favorites', 'shares']);
});

test('列：未声明的平台走保守兜底，只有播放', () => {
  const cols = columnsFor('unknown_platform').map((c) => c.key);
  assert.deepEqual(cols, ['views'], '不认识就只保证播放，不瞎猜');
});

// ------------------------------------------------------------ 对比矩阵

test('矩阵：能一眼看出谁缺什么', () => {
  const m = metricMatrix(['douyin', 'wechat', 'channels']);
  const wechat = m.rows.find((r) => r.platform === 'wechat');
  const sharesCell = wechat.cells.find((c) => c.key === 'shares');
  assert.equal(sharesCell.available, false, '矩阵里公众号的转发格必须标不可用');

  const channels = m.rows.find((r) => r.platform === 'channels');
  const favCell = channels.cells.find((c) => c.key === 'favorites');
  assert.equal(favCell.available, true);
  assert.equal(channels.extra.length, 0);
});

// ------------------------------------------------------------ 落库后的分栏数据

/**
 * 造一篇作品。id 带 pm_ 前缀，check 时能精确定位。
 *
 * 注意 kind 和 favorites/shares 的默认值：故意给公众号也塞 shares=999，
 * 用来验证"平台不提供的指标即使库里有脏数据也必须被清成 null"。
 */
function mk(id, over = {}) {
  return {
    postId: 'pm_' + id,
    title: `作品${id}`,
    url: `https://example.com/${id}`,
    publishedAt: '2026-11-20T00:00:00.000Z',
    kind: 'article',
    views: 1000, likes: 10, comments: 5, favorites: 20, shares: 999,
    ...over,
  };
}

test('分栏：公众号的转发即使库里存了脏数据，也要被清成 null', () => {
  // 模拟采集层曾经错误写入了 shares=999
  savePosts('wechat', [mk('w1')], { authoritative: false });

  const r = platformBreakdown({ days: 3650 });
  const w = r.blocks.find((b) => b.platform === 'wechat');
  assert.ok(w, '公众号应该在分栏里出现');

  // 只做结构性断言：不管库里有几篇，公众号的 shares 永远是 null
  assert.equal(w.totals.shares, null, '平台不提供的指标必须归 null，不能漏出脏数据');
  assert.equal(w.available.shares, false);
  assert.equal(w.metrics.some((m) => m.key === 'shares'), false, '列定义里不能有转发');
});

test('分栏：视频号的收藏正常返回，不被指标层清成 null', () => {
  savePosts('channels', [mk('c1', { favorites: 888 })], { authoritative: false });

  const r = platformBreakdown({ days: 3650 });
  const c = r.blocks.find((b) => b.platform === 'channels');
  assert.ok(c);
  assert.notEqual(c.totals.favorites, null, '视频号收藏数必须保留');
  assert.equal(c.available.favorites, true);
  assert.equal(c.metrics.some((m) => m.key === 'favorites'), true, '列定义里必须有收藏');
});

test('分栏：每个平台各算一份，不做跨平台加总', () => {
  const r = platformBreakdown({ days: 3650 });

  // 结构上就不能有 total 这种跨平台字段
  assert.equal('total' in r, false, '不允许出现跨平台汇总字段');
  assert.equal(Array.isArray(r.blocks), true);

  // 每个块的主指标名跟着平台走
  const w = r.blocks.find((b) => b.platform === 'wechat');
  if (w) assert.equal(w.viewsLabel, '阅读量');

  // 每个块的 totals 都只有自己那五个字段，没有合并字段
  for (const b of r.blocks) {
    assert.deepEqual(
      Object.keys(b.totals).sort(),
      ['comments', 'favorites', 'likes', 'shares', 'views'],
      `${b.name} 的 totals 字段应该是固定的五个`
    );
  }
});

test('分栏：已声明的四个平台都要出现，哪怕一条数据都没有', () => {
  const r = platformBreakdown({ days: 3650 });
  const ids = r.blocks.map((b) => b.platform);
  for (const id of ['douyin', 'xhs', 'wechat', 'channels']) {
    assert.equal(ids.includes(id), true, `${id} 应该在分栏里出现，让人知道是"没采到"而不是"没这个平台"`);
  }
});

test('分栏：平台没作品时播放必须是 null 不是 0', () => {
  const r = platformBreakdown({ days: 3650 });
  for (const b of r.blocks) {
    if (!b.posts.length && !b.series.length) {
      assert.equal(b.hasData, false, `${b.name} 没数据时 hasData 应为 false`);
      assert.equal(b.totals.views, null, `${b.name} 没数据时播放必须是 null 不是 0`);
    }
  }
});

test('分栏：作品里每篇都带自己的列定义', () => {
  const r = platformBreakdown({ days: 3650 });
  for (const b of r.blocks) {
    for (const p of b.posts) {
      assert.ok(Array.isArray(p.columns), `${b.name} 的作品应带 columns`);
      // 每篇的列定义必须和平台声明一致
      const keys = p.columns.map((c) => c.key);
      if (b.platform === 'wechat') {
        assert.equal(keys.includes('shares'), false, '公众号作品不能有转发列');
        assert.equal(keys.includes('favorites'), true);
      }
      if (b.platform === 'channels') {
        assert.equal(keys.includes('favorites'), true, '视频号作品必须有收藏列');
        assert.equal(keys.includes('recommend'), false, '视频号作品不能有空的推荐列');
      }
    }
  }
});

test('分栏：单篇均值只算平台有的指标', () => {
  const r = platformBreakdown({ days: 3650 });
  const w = r.blocks.find((b) => b.platform === 'wechat');
  assert.ok(w.perPost);
  assert.equal(w.perPost.shares, null, '公众号没有转发，均值也必须是 null');
});

test('分栏：only 参数能只取指定平台', () => {
  const r = platformBreakdown({ days: 3650, only: ['wechat'] });
  assert.equal(r.blocks.length, 1);
  assert.equal(r.blocks[0].platform, 'wechat');
});

test('分栏：环比在只有一周数据时算出 null 而不是瞎比', () => {
  const r = platformBreakdown({ days: 3650 });
  for (const b of r.blocks) {
    if (b.wow.lastWeek == null) {
      assert.equal(b.wow.change, null);
      assert.equal(b.wow.text, '–');
      assert.equal(b.wow.direction, null);
    }
  }
});

test('分栏：任何字段都不出现 NaN 或 Infinity', () => {
  const r = platformBreakdown({ days: 3650 });
  const walk = (obj, path = '') => {
    for (const [k, v] of Object.entries(obj)) {
      const at = `${path}.${k}`;
      if (typeof v === 'number') {
        assert.equal(Number.isNaN(v), false, `${at} 是 NaN`);
        assert.equal(Number.isFinite(v), true, `${at} 是 Infinity`);
      } else if (v && typeof v === 'object') {
        walk(v, at);
      }
    }
  };
  walk(r);
});

after(cleanup);
