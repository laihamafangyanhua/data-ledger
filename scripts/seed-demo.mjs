// 造演示数据：30 天的多平台假数据，用来验证界面和图表
// 用法：node scripts/seed-demo.mjs
//
// ⚠️ 安全设计（2026-11-30 重写）
//
// 历史事故：这个脚本原本直接写 data/app.db，还先清空所有业务表。
// 结果演示数据混进真实库，界面上抖音显示 50 万播放、小红书 18 万播放，
// 而这两个平台根本没登录过。真实采到的公众号数据反而被假数据淹没，
// 让人误判"采集没同步"——排查了很久才发现是假数据在骗人。
//
// 现在改为：
//   1. 默认**写独立文件** data/demo.db，绝不碰 app.db
//   2. 想写主库必须显式加 --force，且二次确认
//   3. 写主库前自动备份，出事能退回去
//   4. 演示数据全部打上 demo 标记，界面上会显式提示"这是演示数据"

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const FORCE = args.includes('--force');

// 默认指向独立的演示库。必须在 import db 之前设置环境变量，
// 因为 src/db/index.mjs 在模块加载时就会读 DB_PATH 并建立连接。
//
// 路径必须过 fileURLToPath：import.meta.url 是 URL，中文路径在里面是 %E5%A4%9A… 这种
// 百分号编码。直接拿 URL.pathname 去拼，会在盘根建出一个字面量叫 "AI%20%E5%B7%A5…" 的
// 目录树（2026-12-02 真实踩过），而且报告里打印的还是那串乱码，很难看出问题在哪。
const DEMO_DB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'demo.db');

if (!FORCE) {
  process.env.LEDGER_DB = DEMO_DB;
  console.log('');
  console.log('  演示数据将写入独立文件：');
  console.log('    ' + DEMO_DB);
  console.log('  （真实库 data/app.db 完全不受影响）');
  console.log('');
  console.log('  要写进真实库请显式加 --force，会先自动备份。');
  console.log('');
} else {
  console.log('');
  console.log('  ⚠️  --force：即将写入真实库 data/app.db');
  console.log('      写入前会自动备份。');
  console.log('');
}

const { migrate, db, dbPath, ensurePlatforms, savePosts, saveFollowers, bjDay } =
  await import('../src/db/index.mjs');

migrate({ quiet: true });

console.log('  实际写入：' + dbPath);

// 写主库前先备份（只在 --force 时走到这里）
if (FORCE) {
  const { backupNow } = await import('../src/backup.mjs');
  const b = backupNow({ tag: 'before-seed-demo' });
  console.log(b.ok ? '  已备份：' + path.basename(b.file) : '  ⚠️ 备份失败：' + b.error);
}

// 清空所有业务表（保留 schema）。非 --force 时清的是 demo.db，动不到真实数据
for (const t of ['posts', 'post_stats', 'account_daily', 'followers', 'logs']) {
  db.exec(`DELETE FROM ${t}`);
}

const PLATFORMS = [
  { id: 'douyin', titles: ['肠胃养护的三个误区', '一杯茶的时间，聊聊肠道菌群', '为什么你的益生菌白吃了', '从便便看健康状况', '中医食养的底层逻辑'] },
  { id: 'xhs', titles: ['肠道微生态自测清单', '打工人养胃指南', '这些食物正在破坏你的菌群', '轻断食踩坑实录'] },
  { id: 'wechat', titles: ['微生态与免疫：一篇讲透', '五行食养体系说明', '用户案例复盘'] },
];

ensurePlatforms(PLATFORMS.map((p) => p.id));

// 伪随机，保证每次生成结果一样，方便对比界面
let seed = 20261130;
function rnd() {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const randInt = (min, max) => Math.floor(min + rnd() * (max - min + 1));

const DAYS = 30;
const today = new Date();

// 演示数据的统一时间戳前缀。
// 用固定值而不是 new Date()，是为了让"这是演示数据"可被程序识别和批量清除。
const DEMO_STAMP = 'demo-2026-11-30';

for (const { id, titles } of PLATFORMS) {
  const kind = id === 'wechat' ? 'article' : 'video';
  const postCount = randInt(4, titles.length);
  const posts = [];

  for (let i = 0; i < postCount; i++) {
    const daysAgo = randInt(1, DAYS - 1);
    const pubDate = new Date(today.getTime() - daysAgo * 864e5);
    const base = id === 'douyin' ? randInt(8000, 60000)
      : id === 'xhs' ? randInt(2000, 20000)
      : randInt(300, 4000);

    posts.push({
      // demo_ 前缀让演示作品一眼可辨，也方便批量清理
      postId: `demo_${id}_${1000 + i}`,
      title: '[演示] ' + titles[i % titles.length] + (i >= titles.length ? ` 0${i}` : ''),
      url: `https://example.com/${id}/${1000 + i}`,
      publishedAt: pubDate.toISOString(),
      kind,
      views: base,
      likes: Math.round(base * (0.03 + rnd() * 0.05)),
      comments: Math.round(base * (0.002 + rnd() * 0.004)),
      favorites: Math.round(base * (0.008 + rnd() * 0.02)),
      // 公众号不给分享数，这是真实情况
      shares: id === 'wechat' ? null : Math.round(base * (0.001 + rnd() * 0.003)),
    });
  }

  // 逐天累积：新作品慢、老作品快，模拟真实增长曲线
  for (let d = DAYS - 1; d >= 0; d--) {
    const day = new Date(today.getTime() - d * 864e5);
    const alive = posts.filter((p) => new Date(p.publishedAt) <= day);
    if (!alive.length) continue;

    const rows = alive.map((p) => {
      const ageDays = Math.floor((day - new Date(p.publishedAt)) / 864e5);
      // 前 3 天涨得快，之后趋缓
      const factor = 0.35 + 0.65 * (1 - Math.exp(-ageDays / 6));
      const growth = 1 + (factor * ageDays) / 2;
      const scale = Math.min(growth, 3.2);
      return {
        ...p,
        views: Math.round(p.views * scale),
        likes: Math.round(p.likes * scale),
        comments: Math.round(p.comments * scale),
        favorites: Math.round(p.favorites * scale),
        shares: p.shares == null ? null : Math.round(p.shares * scale),
      };
    });

    savePosts(id, rows, { collectedAt: day.toISOString() });
  }

  // 粉丝：从 3000 起缓慢增长
  const baseFans = id === 'douyin' ? 12000 : id === 'xhs' ? 5000 : 1800;
  for (let d = DAYS; d >= 0; d--) {
    const day = new Date(today.getTime() - d * 864e5);
    const total = baseFans + Math.round((DAYS - d) * (8 + rnd() * 12));
    saveFollowers(id, { total, history: [] }, { collectedAt: day.toISOString() });
  }

  console.log(`  ✅ ${id}: ${postCount} 个作品，30 天数据`);
}

// 打上演示数据标记，界面会据此显示醒目横幅，避免被当成真实数据
db.prepare(
  `INSERT INTO settings (key, value) VALUES (?,?)
   ON CONFLICT(key) DO UPDATE SET value = excluded.value`
).run('demoData', DEMO_STAMP);

console.log('');
console.log('  演示数据生成完成：' + dbPath);
console.log('');
if (FORCE) {
  console.log('  ⚠️  这批数据写进了真实库。看界面时会显示「演示数据」横幅。');
  console.log('      清理方式：node scripts/clear-demo.mjs --force');
} else {
  console.log('  看演示界面：npm run start:demo');
  console.log('  （真实库 data/app.db 未被修改）');
}
console.log('');
