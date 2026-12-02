// 启动顺序测试
//
// ============================================================================
// 这个文件是为了钉住「打包后双击没反应」事故
// ============================================================================
//
// 事故经过：
//   打包出的 exe 双击后弹出一个错误框，内容：
//     no such table: platforms
//   然后程序直接退出，界面根本出不来。
//   用户原话："报错1"
//
// 根因：
//   startServer() 里执行顺序写反了 —— 先 registerAll() 后 migrate()。
//   registerAll() 会往 platforms 表写数据（登记各平台适配器），
//   但那时表还不存在，直接抛 "no such table: platforms"。
//
// 为什么本地开发完全测不出来：
//   开发时 data/app.db 是早就建好的老库，表全都在，
//   所以 registerAll() 写得好好的。
//   **只有打包成 exe 装到干净机器上**（全新空库）才会炸。
//   这类 bug 最阴 —— 开发机永远正常，用户机必炸。
//
// 本测试怎么复现"干净机器"：
//   开一个子进程，用 LEDGER_DATA 指向一个**全新的空目录**，
//   在里面跑 startServer()。空目录 = 空数据库 = 和用户第一次双击 exe 等价。
//
// 守什么：
//   1. 空数据库能启动成功（这是事故本体）
//   2. 启动后 platforms 表有数据（说明注册真的生效了，不是靠跳过）
//   3. 重复启动不炸（第二次有表了也要能跑）
//   4. 源码里 migrate 必须在 registerAll 之前（静态检查，防止改回去）

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_SRC = fs.readFileSync(path.join(ROOT, 'src/server.mjs'), 'utf8');

/**
 * 把本地路径转成可被 import 的字面量。
 *
 * ⚠ 不能直接写 import "F:/AI 工作台/..." ——
 *   `F:` 会被解析成 URL scheme（协议名），Node 报
 *   ERR_UNSUPPORTED_ESM_URL_SCHEME。
 *   必须先转成 file:///F:/... 的完整 URL。
 *   路径里带中文和空格的话，pathToFileURL 会自动做百分号编码。
 */
function importSpec(p) {
  return JSON.stringify(pathToFileURL(p).href);
}

/**
 * 给子进程准备一份"干净的生产环境"变量。
 *
 * ⚠ 这里有个把测试变成废纸的坑，必须讲清楚：
 *   `node --test` 会往环境里注入 NODE_TEST_CONTEXT。
 *   子进程继承了这个变量，db/index.mjs 里的 IS_TEST 就变成 true，
 *   于是**模块一导入就自动 migrate()**（见 index.mjs:161）。
 *   结果 startServer() 里就算把 registerAll() 写在 migrate() 前面，
 *   表也早被建好了，测试当然一路绿灯 —— 假的。
 *
 *   第一版测试就是这么翻的车：故意改回错误顺序，4 条里 3 条还在 pass。
 *
 *   所以子进程必须把测试标记全部抹掉，
 *   让它跑在**和生产 exe 一模一样**的分支上。
 */
function cleanEnv(extra = {}) {
  const env = { ...process.env };

  // 让 IS_TEST 为 false（两个来源都清掉）
  delete env.NODE_TEST_CONTEXT;
  delete env.LEDGER_TEST;
  delete env.NODE_ENV;

  return { ...env, ...extra };
}

// ---------------------------------------------------------------- 工具

/**
 * 在一个全新的空目录里跑一次 startServer，把结果以 JSON 打回来。
 *
 * 为什么用子进程而不是直接 import：
 *   paths.mjs 在**导入时**就解析并固化 DATA_DIR，
 *   同一个进程里改 LEDGER_DATA 已经晚了。
 *   必须开新进程才能得到干净的环境。
 */
function runInFreshDir(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ledger-startup-${label}-`));

  // 子进程脚本：启动服务 → 读状态 → 关掉
  const script = `
    import { startServer } from ${importSpec(path.join(ROOT, 'src/server.mjs'))};
    import { listPlatforms } from ${importSpec(path.join(ROOT, 'src/db/index.mjs'))};

    const out = { ok: false };
    try {
      // 端口给 0 让系统随便分一个，避免和本机上跑着的实例撞车
      const server = await startServer(0);
      out.ok = true;
      out.port = server.address().port;
      out.platforms = listPlatforms().length;
      await new Promise((r) => server.close(r));
    } catch (e) {
      out.ok = false;
      out.error = e.message;
    }
    process.stdout.write('###RESULT###' + JSON.stringify(out));
    process.exit(0);
  `;

  let stdout = '';
  try {
    stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      // cleanEnv 抹掉 NODE_TEST_CONTEXT，否则 IS_TEST 会抢先自动 migrate，
      // 顺序 bug 就被掩盖了（第一版测试正是栽在这里）。
      env: cleanEnv({
        // 关键：指到一个全新的空目录，等价于"第一次双击 exe"
        LEDGER_DATA: dir,
      }),
      encoding: 'utf8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    // 启动失败时 stderr 里有真实原因，比超时信息有用
    const detail = [e.stdout, e.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`子进程启动失败（${label}）：\n${detail || e.message}`);
  }

  const marker = '###RESULT###';
  const idx = stdout.lastIndexOf(marker);
  assert.notEqual(idx, -1, `子进程没输出结果标记，原始输出：\n${stdout}`);

  const result = JSON.parse(stdout.slice(idx + marker.length));

  // 收尾：删掉临时目录
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch { }

  return result;
}

// ---------------------------------------------------------------- 用例

test('全新空数据库能启动（复现"第一次双击 exe"）', () => {
  const r = runInFreshDir('fresh');

  assert.equal(
    r.ok,
    true,
    `空数据库启动失败：${r.error}\n` +
    '这就是那个"打包后双击弹错误框"的事故 —— ' +
    'startServer() 里 migrate() 必须在 registerAll() 之前。'
  );

  assert.ok(r.port > 0, `服务没真正监听端口，实际 ${r.port}`);
});

test('启动后 platforms 表里有数据（注册确实生效）', () => {
  const r = runInFreshDir('platforms');

  assert.equal(r.ok, true, `启动失败：${r.error}`);

  // 不能只保证"不报错" —— 要是有人为了让启动通过，
  // 干脆把 registerAll() 删了，那也是坏的。
  // 这里确认注册真的写进去了。
  assert.ok(
    r.platforms > 0,
    `platforms 表是空的（${r.platforms} 条）。\n` +
    '启动不报错了，但平台适配器没注册上 —— 采集功能会全挂。'
  );
});

test('数据库已存在时重复启动也正常', () => {
  // 第二次启动走的是"表已存在"路径，
  // migrate 应该是幂等的（IF NOT EXISTS），registerAll 应该是 upsert。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-startup-twice-'));

  const script = `
    import { startServer } from ${importSpec(path.join(ROOT, 'src/server.mjs'))};
    import { listPlatforms } from ${importSpec(path.join(ROOT, 'src/db/index.mjs'))};

    const out = [];
    for (let i = 0; i < 2; i++) {
      try {
        const server = await startServer(0);
        out.push({ ok: true, platforms: listPlatforms().length });
        await new Promise((r) => server.close(r));
      } catch (e) {
        out.push({ ok: false, error: e.message });
        break;
      }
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
    throw new Error(`重复启动失败：\n${detail || e.message}`);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch { }
  }

  const marker = '###RESULT###';
  const result = JSON.parse(stdout.slice(stdout.lastIndexOf(marker) + marker.length));

  assert.equal(result.length, 2, `应该跑完两轮，实际 ${result.length} 轮`);
  assert.equal(result[0].ok, true, `第一轮失败：${result[0].error}`);
  assert.equal(result[1].ok, true, `第二轮失败（migrate 不幂等？）：${result[1].error}`);
  assert.equal(
    result[0].platforms,
    result[1].platforms,
    '两轮平台数量不一致 —— 注册逻辑不是幂等的，会重复插入'
  );
});

test('startServer 里 migrate 必须排在 registerAll 之前', () => {
  // 静态检查：防止有人"整理代码"时把顺序调回去。
  // 这个顺序无法靠类型或 lint 发现，只能靠断言。
  const startIdx = SERVER_SRC.indexOf('export function startServer');
  assert.notEqual(startIdx, -1, '找不到 startServer 函数');

  // 只看函数体（到下一个顶层 export 或文件尾）
  const rest = SERVER_SRC.slice(startIdx);
  const nextExport = rest.indexOf('\nexport ', 1);
  const body = nextExport > 0 ? rest.slice(0, nextExport) : rest;

  const migrateIdx = body.indexOf('migrate(');
  const registerIdx = body.indexOf('registerAll(');

  assert.notEqual(migrateIdx, -1, 'startServer 里没有调用 migrate() —— 谁来建表？');
  assert.notEqual(registerIdx, -1, 'startServer 里没有调用 registerAll() —— 平台适配器不会注册');

  assert.ok(
    migrateIdx < registerIdx,
    'startServer() 里 migrate() 必须在 registerAll() 之前。\n' +
    `  当前 migrate 位置：${migrateIdx}\n` +
    `  当前 registerAll 位置：${registerIdx}\n` +
    '  registerAll() 会往 platforms 表写数据，表没建就写 → ' +
    '"no such table: platforms"，打包后必炸。'
  );
});
