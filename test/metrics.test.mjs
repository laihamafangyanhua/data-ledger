// 指标口径单测 —— 这份测试就是口径的定义
// 跑：node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  interactions, interactionRate, platformShare, dayGain, sameAgeRatio,
  followerGain, weekOverWeek, anomaly, summarize, sharesByPlatform,
  fmtNum, fmtPct, fmtRatio,
} from '../src/metrics/index.mjs';

// ---------------------------------------------------- 互动量

test('互动量：正常累加四项', () => {
  assert.equal(interactions({ likes: 10, comments: 2, favorites: 5, shares: 1 }), 18);
});

test('互动量：shares 为 null 时跳过，不当 0（公众号场景）', () => {
  assert.equal(interactions({ likes: 10, comments: 2, favorites: 5, shares: null }), 17);
});

test('互动量：全部为 null 时返回 null，不是 0', () => {
  assert.equal(interactions({ likes: null, comments: null, favorites: null, shares: null }), null);
});

test('互动量：部分有值就累加那部分', () => {
  assert.equal(interactions({ likes: 7, comments: null, favorites: null, shares: null }), 7);
});

test('互动量：入参为空返回 null', () => {
  assert.equal(interactions(null), null);
  assert.equal(interactions(undefined), null);
});

// ---------------------------------------------------- 互动率

test('互动率：正常计算', () => {
  assert.equal(interactionRate({ views: 1000, likes: 50, comments: 10, favorites: 30, shares: 10 }), 0.1);
});

test('互动率：播放为 0 返回 null，不是 Infinity', () => {
  assert.equal(interactionRate({ views: 0, likes: 5, comments: 0, favorites: 0, shares: 0 }), null);
});

test('互动率：播放为 null 返回 null', () => {
  assert.equal(interactionRate({ views: null, likes: 5, comments: 1, favorites: 0, shares: 0 }), null);
});

test('互动率：互动量为 null 返回 null', () => {
  assert.equal(interactionRate({ views: 100, likes: null, comments: null, favorites: null, shares: null }), null);
});

// ---------------------------------------------------- 平台占比

test('平台占比：正常计算', () => {
  assert.equal(platformShare(300, 1000), 0.3);
});

test('平台占比：分母为 0 返回 null', () => {
  assert.equal(platformShare(0, 0), null);
});

test('平台占比：分子为 null 返回 null', () => {
  assert.equal(platformShare(null, 1000), null);
});

// ---------------------------------------------------- 日增

test('日增：正常相减', () => {
  assert.equal(dayGain(3500, 1200), 2300);
});

test('日增：昨日为 null（首次采集）返回 null，不硬算', () => {
  assert.equal(dayGain(3500, null), null);
});

test('日增：今日为 null 返回 null', () => {
  assert.equal(dayGain(null, 1200), null);
});

test('日增：允许负数（数据回撤）', () => {
  assert.equal(dayGain(1000, 1200), -200);
});

// ---------------------------------------------------- 同期对比

test('同期对比：本期是上期的 1.5 倍', () => {
  assert.equal(sameAgeRatio(1500, 1000), 1.5);
});

test('同期对比：上期为 0 返回 null，避免除零', () => {
  assert.equal(sameAgeRatio(1500, 0), null);
});

test('同期对比：任一侧 null 返回 null', () => {
  assert.equal(sameAgeRatio(null, 1000), null);
  assert.equal(sameAgeRatio(1500, null), null);
});

// ---------------------------------------------------- 涨粉

test('涨粉：平台给了 gain 就优先用平台的', () => {
  assert.equal(followerGain(5000, 4900, 120), 120);
});

test('涨粉：平台没给，用差值算', () => {
  assert.equal(followerGain(5000, 4900, null), 100);
});

test('涨粉：任一侧 null 且平台没给，返回 null', () => {
  assert.equal(followerGain(5000, null, null), null);
});

// ---------------------------------------------------- 周环比

test('周环比：增长 33%', () => {
  assert.equal(weekOverWeek(133, 100), 0.33);
});

test('周环比：下降返回负数', () => {
  assert.equal(weekOverWeek(80, 100), -0.2);
});

test('周环比：上周为 0 返回 null', () => {
  assert.equal(weekOverWeek(100, 0), null);
});

// ---------------------------------------------------- 异常判定

test('异常：日增为均值 4 倍时判定为高', () => {
  const r = anomaly([100, 100, 100, 400]);
  assert.equal(r.direction, 'high');
  assert.equal(r.ratio, 4);
});

test('异常：日增为均值 1/4 时判定为低', () => {
  const r = anomaly([400, 400, 400, 100]);
  assert.equal(r.direction, 'low');
  assert.equal(r.ratio, 0.25);
});

test('异常：正常波动不判定', () => {
  assert.equal(anomaly([100, 110, 95, 105]), null);
});

test('异常：样本不足 3 天不判定', () => {
  assert.equal(anomaly([100, 400]), null);
});

test('异常：均值含 null 时跳过 null', () => {
  const r = anomaly([100, null, 100, 400]);
  assert.equal(r.direction, 'high');
});

test('异常：均值本身为 0 时返回 null，避免除零', () => {
  assert.equal(anomaly([0, 0, 0, 100]), null);
});

// ---------------------------------------------------- 汇总

test('汇总：多平台累加', () => {
  const r = summarize([
    { platform: 'douyin', views: 8000, likes: 400, comments: 50, favorites: 100, shares: 20 },
    { platform: 'xhs', views: 2000, likes: 100, comments: 10, favorites: 50, shares: 5 },
  ]);
  assert.equal(r.views, 10000);
  assert.equal(r.interactions, 735);
  assert.equal(r.rate, 0.0735);
});

test('汇总：公众号缺 shares 不影响其他项', () => {
  const r = summarize([
    { platform: 'douyin', views: 1000, likes: 50, comments: 5, favorites: 10, shares: 5 },
    { platform: 'wechat', views: 500, likes: 20, comments: 2, favorites: 8, shares: null },
  ]);
  assert.equal(r.views, 1500);
  assert.equal(r.shares, 5);
  assert.equal(r.interactions, 100);
});

test('汇总：全部无播放时 views 为 null', () => {
  const r = summarize([{ platform: 'douyin', views: null }]);
  assert.equal(r.views, null);
  assert.equal(r.rate, null);
});

test('汇总：空数组时全部为 null', () => {
  const r = summarize([]);
  assert.equal(r.views, null);
  assert.equal(r.interactions, null);
});

// ---------------------------------------------------- 占比拆分

test('占比：两平台各占一半', () => {
  const r = sharesByPlatform([
    { platform: 'douyin', views: 500 },
    { platform: 'xhs', views: 500 },
  ]);
  assert.equal(r[0].share, 0.5);
  assert.equal(r[1].share, 0.5);
});

test('占比：某平台无播放数时其占比为 null，但总数仍按有值的算', () => {
  const r = sharesByPlatform([
    { platform: 'douyin', views: 500 },
    { platform: 'wechat', views: null },
  ]);
  assert.equal(r[0].share, 1);
  assert.equal(r[1].share, null);
});

// ---------------------------------------------------- 格式化

test('格式化数字：千分位', () => {
  assert.equal(fmtNum(12345), '12,345');
});

test('格式化数字：null 显示破折号，不显示 0', () => {
  assert.equal(fmtNum(null), '–');
  assert.equal(fmtNum(undefined), '–');
});

test('格式化数字：0 正常显示 0', () => {
  assert.equal(fmtNum(0), '0');
});

test('格式化百分比', () => {
  assert.equal(fmtPct(0.1234), '12.3%');
  assert.equal(fmtPct(null), '–');
});

test('格式化倍数：大于 1 用 x，小于 1 用百分比', () => {
  assert.equal(fmtRatio(1.53), '1.5x');
  assert.equal(fmtRatio(0.6), '60%');
  assert.equal(fmtRatio(null), '–');
});
