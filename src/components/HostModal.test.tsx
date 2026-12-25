// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { open } from "@tauri-apps/plugin-dialog";
import type { SshHost } from "../api";
import { LangProvider } from "../i18n";
import { HostModal } from "./HostModal";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(host: SshHost | null = null) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  act(() => root.render(
    <LangProvider lang="zh">
      <HostModal host={host} groups={["开发", "测试"]} onSave={onSave} onClose={onClose} />
    </LangProvider>,
  ));
  const input = (name: string) => container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  const submit = () => act(async () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  return { onSave, onClose, input, submit };
}

describe("SSH 主机表单", () => {
  it("校验失败时保留输入并聚焦错误字段，保存失败可以重试", async () => {
    const { onSave, onClose, input, submit } = render();
    expect(document.activeElement).toBe(input("label"));
    expect(input("user").value).toBe("root");
    await submit();
    expect(input("label").getAttribute("aria-invalid")).toBe("true");
    input("label").value = " Web ";
    input("hostname").value = "example.org";
    input("port").value = "65536";
    await submit();
    expect(document.activeElement).toBe(input("port"));
    expect(input("label").value).toBe(" Web ");
    expect(onSave).not.toHaveBeenCalled();
    input("port").value = "2222";
    input("group").value = "新分组";
    onSave.mockRejectedValueOnce("写入失败");
    await submit();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("写入失败");
    expect(onClose).not.toHaveBeenCalled();
    await submit();
    expect(onSave).toHaveBeenLastCalledWith({
      id: null, label: "Web", target: "root@example.org", port: 2222, group_name: "新分组", identity_file: null,
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("编辑别名时保留 SSH 配置中的用户和端口，文件选择取消时保留原路径", async () => {
    const { input, submit, onSave } = render({
      id: 42, label: "Web", target: "server", port: null, group_name: "测试",
      identity_file: "~/.ssh/old", sort_order: 1, created_at: "", last_used: null,
    });
    expect(input("user").value).toBe("");
    const choose = container.querySelector<HTMLButtonElement>(".host-identity button")!;
    vi.mocked(open).mockResolvedValueOnce(null).mockResolvedValueOnce("/tmp/example-key");
    await act(async () => choose.click());
    expect(input("identity").value).toBe("~/.ssh/old");
    await act(async () => choose.click());
    await submit();
    expect(onSave).toHaveBeenCalledWith({
      id: 42, label: "Web", target: "server", port: null, identity_file: "/tmp/example-key", group_name: "测试",
    });
  });

  it("分组可用键盘选择，Escape 先关闭选项，输入法确认不提交", () => {
    const { input, onClose, onSave } = render();
    const group = input("group");
    const key = (key: string, isComposing = false) => act(() => {
      group.dispatchEvent(new KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true }));
    });
    act(() => group.focus());
    key("Escape");
    expect(onClose).not.toHaveBeenCalled();
    key("ArrowDown");
    key("Enter", true);
    expect(group.value).toBe("");
    key("Enter");
    expect(group.value).toBe("开发");
    expect(onSave).not.toHaveBeenCalled();
    key("Escape");
    expect(onClose).toHaveBeenCalledOnce();
  });
});
