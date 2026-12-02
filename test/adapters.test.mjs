// 适配器契约测试：不连真平台，只验证"适配器产出的结构能被校验器接受、能落库"
//
// 为什么需要这个：适配器里的解析逻辑写在页面字符串里，Node 侧测不到。
// 但"返回结构对不对"是能测的——这是适配器和框架之间唯一的契约。
// 一旦某个适配器忘了 shares: null 或者 postId 不是字符串，这里立刻炸。
//
// 真平台的解析逻辑无法自动测，只能人工跑一次看结果（见 AGENTS.md 的校准流程）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePosts, validateFollowers } from '../src/collect/validate.mjs';

/** 各平台适配器"应该"产出的样例结构。改适配器返回值时必须同步改这里 */
const SAMPLES = {
  douyin: [
    {
      postId: '7300000000000000001',
      title: '打工人养胃指南',
      url: 'https://www.douyin.com/video/7300000000000000001',
      publishedAt: '2026-11-20T02:30:00.000Z',
      kind: 'video',
      views: 12345, likes: 678, comments: 90, favorites: 123, shares: 45,
      extra: {},
    },
  ],
  wechat: [
    {
      // 唯一键必须是 msgid + itemidx 组合
      postId: '1000000001_1',
      title: '肠道菌群自测清单',
      url: 'https://mp.weixin.qq.com/s/abcdefg',
      publishedAt: '2026-11-18T01:00:00.000Z',
      kind: 'article',
      views: 5200, likes: 88, comments: 12, favorites: 33,
      shares: null,          // 公众号不给转发数
      extra: { appmsgid: '1000000001' },
    },
  ],
  xhs: [
    {
      postId: '65f0a1b2c3d4e5f6a7b8c9d0',
      title: '轻断食踩坑实录',
      url: 'https://www.xiaohongshu.com/explore/65f0a1b2c3d4e5f6a7b8c9d0',
      publishedAt: '2026-11-22T12:00:00.000Z',
      kind: 'video',
      views: 8900, likes: 234, comments: 56, favorites: 78, shares: 9,
      extra: { rawStats: ['8900', '56', '234', '78', '9'] },
    },
  ],
  channels: [
    {
      // 稳定作品 ID，直接保留 Vue 卡片数据里的 objectId（export/ 开头）
      postId: 'export/65f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0',
      title: '三分钟看懂肠道菌群',
      url: '',                 // 视频号没有公开单条链接，允许空
      publishedAt: '2026-11-25T10:00:00.000Z',
      kind: 'video',
      views: 3100, likes: 42, comments: 7,
      favorites: 6,
      shares: 15,
      extra: {},
    },
  ],
};

const FOLLOWER_SAMPLES = {
  douyin: { total: 12800, history: [] },
  wechat: { total: 3400, history: [] },
  xhs: {
    total: 5600,
    history: [{ day: '2026-11-29', total: 5580, gain: 20, loss: 3 }],
  },
  channels: {
    total: 980,
    // 视频号粉丝页只有日期，没有逐日新增，允许只有 day
    history: [{ day: '2026-11-28' }, { day: '2026-11-29' }],
  },
};

for (const [platform, rows] of Object.entries(SAMPLES)) {
  test(`${platform} 适配器产出能通过作品校验`, () => {
    assert.doesNotThrow(() => validatePosts(rows, { platform }));
  });

  test(`${platform} 适配器产出能通过粉丝校验`, () => {
    assert.doesNotThrow(() => validateFollowers(FOLLOWER_SAMPLES[platform], { platform }));
  });

  test(`${platform} 的 postId 是字符串且非空`, () => {
    for (const r of rows) {
      assert.equal(typeof r.postId, 'string');
      assert.ok(r.postId.length > 0);
    }
  });

  test(`${platform} 的五个指标要么是非负整数要么是 null`, () => {
    for (const r of rows) {
      for (const f of ['views', 'likes', 'comments', 'favorites', 'shares']) {
        const v = r[f];
        assert.ok(
          v === null || (Number.isSafeInteger(v) && v >= 0),
          `${platform}.${f} 应是非负整数或 null，实际：${JSON.stringify(v)}`
        );
      }
    }
  });
}

// ---------------------------------------------------- 平台特性断言

test('公众号的 shares 必须是 null，不能是 0', () => {
  for (const r of SAMPLES.wechat) {
    assert.equal(r.shares, null);
  }
});

test('公众号一次群发多篇时 ID 不冲突', () => {
  // 同一个 msgid、不同 itemidx 必须产生不同的 postId
  const multi = [
    { ...SAMPLES.wechat[0], postId: '1000000001_1' },
    { ...SAMPLES.wechat[0], postId: '1000000001_2' },
  ];
  assert.doesNotThrow(() => validatePosts(multi, { platform: 'wechat' }));

  // 如果误用 appmsgid 当唯一键，这里会抛"ID 重复"
  const wrong = [
    { ...SAMPLES.wechat[0], postId: '1000000001' },
    { ...SAMPLES.wechat[0], postId: '1000000001' },
  ];
  assert.throws(() => validatePosts(wrong, { platform: 'wechat' }), /ID 重复/);
});

test('抖音标题为空时会回退成 postId，不会校验失败', () => {
  // 适配器里有 `video.desc || id` 的兜底，这里确认兜底后的结果能过校验
  const noTitle = [{ ...SAMPLES.douyin[0], title: SAMPLES.douyin[0].postId }];
  assert.doesNotThrow(() => validatePosts(noTitle, { platform: 'douyin' }));
});

test('小红书的 rawStats 保留原始文本，方便出问题时追溯', () => {
  for (const r of SAMPLES.xhs) {
    assert.ok(Array.isArray(r.extra.rawStats));
    assert.equal(r.extra.rawStats.length, 5);
  }
});

test('视频号收藏数非空时保留为数值', () => {
  for (const r of SAMPLES.channels) {
    assert.equal(typeof r.favorites, 'number');
  }
});

test('视频号允许没有公开链接（url 为空字符串能过校验）', () => {
  assert.doesNotThrow(() => validatePosts(SAMPLES.channels, { platform: 'channels' }));
});

test('视频号的 postId 保留平台 objectId，不另造哈希', () => {
  for (const r of SAMPLES.channels) {
    assert.match(r.postId, /^export\//);
  }
});

// ---------------------------------------------------- 注册表：四个平台都在

test('适配器注册表：四个平台都已实现', async () => {
  const { ADAPTERS } = await import('../src/collect/platforms/index.mjs');
  const ids = ADAPTERS.map((a) => a.id).sort();
  assert.deepEqual(ids, ['channels', 'douyin', 'wechat', 'xhs']);
});

test('适配器注册表：每个都实现了三个必需方法', async () => {
  const { ADAPTERS } = await import('../src/collect/platforms/index.mjs');
  for (const a of ADAPTERS) {
    for (const m of ['checkLogin', 'listPosts', 'getFollowers']) {
      assert.equal(typeof a[m], 'function', `${a.id} 缺方法 ${m}`);
    }
    assert.ok(a.name && a.name !== a.id, `${a.id} 缺中文名`);
    assert.ok(['video', 'article'].includes(a.kind), `${a.id} 的 kind 不合法：${a.kind}`);
    assert.ok(/^https:\/\//.test(a.loginUrl || ''), `${a.id} 的 loginUrl 必须是 https`);
  }
});

test('适配器注册表：只有视频号是实验性，别的不能乱标', async () => {
  const { ADAPTERS } = await import('../src/collect/platforms/index.mjs');
  const experimental = ADAPTERS.filter((a) => a.experimental).map((a) => a.id);
  assert.deepEqual(experimental, ['channels']);
});

test('适配器注册表：公众号的 kind 是 article，其余是 video', async () => {
  const { ADAPTERS } = await import('../src/collect/platforms/index.mjs');
  for (const a of ADAPTERS) {
    assert.equal(a.kind, a.id === 'wechat' ? 'article' : 'video', `${a.id} 的 kind 不对`);
  }
});

// 回归：曾经只把适配器注册到内存、没写进 platforms 表，
// 结果界面"采集状态"只显示 3 个平台，视频号凭空消失，且要采过一次才出现。
test('适配器注册表：registerAll 会把所有平台写进 platforms 表', async () => {
  const { registerAll, ADAPTERS } = await import('../src/collect/platforms/index.mjs');
  const { listPlatforms } = await import('../src/db/index.mjs');

  registerAll();
  const inDb = listPlatforms().map((p) => p.id);
  for (const a of ADAPTERS) {
    assert.ok(inDb.includes(a.id), `平台 ${a.id}（${a.name}）没写进 platforms 表，界面会看不到它`);
  }
});

test('适配器注册表：registerAll 可重复调用，不会重复建行', async () => {
  const { registerAll } = await import('../src/collect/platforms/index.mjs');
  const { db } = await import('../src/db/index.mjs');

  registerAll();
  registerAll();
  registerAll();

  const n = db.prepare("SELECT COUNT(*) c FROM platforms WHERE id = 'channels'").get().c;
  assert.equal(n, 1, '重复注册不该产生重复的平台行');
});