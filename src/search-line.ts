/**
 * 搜索结果行的「切分 + 窗口化」。
 *
 * 后端返回的命中行最长 MAX_GREP_LINE_CHARS（240）字符，但长行会撞到两个问题：
 * ① 命中词可能在 240 字符之外——后端只取「行首起 240 字符」，命中处反而被截掉，
 *    列表里看不出这行为什么被搜出来（用户报「结果看着很乱不清晰」）。
 * ② 命中处在行尾时，前面一大段无关内容把命中词挤到可视区外。
 *
 * 这里负责：把行按命中词切成三段（前 / 命中 / 后），并把窗口收敛到命中词附近，
 * 让每一行都能一眼看出「命中在哪」。窗口化只影响展示，点击跳转仍用原始行号。
 */

/** 命中词两侧各留多少字符（超出部分用省略号代替） */
export const MATCH_WINDOW_PAD = 24;

export interface LineSegment {
  text: string;
  /** 该段是否是命中词本身（渲染时套 <mark>） */
  match: boolean;
}

export interface LineView {
  segments: LineSegment[];
  /** 左侧是否被截断（渲染时补前导 …） */
  leadingEllipsis: boolean;
  /** 右侧是否被截断 */
  trailingEllipsis: boolean;
}

/** 大小写不敏感的首次出现位置（按字符而非字节，避免中文/emoji 被切坏） */
export function findMatchIndex(text: string, query: string): number {
  if (!query) return -1;
  return text.toLowerCase().indexOf(query.toLowerCase());
}

/**
 * 把命中行切分成段并窗口化。查不到命中词时（后端截断等边缘情况）原样返回整行，
 * 至少不会因为找不到而把整行弄丢。
 */
export function splitMatchLine(text: string, query: string): LineView {
  const idx = findMatchIndex(text, query);
  if (idx < 0 || !query) {
    return { segments: [{ text, match: false }], leadingEllipsis: false, trailingEllipsis: false };
  }

  const chars = Array.from(text);
  // findMatchIndex 是 UTF-16 码元下标，query 长度也按码元算，转成字符下标再切
  const start = Array.from(text.slice(0, idx)).length;
  const len = Array.from(query).length;
  const end = start + len;

  const from = Math.max(0, start - MATCH_WINDOW_PAD);
  const to = Math.min(chars.length, end + MATCH_WINDOW_PAD);

  const segments: LineSegment[] = [];
  if (from > 0) {
    segments.push({ text: "…", match: false });
  }
  const before = chars.slice(from, start).join("");
  if (before) segments.push({ text: before, match: false });
  segments.push({ text: chars.slice(start, end).join(""), match: true });
  const after = chars.slice(end, to).join("");
  if (after) segments.push({ text: after, match: false });
  if (to < chars.length) {
    segments.push({ text: "…", match: false });
  }

  return { segments, leadingEllipsis: from > 0, trailingEllipsis: to < chars.length };
}
