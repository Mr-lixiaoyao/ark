/** 通用折叠箭头（VS Code 风格）：展开时旋转 90°，配合 .chevron CSS 过渡 */
export function Chevron({
  open = false,
  size = 16,
  className,
}: {
  open?: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={`chevron ${open ? "open" : ""} ${className ?? ""}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M6 4l4 4-4 4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 勾选图标：下拉/分支列表的选中态（替代字符 ✓，与其他 SVG 图标统一） */
export function CheckIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.5 8.5l3 3 6-7"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 全部折叠图标：两个向左的箭头 */
export function CollapseAllIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 3 4 7.5 8 12M13.5 3 9.5 7.5l4 4.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
