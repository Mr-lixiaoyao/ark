// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { resolveDropUploadTarget } from "./drop-upload-target";

function mountDom() {
  document.body.innerHTML = [
    "<div class='remote-sidebar'><div class='remote-tree'><span id='remote-file'>README.md</span></div></div>",
    "<div class='term-layout'><div class='term-pane' data-active-session-id='5'><div id='ssh-term'>xterm</div></div>",
    "<div class='term-pane' data-active-session-id='9'><div id='local-term'>xterm</div></div></div>",
    "<div class='editor-area' id='other'>editor</div>",
  ].join("");
}

describe("resolveDropUploadTarget", () => {
  it("hits the remote file sidebar and returns its current root", () => {
    mountDom();
    const target = resolveDropUploadTarget(document.querySelector("#remote-file"), {
      remoteRoot: { hostId: 1, path: "/srv/app" },
      terminalCwd: () => null,
    });
    expect(target).toEqual({ kind: "remote", hostId: 1, path: "/srv/app" });
  });
  it("includes the transfer area inside the remote sidebar", () => {
    document.body.innerHTML = "<div class='remote-stack'><section class='remote-transfer-dock'></section></div>";
    expect(resolveDropUploadTarget(document.querySelector("section"), {
      remoteRoot: { hostId: 7, path: "/srv" }, terminalCwd: () => null,
    })).toEqual({ kind: "remote", hostId: 7, path: "/srv" });
  });
  it("hits a terminal pane and uses the active SSH session cwd", () => {
    mountDom();
    const target = resolveDropUploadTarget(document.querySelector("#ssh-term"), {
      remoteRoot: { hostId: 1, path: "/srv/app" },
      terminalCwd: (id) => (id === 5 ? { hostId: 2, path: "/var/log" } : null),
    });
    expect(target).toEqual({ kind: "terminal", hostId: 2, path: "/var/log", sessionId: 5 });
  });
  it("leaves local terminals, other regions and missing roots to the normal open-file drop path", () => {
    mountDom();
    expect(resolveDropUploadTarget(document.querySelector("#local-term"), {
      remoteRoot: null, terminalCwd: () => null,
    })).toBeNull();
    expect(resolveDropUploadTarget(document.querySelector("#other"), {
      remoteRoot: { hostId: 1, path: "/srv/app" }, terminalCwd: () => null,
    })).toBeNull();
    expect(resolveDropUploadTarget(document.querySelector("#remote-file"), {
      remoteRoot: null, terminalCwd: () => null,
    })).toBeNull();
    expect(resolveDropUploadTarget(null, { remoteRoot: null, terminalCwd: () => null })).toBeNull();
  });
});
