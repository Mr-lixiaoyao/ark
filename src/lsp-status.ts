export type LspMode = "off" | "balanced" | "full";
export type LspUiStatus = "off" | "starting" | "ready" | "missing" | "error";

const statuses = new Map<string, LspUiStatus>();
const listeners = new Set<() => void>();
let mode: LspMode = "balanced";
const SUPPORTED = new Set(["java", "kotlin", "python", "go", "rust", "c", "cpp"]);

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
