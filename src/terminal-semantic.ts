import type { IDecoration, IMarker, Terminal } from "@xterm/xterm";
import { scanSemanticHighlights } from "./semantic-highlight";

export interface TerminalSemanticHighlighter {
  dispose(): void;
}

/**
 * 给当前可见的普通缓冲区行加 xterm foreground decoration（WindTerm 式语义着色）。
 * 每次写盘后 rAF 合并重建；只扫 viewport，不碰滚动历史。vim/less 的 alternate buffer
 * 直接跳过，避免盖掉全屏应用自己的 ANSI 配色。
 */
export function attachSemanticHighlights(term: Terminal): TerminalSemanticHighlighter {
  let frame: number | null = null;
  let disposed = false;
  let entries: Array<{ marker: IMarker; decorations: IDecoration[] }> = [];

  const clear = () => {
    for (const entry of entries) {
      for (const decoration of entry.decorations) decoration.dispose();
      entry.marker.dispose();
    }
    entries = [];
  };

  const apply = () => {
    clear();
    if (disposed) return;
    const buf = term.buffer.active;
    if (buf.type !== "normal") return;
    const cursorAbs = buf.baseY + buf.cursorY;
    for (let row = 0; row < term.rows; row++) {
      const line = buf.getLine(buf.viewportY + row);
      if (!line) continue;
      let text = "";
      const cellOfChar: number[] = [];
      for (let x = 0; x < line.length; x++) {
        const cell = line.getCell(x);
        if (!cell) break;
        const chars = cell.getChars() || " ";
        for (let i = 0; i < chars.length; i++) cellOfChar.push(x);
        text += chars;
      }
      const tokens = scanSemanticHighlights(text);
      if (tokens.length === 0) continue;
      const marker = term.registerMarker(buf.viewportY + row - cursorAbs);
      if (!marker) continue;
      const decorations: IDecoration[] = [];
      for (const token of tokens) {
        const startCell = cellOfChar[token.start];
        const endCell = cellOfChar[token.start + token.length - 1];
        if (startCell == null || endCell == null) continue;
        const endWidth = line.getCell(endCell)?.getWidth() ?? 1;
        const width = endCell - startCell + Math.max(1, endWidth);
        const decoration = term.registerDecoration({
          marker,
          x: startCell,
          width,
          foregroundColor: token.color,
          layer: "top",
        });
        if (decoration) decorations.push(decoration);
      }
      if (decorations.length > 0) entries.push({ marker, decorations });
      else marker.dispose();
    }
  };

  const schedule = () => {
    if (disposed || frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      apply();
    });
  };

  const listeners = [term.onWriteParsed(schedule), term.onScroll(schedule), term.onResize(schedule)];
  return {
    dispose() {
      disposed = true;
      if (frame !== null) cancelAnimationFrame(frame);
      for (const listener of listeners) listener.dispose();
      clear();
    },
  };
}
