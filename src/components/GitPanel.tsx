import { useCallback, useEffect, useRef, useState } from "react";
import {
  generateCommitMessage,
  gitAddRemote,
  gitCommit,
  gitCreateBranch,
  gitDeleteBranch,
  gitDiscard,
  gitFetch,
  gitLog,
  gitPull,
  gitPush,
  gitPushUpstream,
  gitRemotes,
  gitRemoveRemote,
  gitRenameBranch,
  gitSetRemoteUrl,
  gitStage,
  gitStatus,
  gitUndoCommit,
  gitUnstage,
  type GitLogEntry,
  type GitRemote,
  type GitStatus,
  type ProjectInfo,
} from "../api";
import { useT } from "../i18n";
import type { AskFn } from "./QuickInput";

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

const PlusIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>
);
const MinusIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M5 12h14" />
  </svg>
);
const UndoIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M3 7v6h6" />
    <path d="M21 17a9 9 0 0 0-15-6.7L3 13" />
  </svg>
);
const RefreshIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <path d="M21 3v6h-6" />
  </svg>
);
const MoreIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <circle cx="5" cy="12" r="1" fill="currentColor" />
    <circle cx="12" cy="12" r="1" fill="currentColor" />
    <circle cx="19" cy="12" r="1" fill="currentColor" />
  </svg>
);
const PencilIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
  </svg>
);

interface Props {
  project: ProjectInfo | null;
  onToast: (msg: string) => void;
  onGitChanged: () => void;
  /** 点击变更文件：在主编辑区打开 diff tab */
  onOpenDiff: (file: string) => void;
  /** 顶部询问弹层（window.prompt/confirm 不可用，输入与确认都走这里） */
  ask: AskFn;
}

interface FileRowProps {
  f: { path: string; staged: boolean; worktree: boolean; kind: string };
  busy: boolean;
  onOpenDiff: (file: string) => void;
  onStage: (file: string, stage: boolean) => void;
  onDiscard: (file: string) => void;
}

/** 变更行：路径分目录/文件名两段展示（目录变暗），hover 出现操作按钮 */
function FileRow({ f, busy, onOpenDiff, onStage, onDiscard }: FileRowProps) {
  const t = useT();
  const KIND_LABEL: Record<string, string> = {
    added: t("git.kindAdded"),
    modified: t("git.kindModified"),
    deleted: t("git.kindDeleted"),
    renamed: t("git.kindRenamed"),
    conflict: t("git.kindConflict"),
    typechange: t("git.kindTypechange"),
  };
  const idx = f.path.lastIndexOf("/");
  const dir = idx > 0 ? f.path.slice(0, idx + 1) : "";
  const base = idx > 0 ? f.path.slice(idx + 1) : f.path;
  const kind = f.staged ? "staged" : f.worktree ? "worktree" : "clean";
  return (
    <div className="gv-file" title={`${f.path}（${KIND_LABEL[f.kind] ?? f.kind}）\n${t("git.diffTitle")}`}>
      <span className={`git-file-kind git-kind-${kind}`}>
        {kind === "staged" ? "＋" : f.kind === "deleted" ? "－" : "·"}
      </span>
      <span className={`gv-file-name git-status-${kind}`} onClick={() => onOpenDiff(f.path)}>
        {dir && <span className="gv-file-dir">{dir}</span>}
        {base}
      </span>
      <span className="git-file-actions">
        {!f.staged && f.worktree && (
          <button
            className="icon-btn"
            title={t("git.discard")}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              onDiscard(f.path);
            }}
          >
            <UndoIcon />
          </button>
        )}
        <button
          className="icon-btn"
          title={f.staged ? t("git.unstage") : t("git.stage")}
          disabled={busy}
          onClick={(e) => {
            e.stopPropagation();
            onStage(f.path, !f.staged);
          }}
        >
          {f.staged ? <MinusIcon /> : <PlusIcon />}
        </button>
      </span>
    </div>
  );
}

export function GitPanel({ project, onToast, onGitChanged, onOpenDiff, ask }: Props) {
  const t = useT();
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [logs, setLogs] = useState<GitLogEntry[] | null>(null);
  const [remotes, setRemotes] = useState<GitRemote[] | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef<string | null>(null);
  const setBusyBoth = (v: string | null) => {
    busyRef.current = v;
    setBusy(v);
  };

  // 点击别处关闭 ⋯ 菜单
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menuOpen]);

  const loadStatus = useCallback(async () => {
    if (!project?.is_git) return;
    try {
      setLoading(true);
      setStatus(await gitStatus(project.path));
    } catch (e) {
      onToast(String(e));
    } finally {
      setLoading(false);
    }
  }, [project, onToast]);

  // 选中项目 / 项目 git 状态变化时刷新
  useEffect(() => {
    setStatus(null);
    setCommitMsg("");
    setLogs(null);
    setRemotes(null);
    if (project?.is_git) {
      void loadStatus();
    }
  }, [project?.id, project?.is_git, loadStatus]);

  const refreshAll = async () => {
    await loadStatus();
    onGitChanged();
  };

  const run = async (key: string, fn: () => Promise<string>, okPrefix: string) => {
    if (!project) return;
    setMenuOpen(false);
    try {
      setBusyBoth(key);
      const out = await fn();
      onToast(out ? `${okPrefix}：${out}` : okPrefix);
      await refreshAll();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const doStage = async (file: string, stage: boolean) => {
    if (!project) return;
    try {
      setBusyBoth(stage ? "stage" : "unstage");
      if (stage) {
        await gitStage(project.path, [file]);
      } else {
        await gitUnstage(project.path, [file]);
      }
      await refreshAll();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const doStageAll = async (stage: boolean) => {
    if (!project || !status) return;
    const files = (stage ? status.files.filter((f) => !f.staged) : status.files.filter((f) => f.staged)).map(
      (f) => f.path,
    );
    if (files.length === 0) return;
    try {
      setBusyBoth("stage");
      if (stage) {
        await gitStage(project.path, files);
      } else {
        await gitUnstage(project.path, files);
      }
      await refreshAll();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const doDiscard = async (files: string[], label: string) => {
    if (!project || files.length === 0) return;
    if ((await ask({ title: t("git.discardConfirm", { label }) })) === null) return;
    try {
      setBusyBoth("discard");
      const out = await gitDiscard(project.path, files);
      onToast(`${t("git.discarded")}${out ? `：${out}` : `：${label}`}`);
      await refreshAll();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const doCommit = async () => {
    if (!project || !commitMsg.trim()) return;
    try {
      setBusyBoth("commit");
      const out = await gitCommit(project.path, commitMsg.trim());
      setCommitMsg("");
      onToast(`${t("git.committed")}${out ? `：${out}` : ""}`);
      await refreshAll();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const doGenerate = async () => {
    if (!project || busy) return;
    if (staged.length === 0) {
      onToast(t("git.needStage"));
      return;
    }
    try {
      setBusyBoth("ai");
      setCommitMsg(await generateCommitMessage(project.path));
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const doSync = async () => {
    if (!project) return;
    setMenuOpen(false);
    try {
      setBusyBoth("sync");
      // 分支尚无上游时跳过拉取，直接推送（后端会自动设置上游）
      const pull = status?.upstream ? await gitPull(project.path) : "";
      const push = await gitPush(project.path);
      onToast(`${t("status.syncDone")}${pull ? ` — ${t("status.pullPart", { msg: pull })}` : ""}${push ? ` — ${t("status.pushPart", { msg: push })}` : ""}`);
      await refreshAll();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const doCreateBranch = async () => {
    if (!project) return;
    setMenuOpen(false);
    const vals = await ask({ title: t("git.newBranchPrompt"), fields: [{ placeholder: "feature/x" }] });
    const name = vals?.[0]?.trim();
    if (!name) return;
    try {
      setBusyBoth("branch");
      const out = await gitCreateBranch(project.path, name.trim());
      onToast(`${t("git.branchCreated", { name: name.trim() })}${out ? `：${out}` : ""}`);
      await refreshAll();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const doDeleteBranch = async () => {
    if (!project) return;
    setMenuOpen(false);
    const vals = await ask({ title: t("git.deleteBranchPrompt"), fields: [{ placeholder: "old-feature" }] });
    const name = vals?.[0]?.trim();
    if (!name) return;
    if ((await ask({ title: t("git.deleteBranchConfirm", { name }) })) === null) return;
    try {
      setBusyBoth("branch");
      const out = await gitDeleteBranch(project.path, name.trim());
      onToast(`${t("git.branchDeleted", { name: name.trim() })}${out ? `：${out}` : ""}`);
      await refreshAll();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const doUndoCommit = async () => {
    if (!project) return;
    setMenuOpen(false);
    if ((await ask({ title: t("git.undoConfirm") })) === null) return;
    try {
      setBusyBoth("undo");
      const out = await gitUndoCommit(project.path);
      onToast(`${t("git.undoDone")}${out ? `：${out}` : ""}`);
      await refreshAll();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const toggleLogs = async () => {
    setMenuOpen(false);
    if (logs) {
      setLogs(null);
      return;
    }
    if (!project) return;
    try {
      setLogs(await gitLog(project.path, 30));
    } catch (e) {
      onToast(String(e));
    }
  };

  // ===== 远程仓库管理 =====

  const reloadRemotes = async () => {
    if (!project) return;
    try {
      setRemotes(await gitRemotes(project.path));
    } catch (e) {
      onToast(String(e));
    }
  };

  const toggleRemotes = async () => {
    setMenuOpen(false);
    if (remotes) {
      setRemotes(null);
      return;
    }
    if (!project) return;
    await reloadRemotes();
  };

  const doAddRemote = async () => {
    if (!project) return;
    const vals = await ask({
      title: t("git.addRemote"),
      fields: [
        { label: t("git.remoteNameLabel"), initial: "origin", placeholder: "origin" },
        { label: t("git.remoteUrlLabel"), placeholder: "https://github.com/user/repo.git" },
      ],
    });
    const name = vals?.[0]?.trim();
    const url = vals?.[1]?.trim();
    if (!name || !url) return;
    try {
      setBusyBoth("remote");
      const out = await gitAddRemote(project.path, name, url);
      onToast(`${t("git.remoteAdded", { name })}${out ? `：${out}` : ""}`);
      await Promise.all([reloadRemotes(), refreshAll()]);
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const doRemoveRemote = async (name: string) => {
    if (!project) return;
    if ((await ask({ title: t("git.removeRemoteConfirm", { name }) })) === null) return;
    try {
      setBusyBoth("remote");
      const out = await gitRemoveRemote(project.path, name);
      onToast(`${t("git.remoteRemoved", { name })}${out ? `：${out}` : ""}`);
      await reloadRemotes();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const doSetRemoteUrl = async (name: string, current: string) => {
    if (!project) return;
    const vals = await ask({
      title: t("git.setUrlPrompt", { name }),
      fields: [{ label: t("git.remoteUrlLabel"), initial: current }],
    });
    const url = vals?.[0]?.trim();
    if (!url) return;
    try {
      setBusyBoth("remote");
      const out = await gitSetRemoteUrl(project.path, name, url.trim());
      onToast(`${t("git.remoteUrlSet", { name })}${out ? `：${out}` : ""}`);
      await reloadRemotes();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const doRenameBranch = async () => {
    if (!project) return;
    setMenuOpen(false);
    const vals = await ask({
      title: t("git.renameBranch"),
      fields: [
        { label: t("git.renameBranchPrompt"), initial: status?.branch ?? "" },
        { label: t("git.renameBranchNewLabel"), placeholder: "new-name" },
      ],
    });
    const old = vals?.[0]?.trim();
    const next = vals?.[1]?.trim();
    if (!old || !next) return;
    try {
      setBusyBoth("branch");
      const out = await gitRenameBranch(project.path, old, next);
      onToast(`${t("git.branchRenamed", { name: next })}${out ? `：${out}` : ""}`);
      await refreshAll();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  const staged = status?.files.filter((f) => f.staged) ?? [];
  const unstaged = status?.files.filter((f) => !f.staged) ?? [];

  if (!project) {
    return <div className="sidebar-hint gv-empty">{t("git.selectProject")}</div>;
  }
  if (!project.is_git) {
    return <div className="sidebar-hint gv-empty">{t("proj.notGit")}</div>;
  }

  return (
    <div className="git-view">
      <div className="gv-header">
        <span className="gv-title">{status && status.files.length > 0 ? t("git.count", { n: status.files.length }) : t("git.title")}</span>
        <span className="gv-actions">
          <button className="icon-btn" title={t("git.refresh")} onClick={() => void refreshAll()} disabled={busy !== null}>
            <RefreshIcon />
          </button>
          <div className="gv-menu-wrap" ref={menuRef}>
            <button
              className={`icon-btn ${menuOpen ? "active" : ""}`}
              title={t("git.more")}
              onClick={() => setMenuOpen((o) => !o)}
            >
              <MoreIcon />
            </button>
            {menuOpen && (
              <div className="gv-menu">
                <button className="gv-menu-item" disabled={busy !== null} onClick={() => void doSync()}>
                  {t("git.sync")}
                </button>
                <button
                  className="gv-menu-item"
                  disabled={busy !== null}
                  onClick={() => void run("pull", () => gitPull(project.path), t("git.pullDone"))}
                >
                  {t("git.pull")}
                </button>
                <button
                  className="gv-menu-item"
                  disabled={busy !== null}
                  onClick={() => void run("push", () => gitPush(project.path), t("git.pushDone"))}
                >
                  {t("git.push")}
                </button>
                <button
                  className="gv-menu-item"
                  disabled={busy !== null}
                  onClick={() => void run("push", () => gitPushUpstream(project.path), t("git.pushUpstreamDone"))}
                >
                  {t("git.pushUpstream")}
                </button>
                <button
                  className="gv-menu-item"
                  disabled={busy !== null}
                  onClick={() => void run("fetch", () => gitFetch(project.path), t("git.fetchDone"))}
                >
                  {t("git.fetch")}
                </button>
                <div className="gv-menu-sep" />
                <button className="gv-menu-item" onClick={() => void toggleRemotes()}>
                  {remotes ? t("git.hideRemotes") : t("git.remotes")}
                </button>
                <div className="gv-menu-sep" />
                <button className="gv-menu-item" disabled={busy !== null} onClick={() => void doCreateBranch()}>
                  {t("git.newBranch")}
                </button>
                <button className="gv-menu-item" disabled={busy !== null} onClick={() => void doRenameBranch()}>
                  {t("git.renameBranch")}
                </button>
                <button className="gv-menu-item" disabled={busy !== null} onClick={() => void doDeleteBranch()}>
                  {t("git.deleteBranch")}
                </button>
                <div className="gv-menu-sep" />
                <button className="gv-menu-item" disabled={busy !== null} onClick={() => void doUndoCommit()}>
                  {t("git.undoCommit")}
                </button>
                <button className="gv-menu-item" onClick={() => void toggleLogs()}>
                  {logs ? t("git.hideLog") : t("git.showLog")}
                </button>
              </div>
            )}
          </div>
        </span>
      </div>

      <div className="gv-meta">
        {status && (
          <>
            {status.upstream && (
              <span className="gv-meta-item">
                ↑{status.ahead} ↓{status.behind}
              </span>
            )}
            {status.conflicts > 0 && <span className="gv-meta-item warn">{t("ov.conflicts", { n: status.conflicts })}</span>}
          </>
        )}
      </div>

      <div className="gv-commit">
        <textarea
          className="git-commit-msg"
          placeholder={t("git.commitPlaceholder")}
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void doCommit();
          }}
        />
        <div className="gv-commit-row">
          <button
            className="icon-btn ai-btn"
            title={t("git.aiGen")}
            onClick={() => void doGenerate()}
            disabled={busy !== null}
          >
            ✨
          </button>
          <button
            className="btn primary gv-commit-btn"
            onClick={() => void doCommit()}
            disabled={busy !== null || !commitMsg.trim() || staged.length === 0}
          >
            {busy === "commit" ? t("git.committing") : staged.length > 0 ? t("git.commitCount", { n: staged.length }) : t("git.commit")}
          </button>
        </div>
      </div>

      <div className="gv-list">
        {loading ? (
          <div className="sidebar-hint">{t("tree.loading")}</div>
        ) : !status ? (
          <div className="sidebar-hint">{t("git.readFail")}</div>
        ) : status.files.length === 0 && !logs && !remotes ? (
          <div className="sidebar-hint">{t("git.clean")}</div>
        ) : (
          <>
            {staged.length > 0 && (
              <>
                <div className="gv-group-head">
                  <span className="gv-group">{t("git.stagedGroup", { n: staged.length })}</span>
                  <span className="gv-group-actions">
                    <button
                      className="icon-btn"
                      title={t("git.unstageAll")}
                      disabled={busy !== null}
                      onClick={() => void doStageAll(false)}
                    >
                      <MinusIcon />
                    </button>
                  </span>
                </div>
                {staged.map((f) => (
                  <FileRow
                    key={`s-${f.path}`}
                    f={f}
                    busy={busy !== null}
                    onOpenDiff={onOpenDiff}
                    onStage={(p, s) => void doStage(p, s)}
                    onDiscard={(p) => void doDiscard([p], `「${p}」`)}
                  />
                ))}
              </>
            )}
            {unstaged.length > 0 && (
              <>
                <div className="gv-group-head">
                  <span className="gv-group">{t("git.changesGroup", { n: unstaged.length })}</span>
                  <span className="gv-group-actions">
                    <button
                      className="icon-btn"
                      title={t("git.stageAll")}
                      disabled={busy !== null}
                      onClick={() => void doStageAll(true)}
                    >
                      <PlusIcon />
                    </button>
                    <button
                      className="icon-btn"
                      title={t("git.discardAll")}
                      disabled={busy !== null}
                      onClick={() =>
                        void doDiscard(
                          unstaged.filter((f) => f.worktree).map((f) => f.path),
                          t("git.discardAll"),
                        )
                      }
                    >
                      <UndoIcon />
                    </button>
                  </span>
                </div>
                {unstaged.map((f) => (
                  <FileRow
                    key={`u-${f.path}`}
                    f={f}
                    busy={busy !== null}
                    onOpenDiff={onOpenDiff}
                    onStage={(p, s) => void doStage(p, s)}
                    onDiscard={(p) => void doDiscard([p], `「${p}」`)}
                  />
                ))}
              </>
            )}
            {logs && (
              <div className="gv-log">
                <div className="gv-group">{t("git.recent")}</div>
                {logs.length === 0 ? (
                  <div className="sidebar-hint">{t("git.noCommits")}</div>
                ) : (
                  logs.map((l) => (
                    <div key={l.short_id} className="git-log-item" title={l.message}>
                      <span className="git-log-id">{l.short_id}</span>
                      <span className="git-log-msg">{l.message}</span>
                      <span className="git-log-meta">{l.author}</span>
                    </div>
                  ))
                )}
              </div>
            )}
            {remotes && (
              <div className="gv-remotes">
                <div className="gv-group-head">
                  <span className="gv-group">{t("git.remotesTitle", { n: remotes.length })}</span>
                  <span className="gv-group-actions">
                    <button
                      className="icon-btn"
                      title={t("git.addRemote")}
                      disabled={busy !== null}
                      onClick={() => void doAddRemote()}
                    >
                      <PlusIcon />
                    </button>
                  </span>
                </div>
                {remotes.length === 0 ? (
                  <div className="sidebar-hint">{t("git.remotesEmpty")}</div>
                ) : (
                  remotes.map((r) => (
                    <div
                      key={r.name}
                      className="git-remote-item"
                      title={r.push_url !== r.url ? `${r.name}\n${r.url}\n（push：${r.push_url}）` : `${r.name}\n${r.url}`}
                    >
                      <span className="git-remote-name">{r.name}</span>
                      <span className="git-remote-url">{r.url}</span>
                      <span className="git-remote-actions">
                        <button
                          className="icon-btn"
                          title={t("git.editRemoteUrl")}
                          disabled={busy !== null}
                          onClick={() => void doSetRemoteUrl(r.name, r.url)}
                        >
                          <PencilIcon />
                        </button>
                        <button
                          className="icon-btn"
                          title={t("git.removeRemote")}
                          disabled={busy !== null}
                          onClick={() => void doRemoveRemote(r.name)}
                        >
                          <MinusIcon />
                        </button>
                      </span>
                    </div>
                  ))
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
