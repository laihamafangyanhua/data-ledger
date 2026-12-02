// 导出层：CSV 和 zip，零依赖
//
// 为什么自己写 zip 不装包：
//   这个项目要打成单文件 exe，每多一个依赖就多一份被杀软误报、版本冲突的风险。
//   zip 格式核心部分（本地头 + 数据 + 中央目录）就那么几十行，Node 22 又自带 crc32 和
//   deflateRaw，自己写反而最稳。
//
// CSV 带 UTF-8 BOM：不带的话 Excel 打开中文是乱码（它默认按 GBK 读）。

import { deflateRawSync } from 'node:zlib';
import { crc32 } from 'node:zlib';

// ---------------------------------------------------------------- CSV

/** 把一个值变成 CSV 单元格：null → 空字符串；含逗号/引号/换行的加引号 */
function cell(v) {
  if (v == null) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  // 公式注入防护：作品标题是用户可控文本，以 = + - @ 开头时 Excel 会当公式执行。
  // 前面加单引号强制按文本读。纯数字（含负数）不加，否则数值列会变成文本。
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * 行数组 → CSV 文本。
 * @param {object[]} rows 每行一个对象
 * @param {{key: string, label: string}[]} columns 列定义（顺序即输出顺序）
 */
export function toCsv(rows, columns) {
  const head = columns.map((c) => cell(c.label)).join(',');
  const body = rows.map((r) => columns.map((c) => cell(r[c.key])).join(',')).join('\r\n');
  // \uFEFF = BOM，让 Excel 认出 UTF-8
  return `\uFEFF${head}\r\n${body}${body ? '\r\n' : ''}`;
}

// ---------------------------------------------------------------- ZIP
//
// 最小可用的 zip 写入器：支持 store(0) 和 deflate(8) 两种压缩方式。
// 不处理 zip64（单文件 <4GB 够用）、不加密、不写扩展属性。

/** DOS 时间/日期字段（zip 规范用的格式，精确到 2 秒） */
function dosDateTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/**
 * 打包成 zip。
 * @param {{ name: string, data: Buffer|string, mtime?: Date }[]} entries
 * @returns {Buffer}
 */
export function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8');
    // 先试压缩；压不小就原样存（文本一般能压到 30% 左右）
    let method = 0;
    let payload = raw;
    if (raw.length > 64) {
      const z = deflateRawSync(raw, { level: 6 });
      if (z.length < raw.length - 8) {
        method = 8;
        payload = z;
      }
    }
    const { time, date } = dosDateTime(e.mtime || new Date());
    const crc = crc32(raw);

    // 本地文件头（签名 0x04034b50）
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // general purpose: 文件名是 UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28); // extra len
    chunks.push(local, name, payload);

    // 中央目录项（签名 0x02014b50）
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4); // version made by
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30); // extra
    cd.writeUInt16LE(0, 32); // comment
    cd.writeUInt16LE(0, 34); // disk number
    cd.writeUInt16LE(0, 36); // internal attrs
    cd.writeUInt32LE(0, 38); // external attrs
    cd.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cd, name]));

    offset += local.length + name.length + payload.length;
  }

  const cdBuf = Buffer.concat(central);
  // 中央目录结束记录（签名 0x06054b50）
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, cdBuf, end]);
}

// ---------------------------------------------------------------- 列定义

const POST_COLUMNS = [
  { key: 'platform', label: '平台' },
  { key: 'account_id', label: '账号' },
  { key: 'post_id', label: '作品ID' },
  { key: 'title', label: '标题' },
  { key: 'url', label: '链接' },
  { key: 'published_at', label: '发布时间' },
  { key: 'kind', label: '类型' },
  { key: 'day', label: '快照日期' },
  { key: 'views', label: '播放/阅读' },
  { key: 'likes', label: '赞' },
  { key: 'comments', label: '评论' },
  { key: 'favorites', label: '收藏/在看' },
  { key: 'shares', label: '转发' },
  { key: 'interactions', label: '互动合计' },
  { key: 'rate', label: '互动率' },
  { key: 'extra', label: '扩展(JSON)' },
];

const DAILY_COLUMNS = [
  { key: 'day', label: '日期' },
  { key: 'platform', label: '平台' },
  { key: 'account_id', label: '账号' },
  { key: 'total_views', label: '总播放/阅读' },
  { key: 'post_count', label: '作品数' },
  { key: 'collected_at', label: '采集时间' },
];

const FOLLOWER_COLUMNS = [
  { key: 'day', label: '日期' },
  { key: 'platform', label: '平台' },
  { key: 'account_id', label: '账号' },
  { key: 'total', label: '粉丝数' },
  { key: 'gain', label: '涨粉' },
  { key: 'loss', label: '掉粉' },
  { key: 'source', label: '来源' },
];

export const COLUMNS = { posts: POST_COLUMNS, daily: DAILY_COLUMNS, followers: FOLLOWER_COLUMNS };

/**
 * 把查询层的原始行整理成 CSV 行（平台 id → 中文名，互动率 → 百分比）
 */
export function csvPostRows(rows, nameOf) {
  return rows.map((r) => ({
    ...r,
    platform: nameOf(r.platform),
    rate: r.rate == null ? null : (r.rate * 100).toFixed(2) + '%',
  }));
}
