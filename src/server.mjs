// HTTP 服务：提供页面、给前端 JSON、触发采集、管配置
// 只监听 127.0.0.1，无鉴权（本机自用，一人一装）

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, writeSecret, readSecret } from './config.mjs';
import { ASSET_DIR, DIAGNOSE_DIR, DATA_DIR, EXPORT_DIR, dataLocationInfo } from './paths.mjs';
import {
  migrate, schemaVersion, log, getSetting, setSetting, listPlatforms, platformName,
  addAccount, renameAccount, setAccountEnabled, removeAccount, db,
} from './db/index.mjs';
import * as q from './db/queries.mjs';
import { rangeFromQuery } from './db/queries.mjs';
import { toCsv, buildZip, COLUMNS, csvPostRows } from './export.mjs';
import { collectAll } from './collect/runner.mjs';
import { acquireCollectLock, releaseCollectLock, collectLockHolder } from './collect/lock.mjs';
import {
  createBrowserFacade,
  openLoginPage,
  shutdownBrowser,
  beginLoginSession,
  cancelLoginSession,
  loginSessionState,
} from './collect/browser.mjs';
import { get as getAdapter, all as allAdapters } from './collect/registry.mjs';
import { registerAll } from './collect/platforms/index.mjs';
import { readBaseline } from './collect/calibrate.mjs';
import { platformMeta, columnsFor } from './platform-meta.mjs';
import { analyze } from './llm.mjs';
import {
  chatStream,
  listModels,
  llmConfig,
  saveLlmConfig,
  buildChatContext,
  testConnection,
  PROFILES,
} from './chat.mjs';
import { backupNow, listBackups, backupDir, pruneBackups, restore } from './backup.mjs';
import { exportDiagnose, selfCheck } from './diagnose.mjs';
import { schedulerStatus, runNow, parseTimeOfDay } from './scheduler.mjs';

// 静态资源目录：开发时是项目根，打包后在 asar 里（只读）
const ROOT = ASSET_DIR;
const UI_DIR = path.join(ROOT, 'ui');
const PORT = config.web?.port || 8788;

// 应用版本号：读 package.json。打包后在 asar 里 Electron 的 fs 也能读；
// 读不到就给 null，关于卡会显示「–」，不要编一个假的
const APP_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || null;
  } catch {
    return process.env.LEDGER_APP_VERSION || null;
  }
})();

// 恢复备份后主连接已关、库文件已换，必须重启进程新库才生效。
// 桌面版由 electron/main.mjs 注册真正的重启（app.relaunch + quit）；
// 命令行模式没人注册，就如实告诉前端"请手动重启"，不装死。
let restartHandler = null;
export function setRestartHandler(fn) {
  restartHandler = typeof fn === 'function' ? fn : null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function send(res, code, body, type = 'application/json; charset=utf-8') {
  const isStr = typeof body === 'string' || Buffer.isBuffer(body);
  const payload = isStr ? body : JSON.stringify(body);
  res.writeHead(code, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(payload);
}

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

// 采集任务状态（单进程内，同一时间只允许跑一个）
const job = { running: false, startedAt: null, finishedAt: null, result: null, error: null, progress: [] };

/**
 * 跑一轮采集。
 *
 * 关于浏览器的生命周期（这是用户最关心的一点）：
 *   用户的原话是"只有采集数据的时候才会弹出浏览器"。
 *   所以这里的规则是：**采集开始才拉起 Chrome，采完立刻关掉。**
 *   不采集的时候任务管理器里不该有任何 Chrome 在跑。
 *
 *   但手动采集和定时采集要区别对待：
 *     · 手动（用户在界面上点）：看得见窗口，万一要扫码能马上处理
 *     · 手动（点「立即采集」）：也走无头 —— 采集是读数据，不需要给人看。
 *       四个平台串行开页面，如果是有头窗口，用户会看到抖音→公众号→小红书
 *       →视频号一个接一个切，像被"顶掉"（用户实测反馈）。
 *     · 定时（每天后台跑）：同样无头，不能每天早上 8:30 突然弹个窗口
 *
 *   登录是唯一弹窗口的场景，而且只在用户主动点某个平台的「去登录」时发生，
 *   一次一个，由 openLoginPage() 负责，和这个函数完全分开。
 *
 * @param {string[]|null} only 只采这些平台
 * @param {object} opts
 * @param {boolean} opts.headless 无头模式（默认 true，采集永远不弹窗）
 * @param {string[]|null} [opts.accounts] 只采这些账号；null = 全部启用的账号
 */
async function runCollect(only, { headless = true, accounts = null } = {}) {
  if (job.running) return { ok: false, error: '上一次采集还在跑' };
  if (['pending', 'closing'].includes(loginSessionState().status)) {
    return { ok: false, error: '登录进行中，请等登录窗口关闭后再采集' };
  }
  // 和定时采集共用一把锁：两边各查各的 running 时，
  // 定时+手动会同时跑两个 collectAll，finally 的 shutdownBrowser 互关对方的 Chrome。
  const lock = acquireCollectLock('manual');
  if (!lock.ok) return { ok: false, error: '定时采集还在跑，等它结束再采' };
  job.running = true;
  job.startedAt = new Date().toISOString();
  job.finishedAt = null;
  job.result = null;
  job.error = null;
  job.progress = [];

  const browser = createBrowserFacade();
  try {
    // 浏览器由 collectAll 按账号管：一个账号一个 profile，进组时 launch、出组时 shutdown。
    // 这里不再提前 launch —— 提前拉起来用的是默认 profile，多账号时第一组就得重启。
    const r = await collectAll({
      browser,
      only,
      accounts,
      headless,
      onProgress: (p) => job.progress.push({ ...p, at: Date.now() }),
    });
    job.result = r;
    return { ok: true, ...r };
  } catch (e) {
    job.error = e.message;
    log('collect', 'job-failed', { result: e.message });
    return { ok: false, error: e.message };
  } finally {
    job.running = false;
    job.finishedAt = new Date().toISOString();
    releaseCollectLock('manual');

    // ⚠ 关键：不管成功失败都要关浏览器。
    // 放在 finally 里，异常路径也走得到 —— 否则采集中途报错，
    // 那个 Chrome 就永远挂在后台了（这正是上一版的毛病）。
    try {
      const r = await shutdownBrowser();
      if (r.closed) log('collect', 'browser-closed', { result: r.reason });
    } catch (e) {
      log('collect', 'browser-close-failed', { result: e.message });
    }
  }
}

/** 取当前看板数据，组装成给模型看的上下文 */
function currentSnapshot() {
  return {
    overview: q.overview({}),
    trend: q.trend({ days: 30 }),
    topPosts: q.topPosts({ days: 30, limit: 8 }),
    platformStatus: listPlatforms(),
  };
}

// ---------------------------------------------------------------- 本地服务防护
//
// 只监听 127.0.0.1 不够：恶意网页可以把自己的域名 DNS 重绑定到 127.0.0.1，
// 此时浏览器认为它与本服务同源，能读 /api/export.zip、改 /api/settings。
// 两道防线：
//   1. Host 必须是 127.0.0.1:<port> / localhost:<port> / [::1]:<port>
//   2. 写接口（POST）的 Origin 必须是本机来源；Electron 的 file:// 页面发来的是
//      Origin: null 或没有 Origin，也要放行
const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
function checkLocalRequest(req, res) {
  const host = (req.headers.host || '').toLowerCase();
  const hostName = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  if (!ALLOWED_HOSTS.has(hostName)) {
    send(res, 403, { error: '拒绝访问：Host 不是本机地址' });
    return false;
  }
  const isWrite = req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE';
  if (isWrite) {
    const origin = req.headers.origin;
    if (origin && origin !== 'null') {
      let ok = false;
      try {
        const ou = new URL(origin);
        ok = ALLOWED_HOSTS.has(ou.hostname) || ou.protocol === 'file:';
      } catch {
        ok = false;
      }
      if (!ok) {
        send(res, 403, { error: '拒绝访问：请求来源不是本机' });
        return false;
      }
    }
  }
  return true;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const p = url.pathname;
  if (!checkLocalRequest(req, res)) return;
  try {
    // ---------------- 静态文件
    if (p === '/' || p === '/index.html') {
      return send(res, 200, fs.readFileSync(path.join(UI_DIR, 'index.html')), MIME['.html']);
    }
    if (p.startsWith('/ui/')) {
      const file = path.join(UI_DIR, p.slice(4));
      if (!file.startsWith(UI_DIR)) return send(res, 403, { error: '非法路径' });
      if (!fs.existsSync(file)) return send(res, 404, { error: '文件不存在' });
      return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
    }

    // ---------------- 只读 API
    //
    // 所有读接口统一接受 from / to（YYYY-MM-DD，含两端）/ account（账号 id）。
    // 不传 from/to 就退回 days（兼容旧前端和测试）。
    if (p === '/api/overview') {
      return send(res, 200, q.overview({ day: url.searchParams.get('day') || undefined }));
    }
    if (p === '/api/trend') {
      return send(res, 200, q.trend({
        ...rangeFromQuery(url.searchParams),
        account: url.searchParams.get('account'),
      }));
    }
    if (p === '/api/analysis') {
      return send(res, 200, q.analysis({
        ...rangeFromQuery(url.searchParams),
        platform: url.searchParams.get('platform') || null,
        account: url.searchParams.get('account') || null,
      }));
    }
    // 按平台分栏：四平台指标口径不同，各算一份，绝不跨平台相加
    if (p === '/api/platform-breakdown') {
      const only = url.searchParams.getAll('platform').filter(Boolean);
      return send(res, 200, q.platformBreakdown({
        ...rangeFromQuery(url.searchParams),
        only: only.length ? only : null,
        account: url.searchParams.get('account') || null,
      }));
    }
    if (p === '/api/top-posts') {
      return send(res, 200, q.topPosts({
        ...rangeFromQuery(url.searchParams),
        limit: Number(url.searchParams.get('limit')) || 20,
        platform: url.searchParams.get('platform') || null,
        account: url.searchParams.get('account') || null,
      }));
    }
    if (p === '/api/post') {
      const platform = url.searchParams.get('platform');
      const postId = url.searchParams.get('postId');
      if (!platform || !postId) return send(res, 400, { error: '缺 platform 或 postId' });
      return send(res, 200, q.postSeries(platform, postId, url.searchParams.get('account') || null));
    }

    // ---------------- 账号
    //
    // 每行 = 一个 (平台, 账号) 槽。默认账号 'default' 老数据迁移后自动有。
    // 加账号 = 建一个槽 + 之后给它扫码（走 /api/login 带 accountId）。
    if (p === '/api/accounts' && req.method === 'GET') {
      const slots = listPlatforms().map((r) => ({ ...r, name: r.name || platformName(r.id) }));
      return send(res, 200, { accounts: slots });
    }
    if (p === '/api/accounts' && req.method === 'POST') {
      const body = await readJson(req);
      if (!body.platform) return send(res, 400, { error: '缺 platform' });
      if (!getAdapter(body.platform)) return send(res, 400, { error: '没有这个平台' });
      const label = typeof body.label === 'string' ? body.label.trim().slice(0, 30) : '';
      if (!label) return send(res, 400, { error: '给账号起个名字，比如「主号」「小号」' });
      const r = addAccount(body.platform, { label });
      if (!r.created) return send(res, 409, { error: '已经有一个同名账号了', accountId: r.accountId });
      return send(res, 200, { ok: true, accountId: r.accountId, label });
    }
    if (p === '/api/accounts/rename' && req.method === 'POST') {
      const body = await readJson(req);
      if (!body.platform || !body.accountId) return send(res, 400, { error: '缺 platform 或 accountId' });
      renameAccount(body.platform, body.accountId, String(body.label || '').trim().slice(0, 30));
      return send(res, 200, { ok: true });
    }
    if (p === '/api/accounts/toggle' && req.method === 'POST') {
      const body = await readJson(req);
      if (!body.platform || !body.accountId) return send(res, 400, { error: '缺 platform 或 accountId' });
      setAccountEnabled(body.platform, body.accountId, !!body.enabled);
      log('ui', 'account-toggle', { platform: body.platform, result: `${body.accountId} → ${body.enabled ? 'on' : 'off'}` });
      return send(res, 200, { ok: true });
    }
    // ⚠ 真删：连同该账号的全部作品 / 统计 / 粉丝数据一起删。前端必须先弹确认。
    if (p === '/api/accounts/delete' && req.method === 'POST') {
      const body = await readJson(req);
      if (!body.platform || !body.accountId) return send(res, 400, { error: '缺 platform 或 accountId' });
      if (body.confirm !== true) return send(res, 400, { error: '删除账号需要 confirm=true' });
      const r = removeAccount(body.platform, body.accountId);
      if (!r.ok) return send(res, 400, { error: r.error });
      return send(res, 200, { ok: true, removed: r.removed });
    }

    // ---------------- 导出
    //
    // CSV：当前视图（平台 / 账号 / 日期区间）的作品表，Excel 直接能开（带 BOM）。
    // zip：作品 + 每日汇总 + 粉丝三张表 + manifest.json，换电脑 / 给别人都能用。
    if (p === '/api/export.csv' && req.method === 'GET') {
      const range = rangeFromQuery(url.searchParams);
      const platform = url.searchParams.get('platform') || null;
      const account = url.searchParams.get('account') || null;
      const rows = csvPostRows(q.exportPosts({ ...range, platform, account }), platformName);
      const csv = toCsv(rows, COLUMNS.posts);
      const name = `数据账房-作品-${platform || '全部'}-${range.from}_${range.to}.csv`;
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      });
      return res.end(csv);
    }
    if (p === '/api/export.zip' && req.method === 'GET') {
      const range = rangeFromQuery(url.searchParams);
      const platform = url.searchParams.get('platform') || null;
      const account = url.searchParams.get('account') || null;
      const posts = q.exportPosts({ ...range, platform, account });
      const daily = q.exportDaily({ ...range, platform, account });
      const fans = q.exportFollowers({ ...range, platform, account });
      const manifest = {
        app: '数据账房',
        exportedAt: new Date().toISOString(),
        range,
        platform,
        account,
        counts: { posts: posts.length, daily: daily.length, followers: fans.length },
        columns: Object.fromEntries(Object.entries(COLUMNS).map(([k, v]) => [k, v.map((c) => c.label)])),
      };
      const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
      const zip = buildZip([
        { name: 'posts.csv', data: toCsv(csvPostRows(posts, platformName), COLUMNS.posts) },
        { name: 'daily.csv', data: toCsv(daily.map((r) => ({ ...r, platform: platformName(r.platform) })), COLUMNS.daily) },
        { name: 'followers.csv', data: toCsv(fans.map((r) => ({ ...r, platform: platformName(r.platform) })), COLUMNS.followers) },
        { name: 'manifest.json', data: JSON.stringify(manifest, null, 2) },
      ]);
      const name = `数据账房-数据包-${stamp}.zip`;
      log('ui', 'export-zip', { result: `${posts.length} 作品 / ${range.from}~${range.to}` });
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      });
      return res.end(zip);
    }
    if (p === '/api/status') {
      return send(res, 200, {
        ...q.status(),
        job,
        schemaVersion: schemaVersion(),
        scheduler: schedulerStatus(),
        // 扫码登录会话：前端靠它显示"等你去扫 / 已登录 / 超时"
        login: loginSessionState(),
        // 设置页「关于」卡用：版本号 + 数据目录（用户老问"数据备份在 C 盘吗"，直接写出来）
        appVersion: APP_VERSION,
        dataDir: DATA_DIR,
      });
    }
    if (p === '/api/platforms') {
      const baseline = readBaseline();
      const baselineCount = Object.keys(baseline).length;
      const adapters = allAdapters();
      return send(res, 200, adapters.map((a) => {
        const meta = platformMeta(a.id);
        return {
          id: a.id,
          name: a.name,
          kind: a.kind,
          loginUrl: a.loginUrl,
          experimental: !!a.experimental,
          needsCalibration: a.id === 'xhs',
          calibrationDone: a.id === 'xhs' ? baselineCount : null,
          // 指标能力：界面据此决定显示哪些列、用什么名字
          viewsLabel: meta.viewsLabel,
          accent: meta.accent,
          note: meta.note,
          available: meta.available,
          extra: meta.extra,
          columns: columnsFor(a.id),
        };
      }));
    }

    // ---------------- 设置
    if (p === '/api/settings' && req.method === 'GET') {
      const llm = llmConfig();
      return send(res, 200, {
        collectTime: getSetting('collectTime', config.collect?.time || '08:30'),
        autoCollect: getSetting('autoCollect', '1') === '1',
        // 大模型：走 llmConfig 统一出口，前端不用再自己拼
        llm: {
          provider: llm.provider,
          baseURL: llm.baseURL,
          model: llm.model,
          effort: llm.effort,
          effortParam: llm.effortParam,
          keyConfigured: !!readSecret('llmApiKey'),
          configured: llm.configured,
          profiles: Object.values(PROFILES).map((x) => ({
            id: x.id,
            name: x.name,
            baseURL: x.baseURL,
            models: x.models,
            effortParam: x.effortParam,
            note: x.note,
            noKey: !!x.noKey,
          })),
        },
        // 兼容旧前端的平铺字段
        llmBaseURL: llm.baseURL,
        llmModel: llm.model,
        llmKeyConfigured: !!readSecret('llmApiKey'),
        scheduler: schedulerStatus(),
      });
    }
    if (p === '/api/settings' && req.method === 'POST') {
      const body = await readJson(req);

      if (typeof body.collectTime === 'string') {
        if (!parseTimeOfDay(body.collectTime)) {
          return send(res, 400, { error: '时间格式应为 HH:MM，小时 00–23、分钟 00–59，比如 08:30' });
        }
        setSetting('collectTime', body.collectTime);
        log('ui', 'setting-changed', { result: `采集时间 ${body.collectTime}` });
      }
      if (typeof body.autoCollect === 'boolean') {
        setSetting('autoCollect', body.autoCollect ? '1' : '0');
      }
      if (typeof body.llmApiKey === 'string' && body.llmApiKey.trim()) {
        writeSecret('llmApiKey', body.llmApiKey.trim());
        log('ui', 'llm-key-set', { result: '已保存' });
      }
      if (body.clearLlmKey) {
        writeSecret('llmApiKey', '');
        log('ui', 'llm-key-clear', { result: '已清除' });
      }
      // 大模型配置（供应商 / 地址 / 模型 / 思考强度）
      if (body.llm && typeof body.llm === 'object') {
        try {
          saveLlmConfig(body.llm);
        } catch (e) {
          return send(res, 400, { error: e.message || '大模型配置不合法' });
        }
        log('ui', 'llm-config-saved', { result: `${body.llm.provider || ''}/${body.llm.model || ''}/${body.llm.effort || ''}` });
      }
      const saved = llmConfig();
      return send(res, 200, { ok: true, llm: { keyConfigured: !!saved.apiKey, configured: saved.configured } });
    }

    // ---------------- 大模型：配置与模型列表
    if (p === '/api/llm-config') {
      const llm = llmConfig();
      return send(res, 200, {
        provider: llm.provider,
        baseURL: llm.baseURL,
        model: llm.model,
        effort: llm.effort,
        effortParam: llm.effortParam,
        keyConfigured: !!llm.apiKey,
        configured: llm.configured,
        profiles: Object.values(PROFILES).map((x) => ({
          id: x.id,
          name: x.name,
          baseURL: x.baseURL,
          models: x.models,
          effortParam: x.effortParam,
          note: x.note,
          noKey: !!x.noKey,
        })),
      });
    }
    if (p === '/api/models' && req.method === 'GET') {
      const r = await listModels();
      return send(res, 200, r);
    }
    if (p === '/api/models' && req.method === 'POST') {
      const body = await readJson(req);
      const r = await listModels({
        provider: body.llm?.provider,
        baseURL: body.llm?.baseURL,
        apiKey: typeof body.llmApiKey === 'string' && body.llmApiKey.trim() ? body.llmApiKey.trim() : undefined,
      });
      return send(res, 200, r);
    }
    // 测试连接：只发一条最小请求，验证地址 / Key / 模型名。
    // 设置页的「测试连接」按钮走这里；临时 Key 只在内存里用，不落盘。
    if (p === '/api/llm-test' && req.method === 'POST') {
      const body = await readJson(req);
      const r = await testConnection({
        provider: body.llm?.provider,
        baseURL: body.llm?.baseURL,
        model: body.llm?.model,
        apiKey: typeof body.llmApiKey === 'string' && body.llmApiKey.trim() ? body.llmApiKey.trim() : undefined,
      });
      log('llm', r.ok ? 'test-ok' : 'test-failed', {
        result: r.ok ? `${r.model} · ${r.ms}ms` : `${r.error}${r.status ? ` (HTTP ${r.status})` : ''}`,
      });
      return send(res, 200, r);
    }

    // ---------------- 对话（SSE 流式）
    //
    // 为什么用 SSE 而不是 WebSocket：这是一问一答的单向流，SSE 够用，
    // 而且只需要普通 fetch + ReadableStream，不用额外依赖。
    if (p === '/api/chat' && req.method === 'POST') {
      const body = await readJson(req);
      const userText = String(body.message || '').trim();
      if (!userText) return send(res, 400, { error: '消息是空的' });

      // 组装本轮快照：按用户当前看的平台 / 账号 / 日期区间
      const ctx = buildChatContext(
        { overview: q.overview, breakdown: q.platformBreakdown, platforms: listPlatforms },
        {
          days: Number(body.days) || 30,
          from: body.from || null,
          to: body.to || null,
          platform: body.platform || null,
          account: body.account || null,
        }
      );
      const history = Array.isArray(body.history) ? body.history : [];

      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      // 客户端断开就把取消信号透传给上游大模型，避免继续烧 token 到 120 秒超时
      const clientAbort = new AbortController();
      const onClientClose = () => clientAbort.abort();
      req.on('close', onClientClose);
      res.on('close', onClientClose);

      const emit = (obj) => {
        if (res.writableEnded || res.destroyed || clientAbort.signal.aborted) return;
        res.write(`data: ${JSON.stringify(obj)}\n\n`);
      };

      const r = await chatStream({
        messages: [...history, { role: 'user', content: userText }],
        context: ctx,
        override: { model: body.model, effort: body.effort },
        onChunk: emit,
        signal: clientAbort.signal,
      });
      req.off('close', onClientClose);
      res.off('close', onClientClose);
      emit({ type: 'end', ok: r.ok, error: r.error || null });
      res.end();

      log('llm', r.ok ? 'chat-ok' : 'chat-failed', {
        result: r.ok ? `${r.text.length} 字 / 思考 ${r.reasoning.length} 字` : r.error,
      });
      return;
    }

    // ---------------- AI 解读
    if (p === '/api/analyze' && req.method === 'POST') {
      const snap = currentSnapshot();
      if (!snap.overview.dataUntil) {
        return send(res, 400, { error: '还没有采到数据，先采集一次再让 AI 解读' });
      }
      const r = await analyze(snap);
      if (!r.ok) {
        log('llm', 'analyze-failed', { result: r.error });
        return send(res, 400, { error: r.error });
      }
      log('llm', 'analyze-ok', { result: `${r.text.length} 字` });
      return send(res, 200, {
        ok: true,
        text: r.text,
        warning: r.warning || null,
        // 把喂给模型的上下文也给前端，让人能核对模型有没有瞎说
        context: r.context,
        usage: r.usage || null,
      });
    }

    // ---------------- 备份
    if (p === '/api/backups' && req.method === 'GET') {
      return send(res, 200, { dir: backupDir, items: listBackups() });
    }
    if (p === '/api/backup' && req.method === 'POST') {
      const r = backupNow({ tag: 'manual' });
      if (!r.ok) return send(res, 500, { error: r.error });
      pruneBackups();
      log('ui', 'backup-manual', { result: r.file });
      return send(res, 200, { ok: true, file: path.basename(r.file), bytes: r.bytes });
    }
    // 从备份恢复：覆盖当前库。restore() 内部会先保一份当前的当退路，
    // 保不出来就中止。成功后主连接已关，必须重启进程 —— 桌面版自动重启。
    if (p === '/api/restore' && req.method === 'POST') {
      const body = await readJson(req);
      const name = String(body?.name || '');
      if (!name || /[/\\]/.test(name) || !name.endsWith('.db')) {
        return send(res, 400, { error: '备份文件名不合法' });
      }
      if (body?.confirm !== true) {
        return send(res, 400, { error: '恢复会覆盖当前全部数据，必须显式确认' });
      }
      if (collectLockHolder()) {
        return send(res, 409, { error: '正在采集，等采集结束再恢复' });
      }
      // 先记日志再恢复：restore 成功后主连接已关、库已换成备份里的旧库，
      // 这之后的 db 日志要么写不进、要么写进旧库，都不对。
      log('ui', 'restore-start', { result: name });
      const r = restore(name, { db });
      if (!r.ok) {
        log('ui', 'restore-failed', { result: r.error });
        return send(res, 400, { error: r.error });
      }
      send(res, 200, {
        ok: true,
        restored: r.restored,
        safetyBackup: path.basename(r.safetyBackup),
        restarting: !!restartHandler,
        message: r.message,
      });
      // 等响应真正发出去再重启，不然前端收不到结果
      if (restartHandler) setTimeout(() => restartHandler(), 300);
      return;
    }

    // ---------------- 自检与诊断
    if (p === '/api/self-check') {
      return send(res, 200, selfCheck());
    }
    // 数据存在哪：界面上要显示。用户看到具体路径才有安全感，
    // 也才知道"整个文件夹拷走"到底拷的是什么。
    if (p === '/api/data-location') {
      return send(res, 200, dataLocationInfo());
    }
    if (p === '/api/diagnose' && req.method === 'POST') {
      const r = exportDiagnose();
      if (!r.ok) return send(res, 500, { error: r.error });
      log('ui', 'diagnose-export', { result: r.file });
      return send(res, 200, { ok: true, file: path.basename(r.file), bytes: r.bytes });
    }
    // 下载诊断包
    if (p === '/api/diagnose/download' && req.method === 'GET') {
      const name = url.searchParams.get('file');
      if (!name || /[/\\]/.test(name)) return send(res, 400, { error: '文件名不合法' });
      // ⚠ 必须用 DIAGNOSE_DIR，不能拼 ROOT/data ——
      // 打包后 ROOT 在 asar 里是只读的，那样永远 404。
      const file = path.join(DIAGNOSE_DIR, name);
      if (!fs.existsSync(file)) return send(res, 404, { error: '文件不存在' });
      const data = fs.readFileSync(file);
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="${name}"`,
      });
      return res.end(data);
    }

    // ---------------- 动作
    if (req.method === 'POST' && p === '/api/collect') {
      const body = await readJson(req);
      const only = Array.isArray(body.platforms) && body.platforms.length ? body.platforms : null;
      const accounts = Array.isArray(body.accounts) && body.accounts.length ? body.accounts : null;
      if (job.running) return send(res, 409, { error: '上一次采集还在跑' });
      if (schedulerStatus().running) return send(res, 409, { error: '定时采集还在跑，等它结束再采' });
      if (['pending', 'closing'].includes(loginSessionState().status)) {
        return send(res, 409, { error: '登录进行中，请等登录窗口关闭后再采集' });
      }
      runCollect(only, { accounts });
      return send(res, 202, { ok: true, message: '已开始采集' });
    }
    if (req.method === 'POST' && p === '/api/scheduler/run') {
      // 手动触发一次定时采集流程（含备份）
      if (job.running) return send(res, 409, { error: '上一次采集还在跑' });
      if (['pending', 'closing'].includes(loginSessionState().status)) {
        return send(res, 409, { error: '登录进行中，请等登录窗口关闭后再采集' });
      }
      if (schedulerStatus().running) return send(res, 409, { error: '定时采集还在跑' });
      runNow('manual-from-ui').catch(() => {});
      return send(res, 202, { ok: true, message: '已开始' });
    }
    if (req.method === 'POST' && p === '/api/login') {
      const body = await readJson(req);
      const adapter = getAdapter(body.platform);
      if (!adapter) return send(res, 400, { error: '没有这个平台' });
      // 给哪个账号登录：默认 'default'。多账号时每个账号一个 Chrome profile，各扫各的码
      const accountId = typeof body.accountId === 'string' && /^[a-z0-9-_]{1,40}$/.test(body.accountId)
        ? body.accountId
        : 'default';
      // 采集时不能开登录窗口：两个模式共用一个 Chrome 实例，
      // 中途切模式会把正在跑的采集页面全冲掉。
      if (job.running) return send(res, 409, { error: '采集进行中，请等它结束再登录' });
      if (schedulerStatus().running) return send(res, 409, { error: '定时采集进行中，请等它结束再登录' });
      // 新流程：打开登录页后后台自动轮询，检测到登录成功就自动关窗口。
      // 用户不需要再回来点"扫完了关闭"。
      try {
        await beginLoginSession(adapter, {
          accountId,
          // 登录过程里的大事记进 logs：以后再出"一直转圈"，看一眼日志就知道
          // 到底是没扫、扫了没登上、还是窗口被关了 —— 不用再翻 Chrome 浏览记录取证
          onEvent: (action, info) => log('login', action, { platform: info.platform, result: `${info.accountId}${info.error ? ' · ' + info.error : ''}` }),
        });
      } catch (e) {
        return send(res, 409, { error: e.message });
      }
      log('ui', 'open-login', { platform: adapter.id, result: accountId });
      return send(res, 200, { ok: true, message: '登录窗口已打开，请去 Chrome 扫码', login: loginSessionState() });
    }
    // 取消登录（用户关掉提示条）
    if (req.method === 'POST' && p === '/api/login/cancel') {
      if (job.running) return send(res, 409, { error: '采集进行中，不能关浏览器' });
      if (loginSessionState().status === 'closing') {
        return send(res, 409, { error: '登录已完成，正在关闭浏览器，请稍候' });
      }
      const r = await cancelLoginSession();
      log('ui', 'login-cancel', { result: 'cancelled' });
      return send(res, 200, { ok: true, closed: true });
    }
    // 收起"已登录 / 登录失败"提示条
    if (req.method === 'POST' && p === '/api/login/dismiss') {
      const { dismissLoginSession } = await import('./collect/browser.mjs');
      dismissLoginSession();
      return send(res, 200, { ok: true });
    }
    // 兼容旧前端的"扫完了"按钮：现在等价于立即检测一次
    if (req.method === 'POST' && p === '/api/login/done') {
      if (job.running) return send(res, 409, { error: '采集进行中，不能关浏览器' });
      const adapter = loginSessionState().platform ? getAdapter(loginSessionState().platform) : null;
      let verified = false;
      if (adapter && loginSessionState().status === 'pending') {
        try {
          const r = await adapter.checkLogin(createBrowserFacade());
          verified = r && r.ok === true;
        } catch { /* 没登录成功就按原流程关 */ }
      }
      const { loginSession } = await import('./collect/browser.mjs');
      await cancelLoginSession();
      if (verified) Object.assign(loginSession, { status: 'success', finishedAt: Date.now() });
      const r = await shutdownBrowser({ force: true });
      log('ui', 'login-done', { result: r.reason || 'closed' });
      return send(res, 200, { ok: true, closed: r.closed });
    }

    return send(res, 404, { error: '没有这个接口' });
  } catch (e) {
    // 详情只进日志。原始 e.message 可能含 SQL 语句 / 完整文件路径，
    // 直接回传前端既吓人也泄露内部结构。
    log('ui', 'request-error', { result: `${p} ${e.message}` });
    return send(res, 500, { error: '服务内部出错，详情已写进日志（设置 → 诊断可导出）' });
  }
});

/**
 * 启动 HTTP 服务。
 *
 * ⚠ 执行顺序是有讲究的，不能调换：
 *   1. migrate()    先建表
 *   2. registerAll() 再注册平台（它会往 platforms 表写数据）
 *   3. listen()     最后监听端口
 *
 * 为什么之前错了：
 *   原先是 registerAll() 在 migrate() 之前。开发模式下 data/app.db
 *   早就有表了，所以跑得好好的；但**打包成 exe 后是全新环境**，
 *   platforms 表还不存在，registerAll 直接抛
 *   "no such table: platforms"，整个程序起不来 ——
 *   表现就是双击 exe 弹一个错误框然后退出。
 *
 *   这类"只在全新环境才炸"的 bug，本地开发几乎测不出来，
 *   必须靠"干净目录实测"才能发现。
 */
export function startServer(port = PORT) {
  return new Promise((resolve, reject) => {
    // 1. 先建表 —— 必须在任何写库操作之前
    try {
      migrate({ quiet: true });
    } catch (e) {
      return reject(new Error(`数据库初始化失败：${e.message}`));
    }

    // 2. 注册平台适配器（会写 platforms 表）
    try {
      registerAll();
    } catch (e) {
      return reject(new Error(`平台注册失败：${e.message}`));
    }

    // 3. 最后监听端口
    server.listen(port, '127.0.0.1', () => {
      const v = schemaVersion();
      log('server', 'started', { result: `port=${port} schema=v${v}` });
      console.log(`数据账房已启动  http://127.0.0.1:${port}`);
      console.log(`数据库版本 v${v}`);
      console.log(`数据目录：${DATA_DIR}`);
      resolve(server);
    });

    server.on('error', (e) => {
      reject(new Error(`端口 ${port} 监听失败：${e.message}`));
    });
  });
}

export { server };
