import { listen } from "@tauri-apps/api/event";
import * as monaco from "monaco-editor";
import { lspCleanupIdle, lspNotify, lspRequest, lspStart, lspStop, type LspStartResult } from "./api";
import {
  clearLspStatuses,
  currentLspMode,
  markLspClientLoaded,
  setLspMode,
  setLspUiStatus,
  type LspMode,
} from "./lsp-status";
import { ensureDefinitionModels } from "./definition-model";
import { toFoldingRanges } from "./folding-ranges";

// 本模块被加载 = 有文件真的走过 LSP 通道（EditorArea 静态 import 它）
markLspClientLoaded();

type DocumentState = {
  model: monaco.editor.ITextModel;
  root: string;
  language: string;
  opened: boolean;
  opening: Promise<void> | null;
  syncedVersion: number;
  syncKind: number;
  disposed: boolean;
  queued: Array<{ version: number; changes: monaco.editor.IModelContentChange[] }>;
  timer: ReturnType<typeof setTimeout> | null;
};

type Notification = {
  root: string;
  server: string;
  method: string;
  params: unknown;
};

const SUPPORTED = ["java", "kotlin", "python", "go", "rust", "c", "cpp"];
const documents = new Map<string, DocumentState>();
const starts = new Map<string, Promise<LspStartResult>>();
let registered = false;
let notificationReady = false;

function key(root: string, language: string): string {
  return `${root}\0${language}`;
}

function markRootStopped(root: string): void {
  for (const sessionKey of starts.keys()) {
    if (sessionKey.startsWith(`${root}\0`)) starts.delete(sessionKey);
  }
  for (const doc of documents.values()) {
    if (doc.root !== root) continue;
    doc.opened = false;
    doc.syncedVersion = 0;
  }
}

function serverForLanguage(language: string): string | null {
  if (language === "rust") return "rust-analyzer";
  if (language === "c" || language === "cpp") return "clangd";
  if (language === "go") return "gopls";
  if (language === "python") return "basedpyright";
  if (language === "java") return "jdtls";
  if (language === "kotlin") return "kotlin-language-server";
  return null;
}

function markServerStopped(root: string, server: string): void {
  for (const sessionKey of starts.keys()) {
    const separator = sessionKey.lastIndexOf("\0");
    const sessionRoot = sessionKey.slice(0, separator);
    const language = sessionKey.slice(separator + 1);
    if (sessionRoot === root && serverForLanguage(language) === server) starts.delete(sessionKey);
  }
  for (const doc of documents.values()) {
    if (doc.root !== root || serverForLanguage(doc.language) !== server) continue;
    doc.opened = false;
    doc.syncedVersion = 0;
  }
}

export function configureLspMode(next: LspMode): void {
  setLspMode(next);
  if (next === "off") {
    const roots = new Set([...documents.values()].map((doc) => doc.root));
    for (const root of roots) void lspStop(root);
    for (const root of roots) markRootStopped(root);
    clearLspStatuses();
  } else if (next === "full") {
    for (const doc of documents.values()) void ensureStarted(doc).catch(() => undefined);
  }
}

function range(value: { start: { line: number; character: number }; end: { line: number; character: number } }): monaco.IRange {
  return {
    startLineNumber: value.start.line + 1,
    startColumn: value.start.character + 1,
    endLineNumber: value.end.line + 1,
    endColumn: value.end.character + 1,
  };
}

function position(value: monaco.Position): { line: number; character: number } {
  return { line: value.lineNumber - 1, character: value.column - 1 };
}

function textDocument(model: monaco.editor.ITextModel): { uri: string } {
  return { uri: model.uri.toString() };
}

async function ensureStarted(doc: DocumentState): Promise<LspStartResult> {
  if (currentLspMode() === "off") throw new Error("LSP 已关闭");
  const sessionKey = key(doc.root, doc.language);
  let start = starts.get(sessionKey);
  if (!start) {
    setLspUiStatus(doc.root, doc.language, "starting");
    start = lspStart(doc.root, doc.language)
      .then((result) => {
        setLspUiStatus(doc.root, doc.language, "ready");
        return result;
      })
      .catch((error) => {
        const message = String(error);
        setLspUiStatus(doc.root, doc.language, /未安装/.test(message) ? "missing" : "error");
        starts.delete(sessionKey);
        throw error;
      });
    starts.set(sessionKey, start);
  }
  const result = await start;
  const sync = result.capabilities.textDocumentSync;
  doc.syncKind = typeof sync === "number"
    ? sync
    : sync && typeof sync === "object" && typeof (sync as { change?: unknown }).change === "number"
      ? (sync as { change: number }).change
      : 2;
  if (!doc.opened && !doc.disposed && !doc.opening) {
    const version = doc.model.getVersionId();
    const text = doc.model.getValue();
    doc.opening = lspNotify(doc.root, doc.language, "textDocument/didOpen", {
      textDocument: { uri: doc.model.uri.toString(), languageId: doc.language, version, text },
    }).then(async () => {
      doc.opened = true;
      doc.syncedVersion = version;
      if (doc.disposed) {
        await lspNotify(doc.root, doc.language, "textDocument/didClose", {
          textDocument: { uri: doc.model.uri.toString() },
        }).catch(() => undefined);
        doc.opened = false;
      }
    }).finally(() => {
      doc.opening = null;
    });
  }
  if (doc.opening) await doc.opening;
  return result;
}

async function flushChanges(doc: DocumentState): Promise<void> {
  doc.timer = null;
  if (!doc.queued.length || doc.disposed) return;
  try {
    await ensureStarted(doc);
    const batches = doc.queued.splice(0);
    const unsynced = batches.filter((batch) => batch.version > doc.syncedVersion);
    if (!unsynced.length || doc.syncKind === 0) return;
    if (doc.syncKind === 1) {
      const version = doc.model.getVersionId();
      await lspNotify(doc.root, doc.language, "textDocument/didChange", {
        textDocument: { uri: doc.model.uri.toString(), version },
        contentChanges: [{ text: doc.model.getValue() }],
      });
      doc.syncedVersion = version;
      return;
    }
    for (const batch of unsynced) {
      await lspNotify(doc.root, doc.language, "textDocument/didChange", {
        textDocument: { uri: doc.model.uri.toString(), version: batch.version },
        contentChanges: batch.changes.map((change) => ({
          range: {
            start: { line: change.range.startLineNumber - 1, character: change.range.startColumn - 1 },
            end: { line: change.range.endLineNumber - 1, character: change.range.endColumn - 1 },
          },
          rangeLength: change.rangeLength,
          text: change.text,
        })),
      });
      doc.syncedVersion = batch.version;
    }
  } catch {
    // 缺少语言服务器时保留 Monaco/轻量索引能力，不打断编辑。
  }
}

export function attachLspModel(
  model: monaco.editor.ITextModel,
  root: string | null,
  language: string,
): monaco.IDisposable | null {
  if (!root || !SUPPORTED.includes(language)) return null;
  const uri = model.uri.toString();
  const previous = documents.get(uri);
  if (previous && !previous.disposed) return null;
  const doc: DocumentState = {
    model,
    root,
    language,
    opened: false,
    opening: null,
    syncedVersion: 0,
    syncKind: 2,
    disposed: false,
    queued: [],
    timer: null,
  };
  documents.set(uri, doc);
  if (currentLspMode() === "full") void ensureStarted(doc).catch(() => undefined);
  const change = model.onDidChangeContent((event) => {
    doc.queued.push({ version: model.getVersionId(), changes: [...event.changes] });
    if (doc.timer) clearTimeout(doc.timer);
    doc.timer = setTimeout(() => void flushChanges(doc), 120);
  });
  return {
    dispose() {
      doc.disposed = true;
      if (doc.timer) clearTimeout(doc.timer);
      change.dispose();
      documents.delete(uri);
      if (doc.opened) {
        void lspNotify(root, language, "textDocument/didClose", { textDocument: { uri } });
      }
      monaco.editor.setModelMarkers(model, "ark-lsp", []);
    },
  };
}

export function notifyLspSaved(model: monaco.editor.ITextModel): void {
  const doc = documents.get(model.uri.toString());
  if (!doc?.opened) return;
  void lspNotify(doc.root, doc.language, "textDocument/didSave", {
    textDocument: { uri: model.uri.toString() },
    text: model.getValue(),
  });
}

export async function stopProjectLsp(root: string): Promise<void> {
  markRootStopped(root);
  await lspStop(root).catch(() => undefined);
}

export async function cleanupIdleLsp(): Promise<void> {
  if (currentLspMode() !== "balanced") return;
  await lspCleanupIdle(15 * 60).catch(() => 0);
}

function docFor(model: monaco.editor.ITextModel): DocumentState | undefined {
  return documents.get(model.uri.toString());
}

function markdown(value: unknown): monaco.IMarkdownString[] {
  if (typeof value === "string") return [{ value }];
  if (Array.isArray(value)) return value.flatMap(markdown);
  if (value && typeof value === "object") {
    const item = value as { value?: unknown; language?: unknown; kind?: unknown };
    if (typeof item.value === "string") {
      return [{ value: typeof item.language === "string" ? `\`\`\`${item.language}\n${item.value}\n\`\`\`` : item.value }];
    }
  }
  return [];
}

function locations(value: unknown): monaco.languages.Location[] {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return values.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const loc = item as { uri?: string; range?: Parameters<typeof range>[0]; targetUri?: string; targetSelectionRange?: Parameters<typeof range>[0] };
    const uri = loc.uri ?? loc.targetUri;
    const targetRange = loc.range ?? loc.targetSelectionRange;
    if (!uri || !targetRange) return [];
    return [{ uri: monaco.Uri.parse(uri), range: range(targetRange) }];
  });
}

function completionKind(value: number | undefined): monaco.languages.CompletionItemKind {
  const kinds = monaco.languages.CompletionItemKind;
  return ({
    1: kinds.Method, 2: kinds.Function, 3: kinds.Constructor, 4: kinds.Field,
    5: kinds.Variable, 6: kinds.Class, 7: kinds.Interface, 8: kinds.Module,
    9: kinds.Property, 10: kinds.Unit, 11: kinds.Value, 12: kinds.Enum,
    13: kinds.Keyword, 14: kinds.Snippet, 15: kinds.Color, 16: kinds.File,
    17: kinds.Reference, 18: kinds.Folder, 19: kinds.EnumMember, 20: kinds.Constant,
    21: kinds.Struct, 22: kinds.Event, 23: kinds.Operator, 24: kinds.TypeParameter,
  } as Record<number, monaco.languages.CompletionItemKind>)[value ?? 0] ?? kinds.Text;
}

async function requestFor<T>(
  model: monaco.editor.ITextModel,
  method: string,
  params: Record<string, unknown>,
): Promise<T | null> {
  const doc = docFor(model);
  if (!doc) return null;
  try {
    await ensureStarted(doc);
    return await lspRequest<T>(doc.root, doc.language, method, params);
  } catch {
    return null;
  }
}

function registerProviders(): void {
  if (registered) return;
  registered = true;

  monaco.languages.registerHoverProvider(SUPPORTED, {
    async provideHover(model, pos) {
      const result = await requestFor<{ contents?: unknown; range?: Parameters<typeof range>[0] }>(model, "textDocument/hover", {
        textDocument: textDocument(model),
        position: position(pos),
      });
      if (!result?.contents) return null;
      return { contents: markdown(result.contents), range: result.range ? range(result.range) : undefined };
    },
  });

  monaco.languages.registerDefinitionProvider(SUPPORTED, {
    async provideDefinition(model, pos) {
      const result = await requestFor<unknown>(model, "textDocument/definition", {
        textDocument: textDocument(model),
        position: position(pos),
      });
      const found = locations(result);
      await ensureDefinitionModels(found);
      return found;
    },
  });

  monaco.languages.registerReferenceProvider(SUPPORTED, {
    async provideReferences(model, pos) {
      const result = await requestFor<unknown>(model, "textDocument/references", {
        textDocument: textDocument(model),
        position: position(pos),
        context: { includeDeclaration: true },
      });
      return locations(result);
    },
  });

  monaco.languages.registerSignatureHelpProvider(SUPPORTED, {
    signatureHelpTriggerCharacters: ["(", ","],
    signatureHelpRetriggerCharacters: [","],
    async provideSignatureHelp(model, pos) {
      const result = await requestFor<{
        signatures?: Array<{
          label?: string;
          documentation?: unknown;
          parameters?: Array<{ label?: string | [number, number]; documentation?: unknown }>;
          activeParameter?: number;
        }>;
        activeSignature?: number;
        activeParameter?: number;
      }>(model, "textDocument/signatureHelp", {
        textDocument: textDocument(model),
        position: position(pos),
      });
      if (!result?.signatures?.length) return null;
      return {
        value: {
          signatures: result.signatures.flatMap((signature) => signature.label ? [{
            label: signature.label,
            documentation: markdown(signature.documentation)[0],
            parameters: (signature.parameters ?? []).map((parameter) => ({
              label: parameter.label ?? "",
              documentation: markdown(parameter.documentation)[0],
            })),
            activeParameter: signature.activeParameter,
          }] : []),
          activeSignature: result.activeSignature ?? 0,
          activeParameter: result.activeParameter ?? 0,
        },
        dispose() {},
      };
    },
  });

  monaco.languages.registerFoldingRangeProvider(SUPPORTED, {
    async provideFoldingRanges(model) {
      const doc = docFor(model);
      if (!doc) return null;
      let capabilities: Record<string, unknown>;
      try {
        capabilities = (await ensureStarted(doc)).capabilities;
      } catch {
        return null; // LSP 关闭/启动失败：返回 null 让 Monaco 回退缩进策略，不打断折叠
      }
      if (!capabilities.foldingRangeProvider) return null;
      let raw: unknown;
      try {
        raw = await lspRequest(doc.root, doc.language, "textDocument/foldingRange", {
          textDocument: textDocument(model),
        });
      } catch {
        return null;
      }
      const ranges = toFoldingRanges(raw, model.getLineCount());
      if (!ranges) return null;
      return ranges.map((item) => ({
        start: item.start,
        end: item.end,
        kind: item.kind ? monaco.languages.FoldingRangeKind.fromValue(item.kind) : undefined,
      }));
    },
  });

  monaco.languages.registerCompletionItemProvider(SUPPORTED, {
    triggerCharacters: [".", ":", ">"],
    async provideCompletionItems(model, pos) {
      const result = await requestFor<unknown>(model, "textDocument/completion", {
        textDocument: textDocument(model),
        position: position(pos),
        context: { triggerKind: 1 },
      });
      const raw = Array.isArray(result)
        ? result
        : result && typeof result === "object" && Array.isArray((result as { items?: unknown[] }).items)
          ? (result as { items: unknown[] }).items
          : [];
      const word = model.getWordUntilPosition(pos);
      const fallback = new monaco.Range(pos.lineNumber, word.startColumn, pos.lineNumber, word.endColumn);
      return {
        suggestions: raw.flatMap((value) => {
          if (!value || typeof value !== "object") return [];
          const item = value as {
            label?: string | { label?: string };
            detail?: string;
            documentation?: unknown;
            insertText?: string;
            insertTextFormat?: number;
            kind?: number;
            textEdit?: { newText?: string; range?: Parameters<typeof range>[0] };
            sortText?: string;
            filterText?: string;
          };
          const label = typeof item.label === "string" ? item.label : item.label?.label;
          if (!label) return [];
          return [{
            label,
            kind: completionKind(item.kind),
            detail: item.detail,
            documentation: markdown(item.documentation)[0],
            insertText: item.textEdit?.newText ?? item.insertText ?? label,
            insertTextRules: item.insertTextFormat === 2
              ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
              : undefined,
            range: item.textEdit?.range ? range(item.textEdit.range) : fallback,
            sortText: item.sortText,
            filterText: item.filterText,
          } satisfies monaco.languages.CompletionItem];
        }),
      };
    },
  });
}

function diagnosticSeverity(value: number | undefined): monaco.MarkerSeverity {
  if (value === 1) return monaco.MarkerSeverity.Error;
  if (value === 2) return monaco.MarkerSeverity.Warning;
  if (value === 3) return monaco.MarkerSeverity.Info;
  return monaco.MarkerSeverity.Hint;
}

async function listenNotifications(): Promise<void> {
  if (notificationReady) return;
  notificationReady = true;
  await listen<Notification>("lsp://notification", ({ payload }) => {
    if (payload.method === "ark/serverStopped" || payload.method === "ark/serverError") {
      markServerStopped(payload.root, payload.server);
      for (const doc of documents.values()) {
        if (doc.root === payload.root && serverForLanguage(doc.language) === payload.server) {
          setLspUiStatus(doc.root, doc.language, payload.method === "ark/serverError" ? "error" : "off");
        }
      }
      return;
    }
    if (payload.method !== "textDocument/publishDiagnostics") return;
    const params = payload.params as { uri?: string; diagnostics?: Array<{ range: Parameters<typeof range>[0]; severity?: number; message?: string; source?: string; code?: string | number }> };
    if (!params?.uri) return;
    const model = monaco.editor.getModel(monaco.Uri.parse(params.uri));
    if (!model) return;
    monaco.editor.setModelMarkers(
      model,
      "ark-lsp",
      (params.diagnostics ?? []).map((item) => ({
        ...range(item.range),
        severity: diagnosticSeverity(item.severity),
        message: item.message ?? "LSP diagnostic",
        source: item.source ?? payload.server,
        code: item.code === undefined ? undefined : String(item.code),
      })),
    );
  });
}

export function registerLspClient(): void {
  registerProviders();
  void listenNotifications();
}
