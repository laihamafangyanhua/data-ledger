// 量化线场 · 按钮上的小像素点动效
//
// 设计来源：风格参考/量化线场.md
//   · 只有四档尺寸，绝不连续渐变 —— 一旦变成渐变就失去机械感
//   · 缓慢、可复现的流动噪声（xorshift 固定 seed，动画里不调用 Math.random）
//   · 指针经过时给一次带衰减的弹簧位移，停住也会自己回到原位
//   · DPR 变了要重建像素缓冲；离屏 / 页面隐藏 / 减少动效时暂停
//
// 为什么只做按钮：
//   整页线场会抢数据的注意力。按钮是"手会去点"的地方，动效放这里刚好，
//   也符合参考里"一条路径，四档线宽"的克制感。
//
// 这个模块不依赖任何库，也不碰业务数字。

const CELL = 7;               // 点距（CSS px）
const SIZES = [1, 1.5, 2.25, 3];      // 四档点径，只有四档
const ALPHAS = [0.14, 0.24, 0.36, 0.5]; // 四档透明度，跟着点径走
const THRESHOLDS = [0.36, 0.5, 0.64];   // 亮度 → 四档
const MOTION_KEY = 'ledger.qfMotion';
const SELECTOR = '.btn.primary, .send, .pf-enter, .tab.on';

// ---------------------------------------------------------------- 噪声表
// 128×128 的随机格点，用 xorshift 固定 seed 生成一次，所有按钮共享。
// 每次取样做平滑双线性（t*t*(3-2t)），看起来像缓慢流动的云，不像电视雪花。
const N = 128;
const NOISE = new Float32Array(N * N);
(function seedNoise() {
  let s = 7319 >>> 0;
  for (let i = 0; i < NOISE.length; i++) {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17; s >>>= 0;
    s ^= s << 5; s >>>= 0;
    NOISE[i] = (s / 4294967295) * 2 - 1;
  }
})();

function noiseAt(x, y) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const x0 = ((xi % N) + N) % N;
  const y0 = ((yi % N) + N) % N;
  const x1 = (x0 + 1) % N;
  const y1 = (y0 + 1) % N;
  const a = NOISE[y0 * N + x0];
  const b = NOISE[y0 * N + x1];
  const c = NOISE[y1 * N + x0];
  const d = NOISE[y1 * N + x1];
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

// ---------------------------------------------------------------- 状态

const items = new Map(); // host → state
let raf = 0;
let lastTs = 0;
let motion = readMotion();
let installed = false;
let io = null;
let ro = null;

function readMotion() {
  let stored = null;
  try {
    stored = localStorage.getItem(MOTION_KEY);
  } catch {
    stored = null;
  }
  if (stored === '1') return true;
  if (stored === '0') return false;
  // 没存过：尊重系统的减少动效偏好，默认静止
  try {
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return true;
  }
}

function isLines() {
  return document.documentElement.dataset.theme === 'lines';
}

function parseColor(el) {
  const c = getComputedStyle(el).color || '';
  const m = /rgba?\(([^)]+)\)/.exec(c);
  if (!m) return '#202220';
  const [r, g, b] = m[1].split(',').map((x) => parseFloat(x));
  return `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`;
}

// ---------------------------------------------------------------- 尺寸 / DPR

function syncSize(st) {
  const rect = st.host.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (w === st.w && h === st.h && dpr === st.dpr) return false;

  st.w = w;
  st.h = h;
  st.dpr = dpr;
  st.canvas.width = Math.max(1, Math.round(w * dpr));
  st.canvas.height = Math.max(1, Math.round(h * dpr));
  st.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const cols = Math.max(1, Math.floor(w / CELL));
  const rows = Math.max(1, Math.floor(h / CELL));
  st.cols = cols;
  st.rows = rows;
  st.ox = new Float32Array(cols * rows);
  st.oy = new Float32Array(cols * rows);
  st.vx = new Float32Array(cols * rows);
  st.vy = new Float32Array(cols * rows);
  st.padX = (w - (cols - 1) * CELL) / 2;
  st.padY = (h - (rows - 1) * CELL) / 2;
  st.color = parseColor(st.host);
  return true;
}

// ---------------------------------------------------------------- 画一帧

function step(st, dt) {
  // 弹簧：刚度 145 / 阻尼 19（参考里的参数），子步长不超过 1/30 秒
  const k = 145;
  const damp = 19;
  const radius = Math.max(28, Math.min(st.w, st.h) * 0.8);
  let remain = Math.min(dt, 0.05);
  while (remain > 0) {
    const h = Math.min(remain, 1 / 30);
    // hover 时保留一点持续作用（呼吸基底），否则鼠标停住点阵就"死"了；
    // 脉冲仍按 exp 衰减，但下限是 hoverBase，离开后归零。
    st.pulse *= Math.exp(-h * 5.5);
    const hoverBase = st.hover ? 0.18 : 0;
    if (st.pulse < hoverBase) st.pulse = hoverBase;
    for (let row = 0; row < st.rows; row++) {
      for (let col = 0; col < st.cols; col++) {
        const i = row * st.cols + col;
        let tx = 0;
        let ty = 0;
        if (st.hasPointer) {
          const dx = st.padX + col * CELL - st.px;
          const dy = st.padY + row * CELL - st.py;
          const dist = Math.hypot(dx, dy) || 1;
          const infl = Math.max(0, 1 - dist / radius);
          const force = infl * infl * st.pulse * 14;
          tx = (dx / dist) * force;
          ty = (dy / dist) * force * 0.58; // 竖直方向压扁，像被手指按下去
        }
        const ax = -k * (st.ox[i] - tx) - damp * st.vx[i];
        const ay = -k * (st.oy[i] - ty) - damp * st.vy[i];
        st.vx[i] += ax * h;
        st.vy[i] += ay * h;
        st.ox[i] += st.vx[i] * h;
        st.oy[i] += st.vy[i] * h;
      }
    }
    remain -= h;
  }
}

function draw(st, now, animate) {
  const ctx = st.ctx;
  ctx.clearRect(0, 0, st.w, st.h);
  if (!st.color) st.color = parseColor(st.host);

  if (animate) step(st, lastTs ? Math.min((now - st.prevTs) / 1000, 0.05) : 0);
  st.prevTs = now;

  const t = animate ? (now - st.t0) / 1000 : 0;
  // hover 时整体提亮一档（不是连续渐变，只是把四档的分界整体右移一点），
  // 让按钮在指针下"活"起来，同时仍只有四档点径。
  const hoverLift = st.hover ? 0.08 : 0;
  ctx.fillStyle = st.color;
  for (let row = 0; row < st.rows; row++) {
    for (let col = 0; col < st.cols; col++) {
      // 亮度场：基础值 + 流动噪声 + 一点点斜向呼吸
      const n = noiseAt(col * 0.21 + st.seed, row * 0.26 - t * 0.16);
      let lum = 0.52 + hoverLift + 0.3 * n + 0.1 * Math.sin((col + row) * 0.35 + t * 0.6);
      lum = Math.max(0, Math.min(1, lum));
      const level = lum < THRESHOLDS[0] ? 0 : lum < THRESHOLDS[1] ? 1 : lum < THRESHOLDS[2] ? 2 : 3;
      const size = SIZES[level];
      const i = row * st.cols + col;
      // 半像素取整：既保留像素感，又让弹簧位移看得出来
      const x = Math.round((st.padX + col * CELL + st.ox[i] - size / 2) * 2) / 2;
      const y = Math.round((st.padY + row * CELL + st.oy[i] - size / 2) * 2) / 2;
      ctx.globalAlpha = ALPHAS[level];
      ctx.fillRect(x, y, size, size);
    }
  }
  ctx.globalAlpha = 1;
}

// ---------------------------------------------------------------- 主循环

function frame(now) {
  raf = 0;
  if (!isLines() || !motion || document.hidden) return;
  if (!lastTs) lastTs = now;
  let alive = false;
  for (const st of items.values()) {
    if (!st.visible) continue;
    alive = true;
    syncSize(st);
    draw(st, now, true);
  }
  lastTs = now;
  if (alive) raf = requestAnimationFrame(frame);
}

function startLoop() {
  if (raf || !items.size) return;
  lastTs = 0;
  for (const st of items.values()) st.prevTs = 0; // 暂停后恢复，别让第一帧吃到一个巨大的 dt
  raf = requestAnimationFrame(frame);
}

function stopLoop() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  lastTs = 0;
}

function drawStatic() {
  for (const st of items.values()) {
    syncSize(st);
    draw(st, performance.now(), false);
  }
}

// ---------------------------------------------------------------- 挂载 / 卸载

function createState(host) {
  const canvas = document.createElement('canvas');
  canvas.className = 'qf-dots';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  host.classList.add('qf-host');
  // 悬浮动效分两类：pf-enter 自带 translateY(-50%) 定位，不能覆盖掉，
  // 其余按钮用统一的上浮 3px + 底板下移 3px（净 6px 视差，无 blur / 大阴影）。
  host.classList.add(host.classList.contains('pf-enter') ? 'qf-anchor' : 'qf-lift');
  host.appendChild(canvas);

  const st = {
    host,
    canvas,
    ctx,
    w: 0,
    h: 0,
    dpr: 0,
    cols: 0,
    rows: 0,
    padX: 0,
    padY: 0,
    ox: null,
    oy: null,
    vx: null,
    vy: null,
    pulse: 0,
    hover: false,
    px: 0,
    py: 0,
    hasPointer: false,
    lastX: 0,
    lastY: 0,
    seed: (items.size * 17 + 3) % 97,
    t0: performance.now(),
    prevTs: 0,
    visible: true,
    color: '',
  };

  const local = (e) => {
    const r = host.getBoundingClientRect();
    st.px = e.clientX - r.left;
    st.py = e.clientY - r.top;
  };
  st.onEnter = (e) => {
    local(e);
    st.hover = true;
    st.hasPointer = true;
    st.pulse = 1;
    st.lastX = e.clientX;
    st.lastY = e.clientY;
  };
  st.onMove = (e) => {
    local(e);
    const moved = Math.hypot(e.clientX - st.lastX, e.clientY - st.lastY);
    if (moved > 1.5) st.pulse = 1;
    st.lastX = e.clientX;
    st.lastY = e.clientY;
    st.hasPointer = true;
    st.hover = true;
  };
  st.onLeave = () => {
    st.hasPointer = false;
    st.hover = false;
    st.pulse = 0;
  };
  st.onDown = (e) => {
    local(e);
    st.hasPointer = true;
    st.hover = true;
    st.pulse = 1.6; // 按下比悬停更强：一次明显的波纹扩散
  };
  host.addEventListener('pointerenter', st.onEnter);
  host.addEventListener('pointermove', st.onMove);
  host.addEventListener('pointerleave', st.onLeave);
  host.addEventListener('pointerdown', st.onDown);

  if (io) io.observe(host);
  if (ro) ro.observe(host);
  syncSize(st);
  return st;
}

function destroyState(st) {
  st.host.classList.remove('qf-host');
  st.canvas.remove();
  st.host.removeEventListener('pointerenter', st.onEnter);
  st.host.removeEventListener('pointermove', st.onMove);
  st.host.removeEventListener('pointerleave', st.onLeave);
  st.host.removeEventListener('pointerdown', st.onDown);
  if (io) io.unobserve(st.host);
  if (ro) ro.unobserve(st.host);
}

function clearAll() {
  for (const st of items.values()) destroyState(st);
  items.clear();
  stopLoop();
}

// ---------------------------------------------------------------- 动效开关

// 开关放在「主题」菜单里（只在 lines 主题出现），由 app.js 渲染。
// 这里只负责把 aria 状态和文案对齐，不自己造悬浮按钮 —— 悬浮按钮会挡住内容。
function syncToggle() {
  const btn = document.getElementById('btn-qf-motion');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(motion));
  btn.setAttribute('aria-checked', String(motion));
  const text = btn.querySelector('.qf-motion-text');
  if (text) text.textContent = motion ? '开' : '关';
}

function setMotion(v) {
  motion = !!v;
  try {
    localStorage.setItem(MOTION_KEY, motion ? '1' : '0');
  } catch {
    /* 存不了就算了 */
  }
  syncToggle();
  if (motion) startLoop();
  else {
    stopLoop();
    drawStatic();
  }
}

// ---------------------------------------------------------------- 对外

/** 重新扫描页面上的按钮。每次整页重绘后调用一次。 */
export function refreshLineField() {
  if (!installed) return;
  if (!isLines()) {
    clearAll();
    return;
  }
  syncToggle();
  const hosts = [...document.querySelectorAll(SELECTOR)];  // 已经被移除的按钮，清掉状态
  for (const [host, st] of items) {
    if (!host.isConnected || !hosts.includes(host)) {
      destroyState(st);
      items.delete(host);
    }
  }
  for (const host of hosts) {
    if (items.has(host)) continue;
    const st = createState(host);
    if (st) items.set(host, st);
  }
  if (motion) startLoop();
  else drawStatic();
}

/** 初始化：只在 lines 主题下工作，切走就全拆掉。 */
export function installLineField() {
  if (installed) return { refresh: refreshLineField, setMotion, getMotion: () => motion };
  installed = true;

  if (typeof IntersectionObserver !== 'undefined') {
    io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const st = items.get(e.target);
        if (st) {
          st.visible = e.isIntersecting;
          if (e.isIntersecting) st.prevTs = 0;
        }
      }
      if (motion) startLoop();
    }, { threshold: 0.05 });
  }
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      for (const st of items.values()) syncSize(st);
      if (!motion) drawStatic();
    });
  }

  // 切主题 / 页面隐藏 / 系统动效偏好变化，都要重新判断
  new MutationObserver(() => refreshLineField()).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopLoop();
    } else if (motion) {
      lastTs = 0;
      startLoop();
    }
  });
  try {
    window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', (e) => {
      // 用户没手动设过时，跟着系统走
      let stored = null;
      try {
        stored = localStorage.getItem(MOTION_KEY);
      } catch {
        stored = null;
      }
      if (stored == null) setMotion(!e.matches);
    });
  } catch {
    /* 老浏览器没有 addEventListener */
  }

  refreshLineField();
  return { refresh: refreshLineField, setMotion, getMotion: () => motion };
}
