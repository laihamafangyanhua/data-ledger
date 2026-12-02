// 解析层单测：把平台显示文本转成数字/时间
// 这一层错了就是 10 倍误差，必须逐个覆盖
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCount, parseCounts, parseTime } from '../src/collect/parse.mjs';

// ---------------------------------------------------- 纯数字

test('parseCount：纯数字字符串', () => {
  assert.equal(parseCount('88'), 88);
  assert.equal(parseCount('0'), 0);
});

test('parseCount：number 类型直接返回', () => {
  assert.equal(parseCount(1234), 1234);
  assert.equal(parseCount(0), 0);
});

test('parseCount：带千分位逗号', () => {
  assert.equal(parseCount('1,234'), 1234);
  assert.equal(parseCount('1,234,567'), 1234567);
});

test('parseCount：前后空格和正号', () => {
  assert.equal(parseCount('  42 '), 42);
  assert.equal(parseCount('+8'), 8);
});

// ---------------------------------------------------- 中文单位

test('parseCount：万', () => {
  assert.equal(parseCount('1.2万'), 12000);
  assert.equal(parseCount('1万'), 10000);
  assert.equal(parseCount('10.5万'), 105000);
});

test('parseCount：亿', () => {
  assert.equal(parseCount('1.2亿'), 120000000);
  assert.equal(parseCount('1亿'), 100000000);
});

test('parseCount：千', () => {
  assert.equal(parseCount('1.5千'), 1500);
});

// ---------------------------------------------------- 英文单位

test('parseCount：w / k / m', () => {
  assert.equal(parseCount('1.5w'), 15000);
  assert.equal(parseCount('12k'), 12000);
  assert.equal(parseCount('2m'), 2000000);
  assert.equal(parseCount('1.5W'), 15000);   // 大小写都要认
});

// ---------------------------------------------------- 该返回 null 的情况

test('parseCount：null / undefined / 空串返回 null', () => {
  assert.equal(parseCount(null), null);
  assert.equal(parseCount(undefined), null);
  assert.equal(parseCount(''), null);
  assert.equal(parseCount('   '), null);
});

test('parseCount：看不懂的文本返回 null，不是 0', () => {
  assert.equal(parseCount('--'), null);
  assert.equal(parseCount('暂无'), null);
  assert.equal(parseCount('1.2万次'), null);
});

test('parseCount：负数返回 null', () => {
  assert.equal(parseCount(-1), null);
});

test('parseCount：NaN 返回 null', () => {
  assert.equal(parseCount(NaN), null);
});

// ---------------------------------------------------- 批量

test('parseCounts：全部成功时 failed 为空', () => {
  const r = parseCounts({ views: '1.2万', likes: '88', comments: '3' });
  assert.deepEqual(r.values, { views: 12000, likes: 88, comments: 3 });
  assert.deepEqual(r.failed, []);
});

test('parseCounts：解析失败的字段进 failed', () => {
  const r = parseCounts({ views: '1.2万', likes: '赞', comments: null });
  assert.equal(r.values.views, 12000);
  assert.equal(r.values.likes, null);
  assert.deepEqual(r.failed, ['likes']);   // null 不算失败（平台没给）
});

// ---------------------------------------------------- 时间

test('parseTime：标准格式', () => {
  assert.equal(parseTime('2026-11-30 14:23'), '2026-11-30T06:23:00.000Z');
});

test('parseTime：斜杠和中文年月日', () => {
  assert.equal(parseTime('2026/11/30 14:23'), '2026-11-30T06:23:00.000Z');
  assert.equal(parseTime('2026年11月30日 14:23'), '2026-11-30T06:23:00.000Z');
});

test('parseTime：只有日期没有时间', () => {
  assert.equal(parseTime('2026-11-30'), '2026-11-29T16:00:00.000Z');
});

test('parseTime：秒级时间戳', () => {
  // 2026-11-30T06:23:00Z
  const ts = Math.floor(Date.parse('2026-11-30T06:23:00Z') / 1000);
  assert.equal(parseTime(ts), '2026-11-30T06:23:00.000Z');
});

test('parseTime：已是 ISO 直接解析', () => {
  assert.equal(parseTime('2026-11-30T06:23:00.000Z'), '2026-11-30T06:23:00.000Z');
});

test('parseTime：解析不出来返回 null', () => {
  assert.equal(parseTime('昨天下午'), null);
  assert.equal(parseTime(''), null);
  assert.equal(parseTime(null), null);
});

test('parseTime：北京时间按 +08:00 处理，不是 UTC', () => {
  // 同一时刻，北京时间写法应该和 UTC 写法指向同一瞬间
  const bj = parseTime('2026-11-30 00:00');
  const utc = parseTime('2026-11-29T16:00:00.000Z');
  assert.equal(bj, utc);
});