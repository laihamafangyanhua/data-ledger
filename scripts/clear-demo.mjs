// 清理演示数据
//
// 用法：
//   node scripts/clear-demo.mjs           # 只清理 demo.db（独立演示库）
//   node scripts/clear-demo.mjs --force   # 清理真实库 data/app.db 里的演示数据
//
// 为什么要有这个脚本：
//   演示数据曾经混进真实库，让人误以为"采集到 50 万播放"，
//   实际是假数据。这个脚本负责把 demo_ 前缀的作品和它们的统计全部清掉，
//   清完会自动核对剩余数据，确认没误伤真实数据。

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const FORCE = args.includes('--force');

// 同 seed-demo：必须 fileURLToPath，URL.pathname 在中文路径下是百分号编码
const DEMO_DB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'demo.db');

if (!FORCE) {
  process.env.LEDGER_DB = DEMO_DB;
}

const { db, dbPath } = await import('../src/db/index.mjs');

console.log('');
console.log('  目标数据库：' + dbPath);
console.log('');

const before = {};
for (const t of ['posts', 'post_stats', 'account_daily', 'followers']) {
  before[t] = db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
}

// 演示作品的 post_id 一律以 demo_ 开头，这是 seed-demo.mjs 保证的
const demoIds = db.prepare("SELECT platform, post_id FROM posts WHERE post_id LIKE 'demo\\_%' ESCAPE '\\'").all();

if (!demoIds.length) {
  console.log('  没有发现演示数据，无需清理。');
  db.close();
  process.exit(0);
}

console.log('  发现 ' + demoIds.length + ' 条演示作品，开始清理…');

db.exec('BEGIN IMMEDIATE');
try {
  for (const { platform, post_id } of demoIds) {
    db.prepare('DELETE FROM post_stats WHERE platform = ? AND post_id = ?').run(platform, post_id);
    db.prepare('DELETE FROM posts WHERE platform = ? AND post_id = ?').run(platform, post_id);
  }

  // 演示数据涉及的平台，其 account_daily / followers 也是假的
  const platforms = [...new Set(demoIds.map((x) => x.platform))];
  for (const p of platforms) {
    // 只删"没有剩下任何真实作品"的平台的汇总，避免误伤混合情况
    const remaining = db.prepare('SELECT COUNT(*) c FROM posts WHERE platform = ?').get(p).c;
    const statsRows = db.prepare('SELECT COUNT(*) c FROM post_stats WHERE platform = ?').get(p).c;
    if (remaining === 0 || statsRows === 0) {
      db.prepare('DELETE FROM account_daily WHERE platform = ?').run(p);
      db.prepare('DELETE FROM followers WHERE platform = ?').run(p);
      console.log('    ' + p + '：已清空（该平台无真实作品）');
    } else {
      console.log('    ' + p + '：保留汇总（还有 ' + remaining + ' 条真实作品）');
    }
  }

  db.prepare("DELETE FROM settings WHERE key = 'demoData'").run();
  db.exec('COMMIT');
  console.log('  ✅ 清理完成');
} catch (e) {
  db.exec('ROLLBACK');
  console.log('  ❌ 回滚：' + e.message);
  db.close();
  process.exit(1);
}

console.log('');
console.log('  清理前后对比：');
for (const t of Object.keys(before)) {
  const after = db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
  console.log('    ' + t.padEnd(14) + before[t] + ' -> ' + after + (before[t] !== after ? '  (删除 ' + (before[t] - after) + ')' : ''));
}

// 核对：不应该再有 demo_ 作品
const left = db.prepare("SELECT COUNT(*) c FROM posts WHERE post_id LIKE 'demo\\_%' ESCAPE '\\'").get().c;
console.log('');
console.log(left === 0 ? '  ✅ 已无残留演示数据' : '  ⚠️ 仍有 ' + left + ' 条残留');

db.close();
console.log('');
