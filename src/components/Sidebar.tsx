import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "../i18n";

export type View = "projects" | "explorer" | "git";

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export function FolderIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </svg>
  );
}

function HomeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V21h14V9.5" />
      <path d="M9 21v-6h6v6" />
    </svg>
  );
}

function FilesIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
      <path d="M14 2v6h6" />
      <path d="M9 13h6" />
      <path d="M9 17h6" />
    </svg>
  );
}

function GitIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <circle cx="6" cy="6" r="2.2" />
      <circle cx="6" cy="18" r="2.2" />
      <circle cx="18" cy="9" r="2.2" />
      <path d="M6 8.2v7.6" />
      <path d="M18 11.2c0 3-3.5 4.6-9 4.8" />
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

export function CollapseIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M9.5 4v16" />
      {collapsed ? <path d="m13 10 2 2-2 2" /> : <path d="m15 10-2 2 2 2" />}
    </svg>
  );
}

interface Props {
  view: View;
  hasProject: boolean;
  collapsed: boolean;
  /** 侧栏宽度 px（可拖拽调整） */
  sidebarWidth: number;
  onSidebarWidthChange: (w: number) => void;
  onViewChange: (v: View) => void;
  onToggleCollapse: () => void;
  onOpenSettings: () => void;
  onCheckRemotes: () => void;
  /** 侧栏主体内容（项目列表 / 文件树 / 变更视图） */
  children: ReactNode;
}

/** 侧栏最小宽度 px（App 读取持久化宽度时按同一边界夹） */
export const SIDEBAR_MIN = 180;

/**
 * 宽度上限只保证右侧主区还留得住，不再设固定天花板（原 480 上限让宽屏拉不开）。
 * 指针本身出不了窗口，所以真正的硬上限就是窗口宽。
 */
export const sidebarMaxWidth = () => Math.max(SIDEBAR_MIN, window.innerWidth - 160);

/** 拖拽与读取持久化值共用同一套夹取，避免两处判据不一致 */
export const clampSidebarWidth = (w: number) =>
  Math.min(sidebarMaxWidth(), Math.max(SIDEBAR_MIN, w));

export function Sidebar({
  view,
  hasProject,
  collapsed,
  sidebarWidth,
  onSidebarWidthChange,
  onViewChange,
  onToggleCollapse,
  onOpenSettings,
  onCheckRemotes,
  children,
}: Props) {
  const t = useT();
  // 拖拽手柄：按下记录起点，移动过程只写 DOM 宽度（不进 React state），松手才提交一次宽度。
  // 逐帧 onWidthChange 会让 App 整棵树重渲染（文件树/Monaco/终端）+ 每帧写一遍 SQLite，
  // 拖动立刻掉帧；VS Code 的 sash 同样是只动 DOM、松手才落库。
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const liveWidth = useRef(sidebarWidth);
  const frameRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const onResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragRef.current = { startX: e.clientX, startW: sidebarWidth };
      liveWidth.current = sidebarWidth;
      setDragging(true);
    },
    [sidebarWidth],
  );
  // rAF 合帧：一个刷新周期最多排一次布局，鼠标事件再密也不做无用功
  const applyWidth = useCallback((w: number) => {
    liveWidth.current = w;
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      const el = wrapRef.current;
      if (el) el.style.width = `${liveWidth.current}px`;
    });
  }, []);
  const onResizeMove = useCallback(
    (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      applyWidth(clampSidebarWidth(d.startW + (e.clientX - d.startX)));
    },
    [applyWidth],
  );
  const onResizeEnd = useCallback(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    const moved = dragRef.current !== null;
    dragRef.current = null;
    setDragging(false);
    if (moved) onSidebarWidthChange(liveWidth.current);
  }, [onSidebarWidthChange]);
  useEffect(
    () => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    },
    [],
  );

  // 拖动期间全局监听（handle 只在 mousedown 后启用，松开即停）
  useEffect(() => {
    if (!dragging) return;
    window.addEventListener("mousemove", onResizeMove);
    window.addEventListener("mouseup", onResizeEnd);
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    return () => {
      window.removeEventListener("mousemove", onResizeMove);
      window.removeEventListener("mouseup", onResizeEnd);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
  }, [dragging, onResizeMove, onResizeEnd]);

  if (collapsed) {
    // 折叠态：VSCode 式图标栏
    return (
      <div className="sidebar-wrap collapsed">
        <aside className="rail">
          <div className="rail-top">
            <button className="icon-btn" title={t("nav.expand")} onClick={onToggleCollapse}>
              <CollapseIcon collapsed />
            </button>
          </div>
          <nav className="rail-nav">
            <button
              className={`rail-item ${view === "projects" ? "active" : ""}`}
              title={t("nav.projects")}
              onClick={() => onViewChange("projects")}
            >
              <HomeIcon />
            </button>
            <button
              className={`rail-item ${view === "explorer" ? "active" : ""}`}
              title={t("nav.explorer")}
              disabled={!hasProject}
              onClick={() => onViewChange("explorer")}
            >
              <FilesIcon />
            </button>
            <button
              className={`rail-item ${view === "git" ? "active" : ""}`}
              title={t("nav.git")}
              disabled={!hasProject}
              onClick={() => onViewChange("git")}
            >
              <GitIcon />
            </button>
          </nav>
          <div className="rail-bottom">
            <button className="rail-item" title={t("nav.settings")} onClick={onOpenSettings}>
              <SettingsIcon />
            </button>
            <button className="rail-item" title={t("nav.checkRemotes")} onClick={onCheckRemotes}>
              <RefreshIcon />
            </button>
          </div>
        </aside>
      </div>
    );
  }

  return (
    <div
      ref={wrapRef}
      className={`sidebar-wrap ${dragging ? "dragging" : ""}`}
      style={{ width: sidebarWidth }}
    >
      <aside className="sidebar">
        {/* 折叠侧栏用 ⌘B 或标题栏布局开关，顶部不再占独立品牌/按钮行 */}
        <nav className="side-nav">
          <button
            className={`side-nav-item ${view === "projects" ? "active" : ""}`}
            onClick={() => onViewChange("projects")}
          >
            <HomeIcon />
            {t("nav.projects")}
          </button>
          <button
            className={`side-nav-item ${view === "explorer" ? "active" : ""}`}
            onClick={() => onViewChange("explorer")}
            disabled={!hasProject}
            style={!hasProject ? { opacity: 0.4, cursor: "default" } : undefined}
            title={hasProject ? t("nav.explorerHint") : t("nav.needProject")}
          >
            <FilesIcon />
            {t("nav.explorer")}
          </button>
          <button
            className={`side-nav-item ${view === "git" ? "active" : ""}`}
            onClick={() => onViewChange("git")}
            disabled={!hasProject}
            style={!hasProject ? { opacity: 0.4, cursor: "default" } : undefined}
            title={hasProject ? t("nav.gitHint") : t("nav.needProject")}
          >
            <GitIcon />
            {t("nav.git")}
          </button>
        </nav>

        <div className="sidebar-content">{children}</div>

        <div className="sidebar-footer">
          <button className="sidebar-footer-btn" onClick={onOpenSettings}>
            <SettingsIcon />
            {t("nav.settings")}
          </button>
          <button className="icon-btn" title={t("nav.checkRemotes")} onClick={onCheckRemotes}>
            <RefreshIcon />
          </button>
        </div>
      </aside>
      {/* 右侧拖拽手柄：拉宽侧栏让深层目录显示完整文件名 */}
      <span className="drag-handle" onMouseDown={onResizeStart} data-dragging={dragging || undefined} />
    </div>
  );
}
