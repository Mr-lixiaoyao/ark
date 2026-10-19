import { describe, expect, it, vi } from "vitest";
import { subscribeEvent } from "./event-subscribe";

/** 把订阅链路上的微任务全部清空 */
const flush = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

describe("subscribeEvent", () => {
  it("正常订阅时 cleanup 会解除监听", async () => {
    const unlisten = vi.fn();
    const off = subscribeEvent(() => Promise.resolve(unlisten));
    await flush();
    off();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("Promise resolve 前卸载：拿到 unlisten 当场解除，不泄漏", async () => {
    const unlisten = vi.fn();
    let resolve!: (fn: () => void) => void;
    const off = subscribeEvent(() => new Promise<() => void>((r) => (resolve = r)));
    await flush();
    // 还没 resolve 就卸载（StrictMode 双挂载 / 快速切项目都会这样）
    off();
    resolve(unlisten);
    await flush();
    expect(unlisten).toHaveBeenCalledTimes(1);
    // 卸载后再调一次不应重复解除
    off();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("register 抛错时静默，不产生未处理的 rejection", async () => {
    const off = subscribeEvent(() => Promise.reject(new Error("ipc down")));
    await flush();
    expect(() => off()).not.toThrow();
  });
});
