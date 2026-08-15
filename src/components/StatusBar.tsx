import { useState } from "react";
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

export function StatusBar({ project, onToast, onGitChanged }: Props) {
  const t = useT();
  const [branchPicker, setBranchPicker] = useState(false);
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [busy, setBusy] = useState(false);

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
                        {branches.some((b) => !b.remote) && (
                          <>
                            <div className="status-branch-group">{t("status.localBranches")}</div>
                            {branches
                              .filter((b) => !b.remote)
                              .map((b) => (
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
                        {branches.some((b) => b.remote) && (
                          <>
                            <div className="status-branch-group">{t("status.remoteBranches")}</div>
                            {branches
                              .filter((b) => b.remote)
                              .map((b) => (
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
}
