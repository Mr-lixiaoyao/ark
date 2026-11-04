/**
 * 文件树的键盘导航：只做「从可见行列表算出下一个动作」的纯逻辑。
 *
 * 行列表由组件从 DOM 读（data-path 顺序），而不是从 childrenMap 推——
 * 紧凑折叠（A/B/C 合并成一行）会让状态树与实际可见行对不上。
 */
export interface NavRow {
  path: string;
  name: string;
  kind: "dir" | "file";
  depth: number;
  expanded: boolean;
}

export type NavKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Home" | "End";

/** focus=移动选中/焦点；expand/collapse=在当前位置展开或收起（焦点不动） */
export type NavAction = { type: "focus" | "expand" | "collapse"; path: string } | null;

export function navTarget(rows: NavRow[], currentPath: string, key: NavKey): NavAction {
  if (rows.length === 0) return null;
  const i = rows.findIndex((r) => r.path === currentPath);
  const first = rows[0];
  const last = rows[rows.length - 1];

  switch (key) {
    case "Home":
      return first.path === currentPath ? null : { type: "focus", path: first.path };
    case "End":
      return last.path === currentPath ? null : { type: "focus", path: last.path };
    case "ArrowUp":
      // 当前行已不可见（刚折叠/删除）：从末行开始，别原地不动
      if (i < 0) return { type: "focus", path: last.path };
      return i === 0 ? null : { type: "focus", path: rows[i - 1].path };
    case "ArrowDown":
      if (i < 0) return { type: "focus", path: first.path };
      return i === rows.length - 1 ? null : { type: "focus", path: rows[i + 1].path };
    case "ArrowLeft": {
      if (i < 0) return null;
      const row = rows[i];
      if (row.kind === "dir" && row.expanded) return { type: "collapse", path: row.path };
      if (row.depth === 0) return null;
      for (let j = i - 1; j >= 0; j--) {
        if (rows[j].depth < row.depth) return { type: "focus", path: rows[j].path };
      }
      return null;
    }
    case "ArrowRight": {
      if (i < 0) return null;
      const row = rows[i];
      if (row.kind !== "dir") return null;
      if (!row.expanded) return { type: "expand", path: row.path };
      const next = rows[i + 1];
      return next && next.depth > row.depth ? { type: "focus", path: next.path } : null;
    }
    default:
      return null;
  }
}

/**
 * 首字母跳转：从当前行往后找第一个名字匹配的行，到末尾绕回开头
 * （绕回来时包含当前行本身，这样连按同一字母能停在原地而不是卡在空转）。
 */
export function typeAheadJump(rows: NavRow[], currentPath: string, buffer: string): string | null {
  const q = buffer.toLowerCase();
  if (!q || rows.length === 0) return null;
  const i = rows.findIndex((r) => r.path === currentPath);
  const start = i < 0 ? 0 : i;
  for (let k = 1; k <= rows.length; k++) {
    const row = rows[(start + k) % rows.length];
    if (row.name.toLowerCase().startsWith(q)) return row.path;
  }
  return null;
}
