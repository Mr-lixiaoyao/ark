import { useCallback, useEffect, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { gitLog, gitPull, gitPush, gitPushUpstream, gitStatus, type GitLogEntry, type GitStatus, type ProjectInfo } from "../api";
import type { AskFn } from "./QuickInput";
import { useT } from "../i18n";

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

function EnterIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
      <path d="m10 17 5-5-5-5" />
      <path d="M15 12H3" />
    </svg>
  );
}

function RevealIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M7 17 17 7" />
      <path d="M8 7h9v9" />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </svg>
  );
}

interface Props {
  project: ProjectInfo | null;
  onEnter: (p: ProjectInfo) => void;
  onAdd: () => void;
  onToast: (msg: string) => void;
  /** 拉取/推送等操作完成后刷新徽标与文件树（App 提供） */
  onGitChanged?: () => void;
  /** 顶部询问弹层（发布分支引导用；Tauri macOS 无 window.prompt/confirm） */
  ask: AskFn;
}

export function ProjectOverview({ project, onEnter, onAdd, onToast, onGitChanged, ask }: Props) {
  const t = useT();
  const KIND_LABEL: Record<string, string> = {
    added: t("git.kindAdded"),
    modified: t("git.kindModified"),
    deleted: t("git.kindDeleted"),
    renamed: t("git.kindRenamed"),
    conflict: t("git.kindConflict"),
    typechange: t("git.kindTypechange"),
  };
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [logs, setLogs] = useState<GitLogEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  /** 进行中的 git 操作（拉取/推送），未选中项目时自动复位 */
  const [op, setOp] = useState<"pull" | "push" | null>(null);

  /// 总览页直接拉取/推送（不必进入项目）；完成后刷新状态、最近提交与徽标
  const doOp = async (kind: "pull" | "push") => {
    if (!project || !project.is_git || op) return;
    if (kind === "push" && status?.branch && !status.upstream_configured) {
      // 分支尚未发布：VSCode 式引导确认，而不是静默设置默认上游
      const ok = await ask({
        title: t("git.publishPrompt", { branch: status.branch }),
        okText: t("git.publish"),
      });
      if (ok === null) return;
      try {
        setOp(kind);
        const out = await gitPushUpstream(project.path);
        onToast(`${t("git.pushUpstreamDone")}${out ? ` — ${out}` : ""}`);
        await load();
        onGitChanged?.();
      } catch (e) {
        onToast(String(e));
      } finally {
        setOp(null);
      }
      return;
    }
    try {
      setOp(kind);
      const out = kind === "pull" ? await gitPull(project.path) : await gitPush(project.path);
      onToast(`${kind === "pull" ? t("git.pullDone") : t("git.pushDone")}${out ? ` — ${out}` : ""}`);
      await load();
      onGitChanged?.();
    } catch (e) {
      onToast(String(e));
    } finally {
      setOp(null);
    }
  };

  // 只用原始值做依赖：project 对象身份随徽标刷新变化，若依赖整个对象会导致
  // 每次徽标刷新都重查状态并整页闪"加载中"
  const projectPath = project?.path ?? null;
  const isGit = project?.is_git ?? false;

  const load = useCallback(async () => {
    if (!projectPath || !isGit) {
      setStatus(null);
      setLogs(null);
      return;
    }
    try {
      setLoading(true);
      const [st, lg] = await Promise.all([gitStatus(projectPath), gitLog(projectPath, 8)]);
      setStatus(st);
      setLogs(lg);
    } catch (e) {
      onToast(String(e));
      setStatus(null);
      setLogs(null);
    } finally {
      setLoading(false);
    }
  }, [projectPath, isGit, onToast]);

  useEffect(() => {
    void load();
  }, [load]);

  // 切换选中项目时复位进行中的操作状态
  useEffect(() => {
    setOp(null);
  }, [project]);

  if (!project) {
    return (
      <div className="project-overview">
        <div className="overview-inner" style={{ margin: "auto" }}>
          <div className="ov-hero">
            <div className="ov-hero-title">{t("ov.welcome")}</div>
            <div className="ov-hero-sub">{t("ov.welcomeSub")}</div>
          </div>
          <div className="quick-cards" style={{ maxWidth: 200, margin: "0 auto", width: "100%" }}>
            <button className="quick-card" onClick={onAdd}>
              <span className="quick-card-icon">
                <PlusIcon />
              </span>
              <span className="quick-card-label">{t("proj.add")}</span>
              <span className="quick-card-desc">{t("ov.addDesc")}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="project-overview">
      <div className="overview-inner">
        <div className="ov-hero">
          <div className="ov-hero-title">{t("ov.heroTitle", { name: project.name })}</div>
          <div className="ov-hero-sub" title={project.path}>
            {project.path}
          </div>
        </div>

        <div className="quick-cards">
          <button className="quick-card" onClick={() => onEnter(project)}>
            <span className="quick-card-icon">
              <EnterIcon />
            </span>
            <span className="quick-card-label">{t("ov.enter")}</span>
            <span className="quick-card-desc">{t("ov.enterDesc")}</span>
          </button>
          <button className="quick-card" onClick={() => void revealItemInDir(project.path)}>
            <span className="quick-card-icon">
              <RevealIcon />
            </span>
            <span className="quick-card-label">{t("tree.reveal")}</span>
            <span className="quick-card-desc">{t("ov.revealDesc")}</span>
          </button>
          <button className="quick-card" onClick={() => void load()} disabled={!project.is_git || loading}>
            <span className="quick-card-icon">
              <RefreshIcon />
            </span>
            <span className="quick-card-label">{t("ov.refreshGit")}</span>
            <span className="quick-card-desc">{t("ov.refreshGitDesc")}</span>
          </button>
        </div>

        {!project.is_git ? (
          <div className="sidebar-hint">{t("ov.notGit")}</div>
        ) : loading ? (
          <div className="sidebar-hint">{t("tree.loading")}</div>
        ) : (
          <>
            <div className="overview-section">
              <div className="ov-git-head">
                <div className="overview-section-title">{t("ov.gitStatus")}</div>
                <div className="ov-git-actions">
                  <button
                    className="ov-git-btn"
                    disabled={op !== null}
                    onClick={() => void doOp("pull")}
                    title={t("git.pull")}
                  >
                    {op === "pull" ? t("ov.pulling") : t("git.pull")}
                  </button>
                  <button
                    className="ov-git-btn"
                    disabled={op !== null}
                    onClick={() => void doOp("push")}
                    title={t("git.push")}
                  >
                    {op === "push" ? t("ov.pushing") : t("git.push")}
                  </button>
                </div>
              </div>
              {status && (
                <div className="overview-stats">
                  <span className="tag branch">⑂ {status.branch ?? "HEAD"}</span>
                  {status.upstream && (
                    <span className="tag">
                      {t("ov.tracking", { up: status.upstream, a: status.ahead, b: status.behind })}
                    </span>
                  )}
                  {status.conflicts > 0 && <span className="tag warn">{t("ov.conflicts", { n: status.conflicts })}</span>}
                  {status.behind > 0 && (
                    <span className="tag remote">● {t("ov.remoteAhead", { n: status.behind })}</span>
                  )}
                  {!status.upstream && <span className="tag">{t("ov.noUpstream")}</span>}
                </div>
              )}
            </div>

            <div className="overview-section">
              <div className="overview-section-title">
                {t("ov.changes")}{status && status.files.length > 0 ? `（${status.files.length}）` : ""}
              </div>
              {!status || status.files.length === 0 ? (
                <div className="sidebar-hint">{t("ov.clean")}</div>
              ) : (
                <div className="overview-card overview-files">
                  {status.files.slice(0, 30).map((f) => (
                    <div key={`${f.staged}-${f.path}`} className="overview-file">
                      <span
                        className={`git-file-kind ${f.staged ? "git-kind-staged" : "git-kind-worktree"}`}
                        title={`${f.staged ? t("ov.staged") : t("ov.unstaged")} · ${KIND_LABEL[f.kind] ?? f.kind}`}
                      >
                        {f.staged ? "＋" : "·"}
                      </span>
                      <span className={`git-file-name ${f.staged ? "git-status-staged" : "git-status-worktree"}`} title={f.path}>
                        {f.path}
                      </span>
                    </div>
                  ))}
                  {status.files.length > 30 && (
                    <div className="sidebar-hint">{t("ov.moreFiles", { n: status.files.length - 30 })}</div>
                  )}
                </div>
              )}
            </div>

            <div className="overview-section">
              <div className="overview-section-title">{t("ov.recent")}</div>
              {!logs || logs.length === 0 ? (
                <div className="sidebar-hint">{t("ov.noCommits")}</div>
              ) : (
                <div className="overview-card overview-log">
                  {logs.map((l) => (
                    <div key={l.short_id} className="git-log-item" title={l.message}>
                      <span className="git-log-id">{l.short_id}</span>
                      <span className="git-log-msg">{l.message}</span>
                      <span className="git-log-meta">
                        {l.author} · {new Date(l.time * 1000).toLocaleString().slice(0, 16)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="overview-foot">
              <span className="dim">{t("ov.footHint")}</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
