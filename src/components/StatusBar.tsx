import { useState } from "react";
import {
  gitBranches,
  gitPull,
  gitPush,
  gitSwitchBranch,
  type BranchInfo,
  type ProjectInfo,
} from "../api";
import { Select } from "./Select";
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

  /// 同步：先拉取再推送（对应 VSCode 状态栏的 ⇄）
  const doSync = async () => {
    if (!project || busy) return;
    try {
      setBusy(true);
      const pull = await gitPull(project.path);
      const push = await gitPush(project.path);
      onToast(`${t("status.syncDone")}${pull ? ` — ${t("status.pullPart", { msg: pull })}` : ""}${push ? ` — ${t("status.pushPart", { msg: push })}` : ""}`);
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
                    <Select
                      value={project.branch ?? ""}
                      options={branches.map((b) => ({ value: b.name, label: b.name }))}
                      onChange={(v) => void switchBranch(v)}
                      placement="up"
                      placeholder={t("status.selectBranch")}
                    />
                  </div>
                </>
              )}
              {project.dirty_count > 0 && (
                <span className="status-dirty" title={t("status.dirty")}>
                  {t("status.dirtyCount", { n: project.dirty_count })}
                </span>
              )}
              <button className="status-btn" title={t("status.sync")} onClick={() => void doSync()} disabled={busy}>
                {busy ? t("status.syncing") : t("status.syncBtn")}
              </button>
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
