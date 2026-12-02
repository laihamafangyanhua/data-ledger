// 日期区间选择器 —— DeepSeek 同款：左边一列预设，右边双月日历拖区间
//
// 拆成两层：
//   · 上半部分是纯函数（预设计算 / 月历格子 / 点击状态机），不碰 DOM，
//     可以在 Node 里直接测（test/datepicker.test.mjs）。
//   · 下半部分 createRangePicker 才碰 DOM，把纯函数的结果画出来。
//
// 日期一律用本地时区的 'YYYY-MM-DD' 字符串，和后端 normRange 的 from/to 对齐。
// 为什么不用 Date 对象传来传去：跨 0 点、跨月的比较用字符串比大小最不容易出错。

// ---------------------------------------------------------------- 纯函数

const DAY_MS = 86400000;

/** 本地日期 → 'YYYY-MM-DD' */
export function toDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 'YYYY-MM-DD' → 本地 0 点的 Date；格式不对返回 null */
export function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // 2026-02-31 会被 JS 自动滚成 3 月 3 日，要识破
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) {
    return null;
  }
  return d;
}

export function addDays(s, n) {
  const d = parseDay(s);
  if (!d) return s;
  d.setDate(d.getDate() + n);
  return toDateStr(d);
}

/** 月首 / 月末 */
export function monthStart(s) {
  return s.slice(0, 7) + '-01';
}
export function monthEnd(s) {
  const d = parseDay(s);
  if (!d) return s;
  return toDateStr(new Date(d.getFullYear(), d.getMonth() + 1, 0));
}

/** 月份偏移：{ year: 2026, month: 11 } + 2 → { year: 2027, month: 1 }（month 从 0 起） */
export function shiftMonth(year, month, delta) {
  const d = new Date(year, month + delta, 1);
  return { year: d.getFullYear(), month: d.getMonth() };
}

/**
 * 某个月的 42 格（6 行 × 7 列，周一起）。前后补上邻月的日子，
 * 这样格子永远整齐，点邻月的日期也能直接选。
 * @returns {{ day: string, inMonth: boolean, dow: number }[]}
 */
export function monthGrid(year, month) {
  const first = new Date(year, month, 1);
  // 周一起：周一=0 … 周日=6
  const lead = (first.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - lead);
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    cells.push({
      day: toDateStr(d),
      inMonth: d.getMonth() === month,
      dow: i % 7,
    });
  }
  return cells;
}

/** 含两端的天然天数；反着传也算对（取绝对值），输入不合法返回 0 */
export function rangeDays(from, to) {
  const a = parseDay(from);
  const b = parseDay(to);
  if (!a || !b) return 0;
  return Math.abs(Math.round((b - a) / DAY_MS)) + 1;
}

/** 预设列表。today 可注入，测试时就能固定"今天" */
export function presets(today = toDateStr(new Date())) {
  const yst = addDays(today, -1);
  const thisMonthStart = monthStart(today);
  const lastMonth = shiftMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, -1);
  const lastMonthStart = `${lastMonth.year}-${String(lastMonth.month + 1).padStart(2, '0')}-01`;
  return [
    { id: 'today', label: '今天', from: today, to: today },
    { id: 'yesterday', label: '昨天', from: yst, to: yst },
    { id: '7d', label: '近 7 天', from: addDays(today, -6), to: today },
    { id: '30d', label: '近 30 天', from: addDays(today, -29), to: today },
    { id: '90d', label: '近 90 天', from: addDays(today, -89), to: today },
    { id: 'thisMonth', label: '本月', from: thisMonthStart, to: today },
    { id: 'lastMonth', label: '上月', from: lastMonthStart, to: monthEnd(lastMonthStart) },
  ];
}

/** 当前区间对应哪个预设；对不上就是 'custom' */
export function matchPreset(from, to, today = toDateStr(new Date())) {
  if (!from || !to) return 'custom';
  const hit = presets(today).find((p) => p.from === from && p.to === to);
  return hit ? hit.id : 'custom';
}

/** 触发按钮上的文案：同年省略年份，跨年两边都带 */
export function fmtRange(from, to, today = toDateStr(new Date())) {
  if (!from || !to) return '全部时间';
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const thisYear = from.slice(0, 4) === today.slice(0, 4);
  const f = (s) => (sameYear && thisYear ? s.slice(5).replace('-', '/') : s.replace(/-/g, '/'));
  return `${f(from)} - ${f(to)}`;
}

/**
 * 点一个日期的状态机。
 *   没有起点 / 已经选完整段 → 这次点击作为新起点
 *   有起点没终点       → 这次点击作为终点（比起点早就当作新起点）
 * 返回 { start, end, done }，done=true 表示这一段选完了。
 */
export function clickDay(sel, day) {
  const start = sel?.start || null;
  const end = sel?.end || null;
  if (!start || end) return { start: day, end: null, done: false };
  if (day < start) return { start: day, end: null, done: false };
  if (day === start) return { start: day, end: day, done: true };
  return { start, end: day, done: true };
}

/** 日历上两个格子之间（含两端）的判断，用于 hover 预览 */
export function between(day, a, b) {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  return day >= lo && day <= hi;
}

export const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

// ---------------------------------------------------------------- 组件

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * @param {object} deps
 * @param {string} deps.from  初始区间起 'YYYY-MM-DD'
 * @param {string} deps.to    初始区间止
 * @param {(r: {from: string, to: string, preset: string}) => void} deps.onChange
 * @param {string} [deps.today] 用来算预设的"今天"，默认取系统时间
 * @param {string} [deps.platform] 导出链接用：平台 id（可空）
 * @param {string} [deps.account] 导出链接用：账号 id（可空）
 */
export function createRangePicker({ from, to, onChange, today = toDateStr(new Date()), platform = null, account = null }) {
  const root = document.createElement('div');
  root.className = 'dp';

  const state = {
    from,
    to,
    sel: null, // 日历里正在拖的 { start, end }
    hover: null,
    view: null, // 左侧月份 { year, month }
    open: false,
  };

  function query(extra = {}) {
    const sp = new URLSearchParams();
    sp.set('from', state.from);
    sp.set('to', state.to);
    if (platform) sp.set('platform', platform);
    if (account) sp.set('account', account);
    for (const [k, v] of Object.entries(extra)) if (v) sp.set(k, v);
    return sp.toString();
  }

  function apply(from, to, preset, close = true) {
    state.from = from;
    state.to = to;
    state.sel = null;
    state.hover = null;
    if (close) closePop();
    paint();
    onChange?.({ from, to, preset });
  }

  function openPop() {
    state.open = true;
    // 打开时左月 = 区间起点所在月；右月 = 下个月
    const f = parseDay(state.from) || parseDay(today);
    state.view = { year: f.getFullYear(), month: f.getMonth() };
    state.sel = { start: state.from, end: state.to };
    paint();
    root.querySelector('.dp-trigger')?.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onKey);
  }

  function closePop() {
    state.open = false;
    document.removeEventListener('mousedown', onOutside, true);
    document.removeEventListener('keydown', onKey);
    paint();
  }

  function onOutside(e) {
    if (!root.contains(e.target)) closePop();
  }
  function onKey(e) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closePop();
    }
  }

  function monthHtml(vm) {
    const grid = monthGrid(vm.year, vm.month);
    const title = `${vm.year}年${vm.month + 1}月`;
    const cells = grid.map((c) => {
      const cls = ['dp-day'];
      if (!c.inMonth) cls.push('out');
      if (c.day === today) cls.push('today');
      if (c.day > today) cls.push('future');
      const a = state.sel?.start;
      const b = state.sel?.end || state.hover;
      if (c.day === state.sel?.start || c.day === state.sel?.end) cls.push('edge');
      else if (a && b && between(c.day, a, b)) cls.push('in');
      return `<button type="button" class="${cls.join(' ')}" data-day="${c.day}" tabindex="-1">${Number(c.day.slice(8))}</button>`;
    }).join('');
    return `<div class="dp-month" role="grid" aria-label="${title}">
      <div class="dp-month-title">${title}</div>
      <div class="dp-week">${WEEKDAYS.map((w) => `<span>${w}</span>`).join('')}</div>
      <div class="dp-grid">${cells}</div>
    </div>`;
  }

  function paint() {
    const preset = matchPreset(state.from, state.to, today);
    const presetLabel = preset === 'custom' ? '自定义' : presets(today).find((p) => p.id === preset).label;
    const v = state.view || { year: today.slice(0, 4), month: Number(today.slice(5, 7)) - 1 };
    const right = shiftMonth(Number(v.year), Number(v.month), 1);

    root.innerHTML = `
      <button type="button" class="dp-trigger" aria-haspopup="dialog" aria-expanded="${state.open}">
        <span class="dp-ico" aria-hidden="true">▦</span>
        <b class="dp-text">${esc(fmtRange(state.from, state.to, today))}</b>
        <span class="dp-tag">${esc(presetLabel)}</span>
        <span class="dp-caret" aria-hidden="true">▾</span>
      </button>
      ${
        state.open
          ? `<div class="dp-pop" role="dialog" aria-label="选择日期区间">
        <div class="dp-presets" role="listbox" aria-label="快捷区间">
          ${presets(today)
            .map(
              (p) => `<button type="button" class="dp-preset ${preset === p.id ? 'on' : ''}" data-preset="${p.id}">${esc(p.label)}</button>`
            )
            .join('')}
          <button type="button" class="dp-preset ${preset === 'custom' ? 'on' : ''}" data-preset="custom">自定义</button>
        </div>
        <div class="dp-cal">
          <div class="dp-cal-head">
            <button type="button" class="dp-nav" data-nav="-1" title="往前一个月" aria-label="往前一个月">‹</button>
            <div class="dp-months">${monthHtml(v)}${monthHtml(right)}</div>
            <button type="button" class="dp-nav" data-nav="1" title="往后一个月" aria-label="往后一个月">›</button>
          </div>
          <div class="dp-foot">
            <span class="dp-range-text">${esc(state.from.replace(/-/g, '/'))} → ${esc(state.to.replace(/-/g, '/'))} · 共 ${rangeDays(state.from, state.to)} 天</span>
            <button type="button" class="dp-today" data-day="${today}">回到今天</button>
          </div>
        </div>
      </div>`
          : ''
      }
    `;
    bind();
  }

  function bind() {
    root.querySelector('.dp-trigger')?.addEventListener('click', () => (state.open ? closePop() : openPop()));
    root.querySelectorAll('[data-preset]').forEach((b) =>
      b.addEventListener('click', () => {
        const id = b.dataset.preset;
        if (id === 'custom') {
          // "自定义"只是把焦点交给日历：清掉当前选中，等用户点起点
          state.sel = null;
          state.hover = null;
          paint();
          return;
        }
        const p = presets(today).find((x) => x.id === id);
        if (p) apply(p.from, p.to, p.id);
      })
    );
    root.querySelectorAll('[data-nav]').forEach((b) =>
      b.addEventListener('click', () => {
        const d = Number(b.dataset.nav);
        const v = state.view || { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) - 1 };
        state.view = shiftMonth(v.year, v.month, d);
        paint();
      })
    );
    root.querySelectorAll('.dp-day').forEach((b) => {
      const day = b.dataset.day;
      if (day > today) return; // 未来的日子不响应
      b.addEventListener('click', () => {
        const next = clickDay(state.sel, day);
        if (next.done) {
          apply(next.start, next.end, matchPreset(next.start, next.end, today));
        } else {
          state.sel = next;
          state.hover = null;
          paint();
        }
      });
      b.addEventListener('mouseenter', () => {
        if (state.sel?.start && !state.sel?.end) {
          state.hover = day;
          paint();
        }
      });
    });
    root.querySelector('.dp-today')?.addEventListener('click', () => {
      const f = parseDay(today);
      state.view = { year: f.getFullYear(), month: f.getMonth() };
      paint();
    });
  }

  /** 外部改区间（比如切平台后保持同一个区间） */
  function setValue({ from: f, to: t }) {
    if (f && t) {
      state.from = f;
      state.to = t;
    }
    if (!state.open) paint();
  }

  paint();
  return { el: root, setValue, open: openPop, close: closePop, query };
}
