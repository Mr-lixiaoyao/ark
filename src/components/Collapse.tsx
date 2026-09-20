import type { CSSProperties, ReactNode } from "react";

/**
 * 折叠容器：内容保持挂载，靠 CSS 的 grid-template-rows `0fr ↔ 1fr` 过渡做展开/收起动画
 * （不需要 JS 量高度，内容变化也不会跳）。折叠时内部延迟隐藏（见 .gv-collapse-inner 的
 * visibility 过渡），避免 Tab 焦点落进看不见的内容里。
 */
export function Collapse({
  open,
  children,
  innerStyle,
}: {
  open: boolean;
  children: ReactNode;
  /** 给内层用（例如提交详情需要按轨道宽度做缩进） */
  innerStyle?: CSSProperties;
}) {
  return (
    <div className={`gv-collapse ${open ? "open" : ""}`} aria-hidden={!open}>
      <div className="gv-collapse-inner" style={innerStyle}>
        {children}
      </div>
    </div>
  );
}
