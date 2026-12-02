// 浏览器驱动：CDP 遥控一个真实的系统 Chrome
//
// 为什么必须用真 Chrome 而不是 Electron 自带 Chromium：
//   指纹、UA、行为特征与真 Chrome 有差异，平台风控容易识别 → 掉登录、限流、封号
//
// 设计：
//   - 不存任何平台密码，只用浏览器里已有的登录态
//   - 扫码一次，长期有效（登录态在 chrome-profile 目录里）
//   - 每次采集开新标签页，用完就关，不干扰用户手动操作

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { config } from '../config.mjs';
import { CHROME_PROFILE_DIR, DATA_DIR, profileDirFor } from '../paths.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Chrome 可执行文件：按优先级找
function findChrome() {
  if (process.env.LEDGER_CHROME) return process.env.LEDGER_CHROME;
  if (process.platform === 'win32') {
    const candidates = [
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA,
      'C:\\Program Files',
    ]
      .filter(Boolean)
      .map((d) => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    return candidates.find((p) => fs.existsSync(p)) || 'chrome.exe';
  }
  if (process.platform === 'darwin') {
    return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  }
  return 'google-chrome';
}

/**
 * 首选调试端口。被别人占了就自动往上找空闲端口（见 findFreePort），
 * 不再因为"9333 被占"整个登录/采集卡死。
 */
const PORT = config.chrome?.port || 9333;

/**
 * "我们拉起的 Chrome"登记簿：<数据目录>/chrome-instance.json
 *
 * 为什么需要：
 *   Chrome 是独立进程，应用被强关（任务管理器 / 崩溃）时它可能还活着。
 *   下次启动时端口上有个"活着的 Chrome"，但它是谁的？
 *     · 是我们上次拉起的 → 可以复用（profile 登录态都在），模式不对也可以安全地关掉重开
 *     · 是用户自己开的 / 别的程序开的 → 绝不能接管（不知道它登的是哪个账号），更不能杀
 *   以前靠 ownInstance 一个内存标记判断，新进程里永远是 false，
 *   于是"上次没关干净"的实例会被当成外部实例接管，连不上就一直挂着。
 *   现在落盘：pid / port / profileDir / headless 都记下来，重启后还能认出来。
 */
const INSTANCE_FILE = path.join(DATA_DIR, 'chrome-instance.json');

function readInstanceFile() {
  try {
    const r = JSON.parse(fs.readFileSync(INSTANCE_FILE, 'utf8'));
    return r && Number.isInteger(r.pid) && r.pid > 0 ? r : null;
  } catch {
    return null;
  }
}

function writeInstanceFile(rec) {
  try {
    fs.writeFileSync(INSTANCE_FILE, JSON.stringify({ ...rec, startedAt: new Date().toISOString() }), 'utf8');
  } catch {
    /* 写不了不影响功能 */
  }
}

function clearInstanceFile(pid) {
  const rec = readInstanceFile();
  if (rec && (pid == null || rec.pid === pid)) {
    try {
      fs.unlinkSync(INSTANCE_FILE);
    } catch {
      /* 已经没了 */
    }
  }
}

/** 进程还在不在（只看存在性，不发信号） */
function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * 这个 pid 是不是 chrome.exe。
 * 杀"上次残留的 Chrome"之前必须核对 —— pid 会被系统回收再用，
 * 不核对就有可能把用户别的程序给杀了。
 */
function pidIsChrome(pid) {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      });
      return /chrome\.exe/i.test(out);
    }
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', timeout: 5000 });
    return /chrome/i.test(out);
  } catch {
    return false;
  }
}

function killPid(pid) {
  try {
    process.kill(pid);
    return true;
  } catch {
    return false;
  }
}

/** 从 start 开始找一个没人用的本地端口 */
function findFreePort(start, tries = 20) {
  return new Promise((resolve, reject) => {
    let port = start;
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

// ---------------------------------------------------------------- 底层 CDP

class Cdp {
  constructor() {
    this.ws = null;
    this.seq = 0;
    this.waiting = new Map();
    this.tabs = new Map(); // tabId -> { targetId, sessionId }
    this.byTarget = new Map();
    this.nextTab = 1000;
    /** 当前实例是不是无头。切换采集/登录模式时要靠它判断是否需要重启 */
    this.headless = false;
    /**
     * 我们自己拉起的 Chrome 进程。
     * 为什么要记着它：
     *   用户的要求是"只有采集数据的时候才会弹出浏览器"，
     *   隐含的另一半是"不采集的时候不该有浏览器在后台跑着吃内存"。
     *   所以采完必须能主动关掉。detached 启动拿不到退出事件，
     *   只能靠这个引用 + kill。
     */
    this.child = null;
    /** 谁在用这个浏览器（引用计数）。采集和登录可能并发，最后一个走的人才关 */
    this.refCount = 0;
    /**
     * 当前实例是不是我们拉起的。只有自己拉起的才能关、才能切模式；
     * 外部实例（用户自己开的 Chrome）一律不接管。
     */
    this.ownInstance = false;
    /**
     * 当前实例用的是哪个 profile 目录。
     * 多账号：每个账号一个 profile（登录态互不干扰）。
     * 切账号采集时 profileDir 变了，必须先关掉再用新目录拉起来。
     */
    this.profileDir = null;
    /** 当前实例的调试端口。首选 PORT，被外部程序占了会换空闲端口 */
    this.port = PORT;
    /** 我们拉起的 Chrome 主进程 pid（登记簿里的那个，重启后也能对上） */
    this.pid = null;
  }

  /** 调试端口基地址 */
  base() {
    return `http://127.0.0.1:${this.port}`;
  }

  async version() {
    try {
      const r = await fetch(`${this.base()}/json/version`, {
        signal: AbortSignal.timeout(2000),
        redirect: 'error',
      });
      if (!r.ok) throw new Error(`调试端口返回 ${r.status}`);
      return await r.json();
    } catch (e) {
      throw new Error(`Chrome 调试端口连不上（${this.port}）：${e.message}`);
    }
  }

  /**
   * 这个端口上的 Chrome 是不是真的能听懂 CDP。
   * /json/version 通只说明 HTTP 还活着；真正的通路是 WebSocket，
   * 僵尸实例经常是 HTTP 还在、WebSocket 连不上 —— 那正是"一直转圈"的根源。
   */
  async probe() {
    await this.connect();
    await this.raw('Browser.getVersion', {}, undefined, 5000);
    return true;
  }

  /**
   * 启动 Chrome。已经在跑、而且是**我们自己拉起的**，就直接连（不重复开）。
   *
   * @param {object} opts
   * @param {boolean} opts.foreground 是否把窗口提到前台（扫码登录时要 true）
   * @param {boolean} opts.headless   是否无头。定时采集用 true，用户无感；
   *                                  扫码登录必须 false，得让人看见窗口
   * @param {string} [opts.profileDir] 用哪个 profile 目录。
   *                                  多账号时每个账号一个；不传 = 默认账号的目录
   */
  async launch({ foreground = false, headless = false, profileDir = CHROME_PROFILE_DIR } = {}) {
    this.port = this.port || PORT;
    let up = false;
    try {
      await this.version();
      up = true;
    } catch {
      up = false;
    }

    // ---------------------------------------------------------------- 端口上那个 Chrome 是谁的？
    //
    // 本进程还没拉起过实例时（ownInstance=false），端口上活着的那个只可能是：
    //   a) 上次应用被强关后残留的我们自己的 Chrome  → 登记簿里 pid 对得上，认领它
    //   b) 用户自己开的 / 别的程序开的                → 绝不接管、绝不杀，换个端口自己起
    // 以前的做法是把 a) 和 b) 一律当"外部实例"接管：a) 连不上就永远挂着
    // （用户遇到的"去登录一直转圈"），b) 更危险 —— 会跑到用户自己的浏览器里开页面。
    if (up && !this.ownInstance) {
      const rec = readInstanceFile();
      const ours = !!(rec && rec.port === this.port && isPidAlive(rec.pid) && pidIsChrome(rec.pid));
      if (ours) {
        this.ownInstance = true;
        this.pid = rec.pid;
        this.profileDir = rec.profileDir || null;
        this.headless = !!rec.headless;
        // 认领前先确认它真的能听懂 CDP。HTTP 活着但 WebSocket 不通的僵尸实例，
        // 直接按我们自己的进程收掉，重开一个干净的。
        const healthy = await this.probe().catch(() => false);
        if (!healthy) {
          killPid(rec.pid);
          this.ownInstance = false;
          this.pid = null;
          this.profileDir = null;
          clearInstanceFile(rec.pid);
          up = false;
        }
      } else {
        this.port = await findFreePort(this.port + 1);
        up = false;
      }
    }

    // 模式冲突：活着的实例是另一种模式，或者用的是另一个账号的 profile。
    //
    // 真实场景：用户点「去登录」弹了有头窗口，扫完码没关，
    // 接着点「立即采集」（要无头）—— 如果直接复用那个有头实例，
    // 采集的四个平台页面又会在可见窗口里一个接一个切，
    // 就是用户说的"顶掉"。所以这里先关掉重建，才能真后台跑。
    //
    // 多账号同理：上一个账号的 profile 里登的是 A 号，
    // 换成 B 号的 profile 必须重启 Chrome，否则读到的还是 A 号的数据。
    //
    // 只处理**自己拉起的**实例（ownInstance）。用户自己开的 Chrome
    // 绝不碰 —— 关掉人家正在用的窗口是不可接受的。
    const sameProfile = this.profileDir && path.resolve(this.profileDir) === path.resolve(profileDir);
    if (up && this.ownInstance && (this.headless !== headless || !sameProfile)) {
      await this.shutdown({ force: true });
      up = false;
    }

    if (!up) {
      fs.mkdirSync(profileDir, { recursive: true });
      this.headless = headless;
      this.profileDir = profileDir;
      const args = [
        `--user-data-dir=${profileDir}`,
        `--remote-debugging-port=${this.port}`,
        '--remote-debugging-address=127.0.0.1',
        '--no-first-run',
        '--no-default-browser-check',
        // 后台标签页不要被节流 —— 平台后台是异步渲染的，
        // 被降频后 waitFor 会一直等不到元素
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--disable-background-timer-throttling',
        // 顺手关掉几个每次启动都弹的干扰
        '--disable-features=Translate,MediaRouter',
        '--window-size=1500,1000',
      ];
      if (headless) {
        // 无头模式：定时采集时用，用户不该看见窗口弹出来
        args.push('--headless=new', '--disable-gpu', '--hide-scrollbars');
      }
      const bin = findChrome();
      let launchError;
      const proc = spawn(bin, args, {
        // 不 detached：我们要能拿到退出事件，也才能保证应用退出时一起收掉。
        // 早期版本用 detached + unref，结果关掉应用后 Chrome 还在后台跑。
        stdio: 'ignore',
        windowsHide: headless,
      });
      proc.on('error', (e) => {
        launchError = e;
      });
      // 记下引用，退出时清理
      this.child = proc;
      this.pid = proc.pid || null;
      this.ownInstance = true;

      for (let i = 0; i < 30; i++) {
        await sleep(500);
        if (launchError) {
          this.child = null;
          this.ownInstance = false;
          throw new Error(
            `Chrome 启动失败：${launchError.message}\n` +
            `（找不到 Chrome？可以设环境变量 LEDGER_CHROME 指向 chrome.exe）`
          );
        }
        if (proc.exitCode !== null) {
          // Chrome 启动后立刻退了：最常见的是同一个 profile 目录已经有别的 Chrome 在用
          // （Chrome 会把请求转交给那个实例然后自己退出），那个实例不归我们管。
          this.child = null;
          this.ownInstance = false;
          throw new Error(
            `Chrome 启动后马上退出了（退出码 ${proc.exitCode}）。\n` +
            '很可能是这个账号的 Chrome 窗口还开着，请先把它关掉再试。'
          );
        }
        try {
          await this.version();
          break;
        } catch {
          if (i === 29) {
            this.child = null;
            this.ownInstance = false;
            throw new Error('Chrome 没启动起来（30 次轮询超时）');
          }
        }
      }
      // 登记簿：万一下次应用被强关，重启后还能认出这个 Chrome 是我们的
      writeInstanceFile({
        pid: this.pid,
        port: this.port,
        profileDir: this.profileDir,
        headless: this.headless,
      });
    }
    if (foreground) this.bringToFront();
  }

  /** 把 Chrome 窗口带到前台（Windows / macOS 分别处理） */
  bringToFront() {
    try {
      if (process.platform === 'win32') {
        // 用 PowerShell 找到 chrome 主窗口并激活
        execFileSync(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            `$p = Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void][System.Reflection.Assembly]::LoadWithPartialName('Microsoft.VisualBasic'); [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id) }`,
          ],
          { stdio: 'ignore', timeout: 5000 }
        );
      } else if (process.platform === 'darwin') {
        execFileSync('osascript', ['-e', 'tell application "Google Chrome" to activate'], {
          stdio: 'ignore',
          timeout: 5000,
        });
      }
    } catch {
      // 提不到前台不影响功能，只是用户要自己找窗口
    }
  }

  async connect() {
    if (this.ws && this.ws.readyState === 1) return;
    const v = await this.version();
    const url = new URL(v.webSocketDebuggerUrl);
    if (url.protocol !== 'ws:') throw new Error('调试地址不是 ws://');
    const sock = new WebSocket(url);
    // ⚠ 必须有超时。以前这里是裸的 onopen/onerror：遇到"HTTP 还活着但 WebSocket
    // 既不打开也不报错"的僵尸实例，这个 Promise 永远不结束，
    // 整条登录/采集链路就卡在"打开中…"，前端没有任何报错。
    await new Promise((res, rej) => {
      const timer = setTimeout(() => {
        try {
          sock.close();
        } catch {
          /* 已经关了 */
        }
        rej(new Error(`连不上 Chrome 调试端口（${this.port} 上有东西，但 5 秒不响应）`));
      }, 5000);
      sock.onopen = () => {
        clearTimeout(timer);
        res();
      };
      sock.onerror = () => {
        clearTimeout(timer);
        rej(new Error('连不上 Chrome 调试端口'));
      };
    });
    this.ws = sock;
    sock.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.waiting.has(m.id)) {
        const w = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        clearTimeout(w.timer);
        m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
        return;
      }
      // 自动处理"离开此网站？"这类弹窗，否则会卡住
      if (m.method === 'Page.javascriptDialogOpening' && m.sessionId) {
        this.raw('Page.handleJavaScriptDialog', { accept: true }, m.sessionId).catch(() => {});
      }
      if (m.method === 'Target.targetDestroyed') {
        const id = this.byTarget.get(m.params.targetId);
        if (id != null) {
          this.tabs.delete(id);
          this.byTarget.delete(m.params.targetId);
        }
      }
    };
    sock.onclose = () => {
      this.ws = null;
      for (const w of this.waiting.values()) {
        clearTimeout(w.timer);
        w.reject(new Error('Chrome 连接断开'));
      }
      this.waiting.clear();
      this.tabs.clear();
      this.byTarget.clear();
    };
    await this.raw('Target.setDiscoverTargets', { discover: true });
  }

  raw(method, params = {}, sessionId, ms = 180000) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const pending = { resolve, reject };
      this.waiting.set(id, pending);
      try {
        this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch (e) {
        this.waiting.delete(id);
        reject(e);
        return;
      }
      pending.timer = setTimeout(() => {
        if (this.waiting.has(id)) {
          this.waiting.delete(id);
          reject(new Error(`${method} 超时`));
        }
      }, ms);
      pending.timer.unref();
    });
  }

  async session(tabId) {
    const t = this.tabs.get(tabId);
    if (!t) throw new Error(`标签页不存在：${tabId}`);
    if (!t.sessionId) {
      const r = await this.raw('Target.attachToTarget', { targetId: t.targetId, flatten: true });
      t.sessionId = r.sessionId;
      await this.raw('Page.enable', {}, t.sessionId).catch(() => {});
    }
    return t.sessionId;
  }

  // ---------------------------------------------------------- 对外接口

  async open(url, { wait = 5000, active = false } = {}) {
    await this.connect();
    const { targetId } = await this.raw('Target.createTarget', {
      url: url || 'about:blank',
      background: !active,
    });
    const id = this.nextTab++;
    this.tabs.set(id, { targetId });
    this.byTarget.set(targetId, id);
    await sleep(wait);
    return id;
  }

  async eval(tabId, expression, { timeout = 60000 } = {}) {
    await this.connect();
    const sessionId = await this.session(tabId);
    const r = await this.raw(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
        timeout,
      },
      sessionId
    );
    if (r.exceptionDetails) {
      const msg =
        r.exceptionDetails.exception?.description ||
        r.exceptionDetails.text ||
        '页面脚本执行出错';
      throw new Error(msg.split('\n')[0]);
    }
    return r.result?.value;
  }

  /**
   * 真实鼠标点击（CDP Input.dispatchMouseEvent）。
   * 为什么不直接 element.click()：那是 untrusted 事件，React/Vue 的某些合成事件
   * 和风控埋点会识别出来，轻则无效重则被判异常。真点一次最稳。
   * @returns 点到返回 true；元素不存在 / 不可见返回 false
   */
  async click(tabId, expr) {
    await this.connect();
    const sessionId = await this.session(tabId);
    const box = await this.eval(
      tabId,
      `(() => {
        const e = ${expr};
        if (!e || typeof e.getBoundingClientRect !== 'function') return null;
        e.scrollIntoView({ block: 'center', inline: 'center' });
        const r = e.getBoundingClientRect();
        if (!r.width || !r.height) return null;
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`
    );
    if (!box) return false;
    const base = { x: box.x, y: box.y, button: 'left', clickCount: 1 };
    await this.raw('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y }, sessionId);
    await this.raw('Input.dispatchMouseEvent', { type: 'mousePressed', ...base }, sessionId);
    await sleep(60);
    await this.raw('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base }, sessionId);
    return true;
  }

  /**
   * 轮询等到表达式返回真值。
   * 平台后台全是异步渲染，固定 sleep 要么不够要么浪费。用条件等待更可靠。
   * @returns 表达式的结果；超时返回 null
   */
  async waitFor(tabId, expr, { timeout = 30000, interval = 500 } = {}) {
    const deadline = Date.now() + timeout;
    for (;;) {
      const v = await this.eval(tabId, expr).catch(() => null);
      if (v) return v;
      if (Date.now() > deadline) return null;
      await sleep(interval);
    }
  }

  async close(tabId) {
    const t = this.tabs.get(tabId);
    if (!t) return;
    await this.raw('Target.closeTarget', { targetId: t.targetId }).catch(() => {});
    this.tabs.delete(tabId);
    this.byTarget.delete(t.targetId);
  }

  async closeAll() {
    for (const id of [...this.tabs.keys()]) await this.close(id);
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
  }

  /**
   * 采完收工：关掉标签页，并**把整个 Chrome 关掉**。
   *
   * 为什么要关到底（而不是留着下次复用）：
   *   用户明确要求"只有采集数据的时候才会弹出浏览器"。
   *   如果采完把窗口留着，任务管理器里就挂着一个 500MB 的 Chrome，
   *   用户会认为程序没退出干净。登录态在 profile 目录里，
   *   关掉 Chrome 不会丢 —— 下次采集再拉起来就行，几秒钟的事。
   *
   * 关键点：只关**我们自己拉起的**那个实例。
   *   如果端口上的 Chrome 是用户自己开的（ownInstance=false），
   *   杀了就是把人家正在用的浏览器杀掉，这是不可接受的。
   */
  async shutdown({ force = false } = {}) {
    if (!this.ownInstance) {
      await this.closeAll();
      return { closed: false, reason: 'Chrome 是外部启动的，不关' };
    }
    if (!force && this.refCount > 0) {
      return { closed: false, reason: `还有 ${this.refCount} 个任务在用` };
    }

    const proc = this.child;
    const pid = this.pid;
    this.child = null;
    this.pid = null;
    this.ownInstance = false;
    this.profileDir = null;
    // 登记簿同步作废（不管等下杀不杀得掉，都不能让下次启动再认领它）
    clearInstanceFile(pid);

    if (!proc && !pid) {
      await this.closeAll();
      return { closed: false, reason: '没有需要关闭的进程' };
    }

    // ① 先礼：走 CDP 的 Browser.close，让 Chrome 自己体面退出 ——
    //    它会把 cookie / 浏览记录从内存写回 profile 再走。
    //    ⚠ Windows 上 Node 的 kill('SIGTERM') 其实就是 TerminateProcess，进程当场就死，
    //    刚扫码拿到的 cookie 还在内存里没落盘，一起没了 —— 下次启动就"登录失效：未登录"。
    //    所以只要 CDP 还连得上，就一定先走 CDP，最多等 5 秒。
    //    注意顺序：不能先 closeAll()，那样 websocket 先断了，Chrome 就收不到体面退出的指令。
    if (!this.ws) await this.connect().catch(() => {});
    let exited = false;
    if (this.ws && this.ws.readyState === 1) {
      const exitedP = new Promise((resolve) => {
        if (proc && proc.exitCode !== null) return resolve(true);
        if (proc) proc.once('exit', () => resolve(true));
        else {
          // 认领回来的实例没有 child 句柄，只能盯着 pid 看
          const t0 = Date.now();
          const iv = setInterval(() => {
            if (!isPidAlive(pid) || Date.now() - t0 > 5000) {
              clearInterval(iv);
              resolve(!isPidAlive(pid));
            }
          }, 200);
          iv.unref?.();
        }
        setTimeout(() => resolve(false), 5000);
      });
      await this.raw('Browser.close', {}, undefined, 3000).catch(() => {});
      exited = await exitedP;
    }
    await this.closeAll();
    if (exited) return { closed: true, reason: '正常退出' };

    // ② 后兵：认领回来的实例（上次残留的）没有 child 句柄，只能按 pid 杀
    if (!proc || proc.killed) {
      if (pid && isPidAlive(pid) && pidIsChrome(pid)) {
        killPid(pid);
        return { closed: true, reason: '按 pid 结束上次残留的 Chrome' };
      }
      return { closed: false, reason: '进程已经不在了' };
    }

    // ③ CDP 不通（连接早断了 / 僵尸实例）再杀进程，3 秒不退再强杀
    try {
      proc.kill('SIGTERM');
    } catch {
      /* 已经死了 */
    }

    const killed = await new Promise((resolve) => {
      if (proc.exitCode !== null) return resolve(true);
      const timer = setTimeout(() => resolve(false), 3000);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve(true);
      });
    });

    if (!killed) {
      try {
        proc.kill('SIGKILL');
      } catch {
        /* 尽力了 */
      }
      return { closed: true, reason: '强制结束' };
    }
    return { closed: true, reason: '正常退出' };
  }

  /** 标记开始一个任务（引用计数 +1） */
  acquire() {
    this.refCount += 1;
    return () => {
      this.refCount = Math.max(0, this.refCount - 1);
    };
  }

  /** 端口上现在有没有活着的 Chrome */
  async isRunning() {
    try {
      await this.version();
      return true;
    } catch {
      return false;
    }
  }
}

// 单例：整个进程共用一个 CDP 连接
let cdpInstance = null;

export function getBrowser() {
  if (!cdpInstance) cdpInstance = new Cdp();
  return cdpInstance;
}

/** 供适配器使用的 browser 对象（比 Cdp 类更窄，只暴露必要方法） */
export function createBrowserFacade(cdp = getBrowser()) {
  return {
    open: (url, opts) => cdp.open(url, opts),
    eval: (tab, expr, opts) => cdp.eval(tab, expr, opts),
    click: (tab, expr) => cdp.click(tab, expr),
    waitFor: (tab, expr, opts) => cdp.waitFor(tab, expr, opts),
    close: (tab) => cdp.close(tab),
    sleep,
    async launch(opts) {
      await cdp.launch(opts);
    },
    async shutdown(opts) {
      return cdp.shutdown(opts);
    },
  };
}

/**
 * 打开登录页，让用户扫码。窗口可见但不抢前台。
 *
 * @param {string} url 登录页地址
 * @param {object} [opts]
 * @param {string} [opts.accountId] 给哪个账号登录。每个账号一个 Chrome profile，
 *                                  两个公众号就各自扫各自的码，登录态互不干扰。
 */
export async function openLoginPage(url, { accountId = 'default' } = {}) {
  const cdp = getBrowser();
  // 登录一定要看得见窗口：headless: false
  // foreground: false —— 不再用 AppActivate 把 Chrome 顶到最前面。
  // 用户反馈"弹出浏览器的时候体验很差"：窗口突然弹到脸上，
  // 把正在看的应用盖掉，扫完还得自己找回来。现在只在任务栏闪一下，
  // 应用内显示一条提示告诉用户去哪扫。
  await cdp.launch({ foreground: false, headless: false, profileDir: profileDirFor(accountId) });
  // active: true 让它在 Chrome 内部成为当前标签（不然登录页开在后台标签，用户找不到）
  return cdp.open(url, { wait: 1500, active: true });
}

/** 打开登录页的超时包装；迟到的页面必须交给 onLate 收掉，不能留孤儿标签。 */
export async function openLoginWithTimeout(open, { timeoutMs = 30000, onLate = null, message = '打开登录窗口超时' } = {}) {
  let timer;
  let timedOut = false;
  const opening = Promise.resolve().then(open);
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error(message));
    }, timeoutMs);
    // ⚠ 不能 unref：unref 的定时器在事件循环空的时候不会触发，
    // 测试进程会直接退出（表现为整组用例 cancelled）。finally 里会 clear，不会拖住进程。
  });
  try {
    return await Promise.race([opening, timeout]);
  } catch (e) {
    if (timedOut) {
      opening.then(async (tab) => {
        if (tab != null && onLate) await onLate(tab);
      }).catch(() => {});
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- 登录会话

/**
 * 一次"扫码登录"会话的状态。
 *
 * 为什么要有这个东西：
 *   以前的做法是用户扫完码要回到应用再点一次「扫完了，关闭」，
 *   多一步操作，而且忘了点的话那个 Chrome 窗口就一直挂着。
 *   现在改成：打开登录页后，后台每隔几秒**只看登录页本身**（不另开页面，见 pollLoginOnce），
 *   一旦检测到已登录，再用后台页验一次 cookie，然后把窗口体面关掉、把状态写成 success，
 *   前端轮询到就收提示条。
 */
export const loginSession = {
  platform: null,
  /** 平台中文名（给提示文案用，别把 wechat 这种内部 id 给用户看） */
  platformName: null,
  accountId: 'default',
  status: 'idle', // idle | pending | success | failed | cancelled
  startedAt: null,
  finishedAt: null,
  error: null,
  /** 最近一次看登录页的结果（取证用：pending 时前端能看出后台到底在看什么） */
  lastCheck: null,
  /** 登录页的 tab 号 */
  tab: null,
  _timer: null,
  _checkFn: null,
};

function clearLoginTimer() {
  if (loginSession._timer) {
    clearTimeout(loginSession._timer);
    loginSession._timer = null;
  }
}

/**
 * 看一轮登录页（纯逻辑，不碰定时器，方便单测）。
 *
 * 铁律：扫码期间**绝不另开页面**，只读登录页自己的 URL / 文字。
 *   以前每轮都后台打开平台首页去"验 cookie"，结果公众号的二维码会话绑在 cookie 上，
 *   后台每开一次首页就把用户正在扫的那个会话冲掉 —— 实测用户扫了两次都登不上，
 *   Chrome 浏览记录里全是每 8 秒一次的首页访问，没有一次跳进后台。
 *
 * 流程：
 *   1. 只读登录页（adapter.checkLogin(facade, { tab })），连续 2 轮都说"登上了"才算；
 *   2. 这时候码已经扫完，开一个后台页验一次 cookie（adapter.checkLogin(facade)），验过才算成功；
 *   3. 登录页连续 3 轮读不到（用户把窗口关了）→ tab_gone。
 *
 * @returns {{verdict: 'pending'|'success'|'tab_gone', goneRounds: number, okStreak: number, lastCheck: string}}
 */
export async function pollLoginOnce(adapter, facade, tab, st = { goneRounds: 0, okStreak: 0 }) {
  let r;
  try {
    r = await adapter.checkLogin(facade, { tab });
  } catch {
    r = { ok: false, reason: 'tab_gone' };
  }
  if (r && r.ok === true) {
    st.okStreak += 1;
    st.goneRounds = 0;
    if (st.okStreak < 2) return { verdict: 'pending', ...st, lastCheck: 'ok' };
    let v = null;
    try {
      v = await adapter.checkLogin(facade);
    } catch {
      v = null;
    }
    if (v && v.ok === true) return { verdict: 'success', ...st, lastCheck: 'verified' };
    // 登录页说登上了、cookie 还没验过：多半是登录态还没写进 cookie，下一轮再看
    return { verdict: 'pending', ...st, lastCheck: 'unverified' };
  }
  st.okStreak = 0;
  if (r && r.reason === 'tab_gone') {
    st.goneRounds += 1;
    if (st.goneRounds >= 3) return { verdict: 'tab_gone', ...st, lastCheck: 'tab_gone' };
  } else {
    st.goneRounds = 0;
  }
  return { verdict: 'pending', ...st, lastCheck: (r && r.reason) || '' };
}

/**
 * 开始一次登录会话：打开登录页，然后轮询检测。
 *
 * @param {object} adapter 平台适配器（要用它的 checkLogin 和 loginUrl）
 * @param {object} opts
 * @param {string} [opts.accountId] 给哪个账号登录（决定用哪个 Chrome profile）
 * @param {number} [opts.timeoutMs] 最长等多久，默认 5 分钟
 * @param {number} [opts.pollMs]    几秒查一次，默认 4 秒
 * @param {(action: string, info: object) => void} [opts.onEvent]
 *   登录过程中的事件回调：'login-success' | 'login-timeout' | 'login-tab-gone'。
 *   做成回调而不是在这里直接写数据库：browser.mjs 被测试 import 时不能顺手把库打开。
 */
export async function beginLoginSession(
  adapter,
  { accountId = 'default', timeoutMs = 5 * 60_000, pollMs = 4000, onEvent = null } = {}
) {
  if (!adapter) throw new Error('没有这个平台');
  if (loginSession.status === 'pending') {
    // 用中文平台名。以前这里直接拼 adapter.id，用户看到的是"正在登录 wechat"
    throw new Error(`正在登录「${loginSession.platformName || loginSession.platform}」，等它完成再试`);
  }
  clearLoginTimer();
  Object.assign(loginSession, {
    platform: adapter.id,
    platformName: adapter.name,
    accountId,
    status: 'pending',
    startedAt: Date.now(),
    finishedAt: null,
    error: null,
    lastCheck: null,
    tab: null,
  });
  const emit = (action, info = {}) => {
    try {
      onEvent?.(action, { platform: adapter.id, accountId, ...info });
    } catch {
      /* 日志写不进去不能影响登录 */
    }
  };

  let tab;
  try {
    // 整体兜底超时：拉起 Chrome + 打开登录页，正常 2~3 秒。
    // 以前没有兜底，任何一步挂住 /api/login 就永远不返回，前端按钮卡在"打开中…"。
    tab = await openLoginWithTimeout(
      () => openLoginPage(adapter.loginUrl, { accountId }),
      {
        message: '打开登录窗口超时（30 秒 Chrome 没响应）。请确认 Chrome 能正常打开，或者重试一次。',
        onLate: async (lateTab) => {
          await createBrowserFacade().close(lateTab).catch(() => {});
          await shutdownBrowser({ force: true }).catch(() => {});
        },
      }
    );
  } catch (e) {
    Object.assign(loginSession, { status: 'failed', error: e.message, finishedAt: Date.now() });
    // 打开失败就把自己拉起的 Chrome 收掉，别留一个空窗口
    await shutdownBrowser({ force: true }).catch(() => {});
    throw e;
  }
  loginSession.tab = tab;

  const facade = createBrowserFacade();
  const deadline = Date.now() + timeoutMs;
  const st = { goneRounds: 0, okStreak: 0 };
  let busy = false; // 上一轮检查还没跑完（验 cookie 那步可能要十几秒），这轮跳过

  const finish = async (status, error, action) => {
    clearLoginTimer();
    loginSession.status = 'closing';
    // 先让 Chrome 把 cookie 落盘，再对外宣布成功，避免自动采集抢在关闭前启动。
    await shutdownBrowser({ force: true }).catch(() => {});
    Object.assign(loginSession, { status, error, finishedAt: Date.now() });
    emit(action, { error });
  };

  const poll = async () => {
    if (loginSession.status !== 'pending') return;
    if (busy) return; // 上一轮（验 cookie 那步可能要十几秒）还没跑完，它跑完会自己排下一轮
    busy = true;
    try {
      if (Date.now() > deadline) {
        await finish('failed', '等了 5 分钟还没扫，已取消', 'login-timeout');
        return;
      }
      const r = await pollLoginOnce(adapter, facade, tab, st);
      loginSession.lastCheck = { at: Date.now(), result: r.lastCheck };
      if (r.verdict === 'success') {
        await finish('success', null, 'login-success');
        return;
      }
      if (r.verdict === 'tab_gone') {
        await finish('failed', '登录窗口被关掉了。点「去登录」重新打开，扫完在手机上点一下确认', 'login-tab-gone');
        return;
      }
    } catch {
      /* 页面还在加载 / 还没扫码，下一轮再看 */
    } finally {
      busy = false;
    }
    if (loginSession.status === 'pending') {
      loginSession._timer = setTimeout(poll, pollMs);
      loginSession._timer.unref?.();
    }
  };
  // 给页面一点加载时间再开始查
  loginSession._timer = setTimeout(poll, 2500);
  loginSession._timer.unref?.();
  return { ok: true };
}

/** 用户主动取消登录（关掉提示条） */
export async function cancelLoginSession() {
  clearLoginTimer();
  if (loginSession.status === 'pending') {
    Object.assign(loginSession, { status: 'cancelled', finishedAt: Date.now() });
  }
  await shutdownBrowser({ force: true }).catch(() => {});
  return { ok: true };
}

/** 收起"已登录 / 登录失败"提示条：状态归 idle，但不动浏览器 */
export function dismissLoginSession() {
  clearLoginTimer();
  Object.assign(loginSession, {
    platform: null,
    platformName: null,
    accountId: 'default',
    status: 'idle',
    error: null,
    lastCheck: null,
    tab: null,
  });
  return { ok: true };
}

/** 给 /api/status 用的精简状态 */
export function loginSessionState() {
  return {
    platform: loginSession.platform,
    platformName: loginSession.platformName,
    accountId: loginSession.accountId,
    status: loginSession.status,
    startedAt: loginSession.startedAt,
    finishedAt: loginSession.finishedAt,
    error: loginSession.error,
    lastCheck: loginSession.lastCheck,
  };
}

/**
 * 采完关掉 Chrome。
 *
 * 为什么做成顶层函数而不是让调用方自己去 getBrowser().shutdown()：
 *   收尾逻辑容易被忘。放在 runner 的 finally 里，一个入口，漏不掉。
 */
export async function shutdownBrowser(opts) {
  if (!cdpInstance) return { closed: false, reason: '还没启动过' };
  return cdpInstance.shutdown(opts);
}

/** 端口上现在有没有活着的 Chrome（界面上显示"浏览器：空闲/运行中"用） */
export async function isBrowserRunning() {
  if (!cdpInstance) return false;
  return cdpInstance.isRunning();
}

export { CHROME_PROFILE_DIR as chromeProfile, PORT as chromePort };
