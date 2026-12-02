// 可视化模块 —— 内联 SVG，零依赖
//
// 手法参考 mdldm-maitian 的看板（已核对原实现），但按本项目的实际情况重写：
//   1. 原项目是"一屏大卡"，本项目是"四平台各一栏"，图表要能塞进窄卡片
//   2. 原项目所有平台指标一样，本项目公众号没转发、视频号没收藏，
//      图表必须能按"实际有的指标"画，不能画出一根恒为 0 的柱子
//
// 通用原则（跟原项目一致，逐条都有理由）：
//   · 没有数据就不画 —— 绝不拿 0 补位假装有数据
//   · Y 轴用 niceMax 取整 —— 刻度落成 1/1.5/2/3/4/5/7.5/10 × 10ⁿ，不会出现 37842
//   · SVG 拉伸不变形 —— preserveAspectRatio="none" + vector-effect="non-scaling-stroke"
//   · 数值不进图形 —— 图形只表达形状，准确数字放旁边的文字里
//   · 每个可悬停的位置都挂 data-tip —— 靠全局事件委托出提示，不用逐元素绑事件

/** Y 轴最大值取整：把 37842 变成 40000，刻度才好看 */
export function niceMax(v) {
  const val = Math.max(v, 1);
  const p = Math.pow(10, Math.floor(Math.log10(val)));
  const m = val / p;
  const step = m <= 1 ? 1 : m <= 1.5 ? 1.5 : m <= 2 ? 2 : m <= 3 ? 3 : m <= 4 ? 4 : m <= 5 ? 5 : m <= 7.5 ? 7.5 : 10;
  return step * p;
}

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmt = (n) => (n == null ? '–' : Math.round(n).toLocaleString('en-US'));

const kfmt = (n) => {
  if (n == null) return '–';
  if (n >= 1e8) return (n / 1e8).toFixed(1) + '亿';
  if (n >= 1e5) return (n / 1e4).toFixed(1) + '万';
  return fmt(n);
};

export const F = { esc, fmt, kfmt };

// ---------------------------------------------------------------- 迷你折线
/**
 * 迷你趋势线（sparkline）。放在平台卡里，高度只有 44px。
 *
 * 关键手法（照搬原项目，因为它确实解决了问题）：
 *   preserveAspectRatio="none" 让曲线随容器拉伸铺满，
 *   vector-effect="non-scaling-stroke" 保证拉伸后线宽不变粗。
 *   缺一个就会出现"线被拉成面条"的观感问题。
 *
 * @param {{day:string,total:number|null}[]} series
 * @param {string} color CSS 颜色
 * @param {string} tipPrefix 悬停提示前缀，如"抖音 播放"
 */
export function sparkline(series, color, tipPrefix = '') {
  const pts = (series || []).filter((d) => d.total != null);
  if (pts.length < 2) {
    return `<div class="pf-spark-empty">还不到 2 天数据，攒够再画</div>`;
  }

  const W = 200;
  const H = 44;
  const vals = pts.map((d) => d.total);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  // 全部相等时画中线，不然会除零
  const X = (i) => (i / (pts.length - 1)) * W;
  const Y = (v) => H - 4 - (hi === lo ? 0.5 : (v - lo) / (hi - lo)) * (H - 10);

  const line = vals.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
  const gid = `sp-${Math.random().toString(36).slice(2, 8)}`;

  const tip = `${tipPrefix} 近 ${pts.length} 天\n${fmt(vals[0])} → ${fmt(vals[vals.length - 1])}`;

  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" data-tip="${esc(tip)}" role="img">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${color}" stop-opacity=".20"/>
      <stop offset="1" stop-color="${color}" stop-opacity="0"/>
    </linearGradient></defs>
    <polygon points="0,${H} ${line} ${W},${H}" fill="url(#${gid})"/>
    <polyline points="${line}" fill="none" stroke="${color}" stroke-width="2"
      stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    <circle cx="${X(pts.length - 1).toFixed(1)}" cy="${Y(vals[vals.length - 1]).toFixed(1)}"
      r="3" fill="${color}" stroke="var(--surface)" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

// ---------------------------------------------------------------- 柱状图
/**
 * 每日柱状图。用于"最近 N 天每天多少"。
 *
 * 和迷你折线的分工：
 *   折线看趋势形状，柱子看单日高低。
 *   数据点少于 8 个时柱子比折线好读，超过就换折线。
 *
 * @param {{day:string,total:number|null}[]} series
 * @param {string} color
 * @param {object} [opts]
 * @param {string} [opts.tipPrefix]
 * @param {string} [opts.unit] 单位，显示在提示里
 */
export function bars(series, color, { tipPrefix = '', unit = '' } = {}) {
  const data = series || [];
  if (!data.length) return '<div class="pf-spark-empty">还没有数据</div>';

  const W = 200;
  const H = 48;
  const n = data.length;
  const max = niceMax(Math.max(...data.map((d) => d.total ?? 0), 1));
  const band = W / n;
  const bw = Math.max(2, Math.min(band * 0.62, 14));

  const cols = data
    .map((d, i) => {
      const x = i * band + band / 2;
      if (d.total == null) {
        // 没有数据：画一条虚线底座，明确表示"这里没有数据"而不是"这里是 0"
        return `<line x1="${(x - bw / 2).toFixed(1)}" x2="${(x + bw / 2).toFixed(1)}"
          y1="${H - 1}" y2="${H - 1}" stroke="var(--ink-3)" stroke-opacity=".45"
          stroke-dasharray="2 2" vector-effect="non-scaling-stroke"/>`;
      }
      const h = Math.max(2, (d.total / max) * (H - 4));
      const y = H - h;
      return `<rect class="bar" x="${(x - bw / 2).toFixed(1)}" y="${y.toFixed(1)}"
        width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${color}" fill-opacity=".9"
        data-tip="${esc(`${d.day.slice(5)}  ${fmt(d.total)}${unit}`)}"/>`;
    })
    .join('');

  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" data-tip="${esc(tipPrefix)}" role="img">
    ${cols}
  </svg>`;
}

// ---------------------------------------------------------------- 堆叠条
/**
 * 横向占比条。用来看"结构"——比如各平台占多少。
 *
 * 为什么要堆叠而不是饼图：
 *   平台最多 4 个，横向条比饼图更容易比较长度，
 *   而且能塞进卡片顶部，不占额外纵向空间。
 *
 * @param {{label:string,value:number|null,color:string}[]} segs
 */
export function stackBar(segs) {
  const valid = (segs || []).filter((s) => s.value != null && s.value > 0);
  if (!valid.length) return '<div class="stack-empty">没有可比较的数据</div>';
  const total = valid.reduce((s, x) => s + x.value, 0);

  const items = valid
    .map((s) => {
      const pct = total ? ((s.value / total) * 100).toFixed(1) : '0.0';
      return `<i style="flex:${s.value} 1 0;background:${s.color}"
        data-tip="${esc(`${s.label}  ${fmt(s.value)}  ·  占 ${pct}%`)}"></i>`;
    })
    .join('');

  return `<div class="stackbar">${items}</div>`;
}

// ---------------------------------------------------------------- 环形进度
/**
 * 环形进度圈。用于"集中度"这类 0–100% 的单一比值。
 *
 * @param {number|null} ratio 0–1，null 表示算不出来
 * @param {string} color
 * @param {string} center 圈中间显示的字
 */
export function ring(ratio, color, center) {
  const R = 26;
  const C = 2 * Math.PI * R;
  if (ratio == null) {
    return `<div class="ring-wrap"><svg viewBox="0 0 64 64">
      <circle cx="32" cy="32" r="${R}" fill="none" stroke="var(--rule)" stroke-width="6"/>
    </svg><span class="ring-center muted">–</span></div>`;
  }
  const r = Math.max(0, Math.min(1, ratio));
  const dash = C * r;
  return `<div class="ring-wrap"><svg viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="${R}" fill="none" stroke="var(--rule)" stroke-width="6"/>
    <circle cx="32" cy="32" r="${R}" fill="none" stroke="${color}" stroke-width="6"
      stroke-dasharray="${dash.toFixed(2)} ${(C - dash).toFixed(2)}"
      stroke-dashoffset="${(C / 4).toFixed(2)}" stroke-linecap="butt"
      transform="rotate(-90 32 32)"/>
  </svg><span class="ring-center">${esc(center)}</span></div>`;
}

// ---------------------------------------------------------------- 横向排名条
/**
 * 横向排名条。用于"作品排行"——比表格更直观地看出差距。
 *
 * @param {{label:string,value:number|null,sub:string,color:string}[]} rows
 */
export function rankBars(rows) {
  const valid = (rows || []).filter((r) => r.value != null);
  if (!valid.length) return '<div class="pf-spark-empty">还没有数据</div>';
  const max = Math.max(...valid.map((r) => r.value), 1);

  return `<div class="rank">${valid
    .map((r) => {
      const w = (r.value / max) * 100;
      return `<div class="rank-row" data-tip="${esc(`${r.label}\n${fmt(r.value)}${r.sub ? ' ' + r.sub : ''}`)}">
        <div class="rank-label">${esc(r.label)}</div>
        <div class="rank-track"><i style="width:${w.toFixed(1)}%;background:${r.color}"></i></div>
        <div class="rank-val">${kfmt(r.value)}</div>
      </div>`;
    })
    .join('')}</div>`;
}

// ---------------------------------------------------------------- tooltip
/**
 * 全局 tooltip。一次安装，全站生效。
 *
 * 为什么用事件委托而不是逐元素绑定：
 *   图表是 innerHTML 重绘的，逐元素绑事件每次重绘都要重绑，
 *   漏一个就失效。委托到 document 上永远有效，且只占一个监听器。
 */
export function installTooltip() {
  if (document.getElementById('viz-tip')) return;
  const tip = document.createElement('div');
  tip.id = 'viz-tip';
  document.body.appendChild(tip);

  document.addEventListener('mousemove', (e) => {
    const t = e.target.closest?.('[data-tip]');
    if (!t) {
      tip.style.display = 'none';
      return;
    }
    tip.textContent = t.dataset.tip;
    tip.style.display = 'block';
    // 贴着鼠标但不越界：右边放不下就翻到左边
    const w = tip.offsetWidth;
    const left = Math.min(window.innerWidth - w - 8, e.clientX + 14);
    tip.style.left = Math.max(8, left) + 'px';
    tip.style.top = Math.max(8, e.clientY - 36) + 'px';
  });

  // 鼠标离开窗口时把提示收掉，否则会一直挂在那
  document.addEventListener('mouseleave', () => {
    tip.style.display = 'none';
  });
}
