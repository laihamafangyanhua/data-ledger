// 登录会话：扫码期间绝不另开页面 + 登录页说登上了再验 cookie + 窗口被关能识别
//
// 背景（2026-12-01 实测）：用户扫了两次码都"一直转圈"。翻 Chrome 浏览记录发现，
// 后台每 8 秒开一次公众号首页（旧逻辑用它验 cookie），一次都没跳进后台 ——
// 公众号的二维码会话绑在 cookie 上，后台开首页把它冲掉了，用户扫了等于白扫。
// 这一组测试守住三件事：
//   1. 传 { tab } 给 checkLogin 时，适配器只能读那个页面，open/close 都不许碰
//   2. 轮询状态机：连续 2 轮说"登上了"才开后台页验 cookie，验过才算成功
//   3. 登录页连续 3 轮读不到 → tab_gone（而不是无限转圈）
//   4. 关 Chrome 先走 CDP Browser.close（让 cookie 落盘），Windows 上 kill 就是硬杀

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pollLoginOnce, openLoginWithTimeout } from '../src/collect/browser.mjs';
import wechat from '../src/collect/platforms/wechat.mjs';
import douyin from '../src/collect/platforms/douyin.mjs';
import xhs from '../src/collect/platforms/xhs.mjs';
import channels from '../src/collect/platforms/channels.mjs';
import template from '../src/collect/platforms/_template.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** 假的 browser：记下 open/eval/close 各被谁调了几次 */
function fakeBrowser({ evalResult = 'need_login', evalThrows = false } = {}) {
  const calls = { open: [], eval: [], close: [], waitFor: [] };
  return {
    calls,
    async open(url) {
      calls.open.push(url);
      return 100 + calls.open.length;
    },
    async eval(tab, expr) {
      calls.eval.push(tab);
      if (evalThrows) throw new Error('标签页不存在：7');
      return typeof evalResult === 'function' ? evalResult(expr) : evalResult;
    },
    async waitFor(tab, expr) {
      calls.waitFor.push(tab);
      return typeof evalResult === 'function' ? evalResult(expr) : evalResult;
    },
    async close(tab) {
      calls.close.push(tab);
    },
    async sleep() {},
  };
}

const ADAPTERS = [
  ['wechat', wechat],
  ['douyin', douyin],
  ['xhs', xhs],
  ['channels', channels],
  ['template', template],
];

// 四个真适配器的 LOGIN_STATE 自己判完返回 'need_login' / 'ok'；
// 模板适配器是直接读 innerText 的，所以给它喂"页面上的字"
const NOT_LOGGED_IN = (id) => (id === 'template' ? '请先登录' : 'need_login');
const LOGGED_IN = (id) => (id === 'template' ? '欢迎回来，创作者' : 'ok');

for (const [id, adapter] of ADAPTERS) {
  test(`${id}.checkLogin 传了 tab：只读那个页面，绝不 open、绝不 close`, async () => {
    const b = fakeBrowser({ evalResult: NOT_LOGGED_IN(id) });
    const r = await adapter.checkLogin(b, { tab: 7 });
    assert.deepEqual(r, { ok: false, reason: '未登录' });
    assert.equal(b.calls.open.length, 0, '扫码期间另开页面会把正在扫的码冲掉');
    assert.equal(b.calls.close.length, 0, '登录页不是它开的，不能关');
    assert.deepEqual(b.calls.eval, [7], '只读了登录页');
  });

  test(`${id}.checkLogin 传了 tab 且页面说登上了 → ok:true，同样不开页面`, async () => {
    const b = fakeBrowser({ evalResult: LOGGED_IN(id) });
    const r = await adapter.checkLogin(b, { tab: 7 });
    assert.deepEqual(r, { ok: true });
    assert.equal(b.calls.open.length, 0);
  });

  test(`${id}.checkLogin 传了 tab 但页面还没渲染出来 → 不崩，报"没加载出来"`, async () => {
    const b = fakeBrowser({ evalResult: '' });
    const r = await adapter.checkLogin(b, { tab: 7 });
    assert.equal(r.ok, false);
    assert.match(r.reason, /没加载出来/);
  });

  test(`${id}.checkLogin 传了 tab 但页面已经没了（用户关窗）→ 不抛、报 tab_gone`, async () => {
    const b = fakeBrowser({ evalThrows: true });
    const r = await adapter.checkLogin(b, { tab: 7 });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'tab_gone');
  });

  test(`${id}.checkLogin 不传 tab：自己开一个后台页、看完关掉（采集前检查用）`, async () => {
    const b = fakeBrowser({ evalResult: LOGGED_IN(id) });
    const r = await adapter.checkLogin(b);
    assert.deepEqual(r, { ok: true });
    assert.equal(b.calls.open.length, 1);
    assert.equal(b.calls.close.length, 1);
    // 模板是直接 eval 读完就关；真适配器走 waitFor。两条路关掉的都必须是自己开的那个
    const readTab = id === 'template' ? b.calls.eval[0] : b.calls.waitFor[0];
    assert.equal(readTab, b.calls.close[0], '关掉的就是自己开的那个');
  });
}

// ---------------------------------------------------------------- 轮询状态机

test('打开登录页超时后，迟到的标签页必须交给 onLate 收掉', async () => {
  let finishOpen;
  const late = [];
  const opening = openLoginWithTimeout(
    () => new Promise((resolve) => { finishOpen = resolve; }),
    { timeoutMs: 10, message: '打开超时', onLate: async (tab) => late.push(tab) }
  );
  await assert.rejects(opening, /打开超时/);
  finishOpen(7);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(late, [7]);
});

function adapterWith({ onPage = 'need_login', onVerify = 'ok', pageThrows = false } = {}) {
  const seen = { page: 0, verify: 0, pageTabs: [] };
  return {
    seen,
    async checkLogin(browser, { tab = null } = {}) {
      if (tab != null) {
        seen.page += 1;
        seen.pageTabs.push(tab);
        if (pageThrows) throw new Error('标签页不存在');
        return { ok: onPage === 'ok', reason: onPage === 'ok' ? undefined : onPage };
      }
      seen.verify += 1;
      return { ok: onVerify === 'ok', reason: onVerify === 'ok' ? undefined : onVerify };
    },
  };
}

test('轮询：登录页说"未登录" → pending，且一次后台页都不开', async () => {
  const a = adapterWith({ onPage: '未登录' });
  const r = await pollLoginOnce(a, fakeBrowser(), 7);
  assert.equal(r.verdict, 'pending');
  assert.equal(r.lastCheck, '未登录');
  assert.equal(a.seen.page, 1);
  assert.equal(a.seen.verify, 0, '扫码期间开后台页 = 冲掉二维码');
});

test('轮询：第 1 轮说登上了还不算，不开后台页；第 2 轮连续说登上了才验 cookie', async () => {
  const a = adapterWith({ onPage: 'ok', onVerify: 'ok' });
  const st = { goneRounds: 0, okStreak: 0 };
  const r1 = await pollLoginOnce(a, fakeBrowser(), 7, st);
  assert.equal(r1.verdict, 'pending');
  assert.equal(r1.okStreak, 1);
  assert.equal(a.seen.verify, 0, '第 1 轮就去验，可能是登录页的误报，先把码冲掉');
  const r2 = await pollLoginOnce(a, fakeBrowser(), 7, st);
  assert.equal(r2.verdict, 'success');
  assert.equal(r2.lastCheck, 'verified');
  assert.equal(a.seen.verify, 1, '验 cookie 只开一次后台页');
});

test('轮询：登录页说登上了但 cookie 没验过 → pending，下一轮再看，不算成功', async () => {
  const a = adapterWith({ onPage: 'ok', onVerify: 'need_login' });
  const st = { goneRounds: 0, okStreak: 1 };
  const r = await pollLoginOnce(a, fakeBrowser(), 7, st);
  assert.equal(r.verdict, 'pending');
  assert.equal(r.lastCheck, 'unverified');
  assert.equal(a.seen.verify, 1);
});

test('轮询：中间掉回"未登录"会打断连续计数，下次要重新数满 2 轮', async () => {
  const a = adapterWith({ onPage: 'ok', onVerify: 'ok' });
  const st = { goneRounds: 0, okStreak: 1 };
  a.checkLogin = async (b, { tab } = {}) =>
    tab != null ? { ok: false, reason: '未登录' } : { ok: true };
  const r = await pollLoginOnce(a, fakeBrowser(), 7, st);
  assert.equal(r.okStreak, 0);
  assert.equal(a.seen.verify, 0);
});

test('轮询：登录页连续 3 轮读不到（窗口被关）→ tab_gone，不再转圈', async () => {
  const a = adapterWith({ pageThrows: true });
  const st = { goneRounds: 0, okStreak: 0 };
  const b = fakeBrowser();
  assert.equal((await pollLoginOnce(a, b, 7, st)).verdict, 'pending');
  assert.equal((await pollLoginOnce(a, b, 7, st)).verdict, 'pending');
  const r = await pollLoginOnce(a, b, 7, st);
  assert.equal(r.verdict, 'tab_gone');
  assert.equal(a.seen.verify, 0, '窗口都没了，更不该开后台页');
});

test('轮询：读不到一次后又正常了 → goneRounds 归零（网络抖动不误判）', async () => {
  let throws = true;
  const a = {
    async checkLogin(browser, { tab } = {}) {
      if (tab != null) {
        if (throws) throw new Error('标签页不存在');
        return { ok: false, reason: '未登录' };
      }
      return { ok: true };
    },
  };
  const st = { goneRounds: 0, okStreak: 0 };
  const b = fakeBrowser();
  await pollLoginOnce(a, b, 7, st);
  assert.equal(st.goneRounds, 1);
  throws = false;
  const r = await pollLoginOnce(a, b, 7, st);
  assert.equal(r.goneRounds, 0);
  assert.equal(r.verdict, 'pending');
});

// ---------------------------------------------------------------- 源码层面的合同

test('beginLoginSession 的轮询走 pollLoginOnce（不是自己去开后台页）', () => {
  const s = src('src/collect/browser.mjs');
  assert.match(s, /const r = await pollLoginOnce\(adapter, facade, tab, st\)/);
  assert.doesNotMatch(s, /const r = await adapter\.checkLogin\(facade\);\s*\n\s*if \(r && r\.ok === true\)/, '旧的"每轮开后台页"逻辑不能回来');
});

test('关 Chrome 先走 CDP Browser.close（让 cookie 落盘），再退到 kill', () => {
  const s = src('src/collect/browser.mjs');
  const iClose = s.indexOf("this.raw('Browser.close'");
  const iKill = s.indexOf("proc.kill('SIGTERM')");
  assert.ok(iClose > 0, 'shutdown 里要有 Browser.close');
  assert.ok(iKill > iClose, 'Browser.close 要排在 kill 前面');
  const shutdownBody = s.slice(s.indexOf('async shutdown({ force = false } = {}) {'), s.indexOf('acquire() {'));
  assert.match(shutdownBody, /await this\.raw\('Browser\.close'[\s\S]*\n\s*\}?\s*\n\s*await this\.closeAll\(\);\s*\n\s*if \(exited\) return/, '要等 Browser.close 发出去、Chrome 退了，再 closeAll()');
});

test('登录成功：先关浏览器，再发布 success 和成功日志', () => {
  const s = src('src/collect/browser.mjs');
  const start = s.indexOf('const finish = async');
  const end = s.indexOf('const poll = async', start);
  const finish = s.slice(start, end);
  const closeAt = finish.indexOf('await shutdownBrowser');
  const statusAt = finish.indexOf("Object.assign(loginSession, { status, error, finishedAt");
  const eventAt = finish.indexOf('emit(action');
  assert.ok(closeAt > 0 && closeAt < statusAt && statusAt < eventAt, '成功状态必须等 Chrome 关闭后才发布');
  assert.match(finish, /loginSession\.status = 'closing'/);
});

test('登录后自动采集：始终只采刚登录的账号，包括 default', () => {
  const s = src('ui/app.js');
  assert.match(s, /runCollect\(\[L\.platform\], null, \[L\.accountId \|\| 'default'\]\)/);
  assert.doesNotMatch(s, /L\.accountId && L\.accountId !== 'default' \? \[L\.accountId\] : null/);
});

test('/api/login 把登录事件写进 logs（login-success / login-timeout / login-tab-gone）', () => {
  const s = src('src/server.mjs');
  assert.match(s, /beginLoginSession\(adapter, \{[\s\S]{0,400}?onEvent:/);
  assert.match(s, /log\('login', action,/);
});

test('登录提示条：告诉用户扫完要在手机上点确认、窗口别关', () => {
  const s = src('ui/app.js');
  assert.match(s, /扫完在手机上点一下「确认」/);
  assert.match(s, /窗口别关/);
});

test('/api/status 带上 appVersion 和 dataDir（关于卡 + "数据在哪个盘"要能直接看到）', () => {
  const s = src('src/server.mjs');
  assert.match(s, /appVersion: APP_VERSION/);
  assert.match(s, /dataDir: DATA_DIR/);
});
