// 路径解析测试
//
// ============================================================================
// 这个文件是为了钉住一个真实事故
// ============================================================================
//
// 事故经过：
//   打包后的程序，用户双击运行，数据被写到了
//     C:\Users\<用户名>\AppData\Local\Temp\数据账房
//   用户原话："拜托，你干嘛把数据放我C盘"
//
// 根因（两层）：
//   1. IS_PACKAGED 的判断写错了：
//        process.resourcesPath?.includes('app.asar')
//      而 resourcesPath 的值是 "...\resources"，**根本不含** app.asar，
//      所以打包后也判定为 false。程序以为自己还在开发模式，
//      去写 asar 内部的 data/（只读），写失败。
//   2. 写失败后有个 tmpdir 兜底：
//        path.join(os.tmpdir(), '数据账房')
//      于是数据被静默扔进系统临时目录 —— 用户找不到，
//      Windows 清理磁盘时还会被删掉。
//
// 现在改成：
//   · 判据用 process.defaultApp（Electron 官方字段）
//   · 便携目录写不进去 → 降级 AppData **并明确告知**
//   · 彻底删掉 tmpdir 兜底 —— 宁可启动报错，也不能把数据藏起来
//
// 守什么：
//   1. 开发模式下数据在项目目录
//   2. LEDGER_DATA 环境变量优先级最高
//   3. 所有导出的路径都在同一个根下（不能有散落别处的）
//   4. 代码里不许再出现 tmpdir 兜底

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PATHS_SRC = fs.readFileSync(path.join(ROOT, 'src/paths.mjs'), 'utf8');

// 注意：paths.mjs 在导入时就会解析并创建目录。
// 测试进程里 NODE_TEST_CONTEXT 存在，但 paths.mjs 不读它
// （数据库才读）。这里直接导入真实模块断言。
const paths = await import('../src/paths.mjs');

test('开发模式下数据在项目目录，不在系统临时目录', () => {
  const info = paths.dataLocationInfo();

  // 跑测试时不是打包环境
  assert.equal(info.isPackaged, false, '测试环境不应该判定为已打包');
  assert.equal(info.mode, 'dev', `开发模式应为 dev，实际 ${info.mode}`);
  assert.equal(info.portable, false, '开发模式不是便携模式');

  // ⚠ 核心断言：绝不能落在系统临时目录
  const tmp = path.resolve(process.env.TEMP || process.env.TMP || '/tmp').toLowerCase();
  const dir = path.resolve(info.dir).toLowerCase();
  assert.equal(
    dir.startsWith(tmp),
    false,
    `数据目录不能落在系统临时目录！实际 ${info.dir}\n` +
    '这是那个"数据被写到 C 盘 Temp"事故的直接表现。'
  );

  // 应该在项目目录下
  assert.equal(
    dir.startsWith(path.resolve(ROOT).toLowerCase()),
    true,
    `开发模式数据应在项目目录下，实际 ${info.dir}`
  );
});

test('所有导出路径都在同一个数据根下', () => {
  const root = path.resolve(paths.DATA_DIR).toLowerCase();

  const children = {
    DB_PATH: paths.DB_PATH,
    CHROME_PROFILE_DIR: paths.CHROME_PROFILE_DIR,
    BACKUP_DIR: paths.BACKUP_DIR,
    DIAGNOSE_DIR: paths.DIAGNOSE_DIR,
    LOG_DIR: paths.LOG_DIR,
  };

  for (const [name, p] of Object.entries(children)) {
    assert.equal(
      path.resolve(p).toLowerCase().startsWith(root),
      true,
      `${name} 应该位于数据根目录下。\n  根目录：${paths.DATA_DIR}\n  实际：${p}\n` +
      '散落在别处会导致"拷走文件夹却丢数据"。'
    );
  }
});

test('代码里不许再出现系统临时目录兜底', () => {
  // 这是事故根因之一：写不进去就扔 tmpdir，
  // 用户既不知道、也找不到，清理磁盘时还会被删。
  assert.equal(
    /os\.tmpdir\s*\(/.test(PATHS_SRC),
    false,
    'src/paths.mjs 里出现了 os.tmpdir() —— ' +
    '数据不能静默降级到系统临时目录，应该明确报错让用户处理。'
  );

  // 整个 src 目录都不该拿 tmpdir 存业务数据
  const walk = (dir) => {
    const bad = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        bad.push(...walk(p));
      } else if (e.name.endsWith('.mjs')) {
        const src = fs.readFileSync(p, 'utf8');
        // 只关心"往 tmpdir 写业务数据"，测试用的不算
        if (/os\.tmpdir\s*\(/.test(src) && !/test|\.probe/i.test(p)) {
          bad.push(path.relative(ROOT, p));
        }
      }
    }
    return bad;
  };
  const offenders = walk(path.join(ROOT, 'src'));
  assert.deepEqual(
    offenders,
    [],
    `这些文件用了 os.tmpdir()，确认不是存业务数据：${offenders.join(', ')}`
  );
});

test('IS_PACKAGED 必须用 process.defaultApp 判断', () => {
  // 旧写法 process.resourcesPath.includes('app.asar') 是错的：
  // resourcesPath 的值是 "...\resources"，不含 app.asar，
  // 导致打包后恒为 false，程序误判成开发模式。
  //
  // 检查前先剥掉注释 —— 文件头那段就是在讲这个 bug 的历史，
  // 里面必然会写出旧写法当反例，不剥会误报。
  const code = PATHS_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  assert.match(
    code,
    /process\.defaultApp/,
    'IS_PACKAGED 应该用 process.defaultApp 判断（Electron 官方字段）'
  );

  assert.equal(
    /resourcesPath\?*\.includes\(\s*['"]app\.asar['"]\s*\)/.test(code),
    false,
    '不要再用 resourcesPath.includes("app.asar") 判断打包状态 —— ' +
    'resourcesPath 不含 app.asar，这样判断永远为 false。'
  );
});

test('便携模式不可写时要给出可读的原因', () => {
  // 降级到 AppData 时，reason 必须说清"为什么"和"怎么办"，
  // 不能只写"已改存到用户目录"—— 用户会问"那我怎么让它便携"
  const info = paths.dataLocationInfo();
  assert.ok(typeof info.reason === 'string' && info.reason.length > 0, '必须给出原因');

  if (info.mode === 'appdata') {
    assert.match(info.reason, /权限|写/, '降级原因应提到写权限');
    assert.match(info.reason, /D 盘|移到|装到/, '应该告诉用户怎么办');
  }
});

test('ensureDirs 能创建所有需要的目录', () => {
  const dir = paths.ensureDirs();
  assert.equal(typeof dir, 'string');

  for (const p of [paths.BACKUP_DIR, paths.DIAGNOSE_DIR, paths.LOG_DIR]) {
    assert.equal(fs.existsSync(p), true, `目录没建出来：${p}`);
  }
});

test('canWrite 探测不留垃圾文件', () => {
  // 探测写权限时会建一个 .write-probe-<pid> 文件，
  // 必须删掉，否则数据目录里会堆一堆探针文件。
  //
  // ⚠ 只认自己的 PID。node --test 会并行跑多个测试文件，
  //   别的进程此刻可能正在写它自己的探针（write → unlink 之间就几毫秒），
  //   把它们当残留会造成间歇性误报 —— 全量测试偶尔挂一条就是这个原因。
  const mine = `.write-probe-${process.pid}`;
  const files = fs.readdirSync(paths.DATA_DIR).filter((f) => f.startsWith('.write-probe'));
  assert.equal(
    files.includes(mine),
    false,
    `当前进程残留了探测文件：${mine}。\n` +
    `目录里其他探针（${files.filter((f) => f !== mine).join(', ') || '无'}）属于并行测试进程，不算残留。`
  );
});

// ---------------------------------------------------------------- 安装版 vs 绿色版

test('planDataDir：四种形态各归各位（纯决策，不碰 IO）', () => {
  const dev = paths.planDataDir({ isPackaged: false, execPath: '/x/electron.exe' });
  assert.equal(dev.mode, 'dev', '源码运行应该是 dev');

  const portable = paths.planDataDir({
    isPackaged: true,
    portableDir: 'D://tools//账房',
    execPath: 'C://Temp//abc//数据账房.exe',
  });
  assert.equal(portable.mode, 'portable');
  assert.equal(portable.dir, path.join('D://tools//账房', 'data'), '单文件便携版：数据要在用户双击的 exe 旁边，不是在解压临时目录');

  const green = paths.planDataDir({
    isPackaged: true,
    portableDir: '',
    greenBuild: true,
    execPath: 'D://账房//数据账房.exe',
  });
  assert.equal(green.mode, 'portable', '绿色版（有 portable.json 标记）也要跟着 exe 走');

  const installed = paths.planDataDir({
    isPackaged: true,
    portableDir: '',
    greenBuild: false,
    execPath: 'C://Users//u//AppData//Local//Programs//数据账房//数据账房.exe',
    appData: 'C://Users//u//AppData//Roaming//数据账房',
  });
  assert.equal(installed.mode, 'installed', '安装版必须是 installed');
  assert.equal(
    installed.dir,
    'C://Users//u//AppData//Roaming//数据账房',
    '安装版的数据必须在用户目录 —— 安装目录会被卸载器的 RMDir /r 整个删掉'
  );
});

test('安装版的数据目录绝不能落在安装目录里（卸载会连坐删除）', () => {
  const exeDir = 'C://Users//u//AppData//Local//Programs//数据账房';
  const r = paths.planDataDir({
    isPackaged: true,
    portableDir: '',
    greenBuild: false,
    execPath: path.join(exeDir, '数据账房.exe'),
    appData: 'C://Users//u//AppData//Roaming//数据账房',
  });
  assert.ok(
    !r.dir.toLowerCase().startsWith(exeDir.toLowerCase()),
    `数据目录落在了安装目录里：${r.dir}。electron-builder 的卸载脚本会 RMDir /r $INSTDIR`
  );
});

test('绿色版标记文件由打包脚本写入，安装版不带', () => {
  // 打包脚本必须写这个标记，否则绿色版会被当成安装版、数据跑去 %APPDATA%
  const buildSrc = fs.readFileSync(path.join(ROOT, 'scripts/build-portable.mjs'), 'utf8');
  assert.match(buildSrc, /portable\.json/, 'build-portable.mjs 没写 resources/portable.json，绿色版会被误判为安装版');

  // paths.mjs 必须真的检查这个文件
  assert.match(PATHS_SRC, /resourcesPath,\s*'portable\.json'/, 'paths.mjs 没检查 resources/portable.json');
});
