export type LspMode = "off" | "balanced" | "full";
export type LspUiStatus = "off" | "starting" | "ready" | "missing" | "error";

const statuses = new Map<string, LspUiStatus>();
const listeners = new Set<() => void>();
let mode: LspMode = "balanced";
const SUPPORTED = new Set(["java", "kotlin", "python", "go", "rust", "c", "cpp"]);

// lsp-client 静态依赖 monaco（构建产物里 definition-model 一个 chunk 就有 3.9MB raw）。
// 启动时无条件 import 它等于每次开应用都把整块编辑器内核拖下来，所以 App 里的
// 维护性副作用（空闲清理、切项目停会话）要先问一句"到底加载过没有"。
let clientLoaded = false;
export function markLspClientLoaded(): void {
  clientLoaded = true;
}
export function isLspClientLoaded(): boolean {
  return clientLoaded;
}

function key(root: string, language: string): string {
  return `${root}\0${language}`;
}

export function currentLspMode(): LspMode {
  return mode;
}

export function setLspMode(next: LspMode): void {
  mode = next;
  if (next === "off") statuses.clear();
  for (const listener of listeners) listener();
}

export function setLspUiStatus(root: string, language: string, status: LspUiStatus): void {
  statuses.set(key(root, language), status);
  for (const listener of listeners) listener();
}

export function getLspUiStatus(root: string | null, language: string | null): LspUiStatus | null {
  if (!root || !language || !SUPPORTED.has(language)) return null;
  return mode === "off" ? "off" : statuses.get(key(root, language)) ?? "off";
}

export function clearLspStatuses(): void {
  statuses.clear();
  for (const listener of listeners) listener();
}

export function subscribeLspStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
