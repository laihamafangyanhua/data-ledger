// P1 健壮性回归（2026-12-02 开源前体检）
// 钉死本轮修的几条：配置损坏不崩、原子写、粉丝 null 不出现 "+–"、
// chatStream 支持外部取消信号、诊断包不泄露本机路径。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

test('chatStream 接受 signal 参数，且取消时不误报超时', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/chat.mjs'), 'utf8');
  assert.match(src, /export async function chatStream\([^\n]*signal\s*=\s*null/, 'chatStream 必须接受外部 signal');
  assert.match(src, /signal\.addEventListener\('abort'/, '必须监听外部 abort');
  assert.match(src, /signal\?\.aborted[\s\S]{0,80}请求已取消/, '取消要报「请求已取消」，不是超时');
  assert.match(src, /signal\.removeEventListener\('abort'/, 'finally 里要移除监听，避免泄漏');
});

test('服务端把客户端断连信号透传给 chatStream', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/server.mjs'), 'utf8');
  const i = src.indexOf("p === '/api/chat'");
  assert.ok(i > 0);
  const chunk = src.slice(i, i + 2600);
  assert.match(chunk, /req\.on\('close'/, '必须监听客户端断开');
  assert.match(chunk, /signal: clientAbort\.signal/, '必须把信号传给 chatStream');
  assert.match(chunk, /res\.destroyed/, 'emit 必须检查响应已销毁');
});

test('load() 有请求序号，过期响应被丢弃', () => {
  const src = fs.readFileSync(path.join(ROOT, 'ui/app.js'), 'utf8');
  const i = src.indexOf('async function load(quiet');
  assert.ok(i > 0);
  const chunk = src.slice(i, i + 2200);
  assert.match(chunk, /const seq = \+\+loadSeq/, '每次 load 必须自增序号');
  assert.match(chunk, /seq !== loadSeq/, '必须丢弃过期响应');
  assert.ok((chunk.match(/seq !== loadSeq/g) || []).length >= 2, '至少在赋值前后各核一次');
});

test('用户配置解析失败时退回默认值，不让程序起不来', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/config.mjs'), 'utf8');
  const i = src.indexOf('let user = {}');
  assert.ok(i > 0);
  const chunk = src.slice(i, i + 500);
  assert.match(chunk, /try \{[\s\S]*readJson\(USER_CONFIG_PATH\)[\s\S]*\} catch/, '用户配置读取必须有 try/catch');
  assert.match(chunk, /解析失败/, '要有明确的控制台告警');
});

test('用户配置写入是原子的（临时文件 + rename）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/config.mjs'), 'utf8');
  const i = src.indexOf('export function saveUserConfig');
  const chunk = src.slice(i, i + 900);
  assert.match(chunk, /\.tmp`/, '必须先写临时文件');
  assert.match(chunk, /renameSync/, '再用 rename 原子替换');
});

test('buildChatContext 里粉丝变化不会显示 "+–"', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/chat.mjs'), 'utf8');
  assert.match(src, /function signed\(v\)/, '必须有带符号格式化函数');
  assert.ok(!/\>= 0 \? '\+' : ''\}\$\{[^}]*\?\? '–'/.test(src), '不能再出现 + 与 – 拼接的旧写法');
  const i = src.indexOf('function signed');
  const chunk = src.slice(i, i + 160);
  assert.match(chunk, /v == null[\s\S]*?'–'/, 'null 应显示破折号且不加号');
});

test('诊断包不输出本机绝对路径', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/diagnose.mjs'), 'utf8');
  assert.match(src, /path: '<DATA_DIR>\/app\.db'/, '数据库路径要替换为占位符');
  assert.ok(!/backups: \{ dir: backupDir/.test(src), '备份目录不能原样输出');
  assert.match(src, /note: '本文件不含任何登录凭证/, '可安全发送的声明要保留');
});

test('打包配置排除 _archive 与 deliverables', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const files = pkg.build.files || [];
  assert.ok(files.includes('!_archive/**/*'), '打包必须排除 _archive（含调试登录态副本）');
  assert.ok(files.includes('!deliverables/**/*'), '打包必须排除审查报告');
});
