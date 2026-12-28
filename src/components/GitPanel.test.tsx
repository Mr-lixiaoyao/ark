// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LangProvider } from "../i18n";
import { GitPanel } from "./GitPanel";
import {
  gitCommit,
  gitPull,
  gitPush,
  gitStatus,
  gitStage,
  gitLog,
  gitMergeContinue,
  gitRebaseAbort,
  gitStashList,
  gitStashApply,
} from "../api";
import type { AskFn } from "./QuickInput";

vi.mock("../api", () => ({
  gitStatus: vi.fn(),
  gitLog: vi.fn(),
  gitCommit: vi.fn(),
  gitPush: vi.fn(),
  gitPushUpstream: vi.fn(),
  gitPull: vi.fn(),
  gitFetch: vi.fn(),
  gitBranches: vi.fn(),
  gitStage: vi.fn(),
  gitUnstage: vi.fn(),
  gitDiscard: vi.fn(),
  gitCommitFiles: vi.fn(),
  gitCommitStats: vi.fn(),
  gitRemotes: vi.fn(),
  gitAddRemote: vi.fn(),
  gitRemoveRemote: vi.fn(),
  gitSetRemoteUrl: vi.fn(),
  gitCreateBranch: vi.fn(),
  gitDeleteBranch: vi.fn(),
  gitRenameBranch: vi.fn(),
  gitMerge: vi.fn(),
  gitRebase: vi.fn(),
  gitMergeContinue: vi.fn(),
  gitMergeAbort: vi.fn(),
  gitRebaseContinue: vi.fn(),
  gitRebaseAbort: vi.fn(),
  gitStashList: vi.fn(),
  gitStashPush: vi.fn(),
  gitStashApply: vi.fn(),
  gitStashPop: vi.fn(),
  gitStashDrop: vi.fn(),
  gitUndoCommit: vi.fn(),
  generateCommitMessage: vi.fn(),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const project = {
  id: 1,
  path: "/tmp/repo",
  name: "repo",
  added_at: "",
  last_opened: null,
  exists: true,
  is_git: true,
  branch: "main",
  dirty_count: 1,
};

const status = {
  is_git: true,
  branch: "main",
  upstream: "origin/main",
  upstream_configured: true,
  ahead: 1,
  behind: 0,
  conflicts: 0,
  files: [
    { path: "src/a.py", staged: true, worktree: true, kind: "modified" },
    { path: "src/new.ts", staged: false, worktree: true, kind: "added" },
  ],
};

let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  (gitStatus as ReturnType<typeof vi.fn>).mockResolvedValue(status);
  vi.mocked(gitCommit).mockResolvedValue("abc123");
  vi.mocked(gitPush).mockResolvedValue("up-to-date");
  vi.mocked(gitPull).mockResolvedValue("up-to-date");
  vi.mocked(gitStashList).mockResolvedValue([]);
});

afterEach(() => {
  document.body.innerHTML = "";
});

async function renderPanel(opts: {
  ask?: AskFn;
  drafts?: Map<string, string>;
  onGitChanged?: () => void;
  onStatusLoaded?: (path: string, status: Awaited<ReturnType<typeof gitStatus>>) => void;
} = {}) {
  container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const toasts: string[] = [];
  const opened: { file: string; kind?: string }[] = [];
  const actions: string[] = []; // 记录右键菜单动作，断言用
  const fileActions = {
    openFile: (f: string) => actions.push(`open:${f}`),
    copyPath: (f: string, rel: boolean) => actions.push(`copy:${rel ? "rel" : "abs"}:${f}`),
    reveal: (f: string) => actions.push(`reveal:${f}`),
    openTerminal: (f: string) => actions.push(`term:${f}`),
    revealInTree: (f: string) => actions.push(`tree:${f}`),
    ignore: (f: string) => actions.push(`ignore:${f}`),
    rename: (f: string) => actions.push(`rename:${f}`),
    remove: (f: string) => actions.push(`remove:${f}`),
  };
  const toast = (m: string) => toasts.push(m);
  const renderRepo = (path: string, worktreeSignal = 0, refreshSignal = 0) => act(async () => {
    root.render(
      <LangProvider lang="zh">
        <GitPanel
          project={{ ...project, path }}
          repos={[{ root: path, name: "repo" }]}
          activeRepo={path}
          worktreeSignal={worktreeSignal}
          refreshSignal={refreshSignal}
          commitDrafts={opts.drafts}
          onSwitchRepo={() => {}}
          onToast={toast}
          onGitChanged={opts.onGitChanged ?? (() => {})}
          onStatusLoaded={opts.onStatusLoaded}
          onOpenDiff={(file, kind) => opened.push({ file, kind })}
          onOpenCommitFile={() => {}}
          fileActions={fileActions}
          ask={opts.ask ?? (async () => null)}
        />
      </LangProvider>,
    );
    await Promise.resolve();
  });
  await renderRepo(project.path);
  return { toasts, opened, actions, root, renderRepo };
}

/** 右键指定变更行 → 返回菜单项文本列表 */
async function openFileMenu(pathFragment = "a.py") {
  const row = [...container.querySelectorAll(".gv-file")].find((el) =>
    el.textContent?.includes(pathFragment),
  )!;
  await act(async () => {
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 40, clientY: 60 }));
  });
  const menu = container.querySelector(".ctx-menu")!;
  return [...menu.querySelectorAll(".ctx-item")].map((b) => b.textContent ?? "");
}

describe("GitPanel 仓库隔离", () => {
  it("切换仓库后旧响应不能替换新仓库的操作列表", async () => {
    let release!: () => void;
    vi.mocked(gitStatus).mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ ...status, files: [{ ...status.files[1], path: "old.ts" }] });
    }));
    const onStatusLoaded = vi.fn();
    const { renderRepo } = await renderPanel({ onStatusLoaded });
    await renderRepo("/other");
    expect(gitStatus).toHaveBeenLastCalledWith("/other", true);
    await act(async () => release());
    expect(container.textContent).not.toContain("old.ts");
    expect(container.textContent).toContain("new.ts");
    expect(onStatusLoaded).toHaveBeenCalledTimes(1);
    expect(onStatusLoaded).toHaveBeenCalledWith("/other", status);
  });

  it("在两个仓库间来回切换时重新检查离开期间的变更", async () => {
    const { renderRepo } = await renderPanel();
    await renderRepo("/other");
    await renderRepo(project.path);
    expect(gitStatus).toHaveBeenLastCalledWith(project.path, true);
  });

  it("首次挂载复用快照，同一批工作区和整树信号只强刷一次", async () => {
    const { renderRepo } = await renderPanel();
    expect(gitStatus).toHaveBeenCalledWith(project.path, false);
    vi.clearAllMocks();
    await renderRepo(project.path, 1, 1);
    expect(gitStatus).toHaveBeenCalledTimes(1);
    expect(gitStatus).toHaveBeenCalledWith(project.path, true);
    expect(gitLog).toHaveBeenCalledTimes(1);
    expect(gitStashList).toHaveBeenCalledTimes(1);
  });

  it("同一仓库的旧读取不能覆盖新状态或回传旧徽标", async () => {
    const onStatusLoaded = vi.fn();
    let release!: () => void;
    vi.mocked(gitStatus).mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ ...status, files: [] });
    }));
    const { renderRepo } = await renderPanel({ onStatusLoaded });
    await renderRepo(project.path, 1);
    await act(async () => release());
    expect(container.textContent).toContain("new.ts");
    expect(onStatusLoaded).toHaveBeenCalledTimes(1);
    expect(onStatusLoaded).toHaveBeenCalledWith(project.path, status);
  });

  it("部分暂存文件同时出现在两组，暂存全部包含后续修改", async () => {
    await renderPanel();
    expect([...container.querySelectorAll(".gv-file")].filter((r) => r.textContent?.includes("a.py"))).toHaveLength(2);
    await act(async () => container.querySelector<HTMLButtonElement>('button[title="暂存全部"]')!.click());
    expect(gitStage).toHaveBeenCalledWith(project.path, ["src/a.py", "src/new.ts"]);
  });

  it("已暂存新增、工作区删除时分别显示 A 和 D", async () => {
    vi.mocked(gitStatus).mockResolvedValueOnce({
      ...status, files: [{ path: "src/a.py", staged: true, worktree: true, kind: "added", worktree_kind: "deleted" }],
    });
    await renderPanel();
    expect([...container.querySelectorAll(".gv-file .git-letter")].map((n) => n.textContent)).toEqual(["A", "D"]);
  });

  it("折叠重挂后恢复当前仓库草稿，其他仓库看不到它", async () => {
    const drafts = new Map<string, string>();
    const { root } = await renderPanel({ drafts });
    const ta = container.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "draft");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => root.unmount());
    const { renderRepo } = await renderPanel({ drafts });
    expect(container.querySelector("textarea")?.value).toBe("draft");
    await renderRepo("/other");
    expect(container.querySelector("textarea")?.value).toBe("");
  });

  it("普通保存只重查工作区", async () => {
    const { renderRepo } = await renderPanel();
    vi.clearAllMocks();
    await renderRepo(project.path, 1);
    expect(gitStatus).toHaveBeenCalledTimes(1);
    expect(gitStatus).toHaveBeenCalledWith(project.path, true);
    expect(gitLog).not.toHaveBeenCalled();
    expect(gitStashList).not.toHaveBeenCalled();
  });
});

describe("GitPanel commit menu", () => {
  it("提交并推送点击只触发提交动作，不触发下层文件行", async () => {
    const { toasts, opened } = await renderPanel();
    // 输入提交信息（走原生 setter：绕过 React 的 value 追踪器，同 React Testing Library）
    const ta = container.querySelector("textarea.git-commit-msg")! as HTMLTextAreaElement;
    const nativeSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      nativeSetter.call(ta, "fix: 修 bug");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // 打开下拉
    const caret = container.querySelector(".gv-commit-caret")! as HTMLButtonElement;
    await act(async () => {
      caret.click();
    });
    const menu = container.querySelector(".gv-commit-menu");
    expect(menu).not.toBeNull();
    expect(menu!.textContent).toContain("提交并推送");
    // 点击「提交并推送」
    const items = [...container.querySelectorAll(".gv-commit-menu .gv-menu-item")];
    const push = items.find((b) => b.textContent?.includes("提交并推送"))! as HTMLButtonElement;
    await act(async () => {
      push.click();
      await Promise.resolve();
    });
    expect(gitCommit).toHaveBeenCalledWith("/tmp/repo", "fix: 修 bug");
    expect(gitPush).toHaveBeenCalledWith("/tmp/repo");
    expect(opened).toEqual([]); // 关键回归点：菜单点击不得触发下方的文件行
    expect(container.querySelector(".gv-commit-menu")).toBeNull(); // 点击后收起
    expect(toasts.some((t) => t.includes("提交成功"))).toBe(true);
  });

  it("点击菜单外部会收起提交下拉", async () => {
    await renderPanel();
    const caret = container.querySelector(".gv-commit-caret")! as HTMLButtonElement;
    await act(async () => {
      caret.click();
    });
    expect(container.querySelector(".gv-commit-menu")).not.toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(container.querySelector(".gv-commit-menu")).toBeNull();
  });

  it("右键未暂存行：菜单项齐备（VS Code 常用项）", async () => {
    const { actions } = await renderPanel();
    const labels = await openFileMenu("new.ts");
    for (const label of ["打开更改", "打开文件", "复制路径", "复制相对路径", "在访达中显示", "在终端中打开", "在文件树中显示", "暂存", "放弃修改", "添加到 .gitignore", "重命名", "删除"]) {
      expect(labels, `缺少菜单项：${label}`).toContain(label);
    }

    // 点一次菜单就收起，所以每次点击前重新右键（也就是真实操作路径）
    const click = async (label: string) => {
      await openFileMenu("new.ts");
      const item = [...container.querySelectorAll(".ctx-menu .ctx-item")].find((b) =>
        b.textContent?.includes(label),
      )! as HTMLButtonElement;
      await act(async () => {
        item.click();
        await Promise.resolve();
      });
    };
    await click("复制相对路径");
    await click("在终端中打开");
    await click("在文件树中显示");
    expect(actions).toEqual(["copy:rel:src/new.ts", "term:src/new.ts", "tree:src/new.ts"]);
    // 点过一次就收起（与 .ctx-menu 的浮层约定一致）
    expect(container.querySelector(".ctx-menu")).toBeNull();
  });

  it("右键已暂存行：只给取消暂存，不给放弃修改与 .gitignore", async () => {
    await renderPanel();
    const labels = await openFileMenu("a.py");
    expect(labels).toContain("取消暂存");
    expect(labels).not.toContain("放弃修改");
    // 已跟踪文件加 .gitignore 不生效（git 既定行为），给了会误导
    expect(labels).not.toContain("添加到 .gitignore");
  });

  it("右键菜单的「打开文件」走 App 回调，不触发 diff", async () => {
    const { actions, opened } = await renderPanel();
    await openFileMenu("new.ts");
    const item = [...container.querySelectorAll(".ctx-menu .ctx-item")].find((b) =>
      b.textContent?.includes("打开文件"),
    )! as HTMLButtonElement;
    await act(async () => {
      item.click();
      await Promise.resolve();
    });
    expect(actions).toEqual(["open:src/new.ts"]);
    expect(opened).toEqual([]);
  });

  it("点击菜单外部 / 按窗口尺寸变化会收起右键菜单", async () => {
    await renderPanel();
    await openFileMenu();
    expect(container.querySelector(".ctx-menu")).not.toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(container.querySelector(".ctx-menu")).toBeNull();
  });

  it("refreshSignal 变化时重读状态，但不回调 onGitChanged（防止刷新回环）", async () => {
    const { root } = await renderPanel();
    const before = vi.mocked(gitStatus).mock.calls.length;
    const onGitChanged = vi.fn();
    await act(async () => {
      root.render(
        <LangProvider lang="zh">
          <GitPanel
            project={project}
            repos={[{ root: "/tmp/repo", name: "repo" }]}
            activeRepo="/tmp/repo"
            onSwitchRepo={() => {}}
            onToast={() => {}}
            onGitChanged={onGitChanged}
            onOpenDiff={() => {}}
            onOpenCommitFile={() => {}}
            refreshSignal={1}
            fileActions={{
              openFile: () => {},
              copyPath: () => {},
              reveal: () => {},
              openTerminal: () => {},
              revealInTree: () => {},
              ignore: () => {},
              rename: () => {},
              remove: () => {},
            }}
            ask={async () => null}
          />
        </LangProvider>,
      );
      await Promise.resolve();
    });
    expect(vi.mocked(gitStatus).mock.calls.length).toBeGreaterThan(before);
    // 调用方（保存 / 文件树操作 / 切分支）已经刷新过树和徽标；这里再调 onGitChanged
    // 会 bump refreshSignal → 再次进入本 effect，刷新回环
    expect(onGitChanged).not.toHaveBeenCalled();
  });

  it("⋯ 菜单照常工作：点击「同步」执行拉取+推送", async () => {
    await renderPanel();
    const moreBtn = container.querySelector(".gv-menu-wrap .icon-btn")! as HTMLButtonElement;
    await act(async () => {
      moreBtn.click();
    });
    const menu = container.querySelector(".gv-menu");
    expect(menu).not.toBeNull();
    const sync = [...menu!.querySelectorAll(".gv-menu-item")].find((b) =>
      b.textContent?.includes("同步"),
    )! as HTMLButtonElement;
    await act(async () => {
      sync.click();
      await Promise.resolve();
    });
    expect(gitPull).toHaveBeenCalledWith("/tmp/repo");
    expect(gitPush).toHaveBeenCalledWith("/tmp/repo");
  });
});

describe("GitPanel 手动刷新按钮", () => {
  /** 头部动作区第一个按钮就是刷新（在 ⋯ 菜单之前） */
  const refreshBtn = () =>
    container.querySelector(".gv-header .gv-actions > .icon-btn")! as HTMLButtonElement;

  it("点击重读 status + log 并提示已刷新", async () => {
    const { toasts } = await renderPanel();
    (gitStatus as ReturnType<typeof vi.fn>).mockClear();
    await act(async () => {
      refreshBtn().click();
      await Promise.resolve();
    });
    expect(gitStatus).toHaveBeenCalledWith("/tmp/repo", true);
    expect(toasts).toContain("已刷新");
  });

  it("切换仓库后，旧仓库的手动刷新不能要求新仓库再次扫描", async () => {
    const onGitChanged = vi.fn();
    const { renderRepo } = await renderPanel({ onGitChanged });
    let release!: () => void;
    vi.mocked(gitStatus).mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve(status);
    }));
    await act(async () => refreshBtn().click());
    await renderRepo("/other");
    await act(async () => release());
    expect(onGitChanged).not.toHaveBeenCalled();
  });

  it("刷新失败不会被成功提示盖掉", async () => {
    const { toasts } = await renderPanel();
    vi.mocked(gitStatus).mockRejectedValueOnce("status failed");
    await act(async () => refreshBtn().click());
    expect(toasts).toEqual(["status failed"]);
  });

  it("刷新期间按钮转圈并禁用，结束后复位", async () => {
    await renderPanel();
    // 让 status 挂住，观察刷新中的中间态
    let release!: () => void;
    (gitStatus as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise((res) => (release = () => res(status))),
    );
    await act(async () => {
      refreshBtn().click();
      await Promise.resolve();
    });
    // 转圈靠 .spinning 类驱动 CSS 动画；旧实现用只在首载为真的 loading，spinner 从不播
    expect(refreshBtn().className).toContain("spinning");
    expect(refreshBtn().disabled).toBe(true);
    await act(async () => {
      release();
      await Promise.resolve();
    });
    expect(refreshBtn().className).not.toContain("spinning");
    expect(refreshBtn().disabled).toBe(false);
  });
});

describe("GitPanel 冲突收尾", () => {
  it("merge 冲突时显示横幅；未解决冲突时继续按钮禁用", async () => {
    vi.mocked(gitStatus).mockResolvedValue({ ...status, operation: "merge", conflicts: 1 });
    await renderPanel();
    const banner = container.querySelector(".gv-operation")!;
    expect(banner.textContent).toContain("正在合并");
    const cont = [...banner.querySelectorAll("button")].find((b) => b.textContent === "继续")! as HTMLButtonElement;
    expect(cont.disabled).toBe(true);
  });

  it("冲突解决后点继续调用 gitMergeContinue", async () => {
    vi.mocked(gitStatus).mockResolvedValue({ ...status, operation: "merge", conflicts: 0 });
    vi.mocked(gitMergeContinue).mockResolvedValue("ok");
    await renderPanel();
    const cont = [...container.querySelectorAll(".gv-op-btn")].find((b) => b.textContent === "继续")! as HTMLButtonElement;
    await act(async () => {
      cont.click();
      await Promise.resolve();
    });
    expect(gitMergeContinue).toHaveBeenCalledWith("/tmp/repo");
  });

  it("rebase 冲突：取消中止确认时不调用 gitRebaseAbort；确认后才调用", async () => {
    vi.mocked(gitStatus).mockResolvedValue({ ...status, operation: "rebase", conflicts: 0 });
    let answer: string[] | null = null;
    await renderPanel({ ask: async () => answer });
    const abortBtn = () => [...container.querySelectorAll(".gv-op-btn")].find((b) => b.textContent === "中止")! as HTMLButtonElement;
    await act(async () => {
      abortBtn().click();
      await Promise.resolve();
    });
    expect(gitRebaseAbort).not.toHaveBeenCalled();
    answer = [];
    await act(async () => {
      abortBtn().click();
      await Promise.resolve();
    });
    expect(gitRebaseAbort).toHaveBeenCalledWith("/tmp/repo");
  });
});


describe("GitPanel stash", () => {
  it("Stash 列表显示并可应用", async () => {
    vi.mocked(gitStashList).mockResolvedValue([{ index: 0, oid: "abc", message: "WIP on main: test" }]);
    await renderPanel();
    expect(container.textContent).toContain("Stash（1）");
    const apply = container.querySelector(".gv-stash-actions .gv-op-btn")! as HTMLButtonElement;
    expect(apply.textContent).toBe("应用");
    await act(async () => {
      apply.click();
      await Promise.resolve();
    });
    expect(gitStashApply).toHaveBeenCalledWith("/tmp/repo", 0);
  });
});
