// 前端渲染测试
//
// 为什么要在 Node 里测前端模块：
//   用户明确提过两个问题：
//     1. "完全没有量化分析数据可视化的感觉"
//     2. "这几个平台的数据都不一样，使用展示界面的也应该好好设计下"
//   这两个都是**渲染层**的问题，只测数据库测不出来。
//   viz.mjs / panels.mjs / insights.mjs 都是纯函数（返回 HTML 字符串），
//   不碰 DOM，可以直接在 Node 里断言。
//
// 守什么：
//   1. 没有数据时不能画出"看起来有数据"的东西
//   2. 平台卡绝不显示该平台没有的指标
//   3. 任何输出里不能出现 NaN / undefined / Infinity

import test from 'node:test';
import assert from 'node:assert/strict';
import fsSync from 'node:fs';

const { niceMax, sparkline, bars, stackBar, ring, rankBars } = await import('../ui/viz.mjs');
const { platformCard, platformGrid, metricMatrixTable } = await import('../ui/panels.mjs');
const { analysisSection } = await import('../ui/insights.mjs');

/** 断言一段 HTML 里没有 NaN / undefined / Infinity */
function assertClean(html, label) {
  assert.equal(/NaN/.test(html), false, `${label} 出现 NaN`);
  assert.equal(/undefined/.test(html), false, `${label} 出现 undefined`);
  assert.equal(/Infinity/.test(html), false, `${label} 出现 Infinity`);
  assert.equal(/\[object Object\]/.test(html), false, `${label} 出现 [object Object]`);
}

// ------------------------------------------------------------ niceMax

test('niceMax：把难看的数字取整成好读的刻度', () => {
  assert.equal(niceMax(37842), 40000);
  assert.equal(niceMax(1234), 1500);
  assert.equal(niceMax(95), 100);
  assert.equal(niceMax(1), 1);
  // 0 和负数不能算出 0 或负数（会让 Y 轴除零）
  assert.equal(niceMax(0), 1);
  assert.equal(niceMax(-5), 1);
});

test('niceMax：结果永远大于等于输入', () => {
  for (const v of [1, 3, 7, 15, 99, 101, 999, 1001, 55555, 1e6]) {
    assert.ok(niceMax(v) >= v, `niceMax(${v}) = ${niceMax(v)} 应 >= ${v}`);
  }
});

// ------------------------------------------------------------ sparkline

test('折线：少于 2 个数据点不画图，只提示', () => {
  const one = sparkline([{ day: '2026-01-01', total: 100 }], '#000');
  assert.equal(/<svg/.test(one), false, '一个点不该画折线');
  assert.match(one, /攒够/);

  const none = sparkline([], '#000');
  assert.equal(/<svg/.test(none), false);
  assertClean(none, '空折线');
});

test('折线：null 值被跳过，不当作 0', () => {
  const s = sparkline(
    [
      { day: '2026-01-01', total: 100 },
      { day: '2026-01-02', total: null },
      { day: '2026-01-03', total: 300 },
    ],
    '#000'
  );
  assert.match(s, /<svg/);
  // 应该只有 2 个有效点参与计算
  assert.equal(/NaN/.test(s), false);
  assertClean(s, '含 null 的折线');
});

test('折线：数值全相等时不除零', () => {
  const s = sparkline(
    [
      { day: '2026-01-01', total: 500 },
      { day: '2026-01-02', total: 500 },
      { day: '2026-01-03', total: 500 },
    ],
    '#000'
  );
  assertClean(s, '全等值折线');
  assert.match(s, /<svg/);
});

test('折线：带 SVG 拉伸不变形的两个关键属性', () => {
  const s = sparkline(
    [
      { day: '2026-01-01', total: 1 },
      { day: '2026-01-02', total: 2 },
    ],
    '#000'
  );
  // 缺任何一个，线会被拉成面条
  assert.match(s, /preserveAspectRatio="none"/, '必须允许拉伸');
  assert.match(s, /vector-effect="non-scaling-stroke"/, '必须锁住线宽');
});

// ------------------------------------------------------------ bars

test('柱子：没有数据的日期画虚线底座，不画高度为 0 的柱子', () => {
  const html = bars(
    [
      { day: '2026-01-01', total: 100 },
      { day: '2026-01-02', total: null },
    ],
    '#000'
  );
  assert.match(html, /stroke-dasharray/, '缺数据应有虚线标记');
  // 只有一根柱子（有数据那天）
  assert.equal((html.match(/<rect/g) || []).length, 1);
  assertClean(html, '含缺数据柱子');
});

test('柱子：空数组返回提示，不返回空 SVG', () => {
  const html = bars([], '#000');
  assert.equal(/<svg/.test(html), false);
  assert.match(html, /还没有数据/);
});

// ------------------------------------------------------------ stackBar

test('占比条：全 null 时不画，避免除零', () => {
  const html = stackBar([
    { label: '抖音', value: null, color: 'red' },
    { label: '公众号', value: null, color: 'green' },
  ]);
  assert.equal(/<i /.test(html), false, '全 null 不该画出任何段落');
  assert.match(html, /没有可比较/);
});

test('占比条：值为 0 的段不渲染（0 占比没意义）', () => {
  const html = stackBar([
    { label: 'A', value: 100, color: 'red' },
    { label: 'B', value: 0, color: 'blue' },
  ]);
  assert.equal((html.match(/<i /g) || []).length, 1, '0 值段不该画');
  assertClean(html, '占比条');
});

// ------------------------------------------------------------ ring

test('环形：null 时显示破折号，不画进度', () => {
  const html = ring(null, 'blue', '–');
  assert.match(html, /ring-center muted/);
  assert.equal(/stroke-dasharray/.test(html), false, '算不出来就不该画进度');
});

test('环形：超范围的值被夹到 0–1，不画出畸形圆弧', () => {
  for (const v of [-5, 0, 0.5, 1, 99]) {
    const html = ring(v, 'blue', '50%');
    assertClean(html, `环形 ${v}`);
    const m = html.match(/stroke-dasharray="([\d.]+) ([\d.]+)"/);
    assert.ok(m, `值 ${v} 应画出 dasharray`);
    assert.ok(Number(m[1]) >= 0, 'dash 不能为负');
  }
});

// ------------------------------------------------------------ rankBars

test('排名条：没有有效值时返回提示', () => {
  const html = rankBars([{ label: 'a', value: null }]);
  assert.match(html, /还没有数据/);
});

test('排名条：最大值不除零', () => {
  const html = rankBars([{ label: 'a', value: 0, color: 'red' }]);
  assertClean(html, '全零排名');
});

// ------------------------------------------------------------ 平台卡（核心）

/** 造一个公众号的 block：没有转发 */
function wechatBlock() {
  return {
    platform: 'wechat',
    name: '公众号',
    kind: 'article',
    viewsLabel: '阅读量',
    note: '没有转发数；"在看"相当于其他平台的收藏',
    metrics: [
      { key: 'views', label: '阅读', short: '阅读' },
      { key: 'likes', label: '点赞', short: '赞' },
      { key: 'comments', label: '评论', short: '评' },
      { key: 'favorites', label: '在看', short: '在看' },
    ],
    available: { views: true, likes: true, comments: true, favorites: true, shares: false },
    extra: [],
    hasData: true,
    totals: { views: 1234, likes: 56, comments: 7, favorites: 89, shares: null },
    perPost: { views: 123, likes: 5, comments: 1, favorites: 8, shares: null },
    interactions: 152,
    rate: 0.123,
    rateText: '12.3%',
    series: [
      { day: '2026-01-01', total: 600 },
      { day: '2026-01-02', total: 634 },
    ],
    wow: { thisWeek: 1234, lastWeek: null, change: null, changeAbs: null, text: '–', direction: null },
    posts: [
      {
        post_id: 'p1',
        title: '测试文章',
        url: 'https://x.test/1',
        views: 500,
        likes: 20,
        comments: 3,
        favorites: 30,
        shares: null,
        extra: {},
        columns: [],
      },
    ],
    cadence: { count: 5, avgGapDays: 3, last7Days: 2 },
    fans: { current: 1000, startOfPeriod: 900, gainInPeriod: 100 },
  };
}

/**
 * 从一个平台卡 HTML 里抽出"指标列名"。
 *
 * 为什么要抽而不是直接 grep 全文：
 *   卡片上的说明文案会提到"没有转发数"，直接 grep「转发」会误判。
 *   指标列有专门的 class（pf-metric-l），只从那里取才准。
 */
function metricLabelsOf(html) {
  return [...html.matchAll(/pf-metric-l">([^<]+)</g)].map((m) => m[1].trim());
}

/** 从作品表头抽列名 */
function tableHeadsOf(html) {
  const thead = html.match(/<thead>([\s\S]*?)<\/thead>/);
  if (!thead) return [];
  return [...thead[1].matchAll(/<th[^>]*>([^<]*)</g)].map((m) => m[1].trim()).filter(Boolean);
}

test('平台卡：公众号绝不出现「转发」指标列', () => {
  const html = platformCard(wechatBlock(), 30);
  const labels = metricLabelsOf(html);
  assert.ok(labels.length > 0, '应该渲染出指标格');
  assert.equal(labels.includes('转发'), false, `公众号不该有转发列，实际列：${labels.join('/')}`);
  assert.equal(labels.includes('转'), false, `公众号不该有转发列，实际列：${labels.join('/')}`);

  // 表格列头同理
  const heads = tableHeadsOf(html);
  assert.equal(heads.includes('转'), false, `公众号作品表不该有转发列，实际：${heads.join('/')}`);
  assert.equal(heads.includes('转发'), false);
  assertClean(html, '公众号卡');
});

test('平台卡：公众号的收藏显示成「在看」', () => {
  const html = platformCard(wechatBlock(), 30);
  assert.match(html, /在看/, '公众号必须显示"在看"');
  assert.match(html, /阅读/, '公众号主指标必须叫"阅读"');
});

test('平台卡：主指标名跟着平台走', () => {
  const html = platformCard(wechatBlock(), 30);
  assert.match(html, /pf-main-label">阅读量/, '公众号主指标标签应是阅读量');
});

test('平台卡：没数据时不渲染指标格，显示采集提示', () => {
  const empty = {
    ...wechatBlock(),
    hasData: false,
    totals: { views: null, likes: null, comments: null, favorites: null, shares: null },
    posts: [],
    series: [],
    cadence: { count: 0, avgGapDays: null, last7Days: 0 },
    fans: { current: null, startOfPeriod: null, gainInPeriod: null },
  };
  const html = platformCard(empty, 30);
  assert.equal(/pf-metrics/.test(html), false, '没数据不该渲染指标格');
  assert.match(html, /还没采到/, '应提示去采集');
  assert.match(html, /–/, '主指标显示破折号');
  assertClean(html, '空平台卡');
});

test('平台卡：视频号五件套齐全，不显示空来源指标', () => {
  const block = {
    platform: 'channels',
    name: '视频号',
    viewsLabel: '播放量',
    note: '五件套齐全',
    metrics: [
      { key: 'views', label: '播放量', short: '播放' },
      { key: 'likes', label: '点赞', short: '赞' },
      { key: 'comments', label: '评论', short: '评' },
      { key: 'favorites', label: '收藏', short: '藏' },
      { key: 'shares', label: '转发', short: '转' },
    ],
    available: { views: true, likes: true, comments: true, favorites: true, shares: true },
    extra: [],
    hasData: true,
    totals: { views: 2000, likes: 100, comments: 10, favorites: 30, shares: 20 },
    perPost: { views: 200, likes: 10, comments: 1, favorites: 3, shares: 2 },
    rate: 0.065,
    rateText: '6.5%',
    series: [{ day: '2026-01-01', total: 2000 }],
    wow: { thisWeek: 2000, lastWeek: 1000, change: 1, text: '100.0%', direction: 'up' },
    posts: [
      {
        post_id: 'c1',
        title: '视频',
        url: null,
        views: 2000,
        likes: 100,
        comments: 10,
        favorites: 30,
        shares: 20,
        extra: {},
      },
    ],
    cadence: { count: 1, avgGapDays: null, last7Days: 1 },
    fans: { current: 500, startOfPeriod: null, gainInPeriod: null },
  };
  const html = platformCard(block, 30);
  const labels = metricLabelsOf(html);
  assert.equal(labels.includes('藏'), true, `视频号应有收藏列，实际列：${labels.join('/')}`);
  assert.equal(labels.includes('推荐'), false, `视频号不应显示无数据来源的推荐列，实际列：${labels.join('/')}`);
  assertClean(html, '视频号卡');
});

test('平台卡：环比算不出来时说明原因，不显示假的 0%', () => {
  const html = platformCard(wechatBlock(), 30);
  assert.match(html, /暂无对比/, '上周没数据应明说');
  assert.equal(/↑ 0\.0%/.test(html), false);
});

// ------------------------------------------------------------ 指标矩阵

test('矩阵：缺指标显示 –，不是 0', () => {
  const matrix = {
    columns: [
      { key: 'views', label: '播放量' },
      { key: 'shares', label: '转发' },
    ],
    rows: [
      {
        platform: 'wechat',
        name: '公众号',
        viewsLabel: '阅读量',
        cells: [
          { key: 'views', label: '阅读', available: true },
          { key: 'shares', label: '转发', available: false },
        ],
        extra: [],
        note: '',
      },
    ],
  };
  const html = metricMatrixTable(matrix, '口径不同');
  assert.match(html, /cell-no/, '缺指标应有专门样式');
  assert.match(html, /–/);
  assertClean(html, '矩阵');
});

test('矩阵：空输入返回空串，不炸', () => {
  assert.equal(metricMatrixTable(null), '');
  assert.equal(metricMatrixTable({ rows: [] }), '');
});

// ------------------------------------------------------------ 分析区

test('分析区：null 输入返回空串', () => {
  assert.equal(analysisSection(null), '');
});

test('分析区：缺数据的分析不编造结论', () => {
  const an = {
    days: 30,
    series: [],
    wow: { thisWeek: null, lastWeek: null, change: null, changeAbs: null, text: '–', direction: null },
    peak: null,
    average: null,
    mix: [],
    concentration: { top3Views: null, totalViews: null, ratio: null, text: '–' },
    cadence: { count: 0, avgGapDays: null, last7Days: 0 },
    fans: { series: [], current: null, startOfPeriod: null, gainInPeriod: null, gainText: '–' },
    coverage: { daysWithData: 0, firstDay: null, lastDay: null },
  };
  const html = analysisSection(an);
  assertClean(html, '空分析区');
  assert.match(html, /数据不足|还没有|攒够/, '没数据要明说，不能编');
});

test('分析区：集中度高了要给出警示文案', () => {
  const an = {
    days: 30,
    series: [],
    wow: { thisWeek: 1000, lastWeek: 500, change: 1, changeAbs: 500, text: '100.0%', direction: 'up' },
    peak: { day: '2026-01-01', total: 900 },
    average: 500,
    mix: [],
    concentration: { top3Views: 800, totalViews: 1000, ratio: 0.8, text: '80.0%' },
    cadence: { count: 3, avgGapDays: 10, last7Days: 1 },
    fans: { series: [], current: 100, startOfPeriod: 90, gainInPeriod: 10, gainText: '+10' },
    coverage: { daysWithData: 3, firstDay: '2026-01-01', lastDay: '2026-01-03' },
  };
  const html = analysisSection(an);
  assert.match(html, /依赖少数作品/, '80% 集中度必须警示');
  assertClean(html, '高集中度分析');
});

test('分析区：有平台缺播放数时不画结构占比', () => {
  const an = {
    days: 30,
    series: [],
    wow: { thisWeek: 100, lastWeek: 50, change: 1, changeAbs: 50, text: '100.0%', direction: 'up' },
    peak: null,
    average: null,
    mix: [
      { platform: 'douyin', views: 1000, posts: 2, avgPerPost: 500, share: 1, shareText: '100%', rate: 0.01, rateText: '1%' },
      { platform: 'wechat', views: null, posts: 1, avgPerPost: null, share: null, shareText: '–', rate: null, rateText: '–' },
    ],
    concentration: { top3Views: 1000, totalViews: 1000, ratio: 1, text: '100%' },
    cadence: { count: 1, avgGapDays: null, last7Days: 1 },
    fans: { series: [], current: null, startOfPeriod: null, gainInPeriod: null, gainText: '–' },
    coverage: { daysWithData: 1, firstDay: '2026-01-01', lastDay: '2026-01-01' },
  };
  const html = analysisSection(an);
  // 有平台缺数据时不画 stackbar，避免误导成"那个平台没流量"
  assert.equal(/class="stackbar"/.test(html), false, '缺数据时不该画占比条');
  assertClean(html, '缺平台数据的分析');
});

// ------------------------------------------------------------ 网格

test('平台网格：空数据返回提示', () => {
  assert.match(platformGrid(null, 30), /还没有平台数据/);
  assert.match(platformGrid({ blocks: [] }, 30), /还没有平台数据/);
});

test('平台网格：四个平台都渲染出卡片', () => {
  const blocks = ['douyin', 'xhs', 'wechat', 'channels'].map((id) => ({
    ...wechatBlock(),
    platform: id,
    name: id,
  }));
  const html = platformGrid({ blocks }, 30);
  assert.equal((html.match(/class="pf-card"/g) || []).length, 4);
  assertClean(html, '四平台网格');
});

// ------------------------------------------------------------ 全局

test('全局：所有渲染函数对极端输入都不产生脏字符', () => {
  const cases = [
    () => sparkline([], '#000'),
    () => bars([], '#000'),
    () => stackBar([]),
    () => stackBar([{ label: 'x', value: null, color: '#000' }]),
    () => ring(null, '#000', '–'),
    () => rankBars([]),
    () => platformGrid(null, 30),
    () => metricMatrixTable(null),
    () => analysisSection(null),
  ];
  for (const fn of cases) {
    assertClean(fn(), fn.toString().slice(0, 40));
  }
});

// ------------------------------------------------------------ V5：防伪标识 / 日期条 / 账号栏
//
// 用户明确要求："把这个（logo）嵌入，名字是：糖果城的小母牛，作为防伪标签"。
// 所以品牌 ID 和 logo 不是装饰，是验收项 —— 用测试钉死，改版式时不能弄丢。

const views = await import('../ui/views.mjs');
const { BRAND_ID, LOGO_SRC, aboutCard, rangeBar, accountBar, rangeScopeText, defaultRange, settingsPage, overviewPage, platformPage } = views;
const TODAY = '2026-12-01';

test('防伪：品牌 ID 和 logo 路径是固定值，logo 文件真的在', () => {
  assert.equal(BRAND_ID, '糖果城的小母牛');
  assert.equal(LOGO_SRC, '/ui/assets/logo.jpg');
  const stat = fsSync.statSync(new URL('../ui/assets/logo.jpg', import.meta.url));
  assert.ok(stat.size > 10 * 1024, `logo 只有 ${stat.size} 字节，像是占位图`);
});

test('防伪：关于卡带 logo、品牌 ID —— 用户铁律，开源化改写也不能丢', () => {
  const html = aboutCard();
  assert.ok(html.includes(`src="${LOGO_SRC}"`), '缺 logo');
  assert.ok(html.includes(BRAND_ID), '缺品牌 ID');
  assertClean(html, '关于卡');
});

test('关于卡：开源门面 —— 不再写"防伪标识"，改成欢迎 + 自介 + 玩笑', () => {
  const html = aboutCard();
  // 用户原话："【防伪标识】也换个其他的，格局小了"
  assert.doesNotMatch(html, /防伪标识|不是正品/, '"防伪"那套话要拿掉');
  assert.match(html, /开源/, '要说清这是开源的');
  assert.match(html, /欢迎/, '要欢迎大家用');
  // 地址没填时写"仓库整理中"；填了就直接渲染成 github.com/... 的外链，所以要连小写也算
  assert.match(html, /GitHub|仓库|github\.com/i, '要交代仓库');
  assert.match(html, /about-joke/, '要开个玩笑（用户原话："开个玩笑什么的"）');
  assert.match(html, /<span>作者<\/span>/);
  assert.match(html, /数据不出本机/, '要强调隐私');
});

test('总览：今天缺数据不冒充从未采集，历史成功和最近错误分开显示', () => {
  const html = overviewPage({
    O: {
      cards: { views: { label: '播放', value: null, gain: null }, followers: { label: '粉丝', value: null, gain: null }, rate: { label: '互动率', value: null, formatted: '–' } },
      interactions: null,
      platforms: [], accounts: [], coverage: { withData: 1, total: 3 },
      missing: [
        { platform: 'wechat', accountId: 'default', name: '公众号', hasHistory: true, lastDataDay: '2026-11-30' },
        { platform: 'douyin', accountId: 'acc2', name: '抖音', label: '小号', hasHistory: false, lastError: '登录态已失效' },
      ],
    },
    T: [], P: [], AN: null, PB: { blocks: [] }, RANGE: null, META: {}, today: '2026-12-01',
  });
  assert.match(html, /今天还没数据/);
  assert.match(html, /最近数据 2026-11-30/);
  assert.match(html, /登录态已失效/);
  assert.doesNotMatch(html, /不是零播放，是没采到/);
  assertClean(html, '缺数据横幅');
});

test('平台空页：历史账号显示当前区间无数据，不谎称从未采集', () => {
  const base = {
    id: 'wechat',
    O: { platforms: [], missing: [] },
    PB: { blocks: [{ platform: 'wechat', name: '公众号', hasData: false, note: '', accounts: [{ accountId: 'default', lastSyncAt: '2026-11-30T00:00:00Z' }] }] },
    RANGE: null, ACCOUNT: null, today: '2026-12-01',
  };
  const html = platformPage(base);
  assert.match(html, /当前日期范围没有数据/);
  assert.doesNotMatch(html, /还没采到公众号的数据/);
  assertClean(html, '平台空页');
});

test('设置页：明确提示 Key 保存后清空是安全处理', () => {
  const html = settingsPage({
    SETTINGS: { llm: { keyConfigured: true, configured: true, profiles: [{ id: 'custom', name: '自定义' }] } },
    BACKUPS: { items: [] },
  });
  assert.match(html, /已配置（留空不改）/);
  assert.match(html, /输入框会清空，这是安全处理，不是丢失/);
  assert.match(html, /id="llm-config-state"/);
  assertClean(html, 'Key 设置页');
});

test('采集反馈：登录失效和成功都给出明确提示，不只写控制台', () => {
  const s = fsSync.readFileSync(new URL('../ui/app.js', import.meta.url), 'utf8');
  assert.match(s, /登录态已失效，请重新扫码/);
  assert.match(s, /采集完成：/);
  assert.doesNotMatch(s, /console\.warn\('\[采集\] 需要登录/);
});

test('大模型：模型列表用当前输入框的 Key 验证，保存后显示本机已保存状态', () => {
  const s = fsSync.readFileSync(new URL('../ui/app.js', import.meta.url), 'utf8');
  assert.match(s, /fetch\('\/api\/models', \{\s*method: 'POST'/);
  assert.match(s, /llmApiKey: key \|\| undefined/);
  assert.match(s, /API Key 已保存在本机 secret\.json/);
  assert.match(s, /keyInput\.value = ''/);
});

test('关于卡：GITHUB_URL 填了就变成可点的外链，没填就说"整理中"', () => {
  const html = aboutCard();
  const url = views.GITHUB_URL;
  if (!url) {
    // 还没定仓库地址：不能编一个链接出来，必须老实写"整理中"
    assert.match(html, /仓库整理中/);
    assert.doesNotMatch(html, /href="https:\/\/github/, '没填地址不能编一个');
  } else {
    // 地址定了：必须真的变成可点的外链，且不能还留着"整理中"
    assert.ok(html.includes(`href="${url}"`), 'GITHUB_URL 填了就要是可点的外链');
    assert.match(html, /target="_blank"/, '外链要新窗口打开');
    assert.match(html, /rel="noopener"/, '外链要带 noopener');
    assert.doesNotMatch(html, /仓库整理中/, '地址填了就不该再说整理中');
  }
});

test('关于卡：显示版本和数据位置（从 /api/status 来），缺省时用破折号兜底', () => {
  const html = aboutCard({ appVersion: '1.2.0', dataDir: 'F:/ledger/data' });
  assert.match(html, /1\.2\.0/);
  assert.match(html, /F:\/ledger\/data/);
  assert.match(aboutCard({}), /—/);
});

test('关于卡：设置页把 /api/status 传给关于卡，版本和数据目录能显示出来', () => {
  const html = settingsPage({ SETTINGS: {}, BACKUPS: { items: [], dir: '' }, STATUS: { appVersion: '9.9.9', dataDir: 'D:/x/data' } });
  assert.match(html, /9\.9\.9/);
  assert.match(html, /D:\/x\/data/);
  assertClean(html, '设置页');
});

test('防伪：设置页末尾一定有关于卡', () => {
  const html = settingsPage({ SETTINGS: {}, BACKUPS: { items: [], dir: '' } });
  assert.match(html, /id="about-card"/);
  assert.ok(html.includes(`src="${LOGO_SRC}"`));
  assert.ok(html.includes(BRAND_ID));
  assertClean(html, '设置页');
});

test('日期条：导出链接带上当前区间 / 平台 / 账号，菜单默认隐藏', () => {
  const html = rangeBar({ RANGE: { from: '2026-11-02', to: '2026-12-01' }, platform: 'wechat', account: 'acc2' });
  assert.match(html, /id="dp-slot"/, '日期选择器挂载点');
  assert.match(html, /id="btn-export"/);
  assert.match(html, /id="exp-menu"[^>]*hidden/, '导出菜单默认要隐藏');
  // href 里的 & 在 HTML 源码里是 &amp;（浏览器会自动解回来），测试里手动解一下
  const csv = /id="exp-csv" href="([^"]+)"/.exec(html)[1].replace(/&amp;/g, '&');
  const zip = /id="exp-zip" href="([^"]+)"/.exec(html)[1].replace(/&amp;/g, '&');
  for (const href of [csv, zip]) {
    const q = new URL(href, 'http://x').searchParams;
    assert.equal(q.get('from'), '2026-11-02');
    assert.equal(q.get('to'), '2026-12-01');
    assert.equal(q.get('platform'), 'wechat');
    assert.equal(q.get('account'), 'acc2');
  }
  assert.ok(csv.startsWith('/api/export.csv?') && zip.startsWith('/api/export.zip?'));
  assert.match(html, /download/, '要带 download 属性，不然会在 Electron 里直接打开');
});

test('日期条：没有区间 / 平台时链接不带这些参数', () => {
  const html = rangeBar({ RANGE: null });
  const href = /id="exp-csv" href="([^"]+)"/.exec(html)[1];
  assert.equal(href, '/api/export.csv?');
  assert.match(html, /全部平台/);
  assertClean(html, '空日期条');
});

test('账号栏：没有平台就不渲染；有就带「全部 n」+ 每个账号 + 添加按钮', () => {
  assert.equal(accountBar({ platform: null }), '');
  const html = accountBar({
    platform: 'wechat',
    color: 'var(--p-wechat)',
    accounts: [
      { accountId: 'default', label: null, enabled: 1, hasData: true, loginAt: '2026-11-30T00:00:00Z' },
      { accountId: 'acc2', label: '小号', enabled: 1, hasData: false },
    ],
  });
  assert.match(html, /class="acct-bar"/);
  assert.match(html, /data-acct=""[^>]*>全部<em>2<\/em>/, '「全部」chip 要带账号数');
  assert.equal((html.match(/class="acct-chip /g) || []).length, 3, '全部 + 2 个账号');
  assert.match(html, /data-acct="default"[^>]*>.*?主号/s, '没有 label 的 default 叫主号');
  assert.match(html, /data-acct="acc2"[^>]*>.*?小号/s);
  assert.match(html, /<small>没数据<\/small>/, '没数据的账号要标出来');
  assert.match(html, /data-acct-add="wechat"/);
  assert.doesNotMatch(html, /acct-ops/, '没选中具体账号时不该有操作按钮');
  assertClean(html, '账号栏');
});

test('账号栏：选中主号 → 有登录 / 改名 / 启停，没有删除；选中小号 → 有删除', () => {
  const accounts = [
    { accountId: 'default', label: null, enabled: 1, hasData: true, loginAt: '2026-11-30T00:00:00Z' },
    { accountId: 'acc2', label: '小号', enabled: 0, hasData: false },
  ];
  const main = accountBar({ platform: 'wechat', accounts, selected: 'default', color: 'c' });
  assert.match(main, /data-login="wechat" data-account="default"/);
  assert.match(main, /data-acct-rename="wechat" data-account="default"/);
  assert.match(main, /data-acct-toggle="wechat" data-account="default" data-enabled="0"/);
  assert.doesNotMatch(main, /data-acct-del/, '主号不能删，所以不该有删除按钮');
  assert.match(main, /data-login="wechat" data-account="default" disabled/, '已登录且没报错的账号，登录按钮要禁用');

  const sub = accountBar({ platform: 'wechat', accounts, selected: 'acc2', color: 'c' });
  assert.match(sub, /data-acct-del="wechat" data-account="acc2"/);
  assert.match(sub, /data-acct-toggle="wechat" data-account="acc2" data-enabled="1"[^>]*>启用</, '停用中的账号按钮文案是「启用」');
});

test('区间文案：预设说人话，自定义写日期和天数，没有区间是全部时间', () => {
  assert.equal(rangeScopeText({ preset: '30d', from: '2026-11-02', to: TODAY }, TODAY), '近 30 天');
  assert.equal(rangeScopeText({ preset: 'custom', from: '2026-11-02', to: TODAY }, TODAY), '11/02 - 12/01 · 30 天');
  assert.equal(rangeScopeText(null, TODAY), '全部时间');
});

test('缺省区间：近 30 天，和后端默认值一个口径', () => {
  assert.deepEqual(defaultRange(TODAY), { from: '2026-11-02', to: TODAY, preset: '30d', days: 30 });
});
