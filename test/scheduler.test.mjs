// 定时采集单测
//
// 这一层最容易出问题的地方不是"能不能跑"，而是**时间判断**：
//   - 电脑睡眠错过了 08:30，醒来还能不能补上
//   - 今天已经跑过了，会不会又跑一次
//   - 跨午夜（23:50 跑完，00:10 重启）会不会重复
//   - 时区算错会不会把北京时间当 UTC
// 这些都是纯函数，能完整测。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTimeOfDay, shouldRunNow } from '../src/scheduler.mjs';

// ---------------------------------------------------- parseTimeOfDay

test('时间解析：正常时间', () => {
  assert.deepEqual(parseTimeOfDay('08:30'), { h: 8, m: 30 });
  assert.deepEqual(parseTimeOfDay('23:59'), { h: 23, m: 59 });
  assert.deepEqual(parseTimeOfDay('00:00'), { h: 0, m: 0 });
});

test('时间解析：单位数小时也接受', () => {
  assert.deepEqual(parseTimeOfDay('8:30'), { h: 8, m: 30 });
});

test('时间解析：非法输入一律 null', () => {
  for (const bad of ['8点半', '24:00', '12:60', '', null, undefined, '08-30', '0830']) {
    assert.equal(parseTimeOfDay(bad), null, `应拒绝：${JSON.stringify(bad)}`);
  }
});

// ---------------------------------------------------- shouldRunNow
//
// 注意：shouldRunNow 内部把 now 转成北京时间判断。
// 所以构造测试时间要用 UTC 值，保证北京时间是想要的时刻。

/** 造一个"北京时间某日某时某分"的 Date */
function bj(y, mo, d, h, mi) {
  return new Date(Date.UTC(y, mo - 1, d, h - 8, mi));
}

const TARGET = { h: 8, m: 30 };

test('判断：还没到时间 → wait', () => {
  const now = bj(2026, 11, 30, 7, 0); // 北京 07:00
  assert.equal(shouldRunNow(now, TARGET, { lastRunDay: null }), 'wait');
});

test('判断：正好到点 → run', () => {
  const now = bj(2026, 11, 30, 8, 30);
  assert.equal(shouldRunNow(now, TARGET, { lastRunDay: null }), 'run');
});

test('判断：过了 5 分钟（睡眠补跑窗口内）→ run', () => {
  const now = bj(2026, 11, 30, 8, 35);
  assert.equal(shouldRunNow(now, TARGET, { lastRunDay: null }), 'run');
});

test('判断：今天已经跑过 → skip（即使时间到了）', () => {
  const now = bj(2026, 11, 30, 8, 30);
  assert.equal(shouldRunNow(now, TARGET, { lastRunDay: '2026-11-30' }), 'skip');
});

test('判断：昨天跑过、今天还没到点 → wait', () => {
  const now = bj(2026, 11, 30, 7, 0);
  assert.equal(shouldRunNow(now, TARGET, { lastRunDay: '2026-11-29' }), 'wait');
});

test('判断：晚上才开电脑（早上错过了）→ 仍然 run 一次，别一整天没数据', () => {
  const now = bj(2026, 11, 30, 20, 0); // 比目标晚 11.5 小时
  assert.equal(shouldRunNow(now, TARGET, { lastRunDay: null }), 'run');
});

test('判断：凌晨才开电脑（太早了，等正常时间）→ wait', () => {
  // 北京 2026-12-01 01:00，目标 08:30。目标是"未来的今天"，所以 wait
  const now = bj(2026, 12, 1, 1, 0);
  assert.equal(shouldRunNow(now, TARGET, { lastRunDay: '2026-11-30' }), 'wait');
});

test('判断：跨午夜不会重复跑', () => {
  // 11-30 23:50 跑完，12-01 00:10 检查，应 wait（新的一天还没到 08:30）
  const now = bj(2026, 12, 1, 0, 10);
  assert.equal(shouldRunNow(now, TARGET, { lastRunDay: '2026-11-30' }), 'wait');
});

test('判断：凌晨时段确实属于"新的一天"，lastRunDay 换成昨天后能正常跑', () => {
  // 12-01 08:30，上次是 11-30 → 应该跑
  const now = bj(2026, 12, 1, 8, 30);
  assert.equal(shouldRunNow(now, TARGET, { lastRunDay: '2026-11-30' }), 'run');
});

test('判断：自定义补跑窗口生效', () => {
  const now = bj(2026, 11, 30, 8, 45); // 晚 15 分钟
  // 默认窗口 10 分钟：15 > 10，会走"超窗口但仍是当天"的分支，仍然 run
  assert.equal(shouldRunNow(now, TARGET, { lastRunDay: null }), 'run');
  // 明确指定窗口 30 分钟，也在窗口内 → run
  assert.equal(shouldRunNow(now, TARGET, { lastRunDay: null, allowWindowMin: 30 }), 'run');
});

test('判断：目标时间 00:00 时，00:05 能跑', () => {
  const now = bj(2026, 11, 30, 0, 5);
  assert.equal(shouldRunNow(now, { h: 0, m: 0 }, { lastRunDay: null }), 'run');
});

test('判断：目标时间 23:59，23:59 准时跑', () => {
  const now = bj(2026, 11, 30, 23, 59);
  assert.equal(shouldRunNow(now, { h: 23, m: 59 }, { lastRunDay: null }), 'run');
});

test('判断：连续多天各跑一次，不会漏也不会重', () => {
  const days = [28, 29, 30];
  let lastRunDay = null;
  const ran = [];
  for (const d of days) {
    const now = bj(2026, 11, d, 8, 30);
    const v = shouldRunNow(now, TARGET, { lastRunDay });
    if (v === 'run') {
      ran.push(`2026-11-${d}`);
      lastRunDay = `2026-11-${d}`;
    }
  }
  assert.deepEqual(ran, ['2026-11-28', '2026-11-29', '2026-11-30']);
});
