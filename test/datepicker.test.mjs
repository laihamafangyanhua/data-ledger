// 日期选择器纯函数单测
//
// 这一层不碰 DOM，只算日期。要钉死的语义：
//   1. 所有日期都是本地时区的 'YYYY-MM-DD'，和后端 normRange 对齐
//   2. 自动滚日期的输入（2026-02-31）必须识破，不能悄悄变成 3 月 3 日
//   3. 预设的 from/to 要和后端"含两端"的语义一致：近 30 天 = 今天往前 29 天
//   4. 月历永远 42 格、周一起、邻月补齐
//   5. 点日历的状态机：起点 → 终点，点早于起点就重新开始

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toDateStr, parseDay, addDays, monthStart, monthEnd, shiftMonth, monthGrid,
  rangeDays, presets, matchPreset, fmtRange, clickDay, between, WEEKDAYS,
} from '../ui/datepicker.mjs';

const TODAY = '2026-12-01';

// ---------------------------------------------------------------- 基础换算

test('toDateStr / parseDay 互为逆运算', () => {
  assert.equal(toDateStr(new Date(2026, 11, 1)), TODAY);
  assert.equal(toDateStr(parseDay('2026-02-09')), '2026-02-09');
  assert.equal(parseDay('2026-12-01').getMonth(), 11);
});

test('parseDay：格式不对或被 JS 自动滚掉的日期都返回 null', () => {
  assert.equal(parseDay('2026-02-31'), null, '2 月没有 31 号');
  assert.equal(parseDay('2026-13-01'), null);
  assert.equal(parseDay('abc'), null);
  assert.equal(parseDay(''), null);
  assert.equal(parseDay(null), null);
  assert.equal(parseDay('2026/12/01'), null, '必须是短横线');
});

test('addDays：跨月、跨年、跨闰月都对', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2024-03-01', -1), '2024-02-29');
  assert.equal(addDays('bad', 3), 'bad', '输入不合法原样返回');
});

test('monthStart / monthEnd / shiftMonth', () => {
  assert.equal(monthStart('2026-12-15'), '2026-12-01');
  assert.equal(monthEnd('2026-02-10'), '2026-02-28');
  assert.equal(monthEnd('2024-02-10'), '2024-02-29');
  // month 从 0 起：11 = 12 月。12 月 +1 → 明年 1 月；11 月 +2 → 明年 1 月
  assert.deepEqual(shiftMonth(2026, 11, 1), { year: 2027, month: 0 });
  assert.deepEqual(shiftMonth(2026, 10, 2), { year: 2027, month: 0 });
  assert.deepEqual(shiftMonth(2026, 10, 3), { year: 2027, month: 1 });
  assert.deepEqual(shiftMonth(2026, 0, -1), { year: 2025, month: 11 });
});

// ---------------------------------------------------------------- 月历

/** 'YYYY-MM-DD' → 本地 Date（月份要减 1，Date 的月份从 0 起） */
const dayDate = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};

test('monthGrid：42 格、周一起、首格是周一、日子连续', () => {
  const g = monthGrid(2026, 11);
  assert.equal(g.length, 42);
  assert.equal(g[0].dow, 0);
  assert.equal(dayDate(g[0].day).getDay(), 1, '首格必须是周一');
  assert.equal(g[0].day, '2026-11-30', '12 月 1 日是周二，首格应该是 11-30 周一');
  assert.equal(g.filter((c) => c.inMonth).length, 31, '12 月有 31 天');
  assert.equal(g.find((c) => c.inMonth).day, '2026-12-01');
  for (let i = 1; i < g.length; i++) {
    assert.equal(g[i].day, addDays(g[i - 1].day, 1), `第 ${i} 格应该比前一格晚一天`);
    assert.equal(g[i].dow, i % 7);
    assert.equal(dayDate(g[i].day).getDay(), (i % 7) + 1 === 7 ? 0 : (i % 7) + 1, 'dow 和真实星期对不上');
  }
});

test('monthGrid：2 月只有 28 格在月内，其余是邻月', () => {
  const g = monthGrid(2026, 1);
  assert.equal(g.filter((c) => c.inMonth).length, 28);
  assert.equal(g.filter((c) => !c.inMonth).length, 14);
});

// ---------------------------------------------------------------- 区间与预设

test('rangeDays：含两端', () => {
  assert.equal(rangeDays('2026-11-02', '2026-12-01'), 30);
  assert.equal(rangeDays('2026-12-01', '2026-12-01'), 1);
  assert.equal(rangeDays('2026-12-01', '2026-11-02'), 30, '反着传也算');
  assert.equal(rangeDays(null, '2026-12-01'), 0);
  assert.equal(rangeDays('2026-02-31', '2026-12-01'), 0);
});

test('presets：近 N 天 = 今天往前 N-1 天（含今天）', () => {
  const p = Object.fromEntries(presets(TODAY).map((x) => [x.id, x]));
  assert.deepEqual([p.today.from, p.today.to], [TODAY, TODAY]);
  assert.deepEqual([p.yesterday.from, p.yesterday.to], ['2026-11-30', '2026-11-30']);
  assert.deepEqual([p['7d'].from, p['7d'].to], ['2026-11-25', TODAY]);
  assert.deepEqual([p['30d'].from, p['30d'].to], ['2026-11-02', TODAY]);
  assert.deepEqual([p['90d'].from, p['90d'].to], ['2026-09-03', TODAY]);
  assert.deepEqual([p.thisMonth.from, p.thisMonth.to], ['2026-12-01', TODAY]);
  assert.deepEqual([p.lastMonth.from, p.lastMonth.to], ['2026-11-01', '2026-11-30']);
});

test('presets：上月跨年、平月都算对', () => {
  const jan = Object.fromEntries(presets('2026-01-15').map((x) => [x.id, x]));
  assert.deepEqual([jan.lastMonth.from, jan.lastMonth.to], ['2025-12-01', '2025-12-31']);
  const mar = Object.fromEntries(presets('2026-03-15').map((x) => [x.id, x]));
  assert.deepEqual([mar.lastMonth.from, mar.lastMonth.to], ['2026-02-01', '2026-02-28']);
});

test('presets 的每个区间 rangeDays 都和名字对得上', () => {
  const p = Object.fromEntries(presets(TODAY).map((x) => [x.id, x]));
  assert.equal(rangeDays(p['7d'].from, p['7d'].to), 7);
  assert.equal(rangeDays(p['30d'].from, p['30d'].to), 30);
  assert.equal(rangeDays(p['90d'].from, p['90d'].to), 90);
});

test('matchPreset：对得上返回 id，对不上是 custom', () => {
  assert.equal(matchPreset('2026-11-02', TODAY, TODAY), '30d');
  assert.equal(matchPreset(TODAY, TODAY, TODAY), 'today');
  assert.equal(matchPreset('2026-11-01', '2026-11-30', TODAY), 'lastMonth');
  assert.equal(matchPreset('2026-11-10', TODAY, TODAY), 'custom');
  assert.equal(matchPreset(null, null, TODAY), 'custom');
});

test('fmtRange：同年省年，跨年两边都带年', () => {
  assert.equal(fmtRange('2026-11-02', TODAY, TODAY), '11/02 - 12/01');
  assert.equal(fmtRange('2025-11-02', '2026-01-05', TODAY), '2025/11/02 - 2026/01/05');
  assert.equal(fmtRange('2025-01-02', '2025-03-04', TODAY), '2025/01/02 - 2025/03/04', '同年但不是今年也要带年');
  assert.equal(fmtRange(null, null, TODAY), '全部时间');
});

// ---------------------------------------------------------------- 点击状态机

test('clickDay：起点 → 终点', () => {
  let sel = clickDay(null, '2026-11-10');
  assert.deepEqual(sel, { start: '2026-11-10', end: null, done: false });
  sel = clickDay(sel, '2026-11-20');
  assert.deepEqual(sel, { start: '2026-11-10', end: '2026-11-20', done: true });
});

test('clickDay：点得比起点早，就当新起点', () => {
  const sel = clickDay({ start: '2026-11-20', end: null }, '2026-11-10');
  assert.deepEqual(sel, { start: '2026-11-10', end: null, done: false });
});

test('clickDay：点同一天 = 单日区间', () => {
  const sel = clickDay({ start: '2026-11-20', end: null }, '2026-11-20');
  assert.deepEqual(sel, { start: '2026-11-20', end: '2026-11-20', done: true });
});

test('clickDay：已经选完整段，再点就是新起点', () => {
  const sel = clickDay({ start: '2026-11-10', end: '2026-11-20' }, '2026-11-25');
  assert.deepEqual(sel, { start: '2026-11-25', end: null, done: false });
});

test('between：含两端，顺序无所谓', () => {
  assert.equal(between('2026-11-05', '2026-11-01', '2026-11-10'), true);
  assert.equal(between('2026-11-05', '2026-11-10', '2026-11-01'), true);
  assert.equal(between('2026-11-01', '2026-11-01', '2026-11-10'), true);
  assert.equal(between('2026-11-10', '2026-11-01', '2026-11-10'), true);
  assert.equal(between('2026-10-31', '2026-11-01', '2026-11-10'), false);
  assert.equal(between('2026-11-11', '2026-11-01', '2026-11-10'), false);
});

test('WEEKDAYS 周一起', () => {
  assert.deepEqual(WEEKDAYS, ['一', '二', '三', '四', '五', '六', '日']);
});
