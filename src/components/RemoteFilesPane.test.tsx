// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sftpHome, sftpList, sshWaitOnline, type SftpEntry, type SshHost } from "../api";
import { LangProvider } from "../i18n";
import { RemoteFilesPane } from "./RemoteFilesPane";

vi.mock("../api", () => ({
  sftpHome: vi.fn(),
  sftpList: vi.fn(),
  sshWaitOnline: vi.fn(),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host: SshHost = {
  id: 1,
  label: "web-01",
  target: "deploy@10.0.1.7",
  port: null,
  identity_file: null,
  group_name: null,
  last_used: null,
  sort_order: 0,
  created_at: "2026-12-22 00:00:00",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(sftpHome).mockReset();
  vi.mocked(sftpList).mockReset();
  vi.mocked(sshWaitOnline).mockReset();
  vi.mocked(sshWaitOnline).mockResolvedValue(undefined);
  vi.mocked(sftpHome).mockResolvedValue("/home/deploy");
  vi.mocked(sftpList).mockImplementation(async (_hostId, path) => {
    if (path === "/home/deploy") {
      return [
        { name: "src", path: "/home/deploy/src", kind: "dir", size: 4096, mtime: null },
        { name: "README.md", path: "/home/deploy/README.md", kind: "file", size: 42, mtime: null },
      ];
    }
    if (path === "/home/deploy/src") {
      return [{ name: "main.rs", path: "/home/deploy/src/main.rs", kind: "file", size: 10, mtime: null }];
    }
    return [];
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function flush() {
  for (let i = 0; i < 12; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

type PaneProps = Parameters<typeof RemoteFilesPane>[0];

async function mount(overrides: Partial<PaneProps> = {}) {
  const props: PaneProps = {
    host,
    width: 280,
    sidebarWidth: 300,
    onWidthChange: vi.fn(),
    onManageHosts: vi.fn(),
    onHide: vi.fn(),
    refreshSignal: 0,
    onOpenRemote: vi.fn(),
    onDownload: vi.fn(),
    onUpload: vi.fn(),
    onNewFile: vi.fn(),
    onNewFolder: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    onSendCd: vi.fn(),
    onSyncFromTerminal: vi.fn(),
    syncRequest: null,
  };
  await act(async () => {
    root.render(
      <LangProvider lang="zh">
        <RemoteFilesPane {...props} {...overrides} />
      </LangProvider>,
    );
  });
  await flush();
  return { ...props, ...overrides };
}

function rowNamed(name: string): HTMLElement {
  const row = [...container.querySelectorAll<HTMLElement>(".remote-row")].find((el) =>
    el.textContent?.includes(name),
  );
  if (!row) throw new Error(`row ${name} not found`);
  return row;
}

describe("RemoteFilesPane SFTP 树", () => {
  it("连接后从 remote home 读根目录并渲染目录/文件", async () => {
    await mount();
    expect(container.querySelector<HTMLElement>(".remote-resizer")?.dataset.resize).toBe("x");
    expect(vi.mocked(sftpHome)).toHaveBeenCalledWith(1);
    expect(vi.mocked(sftpList)).toHaveBeenCalledWith(1, "/home/deploy");
    expect(container.querySelectorAll(".remote-row")).toHaveLength(2);
    expect(container.textContent).toContain("src");
    expect(container.textContent).toContain("README.md");
    expect(container.querySelector(".remote-crumbs")?.textContent).toBe("/home/deploy");
    expect(container.querySelectorAll(".remote-tree")).toHaveLength(1);
    expect(rowNamed("src").querySelector(".remote-kind.dir linearGradient")).not.toBeNull();
  });

  it("主机行只读显示当前会话主机名，不再有下拉切换或管理主机入口", async () => {
    await mount();
    expect(container.querySelector(".remote-host-name")?.textContent).toBe("web-01");
    expect(container.querySelector(".remote-host-select")).toBeNull();
    expect(container.querySelector(".remote-host-row")?.textContent).not.toContain("管理主机");
  });

  it("初始加载等待 sshWaitOnline，不再直接轮询 sftpHome", async () => {
    let resolveOnline!: () => void;
    vi.mocked(sshWaitOnline).mockImplementation(() => new Promise<void>((resolve) => {
      resolveOnline = resolve;
    }));
    await mount();
    expect(vi.mocked(sshWaitOnline)).toHaveBeenCalledWith(1);
    expect(vi.mocked(sftpHome)).not.toHaveBeenCalled();
    await act(async () => {
      resolveOnline();
      await Promise.resolve();
    });
    await flush();
    expect(vi.mocked(sftpHome)).toHaveBeenCalledWith(1);
    expect(container.querySelector(".remote-crumbs")?.textContent).toBe("/home/deploy");
  });

  it("sshWaitOnline 失败时直接显示错误，不再重试 sftpHome", async () => {
    vi.mocked(sshWaitOnline).mockRejectedValue(new Error("SSH 会话已结束"));
    await mount();
    await flush();
    expect(vi.mocked(sftpHome)).not.toHaveBeenCalled();
    expect(container.textContent).toContain("SSH 会话已结束");
  });

  it("目录单击只选中，双击才展开；折叠后不再渲染子项，重新展开用缓存不重复请求", async () => {
    await mount();
    const before = vi.mocked(sftpList).mock.calls.length;
    const dirButton = () => rowNamed("src").querySelector(".remote-row-button") as HTMLButtonElement;
    await act(async () => {
      dirButton().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    expect(vi.mocked(sftpList).mock.calls.length).toBe(before);
    expect(container.textContent).not.toContain("main.rs");
    expect(rowNamed("src").classList.contains("selected")).toBe(true);
    expect(rowNamed("src").getAttribute("aria-selected")).toBe("true");

    await act(async () => {
      dirButton().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await flush();
    expect(vi.mocked(sftpList).mock.calls.slice(before)).toEqual([[1, "/home/deploy/src"]]);
    expect(container.textContent).toContain("main.rs");

    await act(async () => {
      dirButton().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(container.textContent).not.toContain("main.rs");
    const countAfterCollapse = vi.mocked(sftpList).mock.calls.length;
    await act(async () => {
      dirButton().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await flush();
    expect(container.textContent).toContain("main.rs");
    expect(vi.mocked(sftpList).mock.calls.length).toBe(countAfterCollapse);
  });

  it("没有已连接主机时展示空态与去主机列表按钮", async () => {
    const props = {
      host: null,
      width: 280,
      sidebarWidth: 300,
      onWidthChange: vi.fn(),
      onManageHosts: vi.fn(),
      onHide: vi.fn(),
      refreshSignal: 0,
      onOpenRemote: vi.fn(),
      onDownload: vi.fn(),
      onUpload: vi.fn(),
      onNewFile: vi.fn(),
      onNewFolder: vi.fn(),
      onRename: vi.fn(),
      onDelete: vi.fn(),
      onSendCd: vi.fn(),
      onSyncFromTerminal: vi.fn(),
      syncRequest: null,
    };
    await act(async () => {
      root.render(
        <LangProvider lang="zh">
          <RemoteFilesPane {...props} />
        </LangProvider>,
      );
    });
    expect(container.textContent).toContain("当前没有活跃的 SSH 会话");
    await act(async () => {
      (container.querySelector(".remote-empty-btn") as HTMLButtonElement).dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(props.onManageHosts).toHaveBeenCalledTimes(1);
  });
});

describe("RemoteFilesPane 右键菜单与同步", () => {
  it("文件单击只选中，双击打开远程编辑；右键菜单的下载调用 onDownload", async () => {
    const props = await mount();
    const row = rowNamed("README.md");
    const button = row.querySelector(".remote-row-button") as HTMLButtonElement;
    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(props.onOpenRemote).not.toHaveBeenCalled();
    expect(row.classList.contains("selected")).toBe(true);
    await act(async () => {
      button.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(props.onOpenRemote).toHaveBeenCalledWith(host, "/home/deploy/README.md");
    await act(async () => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 20, clientY: 30 }));
    });
    const menu = container.querySelector(".remote-menu");
    expect(menu).not.toBeNull();
    const download = [...container.querySelectorAll<HTMLButtonElement>(".remote-menu .ctx-item")].find((b) =>
      b.textContent?.includes("下载"),
    )!;
    await act(async () => {
      download.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(props.onDownload).toHaveBeenCalledWith(host, "/home/deploy/README.md");
  });

  it("终端目录同步请求会切换右侧根目录；手动同步按钮触发回调", async () => {
    const props = await mount({ syncRequest: { hostId: 1, path: "/tmp", n: 1 } });
    await flush();
    expect(vi.mocked(sftpList)).toHaveBeenCalledWith(1, "/tmp");
    expect(container.querySelector(".remote-crumbs")?.textContent).toContain("tmp");
    const syncBtn = container.querySelector<HTMLButtonElement>(".remote-path-row [aria-label=\"同步终端当前目录\"]");
    expect(syncBtn).not.toBeNull();
    await act(async () => {
      syncBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(props.onSyncFromTerminal).toHaveBeenCalledWith(1);
  });

  it("同步请求只消费一次：手动点面包屑后不会被终端 cwd 拉回", async () => {
    await mount({ syncRequest: { hostId: 1, path: "/home/deploy", n: 1 } });
    expect(container.querySelector(".remote-crumbs")?.textContent).toBe("/home/deploy");
    const rootCrumb = container.querySelector<HTMLButtonElement>(".remote-crumb");
    expect(rootCrumb).not.toBeNull();
    await act(async () => {
      rootCrumb!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    expect(container.querySelector(".remote-crumbs")?.textContent).toBe("/");
  });

  it("写操作刷新信号会丢弃子目录缓存，重新展开时重读", async () => {
    const props = await mount();
    const expandSrc = async () => {
      const button = rowNamed("src").querySelector(".remote-row-button") as HTMLButtonElement;
      await act(async () => {
        button.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      await flush();
    };
    await expandSrc();
    expect(vi.mocked(sftpList).mock.calls.filter(([, p]) => p === "/home/deploy/src")).toHaveLength(1);
    expect(container.textContent).toContain("main.rs");
    vi.mocked(sftpList).mockClear();
    await act(async () => {
      root.render(
        <LangProvider lang="zh">
          <RemoteFilesPane {...props} refreshSignal={1} />
        </LangProvider>,
      );
    });
    await flush();
    expect(container.textContent).not.toContain("main.rs");
    await expandSrc();
    expect(vi.mocked(sftpList)).toHaveBeenCalledWith(1, "/home/deploy/src");
    expect(container.textContent).toContain("main.rs");
  });
});

describe("RemoteFilesPane 右侧上下拆分", () => {
  it("transferPane 渲染在 remote-stack 内、remote-sidebar 下方", async () => {
    await mount({ transferPane: <div data-testid="transfer-slot" /> });
    const stack = container.querySelector(".remote-stack")!;
    const sidebar = stack.querySelector(".remote-sidebar")!;
    const slot = stack.querySelector("[data-testid='transfer-slot']")!;
    expect(sidebar).not.toBeNull();
    expect(slot).not.toBeNull();
    expect(sidebar.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("RemoteFilesPane 会话切换性能", () => {
  it("切到另一台主机的会话时直接读目标 cwd，不先读 home，也不重复导航", async () => {
    const host2: SshHost = { ...host, id: 2, label: "db-02" };
    const props = await mount();
    vi.mocked(sftpList).mockClear();
    vi.mocked(sftpHome).mockClear();
    vi.mocked(sftpHome).mockResolvedValue("/home/db");
    vi.mocked(sftpList).mockImplementation(async (hostId, path) => {
      if (hostId === 2 && path === "/srv/app") {
        return [{ name: "app.js", path: "/srv/app/app.js", kind: "file", size: 1, mtime: null }];
      }
      return [];
    });
    await act(async () => {
      root.render(
        <LangProvider lang="zh">
          <RemoteFilesPane {...props} host={host2} syncRequest={{ hostId: 2, path: "/srv/app", n: 1 }} />
        </LangProvider>,
      );
    });
    await flush();
    expect(vi.mocked(sftpList)).toHaveBeenCalledWith(2, "/srv/app");
    expect(vi.mocked(sftpList)).not.toHaveBeenCalledWith(2, "/home/db");
    expect(vi.mocked(sftpList).mock.calls.filter(([h, p]) => h === 2 && p === "/srv/app")).toHaveLength(1);
    expect(container.querySelector(".remote-crumbs")?.textContent).toContain("app");
  });

  it("同主机切回看过的会话 cwd 时先用缓存显示，不等新的 sftpList 返回", async () => {
    const props = await mount();
    await act(async () => {
      root.render(
        <LangProvider lang="zh">
          <RemoteFilesPane {...props} syncRequest={{ hostId: 1, path: "/home/deploy/src", n: 1 }} />
        </LangProvider>,
      );
    });
    await flush();
    expect(container.querySelector(".remote-crumbs")?.textContent).toContain("src");

    let resolvePending!: (entries: SftpEntry[]) => void;
    vi.mocked(sftpList).mockImplementation((_hostId, path) => {
      if (path === "/home/deploy") {
        return new Promise<SftpEntry[]>((resolve) => { resolvePending = resolve; });
      }
      return Promise.resolve([]);
    });
    await act(async () => {
      root.render(
        <LangProvider lang="zh">
          <RemoteFilesPane {...props} syncRequest={{ hostId: 1, path: "/home/deploy", n: 2 }} />
        </LangProvider>,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.querySelector(".remote-crumbs")?.textContent).toContain("deploy");
    expect(container.querySelector(".remote-crumbs")?.textContent).not.toContain("src");
    await act(async () => { resolvePending([]); await Promise.resolve(); });
    await flush();
  });
});
