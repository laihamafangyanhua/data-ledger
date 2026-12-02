// 诊断包单测
//
// 诊断包是"发给别人看"的文件，唯一不可谈判的要求：**绝不能带凭证**。
// 所以这里的主测试是"把 secret.json 写进去，然后确认诊断包里搜不到明文"。
//
// 其余验证：结构完整、自检结论正确、导出的文件能被 JSON.parse。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collect, exportDiagnose, selfCheck } from '../src/diagnose.mjs';
import { SECRET_PATH, writeSecret } from '../src/config.mjs';
import { savePosts, setPlatformState } from '../src/db/index.mjs';

// ---------------------------------------------------- 结构完整性

test('collect：顶层字段齐全', () => {
  const d = collect();
  for (const k of ['generatedAt', 'note', 'env', 'db', 'platforms', 'config', 'backups', 'logs']) {
    assert.ok(k in d, `诊断包缺字段 ${k}`);
  }
});

test('collect：带明确的"可安全发送"说明', () => {
  const d = collect();
  assert.match(d.note, /不含任何登录凭证/);
});

test('collect：环境信息包含 Node 版本和平台', () => {
  const d = collect();
  assert.match(d.env.node, /^v\d+\./);
  assert.ok(['win32', 'darwin', 'linux'].includes(d.env.platform));
  assert.ok(d.env.cpus > 0, 'CPU 核数应大于 0');
  assert.ok(d.env.totalMemMB > 0);
});

test('collect：数据库信息包含表清单和行数', () => {
  const d = collect();
  assert.ok(Array.isArray(d.db.tables));
  assert.ok(d.db.tables.includes('posts'));
  assert.ok(d.db.tables.includes('post_stats'));
  assert.equal(typeof d.db.counts.posts, 'number');
  assert.equal(typeof d.db.counts.postStats, 'number');
});

test('collect：平台列表只有布尔和文本，没有凭证类字段', () => {
  const d = collect();
  for (const p of d.platforms) {
    if (p.error) continue;
    assert.equal(typeof p.loggedIn, 'boolean');
    assert.ok(!('cookie' in p) && !('token' in p) && !('password' in p));
  }
});

test('collect：配置里只报"配没配"，不报 key 值', () => {
  const d = collect();
  assert.equal(typeof d.config.llm.apiKeyConfigured, 'boolean');
  assert.ok(!('apiKey' in d.config.llm), '配置里不该出现 apiKey 字段');
  assert.ok(!('llmApiKey' in d.config.llm));
});

test('collect：日志最多 80 条，不会无限增长', () => {
  const d = collect();
  assert.ok(d.logs.length <= 80);
});

// ---------------------------------------------------- 凭证零泄漏（核心）

test('collect：写入真 key 后，诊断包里搜不到明文', () => {
  const CANARY = 'sk-CANARY-DO-NOT-LEAK-9f8e7d6c5b4a';
  const backup = fs.existsSync(SECRET_PATH) ? fs.readFileSync(SECRET_PATH, 'utf8') : null;
  try {
    writeSecret('llmApiKey', CANARY);
    const json = JSON.stringify(collect());
    assert.ok(!json.includes(CANARY), '诊断包泄漏了 API Key 明文！');
    assert.ok(!json.includes('CANARY'), '诊断包出现了 key 的任何片段');
  } finally {
    // 还原，别把测试用的假 key 留在用户机器上
    if (backup != null) fs.writeFileSync(SECRET_PATH, backup, 'utf8');
    else fs.rmSync(SECRET_PATH, { force: true });
  }
});

test('collect：不会出现 cookie / token / Bearer / password 等敏感字样带值', () => {
  const json = JSON.stringify(collect());
  // 允许出现这些词本身（比如说明文字），但不允许出现"词: 值"的赋值形态
  const suspicious = [
    /"cookie"\s*:\s*"[^"]{8,}"/i,
    /"token"\s*:\s*"[^"]{8,}"/i,
    /"password"\s*:\s*"[^"]{8,}"/i,
    /"sessionid"\s*:\s*"[^"]{8,}"/i,
    /Bearer\s+[A-Za-z0-9._-]{20,}/,
    /sk-[A-Za-z0-9]{20,}/,
  ];
  for (const re of suspicious) {
    assert.ok(!re.test(json), `诊断包疑似含凭证，匹配：${re}`);
  }
});

test('collect：不含 Chrome profile 路径（那是登录态所在）', () => {
  const json = JSON.stringify(collect());
  assert.ok(!/chrome-profile/i.test(json), '不该出现 chrome-profile 路径');
});

// ---------------------------------------------------- 真实数据反映

test('collect：写进数据后，行数能反映出来', () => {
  const pid = `diag-${Date.now()}`;
  savePosts('wechat', [
    { postId: pid, title: '诊断测试文章', kind: 'article', views: 77, likes: 1, comments: 0, favorites: 2, shares: null },
  ]);
  const d = collect();
  assert.ok(d.db.counts.posts >= 1);
  assert.ok(d.db.counts.postStats >= 1);
});

test('collect：平台报错会出现在 platforms[].lastError', () => {
  setPlatformState('wechat', { error: '页面结构可能已改版' });
  try {
    const d = collect();
    const w = d.platforms.find((p) => p.id === 'wechat');
    assert.ok(w);
    assert.equal(w.lastError, '页面结构可能已改版');
  } finally {
    setPlatformState('wechat', { error: null });
  }
});

// ---------------------------------------------------- 导出

test('exportDiagnose：产出的文件能被 JSON.parse，且不含凭证', () => {
  const r = exportDiagnose();
  assert.equal(r.ok, true, r.error);
  try {
    assert.ok(fs.existsSync(r.file));
    assert.match(path.basename(r.file), /^diagnose-\d{8}-\d{6}\.json$/);
    const parsed = JSON.parse(fs.readFileSync(r.file, 'utf8'));
    assert.ok(parsed.generatedAt);
    assert.ok(parsed.env.node);
    assert.ok(r.bytes > 200);
  } finally {
    fs.rmSync(r.file, { force: true });
  }
});

// ---------------------------------------------------- 自检

test('selfCheck：结构完整，结论非空', () => {
  const s = selfCheck();
  assert.equal(typeof s.ok, 'boolean');
  assert.ok(typeof s.summary === 'string' && s.summary.length > 0);
  assert.ok(Array.isArray(s.checks) && s.checks.length >= 4);
  for (const c of s.checks) {
    assert.ok(['ok', 'warn', 'bad'].includes(c.level), `非法的 level：${c.level}`);
    assert.ok(typeof c.name === 'string' && c.name);
    assert.ok(typeof c.detail === 'string');
  }
});

test('selfCheck：Node 版本这一项必须是 ok（跑起来就说明够版本）', () => {
  const s = selfCheck();
  const c = s.checks.find((x) => x.name === 'Node 版本');
  assert.ok(c);
  assert.equal(c.level, 'ok');
});

test('selfCheck：数据库这一项必须是 ok', () => {
  const s = selfCheck();
  const c = s.checks.find((x) => x.name === '数据库');
  assert.ok(c);
  assert.equal(c.level, 'ok', `数据库检查失败：${c.detail}`);
});

test('selfCheck：有 bad 时 ok 为 false', () => {
  const s = selfCheck();
  const hasBad = s.checks.some((c) => c.level === 'bad');
  assert.equal(s.ok, !hasBad);
});

test('selfCheck：未登录的平台给出 warn 而不是 bad（不是故障，是待办）', () => {
  const s = selfCheck();
  // "未登录" 的判定条件是 detail 里明确说要扫码。
  // 已登录的平台 detail 是"已登录"，采集失败的是另一类 detail，不会被这条命中。
  const notLoggedIn = s.checks.filter((c) => /需要扫码/.test(c.detail));
  for (const c of notLoggedIn) {
    assert.equal(c.level, 'warn', `${c.name} 未登录不该算故障`);
  }
});

test('selfCheck：结论文案和实际统计一致', () => {
  const s = selfCheck();
  const bad = s.checks.filter((c) => c.level === 'bad').length;
  const warn = s.checks.filter((c) => c.level === 'warn').length;
  if (bad) assert.match(s.summary, new RegExp(`^${bad} 项有问题`));
  else if (warn) assert.match(s.summary, new RegExp(`^${warn} 项待处理`));
  else assert.equal(s.summary, '全部正常');
});
