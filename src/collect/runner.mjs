// 采集调度：按账号 → 按平台逐个跑，一个失败不影响其他。
// 这是系统里最容易出问题的一环，所以策略很保守：
//   1. 单账号单平台失败 → 记 last_error，保留上次成功数据，继续下一个
//   2. 校验不过 → 整批不写，记错误详情
//   3. 登录失效 → 明确标记，界面提示去扫码
//   4. 每次采集写一条日志，出问题能回溯
//
// 多账号（v2）：
//   浏览器的生命周期改成按账号管 —— 一个账号一个 Chrome profile，
//   采 A 号就拉起 A 的 profile，采完关掉，再拉 B 的。
//   这样两个公众号的登录态互不干扰，也绝对不会把 A 的数据存到 B 名下。

import { all as allAdapters, get as getAdapter } from './registry.mjs';
import { validatePosts, validateFollowers, EmptyResult, ValidationError } from './validate.mjs';
import {
  savePosts, saveFollowers, setPlatformState, log, nowIso, ensurePlatforms,
  listPlatforms, DEFAULT_ACCOUNT,
} from '../db/index.mjs';
import { profileDirFor } from '../paths.mjs';

/**
 * 采集单个平台的单个账号。
 * @param {object} adapter
 * @param {object} browser
 * @param {object} [opts]
 * @param {string} [opts.accountId] 账号 id，默认 'default'
 * @returns {{ id, accountId, ok: true, posts: number, followers: number|null } | { id, accountId, ok: false, error, reason }}
 */
export async function collectOne(adapter, browser, { accountId = DEFAULT_ACCOUNT } = {}) {
  const startedAt = nowIso();
  const id = adapter.id;
  let postCount = null;
  let followerCount = null;
  const tag = accountId === DEFAULT_ACCOUNT ? id : `${id}/${accountId}`;

  try {
    // 1. 先确认登录态，避免后面一通乱跑
    const login = await adapter.checkLogin(browser);
    if (!login || login.ok !== true) {
      const reason = (login && login.reason) || '未登录';
      setPlatformState(id, { error: `登录失效：${reason}` }, { accountId });
      log('collect', 'login-failed', { platform: id, result: `${tag} ${reason}` });
      return { id, accountId, ok: false, error: `登录失效：${reason}`, reason: 'not_logged_in' };
    }
    setPlatformState(id, { loginAt: startedAt }, { accountId });

    // 2. 列作品
    const raw = await adapter.listPosts(browser);
    const posts = validatePosts(raw, { platform: id });
    // authoritative: true —— 这里拿到的是平台当前的完整在架列表，
    // 没出现在里面的作品就是真下架了，可以安全淘汰（只淘汰本账号的）。
    const saved = savePosts(id, posts, { accountId, collectedAt: startedAt, authoritative: true });
    postCount = saved.count;

    // 3. 粉丝（失败不算整体失败，粉丝是次要数据）
    try {
      const followers = await adapter.getFollowers(browser);
      const ok = validateFollowers(followers, { platform: id });
      const f = saveFollowers(id, ok, { accountId, collectedAt: startedAt });
      followerCount = f.total;
    } catch (e) {
      log('collect', 'followers-failed', { platform: id, result: `${tag} ${e.message}` });
    }

    setPlatformState(id, { syncAt: startedAt, error: null }, { accountId });
    log('collect', 'ok', {
      platform: id,
      result: `${tag} 作品 ${postCount} 条，总播放 ${saved.totalViews ?? '未知'}，粉丝 ${followerCount ?? '未知'}`,
    });
    return { id, accountId, ok: true, posts: postCount, followers: followerCount };
  } catch (e) {
    // 分类记录错误，界面能据此给出不同的提示
    let reason = 'error';
    if (e instanceof EmptyResult) reason = e.reason || 'empty';
    else if (e instanceof ValidationError) reason = 'invalid';
    else if (/未登录|not.?login|扫码/i.test(e.message)) reason = 'not_logged_in';

    const msg = String(e.message || e).slice(0, 220);
    setPlatformState(id, { error: msg }, { accountId });
    log('collect', 'failed', { platform: id, result: `${tag} ${msg}` });
    return { id, accountId, ok: false, error: msg, reason };
  }
}

/**
 * 本次要采的 (平台, 账号) 列表。
 *
 * 规则：
 *   - 只采 platforms 表里 enabled=1 的账号槽
 *   - only 给了就只看这些平台；accounts 给了就只看这些账号
 *   - 一个 (平台, 账号) 一条，按账号分组后返回
 *
 * @returns {{ accountId: string, targets: {adapter, accountId}[] }[]}
 */
function planTargets({ only = null, accounts = null, targets = null } = {}) {
  const rows = listPlatforms().filter((r) => r.enabled !== 0);
  const wantedPlatform = only && only.length ? new Set(only) : null;
  const wantedAccount = accounts && accounts.length ? new Set(accounts) : null;
  const wantedTargets = targets == null ? null : new Set(targets.map((t) => `${t.id}\u0000${t.accountId}`));

  const planned = [];
  for (const r of rows) {
    if (wantedPlatform && !wantedPlatform.has(r.id)) continue;
    if (wantedAccount && !wantedAccount.has(r.account_id)) continue;
    if (wantedTargets && !wantedTargets.has(`${r.id}\u0000${r.account_id}`)) continue;
    const adapter = getAdapter(r.id);
    if (!adapter) continue;
    planned.push({ adapter, accountId: r.account_id });
  }
  // 默认账号排最前，其余按 id
  planned.sort((a, b) => {
    if (a.accountId !== b.accountId) {
      if (a.accountId === DEFAULT_ACCOUNT) return -1;
      if (b.accountId === DEFAULT_ACCOUNT) return 1;
      return a.accountId.localeCompare(b.accountId);
    }
    return a.adapter.id.localeCompare(b.adapter.id);
  });

  // 按账号分组，保持顺序
  const groups = [];
  for (const t of planned) {
    let g = groups.find((x) => x.accountId === t.accountId);
    if (!g) {
      g = { accountId: t.accountId, targets: [] };
      groups.push(g);
    }
    g.targets.push(t);
  }
  return groups;
}

/**
 * 跑一批采集。
 *
 * 浏览器按账号切换：进一个账号组先 `launch`（profileDir 变了 Cdp 会自动重启 Chrome），
 * 组内平台逐个采，整组采完关掉 Chrome 再进下一组。
 * 采完最后一组，由调用方（server / scheduler）在 finally 里再 shutdown 一次兜底。
 *
 * @param {object} opts
 * @param {object} opts.browser createBrowserFacade() 返回的对象
 * @param {string[]|null} [opts.only] 只跑这些平台
 * @param {string[]|null} [opts.accounts] 只跑这些账号
 * @param {{id:string, accountId:string}[]|null} [opts.targets] 只跑这些平台·账号组合；null = 不限制
 * @param {boolean} [opts.headless] 无头，默认 true
 * @param {(p: object) => void} [opts.onProgress]
 */
export async function collectAll({ browser, only = null, accounts = null, targets = null, headless = true, onProgress = null } = {}) {
  ensurePlatforms(allAdapters().map((a) => a.id));
  const groups = planTargets({ only, accounts, targets });

  if (!groups.length) {
    return { results: [], totalPosts: 0, message: '没有可采的账号（可能都停用了，或者还没登录过）' };
  }

  const results = [];
  for (const g of groups) {
    if (onProgress) onProgress({ phase: 'account', accountId: g.accountId, count: g.targets.length });
    try {
      await browser.launch({ headless, profileDir: profileDirFor(g.accountId) });
    } catch (e) {
      // 这一组一个都采不了（通常是 Chrome 起不来 / 端口被外部实例占着）
      for (const t of g.targets) {
        const r = { id: t.adapter.id, accountId: g.accountId, ok: false, error: e.message, reason: 'browser' };
        results.push(r);
        setPlatformState(t.adapter.id, { error: e.message }, { accountId: g.accountId });
        if (onProgress) onProgress({ phase: 'done', ...r });
      }
      log('collect', 'launch-failed', { result: `${g.accountId}: ${e.message}` });
      continue;
    }
    for (const t of g.targets) {
      if (onProgress) onProgress({ phase: 'start', id: t.adapter.id, accountId: g.accountId });
      const r = await collectOne(t.adapter, browser, { accountId: g.accountId });
      results.push(r);
      if (onProgress) onProgress({ phase: 'done', ...r });
    }
    // 这一组采完就关 Chrome：下一个账号是另一个 profile，反正要重启；
    // 关掉也保证任务管理器里不会挂着一个没用的 Chrome。
    try {
      await browser.shutdown({ force: true });
    } catch { /* 尽力了 */ }
  }

  const okCount = results.filter((r) => r.ok).length;
  const accountCount = groups.length;
  // 汇总在后端算好（铁律：前端不做计算）。UI 的完成提示直接用这个数。
  const totalPosts = results.reduce((n, r) => n + (r.ok ? Number(r.posts) || 0 : 0), 0);
  // 只有全部成功才记 batch-done；部分成功必须留给调度重试，避免失败目标当天不再补跑。
  const batchAction = okCount === results.length ? 'batch-done' : okCount > 0 ? 'batch-partial' : 'batch-failed';
  log('collect', batchAction, {
    result: `${okCount}/${results.length} 成功（${accountCount} 个账号）`,
  });
  return { results, totalPosts, message: `${okCount}/${results.length} 个账号·平台成功` };
}
