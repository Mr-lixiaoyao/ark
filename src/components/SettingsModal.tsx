import { memo, useEffect, useRef, useState } from "react";
import { aiListModels } from "../api";
import { Select } from "./Select";
import { useT, type Lang } from "../i18n";

export type Theme = "light" | "dark" | "system";
export type LspMode = "off" | "balanced" | "full";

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
  /** 语言服务：off=关闭，balanced=按需启动，full=打开文件即启动 */
  lspMode: LspMode;
  sidebarCollapsed: boolean;
  /** 侧栏宽度 px（可拖拽调整，持久化；折叠态不适用） */
  sidebarWidth: number;
  /** 底部面板高度 px（可拖拽调整，持久化） */
  panelHeight: number;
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
  fontSize: 14,
  tabSize: 2,
  minimap: true,
  wordWrap: false,
  lspMode: "balanced",
  sidebarCollapsed: false,
  sidebarWidth: 300, // 与 VS Code 默认一致（原来 264 偏窄，长文件名老是被截断）
  panelHeight: 300,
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

/** 内置 AI 提供商预设（OpenAI 兼容接口）：下拉选择后一键填入 Base URL 与默认模型。
 *  模型名以各家当前 API 文档为准——DeepSeek 的 deepseek-chat/reasoner 已于
 *  2026-07 停用，现为 v4 系列 */
const AI_PRESETS: { id: string; label: string; baseUrl: string; model: string }[] = [
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-v4-flash" },
  { id: "zhipu", label: "智谱 GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4-flash" },
  { id: "qwen", label: "通义千问", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  { id: "kimi", label: "Kimi", baseUrl: "https://api.moonshot.cn/v1", model: "moonshot-v1-8k" },
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
];
const AI_CUSTOM = "custom";
const AI_MODEL_MANUAL = "__manual__";

/** 获取模型按钮的刷新图标 */
const RefreshIcon = ({ spinning }: { spinning?: boolean }) => (
  <svg
    className={spinning ? "spin-icon" : undefined}
    width="13"
    height="13"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <path d="M21 3v6h-6" />
  </svg>
);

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
  const modalRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  // 模型自动获取：null = 手填模式；列表非空则显示下拉（主流 OpenAI 兼容服务都
  // 实现 /models；失败回落手填，见 fetchModels）
  const [models, setModels] = useState<string[] | null>(null);
  const [fetching, setFetching] = useState(false);
  const [fetchErr, setFetchErr] = useState<string | null>(null);
  // Esc 关闭（hook 需在 early return 之前无条件调用）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // 打开时把键盘焦点移入弹窗，关闭后交还给触发控件。
  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const modal = modalRef.current;
    const first = modal?.querySelector<HTMLElement>('button, input, select, textarea, [tabindex]:not([tabindex="-1"])');
    (first ?? modal)?.focus();
    return () => {
      previousFocusRef.current?.focus();
      previousFocusRef.current = null;
    };
  }, [open]);
  if (!open) return null;

  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const modal = modalRef.current;
    if (!modal) return;
    const focusables = modal.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    );
    if (focusables.length === 0) {
      e.preventDefault();
      modal.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const fetchModels = async () => {
    setFetching(true);
    setFetchErr(null);
    try {
      const list = await aiListModels(settings.aiBaseUrl, settings.aiApiKey);
      setModels(list);
    } catch (e) {
      setModels(null);
      setFetchErr(String(e));
    } finally {
      setFetching(false);
    }
  };
  return (
    <div className="modal-mask" onClick={onClose}>
      <div
        ref={modalRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("set.title")}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={trapTab}
      >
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
                    aria-pressed={settings.theme === o.value}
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
                    aria-pressed={settings.language === o.value}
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
                    aria-pressed={settings.fontSize === s}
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
                    aria-pressed={settings.tabSize === s}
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
            <div className="modal-row">
              <span className="modal-label">{t("set.lspMode")}</span>
              <div className="segmented">
                {(["off", "balanced", "full"] as const).map((value) => (
                  <button
                    key={value}
                    className={`segmented-item ${settings.lspMode === value ? "active" : ""}`}
                    aria-pressed={settings.lspMode === value}
                    onClick={() => onChange({ lspMode: value })}
                  >
                    {t(`set.lsp.${value}`)}
                  </button>
                ))}
              </div>
            </div>
            <div className="modal-hint">{t("set.lspHint")}</div>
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
              <span className="modal-label">{t("set.aiProvider")}</span>
              {(() => {
                // 当前配置匹配到预设则选中它；手动改过 URL/模型则回落到"自定义"
                const matched = AI_PRESETS.find(
                  (p) =>
                    settings.aiBaseUrl.trim().replace(/\/+$/, "") === p.baseUrl && settings.aiModel === p.model,
                );
                return (
                  <Select
                    className="modal-select"
                    value={matched?.id ?? AI_CUSTOM}
                    options={[
                      ...AI_PRESETS.map((p) => ({ value: p.id, label: p.label })),
                      { value: AI_CUSTOM, label: t("set.aiCustom") },
                    ]}
                    onChange={(v) => {
                      const p = AI_PRESETS.find((x) => x.id === v);
                      if (p) onChange({ aiBaseUrl: p.baseUrl, aiModel: p.model });
                      // 选"自定义"不改值，直接在下方输入框填写
                    }}
                  />
                );
              })()}
            </div>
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
              <div className="ai-model-row">
                {models ? (
                  <Select
                    className="modal-select ai-model-select"
                    value={settings.aiModel}
                    options={[
                      // 当前手填值不在列表时补一项，避免下拉显示"请选择"
                      ...(models.includes(settings.aiModel) || !settings.aiModel
                        ? []
                        : [{ value: settings.aiModel, label: settings.aiModel }]),
                      ...models.map((m) => ({ value: m, label: m })),
                      { value: AI_MODEL_MANUAL, label: t("set.aiManual") },
                    ]}
                    onChange={(v) => {
                      if (v === AI_MODEL_MANUAL) {
                        setModels(null);
                        setFetchErr(null);
                      } else {
                        onChange({ aiModel: v });
                      }
                    }}
                  />
                ) : (
                  <input
                    className="settings-input"
                    value={settings.aiModel}
                    onChange={(e) => onChange({ aiModel: e.target.value })}
                    placeholder="gpt-4o-mini"
                  />
                )}
                <button
                  className="btn small ai-fetch-btn"
                  disabled={fetching}
                  title={t("set.aiFetchTitle")}
                  onClick={() => void fetchModels()}
                >
                  {fetching ? <RefreshIcon spinning /> : <RefreshIcon />}
                  {t("set.aiFetch")}
                </button>
              </div>
            </div>
            {fetchErr && <div className="modal-hint modal-hint-err">{fetchErr}</div>}
            <div className="modal-hint">{t("set.aiHint")}</div>
          </div>
        </div>
      </div>
    </div>
  );
});
