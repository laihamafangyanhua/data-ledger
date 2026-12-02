// 五主题截图：用 Electron 开一个隐藏窗口，按顺序加载几个深链，每页截一张图。
// 参数全走环境变量（Electron 的命令行解析会把 http://... 这种参数吃掉，argv 不可靠）：
//   SHOOT_BASE   站点地址，比如 http://127.0.0.1:8791/
//   SHOOT_OUT    输出目录，比如 .shots/v6
//   SHOOT_SPECS  用 | 分开的「名字=路径」列表，比如 brutal-overview=/?theme=brutal|pixel-wechat=/?theme=pixel#wechat
//                路径里的查询串必须在 # 之前；名字以 -tall 结尾就把窗口拉高到 1600；
//                名字含 -menu 就在截图前点一下顶栏的「主题」按钮，把小菜单打开；
//                名字含 -hover 就在截图前用真实鼠标移到线场按钮上，触发 CSS :hover
//                （JS dispatchEvent 不会触发伪类，必须用 sendInputEvent）。
//                名字含 -card 就把指针停到第一张数据卡（.stat → .pf-card → .panel）里，
//                落点取 32% / 38% 而不是正中：光斑偏着才看得出它真的跟着鼠标。
// 每张图都会在查询串里塞一个 _shot=名字：只改 # 后面的话 Chromium 不会重新加载文档，
// 上一张图点开的菜单 / 滚动位置会原样带到下一张。
// 前提：先起服务，比如  $env:LEDGER_PORT=8791; node src/main.mjs --no-open --no-scheduler
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const base = (process.env.SHOOT_BASE || '').replace(/\/+$/, '');
const outDir = process.env.SHOOT_OUT || '.shots/v6';
const specs = (process.env.SHOOT_SPECS || '').split('|').filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  if (!base || !specs.length) {
    console.error('用法：设置 SHOOT_BASE / SHOOT_OUT / SHOOT_SPECS 三个环境变量');
    app.quit();
    return;
  }
  fs.mkdirSync(outDir, { recursive: true });
  // 离屏渲染：窗口不显示也能稳定出图（show:false 的隐藏窗口在点开菜单后不出新帧，会截到旧画面）
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    webPreferences: { backgroundThrottling: false, offscreen: true },
  });
  const errors = [];
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) errors.push(message);
  });
  for (const spec of specs) {
    // Electron 的 HTTP 磁盘缓存可能让改完的 CSS 仍截到旧版；每次截图前清掉。
    await win.webContents.session.clearCache();
    const eq = spec.indexOf('=');
    const name = spec.slice(0, eq);
    const tall = name.endsWith('-tall');
    const menu = name.includes('-menu');
    const hover = name.includes('-hover');
    const card = name.includes('-card');
    // 名字里的 -tall / -menu / -hover / -card 只是给脚本看的标记，不进 URL
    const urlPath = spec.slice(eq + 1).replace(/-(tall|menu|hover|card)(?=#|$)/g, '');
    // 塞一个唯一的查询参数，逼 Chromium 真正重新加载文档（只变 # 不会重载）
    const hashAt = urlPath.indexOf('#');
    const beforeHash = hashAt >= 0 ? urlPath.slice(0, hashAt) : urlPath;
    const hash = hashAt >= 0 ? urlPath.slice(hashAt) : '';
    const bust = `${beforeHash.includes('?') ? '&' : '?'}_shot=${encodeURIComponent(name)}`;
    win.setContentSize(1440, tall ? 1600 : 900);
    await win.loadURL(base + beforeHash + bust + hash);
    // 只给页面 URL 加 _shot 不会让 CSS 重新请求；开发服务器上 Electron 可能复用旧样式表。
    // 给 stylesheet 单独加时间戳，保证改完 CSS 后截图就是新版。
    await win.webContents.executeJavaScript(`(() => {
      const link = document.querySelector('link[rel="stylesheet"]');
      if (!link) return;
      const u = new URL(link.href);
      u.searchParams.set('_css', Date.now());
      link.href = u.href;
    })()`);
    // 等 /api 拉完、首屏画完；深链 ?theme= 走的是 index.html 的内联脚本，所以第一帧就是对的
    await sleep(2600);
    if (menu) {
      await win.webContents.executeJavaScript("document.querySelector('#btn-theme')?.click()");
      await sleep(500);
    }
    if (hover) {
      // 用真实鼠标事件把指针移到第一个线场按钮中心：CSS :hover 伪类只认输入事件，
      // JS 的 dispatchEvent(new PointerEvent(...)) 不会触发它。等 transition + 点阵呼吸稳定。
      const pos = await win.webContents.executeJavaScript(`(() => {
        const el = document.querySelector('.qf-host.btn.primary')
          || document.querySelector('.btn.primary')
          || document.querySelector('.qf-host')
          || document.querySelector('.btn');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
      if (pos) {
        await win.webContents.sendInputEvent({ type: 'mouseMove', x: pos.x, y: pos.y });
        await sleep(800);
      } else {
        console.log('  ⚠ 没找到 .qf-host 按钮，hover 截图可能是静态的');
      }
    }
    if (card) {
      // 数据卡片不是按钮，但 hover 也要有反应：把真实指针停进去，顺带驱动
      // ui/datafx.mjs 写入 --mx / --my（clay 柔光、lines 准星、neu 光源都靠它）。
      const pos = await win.webContents.executeJavaScript(`(() => {
        const el = document.querySelector('.stat')
          || document.querySelector('.pf-card')
          || document.querySelector('.panel');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          x: Math.round(r.left + r.width * 0.32),
          y: Math.round(r.top + r.height * 0.38),
          box: [Math.round(r.width), Math.round(r.height)],
        };
      })()`);
      if (pos) {
        await win.webContents.sendInputEvent({ type: 'mouseMove', x: pos.x, y: pos.y });
        // 先小挪一下：真实浏览器里第一次进入卡片时会先派 pointerenter，
        // datafx 只在 pointermove 上算坐标，挪一次才保证 --mx/--my 已经写好
        await win.webContents.sendInputEvent({ type: 'mouseMove', x: pos.x + 2, y: pos.y + 2 });
        await sleep(900);
        console.log('  card', `${pos.box[0]}x${pos.box[1]}`, '@', pos.x, pos.y);
      } else {
        console.log('  ⚠ 页面上没有 .stat / .pf-card / .panel，card 截图会是静态的');
      }
    }
    // 离屏模式下先催一帧新画面，再截
    win.webContents.invalidate();
    await sleep(150);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, `${name}.png`), img.toPNG());
    console.log('shot', name, `${img.getSize().width}x${img.getSize().height}`);
  }
  if (errors.length) console.log('console errors:\n' + errors.join('\n'));
  app.quit();
});
