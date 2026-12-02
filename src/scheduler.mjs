// 定时采集 —— 每天固定时间自动跑一次
//
// 不引 cron 库（一个小功能不值得加依赖），自己用一个每分钟醒一次的定时器。
// 看起来笨，但能正确处理真实场景里的各种意外：
//
//   1. 电脑睡眠错过了时间点 → 醒来后 10 分钟内补跑
//   2. 今天已经跑过了 → 不重复跑
//   3. 正在手动采集 → 跳过这次定时，不撞车（共用 src/collect/lock.mjs 一把锁）
//   4. 采集失败 → 冷却 30 分钟再试。不能每分钟重试：失败时 lastRunDay 不更新，
//      shouldRunNow 在 12 小时窗口内一直返回 run，没冷却就是每分钟拉起一次无头 Chrome
//   5. 程序重启 → 从数据库读"上次成功采集日"（只认 batch-done，部分/全失败都不算）

import { db, bjDay, log, getSetting, pruneLogs } from './db/index.mjs';
import { config } from './config.mjs';
import { collectAll } from './collect/runner.mjs';
import { createBrowserFacade, shutdownBrowser, loginSessionState } from './collect/browser.mjs';
import { acquireCollectLock, releaseCollectLock } from './collect/lock.mjs';
import { backupNow, pruneBackups } from './backup.mjs';

/** 每 60 秒检查一次。这个精度对"每天一次"的场景完全够 */
const TICK_MS = 60_000;

/** 失败后的冷却时间：30 分钟内不再尝试 */
const RETRY_COOLDOWN_MS = 30 * 60_000;

const state = {
  timer: null,
  running: false,
  lastRunDay: null,       // 上次成功采集的日期 YYYY-MM-DD
  lastAttemptAt: null,    // 上次尝试时间
  nextRetryAt: null,      // 失败冷却截止时间戳（ms），成功即清空
  retryTargets: null,     // 下次只重试这些平台·账号组合
  onResult: null,         // 回调：(result) => void
};

/** 从数据库恢复"上次采集日"，这样重启程序也知道今天跑没跑过 */
function loadLastRun() {
  try {
    const row = db
      .prepare("SELECT ts FROM logs WHERE action = 'batch-done' ORDER BY id DESC LIMIT 1")
      .get();
    if (row?.ts) {
      state.lastRunDay = bjDay(new Date(row.ts));
    }
  } catch {
    // 日志表还没建好就算了
  }
}

/** 解析 "08:30" 成 { h: 8, m: 30 } */
export function parseTimeOfDay(text) {
  const m = String(text || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return { h, m: min };
}

/**
 * 判断现在该不该跑。
 * @param {Date} now
 * @param {{h:number,m:number}} target 目标时间
 * @param {object} opts
 * @returns {'run'|'skip'|'wait'}
 */
export function shouldRunNow(now, target, { lastRunDay = null, allowWindowMin = 10 } = {}) {
  const day = bjDay(now);
  if (lastRunDay === day) return 'skip';   // 今天跑过了

  // 转成北京时间的小时/分钟
  const bj = new Date(now.getTime() + 8 * 3600e3);
  const h = bj.getUTCHours();
  const m = bj.getUTCMinutes();
  const nowMin = h * 60 + m;
  const targetMin = target.h * 60 + target.m;

  // 还没到时间
  if (nowMin < targetMin) return 'wait';

  // 过了目标时间但还在补跑窗口内（处理睡眠错过）
  if (nowMin - targetMin <= allowWindowMin) return 'run';

  // 超过窗口：说明程序在这段时间没运行。仍然跑一次，但只跑这天一次
  // 好处是"晚上才开电脑"也能采到数，坏处是采集时间不固定——比完全没有数据好
  if (nowMin - targetMin > allowWindowMin && nowMin - targetMin < 12 * 60) return 'run';

  return 'wait';   // 太晚了（比如凌晨 1 点才开电脑，等第二天正常时间）
}

/** 执行一次采集（含备份） */
async function doCollect(reason = 'scheduled', targets = null) {
  if (state.running) return { ok: false, error: '上一次还在跑' };
  if (['pending', 'closing'].includes(loginSessionState().status)) {
    return { ok: false, error: '登录进行中，请等登录窗口关闭后再采集' };
  }
  const lock = acquireCollectLock('scheduler');
  if (!lock.ok) return { ok: false, error: '手动采集还在跑，等它结束再采' };
  state.running = true;
  state.lastAttemptAt = new Date().toISOString();

  const browser = createBrowserFacade();
  try {
    log('scheduler', 'auto-start', { result: reason });
    // 定时采集一律无头。用户明确要求"只有采集时才弹浏览器"，
    // 如果每天早上 8:30 突然蹦出一个窗口，比不弹还烦。
    // 无头模式下如果登录态过期，会走"没登录"分支记日志，
    // 界面上会显示"需要重新扫码"，不会静默失败。
    // 浏览器由 collectAll 按账号管（多账号时逐个切 profile），这里不提前拉。
    const r = await collectAll({ browser, headless: true, targets });
    const okCount = r.results.filter((x) => x.ok).length;
    const allOk = r.results.length > 0 && okCount === r.results.length;
    state.retryTargets = allOk
      ? null
      : r.results.filter((x) => !x.ok).map(({ id, accountId }) => ({ id, accountId }));

    if (okCount > 0) {
      if (allOk) {
        state.lastRunDay = bjDay();
        state.nextRetryAt = null;
        log('scheduler', 'auto-done', { result: `${okCount}/${r.results.length} 成功` });
      } else {
        state.nextRetryAt = Date.now() + RETRY_COOLDOWN_MS;
        log('scheduler', 'auto-partial', { result: `${okCount}/${r.results.length} 成功，30 分钟后重试失败项` });
      }

      // 采集成功后顺手备份，保证备份里是最新数据
      const b = backupNow({ tag: 'daily' });
      if (b.ok) {
        pruneBackups();
        log('scheduler', 'backup-ok', { result: b.file });
      } else {
        log('scheduler', 'backup-failed', { result: b.error });
      }
      // 日志修剪放在备份之后：备份里保留完整历史，主库轻装上阵
      const removed = pruneLogs(config.collect?.retentionDays ?? 1095);
      if (removed > 0) log('scheduler', 'logs-pruned', { result: `清掉 ${removed} 条过期日志` });
    } else {
      state.nextRetryAt = Date.now() + RETRY_COOLDOWN_MS;
      log('scheduler', 'auto-failed', { result: `全部失败：${r.message}，30 分钟后再试` });
    }

    const out = { ok: allOk, ...r };
    if (state.onResult) state.onResult(out);
    return out;
  } catch (e) {
    state.nextRetryAt = Date.now() + RETRY_COOLDOWN_MS;
    log('scheduler', 'auto-error', { result: e.message });
    return { ok: false, error: e.message };
  } finally {
    state.running = false;
    releaseCollectLock('scheduler');
    // 定时任务采完也要关掉浏览器，否则会挂一整天。
    // 和 server 里的手动采集是同一套规则：用完就关。
    try {
      await shutdownBrowser();
    } catch {
      /* 关不掉不该影响采集结果 */
    }
  }
}

/** 定时器每分钟的逻辑 */
async function tick() {
  const cfg = parseTimeOfDay(getSetting('collectTime', '08:30'));
  if (!cfg) return;

  const enabled = getSetting('autoCollect', '1') === '1';
  if (!enabled) return;

  // 失败冷却期内什么都不做。没有这一条，失败后 shouldRunNow 在 12 小时窗口内
  // 每分钟都返回 run，等于每分钟拉起一次无头 Chrome 对着未登录平台空转。
  if (state.nextRetryAt && Date.now() < state.nextRetryAt) return;

  const now = new Date();
  const verdict = shouldRunNow(now, cfg, { lastRunDay: state.lastRunDay });

  if (verdict === 'run') {
    await doCollect('scheduled');
  }
}

/** 启动定时器 */
export function startScheduler({ onResult = null } = {}) {
  if (state.timer) return state;
  state.onResult = onResult;
  loadLastRun();

  state.timer = setInterval(() => {
    tick().catch((e) => {
      log('scheduler', 'tick-error', { result: e.message });
    });
  }, TICK_MS);
  state.timer.unref?.();   // 不阻止进程退出

  log('scheduler', 'started', {
    result: `每天 ${getSetting('collectTime', '08:30')}，上次成功采集 ${state.lastRunDay || '从未'}`,
  });

  // 启动时先立即检查一次，避免"开机时间刚好在采集点之后"要等一分钟
  tick().catch(() => {});
  return state;
}

export function stopScheduler() {
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
}

/** 给界面看的当前状态 */
export function schedulerStatus() {
  const cfg = parseTimeOfDay(getSetting('collectTime', '08:30'));
  return {
    enabled: getSetting('autoCollect', '1') === '1',
    time: getSetting('collectTime', '08:30'),
    valid: !!cfg,
    running: state.running,
    lastRunDay: state.lastRunDay,
    lastAttemptAt: state.lastAttemptAt,
    nextRunHint: cfg ? `每天 ${String(cfg.h).padStart(2, '0')}:${String(cfg.m).padStart(2, '0')}` : '时间格式不对',
  };
}

/** 手动触发一次（和定时共用同一把锁） */
export const runNow = (reason = 'manual') => doCollect(reason);

/** 测试用：重置内部状态 */
export function _reset() {
  stopScheduler();
  state.running = false;
  state.lastRunDay = null;
  state.lastAttemptAt = null;
  state.nextRetryAt = null;
  state.onResult = null;
}
