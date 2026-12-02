// 诊断包 —— 给"身边熟人"装了你这个工具、出了问题来找你时用
//
// 场景：人家截个图说"采不到数"，你没法远程看他的机器。
// 让他点一下"导出诊断包"，发给你一个 JSON 文件，你打开就知道问题在哪。
//
// 铁律：诊断包里**绝不能有任何登录凭证**。
//   不带 Chrome profile、不带 cookie、不带 apiKey。
//   只带"能不能连上"这种布尔值和错误文本。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { config, DATA_DIR, SECRET_PATH } from './config.mjs';
import { db, dbPath, schemaVersion, platformName } from './db/index.mjs';
import { listBackups, backupDir } from './backup.mjs';
import { ids as adapterIds } from './collect/registry.mjs';

const OUT_DIR = path.join(DATA_DIR, 'diagnose');

/**
 * 收集诊断信息。返回纯对象，不含凭证。
 */
export function collect() {
  const now = new Date();

  // 环境
  const env = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    // 内存和 CPU 核数能帮助判断"是不是机器太慢导致超时"
    cpus: os.cpus()?.length ?? null,
    totalMemMB: Math.round(os.totalmem() / 1048576),
    freeMemMB: Math.round(os.freemem() / 1048576),
    uptimeHours: Math.round(os.uptime() / 3600),
  };

  // 数据库：路径改成占位符，避免把用户名/安装位置发给人（诊断包声明"可安全发送"）
  let dbInfo = { path: '<DATA_DIR>/app.db', sizeKB: null, version: null, tables: null, counts: null };
  try {
    dbInfo.sizeKB = fs.existsSync(dbPath) ? Math.round(fs.statSync(dbPath).size / 1024) : null;
    dbInfo.version = schemaVersion();
    dbInfo.tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((r) => r.name);
    dbInfo.counts = {
      platforms: db.prepare('SELECT COUNT(*) c FROM platforms').get().c,
      posts: db.prepare('SELECT COUNT(*) c FROM posts').get().c,
      postStats: db.prepare('SELECT COUNT(*) c FROM post_stats').get().c,
      accountDaily: db.prepare('SELECT COUNT(*) c FROM account_daily').get().c,
      followers: db.prepare('SELECT COUNT(*) c FROM followers').get().c,
      logs: db.prepare('SELECT COUNT(*) c FROM logs').get().c,
    };
    // 最早和最晚的采集日，能看出"是否断更"
    dbInfo.dayRange = db
      .prepare('SELECT MIN(day) a, MAX(day) b FROM post_stats')
      .get() || { a: null, b: null };
  } catch (e) {
    dbInfo.error = e.message;
  }

  // 平台状态
  //
  // 注意：光读 platforms 表不够。用户最常见的提问是"某平台采不到数"，
  // 而如果这个平台**从来没进过库**（还没跑过一次采集），表里根本没有这一行，
  // 诊断包里就会凭空少一个平台，看的人以为"没这个平台"。
  // 所以这里用已注册的适配器列表补齐，缺的标成 neverCollected。
  let platforms = [];
  try {
    const rows = db
      .prepare('SELECT id, name, enabled, login_at, last_sync_at, last_error FROM platforms ORDER BY id')
      .all();
    const inDb = new Map(rows.map((p) => [p.id, p]));

    // 已注册（= 代码里实现了）的平台，用来补齐"从来没采集过所以表里没行"的情况
    let registered = [];
    try {
      registered = adapterIds();
    } catch {
      // 采集层没加载过就跳过补齐，不因此让整个诊断失败
    }

    const allIds = [...new Set([...inDb.keys(), ...registered])].sort();
    platforms = allIds.map((id) => {
      const p = inDb.get(id);
      if (!p) {
        return {
          id,
          name: id,
          enabled: true,
          registered: true,
          neverCollected: true,   // 已实现但一次都没采集过
          loggedIn: false,
          lastSyncAt: null,
          lastError: null,
        };
      }
      return {
        id: p.id,
        name: p.name,
        enabled: !!p.enabled,
        registered: registered.length === 0 || registered.includes(p.id),
        neverCollected: !p.last_sync_at && !p.login_at,
        loggedIn: !!p.login_at,
        lastSyncAt: p.last_sync_at,
        lastError: p.last_error,
      };
    });
  } catch (e) {
    platforms = [{ error: e.message }];
  }

  // 最近日志
  let logs = [];
  try {
    logs = db
      .prepare('SELECT ts, scope, platform, action, result FROM logs ORDER BY id DESC LIMIT 80')
      .all();
  } catch (e) {
    logs = [{ error: e.message }];
  }

  // 配置：**只带非敏感项**
  const cfg = {
    collectTime: config.collect?.time,
    platforms: config.collect?.platforms,
    chromePort: config.chrome?.port,
    webPort: config.web?.port,
    llm: {
      baseURL: config.llm?.baseURL,
      model: config.llm?.model,
      // 只告诉"配没配"，不给值
      apiKeyConfigured: (() => {
        try {
          const s = JSON.parse(fs.readFileSync(SECRET_PATH, 'utf8'));
          return !!s.llmApiKey;
        } catch {
          return false;
        }
      })(),
    },
    backup: { dir: config.backup?.dir ? '<DATA_DIR>/backups' : null, keepDays: config.backup?.keepDays },
  };

  // 备份情况
  const backups = listBackups().slice(0, 10).map((b) => ({
    name: b.name,
    sizeKB: Math.round(b.bytes / 1024),
    mtime: b.mtime,
  }));

  return {
    generatedAt: now.toISOString(),
    generatedAtLocal: now.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }),
    note: '本文件不含任何登录凭证、Cookie 或 API Key，可安全发送。',
    env,
    db: dbInfo,
    platforms,
    config: cfg,
    backups: { dir: '<DATA_DIR>/backups', items: backups },
    logs,
  };
}

/**
 * 导出诊断包到文件。
 * @returns {{ ok: true, file: string, bytes: number } | { ok: false, error: string }}
 */
export function exportDiagnose() {
  try {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const t = new Date(Date.now() + 8 * 3600e3);
    const p = (n) => String(n).padStart(2, '0');
    const name =
      `diagnose-${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}` +
      `-${p(t.getUTCHours())}${p(t.getUTCMinutes())}${p(t.getUTCSeconds())}.json`;
    const file = path.join(OUT_DIR, name);

    const data = collect();
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');

    return { ok: true, file, bytes: fs.statSync(file).size };
  } catch (e) {
    return { ok: false, error: `导出失败：${e.message}` };
  }
}

/**
 * 快速自检：把常见故障点逐项检查一遍，给"通过/有问题"的结论。
 * 这个比诊断包更有用——用户自己就能看到哪一项红了。
 */
export function selfCheck() {
  const checks = [];

  // 1. Node 版本
  const major = Number(process.version.slice(1).split('.')[0]);
  checks.push({
    name: 'Node 版本',
    level: major >= 22 ? 'ok' : 'bad',
    detail: `${process.version}${major >= 22 ? '' : '（需要 22.13 以上）'}`,
  });

  // 2. 数据库能读写
  try {
    const r = db.prepare('SELECT COUNT(*) c FROM platforms').get();
    checks.push({
      name: '数据库',
      level: 'ok',
      detail: `正常，${r.c} 个平台`,
    });
  } catch (e) {
    checks.push({ name: '数据库', level: 'bad', detail: e.message });
  }

  // 3. 数据库版本和代码是否匹配
  try {
    const v = schemaVersion();
    checks.push({
      name: '数据库版本',
      level: v > 0 ? 'ok' : 'bad',
      detail: v > 0 ? `v${v}` : '未初始化，重启程序会自动建表',
    });
  } catch (e) {
    checks.push({ name: '数据库版本', level: 'bad', detail: e.message });
  }

  // 4. 各平台登录态
  //    这里也要用"库里有的 + 代码里注册过的"并集，否则一个平台没被采集过就完全不出现，
  //    用户会以为它是正常的。
  let idsForCheck = [];
  try {
    idsForCheck = adapterIds();
  } catch {
    // 采集层没加载过，只查库
  }
  const rowsForCheck = (() => {
    try {
      return db.prepare('SELECT id, name, login_at, last_sync_at, last_error FROM platforms ORDER BY id').all();
    } catch {
      return [];
    }
  })();
  const checkIds = [...new Set([...rowsForCheck.map((r) => r.id), ...idsForCheck])].sort();

  for (const id of checkIds) {
    const p = rowsForCheck.find((r) => r.id === id);
    // 还没入库的平台用 id 查中文名，别在界面上显示英文 id
    const label = p?.name || platformName(id);
    if (!p) {
      checks.push({ name: `${label} 初始化`, level: 'warn', detail: '还没采集过，先去登录然后手动采一次' });
    } else if (p.last_error) {
      checks.push({ name: `${label} 采集`, level: 'warn', detail: p.last_error.slice(0, 80) });
    } else if (!p.login_at) {
      checks.push({ name: `${label} 登录`, level: 'warn', detail: '还没登录过，需要扫码' });
    } else {
      checks.push({ name: `${label} 登录`, level: 'ok', detail: '已登录' });
    }
  }

  // 5. 最近有没有采集成功
  try {
    const last = db
      .prepare("SELECT ts FROM logs WHERE action = 'batch-done' ORDER BY id DESC LIMIT 1")
      .get();
    if (!last) {
      checks.push({ name: '采集记录', level: 'warn', detail: '还没成功采集过' });
    } else {
      const hours = (Date.now() - Date.parse(last.ts)) / 3600e3;
      checks.push({
        name: '采集记录',
        level: hours > 48 ? 'warn' : 'ok',
        detail:
          hours > 48
            ? `上次成功是 ${Math.round(hours / 24)} 天前，可能断了`
            : `上次成功在 ${Math.round(hours)} 小时前`,
      });
    }
  } catch (e) {
    checks.push({ name: '采集记录', level: 'bad', detail: e.message });
  }

  // 6. 磁盘空间
  try {
    const st = fs.statfsSync ? fs.statfsSync(DATA_DIR) : null;
    if (st) {
      const freeGB = Math.round((st.bsize * st.bavail) / 1073741824);
      checks.push({
        name: '磁盘空间',
        level: freeGB < 1 ? 'bad' : 'ok',
        detail: `剩余 ${freeGB} GB`,
      });
    }
  } catch {
    // statfs 在部分平台不可用，跳过
  }

  // 7. 大模型配置
  try {
    const s = JSON.parse(fs.readFileSync(SECRET_PATH, 'utf8'));
    checks.push({
      name: '大模型',
      level: s.llmApiKey ? 'ok' : 'warn',
      detail: s.llmApiKey ? '已配置 API Key' : '未配置，AI 解读不可用（不影响采集）',
    });
  } catch {
    checks.push({ name: '大模型', level: 'warn', detail: '未配置，AI 解读不可用（不影响采集）' });
  }

  const bad = checks.filter((c) => c.level === 'bad').length;
  const warn = checks.filter((c) => c.level === 'warn').length;

  return {
    ok: bad === 0,
    summary: bad ? `${bad} 项有问题` : warn ? `${warn} 项待处理` : '全部正常',
    checks,
  };
}

export { OUT_DIR as diagnoseDir };
