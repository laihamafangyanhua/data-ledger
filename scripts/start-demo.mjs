// 用演示数据启动（不碰真实库）
//
// 为什么单独写一个脚本：设置环境变量在不同 shell 里写法不一样
// （Windows 是 set，POSIX 是 export），写进 npm script 就必然只在一个平台能用。
// 这里在 Node 里设好再 import，两个平台都能跑。
//
// 用法：npm run start:demo
// 先造数据：node scripts/seed-demo.mjs

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 必须在 import main 之前设置：src/db/index.mjs 在模块加载时就会读它并建连接
process.env.LEDGER_DB = path.join(ROOT, 'data', 'demo.db');

// 演示模式不跑定时采集：demo.db 里是假数据，去平台采真数据再写进来会串味
if (!process.argv.includes('--no-scheduler')) process.argv.push('--no-scheduler');

await import('../src/main.mjs');
