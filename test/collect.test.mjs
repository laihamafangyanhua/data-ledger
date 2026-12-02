// 采集层单测：校验器 + 注册表 + 调度
// 用假适配器验证"失败不写脏数据"这条纪律是否真的成立
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePosts, validateFollowers, ValidationError, EmptyResult } from '../src/collect/validate.mjs';
import { register, get, all, ids, _reset } from '../src/collect/registry.mjs';
import { collectOne, collectAll } from '../src/collect/runner.mjs';
import { db } from '../src/db/index.mjs';

// ---------------------------------------------------- 作品校验

const okPost = {
  postId: 'v001',
  title: '测试作品',
  url: 'https://example.com/v/1',
  publishedAt: '2026-11-01T10:00:00Z',
  views: 100,
  likes: 10,
  comments: 2,
  favorites: 5,
  shares: 1,
};

test('校验：合法数据通过', () => {
  assert.doesNotThrow(() => validatePosts([okPost]));
});

test('校验：空数组通过（真空账号是合法的）', () => {
  assert.doesNotThrow(() => validatePosts([]));
});

test('校验：非数组被拒', () => {
  assert.throws(() => validatePosts('not array'), ValidationError);
});

test('校验：缺 postId 被拒', () => {
  assert.throws(() => validatePosts([{ ...okPost, postId: '' }]), ValidationError);
});

test('校验：postId 重复被拒', () => {
  assert.throws(() => validatePosts([okPost, okPost]), ValidationError);
});

test('校验：标题格式不对被拒', () => {
  assert.throws(() => validatePosts([{ ...okPost, title: null }]), ValidationError);
});

test('校验：空标题放行（视频号读不到标题时显示「无标题」）', () => {
  assert.doesNotThrow(() => validatePosts([{ ...okPost, title: '' }], { platform: 'channels' }));
  assert.doesNotThrow(() => validatePosts([{ ...okPost, title: '  ' }], { platform: 'channels' }));
});

test('校验：视频号 export/... 内部 ID 当标题被拒', () => {
  assert.throws(
    () => validatePosts([{ ...okPost, postId: 'export/abc', title: 'export/abc' }], { platform: 'channels' }),
    ValidationError
  );
  assert.throws(
    () => validatePosts([{ ...okPost, title: 'export/UzFfA' }], { platform: 'channels' }),
    ValidationError
  );
});

test('校验：抖音标题回退成数字 postId 仍放行（既有约定，不能一刀切）', () => {
  assert.doesNotThrow(() =>
    validatePosts([{ ...okPost, postId: '7300000000000000001', title: '7300000000000000001' }], { platform: 'douyin' })
  );
});

test('校验：链接不是 http(s) 被拒', () => {
  assert.throws(() => validatePosts([{ ...okPost, url: 'ftp://x' }]), ValidationError);
});

test('校验：发布时间无法解析被拒', () => {
  assert.throws(() => validatePosts([{ ...okPost, publishedAt: '昨天下午' }]), ValidationError);
});

test('校验：负数播放被拒', () => {
  assert.throws(() => validatePosts([{ ...okPost, views: -5 }]), ValidationError);
});

test('校验：小数播放被拒', () => {
  assert.throws(() => validatePosts([{ ...okPost, views: 1.5 }]), ValidationError);
});

test('校验：null 指标允许（平台没给）', () => {
  assert.doesNotThrow(() =>
    validatePosts([{ ...okPost, shares: null, favorites: null }])
  );
});

test('校验：公众号的 shares 为 null 能通过', () => {
  assert.doesNotThrow(() =>
    validatePosts([{ ...okPost, kind: 'article', shares: null }])
  );
});

// ---------------------------------------------------- 粉丝校验

test('粉丝校验：合法数据通过', () => {
  assert.doesNotThrow(() =>
    validateFollowers({ total: 1000, history: [{ day: '2026-11-29', total: 990, gain: 10 }] })
  );
});

test('粉丝校验：总数缺失被拒', () => {
  assert.throws(() => validateFollowers({ history: [] }), ValidationError);
});

test('粉丝校验：日期格式不对被拒', () => {
  assert.throws(
    () => validateFollowers({ total: 100, history: [{ day: '11月29日', total: 99 }] }),
    ValidationError
  );
});

test('粉丝校验：负增长允许（掉粉）', () => {
  assert.doesNotThrow(() =>
    validateFollowers({ total: 900, history: [{ day: '2026-11-29', total: 950, gain: -50 }] })
  );
});

// ---------------------------------------------------- 注册表

test('注册表：能注册并取回', () => {
  _reset();
  const a = {
    id: 'test1', name: '测试1', kind: 'video',
    checkLogin: async () => ({ ok: true }),
    listPosts: async () => [],
    getFollowers: async () => ({ total: 0, history: [] }),
  };
  register(a);
  assert.equal(get('test1'), a);
  assert.deepEqual(ids(), ['test1']);
});

test('注册表：缺方法被拒', () => {
  _reset();
  assert.throws(
    () => register({ id: 'bad', name: 'x', checkLogin: async () => ({}) }),
    /缺方法/
  );
});

test('注册表：重复注册被拒', () => {
  _reset();
  const a = {
    id: 'dup', name: 'x', kind: 'video',
    checkLogin: async () => ({ ok: true }),
    listPosts: async () => [],
    getFollowers: async () => ({ total: 0 }),
  };
  register(a);
  assert.throws(() => register(a), /重复注册/);
});

// ---------------------------------------------------- 调度：失败不写脏数据

function fakeBrowser() {
  return { open: async () => 1, eval: async () => null, close: async () => {}, sleep: async () => {} };
}

test('调度：未登录时明确返回 not_logged_in，不抛异常', async () => {
  const adapter = {
    id: 'nologin', name: 'x', kind: 'video',
    checkLogin: async () => ({ ok: false, reason: '未登录' }),
    listPosts: async () => [okPost],
    getFollowers: async () => ({ total: 0 }),
  };
  const r = await collectOne(adapter, fakeBrowser());
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not_logged_in');
});

test('调度：数据校验不过时整批失败，不落库', async () => {
  const adapter = {
    id: 'baddata', name: 'x', kind: 'video',
    checkLogin: async () => ({ ok: true }),
    listPosts: async () => [{ ...okPost, views: -1 }],
    getFollowers: async () => ({ total: 0 }),
  };
  const r = await collectOne(adapter, fakeBrowser());
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'invalid');
});

test('调度：EmptyResult 能区分"真空"和"没加载"', async () => {
  const adapter = {
    id: 'empty', name: 'x', kind: 'video',
    checkLogin: async () => ({ ok: true }),
    listPosts: async () => {
      throw new EmptyResult('没加载出来', { reason: 'not_loaded' });
    },
    getFollowers: async () => ({ total: 0 }),
  };
  const r = await collectOne(adapter, fakeBrowser());
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not_loaded');
});

test('调度：正常数据能成功落库', async () => {
  const adapter = {
    id: 'good', name: 'x', kind: 'video',
    checkLogin: async () => ({ ok: true }),
    listPosts: async () => [okPost],
    getFollowers: async () => ({ total: 500, history: [] }),
  };
  const r = await collectOne(adapter, fakeBrowser());
  assert.equal(r.ok, true);
  assert.equal(r.posts, 1);
  assert.equal(r.followers, 500);
});

test('调度：Chrome 启动失败要写平台错误，并记 batch-failed', async () => {
  _reset();
  register({
    id: 'launchfail', name: 'x', kind: 'video',
    checkLogin: async () => ({ ok: true }),
    listPosts: async () => [okPost],
    getFollowers: async () => ({ total: 0 }),
  });
  try {
    const r = await collectAll({
      browser: {
        launch: async () => { throw new Error('Chrome 起不来'); },
        shutdown: async () => {},
      },
      only: ['launchfail'],
    });
    assert.equal(r.results[0].ok, false);
    assert.equal(r.results[0].reason, 'browser');
    assert.equal(
      db.prepare("SELECT last_error FROM platforms WHERE id='launchfail' AND account_id='default'").get().last_error,
      'Chrome 起不来'
    );
    assert.ok(db.prepare("SELECT id FROM logs WHERE action='batch-failed' ORDER BY id DESC LIMIT 1").get());
  } finally {
    for (const table of ['posts', 'post_stats', 'account_daily', 'followers']) {
      db.prepare(`DELETE FROM ${table} WHERE platform='launchfail'`).run();
    }
    db.prepare("DELETE FROM platforms WHERE id='launchfail'").run();
  }
});

test('调度：部分成功记 batch-partial，不能冒充整天采集完成', async () => {
  _reset();
  register({
    id: 'partial_good', name: 'x', kind: 'video',
    checkLogin: async () => ({ ok: true }),
    listPosts: async () => [okPost],
    getFollowers: async () => ({ total: 0 }),
  });
  register({
    id: 'partial_bad', name: 'x', kind: 'video',
    checkLogin: async () => ({ ok: false, reason: '未登录' }),
    listPosts: async () => [okPost],
    getFollowers: async () => ({ total: 0 }),
  });
  try {
    const r = await collectAll({
      browser: { launch: async () => {}, shutdown: async () => {} },
      only: ['partial_good', 'partial_bad'],
    });
    assert.equal(r.results.filter((x) => x.ok).length, 1);
    assert.equal(r.results.length, 2);
    assert.ok(db.prepare("SELECT id FROM logs WHERE action='batch-partial' ORDER BY id DESC LIMIT 1").get());
  } finally {
    for (const table of ['posts', 'post_stats', 'account_daily', 'followers']) {
      db.prepare(`DELETE FROM ${table} WHERE platform IN ('partial_good','partial_bad')`).run();
    }
    db.prepare("DELETE FROM platforms WHERE id IN ('partial_good','partial_bad')").run();
  }
});
