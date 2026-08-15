import { memo, useEffect } from "react";
import { Select } from "./Select";
import { useT, type Lang } from "../i18n";

export type Theme = "light" | "dark" | "system";

export interface AppSettings {
  theme: Theme;
  language: Lang;
  pollInterval: number;
  /** 侧栏 Git 徽标自动刷新间隔（秒），0 = 关闭 */
  badgeInterval: number;
  fontSize: number;
  tabSize: number;
  minimap: boolean;
  wordWrap: boolean;
  sidebarCollapsed: boolean;
  /** AI 提交信息：OpenAI 兼容接口 */
  aiBaseUrl: string;
  aiApiKey: string;
  aiModel: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "system",
  language: "zh",
  pollInterval: 600,
  badgeInterval: 0,
  fontSize: 13,
  tabSize: 2,
  minimap: true,
  wordWrap: false,
  sidebarCollapsed: false,
  aiBaseUrl: "https://api.openai.com/v1",
  aiApiKey: "",
  aiModel: "gpt-4o-mini",
};

interface Props {
  open: boolean;
  settings: AppSettings;
  onClose: () => void;
  onChange: (patch: Partial<AppSettings>) => void;
}

const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: "light", label: "set.themeLight" },
  { value: "dark", label: "set.themeDark" },
  { value: "system", label: "set.themeSystem" },
];

const LANG_OPTIONS: { value: Lang; label: string }[] = [
  { value: "zh", label: "set.langZh" },
  { value: "en", label: "set.langEn" },
];

const POLL_OPTIONS: { value: number; label: string }[] = [
  { value: 300, label: "set.every5m" },
  { value: 600, label: "set.every10m" },
  { value: 1800, label: "set.every30m" },
];

const BADGE_OPTIONS: { value: number; label: string }[] = [
  { value: 60, label: "set.every1m" },
  { value: 300, label: "set.every5m" },
  { value: 600, label: "set.every10m" },
  { value: 1800, label: "set.every30m" },
];

const FONT_SIZE_OPTIONS = [12, 13, 14, 16];
const TAB_SIZE_OPTIONS = [2, 4, 8];

function Switch({ on, onToggle, label }: { on: boolean; onToggle: () => void; label: string }) {
  return (
    <button
      className={`switch ${on ? "on" : ""}`}
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onToggle}
    />
  );
}

export const SettingsModal = memo(function SettingsModal({ open, settings, onClose, onChange }: Props) {
  const t = useT();
  // Esc 关闭（hook 需在 early return 之前无条件调用）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={t("set.title")} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="modal-title">{t("set.title")}</span>
          <button className="icon-btn" title={t("set.close")} aria-label={t("set.close")} onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>

        <div className="modal-body">
          <div className="modal-section">
            <div className="modal-section-title">{t("set.appearance")}</div>
            <div className="modal-row">
              <span className="modal-label">{t("set.theme")}</span>
              <div className="segmented">
                {THEME_OPTIONS.map((o) => (
                  <button
                    key={o.value}
                    className={`segmented-item ${settings.theme === o.value ? "active" : ""}`}
                    onClick={() => onChange({ theme: o.value })}
                  >
                    {t(o.label)}
                  </button>
                ))}
              </div>
            </div>
            <div className="modal-row">
              <span className="modal-label">{t("set.lang")}</span>
              <div className="segmented">
                {LANG_OPTIONS.map((o) => (
                  <button
                    key={o.value}
                    className={`segmented-item ${settings.language === o.value ? "active" : ""}`}
                    onClick={() => onChange({ language: o.value })}
                  >
                    {t(o.label)}
                  </button>
                ))}
              </div>
            </div>
            <div className="modal-row">
              <span className="modal-label">{t("set.sidebarCollapsed")}</span>
              <Switch
                on={settings.sidebarCollapsed}
                onToggle={() => onChange({ sidebarCollapsed: !settings.sidebarCollapsed })}
                label={t("set.sidebarCollapsed")}
              />
            </div>
            <div className="modal-hint">{t("set.sidebarHint")}</div>
          </div>

          <div className="modal-section">
            <div className="modal-section-title">{t("set.editor")}</div>
            <div className="modal-row">
              <span className="modal-label">{t("set.fontSize")}</span>
              <div className="segmented">
                {FONT_SIZE_OPTIONS.map((s) => (
                  <button
                    key={s}
                    className={`segmented-item ${settings.fontSize === s ? "active" : ""}`}
                    onClick={() => onChange({ fontSize: s })}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
            <div className="modal-row">
              <span className="modal-label">{t("set.tabSize")}</span>
              <div className="segmented">
                {TAB_SIZE_OPTIONS.map((s) => (
                  <button
                    key={s}
                    className={`segmented-item ${settings.tabSize === s ? "active" : ""}`}
                    onClick={() => onChange({ tabSize: s })}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
            <div className="modal-row">
              <span className="modal-label">{t("set.minimap")}</span>
              <Switch
                on={settings.minimap}
                onToggle={() => onChange({ minimap: !settings.minimap })}
                label={t("set.minimap")}
              />
            </div>
            <div className="modal-row">
              <span className="modal-label">{t("set.wordWrap")}</span>
              <Switch
                on={settings.wordWrap}
                onToggle={() => onChange({ wordWrap: !settings.wordWrap })}
                label={t("set.wordWrap")}
              />
            </div>
          </div>

          <div className="modal-section">
            <div className="modal-section-title">{t("set.remote")}</div>
            <div className="modal-row">
              <span className="modal-label">{t("set.pollInterval")}</span>
              <Select
                className="modal-select"
                value={String(settings.pollInterval)}
                options={POLL_OPTIONS.map((o) => ({ value: String(o.value), label: t(o.label) }))}
                onChange={(v) => onChange({ pollInterval: Number(v) })}
              />
            </div>
            <div className="modal-hint">{t("set.pollHint")}</div>
          </div>

          <div className="modal-section">
            <div className="modal-section-title">{t("set.badge")}</div>
            <div className="modal-row">
              <span className="modal-label">{t("set.badgeAuto")}</span>
              <Switch
                on={settings.badgeInterval > 0}
                onToggle={() => onChange({ badgeInterval: settings.badgeInterval > 0 ? 0 : 300 })}
                label={t("set.badgeAuto")}
              />
            </div>
            {settings.badgeInterval > 0 && (
              <div className="modal-row">
                <span className="modal-label">{t("set.pollInterval")}</span>
                <Select
                  className="modal-select"
                  value={String(settings.badgeInterval)}
                  options={BADGE_OPTIONS.map((o) => ({ value: String(o.value), label: t(o.label) }))}
                  onChange={(v) => onChange({ badgeInterval: Number(v) })}
                />
              </div>
            )}
            <div className="modal-hint">{t("set.badgeHint")}</div>
          </div>

          <div className="modal-section">
            <div className="modal-section-title">{t("set.ai")}</div>
            <div className="modal-row">
              <span className="modal-label">Base URL</span>
              <input
                className="settings-input"
                value={settings.aiBaseUrl}
                onChange={(e) => onChange({ aiBaseUrl: e.target.value })}
                placeholder="https://api.openai.com/v1"
              />
            </div>
            <div className="modal-row">
              <span className="modal-label">API Key</span>
              <input
                className="settings-input"
                type="password"
                value={settings.aiApiKey}
                onChange={(e) => onChange({ aiApiKey: e.target.value })}
                placeholder="sk-..."
              />
            </div>
            <div className="modal-row">
              <span className="modal-label">Model</span>
              <input
                className="settings-input"
                value={settings.aiModel}
                onChange={(e) => onChange({ aiModel: e.target.value })}
                placeholder="gpt-4o-mini"
              />
            </div>
            <div className="modal-hint">{t("set.aiHint")}</div>
          </div>
        </div>
      </div>
    </div>
  );
});
