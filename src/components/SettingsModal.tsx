import { memo, useId, useState, type ReactNode } from "react";
import { aiListModels } from "../api";
import { Modal } from "./Modal";
import { Select } from "./Select";
import { useT, type Lang } from "../i18n";
import type { SortKey } from "../tree-sort";

export type Theme = "light" | "dark" | "system";
export type LspMode = "off" | "balanced" | "full";

export interface AppSettings {
  theme: Theme;
  /** Dock 图标是否随主题切换（浅底深帆 / 深底白帆） */
  themeIcon: boolean;
  language: Lang;
  pollInterval: number;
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
  /** 右侧「远程文件」栏宽度 px（可拖拽调整，持久化；开关状态不跨启动） */
  remotePaneWidth: number;
  /** 右侧远程栏下方传输区高度 px（可拖拽调整，持久化） */
  remoteTransferHeight: number;
  /** 文件树排序方式（名称 / 修改时间 / 类型） */
  treeSort: SortKey;
  /** 文件树是否显示隐藏文件（点开头） */
  treeShowHidden: boolean;
  /** AI 提交信息：OpenAI 兼容接口 */
  aiBaseUrl: string;
  aiApiKey: string;
  aiModel: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "system",
  themeIcon: true,
  language: "zh",
  pollInterval: 600,
  fontSize: 14,
  tabSize: 2,
  minimap: true,
  wordWrap: false,
  lspMode: "balanced",
  sidebarCollapsed: false,
  sidebarWidth: 300, // 与 VS Code 默认一致（原来 264 偏窄，长文件名老是被截断）
  panelHeight: 300,
  remotePaneWidth: 280,
  remoteTransferHeight: 220,
  treeSort: "name",
  treeShowHidden: false,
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

const sections = [
  { id: "appearance", label: "set.appearance", icon: "M21 12a9 9 0 1 0-9 9h1a2 2 0 0 0 1.5-3.4A2.2 2.2 0 0 1 16 14h3a2 2 0 0 0 2-2ZM7.5 11h.1M11 7.5h.1M16 9h.1" },
  { id: "editor", label: "set.editor", icon: "m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16" },
  { id: "remote", label: "set.remoteNav", icon: "M20 11a8 8 0 0 0-14-4L4 9m0-5v5h5m-5 4a8 8 0 0 0 14 4l2-2m0 5v-5h-5" },
  { id: "ai", label: "set.aiNav", icon: "M10 4c1 6 2 8 8 9-6 1-7 3-8 9-1-6-2-8-8-9 6-1 7-3 8-9Zm8-2v6m-3-3h6" },
] as const;

function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="modal-row" role="group" aria-label={label}>
      <div className="modal-label">{label}</div>
      {children}
      {hint && <div className="modal-hint">{hint}</div>}
    </div>
  );
}

function Segments<T extends string | number>({ value, choices, onSelect }: {
  value: T;
  choices: { value: T; label: ReactNode }[];
  onSelect: (value: T) => void;
}) {
  return (
    <div className="segmented">
      {choices.map((o) => (
        <button
          key={o.value}
          className={`segmented-item ${value === o.value ? "active" : ""}`}
          aria-pressed={value === o.value}
          onClick={() => onSelect(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const SettingsModal = memo(function SettingsModal({ open, settings, onClose, onChange }: Props) {
  const t = useT();
  const [section, setSection] = useState(0);
  const id = useId();
  const [models, setModels] = useState<string[] | null>(null);
  const [fetching, setFetching] = useState(false);
  const [fetchErr, setFetchErr] = useState<string | null>(null);
  if (!open) return null;

  const page = sections[section].id;
  const preset = AI_PRESETS.find((p) =>
    settings.aiBaseUrl.trim().replace(/\/+$/, "") === p.baseUrl && settings.aiModel === p.model,
  );
  const fetchModels = async () => {
    setFetching(true);
    setFetchErr(null);
    try {
      setModels(await aiListModels(settings.aiBaseUrl, settings.aiApiKey));
    } catch (e) {
      setModels(null);
      setFetchErr(String(e));
    } finally {
      setFetching(false);
    }
  };

  return (
    <Modal className="settings-modal" title={t("set.title")} onClose={onClose}>
      <div className="settings-layout">
        <div className="settings-nav" role="tablist" aria-label={t("set.title")} aria-orientation="vertical">
          {sections.map((item, index) => (
            <button
              key={item.id}
              role="tab"
              id={`${id}-${item.id}`}
              aria-selected={section === index}
              aria-controls={`${id}-panel`}
              tabIndex={section === index ? 0 : -1}
              onClick={() => setSection(index)}
              onKeyDown={(e) => {
                let next = index;
                if (e.key === "ArrowDown") next = (index + 1) % sections.length;
                else if (e.key === "ArrowUp") next = (index + sections.length - 1) % sections.length;
                else if (e.key === "Home") next = 0;
                else if (e.key === "End") next = sections.length - 1;
                else return;
                e.preventDefault();
                setSection(next);
                document.getElementById(`${id}-${sections[next].id}`)?.focus();
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={item.icon} />
              </svg>
              {t(item.label)}
            </button>
          ))}
        </div>
        <div key={page} className="modal-body" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${page}`}>
          <div className="modal-section-title">{t(`set.${page}`)}</div>
          {page === "appearance" && (
            <>
              <div className="theme-options" role="group" aria-label={t("set.theme")}>
                {THEME_OPTIONS.map((o) => (
                  <button key={o.value} aria-pressed={settings.theme === o.value} onClick={() => onChange({ theme: o.value })}>
                    <span className="theme-sample" data-mode={o.value} aria-hidden="true">
                      <span /><span />
                    </span>
                    {t(o.label)}
                  </button>
                ))}
              </div>
              <Row label={t("set.lang")}>
                <Segments value={settings.language} choices={LANG_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))} onSelect={(language) => onChange({ language })} />
              </Row>
              <Row label={t("set.sidebarCollapsed")} hint={t("set.sidebarHint")}>
                <Switch on={settings.sidebarCollapsed} onToggle={() => onChange({ sidebarCollapsed: !settings.sidebarCollapsed })} label={t("set.sidebarCollapsed")} />
              </Row>
              <Row label={t("set.themeIcon")} hint={t("set.themeIconHint")}>
                <Switch on={settings.themeIcon} onToggle={() => onChange({ themeIcon: !settings.themeIcon })} label={t("set.themeIcon")} />
              </Row>
            </>
          )}
          {page === "editor" && (
            <>
              <Row label={t("set.fontSize")}>
                <Segments value={settings.fontSize} choices={FONT_SIZE_OPTIONS.map((value) => ({ value, label: value }))} onSelect={(fontSize) => onChange({ fontSize })} />
              </Row>
              <Row label={t("set.tabSize")}>
                <Segments value={settings.tabSize} choices={TAB_SIZE_OPTIONS.map((value) => ({ value, label: value }))} onSelect={(tabSize) => onChange({ tabSize })} />
              </Row>
              <Row label={t("set.minimap")}>
                <Switch on={settings.minimap} onToggle={() => onChange({ minimap: !settings.minimap })} label={t("set.minimap")} />
              </Row>
              <Row label={t("set.wordWrap")}>
                <Switch on={settings.wordWrap} onToggle={() => onChange({ wordWrap: !settings.wordWrap })} label={t("set.wordWrap")} />
              </Row>
              <Row label={t("set.lspMode")} hint={t("set.lspHint")}>
                <Segments
                  value={settings.lspMode}
                  choices={(["off", "balanced", "full"] as const).map((value) => ({ value, label: t(`set.lsp.${value}`) }))}
                  onSelect={(lspMode) => onChange({ lspMode })}
                />
              </Row>
            </>
          )}
          {page === "remote" && (
            <Row label={t("set.pollInterval")} hint={t("set.pollHint")}>
              <Select
                className="modal-select"
                value={String(settings.pollInterval)}
                options={POLL_OPTIONS.map((o) => ({ value: String(o.value), label: t(o.label) }))}
                onChange={(v) => onChange({ pollInterval: Number(v) })}
              />
            </Row>
          )}
          {page === "ai" && (
            <div className="ai-settings">
              <Row label={t("set.aiProvider")}>
                <Select
                  className="modal-select"
                  value={preset?.id ?? AI_CUSTOM}
                  options={[
                    ...AI_PRESETS.map((p) => ({ value: p.id, label: p.label })),
                    { value: AI_CUSTOM, label: t("set.aiCustom") },
                  ]}
                  onChange={(v) => {
                    const p = AI_PRESETS.find((x) => x.id === v);
                    if (p) {
                      setModels(null);
                      setFetchErr(null);
                      onChange({ aiBaseUrl: p.baseUrl, aiModel: p.model });
                    }
                  }}
                />
              </Row>
              <Row label={t("set.aiBaseUrl")}>
                <input
                  className="settings-input"
                  aria-label={t("set.aiBaseUrl")}
                  value={settings.aiBaseUrl}
                  onChange={(e) => {
                    setModels(null);
                    setFetchErr(null);
                    onChange({ aiBaseUrl: e.target.value });
                  }}
                  placeholder="https://api.openai.com/v1"
                  spellCheck={false}
                />
              </Row>
              <Row label={t("set.aiApiKey")}>
                <input
                  className="settings-input"
                  aria-label={t("set.aiApiKey")}
                  type="password"
                  value={settings.aiApiKey}
                  onChange={(e) => onChange({ aiApiKey: e.target.value })}
                  placeholder="sk-..."
                />
              </Row>
              <Row label={t("set.aiModel")}>
                <div className="ai-model-row">
                  {models ? (
                    <Select
                      className="modal-select ai-model-select"
                      value={settings.aiModel}
                      options={[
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
                      aria-label={t("set.aiModel")}
                      value={settings.aiModel}
                      onChange={(e) => onChange({ aiModel: e.target.value })}
                      placeholder="gpt-4o-mini"
                      spellCheck={false}
                    />
                  )}
                  <button className="btn small ai-fetch-btn" disabled={fetching} title={t("set.aiFetchTitle")} onClick={() => void fetchModels()}>
                    <RefreshIcon spinning={fetching} />
                    {t("set.aiFetch")}
                  </button>
                </div>
              </Row>
              {fetchErr && <div className="modal-error" role="alert">{fetchErr}</div>}
              <div className="modal-hint">{t("set.aiHint")}</div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
});
