import { describe, expect, it } from "vitest";
import { remoteBaseName, remoteBreadcrumbs, remoteJoin, remoteParent } from "./remote-path";

describe("remotePath（POSIX）", () => {
  it("上一级：普通目录、根下一级、根", () => {
    expect(remoteParent("/home/deploy/")).toBe("/home");
    expect(remoteParent("/home")).toBe("/");
    expect(remoteParent("/")).toBeNull();
  });
  it("面包屑每段 path 都可点回该目录", () => {
    expect(remoteBreadcrumbs("/home/deploy")).toEqual([
      { label: "/", path: "/" },
      { label: "home", path: "/home" },
      { label: "deploy", path: "/home/deploy" },
    ]);
    expect(remoteBreadcrumbs("/")).toEqual([{ label: "/", path: "/" }]);
  });
  it("远程 join：根、尾斜杠、相对名", () => {
    expect(remoteJoin("/", "a.txt")).toBe("/a.txt");
    expect(remoteJoin("/home/deploy/", "a.txt")).toBe("/home/deploy/a.txt");
    expect(remoteJoin("/home/deploy", "sub/a.txt")).toBe("/home/deploy/sub/a.txt");
  });
  it("目录显示名取末段，根仍是 /", () => {
    expect(remoteBaseName("/home/deploy/")).toBe("deploy");
    expect(remoteBaseName("/")).toBe("/");
  });
});
