// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LangProvider } from "../i18n";
import { GitPanel } from "./GitPanel";
import { gitCommit, gitPull, gitPush, gitStatus } from "../api";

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
  gitRemotes: vi.fn(),
  gitAddRemote: vi.fn(),
  gitRemoveRemote: vi.fn(),
  gitSetRemoteUrl: vi.fn(),
  gitCreateBranch: vi.fn(),
  gitDeleteBranch: vi.fn(),
  gitRenameBranch: vi.fn(),
  gitMerge: vi.fn(),
  gitRebase: vi.fn(),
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
  files: [{ path: "src/a.py", staged: true, worktree: true, kind: "modified" }],
};

let container: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  (gitStatus as ReturnType<typeof vi.fn>).mockResolvedValue(status);
  vi.mocked(gitCommit).mockResolvedValue("abc123");
  vi.mocked(gitPush).mockResolvedValue("up-to-date");
  vi.mocked(gitPull).mockResolvedValue("up-to-date");
});

afterEach(() => {
  document.body.innerHTML = "";
});

async function renderPanel() {
  container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const toasts: string[] = [];
  const opened: { file: string; kind?: string }[] = [];
  await act(async () => {
    root.render(
      <LangProvider lang="zh">
        <GitPanel
          project={project}
          repos={[{ root: "/tmp/repo", name: "repo" }]}
          activeRepo="/tmp/repo"
          onSwitchRepo={() => {}}
          onToast={(m) => toasts.push(m)}
          onGitChanged={() => {}}
          onOpenDiff={(file, kind) => opened.push({ file, kind })}
          onOpenCommitFile={() => {}}
          ask={async () => null}
        />
      </LangProvider>,
    );
    await Promise.resolve();
  });
  return { toasts, opened };
}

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
