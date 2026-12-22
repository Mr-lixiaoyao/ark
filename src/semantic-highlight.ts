/**
 * 终端语义着色：WindTerm 的「semantic highlighting」风格。
 * 只扫描当前可见的普通缓冲区行；全屏应用（vim/less，alternate buffer）不做覆盖，
 * 避免破坏它们自己的 ANSI 配色。纯函数便于测试；xterm decoration 在 terminal-semantic.ts。
 */
export type SemanticKind = "url" | "ip" | "path" | "status" | "number";

export interface SemanticToken {
  start: number;
  length: number;
  color: string;
  kind: SemanticKind;
}

const URL = "#61afef";
const IP = "#e5c07b";
const PATH = "#56b6c2";
const NUMBER = "#c678dd";

interface Candidate extends SemanticToken {
  priority: number;
}

function validIpv4(text: string): boolean {
  const parts = text.split(".");
  return parts.length === 4 && parts.every((part) => {
    const n = Number(part);
    return Number.isInteger(n) && n >= 0 && n <= 255 && part.length > 0;
  });
}

function trimEnd(text: string, start: number, length: number): number {
  let end = start + length;
  while (end > start && /[.,;:!?)]/.test(text[end - 1])) end--;
  return end - start;
}

export function scanSemanticHighlights(text: string): SemanticToken[] {
  const candidates: Candidate[] = [];
  const add = (start: number, length: number, color: string, kind: SemanticKind, priority: number) => {
    if (length > 0) candidates.push({ start, length, color, kind, priority });
  };

  for (const m of text.matchAll(/\b(?:https?|ftp):\/\/[^\s<>"']+/gi)) {
    const start = m.index ?? 0;
    add(start, trimEnd(text, start, m[0].length), URL, "url", 0);
  }
  for (const m of text.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) {
    if (validIpv4(m[0])) add(m.index ?? 0, m[0].length, IP, "ip", 1);
  }
  for (const m of text.matchAll(/(^|[\s("'`=])((?:~\/|\.{1,2}\/|\/)[^\s"'`<>|()\[\]{}]+)/g)) {
    const start = (m.index ?? 0) + m[1].length;
    add(start, trimEnd(text, start, m[2].length), PATH, "path", 2);
  }
  for (const m of text.matchAll(/\b(?:ERROR|FAILED|FAIL|WARNING|WARN|SUCCESS|OK)\b/gi)) {
    const word = m[0].toUpperCase();
    const color = /^(?:ERROR|FAILED|FAIL)$/.test(word) ? "#e06c75" : /^(?:WARNING|WARN)$/.test(word) ? "#e5c07b" : "#98c379";
    add(m.index ?? 0, m[0].length, color, "status", 3);
  }
  for (const m of text.matchAll(/\b\d+(?:\.\d+)?(?:%|ms|s|KB|MB|GB|TB)?(?![\w])/g)) {
    add(m.index ?? 0, m[0].length, NUMBER, "number", 4);
  }

  candidates.sort((a, b) => a.start - b.start || a.priority - b.priority);
  const out: SemanticToken[] = [];
  let end = 0;
  for (const c of candidates) {
    if (c.start < end) continue;
    out.push({ start: c.start, length: c.length, color: c.color, kind: c.kind });
    end = c.start + c.length;
  }
  return out;
}
