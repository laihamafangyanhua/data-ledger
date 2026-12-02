// 分析面板 —— 把数字翻译成"所以呢"
//
// 设计原则（跟原项目 mdldm-maitian 的 insights() 同一套思路）：
//   1. **算得出来才写**。样本不够、分母为 0、数据缺失，就不出这条结论。
//      宁可少一条，也不写一句"可能大概"的废话。
//   2. 每条结论必须带**具体数字**，不带数字的都是废话。
//   3. 只描述事实和对比，不替用户下判断（不写"你应该多发点"）。
//   4. 平台之间的结论只做**相对比较**，不做绝对加总 ——
//      公众号的阅读和抖音的播放不是同一个东西。

import { F, ring, rankBars, stackBar } from './viz.mjs';

const { esc, fmt, kfmt } = F;

const PLATFORM_COLORS = {
  douyin: 'var(--p-douyin)',
  xhs: 'var(--p-xhs)',
  wechat: 'var(--p-wechat)',
  channels: 'var(--p-channels)',
};
const colorOf = (id) => PLATFORM_COLORS[id] || 'var(--p-unknown)';

/**
 * 环比卡：本周 vs 上周。
 */
function wowCard(an) {
  const w = an.wow;
  const cls = w.direction === 'up' ? 'up' : w.direction === 'down' ? 'down' : 'flat';
  const arrow = w.direction === 'up' ? '↑' : w.direction === 'down' ? '↓' : w.direction === 'flat' ? '→' : '';

  // 算不出来时明确说为什么，不要显示一个刺眼的 0%
  let sub;
  if (w.lastWeek == null && w.thisWeek != null) {
    sub = `本周 ${kfmt(w.thisWeek)}，上周没有数据，无法对比`;
  } else if (w.change == null) {
    sub = '数据不足两周，攒够再算环比';
  } else {
    sub = `本周 ${kfmt(w.thisWeek)} · 上周 ${kfmt(w.lastWeek)}`;
  }

  return `<div class="insight">
    <div class="insight-label">周环比</div>
    <div class="insight-value ${cls}">${w.change == null ? '–' : `${arrow} ${esc(w.text)}`}</div>
    <div class="insight-sub">${esc(sub)}</div>
  </div>`;
}

/**
 * 集中度卡：前 3 篇占了多少。
 *
 * 为什么单独做一张卡：
 *   总播放高不代表健康。如果 80% 播放来自 1 篇爆款，下个月就归零了。
 *   这个指标是判断"内容是否稳定"最直接的一个。
 */
function concentrationCard(an) {
  const c = an.concentration;
  const pctText = c.ratio == null ? '–' : (c.ratio * 100).toFixed(0) + '%';

  let hint;
  if (c.ratio == null) {
    hint = '还没有足够的作品数据';
  } else if (c.ratio >= 0.5) {
    hint = `前 3 篇占了 ${pctText}，高度依赖少数作品`;
  } else if (c.ratio >= 0.3) {
    hint = `前 3 篇占了 ${pctText}，分布较集中`;
  } else {
    hint = `前 3 篇占了 ${pctText}，播放分布比较均匀`;
  }

  return `<div class="insight">
    <div class="insight-label">播放集中度</div>
    <div class="insight-row">
      ${ring(c.ratio, 'var(--accent)', pctText)}
      <div>
        <div class="insight-value sm">${c.top3Views == null ? '–' : kfmt(c.top3Views)}</div>
        <div class="insight-sub tight">前 3 篇播放</div>
      </div>
    </div>
    <div class="insight-sub">${esc(hint)}</div>
  </div>`;
}

/**
 * 发布节奏卡。
 */
function cadenceCard(an) {
  const c = an.cadence;
  const gap = c.avgGapDays;

  let hint;
  if (!c.count) {
    hint = '这段时间没有发布记录';
  } else if (gap == null) {
    hint = `发了 ${c.count} 篇，只有 1 篇时算不出间隔`;
  } else if (gap <= 2) {
    hint = `平均 ${gap} 天一篇，节奏很密`;
  } else if (gap <= 7) {
    hint = `平均 ${gap} 天一篇，每周一篇以上`;
  } else {
    hint = `平均 ${gap} 天一篇，节奏偏慢`;
  }

  return `<div class="insight">
    <div class="insight-label">发布节奏</div>
    <div class="insight-value">${c.count}<span class="insight-unit">篇</span></div>
    <div class="insight-sub">
      近 7 天 ${c.last7Days} 篇<br>${esc(hint)}
    </div>
  </div>`;
}

/**
 * 峰值卡：哪天真爆了。
 */
function peakCard(an) {
  const p = an.peak;
  return `<div class="insight">
    <div class="insight-label">单日峰值</div>
    <div class="insight-value">${p ? kfmt(p.total) : '–'}</div>
    <div class="insight-sub">${
      p ? `${esc(p.day)} · 日均 ${an.average == null ? '–' : kfmt(an.average)}` : '还没有单日数据'
    }</div>
  </div>`;
}

/**
 * 平台结构卡：各平台占多少。
 *
 * ⚠️ 这张图的语义要说清楚：它只在"所有平台都有播放数"时才有意义。
 * 少一个平台的数据，占比就是错的。所以这里强制检查：
 * 只要有平台 views 为 null，就不画占比，改成提示。
 */
function structureCard(an) {
  const withViews = an.mix.filter((m) => m.views != null);
  const missing = an.mix.filter((m) => m.views == null);

  if (!withViews.length) {
    return `<div class="insight">
      <div class="insight-label">平台结构</div>
      <div class="insight-sub">还没有可比的播放数据</div>
    </div>`;
  }

  const segs = withViews.map((m) => ({
    label: m.platform,
    value: m.views,
    color: colorOf(m.platform),
  }));

  // 有平台缺数据时不画占比条 —— 画出来会误导人以为"那个平台没流量"
  if (missing.length) {
    return `<div class="insight">
      <div class="insight-label">平台结构</div>
      <div class="insight-sub">
        ${missing.map((m) => esc(m.platform)).join('、')} 没有播放数据，
        算占比会失真，所以这里不画。
      </div>
    </div>`;
  }

  const legend = withViews
    .sort((a, b) => b.views - a.views)
    .map(
      (m) => `<div class="struct-row">
        <i class="dot" style="background:${colorOf(m.platform)}"></i>
        <span class="struct-name">${esc(m.platform)}</span>
        <span class="struct-val">${kfmt(m.views)}</span>
        <span class="struct-pct">${esc(m.shareText)}</span>
      </div>`
    )
    .join('');

  // 平台结构横跨整行，内部做左右分栏（左：占比条+图例，右：一句结论）。
  // 为什么不跟其他四张卡做成一排五个等宽：
  //   五个一模一样大的方块并排是最呆板的版式，而且这张卡的信息量
  //   明显比"单日峰值"多，理应得到更多空间。
  return `<div class="insight wide">
    <div class="insight-label">平台结构</div>
    <div class="struct-body">
      <div class="struct-chart">
        ${stackBar(segs)}
        <div class="struct-list">${legend}</div>
      </div>
      <p class="struct-note">
        各平台<em>口径不同</em>，这里只比<strong>相对占比</strong>，
        不做跨平台加总。占比高不等于效果好。
      </p>
    </div>
  </div>`;
}

/**
 * 效率对比卡：单篇均值。
 *
 * 这是最能反映"内容质量"的指标 —— 总量会被发布数量稀释。
 * 粉丝 100 发 100 篇，和粉丝 100 发 3 篇，总量可能一样，效率差 30 倍。
 */
function efficiencyCard(an) {
  const rows = an.mix
    .filter((m) => m.avgPerPost != null && m.avgPerPost > 0)
    .sort((a, b) => b.avgPerPost - a.avgPerPost);

  if (!rows.length) {
    return `<div class="insight">
      <div class="insight-label">单篇均值</div>
      <div class="insight-sub">还没有足够的作品数据</div>
    </div>`;
  }

  const barsData = rows.slice(0, 4).map((m) => ({
    label: m.platform,
    value: m.avgPerPost,
    sub: '单篇',
    color: colorOf(m.platform),
  }));

  return `<div class="insight span2">
    <div class="insight-label">单篇平均播放 <span class="insight-hint">按平台比，不做跨平台加总</span></div>
    ${rankBars(barsData)}
  </div>`;
}

/**
 * 数据覆盖提示。
 *
 * 这一块很重要：用户看到"环比 –"会以为程序坏了，
 * 实际上是数据还不够。必须显式说明算这些结论用了几天数据。
 */
function coverageNote(an) {
  const c = an.coverage;
  if (!c.daysWithData) return '';
  return `<div class="coverage-note">
    以上结论基于 <b>${c.daysWithData}</b> 天数据（${esc(c.firstDay || '')} 至 ${esc(c.lastDay || '')}）。
    天数越少，环比和集中度越不可信 —— 建议至少攒满 14 天再看趋势。
  </div>`;
}

/**
 * 整个分析区。
 */
export function analysisSection(an) {
  if (!an) return '';

  const cards = [wowCard(an), concentrationCard(an), cadenceCard(an), peakCard(an)].join('');

  return `<div class="panel span3">
    <div class="ph">
      <h3>量化分析</h3>
      <span class="note">近 ${an.days} 天 · 每条都带具体数字</span>
    </div>
    <div class="insight-grid">${cards}</div>
    ${structureCard(an)}
    <div class="insight-wide">${efficiencyCard(an)}</div>
    ${coverageNote(an)}
  </div>`;
}

/**
 * AI 解读卡（一次性摘要）。
 *
 * 为什么单独一个 panel 而不是塞进量化分析：
 *   量化分析是程序算的，每条都带数字、可复现；AI 解读是模型写的，可能有偏差。
 *   两者混在一块会让人误以为 AI 的话也是算出来的。分开放，并默认折叠「喂给模型的数据」，
 *   让人能核对模型有没有瞎说。
 *
 * @param {object|null} state { loading, text, warning, context, usage, error }
 */
export function aiInsightSection(state = null) {
  const s = state || {};
  const body = s.loading
    ? `<div class="ai-loading"><span class="spinner sm"></span> 正在解读…</div>`
    : s.error
      ? `<div class="banner bad">${esc(s.error)}</div>`
      : s.text
        ? `<div class="ai-text">${esc(s.text)}</div>
           ${s.warning ? `<div class="ai-warning">⚠ ${esc(s.warning)}</div>` : ''}
           ${s.usage ? `<div class="muted small ai-usage">${esc(`${s.usage.total_tokens ?? '–'} tokens`)}</div>` : ''}
           ${s.context ? `<details class="ai-context"><summary>喂给模型的数据（核对用）</summary><pre>${esc(s.context)}</pre></details>` : ''}`
        : `<div class="muted">让模型读一遍当前区间的数据，写一段 150 字以内的人话摘要。数字仍以量化分析为准。</div>`;

  return `<div class="panel span3 ai-panel">
    <div class="ph">
      <h3>AI 解读</h3>
      <span class="note">可选 · 数字归代码，解释归模型</span>
      <button class="btn sm ghost" id="btn-ai-insight" ${s.loading ? 'disabled' : ''}>${s.text ? '重新解读' : '生成解读'}</button>
    </div>
    ${body}
  </div>`;
}
