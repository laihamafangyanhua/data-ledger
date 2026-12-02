// 大模型解释层单测
//
// 这一层的价值不在"能不能调通 API"，而在**防幻觉的那几条约束真的生效了**。
// 所以测试重点：
//   1. buildContext 绝不把 null 写成 0（这是最要命的一条）
//   2. buildContext 会明确告诉模型"这些平台没采到，不是零"
//   3. buildContext 超长会截断，不会把整库数据塞给模型
//   4. auditOutput 能拦住：自己算百分比 / 编因果 / 给清单 / 超长
//   5. 没配 key 且不是本地模型时，明确报错而不是静默失败

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { buildContext, auditOutput, SYSTEM_PROMPT, explain } from '../src/llm.mjs';

// ---------------------------------------------------- 造一份典型的 overview

function makeOverview(over = {}) {
  return {
    day: '2026-11-30',
    dataUntil: '2026-11-30T10:00:00.000Z',
    cards: {
      views: { value: 20848, label: '播放 / 阅读', gain: 1200 },
      followers: { value: 20348, label: '粉丝总数', gain: 35 },
      rate: { value: 0.0523, label: '互动率', formatted: '5.2%' },
    },
    interactions: 1090,
    platforms: [
      { platform: 'douyin', name: '抖音', views: 15000, share: 0.7194, shareText: '71.9%', enabled: true },
      { platform: 'wechat', name: '公众号', views: 3848, share: 0.1845, shareText: '18.5%', enabled: true },
      { platform: 'xhs', name: '小红书', views: 2000, share: 0.0959, shareText: '9.6%', enabled: true },
    ],
    missing: [],
    ...over,
  };
}

const TREND = [
  { day: '2026-11-01', total: 18000 },
  { day: '2026-11-15', total: 19500 },
  { day: '2026-11-30', total: 20848 },
];

const TOP_POSTS = [
  { platform: '抖音', title: '打工人养胃指南', views: 8000, likes: 600, comments: 90, rateText: '8.6%' },
];

// ---------------------------------------------------- buildContext

test('上下文：正常数据里包含三卡数字', () => {
  const text = buildContext({ overview: makeOverview(), trend: TREND, topPosts: TOP_POSTS });
  assert.match(text, /20848/);
  assert.match(text, /20348/);
  assert.match(text, /5\.2%/);
  assert.match(text, /统计日期】2026-11-30/);
});

test('上下文：明确告诉模型"不要重新计算"', () => {
  const text = buildContext({ overview: makeOverview(), trend: TREND, topPosts: TOP_POSTS });
  assert.match(text, /不要重新计算/);
});

test('上下文：null 写成"未采到"，绝不写成 0', () => {
  const ov = makeOverview();
  ov.cards.views.value = null;
  ov.cards.views.gain = null;
  const text = buildContext({ overview: ov, trend: [], topPosts: [] });
  assert.match(text, /播放\/阅读总量：未采到/);
  assert.match(text, /无法计算/);
  // 不能出现"播放/阅读总量：0"
  assert.ok(!/播放\/阅读总量：0\b/.test(text), '不得把缺失值渲染成 0');
});

test('上下文：缺失平台单独列出，并提示"不是零播放"', () => {
  const ov = makeOverview({
    missing: [{ platform: 'channels', name: '视频号', lastError: '登录失效：未登录' }],
  });
  const text = buildContext({ overview: ov, trend: [], topPosts: [] });
  assert.match(text, /本次没有采到数据的平台/);
  assert.match(text, /视频号/);
  assert.match(text, /不是"零播放"/);
});

test('上下文：作品只取前 5 条，避免上下文爆掉', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({
    platform: '抖音',
    title: `作品${i + 1}`,
    views: 1000 - i,
    likes: 10,
    comments: 1,
    rateText: '1.1%',
  }));
  const text = buildContext({ overview: makeOverview(), trend: [], topPosts: many });
  assert.match(text, /作品1/);
  assert.match(text, /作品5/);
  assert.ok(!/作品6/.test(text), '第 6 条以后不该进上下文');
});

test('上下文：趋势只给首末和峰值，不给每日明细', () => {
  const text = buildContext({ overview: makeOverview(), trend: TREND, topPosts: [] });
  assert.match(text, /区间首日总播放：18000/);
  assert.match(text, /区间末日总播放：20848/);
  assert.match(text, /区间峰值：20848（2026-11-30）/);
});

test('上下文：趋势不足 2 天时不出趋势段', () => {
  const text = buildContext({ overview: makeOverview(), trend: [{ day: '2026-11-30', total: 100 }], topPosts: [] });
  assert.ok(!/趋势概况/.test(text));
});

test('上下文：超长会截断并留标记', () => {
  // 造一堆长标题把上下文撑爆（5 条 × 800 字 = 4000 字，超过默认 3000 上限）
  const longPosts = Array.from({ length: 5 }, () => ({
    platform: '抖音',
    title: '标'.repeat(800),
    views: 1,
    likes: 1,
    comments: 1,
    rateText: '1%',
  }));
  const text = buildContext({ overview: makeOverview(), trend: TREND, topPosts: longPosts });
  assert.match(text, /上下文已截断/);
  // 截断后总长度不应该远超配置上限（3000）+ 标记本身的几个字
  assert.ok(text.length < 3200, `截断后仍然过长：${text.length}`);
});

test('上下文：platformStatus 里的采集异常会被带出来', () => {
  const text = buildContext({
    overview: makeOverview(),
    trend: [],
    topPosts: [],
    platformStatus: [{ name: '小红书', last_error: '页面结构可能已改版' }],
  });
  assert.match(text, /采集异常的平台/);
  assert.match(text, /页面结构可能已改版/);
});

// ---------------------------------------------------- SYSTEM_PROMPT

test('系统提示词：六条硬约束都在', () => {
  assert.match(SYSTEM_PROMPT, /不允许做任何加减乘除/);
  assert.match(SYSTEM_PROMPT, /没有采到/);
  assert.match(SYSTEM_PROMPT, /不要编造原因/);
  assert.match(SYSTEM_PROMPT, /不要给建议清单/);
  assert.match(SYSTEM_PROMPT, /150 字以内/);
});

// ---------------------------------------------------- auditOutput：越界拦截

test('审计：正常的一段话能过', () => {
  const r = auditOutput('今天总播放 20848，比昨天多了 1200，主要来自抖音。公众号和昨天差不多。');
  assert.equal(r.ok, true);
  assert.deepEqual(r.issues, []);
});

test('审计：空输出不过', () => {
  const r = auditOutput('   ');
  assert.equal(r.ok, false);
  assert.ok(r.issues.includes('输出为空'));
});

test('审计：自己算百分比要拦', () => {
  const r = auditOutput('播放量增长了 12.5%，说明内容更受欢迎了。');
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((s) => /百分比/.test(s)));
});

test('审计：编造因果要拦（因为…所以）', () => {
  const r = auditOutput('因为发布了新视频，所以播放量上涨。');
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((s) => /因果关系/.test(s)));
});

test('审计：编造因果要拦（由于…导致）', () => {
  const r = auditOutput('由于周末流量好，导致了整体上涨。');
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((s) => /因果关系/.test(s)));
});

test('审计："证明"这种断言要拦', () => {
  const r = auditOutput('这证明选题方向是对的。');
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((s) => /因果关系/.test(s)));
});

test('审计：建议清单要拦（建议：）', () => {
  const r = auditOutput('建议：多发几条，调整发布时间。');
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((s) => /清单/.test(s)));
});

test('审计：编号列表要拦', () => {
  const r = auditOutput('1. 提高更新频率\n2. 优化标题');
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((s) => /清单/.test(s)));
});

test('审计：超长要拦', () => {
  const r = auditOutput('数'.repeat(500));
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((s) => /过长/.test(s)));
});

test('审计：只说观察不说因果的对比不算越界', () => {
  // "比昨日高" 是观察，"因为…所以" 才是因果。这条要能过
  const r = auditOutput('抖音播放比昨日高，公众号基本持平，小红书略低。');
  assert.equal(r.ok, true);
});

// ---------------------------------------------------- explain：配置缺失时的行为

test('调用：没配 key 且不是本地模型时，直接给明确错误', async () => {
  // 默认配置是 deepseek 云端，本机没有 secret.json 里的 key
  const r = await explain('测试上下文');
  // 有两种可能：本机恰好配了 key（那就不是这个分支），或者报错
  if (!r.ok) {
    assert.match(r.error, /API Key|余额|超时|连不上|接口/);
  }
});

test('调用：AI 解读和模型列表使用已保存配置，临时 Key 不落盘', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-llm-'));
  try {
    const script = `
      import http from 'node:http';
      const { writeSecret } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'src/config.mjs')).href)});
      const { saveLlmConfig, listModels } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'src/chat.mjs')).href)});
      const { explain } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'src/llm.mjs')).href)});
      const auth = [];
      const models = [];
      const server = http.createServer((req, res) => {
        auth.push(req.headers.authorization || '');
        if (req.url === '/v1/models') {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ data: [{ id: 'remote-model' }] }));
          return;
        }
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          models.push(JSON.parse(body).model);
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ choices: [{ message: { content: '今天总播放 100，和昨天差不多。' } }], usage: {} }));
        });
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        writeSecret('llmApiKey', 'saved-key');
        saveLlmConfig({ provider: 'custom', baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'saved-model' });
        const analyzed = await explain('测试上下文');
        const listed = await listModels({ apiKey: 'temporary-key' });
        console.log(JSON.stringify({ analyzed, listed, auth, models }));
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, LEDGER_DATA: dir },
      encoding: 'utf8',
      timeout: 15000,
    });
    const r = JSON.parse(out.trim());
    assert.equal(r.analyzed.ok, true);
    assert.deepEqual(r.models, ['saved-model']);
    assert.deepEqual(r.auth, ['Bearer saved-key', 'Bearer temporary-key']);
    assert.equal(r.listed.source, 'remote');
    assert.ok(r.listed.models.includes('remote-model'));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'secret.json'), 'utf8')).llmApiKey, 'saved-key');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('调用：本地模型地址不需要 key（不会被"没配 key"挡住）', async () => {
  // 指向一个必然连不上的本地端口，验证它走到了"连不上"而不是"没配 key"
  const { config } = await import('../src/config.mjs');
  const orig = config.llm.baseURL;
  config.llm.baseURL = 'http://127.0.0.1:59999/v1';
  try {
    const r = await explain('测试上下文', { timeout: 1500 });
    assert.equal(r.ok, false);
    assert.ok(!/还没配置/.test(r.error), `本地模型不该被 key 挡住，实际：${r.error}`);
    assert.match(r.error, /连不上|超时/);
  } finally {
    config.llm.baseURL = orig;
  }
});
