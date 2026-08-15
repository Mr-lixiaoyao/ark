import { useEffect, useRef } from "react";
import { useT } from "../i18n";

export interface AskField {
  /** 字段标签（可选） */
  label?: string;
  initial?: string;
  placeholder?: string;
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
export function QuickInput({ config, onResolve }: Props) {
  const t = useT();
  const inputsRef = useRef<(HTMLInputElement | null)[]>([]);
  const boxRef = useRef<HTMLFormElement>(null);

  // 确认框模式下让 Enter/Escape 可用：焦点放到弹层本身
  useEffect(() => {
    if (config && !config.fields) boxRef.current?.focus();
  }, [config]);

  if (!config) return null;

  const cancel = () => onResolve(null);
  const submit = () => onResolve((config.fields ?? []).map((_, i) => inputsRef.current[i]?.value ?? ""));

  return (
    <div className="qi-layer" onKeyDown={(e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancel();
      } else if (e.key === "Enter" && !config.fields) {
        e.preventDefault();
        submit();
      }
    }}>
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
            <input
              ref={(el) => {
                inputsRef.current[i] = el;
              }}
              className="qi-input"
              placeholder={f.placeholder}
              defaultValue={f.initial}
              autoFocus={i === 0}
            />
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
}
