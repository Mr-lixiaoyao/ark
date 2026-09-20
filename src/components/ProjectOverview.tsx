import { memo, useCallback, useEffect, useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { gitLog, gitPull, gitPush, gitPushUpstream, gitStatus, type GitLogEntry, type GitStatus, type ProjectInfo } from "../api";
import { withCredentialGuide } from "../gitAuth";
import type { AskFn } from "./QuickInput";
import { useT } from "../i18n";
import { changeLetter, changeTone } from "../git-status-badge";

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

/** 分支图标（与 StatusBar 统一的 stroke 风格） */
function BranchIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <circle cx="6" cy="6" r="2.2" />
      <circle cx="6" cy="18" r="2.2" />
      <circle cx="18" cy="9" r="2.2" />
      <path d="M6 8.2v7.6" />
      <path d="M18 11.2c0 3-3.5 4.6-9 4.8" />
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

function CloneIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M12 3v11" />
      <path d="m7 10 5 5 5-5" />
      <path d="M4 21h16" />
    </svg>
  );
}

interface Props {
  project: ProjectInfo | null;
  isActive: boolean;
  onEnter: (p: ProjectInfo) => void;
  onAdd: () => void;
  /** 从远程地址克隆项目（App 提供完整流程） */
  onClone: () => void;
  /** 克隆进行中（卡片显示进度并禁用） */
  cloning?: boolean;
  onToast: (msg: string) => void;
  /** 拉取/推送等操作完成后刷新徽标与文件树（App 提供） */
  onGitChanged?: () => void;
  /** 顶部询问弹层（发布分支引导用；Tauri macOS 无 window.prompt/confirm） */
  ask: AskFn;
}

export const ProjectOverview = memo(function ProjectOverview({ project, isActive, onEnter, onAdd, onClone, cloning, onToast, onGitChanged, ask }: Props) {
  const t = useT();
  const KIND_LABEL: Record<string, string> = {
    added: t("git.kindAdded"),
    modified: t("git.kindModified"),
    deleted: t("git.kindDeleted"),
    renamed: t("git.kindRenamed"),
    conflict: t("git.kindConflict"),
    typechange: t("git.kindTypechange"),
  };
  // 状态字母（A/M/D/R/C/T）：等宽小字标记，替代彩色字符图标
  const KIND_LETTER: Record<string, string> = {
    added: "A",
    modified: "M",
    deleted: "D",
    renamed: "R",
    conflict: "C",
    typechange: "T",
  };
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [logs, setLogs] = useState<GitLogEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  /** 进行中的 git 操作（拉取/推送），未选中项目时自动复位 */
  const [op, setOp] = useState<"pull" | "push" | null>(null);

  /// 已打开项目的总览页可直接拉取/推送；仅查看其他项目时保持只读。
  /// 认证失败时引导录入凭据（存系统钥匙串）并自动重试一次
  const doOp = async (kind: "pull" | "push") => {
    if (!project || !project.is_git || !isActive || op) return;
    const ctx = { projectPath: project.path, ask, onToast, t };
    if (kind === "push" && status?.branch && !status.upstream_configured) {
      // 分支尚未发布：VSCode 式引导确认，而不是静默设置默认上游
      const ok = await ask({
        title: t("git.publishPrompt", { branch: status.branch }),
        okText: t("git.publish"),
      });
      if (ok === null) return;
      try {
        setOp(kind);
        const out = await withCredentialGuide(() => gitPushUpstream(project.path), ctx);
        onToast(`${t("git.pushUpstreamDone")}${out ? ` — ${out}` : ""}`);
      } catch (e) {
        onToast(String(e));
      } finally {
        await load();
        onGitChanged?.();
        setOp(null);
      }
      return;
    }
    try {
      setOp(kind);
      const out = await withCredentialGuide(
        kind === "pull" ? () => gitPull(project.path) : () => gitPush(project.path),
        ctx,
      );
      onToast(`${kind === "pull" ? t("git.pullDone") : t("git.pushDone")}${out ? ` — ${out}` : ""}`);
    } catch (e) {
      onToast(String(e));
    } finally {
      await load();
      onGitChanged?.();
      setOp(null);
    }
  };

  // 只用原始值做依赖：project 对象身份随徽标刷新变化，若依赖整个对象会导致
  // 每次徽标刷新都重查状态并整页闪"加载中"
  const projectPath = project?.path ?? null;
  const isGit = project?.is_git ?? false;

  // 整页 loading 只在首次加载（无旧数据）时展示；拉取/推送后的刷新保留旧内容
  // 原地更新，避免每次操作整页闪"加载中"
  const hasDataRef = useRef(false);
  const load = useCallback(async () => {
    if (!projectPath || !isGit) {
      hasDataRef.current = false;
      setStatus(null);
      setLogs(null);
      return;
    }
    try {
      if (!hasDataRef.current) setLoading(true);
      const [st, lg] = await Promise.all([gitStatus(projectPath), gitLog(projectPath, 8)]);
      hasDataRef.current = true;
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

  // 切换选中项目时复位进行中的操作状态。
  // 必须只用 path 做依赖：project 对象身份随徽标定时刷新变化，
  // 若依赖整个对象会把进行中的 pull/push 误复位，允许用户重复触发并发操作
  useEffect(() => {
    setOp(null);
  }, [projectPath]);

  if (!project) {
    return (
      <div className="project-overview">
        <div className="overview-inner" style={{ margin: "auto" }}>
          <div className="ov-hero">
            <div className="ov-hero-title">{t("ov.welcome")}</div>
            <div className="ov-hero-sub">{t("ov.welcomeSub")}</div>
          </div>
          <div className="quick-cards" style={{ maxWidth: 320, margin: "0 auto", width: "100%" }}>
            <button className="quick-card" onClick={onAdd}>
              <span className="quick-card-icon">
                <PlusIcon />
              </span>
              <span className="quick-card-label">{t("proj.add")}</span>
              <span className="quick-card-desc">{t("ov.addDesc")}</span>
            </button>
            <button className="quick-card" onClick={onClone} disabled={cloning}>
              <span className="quick-card-icon">
                <CloneIcon />
              </span>
              <span className="quick-card-label">{cloning ? t("ov.cloning") : t("ov.clone")}</span>
              <span className="quick-card-desc">{t("ov.cloneDesc")}</span>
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
            <span className="quick-card-label">{t(isActive ? "ov.returnToFiles" : "ov.openProject")}</span>
            <span className="quick-card-desc">{t(isActive ? "ov.returnToFilesDesc" : "ov.enterDesc")}</span>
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
          <button className="quick-card" onClick={onClone} disabled={cloning}>
            <span className="quick-card-icon">
              <CloneIcon />
            </span>
            <span className="quick-card-label">{cloning ? t("ov.cloning") : t("ov.clone")}</span>
            <span className="quick-card-desc">{t("ov.cloneDesc")}</span>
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
                    disabled={!isActive || op !== null}
                    onClick={() => void doOp("pull")}
                    title={t(isActive ? "git.pull" : "ov.openForGitOps")}
                  >
                    {op === "pull" ? t("ov.pulling") : t("git.pull")}
                  </button>
                  <button
                    className="ov-git-btn"
                    disabled={!isActive || op !== null}
                    onClick={() => void doOp("push")}
                    title={t(isActive ? "git.push" : "ov.openForGitOps")}
                  >
                    {op === "push" ? t("ov.pushing") : t("git.push")}
                  </button>
                </div>
              </div>
              {!isActive && <div className="ov-git-readonly-hint">{t("ov.gitReadonlyHint")}</div>}
              {status && (
                <div className="overview-stats">
                  <span className="tag branch">
                    <BranchIcon />
                    {status.branch ?? "HEAD"}
                  </span>
                  {status.upstream && (
                    <span className="tag">
                      {t("ov.tracking", { up: status.upstream, a: status.ahead, b: status.behind })}
                    </span>
                  )}
                  {status.conflicts > 0 && <span className="tag warn">{t("ov.conflicts", { n: status.conflicts })}</span>}
                  {status.behind > 0 && (
                    <span className="tag remote">
                      <span className="tag-dot" />
                      {t("ov.remoteAhead", { n: status.behind })}
                    </span>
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
                        className={`git-letter git-letter-${changeTone(f)}`}
                        title={`${f.staged ? t("ov.staged") : t("ov.unstaged")} · ${KIND_LABEL[f.kind] ?? f.kind}`}
                      >
                        {changeLetter(f) || (KIND_LETTER[f.kind] ?? "M")}
                      </span>
                      <span className="git-file-name" title={f.path}>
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
});
