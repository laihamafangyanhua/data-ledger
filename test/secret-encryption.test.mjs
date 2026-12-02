// API Key 加密存储测试
// 关键：encodeSecret/decodeSecret 是纯函数，注入 mock safeStorage 就能测，
// 不需要真起 Electron。钉死三件事：加密形态、老明文兼容、解不开不吐错值。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { encodeSecret, decodeSecret } from '../src/config.mjs';

// 可复现的假 safeStorage：异或 0x5a，够验证编解码链路
const mockStore = {
  encryptString(s) {
    return Buffer.from([...s].map((c) => c.charCodeAt(0) ^ 0x5a));
  },
  decryptString(buf) {
    return [...buf].map((b) => String.fromCharCode(b ^ 0x5a)).join('');
  },
};

test('encodeSecret：有 store 时写成 enc:v1: 前缀的密文', () => {
  const encoded = encodeSecret('sk-abc123', mockStore);
  assert.ok(encoded.startsWith('enc:v1:'), '密文必须有前缀');
  assert.ok(!encoded.includes('sk-abc123'), '密文不能含明文 Key');
  assert.equal(decodeSecret(encoded, mockStore), 'sk-abc123');
});

test('encodeSecret：空值直接存空，不加前缀', () => {
  assert.equal(encodeSecret('', mockStore), '');
  assert.equal(encodeSecret(null, mockStore), '');
});

test('encodeSecret：没有 store 时明文存储（非 Electron 降级）', () => {
  assert.equal(encodeSecret('sk-plain', null), 'sk-plain');
});

test('decodeSecret：老版本明文照读，升级不丢配置', () => {
  assert.equal(decodeSecret('sk-legacy', mockStore), 'sk-legacy');
  assert.equal(decodeSecret('sk-legacy', null), 'sk-legacy');
});

test('decodeSecret：密文在没有 store 的环境里返回 null，不当 Key 用', () => {
  const encoded = encodeSecret('sk-secret', mockStore);
  assert.equal(decodeSecret(encoded, null), null);
});

test('decodeSecret：密文损坏 / 换机器解不开时返回 null，不吐错值', () => {
  assert.equal(decodeSecret('enc:v1:!!!!not-base64!!!!', mockStore), null);
  const badStore = { decryptString: () => { throw new Error('wrong key'); } };
  const encoded = encodeSecret('sk-secret', mockStore);
  assert.equal(decodeSecret(encoded, badStore), null);
});

test('decodeSecret：null / 空串返回 null', () => {
  assert.equal(decodeSecret(null, mockStore), null);
  assert.equal(decodeSecret('', mockStore), null);
});

test('secret.json 的写入路径已改为原子写', () => {
  const src = fs.readFileSync(new URL('../src/config.mjs', import.meta.url), 'utf8');
  const i = src.indexOf('export function writeSecret');
  const chunk = src.slice(i, i + 900);
  assert.match(chunk, /\.tmp`/, '必须先写临时文件');
  assert.match(chunk, /renameSync/, '再原子替换');
});
