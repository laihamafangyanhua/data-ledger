// 对话配置缓存回归测试
//
// 用户实测（2026-12-02 1.1.7）：设置页点「测试连接」通了、也保存了，
// 但一对话就被踢回设置页。根因是设置页和对话页互斥（设置页不挂 chat），
// 而 chat 里的 llmCfg 是模块级缓存，启动后缓存了 configured=false 的旧对象；
// 在设置页保存新 Key 后 SETTINGS 换了，llmCfg 却没跟着刷新。
//
// 这里用静态接线断言钉死两件事：
//   1. send() 每次都重新读配置，不直接信任旧缓存
//   2. 保存设置成功后主动调用 chat.refreshConfig()

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const chatSrc = fs.readFileSync(path.join(ROOT, 'ui/chat.mjs'), 'utf8');
const appSrc = fs.readFileSync(path.join(ROOT, 'ui/app.js'), 'utf8');

function extractFunction(src, name) {
  const i = src.indexOf(`async function ${name}(`);
  if (i < 0) return '';
  let depth = 0;
  let started = false;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') { depth++; started = true; }
    else if (src[j] === '}') { depth--; if (started && depth === 0) return src.slice(i, j + 1); }
  }
  return '';
}

test('send() 每次发送前重新读配置，不用旧缓存直接判定', () => {
  const body = extractFunction(chatSrc, 'send');
  assert.ok(body, '找不到 send()');
  assert.match(
    body,
    /llmCfg\s*=\s*await\s+ensureSettings\(\)/,
    'send() 必须每次重新 ensureSettings()，不能只用缓存的 llmCfg'
  );
  // 未配置时必须先打 /api/llm-config 复核，而不是直接跳设置
  const jumpIdx = body.indexOf('onNeedSettings?.()');
  const freshIdx = body.indexOf('/api/llm-config');
  assert.ok(jumpIdx > 0, '未配置时仍应提供去设置的入口');
  assert.ok(freshIdx > 0 && freshIdx < jumpIdx, '跳设置前必须先向服务端复核最新配置');
});

test('chat 导出 refreshConfig()，并在其中丢弃旧缓存', () => {
  assert.match(chatSrc, /async function refreshConfig\(\)/, '缺少 refreshConfig()');
  const body = extractFunction(chatSrc, 'refreshConfig');
  assert.match(body, /llmCfg\s*=\s*await\s+ensureSettings\(\)/, 'refreshConfig() 必须重新读配置');
  assert.match(body, /fetch\('\/api\/llm-config'\)/, 'refreshConfig() 必须向服务端取最新配置');
  assert.match(chatSrc, /return\s*\{[^}]*refreshConfig/s, 'refreshConfig() 必须导出给 app.js');
});

test('保存设置成功后主动刷新 chat 配置缓存', () => {
  // 找到 btn-save-settings 的点击处理
  const i = appSrc.indexOf("$('#btn-save-settings')");
  assert.ok(i > 0, '找不到保存设置按钮');
  const chunk = appSrc.slice(i, i + 3000);
  const end = chunk.indexOf("$('#btn-backup')");
  const handler = end > 0 ? chunk.slice(0, end) : chunk;
  assert.match(
    handler,
    /chat\.refreshConfig\?\.\(\)|chat\.refreshConfig\(\)/,
    '保存设置后必须调用 chat.refreshConfig()，否则对话会拿旧配置被踢到设置页'
  );
});

test('测试连接成功后提示用户保存（临时 Key 不落盘）', () => {
  const i = appSrc.indexOf("$('#btn-test-llm')");
  assert.ok(i > 0, '找不到测试连接按钮');
  const chunk = appSrc.slice(i, i + 2200);
  assert.match(
    chunk,
    /保存设置.*才.*生效|记得点「保存设置」/,
    '测试连接用临时 Key 不落盘，成功后必须提示用户保存'
  );
});
