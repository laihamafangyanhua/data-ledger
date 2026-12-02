// 备份恢复入口测试
//
// 背景：restore() 写好很久但全仓库零调用 —— 没有 API 路由、没有界面按钮，
// 用户真出事时只能手动拷文件。1.1.3 补上了入口：
//   设置页备份列表每行一个「恢复」→ 确认弹窗 → POST /api/restore → 自动重启。
//
// 守什么：
//   1. 功能真跑通：子进程里起真服务，备份 → 加探针账号 → 恢复 → 探针没了、
//      退路备份（before-restore）真的在盘上。
//   2. 不确认不恢复、坏文件名不恢复（防误触 / 防路径穿越）。
//   3. 接线不许断：路由守卫、Electron 重启注册、界面按钮和确认弹窗。

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const importSpec = (p) => JSON.stringify(pathToFileURL(p).href);

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.LEDGER_TEST;
  delete env.NODE_ENV;
  return { ...env, ...extra };
}

// ---------------------------------------------------------------- 功能：真恢复一次

test('恢复入口：备份→改数据→恢复，数据回到备份点且留有退路备份', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-restore-'));
  const script = `
    import { startServer } from ${importSpec(path.join(ROOT, 'src/server.mjs'))};
    import { dbPath } from ${importSpec(path.join(ROOT, 'src/db/index.mjs'))};
    import { DatabaseSync } from 'node:sqlite';
    import fs from 'node:fs';
    import path from 'node:path';

    const out = { ok: false };
    try {
      const server = await startServer(0);
      const base = 'http://127.0.0.1:' + server.address().port;
      const post = async (p, body) => {
        const r = await fetch(base + p, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body ?? {}),
        });
        return { status: r.status, j: await r.json().catch(() => ({})) };
      };

      const bk = await post('/api/backup');
      out.backupOk = bk.status === 200 && !!bk.j.file;

      // 备份之后加一个探针账号：恢复成功的话它必须消失
      const acct = await post('/api/accounts', { platform: 'douyin', label: '恢复探针' });
      out.acctOk = acct.status === 200;

      out.noConfirm = await post('/api/restore', { name: bk.j.file });
      out.badName = await post('/api/restore', { name: '../app.db', confirm: true });
      out.restore = await post('/api/restore', { name: bk.j.file, confirm: true });

      await new Promise((r) => server.close(r));

      // 直接开盘上的库文件核对（此时服务里的主连接已被 restore 关掉）
      const db2 = new DatabaseSync(dbPath, { readOnly: true });
      out.probeLeft = db2.prepare("SELECT COUNT(*) c FROM platforms WHERE label = '恢复探针'").get().c;
      db2.close();
      const backupsDir = path.join(path.dirname(dbPath), 'backups');
      out.safetyExists = fs.readdirSync(backupsDir).some((f) => f.includes('before-restore'));
      out.ok = true;
    } catch (e) {
      out.error = e.message;
    }
    process.stdout.write('###RESULT###' + JSON.stringify(out));
    process.exit(0);
  `;

  let stdout = '';
  try {
    stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      env: cleanEnv({ LEDGER_DATA: dir }),
      encoding: 'utf8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    const detail = [e.stdout, e.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`恢复子进程失败：\n${detail || e.message}`);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 留着也不碍事 */ }
  }

  const marker = '###RESULT###';
  const idx = stdout.lastIndexOf(marker);
  assert.notEqual(idx, -1, `子进程没输出结果标记：\n${stdout}`);
  const r = JSON.parse(stdout.slice(idx + marker.length));

  assert.equal(r.ok, true, `流程没跑完：${r.error}`);
  assert.equal(r.backupOk, true, '手动备份接口没成功');
  assert.equal(r.acctOk, true, '探针账号没加上');
  assert.equal(r.noConfirm.status, 400, '不带 confirm 也敢恢复？必须挡住');
  assert.equal(r.badName.status, 400, '带路径的文件名必须挡住');
  assert.equal(r.restore.status, 200, `恢复失败：${JSON.stringify(r.restore.j)}`);
  assert.equal(r.restore.j.ok, true);
  assert.equal(r.restore.j.restarting, false, '子进程没注册重启器，应如实返回 false');
  assert.equal(r.probeLeft, 0, '恢复后探针账号还在 —— 库根本没被换回来');
  assert.equal(r.safetyExists, true, '恢复前没留退路备份（before-restore）');
});

// ---------------------------------------------------------------- 接线：源码守卫

const SERVER = read('src/server.mjs');
const ELECTRON = read('electron/main.mjs');
const VIEWS = read('ui/views.mjs');
const APP = read('ui/app.js');
const DB = read('src/db/index.mjs');

test('接线：/api/restore 路由有确认、文件名、采集锁三道守卫', () => {
  const at = SERVER.indexOf("p === '/api/restore'");
  assert.notEqual(at, -1, 'server.mjs 里没有 /api/restore 路由');
  const block = SERVER.slice(at, at + 1800);
  assert.ok(/body\?\.confirm !== true/.test(block), '没有显式确认检查');
  assert.ok(block.includes(String.raw`/[/\\]/`) && /endsWith\('\.db'\)/.test(block), '没有文件名合法性检查');
  assert.ok(/collectLockHolder\(\)/.test(block), '采集进行中不许恢复（会互踩库文件）');
  assert.ok(/restore\(name, \{ db \}\)/.test(block), '必须把主连接传给 restore 去关');
  // 日志必须在恢复之前记：恢复后主连接已关、库已换
  assert.ok(
    block.indexOf("log('ui', 'restore-start'") < block.indexOf('restore(name'),
    'restore-start 日志必须在 restore() 之前'
  );
});

test('接线：桌面版注册了真重启（relaunch + quit），恢复后不用人手动重开', () => {
  assert.ok(/export function setRestartHandler/.test(SERVER), 'server 没导出 setRestartHandler');
  assert.ok(/setRestartHandler\(\(\) => \{/.test(ELECTRON), 'electron 没注册重启器');
  const at = ELECTRON.indexOf('setRestartHandler(() => {');
  const block = ELECTRON.slice(at, at + 120);
  assert.ok(/app\.relaunch\(\)/.test(block) && /app\.quit\(\)/.test(block), '重启必须是 relaunch + quit');
});

test('接线：设置页备份行有恢复按钮，点击走危险确认且带 confirm:true', () => {
  assert.ok(/data-restore="\$\{esc\(b\.name\)\}"/.test(VIEWS), '备份行没有恢复按钮');
  const at = APP.indexOf("$$('[data-restore]')");
  assert.notEqual(at, -1, 'app.js 没绑定恢复按钮');
  const block = APP.slice(at, at + 1600);
  assert.ok(/askConfirm\(\{/.test(block) && /danger: true/.test(block), '恢复必须走危险确认弹窗');
  assert.ok(/confirm: true/.test(block), '请求体必须带 confirm:true');
  assert.ok(/catch \{/.test(block), 'fetch 必须有断连兜底，不能卡死按钮');
});

test('接线：log() 写不进时丢弃而不是抛错（恢复后主连接已关）', () => {
  const at = DB.indexOf('export function log(');
  const block = DB.slice(at, at + 600);
  assert.ok(/try \{/.test(block) && /catch/.test(block), 'log() 必须容忍库已关闭');
});