// 采集互斥锁：手动采集（server.mjs）和定时采集（scheduler.mjs）共用一把。
//
// 为什么需要：两边原来各查各的 running 标志，定时+手动可以同时跑两个 collectAll，
// 各自的 finally 里 shutdownBrowser 会把对方正在用的 Chrome 关掉。
// 锁放在独立模块里，两边都 import 同一份实例，谁先拿到谁跑。

let holder = null;

/** 尝试拿锁。owner 用来标识谁拿着（'manual' / 'scheduler'），释放时校验。 */
export function acquireCollectLock(owner) {
  if (holder) return { ok: false, holder };
  holder = owner;
  return { ok: true };
}

export function releaseCollectLock(owner) {
  if (holder === owner) holder = null;
}

export function collectLockHolder() {
  return holder;
}

/** 测试用 */
export function _resetLock() {
  holder = null;
}