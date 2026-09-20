// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
}));
vi.mock("../api", () => ({
  allowAssetFile: vi.fn(),
  docToHtml: vi.fn(),
  readFileBinary: vi.fn(),
}));

import { LangProvider } from "../i18n";
import { allowAssetFile, docToHtml } from "../api";
import { BinaryFileView, previewKind } from "./BinaryPreview";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("previewKind", () => {
  it("routes image and media extensions to the asset-based viewers", () => {
    for (const path of ["a.png", "b.JPG", "c.webp", "d.svg", "e.gif", "f.avif"]) {
      expect(previewKind(path), path).toBe("image");
    }
    expect(previewKind("/tmp/x.pdf")).toBe("pdf");
    expect(previewKind("clip.MOV")).toBe("video");
    expect(previewKind("song.mp3")).toBe("audio");
  });

  it("routes office formats to the IPC-based document viewer", () => {
    expect(previewKind("a.docx")).toBe("docx");
    expect(previewKind("a.doc")).toBe("doc");
    expect(previewKind("a.xlsx")).toBe("xlsx");
    expect(previewKind("a.pptx")).toBe("pptx");
  });

  it("returns null for plain text so the editor keeps handling it", () => {
    expect(previewKind("main.rs")).toBeNull();
    expect(previewKind("README.md")).toBeNull();
  });
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function renderPreview(path: string) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <LangProvider lang="zh">
        <BinaryFileView path={path} name={path.split("/").pop() ?? path} />
      </LangProvider>,
    );
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(allowAssetFile).mockResolvedValue(undefined);
});

afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

describe("BinaryFileView", () => {
  it("authorizes the file with the asset protocol before pointing img at it", async () => {
    await renderPreview("/repo/logo.png");
    // 空 scope + 未授权 = asset 请求被判 403 且无任何报错，所以授权必须发生在渲染之前
    expect(allowAssetFile).toHaveBeenCalledWith("/repo/logo.png");
    expect(container.querySelector("img.bin-image")?.getAttribute("src")).toBe(
      "asset://localhost/%2Frepo%2Flogo.png",
    );
  });

  it("surfaces a failed image load instead of leaving a blank pane", async () => {
    await renderPreview("/repo/broken.png");
    const img = container.querySelector("img.bin-image");
    expect(img).not.toBeNull();
    await act(async () => {
      img!.dispatchEvent(new Event("error"));
      await Promise.resolve();
    });
    expect(container.textContent).toContain("图片加载失败");
  });

  it("reports when the file cannot be authorized at all", async () => {
    vi.mocked(allowAssetFile).mockRejectedValue(new Error("无法读取文件：No such file or directory"));
    await renderPreview("/repo/gone.png");
    expect(container.textContent).toContain("无法读取该文件");
    expect(container.querySelector("img")).toBeNull();
  });

  it("keeps IPC-based document previews out of the asset authorization path", async () => {
    // .doc 走 textutil（docToHtml）读字节，与 asset 协议无关，不该触发授权
    vi.mocked(docToHtml).mockResolvedValue("<html><body><p>hi</p></body></html>");
    await renderPreview("/repo/legacy.doc");
    expect(allowAssetFile).not.toHaveBeenCalled();
  });
});
