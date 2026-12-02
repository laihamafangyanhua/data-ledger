// 备份 —— 数据库是最值钱的东西，丢了就没法重来
//
// 核心问题：SQLite 开了 WAL 模式后，直接 cp app.db 会得到**损坏或不完整**的副本。
// 因为最新的写入还在 app.db-wal 里，没合并进主库。
// 之前就踩过这个坑：cp 回来发现还是 0 条数据。
//
// 正确做法：用 VACUUM INTO，它由 SQLite 自己保证一致性，且产出的是干净的、
// 没有 WAL 的单文件数据库。比 checkpoint + cp 更可靠。

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.mjs';
import { BACKUP_DIR as DEFAULT_BACKUP_DIR } from './paths.mjs';
import { dbPath, isTestDb } from './db/index.mjs';

// 备份目录必须跟着 DATA_DIR 走（便携版铁律：数据在 exe 同级）。
// 原来 path.resolve('./data/backups') 依赖 cwd，打包后 cwd 不保证是 exe 目录，
// 备份可能写到程序文件夹之外。只有用户显式配了绝对路径才用自定义目录。
const configuredDir = config.backup?.dir;
const BACKUP_DIR =
  configuredDir && path.isAbsolute(configuredDir) ? configuredDir : DEFAULT_BACKUP_DIR;
const KEEP_DAYS = config.backup?.keepDays ?? 30;

/**
 * 北京时间的 YYYY-MM-DD-HHmmss，用作备份文件名。
 *
 * 精度必须到**秒**。原来只到分钟，导致同一个 tag 在一分钟内备份两次时
 * 文件名完全相同，后一次会把前一次删掉（见 backupNow 里的旧逻辑）。
 * 真实场景就是连点两次"立即备份"，第一次的备份凭空消失。
 */
function stamp(d = new Date()) {
  const t = new Date(d.getTime() + 8 * 3600e3);
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}` +
    `-${p(t.getUTCHours())}${p(t.getUTCMinutes())}${p(t.getUTCSeconds())}`
  );
}

/**
 * 找一个不冲突的文件名。
 *
 * 即使精确到秒，同一秒内连续两次备份仍可能撞名（脚本、测试、极快的手速）。
 * 撞名时加 -2 / -3 序号，**绝不删已存在的备份**。
 */
function uniqueName(dir, base) {
  let name = `${base}.db`;
  let i = 2;
  while (fs.existsSync(path.join(dir, name))) {
    name = `${base}-${i}.db`;
    i += 1;
  }
  return name;
}

/**
 * 做一次备份。
 * 用 VACUUM INTO，产出一个自包含的 .db 文件（不含 WAL）。
 *
 * @param {object} [opts]
 * @param {string} [opts.tag] 文件名后缀标记，如 'manual' / 'daily' / 'before-restore'
 * @param {boolean} [opts.force] 测试模式下也真的备份（仅单测用）
 * @param {string} [opts.outDir] 指定输出目录（仅单测用，避免污染真实备份目录）
 * @returns {{ ok: true, file: string, bytes: number } | { ok: false, error: string }}
 */
export function backupNow({ tag = 'auto', force = false, outDir = null } = {}) {
  try {
    // 测试库默认不备份：测试产生的假数据没有备份价值，还会挤掉真实备份
    if (isTestDb && !force) return { ok: false, error: '测试库里不备份' };

    const dir = outDir || BACKUP_DIR;
    fs.mkdirSync(dir, { recursive: true });

    // 撞名不覆盖，换个序号。绝不删已有备份 —— 那是用户的数据。
    const name = uniqueName(dir, `app-${stamp()}-${tag}`);
    const dest = path.join(dir, name);

    // 开一条独立连接做 VACUUM，避免和主连接的事务互相干扰
    const src = new DatabaseSync(dbPath);
    try {
      // 路径里的单引号要转义，Windows 反斜杠直接可用
      src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    } finally {
      src.close();
    }

    const bytes = fs.statSync(dest).size;
    if (bytes < 1024) {
      fs.unlinkSync(dest);
      return { ok: false, error: '备份文件异常小，可能失败' };
    }

    return { ok: true, file: dest, bytes };
  } catch (e) {
    return { ok: false, error: `备份失败：${e.message}` };
  }
}

/** 列出所有备份，按时间倒序 */
export function listBackups({ dir = BACKUP_DIR } = {}) {
  try {
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.db'))
      .map((f) => {
        const full = path.join(dir, f);
        const st = fs.statSync(full);
        return { name: f, file: full, bytes: st.size, mtime: st.mtime.toISOString() };
      })
      .sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
  } catch {
    return [];
  }
}

/**
 * 删掉超过 keepDays 的备份。
 * 只在自动备份后调用，手动备份也一视同仁（按时间算，不按 tag）。
 *
 * ⚠️ keepDays=0 是个特殊但合法的用法（"全删掉"），这里有个坑：
 *   原来的写法是 `mtime < Date.now() - 0`，也就是 `mtime < 现在`。
 *   刚写出来的文件，mtime 可能**正好等于**当前毫秒，
 *   于是"不是小于"就被留下了 —— 表现出"偶发删不干净"。
 *   实测 30 次里会出现 1 次，很隐蔽。
 *
 *   修法：keepDays <= 0 时直接全删，不做时间比较。
 *   这本来就是"保留 0 天"的语义，不该让浮点时间戳来决定。
 */
export function pruneBackups({ keepDays = KEEP_DAYS, dir = BACKUP_DIR } = {}) {
  const removed = [];
  const all = listBackups({ dir });

  // 保留 0 天 = 全部清掉，跟时间无关
  if (keepDays <= 0) {
    for (const b of all) {
      try {
        fs.unlinkSync(b.file);
        removed.push(b.name);
      } catch {
        // 删不掉就算了，下次再试
      }
    }
    return removed;
  }

  const cutoff = Date.now() - keepDays * 86400e3;
  for (const b of all) {
    if (Date.parse(b.mtime) < cutoff) {
      try {
        fs.unlinkSync(b.file);
        removed.push(b.name);
      } catch {
        // 删不掉就算了，下次再试
      }
    }
  }
  return removed;
}

/**
 * 从备份恢复。
 *
 * ⚠️ 危险操作：会覆盖当前数据库。
 * 所以先给当前库做一次备份（tag=before-restore），搞错了还能退回去。
 *
 * @param {string} backupFile 备份文件路径或文件名
 * @param {object} [opts]
 * @param {object} [opts.db] 主数据库连接，用来关闭（调用方负责关服务）
 */
export function restore(backupFile, { db = null } = {}) {
  try {
    const file = path.isAbsolute(backupFile) ? backupFile : path.join(BACKUP_DIR, backupFile);
    if (!fs.existsSync(file)) return { ok: false, error: '备份文件不存在' };

    // 先校验这是个能打开的 SQLite 文件，别把一个坏文件覆盖上去
    try {
      const test = new DatabaseSync(file, { readOnly: true });
      try {
        const r = test.prepare('SELECT COUNT(*) c FROM sqlite_master').get();
        if (!r || r.c < 5) return { ok: false, error: '备份文件里没有预期的表结构' };
      } finally {
        // 必须放在 finally：prepare 抛错时也不能漏关，
        // 否则 Windows 上文件句柄一直被占用，用户既删不掉也改不了
        test.close();
      }
    } catch (e) {
      return { ok: false, error: `备份文件打不开：${e.message}` };
    }

    // 恢复前先保一份当前的。保不出来就中止 —— 没有退路的覆盖不能做。
    const safety = backupNow({ tag: 'before-restore' });
    if (!safety.ok) {
      return { ok: false, error: `恢复前备份当前数据失败，已中止恢复：${safety.error}` };
    }

    // 必须先把主连接关掉，否则 Windows 上文件被占用，复制会失败
    if (db) {
      try {
        db.close();
      } catch {
        // 已经关了就算了
      }
    }

    // WAL 和 SHM 必须一起删，否则会盖掉复制进来的主库（这是踩过的坑）
    for (const suffix of ['-wal', '-shm']) {
      const side = dbPath + suffix;
      if (fs.existsSync(side)) fs.unlinkSync(side);
    }
    fs.copyFileSync(file, dbPath);

    return {
      ok: true,
      restored: path.basename(file),
      safetyBackup: safety.file,
      message: '恢复完成。请重启程序让新数据库生效。',
    };
  } catch (e) {
    return { ok: false, error: `恢复失败：${e.message}` };
  }
}

/** 备份目录，给界面显示用 */
export const backupDir = BACKUP_DIR;
export { KEEP_DAYS };
