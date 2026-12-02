// AI 解读 UI 接线测试：/api/analyze 从死接口变成有入口的功能

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test('insights 模块导出 aiInsightSection，渲染按钮与结果', () => {
  const src = read('../ui/insights.mjs');
  assert.match(src, /export function aiInsightSection/);
  const i = src.indexOf('export function aiInsightSection');
  const chunk = src.slice(i);
  assert.match(chunk, /btn-ai-insight/, '必须有生成解读按钮');
  assert.match(chunk, /ai-text/, '必须显示解读文本');
  assert.match(chunk, /ai-warning/, '必须显示审计警告');
  assert.match(chunk, /ai-context/, '必须提供可核对的模型输入');
  assert.match(chunk, /数字仍以量化分析为准/, '必须声明数字优先级');
});

test('overviewPage 接入 aiState', () => {
  const src = read('../ui/views.mjs');
  assert.match(src, /aiInsightSection\(aiState\)/, '总览页必须渲染 AI 解读卡');
  assert.match(src, /overviewPage\(\{[^}]*aiState/, 'overviewPage 必须接受 aiState');
});

test('app.js 绑定按钮并调用 /api/analyze', () => {
  const src = read('../ui/app.js');
  assert.match(src, /#btn-ai-insight.*addEventListener.*runAiInsight/s, '按钮必须绑定 handler');
  const i = src.indexOf('async function runAiInsight');
  assert.ok(i > 0, '必须有 runAiInsight');
  const chunk = src.slice(i, i + 900);
  assert.match(chunk, /fetch\('\/api\/analyze'/, '必须打 /api/analyze');
  assert.match(chunk, /warning/, '必须透传 warning');
  assert.match(chunk, /context/, '必须透传 context 供核对');
});

test('换区间时清掉旧解读，避免拿旧数据解释新区间', () => {
  const src = read('../ui/app.js');
  assert.match(src, /AI_INSIGHT = null; \/\/ 区间变了/, '区间变化必须清空解读结果');
});
