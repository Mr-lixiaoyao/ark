import { memo, useEffect, useRef } from "react";
import { useT } from "../i18n";

export interface AskField {
  /** 字段标签（可选） */
  label?: string;
  initial?: string;
  placeholder?: string;
  /** 提供时渲染为下拉选择（值限定在列表内，如分支选择） */
  options?: string[];
}

export interface AskConfig {
  /** 标题（确认框模式下即为提示文案） */
  title: string;
  /** 提供 fields 时为输入表单；不提供时为确认框 */
  fields?: AskField[];
  okText?: string;
  cancelText?: string;
}

/** 异步询问 API：表单模式返回各字段值，确认框模式返回 []；取消返回 null */
export type AskFn = (cfg: AskConfig) => Promise<string[] | null>;

interface Props {
  config: AskConfig | null;
  onResolve: (values: string[] | null) => void;
}

/** VSCode 式顶部居中输入框/确认框。注意：Tauri macOS 的 window.prompt/confirm 不可用（wry 未实现 JS 对话框代理），所有交互式询问都走这里 */
export const QuickInput = memo(function QuickInput({ config, onResolve }: Props) {
  const t = useT();
  const inputsRef = useRef<(HTMLInputElement | HTMLSelectElement | null)[]>([]);
  const boxRef = useRef<HTMLFormElement>(null);

  // 确认框模式下让 Enter/Escape 可用：焦点放到弹层本身
  useEffect(() => {
    if (config && !config.fields) boxRef.current?.focus();
  }, [config]);

  // 组件常驻挂载，连续两次表单询问会复用同一批 <input> DOM，
  // defaultValue 不会重新生效：这里在 config 变化时显式重置为初始值并聚焦首字段
  useEffect(() => {
    if (!config?.fields) return;
    config.fields.forEach((f, i) => {
      const el = inputsRef.current[i];
      if (el) el.value = f.initial ?? "";
    });
    const first = inputsRef.current[0];
    first?.focus();
    // 文本输入全选便于覆盖；下拉选择无此 API
    if (first instanceof HTMLInputElement) first.select();
  }, [config]);

  if (!config) return null;

  const cancel = () => onResolve(null);
  const submit = () => onResolve((config.fields ?? []).map((_, i) => inputsRef.current[i]?.value ?? ""));

  /// focus trap：Tab 循环限制在弹层内，避免焦点跑到遮罩后面的主界面
  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const box = boxRef.current;
    if (!box) return;
    const focusables = box.querySelectorAll<HTMLElement>('input, select, button, [tabindex]:not([tabindex="-1"])');
    if (focusables.length === 0) return;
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

  return (
    <div
      className="qi-layer"
      role="dialog"
      aria-modal="true"
      aria-label={config.title}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        } else if (e.key === "Enter" && !config.fields) {
          e.preventDefault();
          submit();
        } else {
          trapTab(e);
        }
      }}
    >
      <div className="qi-mask" onClick={cancel} />
      <form
        ref={boxRef}
        tabIndex={-1}
        className="qi-box"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="qi-title">{config.title}</div>
        {config.fields?.map((f, i) => (
          <div key={i} className="qi-field">
            {f.label && <span className="qi-label">{f.label}</span>}
            {f.options ? (
              <select
                ref={(el) => {
                  inputsRef.current[i] = el;
                }}
                className="qi-input"
                defaultValue={f.initial ?? f.options[0]}
                autoFocus={i === 0}
              >
                {f.options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : (
              <input
                ref={(el) => {
                  inputsRef.current[i] = el;
                }}
                className="qi-input"
                placeholder={f.placeholder}
                defaultValue={f.initial}
                autoFocus={i === 0}
              />
            )}
          </div>
        ))}
        <div className="qi-actions">
          <button type="button" className="btn" onClick={cancel}>
            {config.cancelText ?? t("common.cancel")}
          </button>
          <button type="submit" className="btn primary">
            {config.okText ?? (config.fields ? t("common.ok") : t("common.confirm"))}
          </button>
        </div>
      </form>
    </div>
  );
});
