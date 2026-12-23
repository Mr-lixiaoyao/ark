// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LangProvider } from "../i18n";
import { DEFAULT_SETTINGS, SettingsModal } from "./SettingsModal";

vi.mock("../api", () => ({ aiListModels: vi.fn() }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = "";
});

describe("SettingsModal focus management", () => {
  it("traps focus inside the dialog and restores the opener on close", async () => {
    const opener = document.createElement("button");
    opener.textContent = "Settings";
    document.body.appendChild(opener);
    opener.focus();

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const render = (open: boolean) => (
      <LangProvider lang="zh">
        <SettingsModal open={open} settings={DEFAULT_SETTINGS} onClose={() => {}} onChange={() => {}} />
      </LangProvider>
    );

    await act(async () => root.render(render(true)));
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]');
    const focusables = dialog?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    );
    expect(dialog).not.toBeNull();
    expect(document.activeElement).toBe(focusables?.[0]);

    const last = focusables?.[focusables.length - 1];
    last?.focus();
    dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(focusables?.[0]);

    focusables?.[0]?.focus();
    dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(last);

    await act(async () => root.render(render(false)));
    expect(document.activeElement).toBe(opener);
    await act(async () => root.unmount());
  });
});

describe("SettingsModal 主题图标开关", () => {
  it("默认开启，点击回调 themeIcon=false", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        <LangProvider lang="zh">
          <SettingsModal open settings={DEFAULT_SETTINGS} onClose={() => {}} onChange={onChange} />
        </LangProvider>,
      ),
    );
    const sw = host.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="应用图标跟随主题"]');
    expect(sw).not.toBeNull();
    expect(sw!.getAttribute("aria-checked")).toBe("true");
    await act(async () => sw!.click());
    expect(onChange).toHaveBeenCalledWith({ themeIcon: false });
    await act(async () => root.unmount());
  });
});
