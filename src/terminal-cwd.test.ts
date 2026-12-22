import { describe, expect, it } from "vitest";
import {
  createCwdOscParser,
  createShellInputTracker,
  extractCdArg,
  extractCdFromTerminalLine,
  parseOscCwd,
  remoteCdCommand,
  remoteEmitCwdCommand,
  resolveCdPath,
  shellSingleQuote,
} from "./terminal-cwd";

describe("terminal cwd OSC parser", () => {
  it("parses OSC 7 file URL and percent-decodes", () => {
    expect(parseOscCwd("7;file://web-01/home/deploy")).toBe("/home/deploy");
    expect(parseOscCwd("7;file://web-01/home/a%20b")).toBe("/home/a b");
  });
  it("handles OSC 9;9 and ignores titles/other OSC", () => {
    expect(parseOscCwd("9;9;/var/log")).toBe("/var/log");
    expect(parseOscCwd("0;window title")).toBeNull();
    expect(parseOscCwd("7;https://example.com/x")).toBeNull();
  });
  it("stitches an OSC split across output chunks and finds others after it", () => {
    const p = createCwdOscParser();
    expect(p.feed("hello \x1b]7;file://h/home/de")).toEqual([]);
    expect(p.feed("ploy\x07 tail \x1b]7;file://h/tmp\x1b\\")).toEqual(["/home/deploy", "/tmp"]);
  });
  it("does not buffer ordinary echoed text indefinitely", () => {
    const p = createCwdOscParser();
    expect(p.feed("plain output without escapes".repeat(300))).toEqual([]);
    expect(p.feed("\x1b]7;file://h/ok\x07")).toEqual(["/ok"]);
  });
  it("shell-quotes paths for cd, keeping apostrophes intact", () => {
    expect(shellSingleQuote("/tmp/it's")).toBe("'/tmp/it'\\''s'");
    expect(remoteCdCommand("/home/a b")).toBe("cd -- '/home/a b'\n");
    const emit = remoteEmitCwdCommand();
    expect(emit).toContain("printf");
    expect(emit).toContain("$PWD");
    expect(emit).toContain("]7;file://");
  });
});

describe("automatic cd tracking fallback", () => {
  it("recognizes pure cd lines, quoted paths and --, rejects compounds/expansions", () => {
    expect(extractCdArg("cd /tmp")).toBe("/tmp");
    expect(extractCdArg("  cd -- '/a b'  ")).toBe("/a b");
    expect(extractCdArg('cd "my folder"')).toBe("my folder");
    expect(extractCdArg("cd")).toBe("");
    expect(extractCdArg("cd /tmp && ls")).toBeNull();
    expect(extractCdArg("cd $HOME")).toBeNull();
    expect(extractCdArg("cd -")).toBeNull();
    expect(extractCdArg("ls /tmp")).toBeNull();
    expect(extractCdArg("cd ..")).toBe("..");
  });
  it("resolves relative, absolute, .. and ~ paths", () => {
    expect(resolveCdPath("/home/deploy", "../logs", "/home/deploy")).toBe("/home/logs");
    expect(resolveCdPath("/home/deploy", "/etc", "/home/deploy")).toBe("/etc");
    expect(resolveCdPath("/home/deploy", "~", "/home/deploy")).toBe("/home/deploy");
    expect(resolveCdPath("/home/deploy", "~/sub", "/home/deploy")).toBe("/home/deploy/sub");
    expect(resolveCdPath("/home/deploy", "../../..", "/home/deploy")).toBe("/");
    expect(resolveCdPath(null, "relative", "/home/deploy")).toBeNull();
    expect(resolveCdPath("/home/deploy", "", "/home/deploy")).toBe("/home/deploy");
  });
  it("input tracker handles backspace, bracketed paste and rejects arrows", () => {
    const tr = createShellInputTracker();
    expect(tr.feed("cd /tmp\r")).toEqual(["/tmp"]);
    expect(tr.feed("cd /varx\x7f/log\r")).toEqual(["/var/log"]);
    expect(tr.feed("cd /x\x1b[A\r")).toEqual([]);
    expect(tr.feed("\x1b[200~cd '/a b'\x1b[201~\r")).toEqual(["/a b"]);
    expect(tr.feed("cd /a && ls\r")).toEqual([]);
  });
});

describe("terminal screen fallback for Tab/history completion", () => {
  it("reads a cd command after a shell prompt but rejects cd words inside other commands", () => {
    expect(extractCdFromTerminalLine("[root@Centos02 ~]# cd /var/log")).toBe("/var/log");
    expect(extractCdFromTerminalLine("user@host $ cd 'a b'")).toBe("a b");
    expect(extractCdFromTerminalLine("➜  deploy ❯ cd ../logs")).toBe("../logs");
    expect(extractCdFromTerminalLine("user@host $ echo cd /x")).toBeNull();
    expect(extractCdFromTerminalLine("user@host $ ls -la")).toBeNull();
    expect(extractCdFromTerminalLine("[root@host cd]# ls")).toBeNull();
    expect(extractCdFromTerminalLine("[root@host cd]# cd /tmp")).toBe("/tmp");
  });
});
