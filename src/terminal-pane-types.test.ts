import { describe, expect, it } from "vitest";
import { activeSshHostId, sessionLabel, type SessionInfo } from "./terminal-pane-types";

describe("sessionLabel", () => {
  it("本地会话仍显示目录名，SSH 会话显示主机 label", () => {
    const local: SessionInfo = { id: 1, dir: "/Users/me/repo" };
    const ssh: SessionInfo = { id: 2, dir: "web-01", kind: "ssh", hostId: 3, label: "web-01" };
    expect(sessionLabel(local)).toBe("repo");
    expect(sessionLabel(ssh)).toBe("web-01");
  });
});

describe("activeSshHostId", () => {
  it("only returns a host for the active, connected SSH session", () => {
    const sessions: SessionInfo[] = [
      { id: 1, dir: "/tmp" },
      { id: 2, dir: "web-01", kind: "ssh", hostId: 3, label: "web-01" },
      { id: 3, dir: "db-02", kind: "ssh", hostId: 4, label: "db-02", disconnected: true },
    ];
    expect(activeSshHostId(sessions, 2)).toBe(3);
    expect(activeSshHostId(sessions, 1)).toBeNull();
    expect(activeSshHostId(sessions, 3)).toBeNull();
    expect(activeSshHostId(sessions, null)).toBeNull();
  });
});
