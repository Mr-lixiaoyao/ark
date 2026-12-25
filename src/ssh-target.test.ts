import { describe, expect, it } from "vitest";
import { DEFAULT_SSH_USER, joinSshTarget, splitSshTarget } from "./ssh-target";

describe("ssh target username/host split", () => {
  it("defaults only new hosts to root and preserves aliases when editing", () => {
    expect(splitSshTarget("root@10.20.200.14")).toEqual({ user: "root", host: "10.20.200.14" });
    expect(splitSshTarget("deploy@web-01.example")).toEqual({ user: "deploy", host: "web-01.example" });
    expect(splitSshTarget("")).toEqual({ user: "root", host: "" });
    const alias = splitSshTarget("production");
    expect(joinSshTarget(alias.user, alias.host)).toBe("production");
    expect(DEFAULT_SSH_USER).toBe("root");
  });
  it("joins back and allows an empty user to fall back to ssh config", () => {
    expect(joinSshTarget("root", "10.20.200.14")).toBe("root@10.20.200.14");
    expect(joinSshTarget("deploy", "10.0.1.7")).toBe("deploy@10.0.1.7");
    expect(joinSshTarget("", "alias")).toBe("alias");
  });
});
