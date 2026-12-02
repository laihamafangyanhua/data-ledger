// 路径解析层：唯一决定"东西到底存在哪"的地方
//
// ============================================================================
// 为什么需要单独一层
// ============================================================================
//
// 打包成 exe 之后，代码运行在 **asar 归档**里（一个只读的虚拟文件系统）。
// 这时候 `import.meta.url` 指向的是 `安装目录/resources/app.asar/src/xxx.mjs`，
// 往它旁边写文件会**静默失败**（Electron 对 asar 的写操作是忽略而不是报错），
// 表现出来就是"数据库建不出来，程序起来一片空白"。
//
// 所以必须把两种路径彻底分开：
//
//   ASSET_DIR  代码和静态资源（ui/、config/）—— 只读，跟着 asar 走
//   DATA_DIR   数据库、Chrome 登录态、备份、诊断包 —— **必须可写**
//
// ============================================================================
// 便携模式：数据跟着 exe 走
// ============================================================================
//
// 用户要的是"安装的一个文件夹里面就有全套数据"。
// 所以打包后 DATA_DIR = exe 所在目录 / data。
// 整个文件夹拷到 U 盘、换台电脑，双击就跑，数据都在 —— 这才是绿色便携。
//
// 但这里有个坑：如果用户把程序装到 `C:\Program Files\...`，
// 那个目录普通用户**没有写权限**，建 data/ 会 EPERM。
// 所以要先试写一次，失败就自动降级到 AppData，并明确告诉用户为什么。
// 不能默默失败，也不能直接崩。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * 是否在 Electron 里运行。
 * Electron 主进程有 process.versions.electron，纯 Node 没有。
 */
export const IS_ELECTRON = !!process.versions.electron;

/**
 * 是否已打包（不是 `npm start` / `electron .` 的源码运行）。
 *
 * ⚠ 这里踩过一个代价很大的坑，写清楚免得再犯：
 *
 *   最初的写法是 `process.resourcesPath?.includes('app.asar')`。
 *   这是错的 —— `process.resourcesPath` 的值是 `...\resources`，
 *   **根本不包含** app.asar 字样。于是打包后这里恒为 false，
 *   程序误判成"开发模式"，去写 asar 内部的 data/ 目录（只读，写不进去），
 *   写失败后一路降级到系统临时目录，
 *   结果用户的数据被扔进了 C:\Users\...\AppData\Local\Temp\数据账房。
 *
 *   正确判据是 `process.defaultApp`：
 *     · `electron .` 开发运行 → true
 *     · 打包后的 exe       → undefined
 *   这是 Electron 官方用来区分这两种情况的字段。
 */
export const IS_PACKAGED = IS_ELECTRON && !process.defaultApp;

// ---------------------------------------------------------------- 代码/资源目录

/**
 * 静态资源（ui/、config/、package.json）所在目录。
 *
 * 开发时：<项目根>
 * 打包后：<安装目录>/resources/app.asar
 *
 * 注意：这里**只用来读**，不要往里写。
 */
export const ASSET_DIR = path.resolve(HERE, '..');

// ---------------------------------------------------------------- 数据目录

/**
 * 探测某个目录是否真的可写。
 *
 * 为什么不能只用 fs.accessSync(W_OK)：
 *   Windows 上 access 对 ACL 的判断不总是准，尤其是 Program Files。
 *   实际写一个探针文件最可靠 —— 写不下去就是写不下去。
 */
function canWrite(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * 决定数据目录。优先级：
 *   1. 环境变量 LEDGER_DATA（测试 / 高级用户指定）
 *   2. 便携模式：exe 同级的 data/（**可写才用**）
 *   3. 降级：%APPDATA%/数据账房/data（仅便携目录不可写时）
 *
 *   没有第 4 级兜底。以前有 tmpdir 兜底，结果数据被扔进系统临时目录，
 *   用户找不到、清理磁盘还会被删。宁可报错也不静默藏数据。
 *
 * 返回 { dir, mode, reason } —— mode 用于在界面上告诉用户"数据存在哪、为什么"。
 */
// ---------------------------------------------------------------------------
// 便携版（单个 exe）：数据跟着 exe 走，而不是跟着解压出来的临时目录走
// ---------------------------------------------------------------------------
//
// ⚠ 这里踩过一个会让用户"每次打开都是空的"的坑：
//
//   electron-builder 的 portable 版本并不是直接运行 exe，而是每次启动先把
//   自己解压到 %TEMP%\一串随机字符\ 再运行里面的程序。于是
//   process.execPath 指向的是临时目录，"exe 同级的 data/" 就建在了临时目录里：
//     C:\Users\xxx\AppData\Local\Temp\3Mr0OJ98c1kFSWjTOk91B4TMEeM\data\backups
//   —— 在 C 盘、名字随机、而且关程序时临时目录会被整个删掉。
//   用户扫码登录的 Chrome 登录态、数据库、备份全部随它一起蒸发。
//
//   electron-builder 给便携版留了一个环境变量 PORTABLE_EXECUTABLE_DIR，
//   值就是"用户双击的那个 exe"所在文件夹。数据必须放在那里才对。

/**
 * 用户双击的便携版 exe 所在文件夹；不是便携版启动的（安装版 / 开发模式）返回 ''。
 * electron-builder 的 portable 启动器会设置 PORTABLE_EXECUTABLE_DIR。
 */
export function portableExeDir() {
  const d = process.env.PORTABLE_EXECUTABLE_DIR;
  if (!d || !path.isAbsolute(d)) return '';
  return path.resolve(d);
}

/**
 * 是不是"绿色版"（文件夹形态，双击里面那个 exe 直接跑）。
 *
 * 为什么需要这个标记：安装版和绿色版的 exe 长得一样，光看 execPath 分不出。
 *   · 绿色版 = 打包时由 scripts/build-portable.mjs 额外塞一个 resources/portable.json，
 *     数据跟着文件夹走，拷到 U 盘就能带走；
 *   · 安装版 = electron-builder 的 NSIS 产物，没有这个标记，
 *     数据必须放 %APPDATA%。
 *
 * ⚠ 安装版为什么不能"数据跟 exe 走"：
 *   electron-builder 的卸载脚本里有 `RMDir /r $INSTDIR`（整个安装目录递归删除）。
 *   如果数据库和 Chrome 登录态存在安装目录下的 data/，用户点一次"卸载"，
 *   数据就跟着没了，而且没有任何提示。`deleteAppDataOnUninstall: false` 只保护
 *   %APPDATA%，保护不了安装目录。所以安装版的数据只能放用户目录。
 */
export function isGreenBuild() {
  if (!IS_PACKAGED) return false;
  try {
    return fs.existsSync(path.join(process.resourcesPath, 'portable.json'));
  } catch {
    return false;
  }
}

/** 用户数据目录：%APPDATA%\数据账房（安装版、以及便携目录不可写时的降级目标） */
function appDataDir() {
  return path.join(
    process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
    '数据账房'
  );
}

/**
 * 纯决策：只回答"该用哪种形态"，不做任何 IO —— 所以能直接单测。
 * 真正的建目录 / 试写 / 降级在 resolveDataDir() 里做。
 */
export function planDataDir({ ledgerData, isPackaged, portableDir, greenBuild, execPath, appData }) {
  if (ledgerData) return { mode: 'custom', dir: path.resolve(ledgerData) };
  if (!isPackaged) return { mode: 'dev', dir: path.join(ASSET_DIR, 'data') };
  if (portableDir || greenBuild) {
    const exeDir = portableDir || path.dirname(execPath);
    return { mode: 'portable', dir: path.join(exeDir, 'data'), exeDir };
  }
  return { mode: 'installed', dir: appData || appDataDir(), exeDir: path.dirname(execPath) };
}

function resolveDataDir() {
  const plan = planDataDir({
    ledgerData: process.env.LEDGER_DATA,
    isPackaged: IS_PACKAGED,
    portableDir: portableExeDir(),
    greenBuild: isGreenBuild(),
    execPath: process.execPath,
  });

  // 1. 显式指定
  if (plan.mode === 'custom') {
    fs.mkdirSync(plan.dir, { recursive: true });
    return { dir: plan.dir, mode: 'custom', reason: '由环境变量 LEDGER_DATA 指定', blocked: null };
  }

  // 2. 安装版：固定用户目录。装到哪儿都一样，卸载也不会连坐数据
  if (plan.mode === 'installed') {
    try {
      fs.mkdirSync(plan.dir, { recursive: true });
    } catch (e) {
      throw new Error(
        `建不出用户数据目录：${plan.dir}\n  ${e.message}\n` +
        `请检查磁盘是否已满、或杀毒软件是否拦截了写入。`
      );
    }
    return {
      dir: plan.dir,
      mode: 'installed',
      reason: '安装版：数据存在用户目录，卸载程序不会删掉它',
      blocked: null,
    };
  }

  // 3. 便携 / 绿色版：数据跟着 exe 走，整个文件夹可以拷走
  if (plan.mode === 'portable') {
    const portable = plan.dir;
    if (canWrite(portable)) {
      return { dir: portable, mode: 'portable', reason: '与程序放在同一文件夹，整个目录可拷走', blocked: null };
    }

    // 便携目录写不进去（装在 Program Files / 只读盘 / 无权限）
    //    降级到 AppData，但把"为什么"带上，界面上必须显示出来。
    //
    //    ⚠ 这里**绝不能**再往系统临时目录降级。
    //    之前写过一个 tmpdir 兜底，结果数据被扔进
    //    C:\Users\...\AppData\Local\Temp\数据账房 ——
    //    用户翻遍硬盘都找不到，Windows 清理磁盘时还会被删。
    //    宁可启动失败让用户看到错误，也不能把数据藏到看不见的地方。
    const appData = appDataDir();
    if (canWrite(appData)) {
      return {
        dir: appData,
        mode: 'appdata',
        reason:
          `程序所在文件夹没有写权限（${plan.exeDir}），数据已改存到用户目录。\n` +
          '如果希望整个文件夹可以拷走，请把程序移到有写权限的目录（比如 D 盘自建的文件夹）。',
        blocked: plan.exeDir,
      };
    }

    // 连 AppData 都写不了 —— 环境已经很不正常，交给上层报错
    throw new Error(
      `找不到可写的数据目录。\n` +
      `  程序目录：${plan.exeDir}（不可写）\n` +
      `  用户目录：${appData}（不可写）\n` +
      `请检查磁盘是否已满、或杀毒软件是否拦截了写入。`
    );
  }

  // 开发模式：项目根的 data/
  const devData = path.join(ASSET_DIR, 'data');
  if (canWrite(devData)) {
    return { dir: devData, mode: 'dev', reason: '开发模式，数据在项目目录下', blocked: null };
  }

  throw new Error(
    `开发模式下项目目录不可写：${devData}\n` +
    `检查一下目录权限，或者设环境变量 LEDGER_DATA 指定别的位置。`
  );
}

const resolved = resolveDataDir();

/** 数据根目录：数据库、Chrome 登录态、备份、诊断包都在这里 */
export const DATA_DIR = resolved.dir;

/** 数据目录的形态，用于界面提示 */
export const DATA_MODE = resolved.mode;
export const DATA_REASON = resolved.reason;

/** SQLite 主库 */
export const DB_PATH = process.env.LEDGER_DB || path.join(DATA_DIR, 'app.db');

/** 用户配置（config.json 不进版本库，放数据目录里才对 —— 打包后程序目录只读） */
export const USER_CONFIG_PATH =
  process.env.LEDGER_CONFIG || path.join(DATA_DIR, 'config.json');

/** 默认配置。打包后在 asar 里，只读。 */
export const DEFAULT_CONFIG_PATH = path.join(ASSET_DIR, 'config', 'default.json');

/** Chrome 登录态目录（默认账号）。跟着数据走，换电脑拷走就不用重新扫码。 */
export const CHROME_PROFILE_DIR = path.join(DATA_DIR, 'chrome-profile');

/**
 * 额外账号的 Chrome 登录态根目录。每个账号一个子目录。
 *
 * 为什么要分开：一个 Chrome profile 只能登一套公众号后台。
 * 用户有两个公众号时，必须两个 profile 各登各的，登录态才不会互相顶掉。
 * 默认账号继续用 CHROME_PROFILE_DIR（老用户的登录态原地不动，不用重新扫码）。
 */
export const ACCOUNT_PROFILES_DIR = path.join(DATA_DIR, 'chrome-profiles');

/**
 * 账号 id → 它的 Chrome profile 目录。
 * 'default' 走老路径；其他账号走 chrome-profiles/<id>/。
 * 账号 id 已经过 slugAccountId() 清洗（只含 [a-z0-9-_]），可以直接当目录名。
 */
export function profileDirFor(accountId = 'default') {
  if (!accountId || accountId === 'default') return CHROME_PROFILE_DIR;
  // 双保险：即使调用方漏了清洗，也不让 ../ 之类的东西进路径
  const safe = String(accountId).replace(/[^a-z0-9-_]/gi, '-');
  return path.join(ACCOUNT_PROFILES_DIR, safe);
}

/** 备份目录 */
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');

/** 诊断包目录 */
export const DIAGNOSE_DIR = path.join(DATA_DIR, 'diagnose');

/** 导出目录（CSV / zip 落盘用，下载完可以删） */
export const EXPORT_DIR = path.join(DATA_DIR, 'exports');

/** 日志目录 */
export const LOG_DIR = path.join(DATA_DIR, 'logs');

/** 启动时把所有需要的目录建好，避免各处零散 mkdir */
export function ensureDirs() {
  for (const d of [DATA_DIR, BACKUP_DIR, DIAGNOSE_DIR, LOG_DIR, ACCOUNT_PROFILES_DIR, EXPORT_DIR]) {
    try {
      fs.mkdirSync(d, { recursive: true });
    } catch {
      // 建不出来也不该让启动流程崩在这里，用到时再报
    }
  }
  return DATA_DIR;
}

/**
 * 供界面上"数据存在哪"那块用的信息。
 * 用户看到路径才有安全感 —— 尤其数据是自己的。
 */
export function dataLocationInfo() {
  return {
    dir: DATA_DIR,
    mode: DATA_MODE,
    reason: DATA_REASON,
    dbPath: DB_PATH,
    isPackaged: IS_PACKAGED,
    // 便携模式才谈得上"整个文件夹拷走"
    portable: DATA_MODE === 'portable',
  };
}
