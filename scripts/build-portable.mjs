// 手工打包脚本：绕过 electron-builder 的下载依赖
//
// ============================================================================
// 为什么要自己写
// ============================================================================
//
// electron-builder 在打包前会去 GitHub / 镜像下载 winCodeSign、nsis 等工具包。
// 本机网络访问这些地址会 502，导致 `--dir` 也跑不完（它要先做校验）。
//
// 但打包本质上只做三件事：
//   1. 把 electron 运行时（node_modules/electron/dist）复制出来
//   2. 把应用代码打成 app.asar
//   3. 把 exe 改个名字、换个图标
//
// 这三件都能手工做，不需要联网。所以直接写死流程，比修 builder 的网络问题更快。
//
// 局限：生成的是**免安装绿色版**（解压即用的文件夹）。
//   要 NSIS 安装包（带下一步/选择目录/卸载项），那必须用 electron-builder 的
//   nsis 模块，本机网络不允许的情况下做不了。
//   绿色版对"安装的一个文件夹里面就有全套数据"这个需求其实更贴切 ——
//   用户要的就是"一个文件夹"，而不是走安装向导。
//
// 用法：node scripts/build-portable.mjs [--out dist]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
process.chdir(ROOT);

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const OUT_DIR = outIdx >= 0 ? args[outIdx + 1] : 'dist';
const APP_NAME = '数据账房';

// ---------------------------------------------------------------- 工具

/** 递归复制（逐文件，避开 fs.cpSync 在某些 Windows 目录上的卡死） */
function copyDir(src, dest, { skip = [] } = {}) {
  if (!fs.existsSync(src)) return 0;
  let count = 0;

  const walk = (s, d) => {
    fs.mkdirSync(d, { recursive: true });
    for (const entry of fs.readdirSync(s, { withFileTypes: true })) {
      if (skip.includes(entry.name)) continue;
      const sp = path.join(s, entry.name);
      const dp = path.join(d, entry.name);
      if (entry.isDirectory()) {
        walk(sp, dp);
      } else if (entry.isFile()) {
        fs.copyFileSync(sp, dp);
        count++;
      }
      // 符号链接等跳过
    }
  };

  walk(src, dest);
  return count;
}

function fmtBytes(n) {
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + ' GB';
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
  return n + ' B';
}

function dirSize(dir) {
  let total = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) total += fs.statSync(p).size;
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return total;
}

// ---------------------------------------------------------------- 主流程

console.log('');
console.log('  数据账房 · 便携版打包');
console.log('  ' + '─'.repeat(56));

// 1. 检查 electron 运行时
const ELECTRON_DIST = path.join(ROOT, 'node_modules', 'electron', 'dist');
if (!fs.existsSync(path.join(ELECTRON_DIST, 'electron.exe'))) {
  console.error('\n❌ 找不到 Electron 运行时：' + ELECTRON_DIST);
  console.error('   先跑 npm install 把 electron 装上。\n');
  process.exit(1);
}

// 2. 准备输出目录
const stageDir = path.join(ROOT, OUT_DIR, 'win-unpacked');
console.log(`\n[1/5] 准备输出目录`);
console.log(`      ${stageDir}`);

if (fs.existsSync(stageDir)) {
  fs.rmSync(stageDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
fs.mkdirSync(stageDir, { recursive: true });

// 3. 复制 electron 运行时
console.log(`\n[2/5] 复制 Electron 运行时`);
const t0 = Date.now();
const rtCount = copyDir(ELECTRON_DIST, stageDir);
console.log(`      ${rtCount} 个文件，${((Date.now() - t0) / 1000).toFixed(1)} 秒`);

// 4. 打 asar
console.log(`\n[3/5] 打包应用代码到 app.asar`);

const ASAR_STAGE = path.join(ROOT, '.build-asar-stage');
if (fs.existsSync(ASAR_STAGE)) fs.rmSync(ASAR_STAGE, { recursive: true, force: true });
fs.mkdirSync(ASAR_STAGE, { recursive: true });

// 要进包的内容。注意 data/ 绝对不进 —— 那是用户数据。
const INCLUDE = ['electron', 'src', 'ui', 'config'];
for (const item of INCLUDE) {
  const src = path.join(ROOT, item);
  if (!fs.existsSync(src)) {
    console.warn(`      ⚠ 跳过不存在的目录：${item}`);
    continue;
  }
  const n = copyDir(src, path.join(ASAR_STAGE, item), {
    // 打包时排除测试文件和源码映射
    skip: ['node_modules', '.DS_Store', 'Thumbs.db'],
  });
  console.log(`      ${item.padEnd(10)} ${n} 个文件`);
}

// package.json 必须进（Electron 靠它找 main 入口）
fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(ASAR_STAGE, 'package.json'));
console.log(`      package.json`);

// 用 @electron/asar 打包
const asarOut = path.join(stageDir, 'resources', 'app.asar');
fs.mkdirSync(path.dirname(asarOut), { recursive: true });
if (fs.existsSync(asarOut)) fs.rmSync(asarOut);

try {
  // ⚠ 用 Node API 而不是 CLI：
  //   CLI 走 .cmd 批处理，路径里带空格（"F:\AI 工作台"）会被 cmd 拆成两段，
  //   报"'F:\AI' 不是内部或外部命令"。API 调用没有这个问题。
  const { createPackage } = await import('@electron/asar');
  await createPackage(ASAR_STAGE, asarOut);
  console.log(`      → ${fmtBytes(fs.statSync(asarOut).size)}`);
} catch (e) {
  console.error('\n❌ 打 asar 失败：');
  console.error(e.message);
  process.exit(1);
} finally {
  fs.rmSync(ASAR_STAGE, { recursive: true, force: true });
}

// 4.5 绿色版标记：告诉 src/paths.mjs "数据跟着 exe 走"
//
// 为什么必须显式标记：安装版和绿色版的 exe 在运行时长得一模一样，
// 只看路径分不出来。而两者的数据策略必须不同 ——
//   · 绿色版：数据在 <程序目录>/data，拷走就能带走
//   · 安装版：数据必须在 %APPDATA%，因为 NSIS 卸载器会 `RMDir /r $INSTDIR`
//             整个安装目录递归删掉，数据放在里面会被连坐清空
// 所以绿色版额外塞一个 resources/portable.json 当暗号。
fs.writeFileSync(
  path.join(stageDir, 'resources', 'portable.json'),
  JSON.stringify({ green: true, note: '数据跟着程序目录走；这是绿色版标记，安装版没有这个文件' }, null, 2) + '\n'
);
console.log('      绿色版标记 resources/portable.json 已写入');

// 5. 改名 + 换图标
console.log(`\n[4/5] 设置应用名与图标`);

const exeSrc = path.join(stageDir, 'electron.exe');
const exeDest = path.join(stageDir, `${APP_NAME}.exe`);

// 先删掉 Electron 默认的 app.asar（那是欢迎页，不要）
const defaultAsar = path.join(stageDir, 'resources', 'default_app.asar');
if (fs.existsSync(defaultAsar)) {
  try {
    fs.rmSync(defaultAsar, { maxRetries: 10, retryDelay: 500 });
    console.log('      删掉默认欢迎页 default_app.asar');
  } catch {
    console.warn('      ⚠ default_app.asar 被占用，保留不影响运行（app.asar 优先）');
  }
}

// 重命名 exe
if (fs.existsSync(exeSrc)) {
  fs.renameSync(exeSrc, exeDest);
  console.log(`      electron.exe → ${APP_NAME}.exe`);
}

// 换图标（用 rcedit，electron-builder 的依赖里有）
const icoPath = path.join(ROOT, 'build', 'icon.ico');
if (fs.existsSync(icoPath)) {
  let rcedit = null;
  // 找 rcedit 可执行文件
  const candidates = [
    path.join(ROOT, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe'),
    path.join(ROOT, 'node_modules', 'app-builder-bin', 'win', 'x64', 'rcedit.exe'),
  ];
  rcedit = candidates.find((p) => fs.existsSync(p));

  if (rcedit) {
    try {
      execFileSync(
        rcedit,
        [
          exeDest,
          '--set-icon', icoPath,
          '--set-file-version', `${PKG.version}.0`,
          '--set-product-version', PKG.version,
          '--set-version-string', 'ProductName', APP_NAME,
          '--set-version-string', 'FileDescription', '国内多平台数据分析工具',
          '--set-version-string', 'CompanyName', '蓓多康信息服务部',
          '--set-version-string', 'LegalCopyright', 'Copyright © 2026',
        ],
        { stdio: 'pipe' }
      );
      console.log('      图标与版本信息已写入');
    } catch (e) {
      console.warn(`      ⚠ 写图标失败（不影响运行）：${e.message.split('\n')[0]}`);
    }
  } else {
    console.warn('      ⚠ 找不到 rcedit，跳过换图标（exe 会用 Electron 默认图标）');
  }
} else {
  console.warn('      ⚠ 没有 build/icon.ico，跳过图标');
}

// 6. 写说明文件（用户拿到文件夹要知道怎么用）
console.log(`\n[5/5] 写使用说明`);

fs.writeFileSync(
  path.join(stageDir, '使用说明.txt'),
  [
    '数据账房 · 便携版',
    '='.repeat(48),
    '',
    '【怎么用】',
    '  双击「数据账房.exe」就能打开，不需要安装。',
    '',
    '【数据存在哪】',
    '  就在这个文件夹里的 data 目录。',
    '  第一次启动时会自动创建，里面是：',
    '    data/app.db           你的数据（SQLite 数据库）',
    '    data/chrome-profile/  平台登录态（扫过码就存这儿）',
    '    data/backups/         自动备份',
    '    data/diagnose/        诊断包（出问题时导给开发看）',
    '',
    '【换电脑怎么办】',
    '  把整个文件夹复制到新电脑，双击 exe 就行，',
    '  数据、登录态全都在，不用重新扫码。',
    '',
    '【注意】',
    '  · 不要装在 C:\\Program Files 下面 —— 那个目录普通用户没有写权限，',
    '    程序会自动把数据改存到 %APPDATA%\\数据账房，就不便携了。',
    '    建议放在 D 盘自己建个文件夹。',
    '',
    '  · 采集在后台跑，不弹浏览器窗口 —— 四个平台不会轮流跳出来挡你。',
    '',
    '  · 扫码登录是单独的一步：点某个平台旁边的「去登录」，',
    '    才会弹出那一个平台的窗口。扫码并在手机上确认后，',
    '    程序会自动关闭登录窗口并开始采集，不需要再点按钮。',
    '',
    '  · 没登录的平台采集时会标成「未登录」，',
    '    界面会提示你先去扫码，扫完再采一次就行。',
    '',
    '  · 如果你电脑上没装 Google Chrome，采集功能用不了。',
    '    可以去 chrome.google.com 下载一个（免费）。',
    '',
    `版本：${PKG.version}`,
    `打包时间：${new Date().toLocaleString('zh-CN')}`,
    '',
  ].join('\r\n'),
  'utf8'
);
console.log('      使用说明.txt');

// 7. 完成
const totalSize = dirSize(stageDir);
console.log('');
console.log('  ' + '─'.repeat(56));
console.log(`  ✅ 打包完成`);
console.log('');
console.log(`  输出目录：${stageDir}`);
console.log(`  总大小：  ${fmtBytes(totalSize)}`);
console.log('');
console.log(`  双击运行：${path.join(stageDir, APP_NAME + '.exe')}`);
console.log('');
console.log('  提示：整个文件夹可以拷到任何电脑上用（绿色便携）。');
console.log('');
