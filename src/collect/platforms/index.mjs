// 平台适配器注册入口
//
// 接新平台只需三步：
//   1. 复制 _template.mjs 成 xxx.mjs
//   2. 实现 checkLogin / listPosts / getFollowers
//   3. 在这个文件的 ADAPTERS 数组里加进去
//
// 三个平台都已实现，但**是否启用由配置决定**（config/default.json 的 collect.platforms）。
// 不在这里硬编码开关，是为了让用户能单独调试某一个平台而不用改代码。

import { register, all as registered, ids as registeredIds } from '../registry.mjs';
import { ensurePlatforms } from '../../db/index.mjs';

import douyin from './douyin.mjs';
import wechat from './wechat.mjs';
import xhs from './xhs.mjs';
import channels from './channels.mjs';

/** 所有已实现的适配器。加新平台在这里加一行 */
export const ADAPTERS = [douyin, wechat, xhs, channels];

/**
 * 注册所有已实现的平台，并确保它们都在 platforms 表里。
 *
 * 第二步很容易被漏掉：只注册到内存的话，界面上"采集状态"会少平台
 * （只有采集跑过一次才会由 ensurePlatforms 补进库）。
 * 表现是"我明明实现了视频号，界面里却没有"，很难查。
 *
 * 可重复调用（registry 会拦住重复注册，建表用 ON CONFLICT DO NOTHING）。
 * @returns {string[]} 已注册的平台 id
 */
export function registerAll() {
  for (const a of ADAPTERS) {
    try {
      register(a);
    } catch (e) {
      // 重复注册不算错（服务热重载时会遇到），其他错要往上抛
      if (!/重复注册/.test(e.message)) throw e;
    }
  }
  const list = registeredIds();
  ensurePlatforms(list);
  return list;
}

export { registered };
