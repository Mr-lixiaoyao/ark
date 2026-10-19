/**
 * 订阅 Tauri 事件，返回「立刻可用」的取消函数。
 *
 * 直接写 `let unlisten; void listen(...).then(fn => unlisten = fn)` 有竞态：
 * `listen()` 是异步的，组件在 Promise resolve 之前卸载时，cleanup 拿到的
 * `unlisten` 还是 undefined，于是订阅随后才建立、再也没人解除——回调连同它
 * 闭包里的 state 一起永久驻留，每次挂载再漏一个（StrictMode 双挂载会翻倍）。
 *
 * 这里用 `cancelled` 标志兜住：resolve 时若已卸载就当场解除。
 * 注意 register 可能抛同步异常（IPC 未就绪），一并吞掉——订阅失败不该
 * 让整个组件挂载失败，下次挂载会重新订阅。
 */
export function subscribeEvent(register: () => Promise<() => void>): () => void {
  let unlisten: (() => void) | null = null;
  let cancelled = false;
  void Promise.resolve()
    .then(register)
    .then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    })
    .catch(() => {
      // 订阅失败（窗口销毁中 / IPC 未就绪）静默忽略
    });
  return () => {
    cancelled = true;
    unlisten?.();
    unlisten = null;
  };
}
