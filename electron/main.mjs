// Electron 主进程：把「本地 HTTP 服务」包装成一个真正的桌面应用
//
// ============================================================================
// 为什么还要起 HTTP 服务，不能直接加载 file://
// ============================================================================
//
// 前端 index.html 里引的是 `/ui/style.css`（绝对路径）和 ES module。
// file:// 协议下：
//   · 绝对路径 `/ui/...` 会解析到磁盘根目录，直接 404
//   · ES module 受 CORS 限制，file:// 加载会被拦
// 所以必须起一个本地 HTTP 服务，窗口加载 http://127.0.0.1:端口。
//
// 好处：这套东西开发时和打包后行为完全一致，不用维护两套加载逻辑。
// 坏处：端口可能被占 —— 所以下面要处理端口冲突（自动换端口）。
//
// ============================================================================
// 用户要的形态
// ============================================================================
//
//   · 双击 exe → 直接出应用窗口（不是先开浏览器）
//   · 只有点「采集」时才弹真 Chrome 扫码，采完自动关
//   · 数据全在 exe 同级的 data/ 目录，整个文件夹能拷走
//   · 重复双击 → 聚焦已有窗口，而不是报错

import { app, BrowserWindow, Menu, shell, dialog, screen, session } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import net from 'node:net';

// ⚠ Electron 的 app 只能在 ready 之后用，但路径探测要更早。
// paths.mjs 只依赖 process 和 fs，可以安全地在这里先导入。
import { DATA_DIR, ASSET_DIR, IS_PACKAGED, dataLocationInfo } from '../src/paths.mjs';

// ---------------------------------------------------------------- 应用名 / 用户数据目录

// 应用名：package.json 里的 name 是英文包名 data-ledger，
// Electron 默认拿它当"应用名"—— 结果原生弹窗标题、任务管理器里显示的都是
// 英文包名，%APPDATA% 下也建了一个叫 data-ledger 的文件夹。统一改成中文名。
app.setName('数据账房');

// Electron 自己的"用户数据"（窗口状态、缓存、单实例锁）默认放 %APPDATA%\<应用名>。
// 便携版要求"整个文件夹拷走"，所以把它也收进数据目录：
//   <数据目录>/electron/。这样 C 盘不再留任何东西。
// 必须在 requestSingleInstanceLock() 之前设置 —— 单实例锁文件就在 userData 里。
try {
  const electronData = path.join(DATA_DIR, 'electron');
  fs.mkdirSync(electronData, { recursive: true });
  app.setPath('userData', electronData);
  app.setPath('sessionData', electronData);
} catch {
  /* 设置不了就沿用默认位置，不影响功能 */
}

// ---------------------------------------------------------------- 全局状态

/** @type {BrowserWindow|null} */
let win = null;
/** 真实监听的端口（可能因为冲突而改变） */
let actualPort = null;
/** 是否正在真正退出（用于区分"关窗口"和"退出应用"） */
let quitting = false;

const DEFAULT_PORT = 8788;
const WINDOW_STATE_FILE = path.join(DATA_DIR, 'window-state.json');

// ---------------------------------------------------------------- 单实例

// 必须在 app.whenReady 之前调用。
// 不加这个，用户双击两次就会出现两个进程抢同一个数据库，
// SQLite 虽然能处理并发，但两个窗口连同一份数据会让状态错乱。
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  // 已经有实例在跑。app.quit() 只是发起退出，顶层代码还会继续跑
  // （第二实例会往共享的 startup.log 里写启动记录，干扰排障），所以直接结束进程。
  // 另一个实例会被下面的 second-instance 事件通知，把窗口提到前面。
  app.quit();
  process.exit(0);
} else {
  app.on('second-instance', () => {
    // 用户又双击了一次。把已有窗口叫到前面，别开新的。
    if (win) {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      win.focus();
    }
  });
}

// ---------------------------------------------------------------- 窗口状态

/** 读取上次的窗口位置大小；没有或损坏就用默认值 */
function readWindowState() {
  const fallback = { width: 1440, height: 940, x: undefined, y: undefined, maximized: false };
  try {
    const s = JSON.parse(fs.readFileSync(WINDOW_STATE_FILE, 'utf8'));
    // 校验：宽高必须是合理数字，否则窗口会变成看不见的一条线
    if (!Number.isFinite(s.width) || !Number.isFinite(s.height)) return fallback;
    if (s.width < 800 || s.height < 600) return fallback;

    // 校验位置：如果上次是在第二块屏幕上，现在那块屏拔了，
    // 窗口会跑到屏幕外面看不见。这种情况丢弃位置只保留大小。
    if (Number.isFinite(s.x) && Number.isFinite(s.y)) {
      const displays = screen.getAllDisplays();
      const visible = displays.some(
        (d) =>
          s.x < d.bounds.x + d.bounds.width &&
          s.x + s.width > d.bounds.x &&
          s.y < d.bounds.y + d.bounds.height &&
          s.y + s.height > d.bounds.y
      );
      if (!visible) {
        return { ...fallback, width: s.width, height: s.height, maximized: !!s.maximized };
      }
    }
    return { ...fallback, ...s };
  } catch {
    return fallback;
  }
}

/** 保存窗口状态。关窗口时调一次，别在 resize 里狂写盘 */
function saveWindowState() {
  if (!win) return;
  try {
    const b = win.getNormalBounds ? win.getNormalBounds() : win.getBounds();
    fs.writeFileSync(
      WINDOW_STATE_FILE,
      JSON.stringify(
        { ...b, maximized: win.isMaximized() },
        null,
        2
      ),
      'utf8'
    );
  } catch {
    // 存不了就算了，下次用默认位置
  }
}

// ---------------------------------------------------------------- 端口

/**
 * 从 preferred 开始找一个能用的端口。
 * 为什么不用固定端口：用户的电脑上什么都可能跑着，
 * 8788 被占是很正常的事，不能让程序因此打不开。
 */
function findFreePort(preferred, tries = 20) {
  return new Promise((resolve, reject) => {
    let port = preferred;
    let remaining = tries;

    const attempt = () => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', (err) => {
        if (err.code === 'EADDRINUSE' && remaining-- > 0) {
          port += 1;
          attempt();
        } else {
          reject(err);
        }
      });
      srv.listen(port, '127.0.0.1', () => {
        const p = srv.address().port;
        srv.close(() => resolve(p));
      });
    };
    attempt();
  });
}

// ---------------------------------------------------------------- 启动后端

/**
 * 起 HTTP 服务。
 *
 * 注意这是动态 import：src/server.mjs 里有顶层 await 和数据库初始化，
 * 必须在 app ready 之后才执行（此时 DATA_DIR 已经确定）。
 */
async function startBackend(port) {
  const { startServer, setRestartHandler } = await import('../src/server.mjs');
  await startServer(port);
  // 从备份恢复后库文件已换、主连接已关，只有重启进程才能让新库生效。
  // 走正常 quit 流程：before-quit 里会收干净采集 Chrome、停掉定时器。
  setRestartHandler(() => {
    app.relaunch();
    app.quit();
  });
  // 定时采集：桌面版和 npm start 走同一套调度器。
  // 以前桌面版只起了 HTTP 服务没起定时器 —— 设置页写着"每天 08:30 自动采集"，
  // 实际上双击 exe 用的时候一次都没跑过。命令行带 --no-scheduler 才关。
  if (!process.argv.includes('--no-scheduler')) {
    try {
      const { startScheduler } = await import('../src/scheduler.mjs');
      startScheduler();
      logStartup('✓ 定时采集已启动');
    } catch (e) {
      logStartup(`⚠ 定时采集启动失败：${e.message}`);
    }
  }
  return port;
}

// ---------------------------------------------------------------- 下载

/**
 * 统一的下载处理：导出 CSV / 整包 zip / 诊断包。
 *
 * Electron 的规则：页面里点了 <a download> 或 downloadURL()，
 * 必须有人在 session 的 will-download 里接住，否则下载会被静默丢掉。
 * 这里弹系统"另存为"对话框，默认落在「下载」文件夹、文件名沿用服务端给的。
 */
function setupDownloads() {
  session.defaultSession.on('will-download', (event, item, webContents) => {
    const name = item.getFilename() || '下载文件';
    const opts = {
      title: '保存到',
      defaultPath: path.join(app.getPath('downloads'), name),
    };
    item.setSaveDialogOptions(opts);
    item.once('done', (_e, state) => {
      if (state === 'completed') {
        const saved = item.getSavePath();
        dialog.showMessageBox(win, {
          type: 'info',
          title: '数据账房',
          message: '已保存',
          detail: `${saved}\n\n要打开所在文件夹吗？`,
          buttons: ['打开文件夹', '关闭'],
          noLink: true,
        }).then(({ response }) => {
          if (response === 0) shell.showItemInFolder(saved);
        });
      }
    });
  });
}

// ---------------------------------------------------------------- 创建窗口

function createWindow(port) {
  const state = readWindowState();

  win = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 1024,
    minHeight: 680,
    // 先隐藏，等页面加载完再显示 —— 避免看到一闪而过的白屏
    show: false,
    backgroundColor: '#faf8f4',
    title: '数据账房',
    // 用系统默认标题栏。自绘标题栏虽然好看，但拖拽/双击最大化/
    // 高 DPI 缩放全要自己处理，坑比收益多。
    autoHideMenuBar: true,
    webPreferences: {
      // 前端是纯静态页面，不需要 Node 能力。
      // 关掉是安全基线：万一哪天页面里被塞了恶意脚本，也拿不到文件系统。
      nodeIntegration: false,
      contextIsolation: true,
      // 不加载任何第三方内容，但保持默认的安全策略
      webSecurity: true,
      spellcheck: false,
    },
  });

  if (state.maximized) win.maximize();

  win.loadURL(`http://127.0.0.1:${port}/`);

  win.once('ready-to-show', () => {
    win.show();
    // 开发时自动开 devtools：设了环境变量才开
    if (process.env.LEDGER_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' });
  });

  // 外部链接用系统浏览器打开，不要在应用窗口里跳走。
  // 比如"去登录"点开的平台后台，那是要在真 Chrome 里操作的。
  win.webContents.setWindowOpenHandler(({ url }) => {
    const local = /^https?:\/\/127\.0\.0\.1:\d+\//.test(url);
    if (!local) {
      if (/^https?:/i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    }
    // 本程序自己的下载链接（诊断包）：别开新窗口 —— 新窗口会是一张白纸，
    // 下载完也关不掉。直接交给下载处理器弹"另存为"。
    if (/\/api\/(export|diagnose\/download)/.test(url)) {
      win.webContents.downloadURL(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  win.on('close', () => {
    saveWindowState();
    // 关窗口 = 退出程序（不做托盘常驻，用户没要求，
    // 常驻反而会让用户以为没关掉）
    if (!quitting) {
      quitting = true;
    }
  });

  win.on('closed', () => {
    win = null;
  });

  return win;
}

// ---------------------------------------------------------------- 菜单

function buildMenu() {
  // 默认菜单是英文的（File / Edit / View...），在中文应用里很突兀。
  // 这里给一个精简的中文菜单，只保留真正用得上的。
  const template = [
    {
      label: '文件',
      submenu: [
        {
          // 界面本身就是一个本地网页（窗口加载的就是 http://127.0.0.1:端口）。
          // 给个入口让用户用自己惯用的浏览器打开：能多开标签、能收藏、能分屏，
          // 采集和数据库仍然跑在本机，和窗口里是同一份数据。
          label: '在浏览器中打开',
          click: () => {
            if (actualPort) shell.openExternal(`http://127.0.0.1:${actualPort}/`);
          },
        },
        {
          label: '打开数据文件夹',
          click: () => shell.openPath(DATA_DIR),
        },
        { type: 'separator' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '刷新', role: 'reload' },
        { label: '强制刷新', role: 'forceReload' },
        { type: 'separator' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { label: '实际大小', role: 'resetZoom' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' },
        { label: '开发者工具', role: 'toggleDevTools' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: `关于（数据存在：${DATA_DIR}）`,
          click: () => {
            const info = dataLocationInfo();
            dialog.showMessageBox(win, {
              type: 'info',
              title: '关于数据账房',
              message: '数据账房',
              detail: [
                `版本：${app.getVersion()}`,
                `Electron：${process.versions.electron}`,
                `Chrome：${process.versions.chrome}`,
                '',
                `数据目录：${info.dir}`,
                `存放方式：${info.reason}`,
                '',
                info.portable
                  ? '整个文件夹可以直接拷到别的电脑上用。'
                  : '提示：如果想让数据跟着程序走，把程序装到有写权限的目录。',
              ].join('\n'),
              buttons: ['好'],
              noLink: true,
            });
          },
        },
        {
          label: '打开数据文件夹',
          click: () => shell.openPath(DATA_DIR),
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------------------------------------------------------------- 启动日志

/**
 * 打包后没有控制台，出问题看不到任何输出。
 * 这里把关键节点写进文件，方便排查"双击没反应"这类问题。
 *
 * 位置：<数据目录>/startup.log
 * 只保留最近 200 行，不会无限增长。
 */
function logStartup(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try {
    const f = path.join(DATA_DIR, 'startup.log');
    fs.appendFileSync(f, line, 'utf8');
    // 简单截断，避免日志越滚越大
    const st = fs.statSync(f);
    if (st.size > 200 * 1024) {
      const lines = fs.readFileSync(f, 'utf8').split('\n').slice(-200);
      fs.writeFileSync(f, lines.join('\n'), 'utf8');
    }
  } catch {
    /* 日志都写不了就算了 */
  }
  // 同时打到 stdout —— 开发时能直接看到
  console.log(line.trim());
}

// 全局兜底：任何未捕获的异常都记下来
process.on('uncaughtException', (err) => {
  logStartup(`❌ 未捕获异常: ${err.message}\n${err.stack || ''}`);
});
process.on('unhandledRejection', (reason) => {
  logStartup(`❌ 未处理的 Promise 拒绝: ${reason}`);
});

logStartup('=== 应用启动 ===');
logStartup(`execPath: ${process.execPath}`);
logStartup(`defaultApp: ${process.defaultApp}`);
logStartup(`DATA_DIR: ${DATA_DIR}`);

// ---------------------------------------------------------------- 应用启动

async function bootstrap() {
  // 自检模式：只打印路径信息然后退出，不开窗口。
  // 打包后必须能这样验证"数据到底存在哪"，
  // 否则只能靠双击看效果，出了问题很难查。
  if (process.argv.includes('--check-paths')) {
    const info = dataLocationInfo();
    console.log(JSON.stringify({
      ...info,
      defaultApp: process.defaultApp,
      resourcesPath: process.resourcesPath,
      execPath: process.execPath,
      appIsPackaged: app.isPackaged,
      electron: process.versions.electron,
    }, null, 2));
    app.exit(0);
    return;
  }

  // 数据目录在 paths.mjs 里已经建好了，这里再兜一次底
  fs.mkdirSync(DATA_DIR, { recursive: true });

  logStartup('bootstrap 开始');

  // 1. 找端口
  let port;
  try {
    port = await findFreePort(DEFAULT_PORT);
    logStartup(`找到可用端口：${port}`);
  } catch (e) {
    logStartup(`❌ 找端口失败：${e.message}`);
    dialog.showErrorBox(
      '启动失败',
      `找不到可用的本地端口（从 ${DEFAULT_PORT} 开始试了 20 个）。\n\n` +
      `错误：${e.message}\n\n` +
      `可以关掉一些程序后重试。`
    );
    app.quit();
    return;
  }

  if (port !== DEFAULT_PORT) {
    console.warn(`[启动] 端口 ${DEFAULT_PORT} 被占用，改用 ${port}`);
  }

  // 2. 起后端
  try {
    logStartup('正在启动 HTTP 服务…');
    await startBackend(port);
    actualPort = port;
    logStartup(`✓ 服务已启动 http://127.0.0.1:${port}`);
  } catch (e) {
    logStartup(`❌ 服务启动失败：${e.message}\n${e.stack || ''}`);
    // 后端起不来是最严重的情况：窗口就算开了也是白的
    dialog.showErrorBox(
      '启动失败',
      `数据服务没能启动。\n\n` +
      `错误：${e.message}\n\n` +
      `数据目录：${DATA_DIR}\n` +
      `如果这个目录没有写权限，程序会启动不了。`
    );
    app.quit();
    return;
  }

  // 3. 开窗口
  logStartup('正在创建窗口…');
  buildMenu();
  createWindow(port);
  setupDownloads();
  logStartup('✓ 窗口已创建');

  // 4. 首次启动提示数据存哪（只提示一次，之后从"帮助"里看）
  const flagFile = path.join(DATA_DIR, '.first-run-done');
  if (!fs.existsSync(flagFile)) {
    try {
      fs.writeFileSync(flagFile, new Date().toISOString(), 'utf8');
    } catch {
      /* 写不了就算了 */
    }
    const info = dataLocationInfo();
    if (!info.portable && info.mode !== 'dev') {
      // 只有"数据没跟着程序走"时才值得打扰用户
      dialog.showMessageBox(win, {
        type: 'info',
        title: '数据存放位置',
        message: '数据没有和程序放在一起',
        detail:
          `原因：${info.reason}\n\n` +
          `实际位置：${info.dir}\n\n` +
          `如果希望整个文件夹可以拷走，请把程序安装到有写权限的目录` +
          `（比如 D 盘自己建的文件夹），不要装在 Program Files。`,
        buttons: ['知道了'],
        noLink: true,
      });
    }
  }
}

app.whenReady().then(bootstrap);

// macOS 上点 dock 图标重新开窗口
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && actualPort) {
    createWindow(actualPort);
  }
});

// 所有窗口关掉就退出（Windows / Linux 的常规行为）
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    quitting = true;
    app.quit();
  }
});

// ---------------------------------------------------------------- 退出清理

/**
 * 退出前把采集用的 Chrome 收干净。
 *
 * 为什么必须做这件事：
 *   browser.mjs 里是我们 spawn 的 Chrome。如果不管，
 *   用户关掉应用后，任务管理器里还会挂着一个 500MB 的 chrome.exe，
 *   用户会以为"这程序关不干净"，下次不敢用。
 *
 * ⚠ 这里的写法有个必须小心的坑：
 *   `before-quit` 里一旦 `preventDefault()`，退出流程就被取消，
 *   清理完必须**自己调 app.exit()** 才能真正退出。
 *   但 app.exit() 又会触发一次退出流程 —— 如果没标记，
 *   就会无限循环（表现是窗口关了但进程永远不退，CPU 占满）。
 *   所以用 _cleanupStarted 做一次性标记。
 *
 *   另外 window-all-closed 里也调了 app.quit()，
 *   它会再次触发 before-quit —— 同样被标记拦住。
 */
app.on('before-quit', (e) => {
  quitting = true;

  // 第二次进来（清理完自己调的 app.exit 也会走这里）直接放行
  if (app._cleanupStarted) return;
  app._cleanupStarted = true;

  e.preventDefault();

  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    app.exit(0);
  };

  (async () => {
    try {
      const { shutdownBrowser } = await import('../src/collect/browser.mjs');
      await shutdownBrowser({ force: true });
    } catch {
      // 关不掉也不能卡住退出
    }
    try {
      const { stopScheduler } = await import('../src/scheduler.mjs');
      stopScheduler();
    } catch {
      /* 没启动过 */
    }
    finish();
  })();

  // 兜底：5 秒后无论如何都退出。不能因为清理卡住，让用户以为死机了。
  // 注意 .unref() 要判断存不存在 —— 某些 Electron 版本的 timeout 返回 number。
  const t = setTimeout(finish, 5000);
  if (t && typeof t.unref === 'function') t.unref();
});

// 未捕获异常：弹个框说清楚，别静默消失
process.on('uncaughtException', (err) => {
  console.error('[未捕获异常]', err);
  try {
    dialog.showErrorBox('程序出错', `${err.message}\n\n${err.stack || ''}`.slice(0, 2000));
  } catch {
    /* 弹框都失败了就只能算了 */
  }
});
