// 平台分栏渲染 —— 解决"四个平台指标不一样，不能塞进一张表"
//
// 设计依据（用户原话）：
//   "这几个平台的数据都不一样，使用展示界面的也应该好好设计下"
//
// 核心判断：
//   1. 平台之间**不能横向摆一张表**。抖音是播放，公众号是阅读，
//      同一列写"播放量"就是错的；同一行写"转发"，公众号那格永远是空。
//   2. 每个平台一张卡，卡内只出现它**真的有的**指标。
//      公众号的卡不会出现"转发"，视频号的卡不会出现"收藏"。
//   3. 缺指标不是显示 0 或空着，而是**整格不渲染**。
//      所以这里不写死列，全部从后端下发的 metrics 数组遍历。
//   4. 指标名跟着平台走。后端已经把公众号的 favorites 命名成"在看"，
//      前端直接用它，不自己判断平台。

import { sparkline, bars, stackBar, ring, rankBars, F } from './viz.mjs';

const { esc, fmt, kfmt } = F;

const PLATFORM_COLORS = {
  douyin: 'var(--p-douyin)',
  xhs: 'var(--p-xhs)',
  wechat: 'var(--p-wechat)',
  channels: 'var(--p-channels)',
};
const colorOf = (id) => PLATFORM_COLORS[id] || 'var(--p-unknown)';

/** 环比徽标 */
function wowBadge(w) {
  if (!w || w.change == null) {
    return '<span class="wow flat">暂无对比</span>';
  }
  const cls = w.direction === 'up' ? 'up' : w.direction === 'down' ? 'down' : 'flat';
  const arrow = w.direction === 'up' ? '↑' : w.direction === 'down' ? '↓' : '→';
  return `<span class="wow ${cls}" data-tip="${esc(
    `本周 ${fmt(w.thisWeek)} / 上周 ${fmt(w.lastWeek)}`
  )}">${arrow} ${esc(w.text)}</span>`;
}

/**
 * 单张平台卡。
 *
 * @param {object} b 后端 platformBreakdown 返回的一个 block
 * @param {number} win 统计窗口天数，用于文案
 */
export function platformCard(b, win) {
  const color = colorOf(b.platform);
  const has = b.hasData;

  // ---------- 主指标（播放 or 阅读）
  const mainVal = has ? kfmt(b.totals.views) : '–';

  // ---------- 指标小格：**只遍历平台实际有的**
  // 这一步是整套设计的核心。后端下发的 metrics 已经按平台筛过：
  //   公众号 → [阅读, 赞, 评, 在看]（没有转发）
  //   视频号 → [播放, 赞, 评, 转, 推荐]（没有收藏）
  // 前端不做任何平台判断，纯粹照着数组渲染。
  const metricCells = has
    ? b.metrics
        .map((m) => {
          const v = b.totals[m.key];
          const isExtra = m.fromExtra;
          // extra 指标（视频号的"推荐"）在 totals 里没有，从榜首作品取
          const val = isExtra ? (b.posts?.[0]?.extra?.[m.key] ?? null) : v;
          const title = `${b.name} ${m.label}`;
          return `<div class="pf-metric${val == null ? ' na' : ''}" title="${esc(title)}">
            <div class="pf-metric-v">${val == null ? '–' : kfmt(val)}</div>
            <div class="pf-metric-l">${esc(m.short)}</div>
          </div>`;
        })
        .join('')
    : '';

  // ---------- 图表：数据点够就画折线，不够画柱
  let chart = '';
  if (has && b.series.length) {
    const validPts = b.series.filter((d) => d.total != null);
    if (validPts.length >= 8) {
      chart = sparkline(b.series, color, `${b.name} ${b.viewsLabel}`);
    } else if (validPts.length >= 2) {
      chart = bars(b.series, color, { tipPrefix: `${b.name} 每日`, unit: '' });
    } else {
      chart = `<div class="pf-spark-empty">只有 ${validPts.length} 天数据，攒够 2 天再画</div>`;
    }
  }

  // ---------- 底部：单篇均值、互动率、发布节奏
  const avgViews = b.perPost?.views;
  const cadence = b.cadence;
  const footBits = [];
  if (avgViews != null) {
    footBits.push(`单篇均值 <b>${kfmt(avgViews)}</b>`);
  }
  if (b.rate != null) {
    footBits.push(`互动率 <b>${b.rateText}</b>`);
  }
  if (cadence.count > 0) {
    footBits.push(
      `区间内发 <b>${cadence.count}</b> 篇` +
        (cadence.avgGapDays != null ? ` · 平均 <b>${cadence.avgGapDays}</b> 天一篇` : '')
    );
  }
  if (b.fans.current != null) {
    footBits.push(
      `粉丝 <b>${kfmt(b.fans.current)}</b>` +
        (b.fans.gainInPeriod != null
          ? `（${b.fans.gainInPeriod > 0 ? '+' : ''}${fmt(b.fans.gainInPeriod)}）`
          : '')
    );
  }

  // ---------- 作品榜
  //
  // ⚠️ 这里必须包 .table-scroll + table-layout: fixed（2026-12-02 修）：
  // 视频号旧数据的标题是 export/... 这种长串，卡片只有 320~350px 宽，
  // 表格会按内容撑宽、直接顶出卡片右边框盖住隔壁卡。标题列负责省略号，
  // 数字列固定窄宽，任何标题长度都不会再把卡撑破。
  const displayTitle = (p) => {
    const t = String(p.title || '').trim();
    return !t || t === p.post_id ? '（无标题）' : t;
  };
  const postsBlock =
    has && b.posts.length
      ? `<div class="pf-posts">
          <div class="table-scroll">
            <table>
              <thead><tr>
                <th>作品</th>
                ${b.metrics.map((m) => `<th class="num">${esc(m.short)}</th>`).join('')}
              </tr></thead>
              <tbody>${b.posts
                .slice(0, 5)
                .map((p) => {
                  const full = displayTitle(p);
                  const link = p.url
                    ? `<a href="${esc(p.url)}" target="_blank" rel="noopener" title="${esc(full)}">${esc(full)}</a>`
                    : `<span title="${esc(full)}">${esc(full)}</span>`;
                  return `<tr>
                    <td class="pf-title">${link}</td>
                    ${b.metrics
                      .map((m) => {
                        const v = m.fromExtra ? p.extra?.[m.key] : p[m.key];
                        return `<td class="num${v == null ? ' nodata' : ''}">${v == null ? '–' : kfmt(v)}</td>`;
                      })
                      .join('')}
                  </tr>`;
                })
                .join('')}</tbody>
            </table>
          </div>
        </div>`
      : '';

  const emptyBlock = !has
    ? `<div class="pf-empty">
        还没采到这个平台的数据<br>
        <span class="btn-row center">
          <button class="btn sm" data-login="${esc(b.platform)}">去登录</button>
          <button class="btn sm ghost" data-only="${esc(b.platform)}">只采它</button>
        </span>
       </div>`
    : '';

  // 平台色通过 CSS 自定义属性传进去，而不是直接写 border-top-color。
  // 好处：卡片顶部那 2px 边、以及以后任何要用到平台色的地方，
  // 都从同一个 --pc 取值，改版时只动 CSS 一处。
  return `<div class="pf-card" style="--pc:${color}">
    <button class="pf-enter" data-goto="${esc(b.platform)}" title="进入${esc(b.name)}单平台页">进入 →</button>
    <div class="pf-head">
      <div class="pf-name">
        <i class="dot" style="background:${color}"></i>${esc(b.name)}
        ${(b.accounts || []).length > 1 ? `<span class="pf-accts" title="这个平台有多个账号，数字是合并的；去单平台页可以分开看">${b.accounts.length} 个号</span>` : ''}
        ${wowBadge(b.wow)}
      </div>
      <div class="pf-main">
        <div class="pf-main-val">${mainVal}</div>
        <div class="pf-main-label">${esc(b.viewsLabel)}</div>
      </div>
    </div>

    ${b.note && has ? `<div class="pf-note">${esc(b.note)}</div>` : ''}
    ${metricCells ? `<div class="pf-metrics">${metricCells}</div>` : ''}
    ${chart ? `<div class="pf-spark">${chart}</div>` : ''}
    ${emptyBlock}
    ${postsBlock}
    ${footBits.length ? `<div class="pf-foot">${footBits.map((x) => `<span>${x}</span>`).join('')}</div>` : ''}
  </div>`;
}

/**
 * 全部分栏。
 *
 * ⚠️ 关键设计决定：没数据的平台**不再各占一张大卡**。
 *
 * 为什么改：
 *   四个平台里通常只有一两个真采到了数据。之前每个空平台也渲染一张
 *   336×496 的完整卡片，里面只有一句"还没采到数据"——
 *   三个空卡并排占掉整整一行，看上去像三个坏掉的模块，
 *   真正有数据的那张反而被稀释了。
 *
 * 现在：有数据的平台各占一卡；没数据的收进下方一条紧凑状态带，
 * 一行一个平台，带「去登录 / 只采它」按钮。信息一点没少，
 * 但视觉重心回到真正有数据的地方。
 */
export function platformGrid(PB, win) {
  if (!PB || !PB.blocks?.length) {
    return `<div class="panel span3"><div class="ph"><h3>平台分栏</h3></div>
      <div class="empty">还没有平台数据</div></div>`;
  }

  const withData = PB.blocks.filter((b) => b.hasData);
  const empty = PB.blocks.filter((b) => !b.hasData);

  // 空平台状态带：一行一个，紧凑
  const emptyStrip = empty.length
    ? `<div class="pf-blank">
        <div class="pf-blank-head">
          这 ${empty.length} 个平台还没有数据
          <span class="pf-blank-hint">扫码一次就能长期用</span>
        </div>
        ${empty
          .map(
            (b) => `<div class="pf-blank-row">
              <i class="dot" style="background:${colorOf(b.platform)}"></i>
              <span class="pf-blank-name">${esc(b.name)}</span>
              <span class="pf-blank-why">${esc(b.note || '还没采集过')}</span>
              <span class="pf-blank-act">
                <button class="btn sm" data-login="${esc(b.platform)}">去登录</button>
                <button class="btn sm" data-only="${esc(b.platform)}">只采它</button>
              </span>
            </div>`
          )
          .join('')}
      </div>`
    : '';

  // 有数据的：数据少的给一列，数据多的给更宽（非线性等分）
  const cards = withData.map((b) => platformCard(b, win)).join('');

  return `<div class="pf-section">
    ${withData.length ? `<div class="pf-grid">${cards}</div>` : ''}
    ${emptyStrip}
  </div>`;
}

/**
 * 指标对比矩阵 —— 一眼看出谁缺什么。
 *
 * 这张表存在的唯一目的：让人**不会误读**。
 * 公众号"转发"那格是 –，配一句"平台不提供"，就不会有人以为"没人转发"。
 */
export function metricMatrixTable(matrix, note = '') {
  if (!matrix?.rows?.length) return '';

  const head = matrix.columns.map((c) => `<th>${esc(c.label)}</th>`).join('');
  const rows = matrix.rows
    .map((r) => {
      const cells = r.cells
        .map((c) => {
          if (c.available) {
            // 有这指标：显示它在这个平台叫什么（公众号的 favorites 显示"在看"）
            return `<td><span class="cell-yes">${esc(c.label)}</span></td>`;
          }
          return `<td><span class="cell-no" data-tip="${esc(`${r.name} 不提供这项数据`)}">–</span></td>`;
        })
        .join('');
      const extra = r.extra?.length
        ? r.extra.map((e) => `<span class="pill">另有「${esc(e.label)}」</span>`).join('')
        : '';
      return `<tr>
        <td>${esc(r.name)}<span class="mnote">${esc(r.viewsLabel)}</span></td>
        ${cells}
        <td>${extra}</td>
      </tr>`;
    })
    .join('');

  return `<div class="panel span3">
    <div class="ph">
      <h3>指标对照</h3>
      <span class="note">四个平台口径不同，缺的显示 – 而不是 0</span>
    </div>
    <div class="table-scroll">
      <table class="matrix">
        <thead><tr>
          <th>平台</th>${head}<th>独有指标</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="matrix-note">${esc(note)}</div>
  </div>`;
}
