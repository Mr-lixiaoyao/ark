import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { ProjectInfo } from "../api";
import { FolderIcon } from "./Sidebar";
import { useT } from "../i18n";

interface Props {
  projects: ProjectInfo[];
  selectedId: number | null;
  busy: boolean;
  updates: Record<number, number>;
  onSelect: (p: ProjectInfo) => void;
  onOpen: (p: ProjectInfo) => void;
  onAdd: () => void;
  onRemove: (p: ProjectInfo) => void;
}

function subText(
  p: ProjectInfo,
  t: (k: string, v?: Record<string, string | number>) => string,
): string {
  if (!p.exists) return t("proj.notExist");
  if (!p.is_git) return t("proj.notGit");
  const parts = [`⑂ ${p.branch ?? "HEAD"}`];
  if (p.dirty_count > 0) parts.push(t("proj.dirtyCount", { n: p.dirty_count }));
  return parts.join(" · ");
}

export function ProjectList({
  projects,
  selectedId,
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
        <button className="icon-btn" title={t("proj.add")} onClick={onAdd}>
          ＋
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
              className={`project-card ${p.id === selectedId ? "selected" : ""}`}
              onClick={() => onSelect(p)}
              onDoubleClick={() => onOpen(p)}
              title={`${p.path}\n${t("proj.cardTitle")}`}
            >
              <div className="project-row">
                <span className="project-icon">
                  <FolderIcon size={15} />
                </span>
                <span className="project-name">{p.name}</span>
                {updates[p.id] > 0 && (
                  <span className="tag remote" title={t("proj.remoteBehind", { n: updates[p.id] })}>
                    ●
                  </span>
                )}
                <span className="project-actions">
                  <button
                    className="icon-btn"
                    title={t("tree.reveal")}
                    onClick={(e) => {
                      e.stopPropagation();
                      void revealItemInDir(p.path);
                    }}
                  >
                    ↗
                  </button>
                  <button
                    className="icon-btn danger"
                    title={t("proj.removeTitle")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemove(p);
                    }}
                  >
                    ×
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
}
