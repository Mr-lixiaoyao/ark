import { useT } from "../i18n";

interface Props {
  /** 当前项目名（居中 pill 显示）；无项目时显示 Ark */
  projectName: string | null;
  canBack: boolean;
  canFwd: boolean;
  onBack: () => void;
  onFwd: () => void;
  /** 点击居中 pill：返回项目总览 */
  onOpenHome: () => void;
  panelOpen: boolean;
  onTogglePanel: () => void;
}

/** VS Code 式顶部标题栏：前进/后退 + 居中项目名 + 右上角布局开关 */
export function TitleBar(p: Props) {
  const t = useT();
  return (
    <div className="title-bar" data-tauri-drag-region>
      <div className="tb-side left" data-tauri-drag-region />
      <div className="tb-center" data-tauri-drag-region>
        <div className="tb-nav" data-tauri-drag-region>
          <button className="tb-btn" disabled={!p.canBack} onClick={p.onBack} title={t("tb.back")}>
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <path d="M10 3.5 5.5 8 10 12.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button className="tb-btn" disabled={!p.canFwd} onClick={p.onFwd} title={t("tb.forward")}>
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <path d="M6 3.5 10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
        <button className="tb-pill" onClick={p.onOpenHome} title={t("tb.home")}>
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
            <path
              d="M2 5.5A1.5 1.5 0 0 1 3.5 4h2.6l1.4 1.6h5A1.5 1.5 0 0 1 14 7.1v4.4a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-6Z"
              stroke="currentColor"
              strokeWidth="1.1"
            />
          </svg>
          <span className="tb-pill-text">{p.projectName ?? "Ark"}</span>
        </button>
      </div>
      <div className="tb-side right" data-tauri-drag-region>
        <button
          className={`tb-btn ${p.panelOpen ? "on" : ""}`}
          onClick={p.onTogglePanel}
          title={t("tb.togglePanel")}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" stroke="currentColor" strokeWidth="1.1" />
            <path d="M1.75 9.25h12.5" stroke="currentColor" strokeWidth="1.1" />
            <rect x="2.6" y="10.1" width="10.8" height="2.3" rx="0.8" fill="currentColor" opacity={p.panelOpen ? 0.55 : 0.15} />
          </svg>
        </button>
      </div>
    </div>
  );
}
