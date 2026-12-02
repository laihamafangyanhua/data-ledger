// 平台显示文本 → 数字。纯函数，无 IO，可单测。
//
// 为什么单独一层：国内平台后台的指标经常是"1.2万""3.4亿""1.5w"这种
// 带中文/英文单位的字符串。解析错一位就是 10 倍误差，而且不报错。
// 所有解析规则集中在这里，改一处全部生效，也能集中做测试。

/** 单位换算表。键一律小写 */
const UNITS = {
  w: 1e4,
  '万': 1e4,
  万: 1e4,
  k: 1e3,
  '千': 1e3,
  m: 1e6,
  '百万': 1e6,
  '亿': 1e8,
  b: 1e9,
};

/**
 * 把平台的指标文本解析成整数。
 * 支持："1,234" / "1.2万" / "3.4亿" / "1.5w" / "12k" / "  88 " / 纯数字 88
 *
 * @returns 非负整数；解析不出来返回 null（绝不返回 0）
 */
export function parseCount(value) {
  if (value == null) return null;
  // 已经是数字（且合法）直接返回
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  }
  const s = String(value)
    .replace(/[,\s\u00a0]/g, '')   // 去掉千分位逗号、空格、不换行空格
    .replace(/^\+/, '')             // 抖音偶尔带正号
    .trim();
  if (!s) return null;

  const m = s.match(/^(\d+(?:\.\d+)?)(万|亿|千|百万|w|k|m|b)?$/i);
  if (!m) return null;

  const base = Number(m[1]);
  if (!Number.isFinite(base)) return null;
  const unit = m[2] ? UNITS[m[2].toLowerCase()] ?? UNITS[m[2]] : 1;
  if (unit == null) return null;

  const n = Math.round(base * unit);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/**
 * 批量解析一组指标文本。
 * 任何一个解析失败都记在 failed 里，由调用方决定是否整批放弃。
 * @returns {{ values: object, failed: string[] }}
 */
export function parseCounts(obj) {
  const values = {};
  const failed = [];
  for (const [k, v] of Object.entries(obj || {})) {
    const n = parseCount(v);
    values[k] = n;
    if (n == null && v != null && String(v).trim() !== '') failed.push(k);
  }
  return { values, failed };
}

/**
 * 解析平台上的发布时间文本。
 * 支持："2026-11-30 14:23" / "2026/11/30 14:23" / "2026年11月30日 14:23" / ISO 字符串
 *
 * 平台显示的都是北京时间，所以不带时区的一律按 +08:00 解析。
 * @returns ISO 字符串；解析不出来返回 null
 */
export function parseTime(text) {
  if (text == null || text === '') return null;
  if (typeof text === 'number') {
    // 秒级时间戳（抖音的 publish_time 是秒）
    const ms = text > 1e12 ? text : text * 1000;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  const s = String(text).trim();

  // 已经是带时区的 ISO，直接交给 Date
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const d = new Date(s);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }

  const m = s.match(
    /(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})日?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (!m) return null;

  const [, y, mo, d, hh = '0', mm = '0', ss = '0'] = m;
  // 手动拼 +08:00，避免 new Date('2026-11-30 14:23') 在不同 V8 版本下行为不一致。
  // 注意：时分秒每位都必须补零，否则会拼出 "14:23:0" 这种非法字符串（Date 直接 NaN）
  const p2 = (v) => String(v).padStart(2, '0');
  const iso = `${y}-${p2(mo)}-${p2(d)}T${p2(hh)}:${p2(mm)}:${p2(ss)}+08:00`;
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
