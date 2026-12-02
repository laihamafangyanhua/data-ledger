// 采集器注册表 + 统一接口定义
//
// 一个平台适配器必须长这样（参考 src/collect/platforms/_template.mjs）：
//
//   export default {
//     id: 'douyin',
//     name: '抖音',
//     kind: 'video',                  // video | article
//     loginUrl: 'https://...',        // 点"去登录"打开哪个页面
//     homeUrl: 'https://...',         // 采集时打开哪个页面
//     // 不传 { tab }：自己开后台页看完关掉。传 { tab }：只读那个页面，绝不另开页面
//     // （扫码登录期间必须用这种，后台开页面会把用户正在扫的码冲掉）
//     async checkLogin(browser, { tab } = {})  -> { ok: true } | { ok: false, reason }
//     async listPosts(browser)   -> [{ postId, title, url, publishedAt, ...metrics }]
//     async getFollowers(browser)-> { total, history: [] }
//   }
//
// 约定：
//   - 三个方法都可能抛 EmptyResult / ValidationError / 普通 Error
//   - 抛错的平台单独失败，不影响其他平台
//   - 不允许返回空数组来表示"没登录"，必须抛 EmptyResult 并说明 reason

const registry = new Map();

export function register(adapter) {
  if (!adapter || typeof adapter.id !== 'string' || !adapter.id) {
    throw new Error('适配器缺 id');
  }
  for (const m of ['checkLogin', 'listPosts', 'getFollowers']) {
    if (typeof adapter[m] !== 'function') {
      throw new Error(`适配器 ${adapter.id} 缺方法 ${m}`);
    }
  }
  if (registry.has(adapter.id)) {
    throw new Error(`适配器 ${adapter.id} 重复注册`);
  }
  registry.set(adapter.id, adapter);
  return adapter;
}

export const get = (id) => registry.get(id) || null;
export const all = () => [...registry.values()];
export const ids = () => [...registry.keys()];

/** 清空（测试用） */
export const _reset = () => registry.clear();
