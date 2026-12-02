// 本地服务安全加固测试
// 钉死两件事：Host/Origin 校验（DNS rebinding 防护）、baseURL 白名单（Key 外带防护）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { validateBaseURL } from '../src/chat.mjs';

const SERVER = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');

// ---------------------------------------------------------------- Host / Origin

test('服务端检查 Host 头，拒绝非本机域名', () => {
  assert.match(SERVER, /function checkLocalRequest/, '必须有统一的本地请求检查');
  const i = SERVER.indexOf('function checkLocalRequest');
  const chunk = SERVER.slice(i, i + 1800);
  assert.match(chunk, /ALLOWED_HOSTS/, '必须用白名单判断');
  assert.match(SERVER, /ALLOWED_HOSTS = new Set\(\[[^\]]*'127\.0\.0\.1'[^\]]*'localhost'/, '白名单必须包含 127.0.0.1 与 localhost');
  assert.match(chunk, /拒绝访问：Host/, '拒绝时要有明确提示');
});

test('写接口检查 Origin，但放行 Electron 的 null origin', () => {
  const i = SERVER.indexOf('function checkLocalRequest');
  const chunk = SERVER.slice(i, i + 1800);
  assert.match(chunk, /req\.headers\.origin/, '必须读 Origin');
  assert.match(chunk, /origin !== 'null'/, '必须放行 file:// 页面的 null origin');
  assert.match(chunk, /拒绝访问：请求来源/, '拒绝时要有明确提示');
});

test('每个请求都过 checkLocalRequest', () => {
  const i = SERVER.indexOf('const server = http.createServer');
  const chunk = SERVER.slice(i, i + 400);
  assert.match(chunk, /checkLocalRequest\(req, res\)/, '入口必须调用检查');
});

// ---------------------------------------------------------------- baseURL

test('validateBaseURL：https 任意域名放行', () => {
  for (const u of [
    'https://api.deepseek.com/v1',
    'https://dashscope.aliyuncs.com/compatible-mode/v1',
    'https://my-gateway.example.com/v1',
  ]) {
    assert.equal(validateBaseURL(u).ok, true, `${u} 应该放行`);
  }
});

test('validateBaseURL：http 只允许本机（Ollama / 本地代理）', () => {
  assert.equal(validateBaseURL('http://127.0.0.1:11434/v1').ok, true);
  assert.equal(validateBaseURL('http://localhost:8080/v1').ok, true);
  const bad = validateBaseURL('http://attacker.example.com/v1');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /https/);
});

test('validateBaseURL：拒绝非 http(s) 协议和 URL 里的凭据', () => {
  assert.equal(validateBaseURL('file:///etc/passwd').ok, false);
  assert.equal(validateBaseURL('ftp://example.com').ok, false);
  assert.equal(validateBaseURL('javascript:alert(1)').ok, false);
  assert.equal(validateBaseURL('https://user:pass@evil.com/v1').ok, false);
  assert.equal(validateBaseURL('不是地址').ok, false);
});

test('validateBaseURL：空值放行（交给"没配置"分支处理）', () => {
  assert.equal(validateBaseURL('').ok, true);
  assert.equal(validateBaseURL(null).ok, true);
});

test('saveLlmConfig 写入前校验 baseURL', async () => {
  const src = fs.readFileSync(new URL('../src/chat.mjs', import.meta.url), 'utf8');
  const i = src.indexOf('export function saveLlmConfig');
  const chunk = src.slice(i, i + 1800);
  assert.match(chunk, /validateBaseURL\(v\)/, '保存配置前必须校验');
  assert.match(chunk, /throw new Error/, '非法地址必须抛错');
});

test('testConnection 防止用已存 Key 打陌生地址（外带攻击）', async () => {
  const src = fs.readFileSync(new URL('../src/chat.mjs', import.meta.url), 'utf8');
  const i = src.indexOf('export async function testConnection');
  const chunk = src.slice(i, i + 1600);
  assert.match(chunk, /tempKey/, '必须区分临时 Key 和已存 Key');
  assert.match(chunk, /接口地址与已保存地址不一致/, '必须拒绝外带');
  assert.match(chunk, /validateBaseURL\(rawBase\)/, '测试前也要校验地址');
});
