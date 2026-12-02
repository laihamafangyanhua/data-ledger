// 备份单测
//
// 备份是"数据丢了能不能救回来"的唯一保障，所以不能只测"函数返回 ok"。
// 必须真的验证产出的文件：
//   1. 是能被独立打开的 SQLite（不依赖 -wal / -shm）
//   2. 表结构和数据都在
//   3. 主库继续写入后，旧备份不受影响（快照语义）
//   4. 坏文件不能被当成有效备份恢复
//
// 注意：测试库默认不备份（backupNow 会直接拒绝），
// 这里用 force + outDir 显式打开，输出到系统临时目录，不污染 data/backups。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { db, dbPath, savePosts, bjDay } from '../src/db/index.mjs';
import { backupNow, listBackups, pruneBackups, restore, backupDir } from '../src/backup.mjs';

/** 每个测试用独立的临时目录，互不干扰，跑完就删 */
function tmpDir(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `ledger-bk-${tag}-`));
  return d;
}

/** 用只读连接打开一个 .db，确认它是完整可用的数据库 */
function openReadOnly(file) {
  const c = new DatabaseSync(file, { readOnly: true });
  try {
    return c;
  } catch (e) {
    c.close();
    throw e;
  }
}

// ---------------------------------------------------- 基本产出

test('备份：测试库默认拒绝备份（防止假数据挤掉真备份）', () => {
  const r = backupNow({ tag: 'should-refuse' });
  assert.equal(r.ok, false);
  assert.match(r.error, /测试库/);
});

test('备份：force 时能产出文件', () => {
  const dir = tmpDir('basic');
  try {
    const r = backupNow({ tag: 'unit', force: true, outDir: dir });
    assert.equal(r.ok, true, r.error);
    assert.ok(fs.existsSync(r.file));
    assert.ok(r.bytes > 1024, `文件太小：${r.bytes}`);
    // 文件名精确到秒（6 位 HHmmss），保证同一分钟内多次备份不撞名
    assert.match(path.basename(r.file), /^app-\d{4}-\d{2}-\d{2}-\d{6}-unit\.db$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('备份：产出是没有 -wal 依赖的单文件数据库', () => {
  const dir = tmpDir('nowal');
  try {
    const r = backupNow({ tag: 'nowal', force: true, outDir: dir });
    assert.equal(r.ok, true, r.error);

    // 备份目录里只应该有 .db，不该有 -wal / -shm
    const files = fs.readdirSync(dir);
    assert.ok(!files.some((f) => f.endsWith('-wal')), '备份不应产生 -wal');
    assert.ok(!files.some((f) => f.endsWith('-shm')), '备份不应产生 -shm');

    // 直接只读打开能读到表
    const c = openReadOnly(r.file);
    try {
      const tables = c
        .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        .all()
        .map((x) => x.name);
      for (const t of ['posts', 'post_stats', 'account_daily', 'followers', 'platforms', 'logs', 'settings']) {
        assert.ok(tables.includes(t), `备份里缺表 ${t}`);
      }
      // VACUUM INTO 产出的库 journal_mode 是 delete，不是 wal
      const jm = c.prepare('PRAGMA journal_mode').get();
      assert.equal(String(Object.values(jm)[0]).toLowerCase(), 'delete');
    } finally {
      c.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('备份：数据真的进去了（不是空壳）', () => {
  const dir = tmpDir('data');
  try {
    // 先往测试库写一条可识别的数据
    const day = bjDay();
    const pid = `bk-test-${Date.now()}`;
    savePosts('douyin', [
      {
        postId: pid,
        title: '备份测试作品',
        url: 'https://example.com/bk',
        publishedAt: '2026-11-01T00:00:00.000Z',
        kind: 'video',
        views: 4321, likes: 12, comments: 3, favorites: 4, shares: 5,
      },
    ]);

    const r = backupNow({ tag: 'data', force: true, outDir: dir });
    assert.equal(r.ok, true, r.error);

    const c = openReadOnly(r.file);
    try {
      const row = c
        .prepare('SELECT title, views FROM posts p JOIN post_stats s USING (platform, post_id) WHERE p.post_id = ?')
        .get(pid);
      assert.ok(row, '备份里找不到刚写的作品');
      assert.equal(row.title, '备份测试作品');
      assert.equal(row.views, 4321);
    } finally {
      c.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('备份：快照语义 —— 备份后继续写主库，备份文件内容不变', () => {
  const dir = tmpDir('snapshot');
  try {
    const pid1 = `snap-a-${Date.now()}`;
    savePosts('xhs', [{ postId: pid1, title: '快照A', kind: 'video', views: 100 }]);

    const r = backupNow({ tag: 'snapshot', force: true, outDir: dir });
    assert.equal(r.ok, true, r.error);

    // 备份之后再写一条
    const pid2 = `snap-b-${Date.now()}`;
    savePosts('xhs', [{ postId: pid2, title: '快照B', kind: 'video', views: 200 }]);

    const c = openReadOnly(r.file);
    try {
      const a = c.prepare('SELECT COUNT(*) c FROM posts WHERE post_id = ?').get(pid1).c;
      const b = c.prepare('SELECT COUNT(*) c FROM posts WHERE post_id = ?').get(pid2).c;
      assert.equal(a, 1, '备份里应该有先写的作品');
      assert.equal(b, 0, '备份里不该有备份之后写的作品');
    } finally {
      c.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------- 列表与清理

test('列表：空目录返回空数组', () => {
  const dir = tmpDir('empty');
  try {
    assert.deepEqual(listBackups({ dir }), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('列表：目录不存在也不报错', () => {
  assert.deepEqual(listBackups({ dir: path.join(os.tmpdir(), 'ledger-no-such-dir-xyz') }), []);
});

test('列表：按时间倒序，最新在前', () => {
  const dir = tmpDir('list');
  try {
    for (const tag of ['a', 'b', 'c']) {
      const r = backupNow({ tag, force: true, outDir: dir });
      assert.equal(r.ok, true, r.error);
    }
    const items = listBackups({ dir });
    assert.equal(items.length, 3);
    // 倒序：mtime 递减
    for (let i = 1; i < items.length; i++) {
      assert.ok(items[i - 1].mtime >= items[i].mtime, '列表顺序应为最新在前');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('清理：keepDays=0 时全部删掉', () => {
  const dir = tmpDir('prune');
  try {
    backupNow({ tag: 'p1', force: true, outDir: dir });
    backupNow({ tag: 'p2', force: true, outDir: dir });
    assert.equal(listBackups({ dir }).length, 2);

    const removed = pruneBackups({ keepDays: 0, dir });
    assert.equal(removed.length, 2);
    assert.equal(listBackups({ dir }).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('清理：keepDays=0 连跑 20 轮都必须删干净，不能偶发漏一个', () => {
  // 这是本轮抓到的偶发 bug（原实现有 1/30 概率失败）：
  // pruneBackups 用 `mtime < Date.now() - keepDays*86400e3` 判断，
  // keepDays=0 时等于 `mtime < 现在`。
  // 但刚写出的文件 mtime 可能**正好等于**当前毫秒，
  // 于是"不是小于"就被留下 —— 表现出来就是"删了一次还剩下一个"。
  //
  // 单次跑测试几乎测不出来，所以这里连跑 20 轮把它钉死。
  // 修法：keepDays <= 0 直接全删，不做时间比较。
  for (let round = 0; round < 20; round++) {
    const dir = tmpDir(`prune-stress-${round}`);
    try {
      backupNow({ tag: 'a', force: true, outDir: dir });
      backupNow({ tag: 'b', force: true, outDir: dir });
      const n = listBackups({ dir }).length;
      assert.equal(n, 2, `第 ${round} 轮应写出 2 个备份`);

      const removed = pruneBackups({ keepDays: 0, dir });
      assert.equal(removed.length, 2, `第 ${round} 轮应删掉 2 个，实际 ${removed.length}`);
      assert.equal(listBackups({ dir }).length, 0, `第 ${round} 轮目录应为空`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('备份：同一秒内连续备份不覆盖，不会丢已有备份', () => {
  // 这是真实踩过的 bug：文件名原来只精确到分钟，
  // 同一分钟内用同一个 tag 备份两次，第二次会把第一次的删掉。
  // 真实场景就是连点两次"立即备份"，第一次的备份凭空消失。
  const dir = tmpDir('same-second');
  try {
    const a = backupNow({ tag: 'manual', force: true, outDir: dir });
    const b = backupNow({ tag: 'manual', force: true, outDir: dir });
    const c = backupNow({ tag: 'manual', force: true, outDir: dir });

    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(c.ok, true);

    // 三个文件必须都存在
    assert.equal(fs.existsSync(a.file), true, '第一个备份不能被后来的覆盖掉');
    assert.equal(fs.existsSync(b.file), true);
    assert.equal(fs.existsSync(c.file), true);

    // 文件名互不相同
    assert.equal(new Set([a.file, b.file, c.file]).size, 3, '三个备份必须是三个不同的文件');

    assert.equal(listBackups({ dir }).length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('备份：文件名精确到秒（不含毫秒，便于人读）', () => {
  const dir = tmpDir('stampfmt');
  try {
    const r = backupNow({ tag: 't', force: true, outDir: dir });
    const base = path.basename(r.file);
    // 形如 app-2026-11-30-221755-t.db，日期 + 6 位时分秒
    assert.match(base, /^app-\d{4}-\d{2}-\d{2}-\d{6}-t\.db$/, `文件名格式不对：${base}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('清理：keepDays=30 时不动新备份', () => {
  const dir = tmpDir('keep');
  try {
    backupNow({ tag: 'keep', force: true, outDir: dir });
    const removed = pruneBackups({ keepDays: 30, dir });
    assert.deepEqual(removed, []);
    assert.equal(listBackups({ dir }).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------- 恢复的防护

test('恢复：文件不存在时明确报错', () => {
  const r = restore('definitely-not-exists.db');
  assert.equal(r.ok, false);
  assert.match(r.error, /不存在/);
});

test('恢复：把非 SQLite 文件当备份时要拒绝', () => {
  const dir = tmpDir('bad4');
  try {
    const bad = path.join(dir, 'fake.db');
    fs.writeFileSync(bad, 'this is not a database at all', 'utf8');
    const r = restore(bad);
    assert.equal(r.ok, false);
    assert.match(r.error, /打不开|没有预期的表结构/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('恢复：表结构太少的库要拒绝（避免覆盖成空库）', () => {
  const dir = tmpDir('thin');
  try {
    const thin = path.join(dir, 'thin.db');
    const c = new DatabaseSync(thin);
    c.exec('CREATE TABLE only_one (x TEXT)');
    c.close();

    const r = restore(thin);
    assert.equal(r.ok, false);
    assert.match(r.error, /没有预期的表结构/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------- 目录信息

test('备份目录：默认指向 data/backups', () => {
  assert.ok(backupDir.includes('backups'), `实际：${backupDir}`);
  assert.ok(path.isAbsolute(backupDir));
});

test('数据库文件：测试模式下落在 test.db', () => {
  assert.match(dbPath, /test\.db$/, `测试应使用独立库，实际：${dbPath}`);
});
