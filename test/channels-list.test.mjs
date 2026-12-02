// 视频号列表采集测试（2026-12-01 平台改版后：分页 + Vue2 卡片数据）
//
// 改版实测结构：
//   - 顶页 SPA 点「内容管理 → 视频」进列表（深链 post/list 会被弹回顶页）
//   - 列表在 wujie-app shadowRoot 里，DIV.post-feed-item 挂 Vue2 __vue__，
//     _data.post 给原始整数（readCount 46511 而不是页面上的"4.7万"）+ 稳定 objectId
//   - 分页：每页 20 条 + "下一页"锚点，末页锚点消失；页签「视频 (N)」给总数
// 完整性判据：没有"下一页"且 去重条数 === 页签总数，否则抛错不保存。

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import channels, {
  NAV_CLICK, NEXT_CLICK, READ_PAGE, parseTabTotal, mapFeed, completion,
} from '../src/collect/platforms/channels.mjs';
import { EmptyResult, ValidationError } from '../src/collect/validate.mjs';

const PAST = 1764000000;

function raw(id, over = {}) {
  return { id, title: `作品${id}`, create: PAST, read: 100, like: 10, comment: 1, fwd: 2, fav: 3, ...over };
}

function page(ids, { next = false, total = null, over = {} } = {}) {
  const items = ids.map((id) => raw(id, over[id] || {}));
  return { items, next, total, signature: ids.join('~') };
}

// ---------------------------------------------------------------- 纯函数

test('parseTabTotal：页签「视频 (140)」→ 140；读不到 → null', () => {
  assert.equal(parseTabTotal('内容管理 视频 (140) 动态'), 140);
  assert.equal(parseTabTotal('视频(3)'), 3);
  assert.equal(parseTabTotal('没有页签'), null);
  assert.equal(parseTabTotal(null), null);
});

test('mapFeed：原始整数原样入库，fav→收藏、fwd→分享，url 留空', () => {
  const { post } = mapFeed(raw('export/abc', { read: 46511 }));
  assert.equal(post.postId, 'export/abc');
  assert.equal(post.views, 46511);
  assert.equal(post.likes, 10);
  assert.equal(post.comments, 1);
  assert.equal(post.shares, 2);
  assert.equal(post.favorites, 3);
  assert.equal(post.url, '');
  assert.equal(post.kind, 'video');
  assert.equal(post.publishedAt, new Date(PAST * 1000).toISOString());
});

test('mapFeed：平台没给的指标是 null，绝不填 0', () => {
  const { post } = mapFeed(raw('a', { like: null, fav: null }));
  assert.equal(post.likes, null);
  assert.equal(post.favorites, null);
  assert.equal(post.views, 100);
});

test('mapFeed：全 null / 缺 ID / 负数 / 小数 / 缩写字符串 → 报错', () => {
  assert.match(mapFeed(raw('a', { read: null, like: null, comment: null, fwd: null, fav: null })).error, /一个指标都没读到/);
  assert.match(mapFeed({ title: 'x' }).error, /缺 ID/);
  assert.match(mapFeed(raw('a', { read: -1 })).error, /格式已变化/);
  assert.match(mapFeed(raw('a', { read: 1.5 })).error, /格式已变化/);
  assert.match(mapFeed(raw('a', { read: '4.7万' })).error, /格式已变化/);
});

test('mapFeed：纯数字字符串收编；未来发布时间跳过；标题压空白截 120', () => {
  assert.equal(mapFeed(raw('a', { read: '123' })).post.views, 123);
  assert.equal(mapFeed(raw('a', { create: Math.floor(Date.now() / 1000) + 86400 })).skip, true);
  const { post } = mapFeed(raw('a', { title: '  第一行\n  第二行  ' }));
  assert.equal(post.title, '第一行 第二行');
  assert.equal(mapFeed(raw('a', { title: 'x'.repeat(300) })).post.title.length, 120);
  assert.equal(mapFeed(raw('a', { create: 'bad' })).post.publishedAt, null);
});

test('mapFeed：没标题就留空（界面显示无标题），绝不拿 export/... 作品 ID 冒充标题', () => {
  const { post } = mapFeed(raw('export/abc', { title: '' }));
  assert.equal(post.title, '');
  assert.notEqual(post.title, post.postId);
});

test('completion：有下一页 → continue；末页条数对得上 → complete；对不上/没总数 → fail', () => {
  assert.equal(completion({ next: true, unique: 5, total: 140 }), 'continue');
  assert.equal(completion({ next: false, unique: 140, total: 140 }), 'complete');
  assert.equal(completion({ next: false, unique: 139, total: 140 }), 'fail');
  assert.equal(completion({ next: false, unique: 140, total: null }), 'fail');
});

// ---------------------------------------------------------------- READ_PAGE（vm 跑页面脚本）

function runRead({ cards = [], anchors = [], hiddenAnchors = [], bodyText = '', textContent = '' }) {
  const mkPag = (list, visible) => ({
    getClientRects: () => (visible ? [{}] : []),
    querySelectorAll: (sel) => (sel === 'a' ? list : []),
  });
  const pags = [mkPag(anchors, true), mkPag(hiddenAnchors, false)];
  const root = {
    textContent,
    innerText: bodyText,
    querySelectorAll: (sel) => (sel === '.post-feed-item' ? cards : sel === '.weui-desktop-pagination' ? pags : []),
    querySelector: (sel) => (sel === '.app-body' ? { innerText: bodyText } : null),
  };
  const document = { querySelector: (sel) => (sel === 'wujie-app' ? { shadowRoot: root } : null) };
  return vm.runInNewContext(READ_PAGE, { document });
}

const vueCard = (post) => ({ __vue__: { _data: { post } } });
const nextAnchor = (disabled = false) => ({ innerText: '下一页', className: disabled ? 'weui-desktop-btn disabled' : 'weui-desktop-btn' });

test('READ_PAGE：Vue _data.post 取最小字段集 + 页签总数 + 下一页状态', () => {
  const r = runRead({
    cards: [vueCard({ objectId: 'export/a', desc: { title: '标题' }, createTime: PAST, readCount: 46511, likeCount: 10, commentCount: 1, forwardCount: 2, favCount: 3 })],
    anchors: [nextAnchor()],
    bodyText: '视频 (140)',
  });
  assert.deepEqual(JSON.parse(JSON.stringify(r.items)), [{ id: 'export/a', title: '标题', create: PAST, read: 46511, like: 10, comment: 1, fwd: 2, fav: 3 }]);
  assert.equal(r.next, true);
  assert.equal(r.total, 140);
  assert.equal(r.signature, 'export/a');
});

test('READ_PAGE：$props.post 兜底；objectId 缺失回退 exportId', () => {
  const r = runRead({ cards: [{ __vue__: { $props: { post: { exportId: 'x1', readCount: 5 } } } }] });
  assert.equal(r.items[0].id, 'x1');
});

test('READ_PAGE：desc.title 为空时依次用 desc.description / 卡片文字，不拿 export ID 当标题', () => {
  const r1 = runRead({
    cards: [vueCard({ objectId: 'export/a', desc: { title: '', description: '真正的视频文案' }, readCount: 9 })],
  });
  assert.equal(r1.items[0].title, '真正的视频文案');

  const r2 = runRead({
    cards: [{ __vue__: { _data: { post: { objectId: 'export/b', desc: {}, readCount: 9 } } }, innerText: '卡片里的文案\n2026-11-25\n9' }],
  });
  assert.equal(r2.items[0].title, '卡片里的文案');
});

test('READ_PAGE：卡片读不到 Vue 数据 / 缺 ID → 明确报错，不猜', () => {
  assert.match(runRead({ cards: [{}] }).error, /读不到 Vue 数据/);
  assert.match(runRead({ cards: [vueCard({ readCount: 5 })] }).error, /ID 读不到/);
});

test('READ_PAGE：空列表文案 → empty；没渲染出来 → null', () => {
  const e = runRead({ textContent: '暂无视频' });
  assert.equal(e.empty, true);
  assert.equal(e.total, 0);
  assert.equal(runRead({ textContent: '加载中' }), null);
});

test('READ_PAGE：末页"下一页"带 disabled → next=false', () => {
  const r = runRead({ cards: [vueCard({ objectId: 'a', readCount: 1 })], anchors: [nextAnchor(true)] });
  assert.equal(r.next, false);
});

test('READ_PAGE：末页可见分页没有"下一页"，隐藏合集分页的"下一页"不算数', () => {
  const r = runRead({
    cards: [vueCard({ objectId: 'a', readCount: 1 })],
    anchors: [],
    hiddenAnchors: [nextAnchor()],
    bodyText: '视频 (140)',
  });
  assert.equal(r.next, false);
  assert.equal(r.total, 140);
});

// NEXT_CLICK 同样只认可见分页（vm 里假 MouseEvent 记录点到了谁）
function runNext({ anchors = [], hiddenAnchors = [], visible = true } = {}) {
  const clicked = [];
  const mk = (list) => list.map((a) => ({ ...a, dispatchEvent() { clicked.push(a); } }));
  const mkPag = (list, vis) => ({
    getClientRects: () => (vis ? [{}] : []),
    querySelectorAll: (sel) => (sel === 'a' ? mk(list) : []),
  });
  const pags = [mkPag(anchors, visible), mkPag(hiddenAnchors, false)];
  const root = { querySelectorAll: (sel) => (sel === '.weui-desktop-pagination' ? pags : []) };
  const document = { querySelector: (sel) => (sel === 'wujie-app' ? { shadowRoot: root } : null) };
  const ok = vm.runInNewContext(NEXT_CLICK, { document, MouseEvent: class {}, window: {} });
  return { ok, clicked };
}

test('NEXT_CLICK：点可见分页的"下一页"；末页只剩隐藏合集分页的 → 不点、返回 false', () => {
  const a = nextAnchor();
  const r1 = runNext({ anchors: [a], hiddenAnchors: [nextAnchor()] });
  assert.equal(r1.ok, true);
  assert.equal(r1.clicked.length, 1);
  const r2 = runNext({ anchors: [], hiddenAnchors: [nextAnchor()] });
  assert.equal(r2.ok, false);
  assert.equal(r2.clicked.length, 0);
  assert.equal(runNext({ anchors: [nextAnchor()], visible: false }).ok, false);
});

// ---------------------------------------------------------------- listPosts（假浏览器走全流程）

function fakeBrowser({ state = 'ok', nav = true, pages, nextOk = true } = {}) {
  let reads = 0;
  const calls = { nav: 0, next: 0, close: 0, open: 0 };
  return {
    calls,
    async open() { calls.open++; return 1; },
    async waitFor() { return state; },
    async eval(tab, expr) {
      if (expr.includes('popup_menu')) { calls.nav++; return nav; }
      if (expr.includes('next.dispatchEvent')) { calls.next++; return nextOk; }
      if (expr.includes('signature:')) {
        const p = typeof pages === 'function' ? pages(reads) : pages[Math.min(reads, pages.length - 1)];
        reads++;
        return p;
      }
      throw new Error(`未预期的页面脚本: ${expr.slice(0, 60)}`);
    },
    async sleep() {},
    async close() { calls.close++; },
  };
}

test('listPosts：两页翻满、末页无下一页且条数=页签总数 → 完整入库', async () => {
  const b = fakeBrowser({ pages: [page(['a', 'b'], { next: true, total: 3 }), page(['c'], { total: 3 })] });
  const posts = await channels.listPosts(b);
  assert.deepEqual(posts.map((p) => p.postId), ['a', 'b', 'c']);
  assert.equal(b.calls.nav, 1, 'SPA 导航只点一次');
  assert.equal(b.calls.next, 1);
  assert.equal(b.calls.close, 1);
});

test('listPosts：跨页重复 ID 去重，总数按去重后算', async () => {
  const b = fakeBrowser({ pages: [page(['a', 'b'], { next: true, total: 3 }), page(['b', 'c'], { total: 3 })] });
  const posts = await channels.listPosts(b);
  assert.deepEqual(posts.map((p) => p.postId), ['a', 'b', 'c']);
});

test('listPosts：末页条数对不上页签总数 → 抛错不保存半截', async () => {
  const b = fakeBrowser({ pages: [page(['a', 'b'], { total: 5 })] });
  await assert.rejects(() => channels.listPosts(b), /条数对不上/);
  assert.equal(b.calls.close, 1);
});

test('listPosts：读不到页签总数且没有下一页 → 抛错（不许猜完整）', async () => {
  const b = fakeBrowser({ pages: [page(['a'])] });
  await assert.rejects(() => channels.listPosts(b), /条数对不上/);
});

test('listPosts：还有下一页但按钮点不动 → 抛错', async () => {
  const b = fakeBrowser({ pages: [page(['a'], { next: true, total: 9 })], nextOk: false });
  await assert.rejects(() => channels.listPosts(b), /点不动/);
  assert.equal(b.calls.close, 1);
});

test('listPosts：点了下一页但内容一直不变 → 抛错，不保存半截', async () => {
  const b = fakeBrowser({ pages: [page(['a', 'b'], { next: true, total: 9 })] });
  await assert.rejects(() => channels.listPosts(b), /翻页后没有新内容/);
  assert.equal(b.calls.close, 1);
});

test('listPosts：翻满 100 页仍没到底 → 抛错', async () => {
  const b = fakeBrowser({ pages: (n) => page([`p${n}`], { next: true }) });
  await assert.rejects(() => channels.listPosts(b), /翻满 100 页/);
  assert.equal(b.calls.close, 1);
});

test('listPosts：空账号 → EmptyResult(no_content)，不是报错也不是假完整', async () => {
  const b = fakeBrowser({ pages: [{ items: [], empty: true, next: false, total: 0, signature: '' }] });
  await assert.rejects(() => channels.listPosts(b), (e) => e instanceof EmptyResult && e.reason === 'no_content');
});

test('listPosts：卡片 Vue 数据读不到 → ValidationError 整批不保存', async () => {
  const b = fakeBrowser({ pages: [{ error: '视频号卡片读不到 Vue 数据（页面结构已改版）' }] });
  await assert.rejects(() => channels.listPosts(b), ValidationError);
});

test('listPosts：单条指标全 null → ValidationError 整批不保存', async () => {
  const b = fakeBrowser({
    pages: [page(['a', 'b'], { total: 2, over: { b: { read: null, like: null, comment: null, fwd: null, fav: null } } })],
  });
  await assert.rejects(() => channels.listPosts(b), ValidationError);
});

test('listPosts：未登录 / 顶页没渲染 / 导航点不到 → 各自明确抛错', async () => {
  await assert.rejects(() => channels.listPosts(fakeBrowser({ state: 'need_login', pages: [] })), /未登录/);
  await assert.rejects(() => channels.listPosts(fakeBrowser({ state: '', pages: [] })), /顶页没渲染/);
  await assert.rejects(() => channels.listPosts(fakeBrowser({ nav: false, pages: [] })), /导航未识别/);
});

test('listPosts：未来发布的作品跳过，但完整性仍按平台总数核对', async () => {
  const future = Math.floor(Date.now() / 1000) + 86400;
  const b = fakeBrowser({ pages: [page(['a', 'b'], { total: 2, over: { b: { create: future } } })] });
  const posts = await channels.listPosts(b);
  assert.deepEqual(posts.map((p) => p.postId), ['a']);
});

// ---------------------------------------------------------------- getFollowers

test('getFollowers：顶页 light DOM 精确数 / 万缩写都能读；读不到必须抛错不写 0', async () => {
  const mk = (text) => ({
    async open() { return 1; },
    async eval() { return text; },
    async close() {},
    async sleep() {},
  });
  assert.equal((await channels.getFollowers(mk('视频号ID：sph_x 关注者2662'))).total, 2662);
  assert.equal((await channels.getFollowers(mk('关注者 1.2万'))).total, 12000);
  await assert.rejects(() => channels.getFollowers(mk('页面改版了')), /没读到/);
});