// 1.1.3 体检修复回归：调度冷却 / 采集互斥锁 / 失败不记成功日 / CSV 注入 / 备份目录与恢复安全 / 前端草稿与卡死
//
// 每条都对应一个实测读到的缺陷，修法和证据见 AGENTS.md「2026-12-01 体检」段。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { acquireCollectLock, releaseCollectLock, collectLockHolder, _resetLock } from '../src/collect/lock.mjs';
import { toCsv } from '../src/export.mjs';
import { backupDir, restore } from '../src/backup.mjs';
import { DATA_DIR } from '../src/paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// ---------------------------------------------------- 采集互斥锁

test('锁：手动拿着时定时拿不到，反之亦然', () => {
  _resetLock();
  assert.equal(acquireCollectLock('manual').ok, true);
  const r = acquireCollectLock('scheduler');
  assert.equal(r.ok, false);
  assert.equal(r.holder, 'manual');
  releaseCollectLock('manual');
  assert.equal(collectLockHolder(), null);
  assert.equal(acquireCollectLock('scheduler').ok, true);
  releaseCollectLock('scheduler');
});

test('锁：不是持有者不能释放别人的锁', () => {
  _resetLock();
  acquireCollectLock('manual');
  releaseCollectLock('scheduler');
  assert.equal(collectLockHolder(), 'manual');
  releaseCollectLock('manual');
});

test('锁：server 和 scheduler 都接了同一把锁', () => {
  const server = src('src/server.mjs');
  const sched = src('src/scheduler.mjs');
  assert.match(server, /acquireCollectLock\('manual'\)/);
  assert.match(server, /releaseCollectLock\('manual'\)/);
  assert.match(sched, /acquireCollectLock\('scheduler'\)/);
  assert.match(sched, /releaseCollectLock\('scheduler'\)/);
  // /api/collect 也要挡定时采集，不能只查自己的 job.running
  const route = server.slice(server.indexOf("p === '/api/collect'"), server.indexOf("p === '/api/scheduler/run'"));
  assert.match(route, /schedulerStatus\(\)\.running/);
});

// ---------------------------------------------------- 调度冷却 / 失败不记成功日

test('调度：失败设 30 分钟冷却，tick 在冷却期内直接返回', () => {
  const s = src('src/scheduler.mjs');
  assert.match(s, /RETRY_COOLDOWN_MS = 30 \* 60_000/);
  assert.match(s, /state\.nextRetryAt = Date\.now\(\) \+ RETRY_COOLDOWN_MS/);
  const tick = s.slice(s.indexOf('async function tick()'), s.indexOf('/** 启动定时器 */'));
  assert.match(tick, /if \(state\.nextRetryAt && Date\.now\(\) < state\.nextRetryAt\) return/);
  // 旧的"verdict === skip 才重试"分支必须删掉：失败时 verdict 是 run，永远走不到
  assert.doesNotMatch(tick, /retryDoneFor/);
});

test('调度：成功清空冷却并记 lastRunDay', () => {
  const s = src('src/scheduler.mjs');
  const okBranch = s.slice(s.indexOf('if (allOk) {'), s.indexOf('} else {'));
  assert.match(okBranch, /state\.nextRetryAt = null/);
  assert.match(okBranch, /state\.lastRunDay = bjDay\(\)/);
});

test('调度：loadLastRun 只认 batch-done（部分/全失败都不算成功日）', () => {
  const runner = src('src/collect/runner.mjs');
  assert.match(runner, /okCount === results\.length \? 'batch-done' : okCount > 0 \? 'batch-partial' : 'batch-failed'/);
  const sched = src('src/scheduler.mjs');
  assert.match(sched, /action = 'batch-done'/);
  assert.match(sched, /const allOk = r\.results\.length > 0 && okCount === r\.results\.length/);
  assert.match(sched, /auto-partial/);
});

// ---------------------------------------------------- CSV 公式注入

const COLS = [{ key: 'title', label: '标题' }, { key: 'views', label: '播放' }];

test('CSV：= + - @ 开头的文本加单引号前缀，Excel 不会当公式执行', () => {
  for (const bad of ['=1+1', '+1+1', '-1+1', '@SUM(A1)', '\t=1+1']) {
    const csv = toCsv([{ title: bad, views: 5 }], COLS);
    const line = csv.split('\r\n')[1];
    assert.ok(line.startsWith(`'${bad}`) || line.startsWith(`"'${bad}`), `未防护：${JSON.stringify(bad)} → ${line}`);
  }
});

test('CSV：纯数字（含负数）不加前缀，数值列还是数值', () => {
  const csv = toCsv([{ title: '正常标题', views: -5 }], COLS);
  assert.match(csv, /正常标题,-5/);
  const csv2 = toCsv([{ title: '3.14', views: 0 }], COLS);
  assert.match(csv2, /3\.14,0/);
});

test('CSV：正常文本不受影响，引号/逗号转义照旧', () => {
  const csv = toCsv([{ title: '你好, "世界"', views: 1 }], COLS);
  assert.match(csv, /"你好, ""世界"""/);
});

// ---------------------------------------------------- 备份目录 / 恢复安全

test('备份：目录跟着 DATA_DIR 走，不再依赖 cwd', () => {
  assert.equal(backupDir, path.join(DATA_DIR, 'backups'));
  const s = src('src/backup.mjs');
  assert.doesNotMatch(s, /path\.resolve\(\s*\(config\.backup/);
});

test('恢复：安全备份做不出来就中止，绝不裸覆盖', () => {
  // 测试库里 backupNow 默认不备份（isTestDb），正好构造出"安全备份失败"的场景
  const tmp = path.join(DATA_DIR, `fake-backup-${Date.now()}.db`);
  const d = new DatabaseSync(tmp);
  d.exec('CREATE TABLE a(x); CREATE TABLE b(x); CREATE TABLE c(x); CREATE TABLE e(x); CREATE TABLE f(x);');
  d.close();
  try {
    const r = restore(tmp);
    assert.equal(r.ok, false);
    assert.match(r.error, /已中止恢复/);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

test('恢复：源码里安全备份失败即 return，不会继续往下覆盖', () => {
  const s = src('src/backup.mjs');
  const body = s.slice(s.indexOf('export function restore'));
  const safetyAt = body.indexOf("backupNow({ tag: 'before-restore' })");
  const abortAt = body.indexOf('if (!safety.ok)');
  const copyAt = body.indexOf('fs.copyFileSync(file, dbPath)');
  assert.ok(safetyAt > 0 && abortAt > safetyAt && copyAt > abortAt);
});

// ---------------------------------------------------- 前端：采集卡死 / 聊天草稿

test('前端：采集 fetch 包了 try/catch，失败复位 COLLECTING 并提示', () => {
  const s = src('ui/app.js');
  const fn = s.slice(s.indexOf('async function runCollect('), s.indexOf('const timer = setInterval'));
  assert.match(fn, /try \{[\s\S]*?await fetch\('\/api\/collect'/);
  assert.match(fn, /catch \{[\s\S]*?COLLECTING = null/);
  assert.match(fn, /没连上本地服务/);
});

test('前端：自动刷新守卫加了 chatTyping（打字/有草稿时不重绘）', () => {
  const s = src('ui/app.js');
  assert.match(s, /function chatTyping\(\)/);
  const boot = s.slice(s.indexOf('async function boot()'));
  assert.match(boot, /!popoverOpen\(\) && !chatTyping\(\)\) load\(true\)/);
});

test('前端：聊天草稿存模块级，重绘后恢复（含焦点和光标）', () => {
  const s = src('ui/chat.mjs');
  assert.match(s, /let draft = ''/);
  assert.match(s, /draft = ta\.value/);
  assert.match(s, /ta\.value = draft/);
  assert.match(s, /ta\.setSelectionRange\(draft\.length, draft\.length\)/);
  // 发送后必须清草稿，否则下次重绘会把已发送的问题又填回输入框
  const submit = s.slice(s.indexOf("addEventListener('submit'"), s.indexOf('function scrollBottom'));
  assert.match(submit, /draft = ''/);
});

// ---------------------------------------------------- Electron 单实例

test('Electron：第二实例 process.exit，不再继续跑顶层代码写共享日志', () => {
  const s = src('electron/main.mjs');
  const branch = s.slice(s.indexOf('if (!gotLock) {'), s.indexOf('} else {'));
  assert.match(branch, /app\.quit\(\)/);
  assert.match(branch, /process\.exit\(0\)/);
});

// ---------------------------------------------------- 数据库索引

test('数据库：logs 有 (action, ts) 索引，状态查询不再全表扫', () => {
  const s = src('src/db/index.mjs');
  assert.match(s, /idx_logs_action\s+ON logs\(action, ts DESC\)/);
});

// ---------------------------------------------------- 第二轮：日志修剪 / 后端汇总 / 过期提示 / 错误脱敏

test('日志修剪：pruneLogs 删过期留近期，keepDays<=0 不动', async () => {
  const { pruneLogs, log: dbLog, db } = await import('../src/db/index.mjs');
  // 共享 test.db 可能残留上次运行的探针行，先清干净再测，保证确定性
  db.prepare("DELETE FROM logs WHERE action IN ('prune-old','prune-probe')").run();
  dbLog('test', 'prune-probe', { result: '刚写的' });
  const old = new Date(Date.now() - 400 * 86400e3).toISOString();
  db.prepare('INSERT INTO logs (ts, scope, action, result) VALUES (?,?,?,?)').run(old, 'test', 'prune-old', '四百天前');
  const before = db.prepare("SELECT COUNT(*) c FROM logs WHERE action='prune-old'").get().c;
  assert.equal(before, 1);
  const removed = pruneLogs(365);
  assert.ok(removed >= 1);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM logs WHERE action='prune-old'").get().c, 0);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM logs WHERE action='prune-probe'").get().c, 1);
  assert.equal(pruneLogs(0), 0);
  db.prepare("DELETE FROM logs WHERE action IN ('prune-old','prune-probe')").run();
});

test('日志修剪：接在定时采集成功后的备份之后，保留天数走 config', () => {
  const s = src('src/scheduler.mjs');
  assert.match(s, /pruneLogs\(config\.collect\?\.retentionDays \?\? 1095\)/);
  const backupAt = s.indexOf("backupNow({ tag: 'daily' })");
  const pruneAt = s.indexOf('pruneLogs(config.collect?.retentionDays ?? 1095)');
  assert.ok(backupAt > 0 && pruneAt > backupAt);
});

test('汇总：作品总数由后端 collectAll 算好下发，前端不再 reduce', () => {
  const runner = src('src/collect/runner.mjs');
  assert.match(runner, /const totalPosts = results\.reduce/);
  assert.match(runner, /return \{ results, totalPosts, message/);
  const app = src('ui/app.js');
  assert.match(app, /s\.job\.result\?\.totalPosts \?\? 0/);
  assert.doesNotMatch(app, /results\.reduce\(\(n, x\) => n \+ \(Number\(x\.posts\)/);
});

test('前端：quiet 刷新失败时顶栏显示「数据可能过期」，不再静默展示旧数据', () => {
  const s = src('ui/app.js');
  assert.match(s, /LOAD_ERROR \|\| STATUS_ERROR \? `<div class="pill warn"[^>]*>数据可能过期<\/div>`/);
  assert.match(s, /STATUS_CACHE = null;\s*\n\s*STATUS_ERROR = true;/);
  assert.match(s, /if \(s\.job\.error\) \{\s*\n\s*toastError\(`采集失败：\$\{s\.job\.error\}`\)/);
});

test('服务端：500 兜底不回传原始 e.message（可能含 SQL/路径），详情只进日志', () => {
  const s = src('src/server.mjs');
  const catchAll = s.slice(s.indexOf("log('ui', 'request-error'"));
  assert.match(catchAll, /服务内部出错/);
  assert.doesNotMatch(catchAll.slice(0, 300), /error: e\.message/);
});

test('设置：采集时间必须通过 parseTimeOfDay 完整范围校验', () => {
  const s = src('src/server.mjs');
  assert.match(s, /import \{[^}]*parseTimeOfDay[^}]*\} from '\.\/scheduler\.mjs'/);
  assert.match(s, /if \(!parseTimeOfDay\(body\.collectTime\)\)/);
});

test('安装包：自定义卸载逻辑保留 data，覆盖安装先把数据移到安全位置', () => {
  const pkg = JSON.parse(src('package.json'));
  assert.equal(pkg.build.nsis.include, 'build/installer.nsh');
  const nsh = src('build/installer.nsh');
  assert.match(nsh, /!macro customRemoveFiles/);
  assert.match(nsh, /\$R9 != "data"/);
  assert.doesNotMatch(nsh, /\$R10\b/);
  assert.match(nsh, /FindFirst \$R8 \$R9 "\$INSTDIR\\\*\.\*"/);
  assert.match(nsh, /FindNext \$R8 \$R9\s*$/m);
  assert.match(nsh, /Rename "\$INSTDIR\\data" "\$R8"/);
  assert.match(nsh, /Rename "\$R8" "\$INSTDIR\\data"/);
});