// 翻页器单测：验证"宁可失败也不半截保存"这条纪律
// 用假 browser / 假页面模拟各种翻页异常
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paginate } from '../src/collect/paginate.mjs';
import { EmptyResult } from '../src/collect/validate.mjs';
import { detectDrift, verifyAgainstBaseline, calibrationReport } from '../src/collect/calibrate.mjs';

const fakeBrowser = { sleep: async () => {} };
// 假翻页：永远点得到
const next = async () => true;

/** 造一个按页返回数据的假 readPage */
function pages(list, { total = null } = {}) {
  let i = 0;
  return async () => {
    const p = list[Math.min(i, list.length - 1)];
    const isLast = i >= list.length - 1;
    i++;
    return {
      items: p,
      signature: p.map((x) => x.postId ?? x.id).join('|'),
      done: isLast && total == null,
      total,
    };
  };
}

// ---------------------------------------------------- 正常路径

test('翻页：单页读完', async () => {
  const readPage = pages([[{ id: 'a' }, { id: 'b' }]]);
  const r = await paginate({ browser: fakeBrowser, tab: 1, readPage, keyOf: (x) => x.id });
  assert.equal(r.length, 2);
});

test('翻页：多页拼接并去重', async () => {
  const readPage = pages([
    [{ id: 'a' }, { id: 'b' }],
    [{ id: 'b' }, { id: 'c' }],   // b 重复出现
    [{ id: 'd' }],
  ]);
  const r = await paginate({
    browser: fakeBrowser, tab: 1, readPage, gotoNext: next, keyOf: (x) => x.id,
  });
  assert.deepEqual(r.map((x) => x.id), ['a', 'b', 'c', 'd']);
});

test('翻页：不给 gotoNext 且未确认完整 → 抛错，不能只读第一页就冒充全量', async () => {
  const readPage = pages([[{ id: 'a' }], [{ id: 'b' }]]);
  await assert.rejects(
    () => paginate({ browser: fakeBrowser, tab: 1, readPage, keyOf: (x) => x.id }),
    /没有翻页能力且列表未确认完整/
  );
});

test('翻页：不给 gotoNext 但 total 已凑齐 → 正常返回', async () => {
  const readPage = async () => ({ items: [{ id: 'a' }], total: 1, done: false });
  const r = await paginate({ browser: fakeBrowser, tab: 1, readPage, keyOf: (x) => x.id });
  assert.deepEqual(r.map((x) => x.id), ['a']);
});

test('翻页：done 与 total 矛盾 → 抛错，不能保存半截', async () => {
  const readPage = async () => ({ items: [{ id: 'a' }], total: 2, done: true });
  await assert.rejects(
    () => paginate({ browser: fakeBrowser, tab: 1, readPage, keyOf: (x) => x.id }),
    /总数未齐/
  );
});

test('翻页：凑够 total 就停', async () => {
  const readPage = pages([[{ id: 'a' }, { id: 'b' }], [{ id: 'c' }]], { total: 2 });
  const r = await paginate({
    browser: fakeBrowser, tab: 1, readPage, gotoNext: next, keyOf: (x) => x.id,
  });
  assert.equal(r.length, 2);
});

// ---------------------------------------------------- 异常路径：必须抛错

test('翻页：翻页后内容没变必须抛错，不能当最后一页', async () => {
  const readPage = async () => {
    // 每一页都返回同样的内容 —— 模拟翻页按钮失效
    return { items: [{ id: 'a' }], signature: 'a', done: false };
  };
  await assert.rejects(
    () => paginate({
      browser: fakeBrowser, tab: 1, readPage, gotoNext: next,
      keyOf: (x) => x.id, maxPages: 5,
    }),
    /内容没有变化/
  );
});

test('翻页：签名重复出现（死循环）必须抛错', async () => {
  const seq = [['a'], ['b'], ['a']];
  let i = 0;
  const readPage = async () => {
    const ids = seq[Math.min(i, seq.length - 1)];
    i++;
    return { items: ids.map((x) => ({ id: x })), signature: ids.join(''), done: false };
  };
  await assert.rejects(
    () => paginate({
      browser: fakeBrowser, tab: 1, readPage, gotoNext: next,
      keyOf: (x) => x.id, maxPages: 5,
    }),
    /(内容没有变化|分页重复)/
  );
});

test('翻页：超过页数上限必须抛错', async () => {
  let n = 0;
  const readPage = async () => ({
    items: [{ id: 'x' + n }],
    signature: 'sig' + n++,
    done: false,
  });
  await assert.rejects(
    () => paginate({
      browser: fakeBrowser, tab: 1, readPage, gotoNext: next,
      keyOf: (x) => x.id, maxPages: 3,
    }),
    /超过 3 页/
  );
});

test('翻页：首屏就是空且平台说没内容 → EmptyResult no_content', async () => {
  const readPage = async () => ({ items: [], empty: true, done: true });
  await assert.rejects(
    () => paginate({ browser: fakeBrowser, tab: 1, readPage }),
    (e) => e instanceof EmptyResult && e.reason === 'no_content'
  );
});

test('翻页：首屏读不到内容 → EmptyResult not_loaded', async () => {
  const readPage = async () => null;
  await assert.rejects(
    () => paginate({ browser: fakeBrowser, tab: 1, readPage, settle: 200 }),
    (e) => e instanceof EmptyResult && e.reason === 'not_loaded'
  );
});

test('翻页：页面报错原样往上抛', async () => {
  const readPage = async () => ({ error: '未登录' });
  await assert.rejects(() => paginate({ browser: fakeBrowser, tab: 1, readPage }), /未登录/);
});

// ---------------------------------------------------- 校准：突变检测

test('校准：正常增长不报警', () => {
  const today = [{ postId: 'a', views: 1100, likes: 110 }];
  const prev = [{ postId: 'a', views: 1000, likes: 100 }];
  assert.deepEqual(detectDrift(today, prev), []);
});

test('校准：播放翻倍报警', () => {
  const today = [{ postId: 'a', views: 2000 }];
  const prev = [{ postId: 'a', views: 1000 }];
  const d = detectDrift(today, prev);
  assert.equal(d.length, 1);
  assert.equal(d[0].field, 'views');
  assert.equal(d[0].ratio, 2);
});

test('校准：字段减半报警', () => {
  const today = [{ postId: 'a', views: 500 }];
  const prev = [{ postId: 'a', views: 1000 }];
  const d = detectDrift(today, prev);
  assert.equal(d.length, 1);
  assert.equal(d[0].ratio, 0.5);
});

test('校准：基数太小不报警（1 变 2 不算翻倍）', () => {
  const today = [{ postId: 'a', likes: 2 }];
  const prev = [{ postId: 'a', likes: 1 }];
  assert.deepEqual(detectDrift(today, prev), []);
});

test('校准：新作品没有上期数据不报警', () => {
  const today = [{ postId: 'new', views: 9999 }];
  assert.deepEqual(detectDrift(today, []), []);
});

test('校准：null 不参与比较', () => {
  const today = [{ postId: 'a', views: null }];
  const prev = [{ postId: 'a', views: 1000 }];
  assert.deepEqual(detectDrift(today, prev), []);
});

// ---------------------------------------------------- 校准：基线比对

test('校准：没有基线时 needsManualCheck 为 true', () => {
  const r = calibrationReport([{ postId: 'a', views: 100 }], null);
  assert.equal(r.baselineChecked, 0);
  assert.equal(r.needsManualCheck, true);
});

test('校准：基线比对只认"不能比基线小"', () => {
  // 没有基线文件时，checked 为 0；这里验证逻辑不抛错即可
  const r = verifyAgainstBaseline([{ postId: 'x', views: 1 }]);
  assert.equal(r.checked, 0);
  assert.deepEqual(r.mismatches, []);
});