// 配置读取：default.json + config.json 覆盖（config.json 不进 git）
//
// 路径全部从 paths.mjs 来 —— 那里统一处理了"打包后数据存哪"这件事。
// 这里不再自己算路径，否则两处逻辑会漂。
import fs from 'node:fs';
import { createRequire } from 'node:module';
import {
  DATA_DIR,
  DB_PATH,
  USER_CONFIG_PATH,
  DEFAULT_CONFIG_PATH,
} from './paths.mjs';

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

// 浅合并：用户配置里有的键覆盖默认值，嵌套对象逐层合并
function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object'
      ? merge(base[k], v)
      : v;
  }
  return out;
}

let defaults = {};
try {
  defaults = readJson(DEFAULT_CONFIG_PATH);
} catch (e) {
  // 打包后如果 default.json 没被打进去，这里会失败。
  // 不能直接崩 —— 用内置兜底值让程序还能起来，并在控制台说清楚。
  console.error(`[config] 读不到默认配置 ${DEFAULT_CONFIG_PATH}：${e.message}`);
  defaults = {
    web: { port: 8788 },
    collect: { time: '08:30', platforms: ['douyin', 'xhs', 'wechat', 'channels'] },
    chrome: { port: 9333 },
    backup: { keepDays: 30 },
  };
}

// 用户配置坏了不能让程序起不来：退回空配置（全用默认值）并在控制台说清楚。
// 对比下面 readSecret 的 try/catch —— 这里以前漏了，手写配置出错或写盘中断就会让 exe 直接退出。
let user = {};
if (fs.existsSync(USER_CONFIG_PATH)) {
  try {
    user = readJson(USER_CONFIG_PATH) || {};
  } catch (e) {
    console.error(`[config] 用户配置 ${USER_CONFIG_PATH} 解析失败，已忽略并使用默认值：${e.message}`);
  }
}

export const config = merge(defaults, user);
export const configPath = USER_CONFIG_PATH;

// 数据目录：数据库、Chrome 登录态、备份都在这里
export { DATA_DIR, DB_PATH };

// apiKey 不进 config.json：单独存一个文件，用 Electron safeStorage 加密。
//
// 为什么不用 HTTPS/文件权限就够了：Windows 上 mode:0o600 是空操作，同机任意进程
// 都能读 secret.json。Electron 的 safeStorage 走系统凭据库（Windows DPAPI /
// macOS Keychain / Linux libsecret），密文拷到别的机器/别的账号解不开。
//
// 兼容策略：
//   · 新写入：Electron 里加密，值前缀 `enc:v1:`；非 Electron（测试/命令行）明文 + 告警
//   · 读取：认 `enc:v1:` 前缀就解密；没有前缀的老明文照读（升级不丢配置）
//   · 解密失败（换机器/换用户）返回 null，宁可让用户重新填 Key 也不吐错值
export const SECRET_PATH = `${DATA_DIR}/secret.json`;
const SECRET_PREFIX = 'enc:v1:';

/** 惰性取 Electron safeStorage；非 Electron 或不可用时返回 null */
let safeStorageTried = false;
let safeStorage = null;
function getSafeStorage() {
  if (safeStorageTried) return safeStorage;
  safeStorageTried = true;
  if (!process.versions?.electron) return null;
  try {
    // 用 createRequire 而不是顶层 import：纯 Node 下 import('electron') 会失败，
    // 而且 electron 包在非 Electron 进程里导出的是可执行文件路径字符串。
    const req = createRequire(import.meta.url);
    const electron = req('electron');
    if (electron?.safeStorage?.isEncryptionAvailable?.()) safeStorage = electron.safeStorage;
  } catch {
    safeStorage = null;
  }
  return safeStorage;
}

/** 把一个值编码成存储形态（可测的纯逻辑，store 为 null 时明文） */
export function encodeSecret(value, store) {
  const s = String(value ?? '');
  if (!s || !store) return s;
  try {
    const buf = store.encryptString(s);
    return SECRET_PREFIX + Buffer.from(buf).toString('base64');
  } catch {
    // 加密失败不能把 Key 明文写出去 —— 直接报错让调用方知道
    throw new Error('系统加密不可用，Key 未保存');
  }
}

/** 把存储形态解码回明文；解不开返回 null（不把密文当 Key 用） */
export function decodeSecret(stored, store) {
  if (stored == null || stored === '') return null;
  const s = String(stored);
  if (!s.startsWith(SECRET_PREFIX)) return s; // 老版本明文，兼容读取
  if (!store) return null; // 有密文但没有加密能力（换到纯 Node 环境）
  try {
    const raw = s.slice(SECRET_PREFIX.length);
    // Node 的 base64 解码对非法字符很宽容（`!!!!` 会静默变成字节），
    // 解出的乱码再喂给 decryptString 可能得到一串看似正常的垃圾 —— 绝不能当 Key 用。
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return null;
    const buf = Buffer.from(raw, 'base64');
    if (!buf.length) return null;
    // 回编码比对：拒绝被 base64 解码器悄悄截断/补位的脏数据
    if (buf.toString('base64') !== raw) return null;
    return store.decryptString(buf) || null;
  } catch {
    return null;
  }
}

export function readSecret(key) {
  try {
    return decodeSecret(readJson(SECRET_PATH)[key], getSafeStorage());
  } catch {
    return null;
  }
}

export function writeSecret(key, value) {
  let obj = {};
  try {
    obj = readJson(SECRET_PATH);
  } catch {
    obj = {};
  }
  const store = getSafeStorage();
  if (!store && value) {
    console.warn('[config] 当前不是 Electron 主进程，API Key 以明文存储；正式运行请用打包版或 npm run app');
  }
  obj[key] = encodeSecret(value, store);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // 原子写，避免写一半断电留下半个 JSON
  const tmp = `${SECRET_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, SECRET_PATH);
}

/** 把用户配置写回磁盘（设置面板改端口/采集时间时用） */
export function saveUserConfig(patch) {
  let cur = {};
  try {
    cur = readJson(USER_CONFIG_PATH);
  } catch {
    cur = {};
  }
  const next = merge(cur, patch);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // 原子写：先写临时文件再 rename，避免写到一半断电/崩溃留下半个 JSON，
  // 下次启动解析失败（startup.test.mjs 钉死空库能起来）。
  const tmp = `${USER_CONFIG_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, USER_CONFIG_PATH);
  return next;
}
