// 导出层单测：CSV 文本 + zip 二进制
//
// 要钉死的语义：
//   1. CSV 必须带 UTF-8 BOM，否则 Excel 打开中文乱码
//   2. null → 空单元格；含逗号 / 引号 / 换行的值要加引号，引号翻倍
//   3. 行尾 CRLF（Excel 友好）
//   4. zip 结构能被标准解压器读出来：本地头签名、中央目录签名、结束记录签名、条目数、CRC
//   5. 大文本走 deflate（能解回原文），小内容原样 store
//   6. csvPostRows：平台 id → 中文名，互动率 → 百分比字符串

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync, crc32 } from 'node:zlib';
import { toCsv, buildZip, COLUMNS, csvPostRows } from '../src/export.mjs';

const COLS = [
  { key: 'title', label: '标题' },
  { key: 'views', label: '播放' },
  { key: 'note', label: '备注' },
];

// ---------------------------------------------------------------- CSV

test('toCsv：带 BOM，表头用中文 label', () => {
  const s = toCsv([{ title: 'a', views: 1, note: null }], COLS);
  assert.ok(s.startsWith('\uFEFF'), '缺 BOM');
  assert.ok(s.startsWith('\uFEFF标题,播放,备注\r\n'), `表头不对：${JSON.stringify(s)}`);
});

test('toCsv：null → 空单元格，不是 "null" 字符串', () => {
  const s = toCsv([{ title: 'a', views: null, note: null }], COLS);
  const lines = s.slice(1).split('\r\n');
  assert.equal(lines[1], 'a,,');
});

test('toCsv：含逗号 / 引号 / 换行的值加引号，引号翻倍', () => {
  const s = toCsv([
    { title: 'hello, world', views: 1, note: '他说"好"' },
    { title: '第一行\n第二行', views: 2, note: 'x' },
  ], COLS);
  const lines = s.slice(1).split('\r\n'); // slice(1) 去掉 BOM，lines[0] 是表头
  assert.equal(lines[1], '"hello, world",1,"他说""好"""');
  // 单元格里是裸 \n，被引号包住，按 \r\n 切行时不会被切开
  assert.equal(lines[2], '"第一行\n第二行",2,x');
  assert.equal(lines.length, 4, '表头 + 2 行 + 结尾空串');
});

test('toCsv：中文全角逗号不是分隔符，不用加引号', () => {
  const s = toCsv([{ title: '你好，世界', views: 1, note: null }], COLS);
  assert.equal(s.slice(1).split('\r\n')[1], '你好，世界,1,');
});

test('toCsv：对象值序列化成 JSON', () => {
  const s = toCsv([{ title: 'a', views: 1, note: { k: 'v' } }], COLS);
  assert.equal(s.split('\r\n')[1], 'a,1,"{""k"":""v""}"');
});

test('toCsv：没有数据行时只有一行表头', () => {
  const s = toCsv([], COLS);
  assert.equal(s, '\uFEFF标题,播放,备注\r\n');
});

test('toCsv：每行都以 CRLF 结尾', () => {
  const s = toCsv([{ title: 'a', views: 1, note: 'x' }, { title: 'b', views: 2, note: 'y' }], COLS);
  assert.ok(s.endsWith('\r\n'));
  assert.equal((s.match(/\r\n/g) || []).length, 3, '表头 + 2 行 = 3 个 CRLF');
  assert.equal(/\n(?!\r)/.test(s.replace(/\r\n/g, '')), false, '不能有裸 LF');
});

// ---------------------------------------------------------------- ZIP

/** 极简 zip 读取：只认 store(0) / deflate(8)，够测试用 */
function readZip(buf) {
  assert.equal(buf.readUInt32LE(0), 0x04034b50, '第一个本地头签名不对');
  // 从尾部往前找结束记录
  const eocdPos = buf.length - 22;
  assert.equal(buf.readUInt32LE(eocdPos), 0x06054b50, '结束记录签名不对');
  const count = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  assert.equal(cdOffset + cdSize, eocdPos, '中央目录应该紧贴结束记录');

  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, `第 ${i} 个中央目录项签名不对`);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const rawSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const flags = buf.readUInt16LE(p + 8);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');

    // 回到本地头，核对签名和压缩数据
    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const payload = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 8 ? inflateRawSync(payload) : Buffer.from(payload);

    assert.equal(data.length, rawSize, `${name} 解压后长度不对`);
    assert.equal(crc32(data), crc, `${name} CRC 不对`);
    entries.push({ name, method, data, flags, rawSize, compSize });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

test('buildZip：单个文件，结构能被读回来', () => {
  const buf = buildZip([{ name: 'posts.csv', data: '\uFEFF标题\r\n1\r\n' }]);
  const entries = readZip(buf);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, 'posts.csv');
  assert.equal(entries[0].data.toString('utf8'), '\uFEFF标题\r\n1\r\n');
  assert.notEqual(entries[0].flags & 0x0800, 0, '文件名 UTF-8 标志位要置上');
});

test('buildZip：多个文件，顺序和内容都对，中文文件名不乱码', () => {
  const big = '数据账房'.repeat(200); // 800 字符，足以触发 deflate
  const buf = buildZip([
    { name: '数据账房-作品.csv', data: big },
    { name: 'followers.csv', data: Buffer.from([0xef, 0xbb, 0xbf, 0x31]) },
    { name: 'README.txt', data: '说明' },
  ]);
  const entries = readZip(buf);
  assert.deepEqual(entries.map((e) => e.name), ['数据账房-作品.csv', 'followers.csv', 'README.txt']);
  assert.equal(entries[0].data.toString('utf8'), big);
  assert.equal(entries[0].method, 8, '大文本应该走 deflate');
  assert.ok(entries[0].compSize < entries[0].rawSize, '压缩后应该更小');
  assert.deepEqual([...entries[1].data], [0xef, 0xbb, 0xbf, 0x31], 'Buffer 原样进出');
  assert.equal(entries[2].method, 0, '很短的内容原样 store');
  assert.equal(entries[2].data.toString('utf8'), '说明');
});

test('buildZip：空列表也能出一个合法的空 zip', () => {
  const buf = buildZip([]);
  assert.equal(buf.length, 22, '只有结束记录');
  assert.equal(buf.readUInt32LE(0), 0x06054b50);
  assert.equal(buf.readUInt16LE(10), 0);
});

// ---------------------------------------------------------------- 列定义 / 行整理

test('COLUMNS：三张表都有列定义，作品表带 account_id 列', () => {
  for (const k of ['posts', 'daily', 'followers']) {
    assert.ok(Array.isArray(COLUMNS[k]) && COLUMNS[k].length > 0, `缺 ${k} 的列定义`);
    for (const c of COLUMNS[k]) {
      assert.equal(typeof c.key, 'string');
      assert.equal(typeof c.label, 'string');
    }
  }
  assert.ok(COLUMNS.posts.some((c) => c.key === 'account_id'), '作品表要有账号列');
  assert.ok(COLUMNS.posts.some((c) => c.key === 'rate'));
});

test('csvPostRows：平台 id → 中文名，互动率 → 百分比，null 保持 null', () => {
  const rows = [
    { platform: 'wechat', post_id: '1', rate: 0.1234, views: 100 },
    { platform: 'douyin', post_id: '2', rate: null, views: null },
  ];
  const out = csvPostRows(rows, (id) => ({ wechat: '公众号', douyin: '抖音' }[id] || id));
  assert.equal(out[0].platform, '公众号');
  assert.equal(out[0].rate, '12.34%');
  assert.equal(out[1].platform, '抖音');
  assert.equal(out[1].rate, null);
  assert.equal(out[1].views, null, '其它字段原样保留');
  assert.equal(rows[0].platform, 'wechat', '不能改原数组');
});

test('csvPostRows + toCsv：整条链路出 Excel 能开的 CSV', () => {
  const rows = csvPostRows(
    [{ platform: 'wechat', account_id: 'default', post_id: '1', title: '标题,带逗号', rate: 0.5, views: 10 }],
    (id) => ({ wechat: '公众号' }[id] || id)
  );
  const csv = toCsv(rows, COLUMNS.posts);
  assert.ok(csv.startsWith('\uFEFF平台,账号,作品ID,标题,'));
  assert.ok(csv.includes('"标题,带逗号"'));
  assert.ok(csv.includes('50.00%'));
  assert.ok(csv.includes('公众号'));
});
