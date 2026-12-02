// 页面渲染：总览页 / 平台页 / 设置页
//
// 全部是纯函数（数据进、HTML 字符串出），不碰 DOM、不做计算。
// 这样可以在在 Node 里直接测（见 test/ui-render.test.mjs），改版式不怕改坏数字。
//
// 设计依据（用户原话）：
//   "点击哪个就整页单独显示的是哪个平台的数据"
//   → 平台页是一整个页面，不是一张卡。主数字、趋势、作品表、粉丝、节奏，全在一屏内。
//   "两个公众号怎么展示和收纳"（多账号）
//   → 平台页顶部一条账号栏：全部 / 各账号 切换；总览页按平台合并，卡上标几个号。
//   "像 DeepSeek 那种日期选择" → 日期条：预设 + 双月日历 + 自定义区间（见 datepicker.mjs）

import { sparkline, bars, ring, rankBars, F } from './viz.mjs';
import { fmtRange, rangeDays, presets } from './datepicker.mjs';
import { platformGrid } from './panels.mjs';
import { analysisSection, aiInsightSection } from './insights.mjs';
import { colorOf, nameOf, timeText } from './shared.mjs';

const { esc, fmt, kfmt } = F;

/** 品牌署名：顶栏 / 设置页 / 对话头像 / 窗口标题都带这个（用户的铁律：ID 和 logo 必须在） */
export const BRAND_ID = '糖果城的小母牛';
export const LOGO_SRC = '/ui/assets/logo.jpg';

/** 增量徽标：必须带箭头（色盲可用），不能只靠颜色 */
export function delta(gain, { suffix = '' } = {}) {
  if (gain == null) return '<span class="delta flat">–</span>';
  const cls = gain > 0 ? 'up' : gain < 0 ? 'down' : 'flat';
  const mark = gain > 0 ? '↑' : gain < 0 ? '↓' : '→';
  const sign = gain > 0 ? '+' : '';
  return `<span class="delta ${cls}"><span aria-hidden="true">${mark}</span> ${sign}${fmt(gain)}${suffix}</span>`;
}

// ---------------------------------------------------------------- 日期区间

/** 把区间说成人话：预设用预设名，自定义区间直接写日期 */
export function rangeScopeText(RANGE, today) {
  if (!RANGE?.from || !RANGE?.to) return '全部时间';
  const r = RANGE;
  if (r.preset && r.preset !== 'custom') {
    const p = presets(today).find((x) => x.id === r.preset);
    if (p) return p.label;
  }
  return `${fmtRange(r.from, r.to, today)} · ${rangeDays(r.from, r.to)} 天`;
}

/** 缺省区间：近 30 天（和后端默认值一致） */
export function defaultRange(today) {
  const p = presets(today).find((x) => x.id === '30d');
  return { from: p.from, to: p.to, preset: '30d', days: rangeDays(p.from, p.to) };
}

/**
 * 日期条：左边日期选择器（挂载点由 app.js 接管），右边导出菜单。
 * 旧的 7/30/90 分段按钮被日期选择器的预设列取代，这里不再重复。
 */
export function rangeBar({ RANGE, platform = null, account = null }) {
  const qs = new URLSearchParams();
  if (RANGE?.from && RANGE?.to) {
    qs.set('from', RANGE.from);
    qs.set('to', RANGE.to);
  }
  if (platform) qs.set('platform', platform);
  if (account) qs.set('account', account);
  const q = qs.toString();
  const scope = platform ? nameOf(platform) : '全部平台';
  return `<div class="range-bar">
    <div class="dp-slot" id="dp-slot"></div>
    <span class="wb-hint">${esc(scope)} · 各平台口径不同，不做跨平台加总</span>
    <div class="rb-spacer"></div>
    <div class="exp" id="exp-root">
      <button class="btn" id="btn-export" aria-haspopup="menu" aria-expanded="false" title="导出当前区间的数据">导出 ▾</button>
      <div class="exp-menu" id="exp-menu" role="menu" hidden>
        <a class="exp-item" role="menuitem" id="exp-csv" href="/api/export.csv?${esc(q)}" download>
          <b>CSV</b><span>作品明细表，Excel 直接打开</span>
        </a>
        <a class="exp-item" role="menuitem" id="exp-zip" href="/api/export.zip?${esc(q)}" download>
          <b>ZIP</b><span>整包：作品 + 每日汇总 + 粉丝 + 说明</span>
        </a>
      </div>
    </div>
  </div>`;
}

/**
 * 互动率口径说明。按平台不一样，因为各平台"互动"的构成不同：
 *   公众号的评论数包含作者自己的留言回复，所以小阅读量的文章互动率可能超过 100%，不是算错。
 */
function rateTip(platformId) {
  const common = '互动率 =（赞 + 评 + 藏/在看 + 转）÷ 阅读/播放，只累加平台真的给的项';
  if (platformId === 'wechat') {
    return `${common}。公众号的"评论"含作者回复的留言，阅读少时可能超过 100%，属正常。`;
  }
  if (platformId === 'douyin') return `${common}。抖音后台"收藏"和"点赞"分开给。`;
  return common;
}

// ================================================================ 总览页

/**
 * 总览页：一眼看全局。
 *   1. 四张关键数字（总量 / 粉丝 / 互动率 / 覆盖）—— 横排，等重
 *   2. 各平台趋势（大面积）
 *   3. 平台卡（每张卡右上角有「进入 →」，点了切到该平台页）
 *   4. 量化分析
 */
export function overviewPage({ O, T, P, AN, PB, RANGE, META, today, aiState = null }) {
  const scope = rangeScopeText(RANGE, today);
  const c = O.cards;
  const okCount = O.coverage?.withData ?? (O.platforms || []).filter((p) => p.lastSyncAt).length;
  const total = O.coverage?.total ?? ((O.platforms || []).length + (O.missing || []).length);
  const acctCount = (O.accounts || []).length;
  const multi = (PB?.blocks || []).filter((b) => (b.accounts || []).length > 1).length;

  const cards = [
    statCard(c.views.label, kfmt(c.views.value), c.views.gain == null ? '还没有昨日数据可比' : `较昨日 ${delta(c.views.gain)}`, 'lead'),
    statCard(c.followers.label, kfmt(c.followers.value), c.followers.gain == null ? '还没有昨日数据可比' : `较昨日 ${delta(c.followers.gain)}`),
    statCard(c.rate.label, c.rate.formatted, `互动 ${fmt(O.interactions)}`),
    statCard('账号覆盖', `${okCount} / ${total}`, O.missing.length ? `${O.missing.length} 个今天没采到` : '今天全部有数据', '', `${acctCount} 个账号${multi ? ` · ${multi} 个平台多号合并` : ''}`),
  ].join('');

  return `
    ${missingBanner(O)}
    ${rangeBar({ RANGE })}
    <section class="stats-row">${cards}</section>
    <section class="panel">
      <div class="ph">
        <h3>各平台趋势</h3>
        <span class="note">${esc(scope)} · 堆叠 · 多账号合并</span>
      </div>
      <div class="chart" id="c-trend"></div>
      <div class="legend">${legendOf(T, O.platforms)}</div>
    </section>
    <section class="section-head">
      <h3>平台</h3>
      <span class="muted">点卡片右上角进入单平台页 · 多账号在单平台页里切换</span>
    </section>
    ${platformGrid(PB, RANGE?.days || 30)}
    ${analysisSection(AN)}
    ${aiInsightSection(aiState)}
  `;
}

function legendOf(T, platforms) {
  if (!T?.length) return '';
  return (platforms || [])
    .filter((p) => T.some((d) => d.byPlatform[p.platform] != null))
    .map((p) => {
      const sum = T.reduce((s, d) => s + (d.byPlatform[p.platform] ?? 0), 0);
      return `<span class="lg"><i style="background:${colorOf(p.platform)}"></i>${esc(p.name)} ${kfmt(sum)}</span>`;
    })
    .join('');
}

function statCard(label, value, foot, cls = '', tag = '') {
  return `<div class="stat ${cls}">
    <div class="stat-label">${esc(label)}${tag ? `<span class="stat-tag">${esc(tag)}</span>` : ''}</div>
    <div class="stat-value">${value}</div>
    <div class="stat-foot">${foot}</div>
  </div>`;
}

function missingBanner(O) {
  if (!O.missing.length) return '';
  const rows = O.missing.map((m) => {
    const acc = m.accountId && m.accountId !== 'default' ? ` · ${esc(m.label || m.accountId)}` : '';
    const acct = m.accountId ? ` data-account="${esc(m.accountId)}"` : '';
    const detail = m.lastError
      ? m.lastError
      : m.hasHistory
        ? `今天没更新，最近数据 ${m.lastDataDay}`
        : '还没采集成功过';
    return `<div class="miss-row">
      <i class="dot" style="background:${colorOf(m.platform)}"></i>
      <b>${esc(m.name)}${acc}</b>
      <span class="muted">${esc(detail)}</span>
      <button class="btn sm" data-login="${esc(m.platform)}"${acct}>去登录</button>
      <button class="btn sm ghost" data-only="${esc(m.platform)}"${acct}>只采它</button>
    </div>`;
  });
  return `<div class="banner warn miss-banner">
    <div class="banner-main"><b>${O.missing.length} 个账号今天还没数据</b><span class="muted">历史数据仍然保留；上次采集失败不等于从未采集成功。</span></div>
    ${rows.join('')}
  </div>`;
}

// ================================================================ 账号栏

/** 账号显示名：没起名的主号叫"主号"，其他显示 id */
export function accountLabel(a) {
  if (!a) return '';
  return a.label || (a.accountId === 'default' ? '主号' : a.accountId);
}

function accountState(a) {
  if (a.lastError) return 'bad';
  if (a.lastSyncAt) return 'ok';
  if (a.loginAt) return 'warn';
  return 'off';
}

/**
 * 账号栏：一个平台下有多个登录身份时的收纳方式。
 *   「全部」= 合并展示；点某个账号 = 只看它。
 *   选中具体账号后右侧出现：去登录 / 重命名 / 停用 / 删除。
 */
export function accountBar({ platform, accounts = [], selected = null, color }) {
  if (!platform) return '';
  const list = accounts.filter((a) => a.accountId !== undefined);
  const n = list.length;
  const sel = list.find((a) => a.accountId === selected) || null;
  const chip = (a) => {
    const on = selected === a.accountId;
    return `<button class="acct-chip ${on ? 'on' : ''} ${a.enabled === 0 ? 'off' : ''}" data-acct="${esc(a.accountId)}" role="tab" aria-selected="${on}" style="--pc:${color}">
      <i class="acct-dot ${accountState(a)}" title="${esc(a.lastError || (a.lastSyncAt ? '上次采集 ' + a.lastSyncAt : a.loginAt ? '已登录，没采过' : '没登录'))}"></i>
      ${esc(accountLabel(a))}
      ${a.hasData ? '' : '<small>没数据</small>'}
    </button>`;
  };
  const ops = sel
    ? `<span class="acct-ops">
        <button class="btn sm" data-login="${esc(platform)}" data-account="${esc(sel.accountId)}" ${sel.loginAt && !sel.lastError ? 'disabled' : ''}>去登录</button>
        <button class="btn sm ghost" data-acct-rename="${esc(platform)}" data-account="${esc(sel.accountId)}">重命名</button>
        <button class="btn sm ghost" data-acct-toggle="${esc(platform)}" data-account="${esc(sel.accountId)}" data-enabled="${sel.enabled === 0 ? 1 : 0}">${sel.enabled === 0 ? '启用' : '停用'}</button>
        ${
          sel.accountId !== 'default'
            ? `<button class="btn sm ghost danger" data-acct-del="${esc(platform)}" data-account="${esc(sel.accountId)}">删除</button>`
            : ''
        }
      </span>`
    : '';
  return `<div class="acct-bar" style="--pc:${color}">
    <span class="acct-label">账号</span>
    <div class="acct-chips" role="tablist" aria-label="${esc(nameOf(platform))} 的账号">
      <button class="acct-chip ${selected == null ? 'on' : ''}" data-acct="" role="tab" aria-selected="${selected == null}">全部<em>${n}</em></button>
      ${list.map(chip).join('')}
    </div>
    <button class="acct-add" data-acct-add="${esc(platform)}" title="再加一个登录身份（比如第二个公众号）">＋ 添加账号</button>
    ${ops}
  </div>`;
}

// ================================================================ 平台页

/**
 * 单平台页：整页只讲这一个平台。
 *
 * 版式：
 *   ┌ 日期条 · 导出                                     ┐
 *   ├ 账号栏：全部 / 主号 / 小号 · 添加账号 · 账号操作   ┤
 *   ├ 头部：平台名 · 状态 · 主数字（播放） · 较上期       ┤
 *   ├ 指标条：赞 / 评 / 藏 / 转 · 互动率 · 粉丝          ┤
 *   ├ 大图：区间内趋势                                  ┤
 *   ├ 左：作品榜（表格）        右：发布节奏 + 集中度     ┤
 *   └ 指标说明                                           ┘
 */
export function platformPage({ id, O, PB, RANGE, ACCOUNT = null, today }) {
  const scope = rangeScopeText(RANGE, today);
  const WIN = RANGE?.days || 30;
  const b = PB?.blocks?.find((x) => x.platform === id);
  const ov = O.platforms.find((p) => p.platform === id) || O.missing.find((m) => m.platform === id);
  const name = nameOf(id);
  const accounts = b?.accounts || [];

  if (!b) {
    return `<div class="empty-page">
      <h2>${esc(name)}</h2>
      <p class="muted">这个平台还没注册。</p>
    </div>`;
  }

  const color = colorOf(id);
  const acctParam = ACCOUNT ? `&account=${encodeURIComponent(ACCOUNT)}` : '';
  const head = `
    ${rangeBar({ RANGE, platform: id, account: ACCOUNT })}
    ${accountBar({ platform: id, accounts, selected: ACCOUNT, color })}
  `;

  if (!b.hasData) {
    return `${head}${emptyPlatformPage(b, ov, WIN, scope, ACCOUNT)}`;
  }

  const footBits = [];
  if (b.fans.current != null) {
    footBits.push(`粉丝 <b>${kfmt(b.fans.current)}</b>（${b.fans.gainInPeriod > 0 ? '+' : ''}${fmt(b.fans.gainInPeriod)}）`);
  }
  if (b.cadence.count > 0) {
    footBits.push(`区间内发 <b>${b.cadence.count}</b> 篇${b.cadence.avgGapDays != null ? ` · 平均 <b>${b.cadence.avgGapDays}</b> 天一篇` : ''}`);
  }
  if (b.perPost.views != null) footBits.push(`单篇均 <b>${kfmt(b.perPost.views)}</b>`);
  if (accounts.length > 1 && !ACCOUNT) footBits.push(`<b>${accounts.length}</b> 个账号合并`);

  // 趋势：数据点够画折线，不够画柱，再不够就说清楚
  const validPts = b.series.filter((d) => d.total != null);
  let chart;
  if (validPts.length >= 8) {
    chart = `<div class="big-spark">${sparkline(b.series, color, `${name} ${b.viewsLabel}`)}</div>`;
  } else if (validPts.length >= 3) {
    chart = bars(b.series, color, { tipPrefix: `${name} 每日`, unit: '' });
  } else {
    chart = `<div class="empty trend-empty">
      <div class="trend-empty-n">${validPts.length} <small>天</small></div>
      <div>数据还看不出趋势，攒够 3 天再来</div>
      <div class="muted small">每天点一次「立即采集」就行，采集在后台跑不弹窗</div>
    </div>`;
  }

  // 指标条：只列平台真的有的
  const metricChips = b.metrics
    .filter((m) => m.key !== 'views')
    .map((m) => {
      const v = m.fromExtra ? (b.posts?.[0]?.extra?.[m.key] ?? null) : b.totals[m.key];
      return `<div class="chip-stat${v == null ? ' na' : ''}">
        <div class="chip-v">${v == null ? '–' : kfmt(v)}</div>
        <div class="chip-l">${esc(m.label)}</div>
      </div>`;
    })
    .join('');

  // 作品表
  const postRows = b.posts
    .map((p, i) => {
      const link = p.url
        ? `<a href="${esc(p.url)}" target="_blank" rel="noopener" title="${esc(p.title)}">${esc(p.title || '（无标题）')}</a>`
        : `<span title="${esc(p.title)}">${esc(p.title || '（无标题）')}</span>`;
      const pub = p.published_at ? p.published_at.slice(0, 10) : '–';
      return `<tr>
        <td class="rank-no">${i + 1}</td>
        <td class="post-title">${link}<span class="post-date">${pub}</span></td>
        ${b.metrics
          .map((m) => {
            const v = m.fromExtra ? p.extra?.[m.key] : p[m.key];
            return `<td class="num${v == null ? ' nodata' : ''}">${v == null ? '–' : kfmt(v)}</td>`;
          })
          .join('')}
        <td class="num">${esc(p.rateText)}</td>
      </tr>`;
    })
    .join('');

  return `
    ${head}
    <header class="p-hero" style="--pc:${color}">
      <div class="p-hero-name">
        <i class="dot big" style="background:${color}"></i>
        <h2>${esc(name)}</h2>
        ${platformStatePill(ov, b)}
        ${accounts.length > 1 && ACCOUNT ? `<span class="pill accent">${esc(accountLabel(accounts.find((a) => a.accountId === ACCOUNT)))}</span>` : ''}
      </div>
      <div class="p-hero-main">
        <div class="p-hero-label">${esc(b.viewsLabel)} · ${esc(scope)}</div>
        <div class="p-hero-value">${kfmt(b.totals.views)}</div>
        <div class="p-hero-delta">${wowBadge(b.wow)}</div>
      </div>
      <div class="p-hero-side">
        ${b.note ? `<p class="p-note">${esc(b.note)}</p>` : ''}
        <div class="p-foot">${footBits.map((x) => `<span>${x}</span>`).join('')}</div>
      </div>
    </header>

    <section class="metric-strip">
      <div class="chip-stat accent"><div class="chip-v">${esc(b.rateText)}</div><div class="chip-l">互动率</div></div>
      ${metricChips}
      <div class="chip-spacer"></div>
      <button class="btn sm ghost" data-only="${esc(id)}"${ACCOUNT ? ` data-account="${esc(ACCOUNT)}"` : ''}>重新采集${ACCOUNT ? '这个账号' : '这个平台'}</button>
    </section>

    <section class="panel">
      <div class="ph"><h3>${esc(b.viewsLabel)}趋势</h3><span class="note">${esc(scope)}</span></div>
      <div class="chart big">${chart}</div>
    </section>

    <div class="two-col">
      <section class="panel post-panel">
        <div class="ph"><h3>作品榜</h3><span class="note">按${esc(b.viewsLabel)}降序 · 共 ${b.posts.length} 篇${acctParam ? '' : ''}</span></div>
        <div class="table-scroll">
          <table class="post-table">
            <thead><tr>
              <th>#</th><th>作品</th>
              ${b.metrics.map((m) => `<th class="num">${esc(m.short)}</th>`).join('')}
              <th class="num" data-tip="${esc(rateTip(id))}">互动率<i class="th-info">?</i></th>
            </tr></thead>
            <tbody>${postRows}</tbody>
          </table>
        </div>
      </section>
      <div class="side-col">
        ${cadenceCard(b, scope)}
        ${concentrationCardFor(b)}
        ${collectStateCard(ov, b, ACCOUNT)}
      </div>
    </div>
  `;
}

function platformStatePill(ov, b) {
  if (ov?.lastError) return `<span class="pill bad" title="${esc(ov.lastError)}">采集异常</span>`;
  if (b.lastCollected) return `<span class="pill ok">数据截止 ${timeText(b.lastCollected)}</span>`;
  return `<span class="pill">未采集</span>`;
}

function wowBadge(w) {
  if (!w || w.change == null) return '<span class="wow flat">暂无对比（数据不够两周）</span>';
  const cls = w.direction === 'up' ? 'up' : w.direction === 'down' ? 'down' : 'flat';
  const arrow = w.direction === 'up' ? '↑' : w.direction === 'down' ? '↓' : '→';
  return `<span class="wow ${cls}" data-tip="${esc(`本周 ${fmt(w.thisWeek)} / 上周 ${fmt(w.lastWeek)}`)}">
    ${arrow} ${esc(w.text)} <span class="muted">周环比</span>
  </span>`;
}

function cadenceCard(b, scope) {
  const c = b.cadence;
  const gap = c.avgGapDays;
  let hint;
  if (!c.count) hint = '这段时间没有发布记录';
  else if (gap == null) hint = `发了 ${c.count} 篇，只有 1 篇时算不出间隔`;
  else if (gap <= 2) hint = `平均 ${gap} 天一篇，节奏很密`;
  else if (gap <= 7) hint = `平均 ${gap} 天一篇，每周一篇以上`;
  else hint = `平均 ${gap} 天一篇，节奏偏慢`;

  return `<section class="panel">
    <div class="ph"><h3>发布节奏</h3></div>
    <div class="insight-value">${c.count}<span class="insight-unit">篇</span></div>
    <div class="insight-sub">${esc(scope)} · 近 7 天 ${c.last7Days} 篇<br>${esc(hint)}</div>
  </section>`;
}

/** 集中度：前 3 篇占多少播放（按本平台的榜算） */
function concentrationCardFor(b) {
  const posts = b.posts || [];
  if (!posts.length || b.totals.views == null) {
    return `<section class="panel"><div class="ph"><h3>播放集中度</h3></div><div class="insight-sub">还没有足够的作品数据</div></section>`;
  }
  const top3 = posts.slice(0, 3).reduce((s, p) => s + (p.views || 0), 0);
  const ratio = b.totals.views ? top3 / b.totals.views : null;
  const pct = ratio == null ? '–' : Math.round(ratio * 100) + '%';
  let hint;
  if (ratio == null) hint = '还没有足够的作品数据';
  else if (ratio >= 0.5) hint = `前 3 篇占了 ${pct}，高度依赖少数作品`;
  else if (ratio >= 0.3) hint = `前 3 篇占了 ${pct}，分布较集中`;
  else hint = `前 3 篇占了 ${pct}，播放分布比较均匀`;

  return `<section class="panel">
    <div class="ph"><h3>播放集中度</h3></div>
    <div class="insight-row">
      ${ring(ratio, 'var(--pc, var(--accent))', pct)}
      <div>
        <div class="insight-value sm">${kfmt(top3)}</div>
        <div class="insight-sub tight">前 3 篇${esc(b.viewsLabel)}</div>
      </div>
    </div>
    <div class="insight-sub">${esc(hint)}</div>
  </section>`;
}

/** 采集状态卡：有多个账号时逐行列出每个账号的状态 */
function collectStateCard(ov, b, ACCOUNT) {
  const accounts = b.accounts || [];
  const acctAttr = ACCOUNT ? ` data-account="${esc(ACCOUNT)}"` : '';
  const lines = [];
  if (accounts.length > 1) {
    for (const a of accounts) {
      const st = a.lastError ? `最近错误：${a.lastError}` : a.lastSyncAt ? `上次成功：${timeText(a.lastSyncAt)}` : '还没采集成功过';
      lines.push(`<div class="acct-row"><i class="acct-dot ${accountState(a)}" style="--pc:${colorOf(b.platform)}"></i><b>${esc(accountLabel(a))}</b><span class="muted">${esc(st)}</span></div>`);
    }
  } else {
    lines.push(b.lastCollected ? `上次成功：${timeText(b.lastCollected)}` : '还没采集成功过');
    if (ov?.lastError) lines.push(`最近错误：${ov.lastError}`);
  }
  return `<section class="panel">
    <div class="ph"><h3>采集状态</h3>${accounts.length > 1 ? `<span class="note">${accounts.length} 个账号</span>` : ''}</div>
    <div class="insight-sub">${lines.join('')}</div>
    <div class="btn-row">
      <button class="btn sm" data-login="${esc(b.platform)}"${acctAttr}>去登录</button>
      <button class="btn sm ghost" data-only="${esc(b.platform)}"${acctAttr}>只采它</button>
    </div>
  </section>`;
}

function emptyPlatformPage(b, ov, WIN, scope, ACCOUNT) {
  const acctAttr = ACCOUNT ? ` data-account="${esc(ACCOUNT)}"` : '';
  const hasHistory = (b.accounts || []).some((a) => a.lastSyncAt);
  const title = hasHistory ? '当前日期范围没有数据' : `还没采到${esc(b.name)}的数据`;
  const hint = hasHistory
    ? '账号以前采集成功过，可以调整日期范围查看；今天的数据需要采集后才会出现。'
    : esc(ov?.lastError || b.note || '第一次使用需要先扫码登录，扫一次长期有效。');
  return `
    <header class="p-hero" style="--pc:${colorOf(b.platform)}">
      <div class="p-hero-name">
        <i class="dot big" style="background:${colorOf(b.platform)}"></i>
        <h2>${esc(b.name)}</h2>
      </div>
      <div class="p-hero-main">
        <div class="p-hero-label">${esc(b.viewsLabel)} · ${esc(scope)}</div>
        <div class="p-hero-value muted">–</div>
      </div>
    </header>
    <div class="empty-page">
      <div class="empty-illu">○</div>
      <h3>${title}</h3>
      <p class="muted">${hint}</p>
      <div class="btn-row center">
        <button class="btn primary" data-login="${esc(b.platform)}"${acctAttr}>去登录</button>
        <button class="btn" data-only="${esc(b.platform)}"${acctAttr}>只采它</button>
        <button class="btn ghost" data-goto="overview">回总览</button>
      </div>
    </div>
  `;
}

// ================================================================ 设置页

export function settingsPage({ SETTINGS, BACKUPS, STATUS }) {
  const s = SETTINGS || {};
  const llm = s.llm || {};
  const bk = BACKUPS || { items: [], dir: '' };
  const profiles = llm.profiles || [];
  // 关于卡要显示版本号和数据目录，这两个在 /api/status 里，不在设置里
  const about = STATUS || {};

  const bytes = (n) => {
    if (n == null) return '–';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  };

  const backupRows = bk.items.length
    ? bk.items
        .slice(0, 6)
        .map(
          (b) =>
            `<div class="kv-row"><span class="mono small" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(b.name)}">${esc(b.name)}</span><span class="muted small">${bytes(b.bytes)}</span><button class="btn sm ghost" data-restore="${esc(b.name)}" title="用这个备份覆盖当前数据（会先自动保一份当前的）">恢复</button></div>`
        )
        .join('')
    : '<div class="muted small" style="padding:8px 0">还没有备份</div>';

  const effortText = {
    off: '不思考（最快最便宜）',
    low: '低（想一下就答）',
    medium: '中（默认，够用）',
    high: '高（复杂问题再开，慢且贵）',
  };

  return `<div class="settings-page">
    <div class="section-head">
      <h3>设置</h3>
      <span class="muted">对话面板和「AI 解读」都读这里</span>
      <button class="btn sm" id="btn-close-settings" style="margin-left:auto">← 返回</button>
    </div>
    <div class="settings-grid">
      <section class="panel">
        <div class="ph"><h4>自动采集</h4></div>
        <div class="field">
          <label>每天几点采</label>
          <input type="time" id="in-time" value="${esc(s.collectTime || '08:30')}">
        </div>
        <div class="field">
          <label>启用定时</label>
          <label class="switch">
            <input type="checkbox" id="in-auto" ${s.autoCollect ? 'checked' : ''}>
            <span>${s.autoCollect ? '已开启' : '已关闭'}</span>
          </label>
        </div>
        <div class="muted small">
          ${esc(s.scheduler?.nextRunHint || '')}
          ${s.scheduler?.lastRunDay ? `· 上次成功 ${esc(s.scheduler.lastRunDay)}` : '· 从未成功采集'}
        </div>
      </section>

      <section class="panel">
        <div class="ph"><h4>数据备份</h4></div>
        <div class="muted small" style="margin-bottom:8px;word-break:break-all">${esc(bk.dir || '')}</div>
        ${backupRows}
        <button class="btn sm" id="btn-backup" style="margin-top:10px">立即备份一次</button>
      </section>

      <section class="panel span2">
        <div class="ph">
          <h4>大模型</h4>
          <span class="note">对话面板和「AI 解读」都用这一套配置</span>
        </div>
        <div class="field-row">
          <div class="field">
            <label>供应商</label>
            <select id="in-llm-provider">
              ${profiles
                .map((x) => `<option value="${esc(x.id)}" ${x.id === llm.provider ? 'selected' : ''}>${esc(x.name)}</option>`)
                .join('')}
            </select>
            <div class="muted small" id="llm-provider-note">${esc(profiles.find((x) => x.id === llm.provider)?.note || '')}</div>
          </div>
          <div class="field grow">
            <label>接口地址</label>
            <input type="text" id="in-llm-url" value="${esc(llm.baseURL || '')}" placeholder="https://api.deepseek.com/v1">
          </div>
        </div>
        <div class="field-row">
          <div class="field grow">
            <label>默认模型 <span class="label-hint">填不进去就点右边 ↻ 从接口拉</span></label>
            <div class="input-btn">
              <input type="text" id="in-llm-model" list="model-list" value="${esc(llm.model || '')}" placeholder="deepseek-chat">
              <datalist id="model-list">${(profiles.find((x) => x.id === llm.provider)?.models || []).map((m) => `<option>${esc(m)}</option>`).join('')}</datalist>
              <button class="btn sm ghost" id="btn-refresh-models" data-tip="先填好 API Key 再点，会从接口拉一次可用模型列表" title="从接口拉一次模型列表">↻</button>
            </div>
            <div class="btn-row">
              <button class="btn sm ghost" id="btn-test-llm" title="用当前填的地址 / Key / 模型发一条最小请求，看能不能通">测试连接</button>
              <span class="muted small" id="llm-test-state" role="status" aria-live="polite"></span>
            </div>
          </div>
          <div class="field">
            <label>默认思考强度</label>
            <select id="in-llm-effort">
              ${['off', 'low', 'medium', 'high']
                .map((e) => `<option value="${e}" ${e === llm.effort ? 'selected' : ''}>${effortText[e]}</option>`)
                .join('')}
            </select>
            <div class="muted small">对话面板里也能随时改</div>
          </div>
          <div class="field">
            <label>强度怎么传（高级）</label>
            <select id="in-llm-effort-param">
              <option value="none" ${llm.effortParam === 'none' ? 'selected' : ''}>不传（思考型模型）</option>
              <option value="reasoning_effort" ${llm.effortParam === 'reasoning_effort' ? 'selected' : ''}>reasoning_effort 参数</option>
              <option value="thinking" ${llm.effortParam === 'thinking' ? 'selected' : ''}>thinking 参数（通义/豆包/智谱）</option>
            </select>
          </div>
        </div>
        <div class="field-row">
          <div class="field grow">
            <label>API Key</label>
            <input type="password" id="in-llm-key" placeholder="${llm.keyConfigured ? '已配置（留空不改）' : '还没配置'}" autocomplete="off">
          </div>
          <div class="field">
            <label class="switch">
              <input type="checkbox" id="in-llm-clear-key">
              <span>清除 Key</span>
            </label>
          </div>
        </div>
        <div class="muted small" id="llm-key-state">
          Key 只存在本机，不进代码、不进 git；保存后输入框会清空，这是安全处理，不是丢失。
        </div>
        <div class="muted small" id="llm-config-state">
          ${llm.configured ? '<span class="ok">● 已配置</span>' : '<span class="crit">● 还没配好</span>'}
          · 思考强度只对支持它的模型生效，不支持时会自动忽略
        </div>
      </section>

      <section class="panel span2">
        <div class="ph"><h4>出问题了？</h4><span class="note">自检结果和诊断包都在这里</span></div>
        <div class="muted small" style="margin-bottom:10px">
          自检会逐项检查环境、数据库、登录状态。<br>
          诊断包不含任何密码或登录凭证，可以放心发给帮你排查的人。
        </div>
        <div class="btn-row">
          <button class="btn sm" id="btn-selfcheck">运行自检</button>
          <button class="btn sm" id="btn-diagnose">导出诊断包</button>
        </div>
        <div id="selfcheck-out" style="margin-top:10px"></div>
      </section>

      ${aboutCard(about)}
    </div>
    <div class="set-foot">
      <button class="btn primary" id="btn-save-settings">保存设置</button>
    </div>
  </div>`;
}

/**
 * 关于：logo + 署名 + 作者的话。
 * 这张卡是准备挂到 GitHub 开源时给大家看的"门面"：
 *   说清楚这是什么、谁做的、欢迎怎么玩，再开个玩笑；
 * 品牌 ID 和 logo 还是要在（用户铁律），但不再写成"防伪"——开源的东西不怕人抄，怕没人用。
 *
 * @param {object} [s] /api/status 里的东西：appVersion / dataDir
 */
export const GITHUB_URL = 'https://github.com/laihamafangyanhua/data-ledger'; // 仓库地址定下来填这里，关于卡会自动变成可点的链接

export function aboutCard(s = {}) {
  const version = s.appVersion || s.version || '—';
  const dataDir = s.dataDir || s.paths?.data || '本机 data 目录';
  const repo = GITHUB_URL
    ? `<a href="${esc(GITHUB_URL)}" target="_blank" rel="noopener" class="mono">${esc(GITHUB_URL)}</a>`
    : '<span class="mono">仓库整理中，地址很快补上</span>';
  return `<section class="panel about-card" id="about-card">
    <div class="about-logo"><img src="${LOGO_SRC}" alt="${esc(BRAND_ID)}" width="96" height="96"></div>
    <div class="about-body">
      <div class="ph">
        <h4>${esc(BRAND_ID)} <span class="about-sub">· 数据账房</span></h4>
        <span class="about-tags">
          <span class="pill accent">开源</span>
          <span class="pill">免费</span>
          <span class="pill">单机 · 数据不出本机</span>
        </span>
      </div>
      <div class="about-intro">
        <p>这是个把公众号、抖音、小红书、视频号的数据拉到一张桌上算账的小工具。不注册、不联网上报、不要你任何密码——登录是你自己扫码，数据全躺在你这台电脑的 data 目录里，想搬就搬，想删就删。</p>
        <p>它是「${esc(BRAND_ID)}」下班以后一点一点攒出来的：一个人写、一个人测、一个人修 bug，所以更新不快，但每一版都是自己真在用的。现在把它开源出来，<b>欢迎拿去用、拿去改、拿去交朋友</b>——Star 是鼓励，Issue 是鞭策，PR 是真爱。</p>
        <p class="about-joke">顺便解释一下名字：「小母牛」跟产奶量没关系，目前的主要产出是主题和 bug；「账房」只管记账、不管要账——所以平台不给的数它绝不编，一律老老实实显示「–」。</p>
      </div>
      <div class="about-kv"><span>作者</span><b>${esc(BRAND_ID)}</b></div>
      <div class="about-kv"><span>开源</span><b>${repo}</b></div>
      <div class="about-kv"><span>版本</span><b class="mono">${esc(version)}</b></div>
      <div class="about-kv"><span>数据位置</span><b class="mono">${esc(dataDir)}</b></div>
    </div>
  </section>`;
}
