import { memo } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { ProjectInfo } from "../api";
import { FolderIcon } from "./Sidebar";
import { useT } from "../i18n";

interface Props {
  projects: ProjectInfo[];
  selectedId: number | null;
  activeProjectId: number | null;
  busy: boolean;
  updates: Record<number, number>;
  onSelect: (p: ProjectInfo) => void;
  onOpen: (p: ProjectInfo) => void;
  onAdd: () => void;
  onRemove: (p: ProjectInfo) => void;
}

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

const PlusIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>
);
const RevealIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M7 17 17 7" />
    <path d="M8 7h9v9" />
  </svg>
);
const CloseIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);

function subText(
  p: ProjectInfo,
  t: (k: string, v?: Record<string, string | number>) => string,
): string {
  if (!p.exists) return t("proj.notExist");
  if (!p.is_git) return t("proj.notGit");
  const parts = [p.branch ?? "HEAD"];
  if (p.dirty_count > 0) parts.push(t("proj.dirtyCount", { n: p.dirty_count }));
  return parts.join(" · ");
}

export const ProjectList = memo(function ProjectList({
  projects,
  selectedId,
  activeProjectId,
  busy,
  updates,
  onSelect,
  onOpen,
  onAdd,
  onRemove,
}: Props) {
  const t = useT();
  return (
    <>
      <div className="side-section">
        <span className="side-section-label">{t("proj.section")}</span>
        <button className="icon-btn" title={t("proj.add")} aria-label={t("proj.add")} onClick={onAdd}>
          <PlusIcon />
        </button>
      </div>
      <div className="sidebar-body">
        {busy && projects.length === 0 ? (
          <div className="sidebar-hint">{t("proj.loading")}</div>
        ) : projects.length === 0 ? (
          <div className="sidebar-empty">
            <p>{t("proj.empty")}</p>
            <p className="sidebar-hint">{t("proj.emptyHint")}</p>
            <button className="btn primary" onClick={onAdd}>
              {t("proj.add")}
            </button>
          </div>
        ) : (
          projects.map((p) => (
            <div
              key={p.id}
              className={`project-card ${p.id === selectedId ? "selected" : ""} ${p.id === activeProjectId ? "active" : ""}`}
              role="button"
              tabIndex={0}
              aria-pressed={p.id === selectedId}
              onClick={() => onSelect(p)}
              onDoubleClick={() => onOpen(p)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  onOpen(p);
                } else if (e.key === " ") {
                  e.preventDefault();
                  onSelect(p);
                }
              }}
              title={`${p.path}\n${t("proj.cardTitle")}`}
            >
              <div className="project-row">
                <span className="project-icon">
                  <FolderIcon size={15} />
                </span>
                <span className="project-name">{p.name}</span>
                {p.id === selectedId && (
                  <span className="project-inspecting-badge">{t("proj.inspecting")}</span>
                )}
                {p.id === activeProjectId && (
                  <span className="project-active-badge" title={t("proj.activeTitle")}>
                    <span className="project-active-dot" aria-hidden="true" />
                    {t("proj.active")}
                  </span>
                )}
                {updates[p.id] > 0 && (
                  <span className="tag remote" title={t("proj.remoteBehind", { n: updates[p.id] })}>
                    <span className="tag-dot" />
                  </span>
                )}
                <span className="project-actions">
                  <button
                    className="icon-btn"
                    title={t("tree.reveal")}
                    aria-label={t("tree.reveal")}
                    onClick={(e) => {
                      e.stopPropagation();
                      void revealItemInDir(p.path);
                    }}
                  >
                    <RevealIcon />
                  </button>
                  <button
                    className="icon-btn danger"
                    title={t("proj.removeTitle")}
                    aria-label={t("proj.removeTitle")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemove(p);
                    }}
                  >
                    <CloseIcon />
                  </button>
                </span>
              </div>
              <div className="project-sub">
                <span className={`project-sub-text ${!p.exists ? "git-conflicts" : ""}`}>
                  {subText(p, t)}
                </span>
              </div>
            </div>
          ))
        )}
      </div>
    </>
  );
});
