// 前端：只负责画，不做任何计算
// 所有数字、百分比、增量都已在后端算好，这里只做字符串拼接和 DOM 操作。
// 这是硬约束：如果哪天发现前端在做加减乘除，就是 bug。
//
// ============================================================================
// 布局（V6：五主题 —— 新野兽派 / 像素动漫风 / 粘土拟态 / 量化线场 / 新拟物派，顶栏一键切）
// ============================================================================
//
//   ┌──────────────────────────────────────────────────────────────────┐
//   │ 顶栏：logo · 数据截止 · 采集状态灯 · 立即采集 · 主题 · 设置      │
//   ├──────────────────────────────────────────────────────────────────┤
//   │ 平台标签：[总览] [抖音] [小红书] [公众号] [视频号]               │
//   ├───────────────────────────────────────────────┬──────────────────┤
//   │ 日期条：[▦ 11/02 - 12/01 近30天 ▾]   [导出 ▾]  │ 对话面板         │
//   │ 账号栏：全部(2) 主号 小号 ＋添加账号            │  · 三态：       │
//   │ 内容区（整页只显示当前标签的那一个平台）       │    收起/侧栏/放大│
//   │                                                │  · 模型/思考强度  │
//   │                                                │  · 消息流        │
//   └───────────────────────────────────────────────┴──────────────────┘
//
// 三个跨页面的状态：
//   RANGE   日期区间 { from, to, preset, days }   —— 所有读接口都带 from/to
//   ACCOUNT 单平台页里选中的账号 id（null = 全部合并）
//   CHAT_MODE 对话面板：'docked' 侧栏 | 'wide' 放大 | 'hidden' 收起
//
// 模块分工：
//   app.js          主壳：路由、加载、状态、事件
//   views.mjs       纯渲染函数：总览页、平台页、设置页、日期条、账号栏
//   datepicker.mjs  日期区间选择器（纯函数 + 组件）
//   chat.mjs        对话面板：SSE 读取、消息渲染、模型选择
//   viz.mjs         图表原语
//   panels.mjs      平台卡（总览页用）

import { installTooltip, F } from './viz.mjs';
import { overviewPage, platformPage, settingsPage, BRAND_ID, defaultRange } from './views.mjs';
import { createRangePicker, toDateStr, rangeDays, presets, matchPreset, fmtRange } from './datepicker.mjs';
import { createChat } from './chat.mjs';
import { colorOf, nameOf, timeText, reasonText, niceMax } from './shared.mjs';
import { installLineField } from './linefield.mjs';
import { installDataFx } from './datafx.mjs';

const { esc } = F;

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

// 量化线场：按钮上的小像素点。只在 lines 主题下工作，切走自动拆掉。
// 整页重绘会重建按钮，所以 render() 末尾要 refresh 一次。
const lineField = installLineField();

// 数据卡片的指针感知：只往卡片上写 --mx/--my，再由 <html data-fx="on"> 决定
// 光效层开不开（clay 环境柔光 / lines 准星 / neu 光源漂移）。事件是委托到
// document 的，重绘不用重绑；brutal 与 pixel 不挂这一层，纯 CSS 悬停就够。
installDataFx();

// ---------------------------------------------------------------- 状态

let O = null; // /api/overview
let T = null; // /api/trend
let P = null; // /api/top-posts
let META = []; // /api/platforms
let AN = null; // /api/analysis
let PB = null; // /api/platform-breakdown
let SETTINGS = null;
let BACKUPS = null;
let STATUS_CACHE = null;
let STATUS_ERROR = false;

const TODAY = toDateStr(new Date());
let TAB = 'overview'; // 当前标签：'overview' | 平台 id
let SHOW_SETTINGS = false;
let COLLECTING = null; // { running, text }
let ACCOUNT = null; // 单平台页选中的账号；null = 全部
// CHAT_MODE / RANGE 在下面的持久化函数定义之后再初始化（函数里引用的变量必须已过暂时性死区）
let CHAT_MODE = 'docked'; // 'docked' | 'wide' | 'hidden'
let RANGE = null; // { from, to, preset, days }
let AI_INSIGHT = null; // { loading, text, warning, context, usage, error } —— 一次性 AI 解读结果

/** 切标签的同时把平台写进 URL hash —— 刷新页面能留在当前平台，也方便外部直接跳转 */
function setTab(tab) {
  TAB = tab;
  ACCOUNT = null; // 账号是按平台的，换平台就回到"全部"
  syncHash();
}

/** 启动时从 URL 恢复标签（#wechat / #douyin ... / #settings），非法值自动退回总览 */
function tabFromHash() {
  const h = (location.hash || '').replace(/^#/, '');
  if (!h) return 'overview';
  return tabPlatforms().includes(h) ? h : 'overview';
}

/** 设置页开关也走 hash，刷新能留在设置页，外部也能直接跳进来 */
function settingsFromHash() {
  return (location.hash || '').replace(/^#/, '') === 'settings';
}

/** 统一写 hash：设置页 > 平台页 > 总览（空） */
function syncHash() {
  const h = SHOW_SETTINGS ? '#settings' : TAB === 'overview' ? '' : `#${TAB}`;
  if (h) {
    if (location.hash !== h) location.hash = h;
  } else if (location.hash) {
    history.replaceState(null, '', location.pathname + location.search);
  }
}
let LOAD_ERROR = null;

/**
 * 五主题：brutal 新野兽派（默认）/ pixel 像素动漫风 / clay 粘土拟态 / lines 量化线场 / neu 新拟物派。
 * 存 localStorage（ledger.theme）；URL 上的 ?theme= 只对本次打开生效，不写进去。
 * 主题名 → 中文显示名；meta color-scheme 决定浏览器把原生控件（下拉框、滚动条）画成深还是浅。
 */
const THEME_KEY = 'ledger.theme';
const THEMES = ['brutal', 'pixel', 'clay', 'lines', 'neu'];
const THEME_NAME = { brutal: '新野兽派', pixel: '像素动漫风', clay: '粘土软糖', lines: '量化线场', neu: '新拟物派' };
const THEME_HINT = {
  brutal: '奶油纸底 · 黑框硬阴影',
  pixel: 'GBA 夜紫 · 等宽字 · 零圆角',
  clay: '粉彩 · 大圆角 · 软乎乎',
  lines: '纸白 · 衬线标题 · 四档细线',
  neu: '同色基底 · 双向柔影 · 按压凹陷',
};
const THEME_COLOR_SCHEME = { brutal: 'light', pixel: 'dark', clay: 'light', lines: 'light', neu: 'light' };
/** URL 上的 ?theme=brutal|pixel|clay|lines|neu 只对本次打开生效，不写进 localStorage */
let THEME_FROM_URL = false;
function readTheme() {
  try {
    const q = new URLSearchParams(location.search).get('theme');
    if (THEMES.includes(q)) {
      THEME_FROM_URL = true;
      return q;
    }
    const v = localStorage.getItem(THEME_KEY);
    return THEMES.includes(v) ? v : 'brutal';
  } catch {
    return 'brutal';
  }
}
/**
 * 切主题：先给 <html> 挂 theme-switching（CSS 里让所有颜色 / 边框 / 阴影 / 圆角做 350ms 过渡），
 * 再换 data-theme，420ms 后摘掉，避免平时每次 hover 都背上这层 !important 过渡。
 */
let themeSwitchTimer = 0;
function applyTheme(t) {
  if (!THEMES.includes(t)) t = 'brutal';
  const root = document.documentElement;
  root.classList.add('theme-switching');
  clearTimeout(themeSwitchTimer);
  themeSwitchTimer = setTimeout(() => root.classList.remove('theme-switching'), 420);
  root.dataset.theme = t;
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.content = THEME_COLOR_SCHEME[t];
  if (THEME_FROM_URL) return;
  try {
    localStorage.setItem(THEME_KEY, t);
  } catch {
    /* 存不了就算了 */
  }
}
let THEME = readTheme();
/** 主题小菜单开着没（顶栏每次重绘都要记得这个状态） */
let THEME_MENU_OPEN = false;

// ---------------------------------------------------------------- 持久化的区间 / 对话态

const RANGE_KEY = 'ledger-range';
/**
 * 上次选的区间。滚动预设（近 7/30/90 天）按"今天"重新算，
 * 不然隔天打开还停在昨天的那段；自定义区间原样恢复。
 */
function readRange() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(RANGE_KEY) || 'null');
  } catch {
    saved = null;
  }
  const presetId = saved?.preset;
  if (presetId && presetId !== 'custom') {
    const p = presets(TODAY).find((x) => x.id === presetId);
    if (p) return { from: p.from, to: p.to, preset: p.id, days: rangeDays(p.from, p.to) };
  }
  if (saved?.from && saved?.to && saved.from <= saved.to && saved.to <= TODAY) {
    return { from: saved.from, to: saved.to, preset: matchPreset(saved.from, saved.to, TODAY), days: rangeDays(saved.from, saved.to) };
  }
  return defaultRange(TODAY);
}
function saveRange(r) {
  try {
    localStorage.setItem(RANGE_KEY, JSON.stringify({ from: r.from, to: r.to, preset: r.preset }));
  } catch {
    /* 忽略 */
  }
}

const CHAT_KEY = 'ledger-chat-mode';
/** URL 上的 ?chat=docked|wide|hidden 只对本次打开生效，不写进 localStorage */
let CHAT_FROM_URL = false;
function readChatMode() {
  try {
    const q = new URLSearchParams(location.search).get('chat');
    if (q === 'wide' || q === 'hidden' || q === 'docked') {
      CHAT_FROM_URL = true;
      return q;
    }
    const v = localStorage.getItem(CHAT_KEY);
    return v === 'wide' || v === 'hidden' || v === 'docked' ? v : 'docked';
  } catch {
    return 'docked';
  }
}
function saveChatMode(m) {
  if (CHAT_FROM_URL) return;
  try {
    localStorage.setItem(CHAT_KEY, m);
  } catch {
    /* 忽略 */
  }
}

// 两个持久化状态在这里才真正读出来（上面只是声明）
CHAT_MODE = readChatMode();
RANGE = readRange();

/** 所有读接口统一的查询串：from/to 必带，单平台页选中账号时带 account */
function rangeQuery(extra = {}) {
  const sp = new URLSearchParams();
  sp.set('from', RANGE.from);
  sp.set('to', RANGE.to);
  if (TAB !== 'overview' && ACCOUNT) sp.set('account', ACCOUNT);
  for (const [k, v] of Object.entries(extra)) if (v != null && v !== '') sp.set(k, v);
  return sp.toString();
}

// ---------------------------------------------------------------- 应用壳

/** 哪些平台显示为标签：启用的 + 库里出现过的 */
function tabPlatforms() {
  const ids = new Set();
  for (const m of META) ids.add(m.id);
  for (const p of O?.platforms || []) ids.add(p.platform);
  for (const m of O?.missing || []) ids.add(m.platform);
  // 按声明顺序排，没在声明里的排最后
  const order = META.map((m) => m.id);
  return [...ids].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
  });
}

function renderTabs() {
  const list = tabPlatforms();
  const stateOf = (id) => {
    const p = O?.platforms.find((x) => x.platform === id);
    const m = O?.missing.find((x) => x.platform === id);
    if (p?.lastError || m?.lastError) return 'bad';
    if (p?.lastSyncAt) return 'ok';
    return 'warn';
  };
  // 每个平台有几个账号（标签上标出来，一眼知道哪里有多个号）
  const acctCount = (id) => (PB?.blocks?.find((b) => b.platform === id)?.accounts || []).length;
  const tabs = [
    `<button class="tab ${TAB === 'overview' ? 'on' : ''}" data-tab="overview" role="tab" aria-selected="${TAB === 'overview'}" style="--pc:var(--pink)">
       <span class="tab-name">总览</span>
     </button>`,
    ...list.map((id) => {
      const st = stateOf(id);
      const n = acctCount(id);
      return `<button class="tab ${TAB === id ? 'on' : ''}" data-tab="${esc(id)}" role="tab" aria-selected="${TAB === id}" style="--pc:${colorOf(id)}">
        <i class="tab-dot ${st}"></i>
        <span class="tab-name">${esc(nameOf(id))}</span>
        ${n > 1 ? `<span class="tab-badge" title="${n} 个账号">${n}</span>` : ''}
      </button>`;
    }),
  ].join('');
  return `<nav class="tabs" role="tablist" aria-label="平台">${tabs}</nav>`;
}

function renderTop() {
  const until = timeText(O.dataUntil);
  const okCount = O.coverage?.withData ?? (O.platforms || []).filter((p) => p.lastSyncAt).length;
  const total = O.coverage?.total ?? ((O.platforms || []).length + (O.missing || []).length);
  const busy = COLLECTING?.running;

  const themeLabel = THEME_NAME[THEME] || THEME_NAME.brutal;
  const swatch = (id) =>
    `<span class="theme-swatch ${id}" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>`;
  const themeMenu = `<div class="theme-wrap">
    <button class="btn" id="btn-theme" title="换一套外观（五选一）" aria-label="切换主题，当前是${themeLabel}" aria-haspopup="menu" aria-expanded="${THEME_MENU_OPEN}">
      主题 · ${themeLabel} <span aria-hidden="true">${THEME_MENU_OPEN ? '▴' : '▾'}</span>
    </button>
    <div class="theme-menu ${THEME_MENU_OPEN ? 'open' : ''}" id="theme-menu" role="menu" aria-label="选择主题">
      <div class="theme-menu-title">换个外观</div>
      ${THEMES.map(
        (id) => `<button class="theme-opt" role="menuitemradio" data-theme-opt="${id}" aria-pressed="${id === THEME}">
          ${swatch(id)}
          <span>${THEME_NAME[id]}<small>${THEME_HINT[id]}</small></span>
        </button>`,
      ).join('')}
      ${
        THEME === 'lines'
          ? `<div class="theme-menu-foot">
              <button class="theme-opt qf-motion-opt" id="btn-qf-motion" role="menuitemcheckbox" aria-checked="${lineField.getMotion()}" aria-pressed="${lineField.getMotion()}" title="按钮上的小像素点是否流动">
                <span class="qf-motion-dot" aria-hidden="true"></span>
                <span>线场动效<small class="qf-motion-text">${lineField.getMotion() ? '开' : '关'}</small></span>
              </button>
            </div>`
          : ''
      }
    </div>
  </div>`;

  return `<header class="top">
    <div class="brand" title="数据账房 · by ${esc(BRAND_ID)}">
      <img class="brand-logo" src="/ui/assets/logo.jpg" alt="${esc(BRAND_ID)}" width="36" height="36">
      <span class="brand-name">数据账房</span>
      <span class="brand-by">by ${esc(BRAND_ID)}</span>
    </div>
    <div class="stamp" title="最近一次采集成功的时间">
      <i class="live-dot ${O.dataUntil ? 'on' : ''}"></i>
      数据截止 <b>${until}</b>
    </div>
    <div class="top-spacer"></div>
    ${LOAD_ERROR || STATUS_ERROR ? `<div class="pill warn" title="自动刷新没连上本地服务，界面显示的还是上次成功加载的数据">数据可能过期</div>` : ''}
    ${busy ? `<div class="collect-live"><span class="spinner"></span>${esc(COLLECTING.text || '采集中…')}</div>` : ''}
    <div class="stamp muted" title="今天有数据的账号 / 全部已启用账号">${okCount}/${total} 账号有数据</div>
    <button class="btn primary" id="btn-collect" ${busy ? 'disabled' : ''}>${busy ? '采集中…' : '立即采集'}</button>
    ${themeMenu}
    <button class="btn" id="btn-settings" title="采集时间、大模型、备份、诊断">设置</button>
  </header>`;
}

/** 开 / 关顶栏的主题小菜单（直接改 DOM，不走整页重绘） */
function setThemeMenu(open) {
  THEME_MENU_OPEN = open;
  $('#theme-menu')?.classList.toggle('open', open);
  $('#btn-theme')?.setAttribute('aria-expanded', String(open));
  syncThemeControls();
}
/** 主题按钮上的名字 + 菜单里哪一项打着勾，跟当前 THEME 对齐 */
function syncThemeControls() {
  const name = THEME_NAME[THEME] || THEME_NAME.brutal;
  const btn = $('#btn-theme');
  if (btn) {
    btn.innerHTML = `主题 · ${name} <span aria-hidden="true">${THEME_MENU_OPEN ? '▴' : '▾'}</span>`;
    btn.setAttribute('aria-label', `切换主题，当前是${name}`);
  }
  $$('[data-theme-opt]').forEach((el) => el.setAttribute('aria-pressed', String(el.dataset.themeOpt === THEME)));
}

/** 登录会话提示条：打开登录窗口后显示，自动检测成功后消失 */
function renderLoginBanner() {
  const L = STATUS_CACHE?.login;
  if (!L || !L.platform) return '';
  const who = `${nameOf(L.platform)}${L.label ? ` · ${esc(L.label)}` : L.accountId && L.accountId !== 'default' ? ` · ${esc(L.accountId)}` : ''}`;
  if (L.status === 'pending') {
    const waited = L.startedAt ? Math.max(0, Math.round((Date.now() - L.startedAt) / 1000)) : 0;
    const mm = String(Math.floor(waited / 60)).padStart(1, '0');
    const ss = String(waited % 60).padStart(2, '0');
    return `<div class="banner info login-banner">
      <span class="spinner"></span>
      <div class="banner-main">
        <b>${who} 的登录窗口已在 Chrome 里打开</b>
        <span class="muted">去任务栏找到 Chrome 扫码，<b>扫完在手机上点一下「确认」</b>。登录页自己跳进后台后会自动关窗、自动开始采集，不用回到这里点任何按钮。<b>窗口别关</b>，关了这次登录就作废了。</span>
      </div>
      <span class="muted login-wait" title="已等待时间">${mm}:${ss}</span>
      <button class="btn sm" id="btn-login-cancel">取消</button>
    </div>`;
  }
  if (L.status === 'success') {
    return `<div class="banner good login-banner">
      <div class="banner-main"><b>${who} 已登录</b><span class="muted">窗口已自动关闭。</span></div>
      <button class="btn sm" id="btn-login-dismiss">知道了</button>
    </div>`;
  }
  if (L.status === 'failed') {
    return `<div class="banner bad login-banner">
      <div class="banner-main"><b>${who} 登录没完成</b><span class="muted">${esc(L.error || '')}</span></div>
      <button class="btn sm" id="btn-login-dismiss">关闭</button>
    </div>`;
  }
  return '';
}

function render() {
  if (!O) return;
  const app = $('#app');
  // 旧 DOM 要整体重建，先把挂在 document 上的日期面板监听器收掉（否则每次重绘都漏一组）
  if (dp) {
    dp.close();
    dp = null;
  }

  // 设置页是独立整页：不露数据页，也不挂对话栏（对话栏会把设置挤窄）
  if (SHOW_SETTINGS) {
    app.innerHTML = `
      ${renderTop()}
      ${renderTabs()}
      <div class="settings-shell">${settingsPage({ SETTINGS, BACKUPS, STATUS: STATUS_CACHE })}</div>
    `;
    bindShell();
    lineField.refresh();
    return;
  }

  const pageArgs = { O, T, P, AN, PB, META, RANGE, today: TODAY, aiState: AI_INSIGHT };
  const body =
    TAB === 'overview'
      ? overviewPage(pageArgs)
      : platformPage({ ...pageArgs, id: TAB, ACCOUNT });

  const withChat = CHAT_MODE !== 'hidden';
  app.innerHTML = `
    ${renderTop()}
    ${renderTabs()}
    ${renderLoginBanner()}
    <div class="shell ${withChat ? CHAT_MODE : 'nochat'}">
      <main class="content" id="content">${body}</main>
      ${withChat ? `<aside class="chat" id="chat"></aside>` : ''}
    </div>
    ${withChat ? '' : `<button class="chat-fab" id="chat-open" title="打开分析助手" aria-label="打开分析助手"><img src="/ui/assets/logo.jpg" alt="" width="22" height="22"></button>`}
    <footer class="foot-stamp">数据账房 · <b>${esc(BRAND_ID)}</b> · 本机单机版，数据不出这台电脑</footer>
  `;

  // 趋势图需要容器宽度，必须在 DOM 插入后画
  if (TAB === 'overview') drawOverviewCharts();
  bindShell();
  mountDatePicker();
  if (withChat) chat.mount($('#chat'));
  lineField.refresh();
}

/** 浮层开着的时候不要整页重绘，否则日期面板 / 导出菜单会被关掉 */
function popoverOpen() {
  return !!document.querySelector('.dp-pop, .exp-menu:not([hidden]), .nb-modal');
}

/** 正在对话输入框里打字（或有没发出去的草稿）时不自动刷新，避免打断输入 */
function chatTyping() {
  const ta = document.querySelector('#chat-text');
  return !!ta && (document.activeElement === ta || !!ta.value);
}

// ---------------------------------------------------------------- 日期选择器 / 导出

let dp = null;
function mountDatePicker() {
  const slot = $('#dp-slot');
  if (!slot) return;
  dp = createRangePicker({
    from: RANGE.from,
    to: RANGE.to,
    today: TODAY,
    platform: TAB === 'overview' ? null : TAB,
    account: ACCOUNT,
    onChange: async ({ from, to, preset }) => {
      RANGE = { from, to, preset, days: rangeDays(from, to) };
      saveRange(RANGE);
      AI_INSIGHT = null; // 区间变了，旧的 AI 解读不再对应当前数据
      await load();
    },
  });
  slot.appendChild(dp.el);

  // 导出菜单
  const menu = $('#exp-menu');
  const btn = $('#btn-export');
  const closeMenu = () => {
    if (menu) menu.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutsideMenu, true);
  };
  const onOutsideMenu = (e) => {
    if (!$('#exp-root')?.contains(e.target)) closeMenu();
  };
  btn?.addEventListener('click', () => {
    const open = menu.hidden;
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) document.addEventListener('mousedown', onOutsideMenu, true);
    else document.removeEventListener('mousedown', onOutsideMenu, true);
  });
  // 点了菜单项后收起（下载照常进行）。链接的 href 在 views.rangeBar 里按当前区间拼好。
  menu?.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => closeMenu()));
}

// ---------------------------------------------------------------- 事件

function bindShell() {
  $('#btn-collect')?.addEventListener('click', (e) => runCollect(null, e.currentTarget));
  $('#btn-ai-insight')?.addEventListener('click', runAiInsight);
  $('#btn-settings')?.addEventListener('click', async () => {
    SHOW_SETTINGS = !SHOW_SETTINGS;
    if (SHOW_SETTINGS) await loadSettings();
    syncHash();
    render();
  });
  // 主题：按钮只负责开 / 关小菜单；选了哪一项就整站换肤（CSS 过渡 350ms，不整页重绘，动画才连得上）
  $('#btn-theme')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setThemeMenu(!THEME_MENU_OPEN);
  });
  $$('[data-theme-opt]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = el.dataset.themeOpt;
      if (THEMES.includes(id) && id !== THEME) {
        THEME = id;
        applyTheme(id);
      }
      setThemeMenu(false);
    });
  });
  // 量化线场：按钮像素点的动效开关（键盘可用，aria-pressed 由 linefield 同步）
  $('#btn-qf-motion')?.addEventListener('click', (e) => {
    e.stopPropagation();
    lineField.setMotion(!lineField.getMotion());
    setThemeMenu(true);
  });
  $$('[data-tab]').forEach((el) => {
    el.addEventListener('click', async () => {
      const next = el.dataset.tab;
      if (next === TAB && !SHOW_SETTINGS) return;
      SHOW_SETTINGS = false;
      setTab(next);
      await load();
    });
  });
  $('#chat-open')?.addEventListener('click', () => {
    CHAT_MODE = 'docked';
    saveChatMode(CHAT_MODE);
    render();
  });
  $('#btn-login-cancel')?.addEventListener('click', async () => {
    await fetch('/api/login/cancel', { method: 'POST' }).catch(() => {});
    await pollStatus();
    render();
  });
  $('#btn-login-dismiss')?.addEventListener('click', async () => {
    await fetch('/api/login/dismiss', { method: 'POST' }).catch(() => {});
    await pollStatus();
    render();
  });
  bindContent();
}

/** 内容区里的交互（由 views 决定有哪些按钮） */
function bindContent() {
  $$('[data-only]').forEach((el) => {
    el.addEventListener('click', () => {
      const acct = el.dataset.account || ACCOUNT;
      runCollect([el.dataset.only], el.currentTarget, acct ? [acct] : null);
    });
  });
  $$('[data-login]').forEach((el) => {
    el.addEventListener('click', () => startLogin(el.dataset.login, el.dataset.account || ACCOUNT, el));
  });
  $$('[data-goto]').forEach((el) => {
    el.addEventListener('click', async () => {
      SHOW_SETTINGS = false;
      setTab(el.dataset.goto);
      await load();
    });
  });
  bindAccounts();
  bindSettings();
}

// ---------------------------------------------------------------- 账号栏

function bindAccounts() {
  $$('[data-acct]').forEach((el) => {
    el.addEventListener('click', async () => {
      const v = el.dataset.acct || null;
      if (v === ACCOUNT) return;
      ACCOUNT = v;
      await load();
    });
  });
  $$('[data-acct-add]').forEach((el) =>
    el.addEventListener('click', async () => {
      const platform = el.dataset.acctAdd;
      const label = await askText({ title: `给${nameOf(platform)}的新账号起个名`, placeholder: '比如：小号 / 公众号B' });
      if (!label) return;
      const r = await fetch('/api/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ platform, label }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return toast(j.error || '添加失败');
      toast(`已添加「${j.label || label}」，接下来去登录`);
      ACCOUNT = j.accountId;
      await load();
    })
  );
  $$('[data-acct-rename]').forEach((el) =>
    el.addEventListener('click', async () => {
      const platform = el.dataset.acctRename;
      const accountId = el.dataset.account;
      const label = await askText({ title: '改成什么名字', value: el.closest('.acct-bar')?.querySelector(`[data-acct="${accountId}"]`)?.textContent?.trim() || '' });
      if (!label) return;
      const r = await fetch('/api/accounts/rename', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ platform, accountId, label }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return toast(j.error || '改名失败');
      await load();
    })
  );
  $$('[data-acct-toggle]').forEach((el) =>
    el.addEventListener('click', async () => {
      const r = await fetch('/api/accounts/toggle', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          platform: el.dataset.acctToggle,
          accountId: el.dataset.account,
          enabled: el.dataset.enabled === '1',
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return toast(j.error || '操作失败');
      await load();
    })
  );
  $$('[data-acct-del]').forEach((el) =>
    el.addEventListener('click', async () => {
      const platform = el.dataset.acctDel;
      const accountId = el.dataset.account;
      const name = el.closest('.acct-bar')?.querySelector(`[data-acct="${accountId}"]`)?.textContent?.trim() || accountId;
      const ok = await askConfirm({
        title: `删除「${name}」？`,
        text:
          '这个账号在这台电脑上的全部作品、每日汇总、粉丝记录都会一起删掉，而且删了就恢复不了。\n\n只是暂时不想采它的话，用「停用」就行，数据会留着。',
        okText: '删除',
        danger: true,
      });
      if (!ok) return;
      const r = await fetch('/api/accounts/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ platform, accountId, confirm: true }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return toastError(j.error || '删除失败');
      if (ACCOUNT === accountId) ACCOUNT = null;
      toast(`已删除「${name}」`);
      await load();
    })
  );
}

/**
 * 自己写的输入框。Electron 里 window.prompt() 是不支持的（会直接报错），
 * 所以加账号 / 改名这种"要用户打一个字"的场景必须自己画。
 * @returns {Promise<string|null>} 确定 → 文本；取消 / Esc → null
 */
function askText({ title, placeholder = '', value = '', okText = '确定' }) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'nb-modal';
    ov.innerHTML = `<div class="nb-dialog" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="nb-dialog-title">${esc(title)}</div>
      <input class="nb-input" type="text" maxlength="24" placeholder="${esc(placeholder)}" value="${esc(value)}" autocomplete="off">
      <div class="nb-dialog-hint muted small">名字只是给自己看的，随便起；同一个平台里不能重名。</div>
      <div class="nb-dialog-btns">
        <button class="btn" type="button" data-x>取消</button>
        <button class="btn primary" type="button" data-ok>${esc(okText)}</button>
      </div>
    </div>`;
    document.body.appendChild(ov);
    const input = ov.querySelector('input');
    const close = (v) => {
      ov.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(null);
    };
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('mousedown', (e) => {
      if (e.target === ov) close(null);
    });
    ov.querySelector('[data-x]').addEventListener('click', () => close(null));
    const submit = () => {
      const v = input.value.trim();
      if (!v) {
        input.classList.add('bad');
        input.focus();
        return;
      }
      close(v);
    };
    ov.querySelector('[data-ok]').addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) submit();
    });
    setTimeout(() => {
      input.focus();
      input.select();
    }, 0);
  });
}

/**
 * 自己写的确认框（替代 window.confirm）。
 * Electron 里原生 confirm 的标题是英文包名，样式也和界面不搭。
 * @returns {Promise<boolean>}
 */
function askConfirm({ title, text = '', okText = '确定', cancelText = '取消', danger = false }) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'nb-modal';
    ov.innerHTML = `<div class="nb-dialog" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="nb-dialog-title">${esc(title)}</div>
      <div class="nb-dialog-text">${esc(text).replace(/\n/g, '<br>')}</div>
      <div class="nb-dialog-btns">
        <button class="btn" type="button" data-x>${esc(cancelText)}</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" type="button" data-ok>${esc(okText)}</button>
      </div>
    </div>`;
    document.body.appendChild(ov);
    const close = (v) => {
      ov.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(false);
      if (e.key === 'Enter' && !e.isComposing) close(true);
    };
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('mousedown', (e) => {
      if (e.target === ov) close(false);
    });
    ov.querySelector('[data-x]').addEventListener('click', () => close(false));
    ov.querySelector('[data-ok]').addEventListener('click', () => close(true));
    setTimeout(() => ov.querySelector('[data-ok]')?.focus(), 0);
  });
}

async function startLogin(platform, accountId, btn) {
  if (btn) {
    btn.disabled = true;
    btn.textContent = '打开中…';
  }
  try {
    // 45 秒兜底：后端自己有 30 秒超时，这里只防网络层挂住。
    // 以前没有超时，请求一挂按钮就永远停在"打开中…"。
    const r = await fetch('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform, accountId: accountId || 'default' }),
      signal: AbortSignal.timeout(45000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      toastError(j.error || '打开失败');
      if (btn) {
        btn.disabled = false;
        btn.textContent = '去登录';
      }
      await pollStatus().catch(() => {});
      render();
      return;
    }
    await pollStatus();
    render();
    // 开始轮询登录会话，直到成功/失败/取消
    pollLoginLoop();
  } catch (e) {
    const msg =
      e?.name === 'TimeoutError' ? '打开登录窗口超时，请重试一次' : `打开失败：${e.message || e}`;
    toastError(msg);
    if (btn) {
      btn.disabled = false;
      btn.textContent = '去登录';
    }
    // 后端可能已经把登录会话标成失败/取消，刷一下状态让提示条跟上
    await pollStatus().catch(() => {});
    render();
  }
}

let loginPolling = false;

async function pollStatus() {
  try {
    const r = await fetch('/api/status');
    if (!r.ok) throw new Error(`状态请求失败（${r.status}）`);
    const next = await r.json();
    STATUS_CACHE = next;
    STATUS_ERROR = false;
  } catch {
    STATUS_CACHE = null;
    STATUS_ERROR = true;
    return null;
  }
  return STATUS_CACHE;
}

/** 登录会话轮询：每 2 秒看一次，状态变了就重绘；成功后自动采一次 */
async function pollLoginLoop() {
  if (loginPolling) return;
  loginPolling = true;
  const started = STATUS_CACHE?.login;
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    await pollStatus();
    const L = STATUS_CACHE?.login;
    if (!L || L.platform !== started?.platform || L.accountId !== started?.accountId || !['pending', 'closing'].includes(L.status)) break;
    render();
  }
  render();
  loginPolling = false;
  // 登录成功 → 自动采一次，让用户立刻看到数据
  if (STATUS_CACHE?.login?.status === 'success') {
    const L = STATUS_CACHE.login;
    runCollect([L.platform], null, [L.accountId || 'default']);
  }
}

/**
 * 让模型读一遍当前数据快照，生成一次性解读。
 *
 * 为什么整页 render：解读结果不多见，且要跟量化分析并排展示；
 * 局部替换 DOM 反而要在纯渲染函数里塞 id 约定。整页重绘更简单，
 * 草稿/焦点保护由 chat 模块自己负责。
 */
async function runAiInsight() {
  if (AI_INSIGHT?.loading) return;
  AI_INSIGHT = { loading: true };
  render();
  try {
    const r = await fetch('/api/analyze', { method: 'POST' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.error || `解读失败（${r.status}）`);
    AI_INSIGHT = {
      loading: false,
      text: j.text,
      warning: j.warning || null,
      context: j.context || null,
      usage: j.usage || null,
    };
  } catch (e) {
    AI_INSIGHT = { loading: false, error: e.message || '解读失败' };
  }
  render();
}

/**
 * 触发一次采集。
 * 采集期间每 1 秒轮询状态写进顶栏；结束立刻拉数据。
 * @param {string[]|null} platforms 只采这些平台；null = 全部
 * @param {HTMLElement|null} btn
 * @param {string[]|null} accounts 只采这些账号；null = 全部账号
 */
async function runCollect(platforms, btn, accounts = null) {
  if (btn) {
    btn.disabled = true;
    btn.textContent = '采集中…';
  }
  COLLECTING = { running: true, text: '正在后台采集（不弹窗口）…' };
  render();

  // fetch 本身会抛（服务重启/断网）。不接住的话 COLLECTING 永远 running，
  // 按钮卡死，30 秒自动刷新也被采集守卫永久暂停。
  let r, j;
  try {
    r = await fetch('/api/collect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platforms, accounts }),
    });
    j = await r.json().catch(() => ({}));
  } catch {
    COLLECTING = null;
    render();
    toastError('没连上本地服务，采集没有开始。请重启应用后再试');
    return;
  }
  if (!r.ok) {
    COLLECTING = null;
    render();
    toastError(j.error || '采集失败');
    return;
  }

  const timer = setInterval(async () => {
    const s = await pollStatus().catch(() => null);
    if (!s) return;
    const prog = (s.job.progress || []).slice(-1)[0];
    if (prog) {
      COLLECTING = {
        running: true,
        text:
          prog.phase === 'start'
            ? `正在采集 ${nameOf(prog.id)}${prog.accountId && prog.accountId !== 'default' ? `（${prog.accountId}）` : ''}…`
            : prog.ok
              ? `${nameOf(prog.id)} 完成（${prog.posts ?? 0} 条）`
              : `${nameOf(prog.id)} 失败`,
      };
      renderTopOnly();
    }
    if (s.job.running) return;

    clearInterval(timer);
    COLLECTING = null;
    await load();

    const results = s.job.result?.results || [];
    if (s.job.error) {
      toastError(`采集失败：${s.job.error}`);
      return;
    }
    const failed = results.filter((x) => !x.ok);
    const notLoggedIn = failed.filter((f) => f.reason === 'not_logged_in');
    if (failed.length) {
      const lines = failed.map((f) => f.reason === 'not_logged_in'
        ? `${nameOf(f.id)}：登录态已失效，请重新扫码`
        : `${nameOf(f.id)}：${f.error || '采集失败'}`);
      toastError(`采集结束：${results.length - failed.length} 个成功，${failed.length} 个失败\n${lines.join('\n')}`);
    } else if (results.length) {
      // 总数由后端算好下发（铁律：前端不做计算）
      const posts = s.job.result?.totalPosts ?? 0;
      toast(`采集完成：${results.length} 个账号成功，共 ${posts} 条作品`);
    } else {
      toastError('采集结束，但没有可采集的账号');
    }
  }, 1000);
}

/** 只重画顶栏的采集进度，不重建整个 DOM（否则会打断输入框） */
function renderTopOnly() {
  const busy = $('.collect-live');
  if (busy) busy.innerHTML = `<span class="spinner"></span>${esc(COLLECTING?.text || '采集中…')}`;
}

// ---------------------------------------------------------------- 设置页交互

function bindSettings() {
  $('#btn-close-settings')?.addEventListener('click', () => {
    SHOW_SETTINGS = false;
    syncHash();
    render();
  });
  $('#btn-save-settings')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const body = {
      collectTime: $('#in-time')?.value,
      autoCollect: $('#in-auto')?.checked,
      llm: {
        provider: $('#in-llm-provider')?.value,
        baseURL: $('#in-llm-url')?.value?.trim(),
        model: $('#in-llm-model')?.value?.trim(),
        effort: $('#in-llm-effort')?.value,
        effortParam: $('#in-llm-effort-param')?.value,
      },
    };
    const key = $('#in-llm-key')?.value?.trim();
    if (key) body.llmApiKey = key;
    if ($('#in-llm-clear-key')?.checked) body.clearLlmKey = true;

    const r = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    btn.disabled = false;
    if (!r.ok) {
      toastError(j.error || '保存失败');
      return;
    }
    if (SETTINGS?.llm) {
      Object.assign(SETTINGS.llm, j.llm || {}, body.llm);
    }
    const keyInput = $('#in-llm-key');
    if (keyInput) {
      keyInput.value = '';
      keyInput.placeholder = j.llm?.keyConfigured ? '已配置（留空不改）' : '还没配置';
    }
    if ($('#in-llm-clear-key')) $('#in-llm-clear-key').checked = false;
    const keyState = $('#llm-key-state');
    if (keyState) keyState.textContent = key ? 'API Key 已保存在本机 secret.json，输入框已清空。' : '设置已保存。';
    const configState = $('#llm-config-state');
    if (configState) configState.innerHTML = j.llm?.configured ? '<span class="ok">● 已配置</span>' : '<span class="crit">● 还没配好</span>';
    await pollStatus();
    renderTopOnly();
    // 关键：设置页不挂 chat，保存后必须主动让对话面板丢掉旧配置缓存，
    // 否则下一步对话会拿 configured=false 的旧对象，直接被踢回设置页。
    chat.refreshConfig?.();
    toast(key ? '设置已保存，API Key 已保存在本机' : '设置已保存');
  });
  $('#in-auto')?.addEventListener('change', (e) => {
    const span = e.currentTarget.nextElementSibling;
    if (span) span.textContent = e.currentTarget.checked ? '已开启' : '已关闭';
  });
  // 切供应商：自动带出地址和模型列表
  $('#in-llm-provider')?.addEventListener('change', async (e) => {
    const id = e.currentTarget.value;
    const prof = SETTINGS?.llm?.profiles?.find((x) => x.id === id);
    if (!prof) return;
    const url = $('#in-llm-url');
    const model = $('#in-llm-model');
    const param = $('#in-llm-effort-param');
    if (url) url.value = prof.baseURL || '';
    if (param) param.value = prof.effortParam || 'none';
    // ⚠ 这里以前写的是 model.innerHTML = ... —— 模型框是 <input>，不是 <select>，
    // 给 input 塞 option 等于什么都没发生，模型名还停在上一个供应商。
    // 正确做法：改 input.value，选项塞给旁边的 <datalist>。
    if (model) model.value = prof.models?.[0] || '';
    const list = $('#model-list');
    if (list) list.innerHTML = (prof.models || []).map((m) => `<option>${esc(m)}</option>`).join('');
    const note = $('#llm-provider-note');
    if (note) note.textContent = prof.note || '';
    const testState = $('#llm-test-state');
    if (testState) testState.textContent = '';
  });
  $('#btn-refresh-models')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '拉取中…';
    const key = $('#in-llm-key')?.value?.trim();
    let r;
    try {
      const response = await fetch('/api/models', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          llmApiKey: key || undefined,
          llm: {
            provider: $('#in-llm-provider')?.value,
            baseURL: $('#in-llm-url')?.value?.trim(),
          },
        }),
      });
      r = await response.json();
    } catch {
      r = { ok: false, models: [], error: '网络错误' };
    }
    btn.disabled = false;
    btn.textContent = '拉取模型列表';
    const sel = $('#in-llm-model');
    if (!sel) return;
    const cur = sel.value;
    const models = r.models || [];
    sel.innerHTML = models.map((m) => `<option>${esc(m)}</option>`).join('');
    sel.value = cur && models.includes(cur) ? cur : (models[0] || '');
    const list = $('#model-list');
    if (list) list.innerHTML = models.map((m) => `<option>${esc(m)}</option>`).join('');
    if (!r.ok) toastError(`没拉到模型列表：${r.error || '未知错误'}。请检查接口地址和 Key`);
    else toast(`已获取 ${models.length} 个模型`);
  });
  // 测试连接：只发一条最小请求，把 401 / 404 / 400 分清楚。
  // 这条链路不经过数据快照和流式解析，通了就说明地址 / Key / 模型名没问题。
  $('#btn-test-llm')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const state = $('#llm-test-state');
    btn.disabled = true;
    btn.textContent = '测试中…';
    if (state) state.textContent = '';
    let r;
    try {
      const response = await fetch('/api/llm-test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          llmApiKey: $('#in-llm-key')?.value?.trim() || undefined,
          llm: {
            provider: $('#in-llm-provider')?.value,
            baseURL: $('#in-llm-url')?.value?.trim(),
            model: $('#in-llm-model')?.value?.trim(),
          },
        }),
      });
      r = await response.json();
    } catch {
      r = { ok: false, error: '网络错误，服务没响应' };
    }
    btn.disabled = false;
    btn.textContent = '测试连接';
    if (!state) return;
    if (r.ok) {
      state.innerHTML = `<span class="ok">● 通了</span> ${esc(r.model || '')} · ${esc(String(r.ms ?? '–'))}ms${r.reply ? ` · 回复「${esc(r.reply)}」` : ''}`;
      // 测试用的是临时 Key，不落盘；提示用户必须点「保存设置」才生效。
      toast('连接正常，记得点「保存设置」才会生效');
    } else {
      state.innerHTML = `<span class="crit">● 没通</span> ${esc(r.error || '未知错误')}`;
      toastError(r.error || '连接失败');
    }
  });
  $('#btn-backup')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '备份中…';
    const r = await (await fetch('/api/backup', { method: 'POST' })).json();
    btn.disabled = false;
    btn.textContent = '立即备份一次';
    if (r.error) return toastError(r.error);
    await loadSettings();
    render();
    toast(`备份完成：${r.file}`);
  });
  $$('[data-restore]').forEach((el) =>
    el.addEventListener('click', async () => {
      const name = el.dataset.restore;
      const ok = await askConfirm({
        title: `恢复到「${name}」？`,
        text:
          '会用这个备份覆盖当前的全部数据。\n\n覆盖前程序会自动再保一份当前的，搞错了还能退回去。恢复完成后应用会自动重启。',
        okText: '恢复',
        danger: true,
      });
      if (!ok) return;
      el.disabled = true;
      let r, j;
      try {
        r = await fetch('/api/restore', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name, confirm: true }),
        });
        j = await r.json().catch(() => ({}));
      } catch {
        el.disabled = false;
        return toastError('没连上本地服务，恢复没有开始');
      }
      if (!r.ok) {
        el.disabled = false;
        return toastError(j.error || '恢复失败');
      }
      // 桌面版后端会自己重启，这里只提示；命令行模式要人手动重启
      toast(j.restarting ? '恢复完成，正在重启…' : '恢复完成，请手动重启应用让新数据生效');
    })
  );
  $('#btn-selfcheck')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const j = await (await fetch('/api/self-check')).json();
    btn.disabled = false;
    const out = $('#selfcheck-out');
    if (!out) return;
    const rows = (j.checks || [])
      .map(
        (c) => `<div class="check-row ${esc(c.level)}">
          <i></i><span class="check-name">${esc(c.name)}</span>
          <span class="check-detail">${esc(c.detail)}</span>
        </div>`
      )
      .join('');
    out.innerHTML = `<div class="check-summary ${j.ok ? 'ok' : 'bad'}">${esc(j.summary)}</div>${rows}`;
  });
  $('#btn-diagnose')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const r = await fetch('/api/diagnose', { method: 'POST' });
    const j = await r.json().catch(() => ({}));
    btn.disabled = false;
    if (!r.ok) return toastError(j.error || '导出失败');
    const go = await askConfirm({
      title: '诊断包已生成',
      text: `${j.file}\n\n里面不含任何密码或登录凭证。要现在下载吗？`,
      okText: '下载',
    });
    if (go) window.open(`/api/diagnose/download?file=${encodeURIComponent(j.file)}`, '_blank');
  });
}

// ---------------------------------------------------------------- 轻提示

let toastTimer = null;
/**
 * 应用内提示条。
 * kind = 'bad' 时按错误样式显示、停留更久。
 * ⚠ 不要再用 window.alert()：Electron 里它会弹系统原生对话框，标题显示英文包名、
 * 还会阻塞整个页面脚本（用户截图里那个"data-ledger"对话框就是它）。
 */
function toast(msg, kind = 'info') {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.toggle('bad', kind === 'bad');
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), kind === 'bad' ? 6500 : 2600);
}

/** 错误提示（原生 alert 的替代） */
function toastError(msg) {
  toast(msg, 'bad');
}

// ---------------------------------------------------------------- 总览页图表

/** 堆叠面积图（总览页趋势）。返回 true 表示画了图，false 表示数据不够只画了提示 */
function drawTrend(el, data, platforms) {
  if (!el) return false;
  if (!data.length) {
    el.innerHTML = '<div class="empty">还没有趋势数据</div>';
    return false;
  }
  // 只有 1~2 个点时面积图会铺满整个宽度，看上去像一块实心矩形（实测踩过）。
  // 趋势图的意义是"看变化"，点太少就直说，别画一个让人误解的东西。
  const validDays = data.filter((d) => platforms.some((p) => d.byPlatform[p] != null)).length;
  if (validDays < 3) {
    el.innerHTML = `<div class="empty trend-empty">
      <div class="trend-empty-n">${validDays} <small>天</small></div>
      <div>数据还看不出趋势，攒够 3 天再来</div>
      <div class="muted small">每天点一次「立即采集」就行，采集在后台跑不弹窗</div>
    </div>`;
    return false;
  }
  const W = el.clientWidth || 600;
  const H = 200;
  const PAD = { l: 48, r: 12, t: 12, b: 26 };
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;

  const active = platforms.filter((p) => data.some((d) => d.byPlatform[p] != null));
  if (!active.length) {
    el.innerHTML = '<div class="empty">还没有趋势数据</div>';
    return false;
  }

  let max = 0;
  const stack = data.map((d) => {
    let acc = 0;
    const layers = active.map((p) => {
      const v = d.byPlatform[p] ?? 0;
      const from = acc;
      acc += v;
      return { p, from, to: acc, v };
    });
    if (acc > max) max = acc;
    return { day: d.day, layers, total: acc };
  });
  if (max === 0) max = 1;
  max = niceMax(max);

  const X = (i) => PAD.l + (i / Math.max(1, data.length - 1)) * iw;
  const Y = (v) => PAD.t + ih - (v / max) * ih;
  const kfmt = (n) => {
    if (n >= 1e8) return (n / 1e8).toFixed(1) + '亿';
    if (n >= 1e4) return (n / 1e4).toFixed(1) + '万';
    return String(Math.round(n));
  };

  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="所选区间内各平台播放趋势">`;
  svg += '<g class="axis">';
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    const y = Y(v);
    svg += `<line x1="${PAD.l}" x2="${W - PAD.r}" y1="${y}" y2="${y}"/>`;
    svg += `<text x="${PAD.l - 8}" y="${y + 4}" text-anchor="end">${kfmt(v)}</text>`;
  }
  for (const i of [0, Math.floor((data.length - 1) / 2), data.length - 1]) {
    if (i < 0) continue;
    svg += `<text x="${X(i)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === data.length - 1 ? 'end' : 'middle'}">${data[i].day.slice(5)}</text>`;
  }
  svg += '</g>';

  for (const p of active) {
    const top = stack.map((s, i) => {
      const layer = s.layers.find((l) => l.p === p);
      return [X(i), Y(layer.to)];
    });
    const bottom = stack
      .map((s, i) => {
        const layer = s.layers.find((l) => l.p === p);
        return [X(i), Y(layer.from)];
      })
      .reverse();
    const d = `M${top.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' L')} L${bottom
      .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
      .join(' L')} Z`;
    svg += `<path d="${d}" fill="${colorOf(p)}" fill-opacity=".55" stroke="${colorOf(p)}" stroke-width="2" stroke-linejoin="miter"/>`;
  }
  svg += '</svg>';
  el.innerHTML = svg;
  return true;
}

function drawOverviewCharts() {
  const drew = drawTrend($('#c-trend'), T || [], (O.platforms || []).map((p) => p.platform));
  // 没画图就不该留图例 —— 空态下面挂一行"公众号 ↓ 570"很怪
  const legend = $('#c-trend')?.closest('.panel')?.querySelector('.legend');
  if (legend) legend.hidden = !drew;
}

// ---------------------------------------------------------------- 加载

async function loadSettings() {
  try {
    const [s, b] = await Promise.all([
      fetch('/api/settings').then((r) => r.json()),
      fetch('/api/backups').then((r) => r.json()),
    ]);
    SETTINGS = s;
    BACKUPS = b;
  } catch {
    SETTINGS = SETTINGS || {};
    BACKUPS = BACKUPS || { items: [] };
  }
}

// 请求序号：切标签 / 改区间 / 30 秒自动刷新可能并发，
// 旧响应后到会盖掉新视图（日期条已是新区间，数字却是旧的）。序号不匹配的直接丢弃。
let loadSeq = 0;

async function load(quiet = false) {
  const seq = ++loadSeq;
  try {
    const q = rangeQuery({ limit: 12 });
    const [o, t, p, meta, an, pb] = await Promise.all([
      fetch('/api/overview').then((r) => r.json()),
      fetch(`/api/trend?${q}`).then((r) => r.json()),
      fetch(`/api/top-posts?${q}`).then((r) => r.json()),
      fetch('/api/platforms').then((r) => r.json()),
      fetch(`/api/analysis?${q}`).then((r) => r.json()),
      fetch(`/api/platform-breakdown?${q}`).then((r) => r.json()),
    ]);
    if (seq !== loadSeq) return; // 已有更新的请求在飞，丢弃这批过期数据
    O = o;
    T = t;
    P = p;
    META = meta;
    AN = an;
    PB = pb;
    LOAD_ERROR = null;
    // 当前标签的平台如果不存在了（被禁用），退回总览
    if (TAB !== 'overview' && !tabPlatforms().includes(TAB)) {
      TAB = 'overview';
      ACCOUNT = null;
    }
    // 选中的账号被删了 → 回到全部
    if (ACCOUNT && TAB !== 'overview') {
      const block = PB?.blocks?.find((b) => b.platform === TAB);
      if (block && !(block.accounts || []).some((a) => a.accountId === ACCOUNT)) ACCOUNT = null;
    }
    if (SHOW_SETTINGS) await loadSettings();
    if (seq !== loadSeq) return; // loadSettings 里也有 await，回来再核一次
    render();
  } catch (e) {
    if (seq !== loadSeq) return;
    LOAD_ERROR = e.message;
    if (!quiet) $('#app').innerHTML = `<div class="banner bad">加载失败：${esc(e.message)}</div>`;
  }
}

// ---------------------------------------------------------------- 对话面板

const chat = createChat({
  esc,
  getState: () => {
    const block = TAB === 'overview' ? null : PB?.blocks?.find((b) => b.platform === TAB);
    const acct = ACCOUNT ? (block?.accounts || []).find((a) => a.accountId === ACCOUNT) : null;
    return {
      platform: TAB === 'overview' ? null : TAB,
      account: TAB === 'overview' ? null : ACCOUNT,
      accountLabel: acct ? acct.label || (acct.accountId === 'default' ? '主号' : acct.accountId) : null,
      from: RANGE.from,
      to: RANGE.to,
      days: RANGE.days,
      rangeText: fmtRange(RANGE.from, RANGE.to, TODAY),
      chatMode: CHAT_MODE,
      llm: SETTINGS?.llm || null,
    };
  },
  ensureSettings: async () => {
    if (!SETTINGS) await loadSettings();
    return SETTINGS?.llm || null;
  },
  onNeedSettings: () => {
    SHOW_SETTINGS = true;
    syncHash();
    loadSettings().then(render);
  },
  onError: (msg) => toastError(msg),
  onChatMode: (mode) => {
    CHAT_MODE = mode;
    saveChatMode(mode);
    if (mode === 'hidden') chat.unmount();
    render();
  },
});

// ---------------------------------------------------------------- 启动

async function boot() {
  document.title = `数据账房 · ${BRAND_ID}`;
  $('#app').innerHTML = `<div class="boot"><img src="/ui/assets/logo.jpg" alt="" width="48" height="48"><span class="spinner"></span>正在加载…</div>`;
  await Promise.all([loadSettings(), pollStatus()]);
  await load();
  // 第一帧画完后才能知道有哪些平台标签，这时候再从 URL 恢复当前标签 / 设置页
  const fromHash = tabFromHash();
  const wantSettings = settingsFromHash();
  if (fromHash !== TAB || wantSettings !== SHOW_SETTINGS) {
    TAB = fromHash;
    ACCOUNT = null;
    SHOW_SETTINGS = wantSettings;
    render();
  }
  // ?dp=1：打开页面就直接展开日期面板（深链 / 截图用）。要等 hash 恢复完再开，否则会被重绘关掉
  if (new URLSearchParams(location.search).get('dp') === '1') dp?.open();
  applyTheme(THEME);
  installTooltip();
  // 点到主题菜单外面、或按 Esc，就把菜单收起来
  document.addEventListener('click', (e) => {
    if (THEME_MENU_OPEN && !e.target.closest?.('.theme-wrap')) setThemeMenu(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && THEME_MENU_OPEN) setThemeMenu(false);
  });

  // 用户手改 URL hash（或浏览器前进/后退）时跟着切
  window.addEventListener('hashchange', () => {
    const h = tabFromHash();
    const s = settingsFromHash();
    if (h !== TAB || s !== SHOW_SETTINGS) {
      TAB = h;
      ACCOUNT = null;
      SHOW_SETTINGS = s;
      render();
    }
  });

  // 自动刷新：30 秒一次；设置面板展开、浮层开着、采集进行中、正在打字时暂停，不打断输入
  setInterval(() => {
    if (!SHOW_SETTINGS && !document.hidden && !COLLECTING && !popoverOpen() && !chatTyping()) load(true);
  }, 30000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !SHOW_SETTINGS && !popoverOpen() && !chatTyping()) load(true);
  });
}

boot();
