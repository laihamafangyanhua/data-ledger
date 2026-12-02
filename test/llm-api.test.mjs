// 大模型接口层：地址归一化 / SSE 切分 / 各供应商思考参数
//
// 这三块都是 2026-12-02 修过的真实故障点：
//   · 地址少 /v1、多粘了 /chat/completions → 404
//   · 网关吐 CRLF，split('\n\n') 永远切不开 → "模型返回空内容"
//   · 所有供应商都发 Anthropic 风格 thinking → 通义/豆包/智谱 400
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBaseURL, sseSplit, effortParams, PROFILES } from '../src/chat.mjs';

test('normalizeBaseURL：只给域名时按供应商预置补 /v1', () => {
  assert.equal(normalizeBaseURL('https://api.deepseek.com', PROFILES.deepseek), 'https://api.deepseek.com/v1');
  assert.equal(normalizeBaseURL('https://api.deepseek.com/', PROFILES.deepseek), 'https://api.deepseek.com/v1');
});

test('normalizeBaseURL：去掉尾部斜杠和误粘的端点', () => {
  assert.equal(normalizeBaseURL('https://api.deepseek.com/v1/', PROFILES.deepseek), 'https://api.deepseek.com/v1');
  assert.equal(
    normalizeBaseURL('https://api.deepseek.com/v1/chat/completions', PROFILES.deepseek),
    'https://api.deepseek.com/v1'
  );
  assert.equal(
    normalizeBaseURL('https://dashscope.aliyuncs.com/compatible-mode/v1/models', PROFILES.qwen),
    'https://dashscope.aliyuncs.com/compatible-mode/v1'
  );
});

test('normalizeBaseURL：自定义地址不瞎补路径', () => {
  assert.equal(normalizeBaseURL('https://my-gateway.example.com/openai', PROFILES.custom), 'https://my-gateway.example.com/openai');
  assert.equal(normalizeBaseURL('', PROFILES.deepseek), '');
});

test('sseSplit：LF 正常切，半个事件留在 rest', () => {
  const r = sseSplit('data: {"a":1}\n\ndata: {"b":2}\n\ndata: {"c"');
  assert.deepEqual(r.events, ['data: {"a":1}', 'data: {"b":2}']);
  assert.equal(r.rest, 'data: {"c"');
});

test('sseSplit：CRLF 也认（网关最常见的坑）', () => {
  const r = sseSplit('data: {"a":1}\r\n\r\ndata: {"b":2}\r\n\r\n');
  assert.deepEqual(r.events, ['data: {"a":1}', 'data: {"b":2}']);
  assert.equal(r.rest, '');
});

test('sseSplit：\\r 和 \\n 被切在两个 chunk 之间时不能误判事件结束', () => {
  const first = sseSplit('data: {"a":1}\r');
  assert.deepEqual(first.events, []);
  const second = sseSplit(first.rest + '\n\r\n');
  assert.deepEqual(second.events, ['data: {"a":1}']);
});

test('effortParams：通义只对 qwen3 / qwq 发 enable_thinking', () => {
  assert.deepEqual(effortParams('medium', 'thinking', { provider: 'qwen', model: 'qwen3-235b-a22b' }), {
    enable_thinking: true,
    thinking_budget: 4096,
  });
  assert.deepEqual(effortParams('off', 'thinking', { provider: 'qwen', model: 'qwen3-235b-a22b' }), {
    enable_thinking: false,
  });
  assert.deepEqual(effortParams('high', 'thinking', { provider: 'qwen', model: 'qwen-plus' }), {});
});

test('effortParams：豆包 / 智谱用 thinking.type，不带 budget_tokens', () => {
  assert.deepEqual(effortParams('medium', 'thinking', { provider: 'doubao', model: 'doubao-seed-1-6-250615' }), {
    thinking: { type: 'enabled' },
  });
  assert.deepEqual(effortParams('off', 'thinking', { provider: 'zhipu', model: 'glm-4.6' }), {
    thinking: { type: 'disabled' },
  });
});

test('effortParams：思考型模型 / 不传档位保持空对象', () => {
  assert.deepEqual(effortParams('high', 'none', { provider: 'deepseek', model: 'deepseek-reasoner' }), {});
  assert.deepEqual(effortParams('off', 'reasoning_effort', { provider: 'custom', model: 'o3' }), {});
  assert.deepEqual(effortParams('low', 'reasoning_effort', { provider: 'custom', model: 'o3' }), {
    reasoning_effort: 'low',
  });
});
