import { useId } from "react";

/** 统一的实心渐变文件夹图标：SSH 主机库、项目列表、远程文件树共用。 */
export function FolderIcon({ size = 14 }: { size?: number }) {
  const gradientId = `folder-gradient-${useId().replace(/:/g, "")}`;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--folder-fill-hi)" />
          <stop offset="0.55" stopColor="var(--folder-fill)" />
          <stop offset="1" stopColor="var(--folder-fill)" />
        </linearGradient>
      </defs>
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" fill={`url(#${gradientId})`} />
    </svg>
  );
}
