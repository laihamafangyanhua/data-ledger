// PNG → ICO 转换器（零依赖）
//
// 为什么自己写：
//   sharp / png2icons 都是几百 MB 的原生模块，只为生成一个图标不值得。
//   ICO 格式本身极其简单：一个 6 字节头 + 每个尺寸 16 字节目录项 + PNG 数据。
//   Windows Vista 以后 ICO 内部直接允许嵌 PNG，不需要转 BMP。
//
// 用法：node scripts/make-ico.mjs <输入.png> <输出.ico> [尺寸列表]
//   默认生成 16/24/32/48/64/128/256 七种尺寸 —— 覆盖任务栏、
//   桌面大图标、文件列表、Alt+Tab 所有场景。

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// ---------------------------------------------------------------- PNG 解码

/** 解一个 8 位 RGB/RGBA 的 PNG，返回 { w, h, data(RGBA) } */
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG 文件');

  let pos = 8;
  let w = 0, h = 0, bitDepth = 0, colorType = 0;
  const idat = [];

  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error('不支持隔行扫描的 PNG');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') break;
    pos += 12 + len;
  }

  if (bitDepth !== 8) throw new Error(`只支持 8 位色深，实际 ${bitDepth}`);
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`不支持的颜色类型 ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = channels;
  const stride = w * bpp;
  const out = Buffer.alloc(h * stride);

  // 逐行去滤波
  let rp = 0;
  for (let y = 0; y < h; y++) {
    const ft = raw[rp++];
    const line = raw.subarray(rp, rp + stride);
    rp += stride;
    const cur = out.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);

    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 0xff;
    }
  }

  // 统一转 RGBA
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const s = i * bpp;
    const d = i * 4;
    if (channels >= 3) {
      rgba[d] = out[s];
      rgba[d + 1] = out[s + 1];
      rgba[d + 2] = out[s + 2];
      rgba[d + 3] = channels === 4 ? out[s + 3] : 255;
    } else {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = out[s];
      rgba[d + 3] = channels === 2 ? out[s + 1] : 255;
    }
  }

  return { w, h, data: rgba };
}

// ---------------------------------------------------------------- 缩放

/**
 * 高质量缩放（box filter / 面积平均）。
 *
 * 为什么不用最近邻：图标里全是细线条，最近邻会产生锯齿和断线，
 * 16×16 下看着像脏点。面积平均虽然简单，但对"缩小"是正确做法 ——
 * 每个目标像素等于源图上对应区域的平均色。
 *
 * 对透明像素要按 alpha 加权，否则透明区域的黑色会污染边缘发灰。
 */
function resize({ w, h, data }, nw, nh) {
  const out = Buffer.alloc(nw * nh * 4);
  const xRatio = w / nw;
  const yRatio = h / nh;

  for (let y = 0; y < nh; y++) {
    const sy0 = Math.floor(y * yRatio);
    const sy1 = Math.max(sy0 + 1, Math.min(h, Math.ceil((y + 1) * yRatio)));

    for (let x = 0; x < nw; x++) {
      const sx0 = Math.floor(x * xRatio);
      const sx1 = Math.max(sx0 + 1, Math.min(w, Math.ceil((x + 1) * xRatio)));

      let r = 0, g = 0, b = 0, a = 0, count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const i = (sy * w + sx) * 4;
          const alpha = data[i + 3] / 255;
          // 按 alpha 加权：透明的像素不该影响颜色
          r += data[i] * alpha;
          g += data[i + 1] * alpha;
          b += data[i + 2] * alpha;
          a += data[i + 3];
          count++;
        }
      }

      const o = (y * nw + x) * 4;
      const avgA = a / count;
      if (avgA > 0) {
        // 除回去，还原"未预乘"的颜色
        const alphaSum = (a / 255) || 1;
        out[o] = Math.min(255, Math.round(r / alphaSum));
        out[o + 1] = Math.min(255, Math.round(g / alphaSum));
        out[o + 2] = Math.min(255, Math.round(b / alphaSum));
      }
      out[o + 3] = Math.round(avgA);
    }
  }
  return { w: nw, h: nh, data: out };
}

// ---------------------------------------------------------------- PNG 编码

function crc32(buf) {
  let c;
  const table = crc32.table || (crc32.table = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })());
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng({ w, h, data }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // RGBA
  ihdr[10] = 0;  // compression
  ihdr[11] = 0;  // filter
  ihdr[12] = 0;  // interlace

  // 每行前加 filter byte（0 = none）
  const stride = w * 4;
  const raw = Buffer.alloc(h * (stride + 1));
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------- ICO 打包

function buildIco(images) {
  const n = images.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);      // reserved
  header.writeUInt16LE(1, 2);      // type: 1 = icon
  header.writeUInt16LE(n, 4);      // count

  let offset = 6 + n * 16;
  const dirs = [];
  const blobs = [];

  for (const { size, png } of images) {
    const d = Buffer.alloc(16);
    // 256 在 ICO 里要写 0（一个字节放不下 256）
    d[0] = size >= 256 ? 0 : size;
    d[1] = size >= 256 ? 0 : size;
    d[2] = 0;                       // 调色板色数
    d[3] = 0;                       // reserved
    d.writeUInt16LE(1, 4);          // color planes
    d.writeUInt16LE(32, 6);         // bits per pixel
    d.writeUInt32BE(0, 8);          // 占位，下面重写
    d.writeUInt32LE(png.length, 8); // size
    d.writeUInt32LE(offset, 12);    // offset
    dirs.push(d);
    blobs.push(png);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirs, ...blobs]);
}

// ---------------------------------------------------------------- main

const [, , input, output, sizeArg] = process.argv;
if (!input || !output) {
  console.error('用法：node scripts/make-ico.mjs <输入.png> <输出.ico> [16,24,32,48,64,128,256]');
  process.exit(1);
}

const sizes = (sizeArg || '16,24,32,48,64,128,256')
  .split(',')
  .map((s) => parseInt(s.trim(), 10))
  .filter((n) => Number.isFinite(n) && n > 0 && n <= 256);

const src = decodePng(fs.readFileSync(input));
console.log(`源图：${src.w}×${src.h}`);

const images = sizes.map((size) => {
  const scaled = resize(src, size, size);
  const png = encodePng(scaled);
  console.log(`  ${String(size).padStart(3)}×${String(size).padEnd(3)}  ${String(png.length).padStart(6)} 字节`);
  return { size, png };
});

const ico = buildIco(images);
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, ico);
console.log(`\n已生成：${output}  (${(ico.length / 1024).toFixed(1)} KB，${images.length} 种尺寸)`);

// 同时存一份 256 的 PNG 给 Linux / 文档用
const pngPath = output.replace(/\.ico$/i, '.png');
fs.writeFileSync(pngPath, images[images.length - 1].png);
console.log(`同时生成：${pngPath}`);
