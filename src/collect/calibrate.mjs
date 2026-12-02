// 小红书校准机制 —— 上小红书之前必须先有的东西
//
// 为什么小红书需要单独的校准层，而抖音/公众号不需要：
//   抖音的数字来自 fiber 里的 statistics 对象，字段名带语义（play_count / digg_count）。
//   公众号的数字来自接口 JSON，字段名同样带语义（read_num / like_num）。
//   小红书后台的数字是**按图标出现顺序**读出来的：
//       n[0]=播放 n[1]=评论 n[2]=点赞 n[3]=收藏 n[4]=转发
//   平台哪天调整了图标顺序或增删了图标，这套映射就全错，而且**不会报任何错**，
//   界面上看起来一切正常，只是数字换位了。这是最危险的一种失败。
//
// 所以这里做两件事：
//   1. 抽检基线：人工在后台核对过的正确值存下来，每次采集后比对
//   2. 突变告警：某字段一天内翻倍或减半 → 标黄，让人去看一眼
//
// 这两个都不阻止采集（数据先存下来），只是把"可疑"显式标出来。

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.mjs';

const BASELINE_PATH = path.join(DATA_DIR, 'xhs-baseline.json');

/** 抽检基线：{ postId: { views, likes, comments, favorites, shares, checkedAt } } */
export function readBaseline() {
  try {
    return JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * 写入一条人工核对过的基线。
 * 用法：在后台亲眼看到某条笔记的播放 1234、赞 56、评 7、藏 8、转 9，
 *      就调 recordBaseline('笔记ID', { views:1234, likes:56, comments:7, favorites:8, shares:9 })
 */
export function recordBaseline(postId, metrics) {
  const all = readBaseline();
  all[postId] = { ...metrics, checkedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(BASELINE_PATH), { recursive: true });
  fs.writeFileSync(BASELINE_PATH, JSON.stringify(all, null, 2));
  return all[postId];
}

/**
 * 用基线校验一次采集结果。
 * @returns {{ checked: number, mismatches: Array<{postId, field, expected, actual}> }}
 */
export function verifyAgainstBaseline(posts) {
  const baseline = readBaseline();
  const mismatches = [];
  let checked = 0;

  for (const p of posts) {
    const base = baseline[p.postId];
    if (!base) continue;
    checked++;
    for (const field of ['views', 'likes', 'comments', 'favorites', 'shares']) {
      const expected = base[field];
      if (expected == null) continue;
      const actual = p[field];
      // 后台数据会自然增长，所以只要求"不小于基线"。
      // 比基线还小 → 一定是字段错位或读取错误
      if (actual == null || actual < expected) {
        mismatches.push({ postId: p.postId, field, expected, actual });
      }
    }
  }

  return { checked, mismatches };
}

/**
 * 字段突变检测：拿今天和上一次采集比，某字段突然翻倍或减半就标可疑。
 *
 * 为什么用"翻倍/减半"这个阈值：正常增长是渐进的，一天翻倍只有两种可能——
 * 要么作品真的爆了，要么字段读错了（比如把播放读成了点赞）。让人看一眼就能判断。
 *
 * @param {Array} today   今天的采集结果
 * @param {Array} previous 上一次的结果（同平台）
 * @returns {Array<{postId, field, from, to, ratio}>}
 */
export function detectDrift(today, previous, { threshold = 2 } = {}) {
  const prevMap = new Map((previous || []).map((p) => [p.postId, p]));
  const drift = [];

  for (const p of today || []) {
    const prev = prevMap.get(p.postId);
    if (!prev) continue;
    for (const field of ['views', 'likes', 'comments', 'favorites', 'shares']) {
      const from = prev[field];
      const to = p[field];
      if (from == null || to == null) continue;
      // 基数太小的时候比例没有意义（1 变成 2 也是"翻倍"）
      if (from < 10 && to < 10) continue;
      if (from === 0) {
        if (to >= 10) drift.push({ postId: p.postId, field, from, to, ratio: Infinity });
        continue;
      }
      const ratio = to / from;
      if (ratio >= threshold || ratio <= 1 / threshold) {
        drift.push({ postId: p.postId, field, from, to, ratio });
      }
    }
  }

  return drift;
}

/**
 * 汇总一次校准结论，给界面用。
 */
export function calibrationReport(posts, previous = null) {
  const { checked, mismatches } = verifyAgainstBaseline(posts);
  const drift = detectDrift(posts, previous);
  return {
    baselineChecked: checked,
    baselineOk: checked > 0 && mismatches.length === 0,
    mismatches,
    drift,
    // 没有基线就不算通过——必须人工抽检过至少一条
    needsManualCheck: checked === 0,
  };
}