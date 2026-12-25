// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SshHost } from "../api";
import { LangProvider } from "../i18n";
import { HostList } from "./HostList";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Props = Parameters<typeof HostList>[0];
let container: HTMLDivElement;
let root: Root;

function host(overrides: Partial<SshHost> & Pick<SshHost, "id" | "label" | "target">): SshHost {
  return {
    port: null,
    identity_file: null,
    group_name: null,
    last_used: null,
    sort_order: 0,
    created_at: "2026-12-22 00:00:00",
    ...overrides,
  };
}

const hosts = [
  host({ id: 1, label: "web-01", target: "deploy@10.0.1.7", port: 2222, group_name: "生产" }),
  host({ id: 2, label: "db-02", target: "root@10.0.1.8", group_name: "生产" }),
  host({ id: 3, label: "staging", target: "staging.internal" }),
];

beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
  localStorage.clear();
});

function render(props: Partial<Props> = {}) {
  const onConnect = vi.fn();
  const onAdd = vi.fn();
  const onImport = vi.fn();
  const onEdit = vi.fn();
  const onDelete = vi.fn();
  const onReorderHosts = vi.fn();
  const onGroupChange = vi.fn().mockResolvedValue(undefined);
  const onDuplicate = vi.fn();
  act(() => {
    root.render(
      <LangProvider lang="zh">
        <HostList
          hosts={hosts}
          folders={[]}
          onGroupChange={onGroupChange}
          onDuplicate={onDuplicate}
          loaded
          terminalCounts={{ 1: 2 }}
          onConnect={onConnect}
          onAdd={onAdd}
          onImport={onImport}
          onEdit={onEdit}
          onDelete={onDelete}
          onReorderHosts={onReorderHosts}
          {...props}
        />
      </LangProvider>,
    );
  });
  return { onConnect, onAdd, onImport, onEdit, onDelete, onReorderHosts, onGroupChange, onDuplicate };
}

function search(value: string) {
  const input = container.querySelector(".host-filter-input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("HostList 主机库", () => {
  it("分组默认折叠；未分组主机直接一级显示；展开后双击主机连接", async () => {
    const { onConnect } = render();
    expect(container.querySelectorAll(".host-row")).toHaveLength(3);
    expect(container.querySelectorAll(".host-group")).toHaveLength(1);
    expect(container.textContent).toContain("生产");
    expect(container.textContent).not.toContain("未分组");
    expect(container.querySelector(".host-group-folder svg")).not.toBeNull();
    const webRow = [...container.querySelectorAll<HTMLElement>(".host-row")].find((el) =>
      el.textContent?.includes("web-01"),
    )!;
    expect(webRow.textContent).toContain("web-01");
    expect(webRow.textContent).not.toContain("10.0.1.7");
    expect(webRow.getAttribute("title")).toContain("deploy@10.0.1.7:2222");
    expect(container.querySelector(".host-pane-title")?.textContent).toBe("SSH");
    expect(webRow.style.paddingLeft).toBe("23px");
    expect(webRow.querySelector(".host-row-icon svg")).not.toBeNull();
    expect(webRow.querySelector<HTMLElement>(".host-row-icon")?.style.color).toBe("");
    expect(container.querySelectorAll(".host-dot")).toHaveLength(1);
    expect(webRow.querySelector(".host-row-main .host-dot")).not.toBeNull();
    const webLabel = webRow.querySelector(".host-label")!;
    const webDot = webRow.querySelector(".host-dot")!;
    expect(webLabel.compareDocumentPosition(webDot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const head = container.querySelector(".host-group-head") as HTMLButtonElement;
    expect(head.getAttribute("aria-expanded")).toBe("false");
    const staging = [...container.querySelectorAll<HTMLElement>(".host-row")].find((el) =>
      el.textContent?.includes("staging"),
    )!;
    expect(staging.closest(".host-group")).toBeNull();
    expect(staging.style.paddingLeft).toBe("23px");
    expect(staging.querySelector(".host-row-icon svg")).not.toBeNull();
    expect(staging.querySelector(".host-dot")).toBeNull();

    act(() => {
      head.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("2 终端");
    const row = [...container.querySelectorAll<HTMLElement>(".host-row")].find((el) =>
      el.textContent?.includes("web-01"),
    )!;
    await act(async () => {
      row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect.mock.calls[0][0]).toMatchObject({ id: 1, label: "web-01" });
  });

  it("搜索会按 label / target / 分组过滤，并显示无匹配文案", () => {
    render();
    search("db-02");
    expect(container.querySelector(".host-group-head")?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelectorAll(".host-row")).toHaveLength(1);
    expect(container.querySelector(".host-row")!.textContent).toContain("db-02");
    search("no-such-host");
    expect(container.querySelectorAll(".host-row")).toHaveLength(0);
    expect(container.textContent).toContain("没有匹配的主机");
  });

  it("分组头默认折叠，点击后展开，再点折叠", () => {
    render();
    const head = container.querySelector(".host-group-head") as HTMLButtonElement;
    expect(head.getAttribute("aria-expanded")).toBe("false");
    act(() => {
      head.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(head.getAttribute("aria-expanded")).toBe("true");
    act(() => {
      head.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(head.getAttribute("aria-expanded")).toBe("false");
  });

  it("没有主机时给出空态与新建入口，旧主机不会因为搜索被隐藏后丢数据", () => {
    const { onAdd } = render({ hosts: [], loaded: true });
    expect(container.textContent).toContain("还没有 SSH 主机");
    const btn = container.querySelector(".hosts-empty-btn") as HTMLButtonElement;
    act(() => {
      btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("首次加载完成前显示加载文案，而不是空态", () => {
    render({ loaded: false });
    expect(container.textContent).toContain("加载中");
    expect(container.textContent).not.toContain("还没有 SSH 主机");
    expect(container.querySelectorAll(".host-row")).toHaveLength(0);
  });
});

describe("HostList 嵌套分组", () => {
  it("把 本地虚拟机>k8s 显示为父分组下的 k8s 子文件夹，父/子默认都折叠", () => {
    const nested = [
      host({ id: 11, label: "vm", target: "192.168.1.10", group_name: "本地虚拟机" }),
      host({ id: 12, label: "k8s-node", target: "192.168.1.11", group_name: "本地虚拟机>k8s" }),
    ];
    render({ hosts: nested, loaded: true });
    const heads = [...container.querySelectorAll<HTMLButtonElement>(".host-group-head")];
    expect(heads).toHaveLength(2);
    expect(heads.map((h) => h.querySelector(".host-group-name")?.textContent)).toEqual(["本地虚拟机", "k8s"]);
    expect(container.textContent).not.toContain("本地虚拟机>k8s");
    const folderSvg = heads[0].querySelector(".host-group-folder svg")!;
    expect(folderSvg.querySelector("linearGradient")).not.toBeNull();
    expect(folderSvg.querySelector("path")?.getAttribute("fill")).toMatch(/^url\(#folder-gradient-/);
    expect(heads[0].getAttribute("aria-expanded")).toBe("false");
    expect(heads[1].getAttribute("aria-expanded")).toBe("false");
    const parent = container.querySelector(".host-group")!;
    const parentHost = parent.querySelector<HTMLElement>(".host-row[data-host-group='本地虚拟机']")!;
    const childHead = parent.querySelector(".host-group .host-group-head")!;
    expect(childHead.compareDocumentPosition(parentHost) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(heads[0].querySelector(".host-group-count")?.textContent).toBe("2");
    expect(heads[1].querySelector(".host-group-count")?.textContent).toBe("1");
    act(() => heads[0].click());
    expect(heads[0].getAttribute("aria-expanded")).toBe("true");
    expect(heads[1].getAttribute("aria-expanded")).toBe("false");
    act(() => heads[1].click());
    expect(heads[1].getAttribute("aria-expanded")).toBe("true");
  });
});

describe("HostList 标题栏", () => {
  it("加号与空白右键共用新建与导入菜单，再次点击收起", () => {
    const { onAdd, onImport } = render();
    const buttons = container.querySelectorAll<HTMLButtonElement>(".host-pane-head button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute("aria-label")).toBe("新建或导入");
    expect(buttons[0].textContent).toBe("");
    expect(buttons[0].querySelector("svg")).not.toBeNull();
    act(() => buttons[0].click());
    expect(onAdd).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
    const items = () => [...container.querySelectorAll<HTMLButtonElement>(".host-blank-menu .ctx-item")];
    expect(items().map((btn) => btn.textContent)).toEqual(["新建主机", "导入"]);
    act(() => buttons[0].click());
    expect(items()).toHaveLength(0);
    act(() => buttons[0].click());
    act(() => items()[1].click());
    act(() => container.querySelector<HTMLButtonElement>(".ctx-submenu button")!.click());
    expect(onImport).toHaveBeenCalledWith("config");
    act(() => buttons[0].click());
    act(() => items()[0].click());
    expect(onAdd).toHaveBeenCalledTimes(1);
  });
});

describe("HostList 空白右键菜单", () => {
  it.each([["系统 SSH 配置…", "config"], ["WindTerm…", "windterm"]])("右键导入只调用所选来源 %s", (label, source) => {
    const { onImport } = render();
    const body = container.querySelector(".host-list-body")!;
    act(() => {
      body.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 20, clientY: 30 }));
    });
    const items = [...container.querySelectorAll<HTMLButtonElement>(".host-blank-menu .ctx-item")];
    expect(items.map((b) => b.textContent)).toEqual(["新建主机", "导入"]);
    expect(items[1].querySelector("svg.ctx-submenu-arrow")).not.toBeNull();
    act(() => items[1].click());
    const submenu = container.querySelector(".ctx-submenu")!;
    expect(onImport).not.toHaveBeenCalled();
    const button = [...submenu.querySelectorAll<HTMLButtonElement>(".ctx-item")].find((b) => b.textContent === label)!;
    act(() => button.click());
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(onImport).toHaveBeenCalledWith(source);
    expect(container.querySelector(".host-blank-menu")).toBeNull();
  });
  it("空主机库可直接打开系统 SSH 配置导入", () => {
    const { onImport } = render({ hosts: [] });
    const button = [...container.querySelectorAll<HTMLButtonElement>(".hosts-empty-btn")].find((b) => b.textContent === "导入系统 SSH 配置")!;
    act(() => button.click());
    expect(onImport).toHaveBeenCalledWith("config");
  });
  it("在主机行上右键不会弹出空白菜单", () => {
    render();
    const row = container.querySelector(".host-row")!;
    act(() => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 20, clientY: 30 }));
    });
    expect(container.querySelector(".host-blank-menu")).toBeNull();
  });
});

function dragTo(source: Element, target: Element, after = true) {
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20,
    toJSON: () => ({}),
  } as DOMRect);
  Object.defineProperty(document, "elementFromPoint", { configurable: true, writable: true, value: vi.fn(() => target) });
  act(() => {
    source.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
  });
  act(() => {
    window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 20, clientY: after ? 15 : 5 }));
  });
  act(() => {
    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 20, clientY: after ? 15 : 5 }));
  });
}

describe("HostList 拖动排序", () => {
  it("删除最后一个分组主机后会清掉 localStorage 里失效的分组顺序", () => {
    localStorage.setItem("ark.ssh.groupOrder.v1", JSON.stringify(["Alpha", "Beta"]));
    render({ hosts: [host({ id: 51, label: "b", target: "b", group_name: "Beta" })] });
    expect(JSON.parse(localStorage.getItem("ark.ssh.groupOrder.v1")!)).toEqual(["Beta"]);
    render({ hosts: [host({ id: 52, label: "solo", target: "solo" })] });
    expect(localStorage.getItem("ark.ssh.groupOrder.v1")).toBeNull();
  });

  it("同级文件夹可拖动排序，顺序写入 localStorage 并在 DOM 重排", () => {
    render({ hosts: [
      host({ id: 31, label: "a", target: "a", group_name: "Alpha" }),
      host({ id: 32, label: "b", target: "b", group_name: "Beta" }),
    ] });
    const heads = [...container.querySelectorAll<HTMLButtonElement>(".host-group-head")];
    dragTo(heads[0], heads[1], true);
    expect([...container.querySelectorAll(".host-group-name")].map((el) => el.textContent)).toEqual(["Beta", "Alpha"]);
    expect(JSON.parse(localStorage.getItem("ark.ssh.groupOrder.v1")!)).toEqual(["Beta", "Alpha"]);
  });
  it("同组主机可拖动排序并调用 onReorderHosts(ids)", () => {
    const { onReorderHosts } = render();
    const head = container.querySelector(".host-group-head") as HTMLButtonElement;
    act(() => head.click());
    const rows = [...container.querySelectorAll<HTMLElement>(".host-row")].filter((row) => row.dataset.hostGroup === "生产");
    expect(rows.map((row) => row.dataset.hostId)).toEqual(["1", "2"]);
    dragTo(rows[0], rows[1], true);
    expect(onReorderHosts).toHaveBeenCalledWith([2, 1]);
  });
  it("主机拖动只接受同一组的目标，不会跨组排序", () => {
    const { onReorderHosts } = render({ hosts: [
      host({ id: 41, label: "a", target: "a", group_name: "Alpha" }),
      host({ id: 42, label: "b", target: "b", group_name: "Beta" }),
    ] });
    const rows = [...container.querySelectorAll<HTMLElement>(".host-row")];
    dragTo(rows[0], rows[1], true);
    expect(onReorderHosts).not.toHaveBeenCalled();
  });
});

describe("SSH 分组管理", () => {
  function openMenu(selector: string) {
    const target = container.querySelector(selector)!;
    act(() => { target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 48, clientY: 200 })); });
    return [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  }

  function menu(selector: string, label: string) {
    const btn = openMenu(selector).find((b) => b.textContent === label)!;
    act(() => btn.click());
  }

  function inputName(value: string) {
    const input = document.querySelector<HTMLInputElement>(".group-modal input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  const submit = () => act(async () => document.querySelector<HTMLButtonElement>('.group-modal [type="submit"]')!.click());

  it("常用操作在前，展开或折叠不改变分组菜单，删除始终在最后", () => {
    render();
    const labels = (selector: string) => openMenu(selector).map((item) => item.textContent);
    const expected = ["新建主机", "重命名", "移动到…", "复制分组", "导入", "删除分组"];
    expect(labels(".host-group-head")).toEqual(expected);
    act(() => container.querySelector<HTMLButtonElement>(".host-group-head")!.click());
    expect(labels(".host-group-head")).toEqual(expected);
    expect(labels(".host-row")).toEqual(["连接", "编辑主机", "移动到…", "复制主机", "删除主机"]);
  });

  it("空分组也能显示，在选中目录新建主机和导入", () => {
    const { onAdd, onImport } = render({ hosts: [], folders: ["开发"] });
    expect(container.querySelector(".host-group-count")?.textContent).toBe("0");
    menu(".host-group-head", "新建主机");
    expect(onAdd).toHaveBeenCalledWith("开发");
    menu(".host-group-head", "导入");
    act(() => container.querySelector<HTMLButtonElement>(".ctx-submenu button")!.click());
    expect(onImport).toHaveBeenCalledWith("config", "开发");
  });

  it("移动只选上级分组，排除自身和后代，保留原名", async () => {
    const { onGroupChange } = render({ folders: ["预发", "生产>内网"] });
    menu('[data-group-key="生产"]', "移动到…");
    expect(document.querySelector(".group-modal input")).toBeNull();
    expect(document.querySelector<HTMLButtonElement>('.group-modal [type="submit"]')!.disabled).toBe(true);
    act(() => document.querySelector<HTMLButtonElement>(".group-modal .select-btn")!.click());
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map(el => el.textContent)).toEqual(["顶层", "预发"]);
    act(() => options[1].click());
    await submit();
    expect(onGroupChange).toHaveBeenCalledWith({ kind: "move", source: "生产", target: "预发>生产" });
  });

  it("移动到同名分组时保留弹窗，换到顶层仍使用原名", async () => {
    const { onGroupChange } = render({ folders: ["生产", "生产>内网", "预发", "预发>内网"] });
    menu('[data-group-key="生产>内网"]', "移动到…");
    const choose = (label: string) => {
      act(() => document.querySelector<HTMLButtonElement>(".group-modal .select-btn")!.click());
      const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
      act(() => options.find((option) => option.textContent === label)!.click());
    };
    choose("预发");
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("同名");
    expect(onGroupChange).not.toHaveBeenCalled();
    choose("顶层");
    await submit();
    expect(onGroupChange).toHaveBeenCalledWith({ kind: "move", source: "生产>内网", target: "内网" });
  });

  it("重命名只改名称，校验重复和分隔符", async () => {
    const { onGroupChange } = render({ folders: ["预发", "生产>内网"] });
    menu('[data-group-key="生产"]', "重命名");
    expect(document.querySelector(".group-modal .select-btn")).toBeNull();
    inputName("预发");
    await submit();
    expect(onGroupChange).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("同名");
    inputName("a>b");
    await submit();
    expect(onGroupChange).not.toHaveBeenCalled();
    inputName("新生产");
    await submit();
    expect(onGroupChange).toHaveBeenCalledWith({ kind: "move", source: "生产", target: "新生产" });
  });

  it("过滤状态删除前列出全部主机，取消不改动，确认整组删除", async () => {
    const { onGroupChange, onDelete } = render();
    search("web-01");
    menu(".host-group-head", "删除分组");
    expect(document.querySelector(".group-summary")?.textContent).toContain("2 台主机");
    expect(document.querySelector(".group-members")?.textContent).toContain("db-02");
    expect(document.activeElement?.textContent).toBe("取消");
    act(() => document.querySelector<HTMLButtonElement>(".host-form-actions button")!.click());
    expect(onGroupChange).not.toHaveBeenCalled();
    menu(".host-group-head", "删除分组");
    await submit();
    expect(onGroupChange).toHaveBeenCalledWith({ kind: "remove", source: "生产", ids: [1, 2], folders: ["生产"] });
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("确认范围包含折叠的子分组及空目录，冲突后保留弹窗", async () => {
    const { onGroupChange } = render({ folders: ["生产>空", "生产>内网"], hosts: [
      ...hosts, host({ id: 4, label: "web", target: "web", group_name: "生产 > 内网" }),
    ] });
    onGroupChange.mockRejectedValueOnce("groups.changed");
    menu('[data-group-key="生产"]', "删除分组");
    await submit();
    expect(onGroupChange).toHaveBeenCalledWith({ kind: "remove", source: "生产", ids: [1, 2, 4], folders: ["生产>空", "生产>内网", "生产"] });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("本次未删除");
  });

  it("主机行可复制和移动到顶层", async () => {
    const { onGroupChange, onDuplicate } = render();
    menu('[data-host-id="1"]', "复制主机");
    expect(onDuplicate).toHaveBeenCalledWith(hosts[0]);
    menu('[data-host-id="1"]', "移动到…");
    act(() => document.querySelector<HTMLButtonElement>(".group-modal .select-btn")!.click());
    act(() => document.querySelector<HTMLElement>('[role="option"]')!.click());
    await submit();
    expect(onGroupChange).toHaveBeenCalledWith({ kind: "moveHost", id: 1, target: "" });
  });
});
