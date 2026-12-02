// 小红书校准工具（命令行）
//
// 用途：采集前先人工核对，把"正确值"存成基线。以后每次采集都会比对，
//       字段错位会立刻被发现，而不是静默写错数。
//
// 用法：
//   node scripts/calibrate-xhs.mjs                 列出需要核对的笔记
//   node scripts/calibrate-xhs.mjs --set <笔记ID>   交互式录入（按提示输入五项指标）
//   node scripts/calibrate-xhs.mjs --check         用现有基线校验最近一次采集
//
// 为什么必须做这一步：小红书后台的数字是按图标位置读的（见 src/collect/calibrate.mjs）。
// 平台一改版就全错，且不报错。没有基线 = 没人能发现错了。

import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { db } from '../src/db/index.mjs';
import { recordBaseline, verifyAgainstBaseline, readBaseline } from '../src/collect/calibrate.mjs';

const args = process.argv.slice(2);

/**
 * 取每条小红书笔记的最新一天数据。
 * 不能直接 JOIN 后取前 20 行——post_stats 是每日快照，同一条笔记会有 N 天 N 行，
 * 直接取会把一条笔记刷满整个列表。用窗口函数取每条的 max(day)。
 */
function latestXhsPosts() {
  return db
    .prepare(
      `SELECT p.post_id, p.title, s.views, s.likes, s.comments, s.favorites, s.shares, s.day
       FROM posts p
       JOIN post_stats s
         ON s.platform = p.platform AND s.post_id = p.post_id
       WHERE p.platform = 'xhs'
         AND s.day = (SELECT MAX(day) FROM post_stats
                      WHERE platform = 'xhs' AND post_id = p.post_id)
       ORDER BY s.views DESC NULLS LAST
       LIMIT 30`
    )
    .all();
}

const FIELDS = [
  ['views', '播放量'],
  ['likes', '点赞'],
  ['comments', '评论'],
  ['favorites', '收藏'],
  ['shares', '转发'],
];

async function list() {
  const posts = latestXhsPosts();
  if (!posts.length) {
    console.log('还没有小红书数据。先点「立即采集」，或手动跑一次采集。');
    return;
  }
  const baseline = readBaseline();
  console.log('\n最近采集的小红书笔记：\n');
  console.log('  状态  ID                      播放      赞      评      藏      转   标题');
  console.log('  ' + '─'.repeat(96));
  for (const p of posts) {
    const mark = baseline[p.post_id] ? ' ✓  ' : '    ';
    const pad = (v) => String(v ?? '–').padStart(7);
    console.log(
      `  ${mark}${p.post_id.padEnd(22)}${pad(p.views)}${pad(p.likes)}${pad(p.comments)}${pad(p.favorites)}${pad(p.shares)}   ${String(p.title).slice(0, 24)}`
    );
  }
  const unchecked = posts.filter((p) => !baseline[p.post_id]);
  console.log('');
  console.log(`共 ${posts.length} 条，已核对 ${posts.length - unchecked.length} 条。`);
  if (unchecked.length) {
    console.log(`建议至少核对 3 条：node scripts/calibrate-xhs.mjs --set <ID>`);
  }
}

async function setBaseline(postId) {
  const post = db
    .prepare(
      `SELECT p.post_id, p.title, s.views, s.likes, s.comments, s.favorites, s.shares
       FROM posts p
       JOIN post_stats s ON s.platform = p.platform AND s.post_id = p.post_id
       WHERE p.platform = 'xhs' AND p.post_id = ?
       ORDER BY s.day DESC LIMIT 1`
    )
    .get(postId);

  if (!post) {
    console.error(`没找到笔记 ${postId}。先跑一次采集，或检查 ID 是否写对。`);
    process.exit(1);
  }

  console.log(`\n笔记：${post.title}`);
  console.log(`采集到的值：播放 ${post.views}｜赞 ${post.likes}｜评 ${post.comments}｜藏 ${post.favorites}｜转 ${post.shares}`);
  console.log('\n请打开小红书后台，找到这条笔记，把**后台显示的真实数字**填进来。');
  console.log('（直接回车 = 用采集到的值，表示这个字段是对的）\n');

  const rl = readline.createInterface({ input: stdin, output: stdout });
  const metrics = {};
  try {
    for (const [key, label] of FIELDS) {
      const hint = post[key] == null ? '' : ` [${post[key]}]`;
      const ans = (await rl.question(`  ${label}${hint}: `)).trim();
      metrics[key] = ans === '' ? post[key] : Number(ans);
      if (ans !== '' && (!Number.isSafeInteger(metrics[key]) || metrics[key] < 0)) {
        console.error(`  ${label} 必须是非负整数，收到：${ans}`);
        process.exit(1);
      }
    }
  } finally {
    rl.close();
  }

  recordBaseline(postId, metrics);
  console.log(`\n✓ 基线已保存。以后每次采集都会和它比对。`);
  console.log(`  基线文件：data/xhs-baseline.json`);
}

function check() {
  const rows = db
    .prepare(
      `SELECT p.post_id, s.views, s.likes, s.comments, s.favorites, s.shares
       FROM posts p
       JOIN post_stats s ON s.platform = p.platform AND s.post_id = p.post_id
       WHERE p.platform = 'xhs'
       ORDER BY s.day DESC LIMIT 100`
    )
    .all()
    .map((r) => ({
      postId: r.post_id,
      views: r.views,
      likes: r.likes,
      comments: r.comments,
      favorites: r.favorites,
      shares: r.shares,
    }));

  const r = verifyAgainstBaseline(rows);
  if (r.checked === 0) {
    console.log('还没有任何基线。先跑 --set 核对至少 3 条。');
    return;
  }
  if (!r.mismatches.length) {
    console.log(`✓ 已核对 ${r.checked} 条，全部符合基线。`);
    return;
  }
  console.error(`✗ 发现 ${r.mismatches.length} 处不符合基线，字段可能错位：\n`);
  for (const m of r.mismatches) {
    console.error(`  ${m.postId} 的 ${m.field}：基线 ${m.expected}，现在 ${m.actual}`);
  }
  console.error('\n后台数据只会增长，比基线小说明读错了字段。请检查 xhs.mjs 的 stats 位置映射。');
  process.exit(1);
}

// ---------------------------------------------------------------- 入口

if (args.includes('--check')) {
  check();
} else if (args.includes('--set')) {
  const id = args[args.indexOf('--set') + 1];
  if (!id) {
    console.error('用法：node scripts/calibrate-xhs.mjs --set <笔记ID>');
    process.exit(1);
  }
  await setBaseline(id);
} else {
  await list();
}
