import { memo, useEffect, useState } from "react";
import {
  gitBranches,
  gitSwitchBranch,
  type BranchInfo,
  type ProjectInfo,
} from "../api";
import { useT } from "../i18n";

interface Props {
  project: ProjectInfo | null;
  onToast: (msg: string) => void;
  onGitChanged: () => void;
}

export const StatusBar = memo(function StatusBar({ project, onToast, onGitChanged }: Props) {
  const t = useT();
  const [branchPicker, setBranchPicker] = useState(false);
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const projectPath = project?.path ?? null;

  // 切换项目：关闭弹层并清空旧项目的分支列表（避免显示/切换到别的仓库的分支）
  useEffect(() => {
    setBranchPicker(false);
    setBranches([]);
    setBusy(false);
  }, [projectPath]);

  const openBranchPicker = async () => {
    if (!project) return;
    if (branchPicker) {
      setBranchPicker(false);
      return;
    }
    setBranchPicker(true);
    try {
      setBranches(await gitBranches(project.path));
    } catch (e) {
      setBranchPicker(false);
      onToast(String(e));
    }
  };

  const switchBranch = async (name: string) => {
    setBranchPicker(false);
    if (!project || !name) return;
    try {
      setBusy(true);
      onToast(await gitSwitchBranch(project.path, name));
      onGitChanged();
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusy(false);
    }
  };

  // 分支排序：当前分支置顶，其余按字母序（后端返回顺序不保证稳定）
  const sortedLocal = branches
    .filter((b) => !b.remote)
    .sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name));
  const sortedRemote = branches
    .filter((b) => b.remote)
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="status-bar">
      <span className="status-left">
        {project ? (
          project.is_git ? (
            <>
              <button
                className="status-btn status-branch"
                title={t("status.switchBranch")}
                onClick={() => void openBranchPicker()}
                disabled={busy}
              >
                ⑂ {project.branch ?? "HEAD"}
              </button>
              {branchPicker && (
                <>
                  <div className="status-mask" onClick={() => setBranchPicker(false)} />
                  <div className="status-popup">
                    {branches.length === 0 ? (
                      <div className="status-popup-empty">{t("status.noBranches")}</div>
                    ) : (
                      <>
                        {sortedLocal.length > 0 && (
                          <>
                            <div className="status-branch-group">{t("status.localBranches")}</div>
                            {sortedLocal.map((b) => (
                              <button
                                key={b.name}
                                className={`status-branch-item ${b.current ? "current" : ""}`}
                                onClick={() => void switchBranch(b.name)}
                              >
                                <span className="status-branch-check">{b.current ? "✓" : ""}</span>
                                <span className="status-branch-name">{b.name}</span>
                              </button>
                            ))}
                          </>
                        )}
                        {sortedRemote.length > 0 && (
                          <>
                            <div className="status-branch-group">{t("status.remoteBranches")}</div>
                            {sortedRemote.map((b) => (
                              <button
                                key={b.name}
                                className="status-branch-item"
                                onClick={() => void switchBranch(b.name)}
                              >
                                <span className="status-branch-check" />
                                <span className="status-branch-name">{b.name}</span>
                              </button>
                            ))}
                          </>
                        )}
                      </>
                    )}
                  </div>
                </>
              )}
              {project.dirty_count > 0 && (
                <span className="status-dirty" title={t("status.dirty")}>
                  {t("status.dirtyCount", { n: project.dirty_count })}
                </span>
              )}
            </>
          ) : (
            <span>{t("status.notGit")}</span>
          )
        ) : (
          <span>{t("status.ready")}</span>
        )}
      </span>
    </div>
  );
});
