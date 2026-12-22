import { describe, expect, it, vi } from "vitest";

vi.mock("monaco-editor", () => ({
  languages: { registerLinkProvider: vi.fn() },
  editor: { registerEditorOpener: vi.fn() },
  Uri: { file: (p: string) => ({ toString: () => `file://${p}` }) },
}));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => "/Users/test") }));
vi.mock("./api", () => ({ pathType: vi.fn(async () => "file") }));

import { provideLinks } from "./editor-links";

function model(scheme: string, lines: string[]) {
  return { uri: { scheme }, getLinesContent: () => lines } as never;
}

describe("editor-links source gate", () => {
  it("does not offer local path links for remote Monaco models", () => {
    expect(provideLinks(model("ark-remote", ["/etc/hosts", "src/app.ts"])).links).toEqual([]);
  });

  it("keeps offering links for local file models", () => {
    expect(provideLinks(model("file", ["src/app.ts"])).links.length).toBeGreaterThan(0);
  });
});
