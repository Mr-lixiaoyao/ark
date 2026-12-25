/**
 * 已打开标签与磁盘内容的同步判定。
 *
 * 为什么需要这套判定：标签内容只存在 App 的内存里（Monaco 是非受控编辑器，
 * 内容不回写 state），一旦文件在 Ark 之外被改写，内存里那份就过期了。
 * 曾经的实现只在「watcher 事件 + 该标签正好是活动标签」时才重读，
 * 于是后台标签开着不动就永远是旧内容——切过去、在文件树里点它都只做激活、
 * 不重读，用户看到的就是"文件内容有缓存"。现在三处都会巡检：
 * 标签被激活、watcher 报来变更、窗口回到前台（项目外的文件没有 watcher，靠这条）。
 *
 * 判定全部做成纯函数（不碰 IPC/state），便于回归测试：
 * 关键的"脏标签绝不被磁盘内容覆盖"必须有测试守着。
 */

/** 参与同步的标签状态（对应 App 的 file 标签字段） */
export interface SyncableTab {
  kind: string;
  path: string;
  /** null = 首次读取还没回来 */
  content: string | null;
  dirty: boolean;
  /** 当前 content 对应的磁盘版本戳；"" = 尚未记录 */
  diskStamp: string;
  /** 磁盘已更新但标签有未保存改动 */
  externalModified: boolean;
  /** 静默重载信号：自增后由编辑器 setValue 新内容 */
  reloadToken: number;
}

/** 磁盘版本查询结果（与 Rust 侧 FileStamp 对应） */
export interface DiskStamp {
  exists: boolean;
  stamp: string;
}

/** 磁盘读回的内容（与 Rust 侧 FileContent 对应） */
export interface DiskContent {
  binary: boolean;
  content: string;
  stamp: string;
}

export type StampDecision =
  /** 不必读：戳一致、文件已不在、或首次读取还在路上 */
  | { kind: "skip" }
  | { kind: "read" };

/**
 * 第一段判定：要不要读内容。
 * · content === null：初次加载尚未回填，别和它抢（抢先写入会被后续回填覆盖）；
 * · 文件不存在：保留现有内容（保存时后端会报错），不做任何变更；
 * · 戳一致：磁盘没变，省掉一次整文件读取。
 */
export function decideByStamp(tab: SyncableTab, stamp: DiskStamp): StampDecision {
  if (tab.content === null) return { kind: "skip" };
  if (!stamp.exists) return { kind: "skip" };
  if (stamp.stamp === tab.diskStamp) return { kind: "skip" };
  return { kind: "read" };
}

export type ContentDecision =
  /** 读到二进制内容：不覆盖文本标签（保持现状，避免把编辑器清空） */
  | { kind: "binary" }
  /** 磁盘内容与标签一致：只回填版本戳 */
  | { kind: "stamp-only"; stamp: string }
  /** 标签没有未保存改动：静默重载 */
  | { kind: "reload"; content: string; stamp: string }
  /** 标签有未保存改动：只打外部修改标记，绝不覆盖用户正在编辑的内容 */
  | { kind: "conflict" };

/**
 * 第二段判定：读回内容后怎么处理。
 * dirty 必须在读到内容之后再取（读取期间用户可能继续输入，用旧 dirty 会误覆盖），
 * 所以这里由调用方在 setState 的 updater 里用最新的 tab 调一次。
 * 冲突分支特意不带新戳：调用方若把 diskStamp 推进到磁盘当前版本，
 * 下次巡检就会因"戳一致"直接跳过，标记清掉后再也发现不了这次外部改动。
 */
export function decideByContent(tab: SyncableTab, disk: DiskContent): ContentDecision {
  if (disk.binary) return { kind: "binary" };
  if (tab.content === disk.content) return { kind: "stamp-only", stamp: disk.stamp };
  if (tab.dirty) return { kind: "conflict" };
  return { kind: "reload", content: disk.content, stamp: disk.stamp };
}

/** 变更路径里哪些是已打开的文本标签（diff 标签与二进制预览不参与） */
export function staleCandidatePaths(
  tabs: { kind: string; path: string }[],
  changedPaths: Iterable<string>,
  /** previewKind(path) 的返回值即"是预览"（非 null）；直接传进来省掉一层包装 */
  isPreview: (path: string) => unknown,
): string[] {
  const changed = new Set(changedPaths);
  const out: string[] = [];
  for (const tab of tabs) {
    if (tab.kind !== "file") continue;
    if (isPreview(tab.path)) continue;
    if (!changed.has(tab.path)) continue;
    out.push(tab.path);
  }
  return out;
}

/** 单次巡检最多重试的轮数：写入风暴（构建产物）时不能在这里无休止重读 */
const MAX_PASSES = 5;

export interface RevalidatorDeps<T extends { kind: string; path: string }, F extends SyncableTab & T> {
  /** 每次判定都重新取标签：异步等待期间标签可能已被编辑/保存/关闭 */
  getTabs: () => T[];
  /** 与 React setState 同语义：dirty 判定必须在 updater 内用最新状态做 */
  updateTabs: (updater: (tabs: T[]) => T[]) => void;
  /** 标签列表里的文件标签视图（diff 标签返回 null，巡检跳过它） */
  asFile: (tab: T) => F | null;
  readStamp: (path: string) => Promise<DiskStamp>;
  readContent: (path: string) => Promise<DiskContent>;
  isPreview: (path: string) => unknown;
  /** 可选日志：外部改动导致的静默重载/冲突留一条应用日志，便于事后排查 */
  log?: (message: string) => void;
}

export interface DiskRevalidator {
  /**
   * 巡检一个已打开的文件：未打开/预览标签/正在保存/已有巡检在跑时按规则跳过。
   * force=true 供 watcher 事件用——事件本身已经证明磁盘变了，直接重读，
   * 不再依赖版本戳精度（网络盘、秒级 mtime 的文件系统上，"同秒 + 同长度"的改写会骗过戳）。
   * 内容其实没变时判定为 stamp-only，不会 bump reloadToken，也就不会打断编辑。
   */
  revalidate(path: string, force?: boolean): Promise<void>;
  /** 保存开始：写盘同样会触发 watcher，别把写前内容当成"外部修改" */
  beginSave(path: string): void;
  endSave(path: string): void;
}

/**
 * 抽出成工厂（而不是塞在 App 里）：这段有并发（同一路径重复触发、读取期间又收到事件、
 * 读取期间用户开始编辑/保存），必须能用假 IPC 驱动竞态做回归测试。
 */
export function createDiskRevalidator<
  T extends { kind: string; path: string },
  F extends SyncableTab & T,
>(deps: RevalidatorDeps<T, F>): DiskRevalidator {
  const checking = new Set<string>();
  /**
   * 巡检在跑时又到达的请求：值 = 该请求是否带 force。
   * 不能只记「有没有排队」——force 语义是「事件已证明磁盘变了，别信 mtime 戳」，
   * 若被降级成非 force 重跑，同秒同长度的改写就会因为戳没变而被跳过。
   * 取 OR：只要有一轮是 force，这一轮就按 force 做。
   */
  const queued = new Map<string, boolean>();
  const saving = new Map<string, number>();
  // 开始保存即作废已有读取，即使返回时保存早已结束，也不能用旧内容回滚编辑器。
  const reads = new Map<string, { cancelled: boolean }>();

  const findTab = (path: string): F | null => {
    const tab = deps.getTabs().find((t) => t.kind === "file" && t.path === path);
    return tab ? deps.asFile(tab) : null;
  };

  const run = async (path: string, force: boolean): Promise<void> => {
    // 排队请求可能带 force：把它并进下一轮的判定，不能只记「有没有排队」——
    // 降级成非 force 会让「同秒同长度改写」因为戳没变而被跳过
    let needForce = force;
    try {
      for (let pass = 0; pass < MAX_PASSES; pass++) {
        if (saving.has(path)) return;
        const read = { cancelled: false };
        reads.set(path, read);
        const live = findTab(path);
        if (!live) return; // 标签已关闭
        // 首次读取还在路上：不抢跑（force 路径同样适用，否则会和回填互相覆盖）
        if (live.content === null) return;
        if (!needForce) {
          const stamp = await deps.readStamp(path);
          if (decideByStamp(live, stamp).kind === "skip") {
            // 本轮跳过，但期间排队了新事件：刚读到的戳可能是写前的，再确认一轮
            const next = queued.get(path);
            if (next === undefined) return;
            queued.delete(path);
            needForce = next;
            continue;
          }
        }
        const disk = await deps.readContent(path);
        deps.updateTabs((tabs) => read.cancelled ? tabs :
          tabs.map((t) => {
            // 判定用 updater 里的最新标签：读取期间用户可能已经编辑或保存过
            const file = deps.asFile(t);
            if (!file || file.path !== path) return t;
            const d = decideByContent(file, disk);
            if (d.kind === "stamp-only") {
              return file.diskStamp === d.stamp ? t : { ...file, diskStamp: d.stamp };
            }
            if (d.kind === "reload") {
              deps.log?.(`外部改动已重载：${path}`);
              return {
                ...file,
                content: d.content,
                diskStamp: d.stamp,
                externalModified: false,
                reloadToken: file.reloadToken + 1,
                restoredDraft: undefined,
              };
            }
            if (d.kind === "conflict") {
              // 有未保存改动：只挂标记、不覆盖用户内容，也**不推进 diskStamp**——
              // 推进了下次巡检就会因为"戳一致"跳过，标记被清掉后再也不会被发现
              if (!file.externalModified) deps.log?.(`外部改动与未保存内容冲突：${path}`);
              return file.externalModified ? t : { ...file, externalModified: true };
            }
            return t; // 变成二进制文件：保持现状，不把文本编辑器清空
          }),
        );
        const next = queued.get(path);
        if (next === undefined) return;
        queued.delete(path);
        needForce = next;
      }
    } finally {
      reads.delete(path);
      // 轮数耗尽、标签关闭、首次读在路上、读盘抛错——所有提前退出的路径都要清掉
      // 排队标记。留着它会让下一次巡检无故走强读（每次整文件重读），而事件本身
      // 已经过期：内容早已不在这个路径上（或下一次事件/聚焦会重新触发）。
      queued.delete(path);
    }
  };

  return {
    async revalidate(path: string, force = false) {
      if (deps.isPreview(path)) return;
      if (saving.has(path)) return;
      if (checking.has(path)) {
        // 已有巡检在跑：排队再跑一轮，别把读到一半的版本当最新。
        // force 取 OR：只要其中一次来自 watcher 事件，这一轮就必须强读
        queued.set(path, force || (queued.get(path) ?? false));
        return;
      }
      checking.add(path);
      try {
        await run(path, force);
      } catch {
        /* 文件已被删除或读不了：保持现状，保存时会报错 */
      } finally {
        checking.delete(path);
      }
    },
    beginSave(path: string) {
      const read = reads.get(path);
      if (read) read.cancelled = true;
      saving.set(path, (saving.get(path) ?? 0) + 1);
    },
    endSave(path: string) {
      const remaining = (saving.get(path) ?? 0) - 1;
      if (remaining > 0) saving.set(path, remaining);
      else saving.delete(path);
    },
  };
}
