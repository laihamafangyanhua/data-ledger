// 数据卡片的指针坐标层（clay 环境柔光 / lines 准星 / neu 光源漂移共用）
//
// 只写两个 CSS 变量：--mx / --my，值是"指针在卡片内的像素坐标"（如 `137px`）。
// 为什么用 px 不用百分比：光斑半径是固定 px，坐标也用 px，光斑才是同一块大小；
// 而且伪元素里的 radial-gradient 和 translate 都能直接吃这个值。
//
// 三条硬约束：
//   1. 只在 clay / lines / neu 下启用，往 <html> 写 data-fx="on"，CSS 据此收放；
//      切到 brutal / pixel 立刻删掉属性，光效层彻底不参与渲染。
//   2. 减少动效时完全不挂监听，也不写 data-fx（装饰不是功能，说不要就不要）。
//   3. 事件委托 + rAF 合帧，不建常驻循环——pointermove 才计算，空闲零开销。
//
// 这个文件不画任何东西，也不碰业务数字。

const SELECTOR = '.stat, .panel, .pf-card';
const FX_THEMES = new Set(['clay', 'lines', 'neu']);

let installed = false;
let raf = 0;
let pending = null;
let activeEl = null;

function prefersReduced() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function themeNow() {
  return document.documentElement.getAttribute('data-theme') || 'brutal';
}

/** 主题决定光效层开不开；切换主题后由 MutationObserver / refreshDataFx 调用 */
export function syncDataFx() {
  if (prefersReduced() || !FX_THEMES.has(themeNow())) {
    delete document.documentElement.dataset.fx;
    return;
  }
  document.documentElement.dataset.fx = 'on';
}

function write(el, clientX, clientY) {
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return;
  el.style.setProperty('--mx', (clientX - r.left).toFixed(1) + 'px');
  el.style.setProperty('--my', (clientY - r.top).toFixed(1) + 'px');
}

function flush() {
  raf = 0;
  const p = pending;
  pending = null;
  if (p) write(p.el, p.x, p.y);
}

function schedule(el, x, y) {
  pending = { el, x, y };
  if (!raf) raf = requestAnimationFrame(flush);
}

function cardOf(node) {
  return node && node.closest ? node.closest(SELECTOR) : null;
}

export function installDataFx() {
  if (installed) return;
  installed = true;
  syncDataFx();

  // 减少动效：连监听都不挂，彻底零开销
  if (prefersReduced()) return;

  document.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType !== 'mouse') return;
      if (!document.documentElement.dataset.fx) return;
      activeEl = cardOf(e.target);
      if (!activeEl) return;
      schedule(activeEl, e.clientX, e.clientY);
    },
    { passive: true }
  );

  // 主题切换时重算门控（app.js 的 applyTheme 会改 data-theme）
  new MutationObserver(syncDataFx).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  // 页面隐藏时丢掉还没写的那一帧，回来不会闪一下旧坐标
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pending = null;
  });
}

/** 整页重绘后不用重绑（事件是委托的），只确认门控没被主题切换打乱 */
export function refreshDataFx() {
  syncDataFx();
}
