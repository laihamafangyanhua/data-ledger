// 视觉规范测试（V6 · 五主题）
//
// 为什么要有这个文件：
//   视觉规范写在 AGENTS.md 里，但**文档不会报警**。
//   下一个 Agent（或三个月后的自己）改了 --fs-sm 的取值、
//   往规则里直接写死一个十六进制色、或者把 --accent 拿去当 11px 字色，
//   页面看起来"好像还是那样"，实际已经退回到"丑"的状态了。
//
// V6 把"明 / 暗两套 light-dark()"换成了四个独立主题：
//   brutal 新野兽派（:root 默认）/ pixel 像素动漫风 / clay 粘土拟态 / lines 量化线场 / neu 新拟物派。
// 五块令牌必须**同名齐全**（少一个令牌，切过去那一项就会掉回 brutal 的值），
// 而且每一块都要各自过对比度和形状规范。所以这里按主题循环断言。
//
// 测什么：
//   1. 五块主题令牌同名齐全，没有 light-dark() 残留
//   2. 每个主题的墨色 / 强调色 / 彩色底文字 / 提示框 都过 WCAG
//   3. 字号恰好 6 档，相邻档差 ≥1.2 倍
//   4. 形状规范：brutal + pixel 零圆角零模糊硬阴影；clay 大圆角 + 内外四段阴影 + 无描边；
//      lines 卡 17 / 钮胶囊 / 垫板阴影 + hover 才有微模糊
//   5. 规则区不出现裸十六进制色 / 写死圆角（必须走令牌）
//   6. 主题切换的前端接线：index.html 防闪脚本、app.js 五主题、CSS 过渡块都在
//   7. 每个 var() 引用都有定义（防拼错），没有死令牌

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Windows 下 git 可能把换行存成 CRLF，统一成 LF，免得靠 "\n}" 找块边界时找不到
const readText = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const CSS = readText('ui/style.css');
const INDEX_HTML = readText('ui/index.html');
const APP_JS = readText('ui/app.js');

// ------------------------------------------------------------ 工具

/**
 * 取出某个选择器（如 ':root' 或 '[data-theme="pixel"]'）{} 块里定义的全部令牌。
 * 按括号深度找配对的 }，值里带逗号也没事。
 */
function readBlockTokens(css, selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `CSS 里找不到 ${selector} 块`);

  let depth = 0;
  let i = css.indexOf('{', start);
  const open = i;
  for (; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) break;
    }
  }
  const body = css.slice(open + 1, i);

  const tokens = new Map();
  const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);/g;
  let m;
  while ((m = re.exec(body))) tokens.set(m[1], m[2].trim());
  return tokens;
}

/** 令牌值里可能引用别的令牌（--shadow-color: var(--ink-1)），顺着查两层 */
function resolve(tokens, value) {
  let v = value.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i++) {
    v = v.replace(/var\(\s*(--[a-z0-9-]+)(?:\s*,\s*([^()]*))?\)/g, (all, name, fallback) => {
      if (tokens.has(name)) return tokens.get(name);
      return fallback ?? all;
    });
  }
  return v;
}

/** 把 #rgb / #rrggbb 解析成 [r,g,b]；不是十六进制返回 null */
function parseHex(s) {
  const v = s.trim();
  let m = /^#([0-9a-f]{6})$/i.exec(v);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  m = /^#([0-9a-f]{3})$/i.exec(v);
  if (m) return [0, 1, 2].map((i) => parseInt(m[1][i] + m[1][i], 16));
  return null;
}

/**
 * 解析任意 CSS 颜色：#rgb / #rrggbb / rgb(r g b) / rgb(r g b / a) / rgba(r,g,b,a)。
 * 带透明度的会**合成到指定底色上**再返回不透明色 ——
 * 半透明色直接拿去算对比度是错的，必须先落到实际背景上。
 */
function parseColor(s, over = '#ffffff') {
  const v = s.trim();
  const hex = parseHex(v);
  if (hex) return hex;

  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[/,]\s*([\d.]+)(%)?\s*)?\)$/i.exec(v);
  if (!m) return null;

  const rgb = [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3])];
  if (m[4] == null) return rgb;

  let alpha = parseFloat(m[4]);
  if (m[5] === '%') alpha /= 100;
  if (Number.isNaN(alpha) || alpha >= 1) return rgb;

  const base = parseHex(over) || [255, 255, 255];
  return rgb.map((c, i) => Math.round(c * alpha + base[i] * (1 - alpha)));
}

/** WCAG 相对亮度 */
function luminance([r, g, b]) {
  const lin = (c) => {
    const x = c / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 对比度，一定是大数在前 */
function contrast(colorA, colorB, over) {
  const a = parseColor(colorA, over);
  const b = parseColor(colorB, over);
  assert.ok(a && b, `对比度计算需要合法颜色，收到 ${colorA} / ${colorB}`);
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** 从任意 CSS 片段里抽出生硬的十六进制色 */
function bareHexes(fragment) {
  return [...fragment.matchAll(/#[0-9a-fA-F]{3,8}\b/g)]
    .map((m) => m[0])
    .filter((h) => h.length === 4 || h.length === 7);
}

/** 把一层阴影拆成 {x, y, blur, spread, inset}；解析不了返回 null */
function parseShadowLayer(layer) {
  let s = layer.replace(/\s+/g, ' ').trim();
  const inset = /\binset\b/.test(s);
  s = s.replace(/\binset\b/, '').trim();
  // 四段长度都允许写成裸 0（CSS 合法，而且 `0 0` 比 `0px 0px` 常见）
  const m = /^(-?\d+(?:\.\d+)?)(?:px)? (-?\d+(?:\.\d+)?)(?:px)? (-?\d+(?:\.\d+)?)(?:px)?(?: (-?\d+(?:\.\d+)?)(?:px)?)? /.exec(s);
  if (!m) return null;
  return {
    x: parseFloat(m[1]),
    y: parseFloat(m[2]),
    blur: parseFloat(m[3]),
    spread: m[4] == null ? 0 : parseFloat(m[4]),
    inset,
  };
}

/**
 * 把某个 @ 规则（如 @media print）整块抠掉：从 marker 开始，按括号深度找到配对的 }。
 * 不能用正则懒匹配 —— 里面嵌着好多 `}`，正则数不清。
 */
function stripAtRuleBlock(css, marker) {
  const start = css.indexOf(marker);
  if (start < 0) return css;
  let depth = 0;
  let i = css.indexOf('{', start);
  for (; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) break;
    }
  }
  return css.slice(0, start) + css.slice(i + 1);
}

/** 按"顶层逗号"拆多层阴影（值里的 rgba(...) 自带逗号，不能硬 split） */
function splitShadowLayers(value) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const c of value) {
    if (c === '(') depth++;
    else if (c === ')') depth--;
    if (c === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out.map((s) => s.trim());
}

const THEMES = {
  brutal: readBlockTokens(CSS, ':root'),
  pixel: readBlockTokens(CSS, '[data-theme="pixel"]'),
  clay: readBlockTokens(CSS, '[data-theme="clay"]'),
  lines: readBlockTokens(CSS, '[data-theme="lines"]'),
  neu: readBlockTokens(CSS, '[data-theme="neu"]'),
};
const THEME_NAMES = Object.keys(THEMES);
/** 字号 / 间距这类"全主题一样"的令牌从 brutal 读 */
const TOKENS = THEMES.brutal;
/** 五块令牌的并集，给引用完整性检查用 */
const ALL_TOKENS = new Set(THEME_NAMES.flatMap((n) => [...THEMES[n].keys()]));

// ------------------------------------------------------------ 1. 五主题令牌完备性

test('五块主题令牌必须同名齐全（少一个，切过去就会掉回默认值）', () => {
  // 字号 / 间距五主题共用，只定义在 :root，不参与比对（下面有专门的测试盯着它们别泄漏进主题块）
  const shared = (k) => !/^--(fs|s)-/.test(k);
  const base = [...THEMES.brutal.keys()].filter(shared).sort();
  for (const name of ['pixel', 'clay', 'lines', 'neu']) {
    const keys = [...THEMES[name].keys()].filter(shared).sort();
    const missing = base.filter((k) => !keys.includes(k));
    const extra = keys.filter((k) => !base.includes(k));
    assert.deepEqual(missing, [], `[data-theme="${name}"] 缺少令牌: ${missing.join(', ')}`);
    assert.deepEqual(extra, [], `[data-theme="${name}"] 多出 :root 没有的令牌: ${extra.join(', ')}`);
  }
});

test('V5 的 light-dark() 必须清干净（五主题不再按系统明暗走）', () => {
  const code = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/light-dark\(/.test(code), false, 'style.css 里还有 light-dark()，多主题模式下它会把令牌变成双值');
  assert.equal(/ledger-color-scheme/.test(INDEX_HTML + APP_JS), false, 'index.html / app.js 里还有旧的 ledger-color-scheme 键');
  assert.equal(/color-scheme"\s+content="light\s+dark"/.test(INDEX_HTML), false, 'index.html 的 meta 不能再写 light dark');
});

test('四个非默认主题块必须存在，而且顺序在规则区之前', () => {
  const pixelAt = CSS.indexOf('[data-theme="pixel"] {');
  const clayAt = CSS.indexOf('[data-theme="clay"] {');
  const linesAt = CSS.indexOf('[data-theme="lines"] {');
  const neuAt = CSS.indexOf('[data-theme="neu"] {');
  const firstRule = CSS.indexOf('\n*,\n*::before');
  assert.ok(pixelAt > 0 && clayAt > pixelAt && linesAt > clayAt && neuAt > linesAt, '缺少 pixel / clay / lines / neu 令牌块，或顺序不对');
  assert.ok(firstRule > neuAt, '主题令牌块必须放在规则区前面，否则规则区里的 var() 可能被后写的块覆盖顺序干扰');
});

// ------------------------------------------------------------ 2. 对比度（按主题循环）

for (const theme of THEME_NAMES) {
  const T = THEMES[theme];
  const get = (name) => {
    assert.ok(T.has(name), `[${theme}] 缺少令牌 ${name}`);
    return resolve(T, T.get(name));
  };
  const bases = { paper: get('--paper'), surface: get('--surface'), 'surface-2': get('--surface-2') };

  test(`[${theme}] 墨色三级：每一级都在 paper / surface / surface-2 上过 WCAG AA 4.5:1`, () => {
    for (const inkName of ['--ink-1', '--ink-2', '--ink-3']) {
      for (const [baseName, baseVal] of Object.entries(bases)) {
        const r = contrast(get(inkName), baseVal);
        assert.ok(
          r >= 4.5,
          `[${theme}] ${inkName}(${get(inkName)}) 在 ${baseName}(${baseVal}) 上只有 ${r.toFixed(2)}:1，低于 4.5`,
        );
      }
    }
  });

  test(`[${theme}] 墨色三级要真的分得开，不能三级挤成两级`, () => {
    // 相邻两级在同一底色上的对比度差至少 8%。
    const inks = ['--ink-1', '--ink-2', '--ink-3'].map(get);
    for (let i = 0; i < inks.length - 1; i++) {
      const a = contrast(inks[i], bases.surface);
      const b = contrast(inks[i + 1], bases.surface);
      const gap = (Math.max(a, b) / Math.min(a, b) - 1) * 100;
      assert.ok(gap >= 8, `[${theme}] 第 ${i + 1} 级和第 ${i + 2} 级墨只差 ${gap.toFixed(1)}%，层次不够`);
    }
  });

  test(`[${theme}] 强调色分工：--accent-text 写字 ≥4.5，--accent 画图形 ≥3`, () => {
    const accentText = get('--accent-text');
    for (const baseName of ['paper', 'surface', 'surface-2', 'accent-soft']) {
      const bg = baseName === 'accent-soft' ? get('--accent-soft') : bases[baseName];
      const r = contrast(accentText, bg);
      assert.ok(r >= 4.5, `[${theme}] --accent-text(${accentText}) 在 ${baseName} 上只有 ${r.toFixed(2)}:1`);
    }
    const r = contrast(get('--accent'), bases['surface-2']);
    assert.ok(r >= 3, `[${theme}] --accent(${get('--accent')}) 在 surface-2 上只有 ${r.toFixed(2)}:1，图形看不清`);
  });

  test(`[${theme}] --accent-on-soft 在软底上余量 ≥5.5`, () => {
    const r = contrast(get('--accent-on-soft'), get('--accent-soft'));
    assert.ok(r >= 5.5, `[${theme}] --accent-on-soft 在 accent-soft 上只有 ${r.toFixed(2)}:1`);
  });

  test(`[${theme}] 提示框是反色浮层，对比度 ≥7`, () => {
    const r = contrast(get('--tip-fg'), get('--tip-bg'), bases.paper);
    assert.ok(r >= 7, `[${theme}] 提示框对比度只有 ${r.toFixed(2)}:1，不足 7:1`);
    // 还得跟页面底色反着来，否则浮层"融"进页面
    const flip = contrast(get('--tip-bg'), bases.paper);
    assert.ok(flip >= 3, `[${theme}] 提示框底(${get('--tip-bg')}) 跟页面底(${bases.paper}) 只差 ${flip.toFixed(2)}:1，浮层会糊在页面里`);
  });

  test(`[${theme}] 主按钮字（--on-accent）在 --accent-fill 上 ≥4.5`, () => {
    const r = contrast(get('--on-accent'), get('--accent-fill'));
    assert.ok(r >= 4.5, `[${theme}] --on-accent(${get('--on-accent')}) 在 --accent-fill(${get('--accent-fill')}) 上只有 ${r.toFixed(2)}:1`);
  });

  test(`[${theme}] 彩色横幅字（--on-band）在四支强调色上都 ≥4.5`, () => {
    for (const name of ['--pink', '--lime', '--cyan', '--tangerine']) {
      const r = contrast(get('--on-band'), get(name));
      assert.ok(r >= 4.5, `[${theme}] --on-band(${get('--on-band')}) 在 ${name}(${get(name)}) 上只有 ${r.toFixed(2)}:1`);
    }
  });

  test(`[${theme}] 红色横幅字（--band-bad-fg）在 --fall 上 ≥4.5`, () => {
    const r = contrast(get('--band-bad-fg'), get('--fall'));
    assert.ok(r >= 4.5, `[${theme}] --band-bad-fg 在 --fall 上只有 ${r.toFixed(2)}:1`);
  });

  test(`[${theme}] 选中平台标签的字（--on-accent）在平台色上 ≥4.5`, () => {
    // --p-unknown 只在平台 id 不认识时兜底，要求放到 3:1
    for (const name of ['--p-douyin', '--p-xhs', '--p-wechat', '--p-channels', '--p-bilibili', '--p-kuaishou']) {
      const r = contrast(get('--on-accent'), get(name));
      assert.ok(r >= 4.5, `[${theme}] --on-accent 在 ${name}(${get(name)}) 上只有 ${r.toFixed(2)}:1`);
    }
    assert.ok(contrast(get('--on-accent'), get('--p-unknown')) >= 3, `[${theme}] --on-accent 在 --p-unknown 上不足 3:1`);
  });

  test(`[${theme}] 涨跌两色灰度下要分得开（亮度差 >0.03）`, () => {
    const rise = parseColor(get('--rise'));
    const fall = parseColor(get('--fall'));
    const diff = Math.abs(luminance(rise) - luminance(fall));
    assert.ok(diff > 0.03, `[${theme}] 涨跌两色的亮度差只有 ${diff.toFixed(3)}，灰度下会糊成一块`);
  });

  test(`[${theme}] 四支强调色 + 四支柔底都齐全`, () => {
    for (const name of ['--pink', '--lime', '--cyan', '--tangerine', '--rise-soft', '--fall-soft', '--warn-soft', '--accent-soft']) {
      assert.ok(T.has(name), `[${theme}] 缺少 ${name}`);
      assert.ok(parseColor(get(name)), `[${theme}] ${name} 不是合法颜色: ${get(name)}`);
    }
  });
}

test('涨跌色除了颜色之外必须靠形状区分（色盲可用）', () => {
  // 光测颜色对比度是不够的：红绿色盲看涨跌两色几乎一样。
  // 真正的保障是"文字里必须有箭头或正负号"。
  const viewsJs = fs.readFileSync(path.join(ROOT, 'ui/views.mjs'), 'utf8');
  assert.ok(/[▲▼↑↓]/.test(APP_JS) || /[▲▼↑↓]/.test(viewsJs), 'ui/app.js / ui/views.mjs 里找不到 ▲▼↑↓ 这类方向符号 —— 涨跌只靠颜色，色盲用户不可用');
});

// ------------------------------------------------------------ 3. 字号阶梯

test('字号恰好 6 档，不多不少', () => {
  const fsTokens = ['--fs-xs', '--fs-sm', '--fs-base', '--fs-num-sm', '--fs-num-md', '--fs-num-lg'];
  const defined = fsTokens.filter((t) => TOKENS.has(t));
  assert.equal(defined.length, 6, `应定义 6 个字号令牌（含极少用的 base），实际 ${defined.length}`);

  const extra = [...ALL_TOKENS].filter((k) => /^--fs-/.test(k) && !fsTokens.includes(k));
  assert.deepEqual(extra, [], `出现了计划外的字号令牌: ${extra.join(', ')}`);
});

test('字号阶梯相邻档差 ≥1.2 倍，否则叫不出层级', () => {
  const rem = (v) => {
    const m = /^([\d.]+)rem$/.exec(v.trim());
    return m ? parseFloat(m[1]) * 16 : null;
  };

  // base(17) 是给正文兜底的，几乎不用，不参与阶梯比较
  const ladder = ['--fs-xs', '--fs-sm', '--fs-num-sm', '--fs-num-md', '--fs-num-lg']
    .map((n) => ({ name: n, px: rem(TOKENS.get(n)) }));

  for (const item of ladder) {
    assert.ok(item.px, `${item.name} 必须用 rem 写，实际 ${TOKENS.get(item.name)}`);
  }
  for (let i = 0; i < ladder.length - 1; i++) {
    const ratio = ladder[i + 1].px / ladder[i].px;
    assert.ok(ratio >= 1.2, `${ladder[i].name}(${ladder[i].px}px) → ${ladder[i + 1].name}(${ladder[i + 1].px}px) 只差 ${ratio.toFixed(2)} 倍，低于 1.2`);
  }
  assert.ok(ladder[ladder.length - 1].px >= 36, `最大字号只有 ${ladder[ladder.length - 1].px}px，撑不起首屏主数字`);
});

test('字号 / 间距五主题共用一套（只定义在 :root）', () => {
  for (const name of ['pixel', 'clay', 'lines', 'neu']) {
    const leaked = [...THEMES[name].keys()].filter((k) => /^--(fs|s)-/.test(k));
    assert.deepEqual(leaked, [], `[data-theme="${name}"] 不该单独定义字号 / 间距: ${leaked.join(', ')}`);
  }
});

// ------------------------------------------------------------ 4. 形状规范：按主题分别钉死

const RADIUS_TOKENS = ['--r', '--r-card', '--r-hero', '--r-input'];

test('圆角令牌只有四个：--r / --r-card / --r-hero / --r-input', () => {
  const keys = [...ALL_TOKENS].filter((k) => /^--r(-|$)/.test(k) && !/^--rule/.test(k)).sort();
  assert.deepEqual(keys, [...RADIUS_TOKENS].sort(), `圆角令牌集合不对: ${keys.join(', ')}`);
});

test('[brutal] / [pixel] 圆角全部为 0', () => {
  for (const theme of ['brutal', 'pixel']) {
    for (const name of RADIUS_TOKENS) {
      const v = THEMES[theme].get(name);
      assert.equal(v, '0px', `[${theme}] ${name} 应为 0px，实际 ${v}`);
    }
  }
});

test('[clay] 圆角 32 / 48 / 16 / 24，顺序是 卡片 / 主视觉 / 输入框 / 按钮', () => {
  const T = THEMES.clay;
  assert.equal(parseInt(T.get('--r-card'), 10), 32, `--r-card 应为 32px，实际 ${T.get('--r-card')}`);
  assert.equal(parseInt(T.get('--r-hero'), 10), 48, `--r-hero 应为 48px，实际 ${T.get('--r-hero')}`);
  assert.equal(parseInt(T.get('--r-input'), 10), 16, `--r-input 应为 16px，实际 ${T.get('--r-input')}`);
  assert.equal(parseInt(T.get('--r'), 10), 24, `--r 应为 24px，实际 ${T.get('--r')}`);
});

test('[lines] 圆角 17 / 17 / 12 / 胶囊，顺序是 卡片 / 主视觉 / 输入框 / 按钮', () => {
  const T = THEMES.lines;
  assert.equal(parseInt(T.get('--r-card'), 10), 17, `--r-card 应为 17px，实际 ${T.get('--r-card')}`);
  assert.equal(parseInt(T.get('--r-hero'), 10), 17, `--r-hero 应为 17px，实际 ${T.get('--r-hero')}`);
  assert.equal(parseInt(T.get('--r-input'), 10), 12, `--r-input 应为 12px，实际 ${T.get('--r-input')}`);
  assert.equal(parseInt(T.get('--r'), 10), 999, `--r 应为胶囊 999px，实际 ${T.get('--r')}`);
});

test('[neu] 圆角 24 / 24 / 16 / 16，顺序是 卡片 / 主视觉 / 输入框 / 按钮', () => {
  const T = THEMES.neu;
  assert.equal(parseInt(T.get('--r-card'), 10), 24, `--r-card 应为 24px，实际 ${T.get('--r-card')}`);
  assert.equal(parseInt(T.get('--r-hero'), 10), 24, `--r-hero 应为 24px，实际 ${T.get('--r-hero')}`);
  assert.equal(parseInt(T.get('--r-input'), 10), 16, `--r-input 应为 16px，实际 ${T.get('--r-input')}`);
  assert.equal(parseInt(T.get('--r'), 10), 16, `--r 应为 16px，实际 ${T.get('--r')}`);
});

test('[neu] 所有表面同色 #e0e5ec：层级只能由阴影承担', () => {
  const T = THEMES.neu;
  for (const name of ['--paper', '--surface', '--surface-2', '--sunken']) {
    assert.equal(T.get(name), '#e0e5ec', `[neu] ${name} 必须与基底同色，实际 ${T.get(name)}`);
  }
});

test('[neu] 阴影是双向柔影：凸起两段外阴影、凹陷两段 inset，模糊值成对', () => {
  const T = THEMES.neu;
  const raised = splitShadowLayers(resolve(T, T.get('--shadow-md'))).map(parseShadowLayer);
  assert.equal(raised.length, 2, '[neu] --shadow-md 必须是两段双向阴影');
  assert.ok(raised.every(Boolean), '[neu] --shadow-md 必须可解析');
  assert.ok(raised.every((L) => !L.inset), '[neu] 凸起不能带 inset');
  assert.ok(raised.every((L) => L.blur === 16), '[neu] 凸起两段模糊都应为 16px');
  assert.ok(raised.some((L) => L.x > 0 && L.y > 0), '[neu] 缺右下冷灰暗影');
  assert.ok(raised.some((L) => L.x < 0 && L.y < 0), '[neu] 缺左上白高光');

  const recessed = splitShadowLayers(resolve(T, T.get('--shadow-inset'))).map(parseShadowLayer);
  assert.equal(recessed.length, 2, '[neu] --shadow-inset 必须是两段双向内阴影');
  assert.ok(recessed.every(Boolean), '[neu] --shadow-inset 必须可解析');
  assert.ok(recessed.every((L) => L.inset), '[neu] 凹陷必须两段都 inset');
  assert.ok(recessed.every((L) => L.blur === 16), '[neu] 凹陷两段模糊都应为 16px');

  const hover = splitShadowLayers('4px 4px 8px #b8bcc2, -4px -4px 8px #ffffff').map(parseShadowLayer);
  assert.ok(hover.every((L) => L.blur === 8), '[neu] hover 要把模糊减半到 8px');
});

test('[neu] hover / active 都不位移，200ms ease-out；按下只翻 inset', () => {
  const T = THEMES.neu;
  assert.equal(T.get('--tf-hover'), 'none', '[neu] 按钮 hover 只缩阴影，不位移');
  assert.equal(T.get('--tf-active'), 'none', '[neu] 按下只翻 inset，不位移');
  assert.equal(T.get('--dur'), '0.2s', '[neu] 过渡应为 200ms');
  assert.equal(T.get('--ease'), 'ease-out', '[neu] 只用 ease-out');
});

test('[neu] Inter 全站唯一字体，字重不超过 600', () => {
  const T = THEMES.neu;
  assert.match(T.get('--font-display'), /^"Inter"/, '[neu] 标题也要用 Inter');
  assert.match(T.get('--font-mono'), /^"Inter"/, '[neu] 正文也要用 Inter');
  assert.doesNotMatch(T.get('--font-mono'), /monospace/, '[neu] 不用等宽字');
  assert.equal(T.get('--weight-display'), '600', '[neu] 最重只到 600');
  assert.equal(T.get('--tracking-display'), '-0.01em', '[neu] 展示字距 -0.01em');
});

test('[brutal] / [pixel] 阴影全是硬阴影：有位移、模糊为 0、没有 inset', () => {
  for (const theme of ['brutal', 'pixel']) {
    const T = THEMES[theme];
    const shadows = [...T.entries()].filter(([k]) => /^--shadow-(sm|md|lg|accent|tab|chip)$/.test(k));
    assert.equal(shadows.length, 6, `[${theme}] 应有 6 档硬阴影，实际 ${shadows.length}`);
    for (const [name, raw] of shadows) {
      const layers = splitShadowLayers(resolve(T, raw)).map(parseShadowLayer);
      assert.ok(layers.length >= 1 && layers.every(Boolean), `[${theme}] ${name} 解析不了: ${raw}`);
      for (const L of layers) {
        assert.equal(L.blur, 0, `[${theme}] ${name} 有模糊半径（新野兽派 / 像素风不允许）: ${raw}`);
        assert.equal(L.inset, false, `[${theme}] ${name} 不能有 inset（硬阴影只往外长）: ${raw}`);
        assert.ok(Math.abs(L.x) + Math.abs(L.y) > 0, `[${theme}] ${name} 没有位移，不是硬阴影: ${raw}`);
      }
    }
    // 内凹系列在这两个主题里必须是 none
    for (const name of ['--shadow-inset', '--shadow-inset-focus']) {
      assert.equal(T.get(name), 'none', `[${theme}] ${name} 应为 none，实际 ${T.get(name)}`);
    }
  }
});

test('[clay] 阴影是内外四段：外阴影给体积、inset 给高光与暗缘，且有模糊', () => {
  const T = THEMES.clay;
  // 卡片三档（sm / md / lg）要 ≥3 段；主按钮的 accent 两段就够（外发光 + 内高光），但也都得有模糊
  const minLayers = { '--shadow-sm': 3, '--shadow-md': 3, '--shadow-lg': 3, '--shadow-accent': 2 };
  for (const [name, min] of Object.entries(minLayers)) {
    const raw = resolve(T, T.get(name));
    const layers = splitShadowLayers(raw).map(parseShadowLayer);
    assert.ok(layers.length >= min && layers.every(Boolean), `[clay] ${name} 至少 ${min} 段且可解析: ${raw}`);
    assert.ok(layers.some((L) => L.inset), `[clay] ${name} 缺 inset 段（粘土感靠它）: ${raw}`);
    assert.ok(layers.some((L) => !L.inset), `[clay] ${name} 缺外阴影: ${raw}`);
    assert.ok(layers.every((L) => L.blur > 0), `[clay] ${name} 每一段都要有模糊（软阴影）: ${raw}`);
  }
  // 顶标签线 / 选中小标签在粘土里不做硬边
  assert.equal(T.get('--shadow-tab'), 'none');
  assert.equal(T.get('--shadow-chip'), 'none');
  assert.match(resolve(T, T.get('--shadow-inset')), /\binset\b/, '[clay] 输入框内凹阴影必须有 inset');
  assert.match(resolve(T, T.get('--shadow-inset-focus')), /\binset\b/, '[clay] 聚焦内凹阴影必须有 inset');
});

test('[lines] 阴影是"卡下垫薄板"：sm/md/accent/chip 零模糊只往下垫，lg 才允许一层淡模糊；tab 无阴影；输入框无内凹', () => {
  const T = THEMES.lines;
  // 薄板：只往下（x=0）、不模糊、不 inset，像卡底下垫了一张同尺寸的硬纸板
  for (const name of ['--shadow-sm', '--shadow-md', '--shadow-accent', '--shadow-chip']) {
    const raw = resolve(T, T.get(name));
    const layers = splitShadowLayers(raw).map(parseShadowLayer);
    assert.ok(layers.length >= 1 && layers.every(Boolean), `[lines] ${name} 解析不了: ${raw}`);
    for (const L of layers) {
      assert.equal(L.x, 0, `[lines] ${name} 薄板只能往下垫，不能横向偏移: ${raw}`);
      assert.ok(L.y > 0, `[lines] ${name} 薄板必须往下垫: ${raw}`);
      assert.equal(L.blur, 0, `[lines] ${name} 薄板不能有模糊（参考规范是"无模糊阴影"）: ${raw}`);
      assert.equal(L.inset, false, `[lines] ${name} 薄板不能 inset: ${raw}`);
    }
  }
  // hover 用的 lg 允许一层 8% 的大范围淡影 + 一层薄板，但模糊层 alpha 不能超过 .1
  const lgRaw = resolve(T, T.get('--shadow-lg'));
  const lgLayers = splitShadowLayers(lgRaw).map(parseShadowLayer);
  assert.ok(lgLayers.length >= 2 && lgLayers.every(Boolean), `[lines] --shadow-lg 至少两段且可解析: ${lgRaw}`);
  const soft = lgLayers.filter((L) => L.blur > 0);
  assert.ok(soft.length >= 1, `[lines] --shadow-lg 缺 hover 的淡模糊层: ${lgRaw}`);
  assert.ok(soft.every((L) => L.blur <= 32), `[lines] --shadow-lg 模糊半径过大（>32px 就不是"线场"了）: ${lgRaw}`);
  const alphas = [...lgRaw.matchAll(/rgba?\([^)]*?\/\s*([\d.]+)\s*\)|rgba?\([^)]*,\s*([\d.]+)\s*\)/g)]
    .map((m) => parseFloat(m[1] ?? m[2]))
    .filter((a) => !Number.isNaN(a));
  assert.ok(alphas.every((a) => a <= 0.1), `[lines] --shadow-lg 透明度要 ≤ .1，否则会显脏: ${lgRaw}`);
  assert.equal(T.get('--shadow-tab'), 'none', '[lines] 顶标签不要阴影');
  assert.equal(T.get('--shadow-inset'), 'none', '[lines] 输入框不做内凹');
  assert.equal(T.get('--shadow-inset-focus'), 'none', '[lines] 聚焦不做内凹（靠检测蓝外环）');
  // 看原始值：错误态必须是 1px --fall 描边（resolve 会把 var(--fall) 换掉，所以不能 resolve）
  assert.match(T.get('--shadow-inset-bad'), /^0 0 0 1px var\(--fall\)$/, '[lines] 错误态必须是 1px --fall 描边');
});

test('线宽三档按主题钉死：brutal 2/3/4，pixel 3/4/4，clay 1/0/4，lines 1/1/2，neu 1/0/0（无实色边框）', () => {
  const expect = { brutal: [2, 3, 4], pixel: [3, 4, 4], clay: [1, 0, 4], lines: [1, 1, 2], neu: [1, 0, 0] };
  for (const [theme, [sm, bw, lg]] of Object.entries(expect)) {
    const T = THEMES[theme];
    assert.equal(parseInt(T.get('--bw-sm'), 10), sm, `[${theme}] --bw-sm 应为 ${sm}px`);
    assert.equal(parseInt(T.get('--bw'), 10), bw, `[${theme}] --bw 应为 ${bw}px`);
    assert.equal(parseInt(T.get('--bw-lg'), 10), lg, `[${theme}] --bw-lg 应为 ${lg}px`);
  }
});

test('动效按主题钉死：pixel 75ms 线性硬切，clay 300ms 弹簧，brutal 120ms，lines 150ms 上浮，neu 200ms 不位移', () => {
  // --dur 有人写 75ms 有人写 0.15s，统一折成毫秒再比
  const dur = (t) => {
    const v = THEMES[t].get('--dur').trim();
    return v.endsWith('ms') ? parseFloat(v) : Math.round(parseFloat(v) * 1000);
  };
  assert.equal(dur('brutal'), 120);
  assert.equal(dur('pixel'), 75);
  assert.equal(dur('clay'), 300);
  assert.equal(dur('lines'), 150);
  assert.equal(dur('neu'), 200);
  assert.equal(THEMES.pixel.get('--ease'), 'linear');
  assert.equal(THEMES.pixel.get('--tf-hover'), 'none', '像素风 hover 不做位移，只硬切颜色');
  assert.match(THEMES.clay.get('--ease'), /cubic-bezier\(0\.34,\s*1\.56,\s*0\.64,\s*1\)/);
  assert.match(THEMES.clay.get('--tf-active'), /scaleX\(1\.05\)\s*scaleY\(0\.9\)/, '粘土按钮按下去要压扁');
  assert.match(THEMES.brutal.get('--tf-hover'), /translate\(-2px,\s*-2px\)/);
  assert.equal(THEMES.lines.get('--ease'), 'ease-out', '线场只用 ease-out');
  assert.match(THEMES.lines.get('--tf-hover'), /translateY\(-4px\)/, '线场 hover 上浮 4px');
  assert.match(THEMES.lines.get('--tf-active'), /^(none|translateY\(0\))$/, '线场按下不做位移（回到原位）');
  assert.equal(THEMES.neu.get('--ease'), 'ease-out', '新拟物只用 ease-out');
  assert.equal(THEMES.neu.get('--tf-hover'), 'none', '新拟物 hover 只缩阴影');
  assert.equal(THEMES.neu.get('--tf-active'), 'none', '新拟物按下只翻 inset');
});

test('字体按主题钉死：brutal 黑体 + 等宽，pixel 全等宽像素字，clay 圆润无衬线，lines 衬线标题 + Inter 正文，neu 全站 Inter', () => {
  assert.match(TOKENS.get('--font-display'), /Arial Black|Archivo Black/);
  assert.match(TOKENS.get('--font-mono'), /monospace/);
  assert.match(THEMES.pixel.get('--font-display'), /Press Start 2P/);
  assert.match(THEMES.pixel.get('--font-display'), /monospace/);
  assert.doesNotMatch(THEMES.clay.get('--font-mono'), /monospace/, '粘土风不该用等宽字');
  assert.match(THEMES.clay.get('--font-display'), /Nunito|Quicksand/);
  assert.match(THEMES.lines.get('--font-display'), /Georgia/, '线场标题要用衬线体');
  assert.match(THEMES.lines.get('--font-display'), /Songti SC/, '中文衬线要兜到宋体');
  assert.doesNotMatch(THEMES.lines.get('--font-display'), /Black|Arial Black/, '线场标题不能用黑体');
  assert.match(THEMES.lines.get('--font-mono'), /^"?Inter"?/, '线场正文是 Inter（--font-mono 在这个项目里就是"正文字体"）');
  assert.doesNotMatch(THEMES.lines.get('--font-mono'), /monospace/, '线场正文不用等宽字');
  assert.equal(THEMES.lines.get('--weight-display').trim(), '400', '衬线标题要 400 常规字重');
  assert.equal(THEMES.lines.get('--tracking-display').trim(), '-0.02em', '衬线标题字距 -0.02em');
  assert.match(THEMES.neu.get('--font-display'), /^"Inter"/, '新拟物标题用 Inter');
  assert.match(THEMES.neu.get('--font-mono'), /^"Inter"/, '新拟物正文用 Inter');
  assert.equal(THEMES.neu.get('--weight-display').trim(), '600', '新拟物最重只到 600');
  assert.equal(THEMES.neu.get('--tracking-display').trim(), '-0.01em', '新拟物展示字距 -0.01em');
});

test('规则区不许直接写死圆角像素值（主题覆盖区除外）', () => {
  // 主题令牌块 + 文件末尾的主题覆盖区都可以写具体值，中间的规则区只能 var(--r*)。
  let scanned = CSS.slice(0, CSS.indexOf('/* ============================================================================ 主题覆盖区'));
  scanned = scanned.replace(/:root\s*\{[\s\S]*?\n\}/, '');
  scanned = scanned.replace(/\[data-theme="[a-z]+"\]\s*\{[\s\S]*?\n\}/g, '');
  const bad = [...scanned.matchAll(/border-radius\s*:\s*([^;]+);/g)]
    .map((m) => m[1].trim())
    .filter((v) => !/^var\(--r/.test(v) && v !== '50%' && v !== '0' && v !== 'inherit' && v !== '999px' && !/^calc\(var\(--r/.test(v));
  assert.deepEqual(bad, [], `这些规则直接写了圆角值，应改用 var(--r*): ${bad.join(' | ')}`);
});

// ------------------------------------------------------------ 5. 裸色值

test('规则区不许出现裸十六进制色，必须走令牌', () => {
  // 只放行合法例外：五块令牌定义、文件末尾的主题覆盖区（渐变 / 网格 / 角标必须写具体色）、
  // 主题菜单里的色卡（它就是把五套色板原样展示出来）、打印块、注释。
  let scanned = CSS.slice(0, CSS.indexOf('/* ============================================================================ 主题覆盖区'));
  scanned = scanned.replace(/:root\s*\{[\s\S]*?\n\}/, '');
  scanned = scanned.replace(/\[data-theme="[a-z]+"\]\s*\{[\s\S]*?\n\}/g, '');
  scanned = scanned.replace(/\.theme-swatch[^{]*\{[^}]*\}/g, '');
  scanned = stripAtRuleBlock(scanned, '@media print');
  scanned = scanned.replace(/\/\*[\s\S]*?\*\//g, '');

  const found = bareHexes(scanned);
  assert.deepEqual(found, [], `规则区出现裸色值，应改成令牌: ${[...new Set(found)].join(', ')}`);
});

test('主题覆盖区每条规则都必须带 [data-theme=...] 前缀（brutal 是默认值，不写覆盖）', () => {
  const start = CSS.indexOf('/* ============================================================================ 主题覆盖区');
  assert.ok(start > 0, '找不到主题覆盖区');
  const section = CSS.slice(start).replace(/\/\*[\s\S]*?\*\//g, '');
  // 把 html.theme-switching 那块（丝滑切换过渡）摘出来单独看
  const switchingAt = section.indexOf('html.theme-switching');
  const override = section.slice(0, switchingAt);
  const rules = [...override.matchAll(/([^{}]+)\{[^}]*\}/g)].map((m) => m[1].trim());
  assert.ok(rules.length >= 10, `主题覆盖区应有至少 10 组规则，实际 ${rules.length}`);
  for (const selector of rules) {
    const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
    for (const p of parts) {
      assert.match(p, /^\[data-theme="(pixel|clay|lines|neu)"\]/, `覆盖区里的选择器要带 [data-theme="pixel"] / [data-theme="clay"] / [data-theme="lines"] / [data-theme="neu"] 前缀: ${p}`);
    }
  }
  // 三个主题都得有覆盖（像素：网格 / 角标；粘土：渐变 / 去描边；线场：四档竖线 / 检测蓝焦点环 / 衬线去大写）
  assert.match(override, /\[data-theme="pixel"\] body\s*\{[^}]*background-size:\s*8px 8px/, '像素风缺 8px 网格底');
  assert.match(override, /\[data-theme="clay"\] \.panel[\s\S]*?background-image:\s*linear-gradient\(180deg,\s*#ffffff 0%,\s*#fff7ec 100%\)/, '粘土风卡片缺白→奶油渐变');
  const linesBody = /\[data-theme="lines"\] body::before\s*\{[^}]*background-image:([^;]+);/.exec(override);
  assert.ok(linesBody, '线场缺 body::before 竖线底纹');
  const widths = [...linesBody[1].matchAll(/transparent (\d+)px (\d+)px/g)].map((m) => Number(m[1]));
  assert.deepEqual(widths, [1, 2, 3, 4], `线场四档线宽应为 1/2/3/4px，实际 ${widths.join('/')}`);
  const periods = [...linesBody[1].matchAll(/transparent (\d+)px (\d+)px/g)].map((m) => Number(m[2]));
  assert.equal(new Set(periods).size, 4, `四条线的周期要各不相同（否则会叠成同一条粗线）: ${periods.join('/')}`);
  assert.match(override, /\[data-theme="lines"\] :focus-visible\s*\{[^}]*outline:\s*2px solid #267dff/, '线场焦点环必须是 2px 检测蓝');
  assert.match(override, /\[data-theme="lines"\] \.btn,\s*\[data-theme="lines"\] \.tab[\s\S]*?text-transform:\s*none/, '线场按钮 / 标签要去大写');
  assert.match(override, /\[data-theme="neu"\] body::before\s*\{[^}]*radial-gradient/, '新拟物缺左上环境柔光');
  assert.match(override, /\[data-theme="neu"\] \.btn:hover[\s\S]*?4px 4px 8px #b8bcc2,\s*-4px -4px 8px #ffffff/, '新拟物按钮 hover 要把阴影模糊减半');
  assert.match(override, /\[data-theme="neu"\] \.btn:active[\s\S]*?box-shadow:\s*var\(--shadow-inset\)/, '新拟物按下要翻成 inset');
  assert.match(override, /\[data-theme="neu"\] \.field input\[type="text"\][\s\S]*?box-shadow:\s*var\(--shadow-inset\)/, '新拟物输入框必须恒凹');
  assert.match(override, /\[data-theme="neu"\] \.switch input:checked\s*\{[^}]*background:\s*var\(--accent\)/, '新拟物 toggle 开启时旋钮填 blurple');
});

// ------------------------------------------------------------ 6. 主题切换的前端接线

test('index.html 防闪脚本必须先写 <html data-theme>，再改 meta color-scheme', () => {
  const script = INDEX_HTML.slice(INDEX_HTML.indexOf('<script>'), INDEX_HTML.indexOf('</script>'));
  assert.match(script, /dataset\.theme\s*=/, '防闪脚本没有设置 data-theme');
  assert.match(script, /getElementById|querySelector\('meta\[name="color-scheme"\]'\)/);
  assert.match(script, /['"]ledger\.theme['"]/, '防闪脚本读的 localStorage 键必须是 ledger.theme');
  for (const key of ['brutal', 'pixel', 'clay', 'lines', 'neu']) {
    assert.ok(script.includes(key), `防闪脚本不认识主题 ${key}`);
  }
  // 必须放在样式表之后、模块脚本之前
  assert.ok(INDEX_HTML.indexOf('<link rel="stylesheet"') < INDEX_HTML.indexOf('<script>'), '防闪脚本要放在 <link rel="stylesheet"> 之后');
  assert.ok(INDEX_HTML.indexOf('<script>') < INDEX_HTML.indexOf('type="module"'), '防闪脚本要放在 app.js 模块之前');
});

test('app.js 五主题：brutal / pixel / clay / lines / neu，键名 ledger.theme，URL 深链 ?theme=', () => {
  assert.match(APP_JS, /const THEMES = \['brutal', 'pixel', 'clay', 'lines', 'neu'\]/);
  assert.match(APP_JS, /const THEME_KEY = 'ledger\.theme'/);
  assert.match(APP_JS, /\?theme=/);
  assert.match(APP_JS, /root\.dataset\.theme = t/, 'applyTheme 必须把主题写到 <html data-theme>');
  assert.match(APP_JS, /theme-switching/, 'applyTheme 必须挂 theme-switching 类，CSS 才会做丝滑过渡');
  assert.match(APP_JS, /THEME_COLOR_SCHEME = \{ brutal: 'light', pixel: 'dark', clay: 'light', lines: 'light', neu: 'light' \}/, '只有像素风是深底，原生控件要跟着变深');
  // 五个主题都得有中文名和一句提示，菜单里才不会显示 undefined
  for (const name of ['brutal', 'pixel', 'clay', 'lines', 'neu']) {
    assert.match(APP_JS, new RegExp(`THEME_NAME = \\{[^}]*\\b${name}: '[^']+'`), `THEME_NAME 缺 ${name}`);
    assert.match(APP_JS, new RegExp(`THEME_HINT = \\{[^}]*\\b${name}: '[^']+'`), `THEME_HINT 缺 ${name}`);
  }
  assert.match(APP_JS, /data-theme-opt/, '主题菜单选项要带 data-theme-opt');
  assert.match(APP_JS, /aria-pressed/, '主题菜单选项要标出当前选中项');
});

test('CSS 里必须有 html.theme-switching 丝滑过渡块，且放在文件最后', () => {
  const at = CSS.indexOf('html.theme-switching');
  assert.ok(at > 0, '缺少 html.theme-switching 过渡块');
  const block = CSS.slice(at);
  assert.match(block, /transition:[^;]*0\.35s/, '过渡块要给颜色 / 边框 / 阴影 / 圆角做 350ms 过渡');
  for (const prop of ['background-color', 'color', 'border-color', 'border-radius', 'box-shadow']) {
    assert.ok(block.includes(prop), `过渡块少了 ${prop}`);
  }
  assert.ok(!/light-dark\(/.test(block));
});

test('主题菜单样式必须存在（按钮 / 菜单 / 选中态 / 四套色卡）', () => {
  for (const sel of ['.theme-wrap', '.theme-menu', '.theme-menu.open', '.theme-opt', '.theme-opt[aria-pressed="true"]', '.theme-swatch']) {
    assert.ok(CSS.includes(`${sel} {`) || CSS.includes(`${sel},`), `缺少主题菜单样式 ${sel}`);
  }
  // 菜单里每个主题都得有一块色卡，否则选项前面是空白
  for (const theme of THEME_NAMES) {
    assert.match(CSS, new RegExp(`\\.theme-swatch\\.${theme} i:nth-child\\(5\\)`), `缺少 .theme-swatch.${theme} 色卡`);
  }
});

// ------------------------------------------------------------ 7. 结构红线

test('两个 align-items: start 必须保留（否则卡片被拉齐）', () => {
  // 这两处是实测出来的：默认 stretch 会把空卡和有数据卡拉成等高，
  // 平台区白占 1500px，采集状态卡里凭空多 380px 空白。
  for (const selector of ['.pf-grid', '.two-col']) {
    const re = new RegExp(`${selector.replace('.', '\\.')}\\s*\\{[\\s\\S]*?align-items\\s*:\\s*start`, 'm');
    assert.match(CSS, re, `${selector} 缺少 align-items: start，卡片会被拉伸对齐`);
  }
});

test('栅格必须用 minmax(0, 1fr) 而不是裸 1fr', () => {
  // 裸 1fr = minmax(auto, 1fr)，auto 的最小值是内容的 min-content，
  // 表格会把列撑破，手机上整页横向溢出。
  const bad = [];
  const re = /grid-template-columns\s*:\s*([^;]+);/g;
  let m;
  while ((m = re.exec(CSS))) {
    const val = m[1];
    const hasBare = /(^|[\s,(])1fr(?=[\s,)]|$)/.test(val);
    const usesMinmax = /minmax\(/.test(val);
    if (hasBare && !usesMinmax) bad.push(val.trim());
  }
  assert.deepEqual(bad, [], `这些栅格用了裸 1fr，应改成 minmax(0, 1fr): ${bad.join(' | ')}`);
});

test('表格必须包在 .table-scroll 里（否则手机撑破）', () => {
  assert.match(CSS, /\.table-scroll\s*\{[\s\S]*?overflow-x\s*:\s*auto/, '缺少 .table-scroll 容器');
  assert.match(CSS, /\.table-scroll\s>\s*table\s*\{/, '缺少 .table-scroll > table 的宽度规则');
  const badTable = /table\s*\{[^}]*display\s*:\s*block[^}]*overflow-x/.test(CSS);
  assert.equal(badTable, false, '仍有 table 直接设 display:block + overflow-x，会破坏列宽计算');
});

// ------------------------------------------------------------ 8. 引用完整性

test('所有 var() 引用的令牌都有定义', () => {
  const code = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const used = new Set([...code.matchAll(/var\(\s*(--[a-z0-9-]+)/g)].map((m) => m[1]));
  const missing = [...used].filter((v) => !ALL_TOKENS.has(v));

  // --pc 是 JS 注入到 style 属性上的局部变量，令牌块里没有，属正常。
  // --mx / --my 同理（ui/datafx.mjs 按卡片写入指针坐标），但它们走 @property 注册，
  // 所以"有定义"这件事要在下面单独验一遍：@property 一旦漏了，var(--mx) 就会失效。
  const runtimeVars = new Set(['--pc', '--mx', '--my']);
  const realMissing = missing.filter((v) => !runtimeVars.has(v));
  assert.deepEqual(realMissing, [], `引用了未定义的令牌: ${realMissing.join(', ')}`);

  if (used.has('--pc')) {
    assert.match(CSS, /var\(--pc\s*,\s*var\(--p-unknown\)\)/, '--pc 是 JS 注入的，必须带 var(--p-unknown) 兜底，否则平台 id 不认识时会画成透明');
  }

  // 指针坐标必须被 @property 注册：继承要开（::before / ::after 靠继承读宿主的值），
  // 初始值要是 50%（指针还没进来时不能是无效值，否则整条声明作废）。
  for (const v of ['--mx', '--my']) {
    if (!used.has(v)) continue;
    const block = new RegExp(`@property ${v}\\s*\\{([^}]*)\\}`).exec(code);
    assert.ok(block, `${v} 被引用了，但没有 @property 注册`);
    assert.match(block[1], /inherits:\s*true/, `${v} 的 @property 必须 inherits: true，否则伪元素读不到宿主写的坐标`);
    assert.match(block[1], /initial-value:\s*50%/, `${v} 的 @property 必须有 initial-value: 50% 兜底`);
  }
});

test('没有引用的令牌要清掉（防死令牌堆积）', () => {
  const used = new Set([...CSS.matchAll(/var\(\s*(--[a-z0-9-]+)/g)].map((m) => m[1]));

  // 平台色 --p-* 由 JS 拼成 var(--p-xxx) 塞进内联样式，CSS 里不一定出现
  const jsConsumed = new Set(['--p-douyin', '--p-xhs', '--p-wechat', '--p-channels', '--p-bilibili', '--p-kuaishou', '--p-unknown']);

  const dead = [...ALL_TOKENS].filter((k) => !used.has(k) && !jsConsumed.has(k));
  assert.deepEqual(dead, [], `这些令牌定义了但没被引用，应删掉: ${dead.join(', ')}`);
});

test('字号、间距、圆角以外的尺寸也要在 4px 网格上', () => {
  const spacingTokens = [...TOKENS.entries()].filter(([k]) => /^--s-\d$/.test(k));
  assert.ok(spacingTokens.length >= 7, `间距令牌应有 7 档，实际 ${spacingTokens.length}`);

  for (const [name, val] of spacingTokens) {
    const m = /^([\d.]+)rem$/.exec(val.trim());
    assert.ok(m, `${name} 必须用 rem，实际 ${val}`);
    const px = parseFloat(m[1]) * 16;
    assert.equal(px % 4, 0, `${name} = ${px}px 不在 4px 网格上`);
  }
});

// ------------------------------------------------------------ 9. 无障碍

test('必须有 prefers-reduced-motion 分支', () => {
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\)/, '缺少减少动效的媒体查询');
  const block = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)'));
  const body = block.slice(0, block.indexOf('\n}') + 2);
  assert.match(body, /animation[^;]*;|transition[^;]*;/, '减少动效块里没有覆盖 animation/transition');
});

test('必须有 prefers-contrast: more 分支，且不用 light-dark', () => {
  assert.match(CSS, /@media \(prefers-contrast: more\)/, '缺少高对比度模式的媒体查询');
  const block = CSS.slice(CSS.indexOf('@media (prefers-contrast: more)'));
  assert.match(block.slice(0, 400), /--rule:\s*var\(--rule-strong\)/, '高对比度分支应该把细线提成粗线色');
});

test('必须有 print 分支，且去掉阴影', () => {
  assert.match(CSS, /@media print/, '缺少打印样式');
  const idx = CSS.indexOf('@media print');
  const block = CSS.slice(idx, idx + 1200);
  assert.match(block, /box-shadow\s*:\s*none/, '打印样式没有去掉阴影 —— 纸上看是一团灰');
});

test('focus-visible 必须可见（键盘用户要知道焦点在哪）', () => {
  assert.match(CSS, /:focus-visible/, '缺少 :focus-visible 样式');
  const idx = CSS.indexOf(':focus-visible');
  const block = CSS.slice(idx, idx + 300);
  assert.match(block, /outline|box-shadow|border/, 'focus-visible 没有可见的视觉反馈');
});

test('正文行高必须在 1.5 以上', () => {
  const bodyIdx = CSS.indexOf('body {');
  assert.ok(bodyIdx >= 0, '找不到 body 样式');
  const block = CSS.slice(bodyIdx, bodyIdx + 600);
  const m = /line-height\s*:\s*([\d.]+)/.exec(block);
  assert.ok(m, 'body 没有声明 line-height');
  assert.ok(parseFloat(m[1]) >= 1.5, `正文行高只有 ${m[1]}，中文排版会挤`);
});

// ------------------------------------------------------------ 10. 线场按钮 hover 动效
// 量化线场的主交互按钮：hover 要真的从原位浮起（不是默认就浮着、hover 无变化），
// 底下的 1px 描边板只在 hover 时下移显现，形成净视差。这里锁的是"基础态 ≠ hover 态"，
// 防止以后有人把两条规则又合并成同一条、把悬浮动效悄悄改没。

test('[lines] 按钮 hover 悬浮：基础态与 hover 态位移不同，底板只在 hover 显现', () => {
  // 取一条选择器规则块的声明体；选择器里的 . / [ ] 等要转义。
  const rule = (sel) => {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`${esc}\\s*\\{([^}]*)\\}`, 'm').exec(CSS);
    assert.ok(m, `CSS 里找不到规则 ${sel}`);
    return m[1];
  };
  const decl = (body, prop) => {
    const m = new RegExp(`${prop}\\s*:\\s*([^;]+);`).exec(body);
    return m ? m[1].trim() : null;
  };

  const qf = '[data-theme="lines"] .qf-host';
  const liftBase = decl(rule(`${qf}.qf-lift`), 'transform');
  const liftHover = decl(rule(`${qf}.qf-lift:hover`), 'transform');
  assert.equal(liftBase, 'translateY(0)', '普通按钮基础态必须归位，不能默认浮着');
  assert.equal(liftHover, 'translateY(-3px)', '普通按钮 hover 要上浮 3px');
  assert.notEqual(liftBase, liftHover, '基础态与 hover 态位移不能相同 —— 否则悬浮等于没做');

  const anchorBase = decl(rule(`${qf}.qf-anchor`), 'transform');
  const anchorHover = decl(rule(`${qf}.qf-anchor:hover`), 'transform');
  assert.equal(anchorBase, 'translateY(-50%)', 'pf-enter 基础态要保持原定位 -50%');
  assert.equal(anchorHover, 'translateY(calc(-50% - 3px))', 'pf-enter hover 在 -50% 之上再抬 3px');
  assert.notEqual(anchorBase, anchorHover);

  const afterHover = rule(`${qf}.qf-lift:hover::after`);
  assert.equal(decl(afterHover, 'opacity'), '1', '底板只在 hover 显现');
  assert.equal(decl(afterHover, 'transform'), 'translateY(3px)', '底板 hover 下移 3px，与按钮上浮形成 6px 净视差');
});

test('[lines] 按钮像素点 hover 状态机接线：进入/移动/按下置 hover，离开清零，亮度按 hover 提一档', () => {
  const LF = fs.readFileSync(path.join(ROOT, 'ui/linefield.mjs'), 'utf8').replace(/\r\n/g, '\n');
  // 四个指针事件都要接上，缺一个 hover 就会"卡住"或"不触发"
  for (const evt of ['pointerenter', 'pointermove', 'pointerleave', 'pointerdown']) {
    assert.match(LF, new RegExp(`addEventListener\\('${evt}'`), `没监听 ${evt}`);
  }
  assert.match(LF, /hover:\s*false/, 'state 要有 hover 初值');
  assert.match(LF, /st\.hover\s*=\s*true/, '进入/移动/按下要把 hover 置真');
  assert.match(LF, /st\.hover\s*=\s*false/, '离开要把 hover 清掉');
  assert.match(LF, /const hoverBase = st\.hover \? [\d.]+ : 0/, '脉冲衰减要有 hover 下限，否则鼠标停住点阵就死了');
  assert.match(LF, /const hoverLift = st\.hover \? [\d.]+ : 0/, '亮度场 hover 要提一档');
  // 按下脉冲必须比悬停强，才有"波纹扩散"的层次
  const downPulse = /st\.pulse\s*=\s*([\d.]+);\s*\/\/ 按下比悬停更强/.exec(LF);
  assert.ok(downPulse, '按下脉冲要带"比悬停更强"的注释和值');
  assert.ok(parseFloat(downPulse[1]) > 1, `按下脉冲 ${downPulse[1]} 不够强`);
  // 四档点径不能被 hover 改成连续渐变
  assert.match(LF, /const SIZES = \[1, 1\.5, 2\.25, 3\]/, '点径必须还是四档');
  assert.match(LF, /const THRESHOLDS = \[0\.36, 0\.5, 0\.64\]/, '亮度分档阈值不能动');
});

// ------------------------------------------------------------ 11. 数据展示元素的悬停反馈
// 统计卡 / 面板 / 平台卡 / 表格行 / 图例 / 图表柱 都是"看得见、点不动"的东西。
// 没有反馈时整页像一张截图；有一点反馈，用户才知道"这一块我正在看"。
// 这里锁三件事：
//   1. 基座必须存在，而且 brutal 靠令牌自然成立 —— 覆盖区里只许出现另外四个主题；
//   2. 四个主题各有自己的语言，不许四块写同一句 box-shadow（那就等于没做主题化）；
//   3. 卡中卡（.insight）不许位移：外层 .panel 的 hover 会同时命中它，位移会叠成双重上浮。

/** 找到含 sel 的那条规则，返回声明体（sel 可以只是多选择器列表里的一项） */
function bodyOf(sel) {
  const at = CSS.indexOf(sel);
  assert.ok(at >= 0, `CSS 里找不到规则 ${sel}`);
  const open = CSS.indexOf('{', at);
  const close = CSS.indexOf('}', open);
  return CSS.slice(open + 1, close);
}
/** 取声明体里的某个属性值 */
function prop(body, name) {
  const m = new RegExp(`(?:^|;|\\s)${name}\\s*:\\s*([^;]+);`).exec(body);
  return m ? m[1].trim() : null;
}

test('卡片悬停有基座：位移与阴影都走令牌，brutal 因此自动成立', () => {
  const base = bodyOf(':is(.panel, .stat, .pf-card):hover');
  assert.equal(prop(base, 'transform'), 'var(--tf-hover)', '基座位移必须吃 --tf-hover（brutal 的硬板位移就是这么长出来的）');
  assert.equal(prop(base, 'box-shadow'), 'var(--shadow-lg)', '基座阴影必须吃 --shadow-lg');
  // 键盘用户 Tab 进卡里的按钮时，要拿到同一份反馈
  assert.match(CSS, /:is\(\.panel, \.pf-card\):focus-within\s*\{/, '缺少 focus-within：键盘用户 Tab 进卡内按钮时卡片毫无反应');
  // 三个容器都要建独立层叠上下文，否则伪元素的 z-index:-1 会穿到卡片背景下面
  for (const sel of ['.stat', '.panel', '.pf-card']) {
    assert.match(CSS, new RegExp(`isolation:\\s*isolate`), `${sel} 缺 isolation: isolate`);
  }
});

test('四个非默认主题各自给卡片写了悬停语言，而且四套互不相同', () => {
  const bodies = {};
  for (const t of ['pixel', 'clay', 'lines', 'neu']) {
    bodies[t] = bodyOf(`[data-theme="${t}"] .panel:hover`);
  }
  const uniq = new Set(Object.values(bodies));
  assert.equal(uniq.size, 4, '有主题的卡片 hover 与别的主题一字不差 —— 主题化等于没做');

  // pixel：不位移（像游戏里给精灵加选中框），靠金框 + 硬投影
  assert.match(bodies.pixel, /box-shadow:\s*0 0 0 4px var\(--tangerine\)/, 'pixel 的 hover 框要 4px 金币色');
  assert.match(bodies.pixel, /transform:\s*none/, 'pixel 不该位移');
  // 卡片四角 8×8 角标是 background-image 画的：只许改 background-color
  assert.match(bodies.pixel, /background-color:/, 'pixel 提亮要用 background-color，用 background 简写会把四角标刷掉');
  assert.doesNotMatch(bodies.pixel, /(?:^|;|\s)background:/, 'pixel 用 background 简写会清掉角标的 background-image');

  // clay：照常浮起，但影子换成同色系玫粉影（--shadow-lg 的黑影在奶油底上发脏）
  assert.match(bodies.clay, /box-shadow:[^;]*rgb\(219 112 147/, 'clay 的浮起阴影要换成玫粉影');

  // lines：浮起 + 1px 电蓝锁边
  assert.match(bodies.lines, /inset 0 0 0 1px var\(--accent\)/, 'lines 要一圈 1px 电蓝内框');
});

test('新拟物的光源漂移：白光与冷灰影永远在正对面，且只在 data-fx 时存在', () => {
  const light = bodyOf('[data-theme="neu"][data-fx="on"] .panel::before');
  const shade = bodyOf('[data-theme="neu"][data-fx="on"] .panel::after');
  assert.match(light, /radial-gradient\([^)]*at var\(--mx/, '白光要跟着 --mx');
  assert.match(shade, /at calc\(100% - var\(--mx/, '冷灰影必须镜像到正对面，否则一明一暗不是同一颗光源');
  assert.match(shade, /calc\(100% - var\(--my/, '纵向也要镜像');
  for (const sel of [light, shade]) {
    assert.match(sel, /z-index:\s*-1/, '光效层要在背景之上、文字之下');
    assert.match(sel, /pointer-events:\s*none/, '装饰层不许吃指针事件');
    assert.match(sel, /opacity:\s*0/, '未悬停时必须是全透明，否则每张卡都糊一层灰');
  }
});

test('卡中卡 .insight 只许换表面，不许位移（否则和外层面板叠成双重上浮）', () => {
  const base = bodyOf('.insight:hover');
  assert.equal(prop(base, 'transform'), null, '.insight:hover 不许写 transform —— 外层 .panel hover 会同时命中它');
  const t = bodyOf('[data-theme="clay"] .insight:hover');
  assert.equal(prop(t, 'transform'), 'none', 'clay 的 .insight 要显式归位，它自己的基态是凹陷');
});

test('行 / 图例 / 图表柱三处轻量反馈：基座有，四个主题各自改语言', () => {
  assert.match(bodyOf('tbody tr:hover td:first-child'), /inset 4px 0 0 0 var\(--accent\)/, '表格行缺左侧强调条');
  assert.match(bodyOf('.lg:hover'), /background:\s*var\(--surface-2\)/, '图例缺 hover 提亮');
  assert.match(bodyOf('.chart .bar:hover'), /fill-opacity:\s*1/, '图表柱 hover 要打满不透明');
  assert.match(CSS, /\.chart \.bar \{[^}]*transition:\s*fill-opacity var\(--dur\)/, '柱子的过渡要走 --dur');

  // 四个主题都要重写这三处中的至少两处，否则就是"只有大卡有反应"
  for (const t of ['pixel', 'clay', 'lines', 'neu']) {
    const own = [
      CSS.includes(`[data-theme="${t}"] tbody tr:hover td:first-child`),
      CSS.includes(`[data-theme="${t}"] .lg:hover`),
      CSS.includes(`[data-theme="${t}"] .chart .bar:hover`),
    ].filter(Boolean).length;
    assert.ok(own >= 2, `[${t}] 行 / 图例 / 柱子只覆盖了 ${own} 处，至少两处`);
  }
});

test('减少动效：装饰伪元素整层关掉，不留静态残影', () => {
  // 注意：stripAtRuleBlock 是"把这块抠掉"，这里要的是块本身，另写一个取块的
  const at = CSS.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(at > 0, '找不到 prefers-reduced-motion 块');
  const open = CSS.indexOf('{', at);
  let depth = 0;
  let i = open;
  for (; i < CSS.length; i++) {
    if (CSS[i] === '{') depth++;
    else if (CSS[i] === '}' && --depth === 0) break;
  }
  const media = CSS.slice(open + 1, i);
  assert.match(media, /animation:\s*none !important/, 'reduced-motion 没关动画');
  assert.match(media, /transition:\s*none !important/, 'reduced-motion 没关过渡');
  for (const sel of ['.stat::before', '.stat::after', '.panel::before', '.panel::after', '.pf-card::before', '.pf-card::after']) {
    assert.ok(media.includes(sel), `reduced-motion 没关 ${sel}：光效会留一坨不会动的高亮`);
  }
});

test('指针坐标层 datafx.mjs：只写坐标、只认鼠标、空闲零开销', () => {
  const FX = readText('ui/datafx.mjs');

  // 只写 --mx / --my，别的什么都别碰（坐标层不该顺手改别人的样式）
  assert.match(FX, /setProperty\('--mx'/, '没写 --mx');
  assert.match(FX, /setProperty\('--my'/, '没写 --my');
  assert.equal(/setProperty\('--(?!mx|my)/.test(FX), false, 'datafx 写了坐标以外的变量，职责越界');
  assert.equal(/dataset\.near|data-near/.test(FX), false, '不要再加 data-near，主题判据只留主题名');

  // 只服务三个主题 + 只认鼠标
  assert.match(FX, /new Set\(\['clay', 'lines', 'neu'\]\)/, '启用主题白名单应是 clay / lines / neu');
  assert.match(FX, /pointerType !== 'mouse'/, '触摸 / 手写笔不该触发光效');
  assert.match(FX, /\{ passive: true \}/, 'pointermove 必须 passive，否则滚动会被拖慢');
  assert.match(FX, /requestAnimationFrame/, '要合帧，不然每移动一像素就写一次样式');
  assert.doesNotMatch(FX, /setInterval|requestAnimationFrame\(\s*\w+\s*\)\s*;?\s*\/\/\s*loop/, '不许常驻循环');

  // 减少动效：连监听都不挂
  assert.match(FX, /if \(prefersReduced\(\)\) return;/, 'reduced-motion 时要在挂监听之前就退出');
  // 主题切换要重算门控
  assert.match(FX, /attributeFilter: \['data-theme'\]/, '切主题后要重算 data-fx，否则切到 brutal 还在跑坐标');
  // 事件委托：整页重绘不用重绑
  assert.match(FX, /addEventListener\(\s*'pointermove'/, '要么用委托，要么每次渲染重绑 —— 这里选的是委托');
  assert.equal(/querySelectorAll\(SELECTOR\)/.test(FX), false, '别遍历所有卡片去绑定，一张总览页几十张卡');

  // 入口接线
  assert.match(APP_JS, /import \{ installDataFx \} from '\.\/datafx\.mjs'/, 'app.js 没接 datafx');
  assert.match(APP_JS, /^installDataFx\(\);$/m, 'app.js 没调用 installDataFx()');
  assert.equal(/surfaces\.mjs/.test(APP_JS), false, 'app.js 还引用着已删掉的 surfaces.mjs');

  // 全部 data-fx 门控都必须带 {主题}{data-fx} 双前缀，且 data-theme 在前（覆盖区的硬约束）
  // 先摘掉注释：注释里也写着 [data-fx="on"]，会被当成选择器
  const noComment = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const gated = [...noComment.matchAll(/([^{}]*\[data-fx="on"\][^{}]*)\{/g)].map((m) => m[1].trim());
  assert.ok(gated.length >= 6, `data-fx 门控规则只有 ${gated.length} 条，光效层没写全`);
  for (const sel of gated) {
    for (const p of sel.split(',').map((s) => s.trim()).filter(Boolean)) {
      assert.match(p, /^\[data-theme="(clay|lines|neu)"\]\[data-fx="on"\]/, `data-fx 门控选择器格式不对: ${p}`);
    }
  }
});

// ------------------------------------------------------------ 12. 新野兽派四色统计卡
// 用户连着两轮反馈"这几张卡的配色没了 / 还是没有"：他要的不是阴影，是**颜色**。
// 所以总览页那四张统计卡各领一支高饱和色（粉 / 柠 / 青 / 橘）：
//   静态 —— 左边一条 8px 彩条，一眼看得出四张卡各有各的颜色；
//   hover —— 整块翻成那个颜色、字转墨色；主卡反过来压黑、字转粉。
// 这条测试盯四件事：四支色分配对、彩条宽度是 8px、hover 真的翻底色、而且只作用于 brutal。

test('[brutal] 四张统计卡各领一支高饱和色：静态彩条 + hover 整块翻色', () => {
  const want = { 1: '--pink', 2: '--lime', 3: '--cyan', 4: '--tangerine' };

  for (const [i, token] of Object.entries(want)) {
    const sel = `[data-theme="brutal"] .stats-row > .stat:nth-child(${i})`;
    // 主卡本身是粉底，左边条要用墨色才看得见
    const bar = prop(bodyOf(sel), 'border-left');
    if (i === '1') {
      assert.match(bar ?? '', /8px solid var\(--on-accent\)/, '主卡的左边条要用墨色：粉底上的粉条等于没有');
    } else {
      assert.match(bar ?? '', new RegExp(`8px solid var\\(${token}\\)`), `第 ${i} 张卡的左边条应该是 8px ${token}`);
    }
  }

  // hover 翻色：2/3/4 翻成自己的颜色，主卡反相压黑
  for (const i of [2, 3, 4]) {
    const body = bodyOf(`[data-theme="brutal"] .stats-row > .stat:nth-child(${i}):hover`);
    assert.equal(prop(body, 'background-color'), `var(${want[i]})`, `第 ${i} 张卡 hover 要整块翻成 ${want[i]}`);
  }
  const lead = bodyOf('[data-theme="brutal"] .stats-row > .stat:nth-child(1):hover');
  assert.equal(prop(lead, 'background-color'), 'var(--ink-1)', '主卡 hover 要压黑（它本来就是粉的，只能反相）');
  assert.equal(prop(lead, 'color'), 'var(--pink)', '主卡压黑后字要转粉');
  assert.match(prop(lead, 'box-shadow') ?? '', /var\(--pink\)/, '主卡压黑后阴影也换粉，不然黑影贴在黑卡上看不出');

  // 翻成实色底之后，灰字必须转墨色，否则浅灰压亮色直接糊
  const label = bodyOf('[data-theme="brutal"] .stats-row > .stat:hover .stat-label');
  assert.equal(prop(label, 'color'), 'var(--on-accent)', 'hover 翻色后标签字要转墨色');

  // 只作用于 brutal：其它主题各有各的悬停语言，不能被这批彩色串味
  // 先摘注释——注释里也写着选择器，会混进捕获组
  const cssNoComment = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const floodRules = [...cssNoComment.matchAll(/([^{}]*\.stats-row\s*>\s*\.stat:nth-child\(\d\)[^{}]*)\{([^}]*)\}/g)]
    .filter((m) => /background-color:\s*var\(--(lime|cyan|tangerine|ink-1)\)/.test(m[2]))
    .map((m) => m[1].trim());
  assert.ok(floodRules.length >= 4, `四色翻底规则只有 ${floodRules.length} 条，没写全`);
  for (const sel of floodRules) {
    assert.match(sel, /^\[data-theme="brutal"\]/, `四色翻底只能写在 [data-theme="brutal"] 下面，这条没有前缀: ${sel}`);
  }
});
