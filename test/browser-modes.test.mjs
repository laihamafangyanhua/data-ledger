// 浏览器模式测试：采集后台跑，登录才弹窗
//
// ============================================================================
// 这个文件钉住一个真实的用户投诉
// ============================================================================
//
// 用户原话：
//   "点击采集的话浏览器出来抖音，我还没扫码，然后它就顶掉了，
//    又弹出了公众号，我还刚要扫码，它又顶掉了……
//    一次性触发四个还有点问题"
//
// 根因：
//   手动采集走的是 `browser.launch({ headless: false, foreground: true })`
//   —— 有头、抢焦点的 Chrome。然后 collectAll() 串行跑四个平台，
//   每个平台 checkLogin 都 browser.open() 打开自己的页面。
//   于是在同一个可见窗口里：抖音→公众号→小红书→视频号一个接一个切，
//   用户看着就是"互相顶掉"。
//
// 修复后的规则：
//   1. 采集永远无头（headless=true），一个窗口都不弹
//   2. 登录才有头，且只在用户主动点某个平台「去登录」时发生，一次一个
//   3. 登录窗口**不抢前台**（foreground: false），只在任务栏闪一下
//   4. 登录是一个自动收尾的会话：后台轮询 checkLogin，成功就自动关窗，
//      用户不需要回来点"扫完了关闭"
//   5. 两种模式共用一个 Chrome 实例，所以模式不匹配时要先关再开，
//      否则残留的有头窗口会让采集又在可见窗口里跑
//   6. 采集/登录互斥 —— 一个在跑时不能切另一个模式
//
// 守什么：
//   - runCollect 的默认 headless 必须是 true（静态 + 动态）
//   - launch 里有模式切换检测，且只对自己拉起的实例动手
//   - /api/login 在采集进行中会被拒绝
//   - 登录会话有轮询、有取消、不抢前台

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = fs.readFileSync(path.join(ROOT, 'src/server.mjs'), 'utf8');
const BROWSER = fs.readFileSync(path.join(ROOT, 'src/collect/browser.mjs'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'ui/app.js'), 'utf8');

/** 从源码里抠出 startServer 之前的 runCollect 定义（含函数签名） */
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

test('手动采集默认无头 —— 这是"四个页面互相顶掉"的直接修复', () => {
  const code = stripComments(SERVER);

  const m = code.match(/async function runCollect\([^)]*\{\s*headless\s*=\s*([a-z]+)/);
  assert.ok(m, '找不到 runCollect 的 headless 默认值');

  assert.equal(
    m[1],
    'true',
    'runCollect 的 headless 默认必须是 true —— ' +
    'false 会让手动采集弹出有头窗口，四个平台页面在里面一个接一个切，' +
    '用户扫第一个码时就被后面的顶掉。'
  );
});

test('采集时不把窗口提到前台', () => {
  const code = stripComments(SERVER);
  const start = code.indexOf('async function runCollect');
  const body = code.slice(start, start + 1400);

  // foreground: !headless 在 headless=true 时算出 false，是对的模式。
  // 但更稳的是直接不传 foreground（默认 false）。
  // 这里允许两种写法，只要不是写死 foreground: true。
  assert.equal(
    /foreground\s*:\s*true/.test(body),
    false,
    'runCollect 里不能写死 foreground: true —— ' +
    '那会把采集窗口抢到前台，正是用户投诉的现象。'
  );
});

test('模式不匹配时先关旧实例再开新实例', () => {
  const code = stripComments(BROWSER);
  const launchStart = code.indexOf('async launch(');
  const launchBody = code.slice(launchStart, launchStart + 2200);

  assert.match(
    launchBody,
    /this\.headless\s*!==\s*headless/,
    'launch() 缺少模式切换检测 —— ' +
    '开着扫码窗口点采集时，会继续复用有头实例，问题复现。'
  );

  assert.match(
    launchBody,
    /this\.shutdown\(\{\s*force:\s*true\s*\}\)/,
    '模式切换时应该 force shutdown 旧实例'
  );

  // 顺序：判断必须在 spawn 之前
  const switchAt = launchBody.indexOf('this.headless !== headless');
  const spawnAt = launchBody.indexOf('spawn(');
  assert.ok(switchAt >= 0 && spawnAt >= 0 && switchAt < spawnAt,
    '模式切换判断必须发生在 spawn 之前');
});

test('模式切换只动自己拉起的 Chrome，不碰用户自己的浏览器', () => {
  const code = stripComments(BROWSER);
  const launchStart = code.indexOf('async launch(');
  const launchBody = code.slice(launchStart, launchStart + 2200);

  // ownInstance 和模式判断在同一行 if 里：
  //   if (up && this.ownInstance && this.headless !== headless)
  // 所以从更前面开始切，才能把 ownInstance 包含进来。
  const switchStart = launchBody.indexOf('模式冲突');
  const switchSection = switchStart >= 0
    ? launchBody.slice(switchStart, launchBody.indexOf('if (!up)'))
    : launchBody.slice(0, launchBody.indexOf('if (!up)'));

  assert.match(
    switchSection,
    /this\.ownInstance/,
    '模式切换前必须判断 ownInstance —— ' +
    '用户自己开的 Chrome 不能被我们关掉。'
  );
});

test('采集进行中拒绝打开登录窗口（两个模式不能同时存在）', () => {
  const code = stripComments(SERVER);
  const loginAt = code.indexOf("p === '/api/login'");
  assert.ok(loginAt > 0);

  const section = code.slice(loginAt, loginAt + 700);
  assert.match(
    section,
    /job\.running/,
    '/api/login 应该在采集进行中拒绝请求 —— ' +
    '否则切模式会把正在跑的采集页面全冲掉。'
  );
  assert.match(section, /409/, '拒绝时应该返回 409 冲突状态码');
});

test('有关闭登录窗口的收尾接口', () => {
  assert.match(
    SERVER,
    /\/api\/login\/done/,
    '缺少 /api/login/done —— ' +
    '用户扫完码没有地方关窗口，下次采集又要切换模式。'
  );
});

test('前端登录是一步式：打开后自动轮询，检测到登录成功自动关窗', () => {
  // 用户反馈旧流程"弹出浏览器的时候体验很差"：
  //   扫完码还要回到应用点一次"扫完了，关闭"，忘了点窗口就一直挂着。
  // 新流程：打开登录页 → 后台每 4 秒去平台后台看一眼 → 成功就自动关窗 → 前端收提示。
  assert.match(
    BROWSER,
    /beginLoginSession/,
    '缺少 beginLoginSession —— 登录应该是一个会自动收尾的会话，不是打开就完事'
  );
  assert.match(
    BROWSER,
    /adapter\.checkLogin/,
    '登录会话应该轮询 checkLogin 来判断扫码是否完成'
  );
  assert.match(
    SERVER,
    /loginSessionState/,
    '/api/status 应该暴露登录会话状态，前端靠它画"等你去扫 / 已登录 / 超时"'
  );
  assert.match(APP, /pollLoginLoop/, '前端应该轮询登录会话直到结束');
  assert.match(APP, /login-banner/, '前端应该有登录会话提示条');
  assert.match(SERVER, /\/api\/login\/cancel/, '应该有取消登录的接口');
  assert.doesNotMatch(
    APP,
    /扫完了，关闭/,
    '不应该再要求用户回来点"扫完了，关闭" —— 这一步已经被自动检测取代'
  );
});

test('登录窗口不抢前台', () => {
  // 用户投诉"弹出浏览器的时候体验很差"的另一半：窗口突然顶到脸上。
  // 现在 openLoginPage 传 foreground: false，只在任务栏闪一下。
  const code = BROWSER.replace(/\/\*[\s\S]*?\*\//g, '');
  const at = code.indexOf('export async function openLoginPage');
  const body = code.slice(at, at + 600);
  assert.equal(
    /foreground\s*:\s*true/.test(body),
    false,
    'openLoginPage 不能传 foreground: true —— 会把 Chrome 顶到最前面盖住应用'
  );
});

test('采集进度文案说明不弹窗口', () => {
  assert.match(
    APP,
    /后台采集/,
    '采集进度要说清"在后台跑、不弹窗口"，否则用户以为卡住了'
  );
});

test('未登录的平台用横幅引导去扫码，不弹 alert', () => {
  // 四个平台有三个没登录时，弹一个 alert 列三行错误很难看，而且关掉就没了。
  // 现在：missing 横幅常驻，每行带「去登录」；采集结束只对"非登录类失败"弹框。
  const at = APP.indexOf('notLoggedIn');
  assert.ok(at > 0, '采集结束处理里应该区分未登录的错误');
  const VIEWS = fs.readFileSync(path.join(ROOT, 'ui/views.mjs'), 'utf8');
  assert.match(VIEWS, /miss-banner|miss-row/, '应该有未登录平台的横幅');
  assert.match(VIEWS, /data-login/, '横幅里应该有「去登录」按钮');
});
