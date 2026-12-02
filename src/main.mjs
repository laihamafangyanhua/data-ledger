// 启动入口
// 顺序很重要：先建表 → 再起服务 → 最后起定时器。
// 定时器要在服务起来之后挂，否则它的日志写入会撞上还没建好的表。
import { config } from './config.mjs';
import { migrate, getSetting } from './db/index.mjs';
import { startServer } from './server.mjs';
import { startScheduler, stopScheduler } from './scheduler.mjs';
import net from 'node:net';

const args = process.argv.slice(2);
const port = Number(process.env.LEDGER_PORT) || config.web?.port || 8788;

// --no-scheduler：临时关掉自动采集（调试用）
const noScheduler = args.includes('--no-scheduler');

migrate({ quiet: true });

/**
 * 起服务，并处理"端口被占用"这种情况。
 *
 * 为什么专门处理：
 *   这是本机自用工具，最容易遇到的操作就是**重复双击启动**。
 *   不拦的话会甩出一整屏 Node 堆栈（listen EADDRINUSE），
 *   普通人看不懂，只会以为"程序坏了"。
 *
 * 处理策略（按优先级）：
 *   1. 先探一下端口。如果已经有本程序在跑，直接提示"已经开着了"并退出 0
 *   2. 是别的程序占的，就说清是哪个 PID，并建议换端口
 *   3. 探不到但 listen 仍然失败（极小概率的竞态），再兜底捕获
 */
async function startWithPortGuard(port) {
  // ---------- 1. 先探端口：能连上就说明已经有一个在跑
  const probe = await new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => {
      s.destroy();
      resolve('open');
    });
    s.on('error', () => resolve('closed'));
    s.setTimeout(800, () => {
      s.destroy();
      resolve('closed');
    });
  });

  if (probe === 'open') {
    // 已经有服务在跑。确认一下是不是我们自己
    const isOurs = await fetch(`http://127.0.0.1:${port}/api/self-check`)
      .then((r) => r.ok)
      .catch(() => false);

    if (isOurs) {
      console.log('');
      console.log(`  数据账房已经在运行了：http://127.0.0.1:${port}`);
      console.log('');
      console.log('  直接打开上面这个地址就行，不用再启动一次。');
      console.log('  想换端口：set LEDGER_PORT=8790 && npm start');
      console.log('');
      // 退出码 0：这不是错误，是"已经在跑"，不该让脚本/工具判定为失败
      process.exit(0);
    }

    console.log('');
    console.log(`  端口 ${port} 被别的程序占用了。`);
    console.log('');
    console.log('  换个端口启动：set LEDGER_PORT=8790 && npm start');
    console.log(`  或者查是谁占的：netstat -ano | findstr ":${port}"`);
    console.log('');
    process.exit(1);
  }

  // ---------- 2. 端口空闲，正常起
  try {
    return await startServer(port);
  } catch (e) {
    // 2 和 3 之间那一瞬间被别的进程抢了，兜底给个人话
    if (e && e.code === 'EADDRINUSE') {
      console.log('');
      console.log(`  端口 ${port} 刚被占用了，请重试或换端口：`);
      console.log('  set LEDGER_PORT=8790 && npm start');
      console.log('');
      process.exit(1);
    }
    throw e;
  }
}

// require 在 ESM 里不存在，探端口用的是顶部静态导入的 net 模块
const server = await startWithPortGuard(port);

if (noScheduler) {
  console.log('定时采集：已关闭（--no-scheduler）');
} else {
  const st = startScheduler();
  console.log(`定时采集：${st && getSetting('autoCollect', '1') === '1' ? '开' : '关'}，每天 ${getSetting('collectTime', config.collect?.time || '08:30')}`);
}

if (!args.includes('--no-open')) {
  // 自动打开浏览器（Windows / macOS / Linux）
  const { exec } = await import('node:child_process');
  const url = `http://127.0.0.1:${port}`;
  const cmd =
    process.platform === 'win32' ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"`
    : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

// 优雅退出：停定时器、关服务，避免端口占用和残留定时任务
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log('\n正在关闭…');
    try { stopScheduler(); } catch { /* 没启动过就算了 */ }
    server.close(() => process.exit(0));
  });
}
