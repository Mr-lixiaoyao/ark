import { memo, useEffect, useState } from "react";
import {
  gitBranches,
  gitSwitchBranch,
  type BranchInfo,
  type ProjectInfo,
} from "../api";
import { useT } from "../i18n";
import { useCursor } from "../cursor-store";
import { getLspUiStatus, subscribeLspStatus } from "../lsp-status";
import { CheckIcon } from "./Chevron";

/** 分支图标（等宽 stroke，与其他 SVG 图标统一） */
const BranchIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="6" cy="6" r="2.2" />
    <circle cx="6" cy="18" r="2.2" />
    <circle cx="18" cy="9" r="2.2" />
    <path d="M6 8.2v7.6" />
    <path d="M18 11.2c0 3-3.5 4.6-9 4.8" />
  </svg>
);

interface Props {
  project: ProjectInfo | null;
  /** 活动文件语言 id（Monaco 语言名，如 typescript/rust）；非文件标签为 null */
  language: string | null;
  /** 正式打开的项目根；LSP 生命周期不跟随总览预览或子 Git 仓库切换 */
  lspRoot: string | null;
  /** 制表符宽度（tabSize 设置值） */
  indent: string;
  onToast: (msg: string) => void;
  onGitChanged: () => void;
}

export const StatusBar = memo(function StatusBar({ project, language, lspRoot, indent, onToast, onGitChanged }: Props) {
  const t = useT();
  // 光标每动一格都会更新：只让这一行重渲染，不要冒泡成整个 App 的 setState
  const cursor = useCursor();
  const [branchPicker, setBranchPicker] = useState(false);
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [, refreshLsp] = useState(0);
  const projectPath = project?.path ?? null;
  const lspStatus = getLspUiStatus(lspRoot, language);

  useEffect(() => subscribeLspStatus(() => refreshLsp((n) => n + 1)), []);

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
                <BranchIcon />
                {project.branch ?? "HEAD"}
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
                                <span className="status-branch-check">{b.current ? <CheckIcon /> : null}</span>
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
      <span className="status-right">
        {cursor && (
          <span className="status-item" title="行:列">
            {t("status.ln", { l: cursor.line, c: cursor.col })}
          </span>
        )}
        {language && (
          <span className="status-item" title={t("status.language")}>
            {language}
          </span>
        )}
        {lspStatus && (
          <span className={`status-item status-lsp ${lspStatus}`} title={t(`status.lsp.${lspStatus}`)}>
            {t(`status.lsp.${lspStatus}`)}
          </span>
        )}
        {language && (
          <span className="status-item" title={t("status.indent")}>
            {t("status.tabSize", { n: indent })}
          </span>
        )}
      </span>
    </div>
  );
});
