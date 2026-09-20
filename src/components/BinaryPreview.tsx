import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { allowAssetFile, docToHtml, readFileBinary } from "../api";
import { sanitizePreviewHtml } from "../html-safety";
import { useT } from "../i18n";

/** 二进制可预览类型：图片/PDF/音视频走 asset 协议直读；Office 文档走 read_file_binary / textutil 解析 */
export type BinaryPreviewKind = "image" | "pdf" | "video" | "audio" | "docx" | "doc" | "xlsx" | "pptx";

const IMAGE_EXTS = /\.(png|jpe?g|gif|webp|bmp|ico|icns|avif|svg)$/i;
const VIDEO_EXTS = /\.(mp4|m4v|webm|mov|ogv)$/i;
const AUDIO_EXTS = /\.(mp3|wav|ogg|oga|flac|m4a|aac|opus)$/i;

/** 返回该路径可用的二进制预览类型；null = 无内置预览（走原有文本/占位逻辑）。
 *  旧版 .doc/.rtf/.odt 由 macOS textutil 转 HTML；.xls/.ppt 仍无预览 */
export function previewKind(path: string): BinaryPreviewKind | null {
  if (IMAGE_EXTS.test(path)) return "image";
  if (/\.pdf$/i.test(path)) return "pdf";
  if (VIDEO_EXTS.test(path)) return "video";
  if (AUDIO_EXTS.test(path)) return "audio";
  if (/\.docx$/i.test(path)) return "docx";
  if (/\.(doc|rtf|odt)$/i.test(path)) return "doc";
  if (/\.xlsx$/i.test(path)) return "xlsx";
  if (/\.pptx$/i.test(path)) return "pptx";
  return null;
}

function formatDims(w: number, h: number): string {
  return `${w} × ${h}`;
}

/** 图片查看器：默认适应窗口，点击缩放按钮在 100% 原始尺寸间切换（可滚动） */
function ImageViewer({ src, name }: { src: string; name: string }) {
  const t = useT();
  const [zoomed, setZoomed] = useState(false);
  const [dims, setDims] = useState<string | null>(null);
  // 文件损坏、超大、或 asset 未放行时 <img> 都只会静默失败，只剩空白棋盘格，
  // 用户看不出是加载失败还是图本来就是空的——所以显式报出来
  const [failed, setFailed] = useState(false);
  return (
    <>
      <div className="bin-viewer image">
        {failed ? (
          <div className="bin-error">
            <p>{t("bin.imageError")}</p>
            <p className="dim">{name}</p>
          </div>
        ) : (
          <img
            className={zoomed ? "bin-image pixel" : "bin-image"}
            src={src}
            alt={name}
            draggable={false}
            onError={() => setFailed(true)}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth > 0) setDims(formatDims(img.naturalWidth, img.naturalHeight));
            }}
          />
        )}
      </div>
      <div className="bin-status">
        <span className="bin-name" title={name}>{name}</span>
        <span className="bin-meta">{dims}</span>
        <button type="button" className="btn small" onClick={() => setZoomed((z) => !z)}>
          {zoomed ? t("bin.fitWindow") : t("bin.actualSize")}
        </button>
      </div>
    </>
  );
}

type DocumentState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "docx"; html: string }
  | { status: "xlsx"; sheets: { name: string; html: string }[] }
  | { status: "pptx"; slides: string[][] };

/** 从 slide XML 提取段落文本：按 a:p 分段，段内拼接所有 a:t 文本运行 */
function extractSlideLines(xml: string): string[] {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  return Array.from(doc.getElementsByTagName("a:p"))
    .map((p) =>
      Array.from(p.getElementsByTagName("a:t"))
        .map((t) => t.textContent ?? "")
        .join("")
        .trim(),
    )
    .filter(Boolean);
}

/** Office 文档视图：打开标签后按需拉取字节并解析（解析库全部动态导入，不进主包）。
 *  解析结果只保留内容结构，经 DOMPurify 消毒后渲染，与 Markdown 预览同等安全水位 */
function DocumentPreview({ path }: { path: string }) {
  const t = useT();
  const [state, setState] = useState<DocumentState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    void (async () => {
      try {
        const kind = previewKind(path);
        // doc 走 textutil（Rust 侧自读文件），其余格式先拉原始字节
        const buf = kind && kind !== "doc" ? await readFileBinary(path) : null;
        if (cancelled) return;
        if (kind === "docx") {
          const mammoth = await import("mammoth");
          const { value } = await mammoth.convertToHtml({ arrayBuffer: buf! });
          if (!cancelled) setState({ status: "docx", html: sanitizePreviewHtml(value) });
        } else if (kind === "doc") {
          // 旧式二进制格式 mammoth 不支持：macOS textutil 转 HTML，取 body 复用 docx 渲染
          const full = await docToHtml(path);
          const body = new DOMParser().parseFromString(full, "text/html").body.innerHTML;
          if (!cancelled) setState({ status: "docx", html: sanitizePreviewHtml(body) });
        } else if (kind === "xlsx") {
          const XLSX = await import("xlsx");
          // dense:true 兼容稀疏工作表；sheet_to_html 输出完整 HTML 文档，取其中的 table
          const wb = XLSX.read(buf!, { dense: true });
          const sheets = wb.SheetNames.map((name) => {
            const full = XLSX.utils.sheet_to_html(wb.Sheets[name]);
            const table = new DOMParser().parseFromString(full, "text/html").querySelector("table");
            return { name, html: sanitizePreviewHtml(table?.outerHTML ?? "") };
          }).filter((s) => s.html);
          if (!cancelled) setState({ status: "xlsx", sheets });
        } else if (kind === "pptx") {
          const JSZip = await import("jszip");
          const zip = await JSZip.loadAsync(buf!);
          const slideNames = Object.keys(zip.files)
            .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
            .sort((a, b) => (Number(a.match(/(\d+)/)?.[1]) || 0) - (Number(b.match(/(\d+)/)?.[1]) || 0));
          const slides: string[][] = [];
          for (const n of slideNames) {
            const xml = await zip.files[n].async("string");
            if (!cancelled) slides.push(extractSlideLines(xml));
          }
          if (!cancelled) setState({ status: "pptx", slides });
        } else if (!cancelled) {
          setState({ status: "error", message: "unsupported" });
        }
      } catch (e) {
        if (!cancelled) setState({ status: "error", message: String(e) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path]);

  if (state.status === "loading") {
    return <div className="editor-empty">{t("ed.loading")}</div>;
  }
  if (state.status === "error") {
    return (
      <div className="editor-empty">
        <p>{t("bin.docError")}</p>
        <p className="dim">{state.message}</p>
      </div>
    );
  }
  if (state.status === "docx") {
    // 复用 .md-preview 的排版规则（标题/列表/表格/图片）
    return <div className="bin-doc-scroll"><div className="md-preview" dangerouslySetInnerHTML={{ __html: state.html }} /></div>;
  }
  if (state.status === "xlsx") {
    return (
      <div className="bin-doc-scroll">
        {state.sheets.map((s) => (
          <section key={s.name} className="xlsx-sheet">
            <h3 className="xlsx-sheet-name">{s.name}</h3>
            <div className="md-preview" dangerouslySetInnerHTML={{ __html: s.html }} />
          </section>
        ))}
      </div>
    );
  }
  return (
    <div className="bin-doc-scroll pptx-view">
      {state.slides.map((lines, i) => (
        <article key={i} className="pptx-slide">
          <span className="pptx-num">{i + 1}</span>
          <div className="pptx-body">
            {lines.length === 0 ? (
              <p className="dim">—</p>
            ) : (
              <>
                <h4 className="pptx-title">{lines[0]}</h4>
                {lines.length > 1 && (
                  <ul>{lines.slice(1).map((line, j) => <li key={j}>{line}</li>)}</ul>
                )}
              </>
            )}
          </div>
        </article>
      ))}
    </div>
  );
}

/** asset 协议按需放行：tauri.conf.json 的 assetProtocol.scope 是空数组（即不放行任何
 *  路径），必须先把目标文件授权进 scope，否则 <img>/<video>/<iframe> 发出的 asset://
 *  请求会被 asset 处理器判 403 并返回空 body——表现为一片空白且没有任何报错。
 *  只授权当前这一个文件，不等于放开整块磁盘。 */
function useAssetScope(path: string): "pending" | "ready" | "failed" {
  const [status, setStatus] = useState<"pending" | "ready" | "failed">("pending");
  useEffect(() => {
    let cancelled = false;
    setStatus("pending");
    allowAssetFile(path)
      .then(() => {
        if (!cancelled) setStatus("ready");
      })
      .catch(() => {
        if (!cancelled) setStatus("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [path]);
  return status;
}

/** asset 协议直读类预览（图片 / PDF / 音视频）：先授权，再交给 WebView 加载 */
function AssetFileView({ path, name, kind }: { path: string; name: string; kind: BinaryPreviewKind }) {
  const t = useT();
  const status = useAssetScope(path);
  if (status !== "ready") {
    return (
      <div className="bin-viewer">
        <div className="bin-error">
          <p>{status === "failed" ? t("bin.assetDenied") : t("ed.loading")}</p>
          <p className="dim">{path}</p>
        </div>
      </div>
    );
  }
  const src = convertFileSrc(path);
  return (
    <>
      {kind === "image" && <ImageViewer src={src} name={name} />}
      {kind === "pdf" && (
        // WKWebView / WebView2 内置 PDF 渲染；asset 协议直读磁盘，不受文本预览 2MB 上限约束
        <iframe className="bin-pdf" src={src} title={name} />
      )}
      {(kind === "video" || kind === "audio") && (
        <div className="bin-viewer media">
          {kind === "video" ? (
            <video className="bin-video" src={src} controls />
          ) : (
            <>
              <span className="bin-media-name" title={name}>{name}</span>
              <audio className="bin-audio" src={src} controls />
            </>
          )}
        </div>
      )}
    </>
  );
}

const DOCUMENT_KINDS: BinaryPreviewKind[] = ["docx", "doc", "xlsx", "pptx"];

/** 按扩展名渲染对应的二进制预览视图；仅当 previewKind(path) 非 null 时使用 */
export function BinaryFileView({ path, name }: { path: string; name: string }) {
  const kind = previewKind(path);
  if (!kind) return null;
  return (
    <div className="bin-preview">
      {DOCUMENT_KINDS.includes(kind) ? (
        <DocumentPreview path={path} />
      ) : (
        <AssetFileView path={path} name={name} kind={kind} />
      )}
    </div>
  );
}
