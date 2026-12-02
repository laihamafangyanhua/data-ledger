// 前端共享常量与小工具（无副作用，可在 Node 里直接测）
//
// 为什么单独一个文件：app.js / views.mjs / chat.mjs 都要用平台名、平台色、时间格式化。
// 放在 app.js 里会让 views.mjs ↔ app.js 循环引用，测试导入 views 时会把整个应用跑起来。

export const PLATFORM_COLORS = {
  douyin: 'var(--p-douyin)',
  xhs: 'var(--p-xhs)',
  wechat: 'var(--p-wechat)',
  channels: 'var(--p-channels)',
  bilibili: 'var(--p-bilibili)',
  kuaishou: 'var(--p-kuaishou)',
};
export const colorOf = (id) => PLATFORM_COLORS[id] || 'var(--p-unknown)';

export const PLATFORM_NAMES = {
  douyin: '抖音',
  xhs: '小红书',
  wechat: '公众号',
  channels: '视频号',
  bilibili: 'B站',
  kuaishou: '快手',
};
export const nameOf = (id) => PLATFORM_NAMES[id] || id;

/** 时间戳 → "MM-DD HH:mm"（北京时间） */
export function timeText(iso) {
  if (!iso) return '还没有数据';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '–';
  const bj = new Date(d.getTime() + 8 * 3600e3);
  const mm = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(bj.getUTCDate()).padStart(2, '0');
  const hh = String(bj.getUTCHours()).padStart(2, '0');
  const mi = String(bj.getUTCMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

/** 失败原因 → 人话 */
export const REASON_TEXT = {
  not_logged_in: '登录失效，需要重新扫码',
  not_loaded: '页面没加载出来，网络或后台较慢',
  no_content: '账号里确实没有作品',
  invalid: '数据格式不对，本次没有保存',
  error: '采集出错',
};
export const reasonText = (r) => REASON_TEXT[r] || '';

/** Y 轴最大值取整：把 37842 变成 40000 */
export function niceMax(v) {
  const val = Math.max(v, 1);
  const p = Math.pow(10, Math.floor(Math.log10(val)));
  const m = val / p;
  const step = m <= 1 ? 1 : m <= 1.5 ? 1.5 : m <= 2 ? 2 : m <= 3 ? 3 : m <= 4 ? 4 : m <= 5 ? 5 : m <= 7.5 ? 7.5 : 10;
  return step * p;
}
