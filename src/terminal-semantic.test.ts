// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { attachSemanticHighlights } from "./terminal-semantic";

function makeLine(text: string) {
  return {
    length: text.length,
    getCell(x: number) {
      const ch = text[x] ?? " ";
      return { getChars: () => ch, getWidth: () => 1 };
    },
  };
}

function makeTerm(texts: string[]) {
  let writeCb = () => {};
  const decorations: Array<Record<string, unknown>> = [];
  const markers: Array<{ offset: number; dispose: ReturnType<typeof vi.fn> }> = [];
  const decorationDisposes: Array<ReturnType<typeof vi.fn>> = [];
  const listeners: Array<ReturnType<typeof vi.fn>> = [];
  const buffer = {
    type: "normal" as "normal" | "alternate",
    viewportY: 0,
    baseY: 0,
    cursorY: Math.max(0, texts.length - 1),
    getLine(index: number) {
      const text = texts[index];
      return text === undefined ? undefined : makeLine(text);
    },
  };
  const term = {
    rows: texts.length,
    buffer: { active: buffer },
    onWriteParsed(cb: () => void) {
      writeCb = cb;
      const dispose = vi.fn();
      listeners.push(dispose);
      return { dispose };
    },
    onScroll() {
      const dispose = vi.fn();
      listeners.push(dispose);
      return { dispose };
    },
    onResize() {
      const dispose = vi.fn();
      listeners.push(dispose);
      return { dispose };
    },
    registerMarker(offset: number) {
      const marker = { offset, dispose: vi.fn() };
      markers.push(marker);
      return marker;
    },
    registerDecoration(options: Record<string, unknown>) {
      decorations.push(options);
      const dispose = vi.fn();
      decorationDisposes.push(dispose);
      return { dispose };
    },
  };
  return { term: term as unknown as Terminal, buffer, fireWrite: () => writeCb(), decorations, markers, decorationDisposes, listeners };
}

async function frame() {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

describe("terminal semantic highlighter", () => {
  it("registers foreground decorations for visible normal-buffer tokens and disposes them", async () => {
    const text = "ping 10.0.0.1 /var/log/nginx 12.5%";
    const t = makeTerm([text, "plain"]);
    const h = attachSemanticHighlights(t.term);
    t.fireWrite();
    await frame();
    expect(t.decorations.length).toBeGreaterThan(0);
    const ip = t.decorations.find((d) => d.x === text.indexOf("10.0.0.1"));
    expect(ip).toMatchObject({ foregroundColor: "#e5c07b", width: "10.0.0.1".length, layer: "top" });
    expect(t.decorations.some((d) => d.x === text.indexOf("/var/log/nginx"))).toBe(true);
    expect(t.markers.map((m) => m.offset)).toContain(-1);
    h.dispose();
    expect(t.decorationDisposes.every((fn) => fn.mock.calls.length === 1)).toBe(true);
    expect(t.listeners.every((fn) => fn.mock.calls.length === 1)).toBe(true);
  });

  it("skips alternate buffer so vim/less keep their own ANSI colors", async () => {
    const t = makeTerm(["ping 10.0.0.1"]);
    t.buffer.type = "alternate";
    const h = attachSemanticHighlights(t.term);
    t.fireWrite();
    await frame();
    expect(t.decorations).toHaveLength(0);
    h.dispose();
  });
});
