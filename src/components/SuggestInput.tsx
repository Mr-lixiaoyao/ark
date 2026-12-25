import { useEffect, useId, useRef, useState } from "react";
import { useT } from "../i18n";
import { isImeConfirm } from "../ime-confirm";

interface Props {
  label?: string;
  initial?: string;
  placeholder?: string;
  suggestions: string[];
  name?: string;
  inputRef?: (input: HTMLInputElement | null) => void;
}

export function SuggestInput({ label, initial, placeholder, suggestions, name, inputRef }: Props) {
  const t = useT();
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const filter = query?.trim().toLocaleLowerCase();
  const options = filter ? suggestions.filter((s) => s.toLocaleLowerCase().includes(filter)) : suggestions;
  const expanded = query !== null && options.length > 0;
  const change = (value: string | null) => {
    setQuery(value);
    setActive(-1);
  };
  const choose = (value: string) => {
    input.current!.value = value;
    input.current!.focus();
    change(null);
  };

  useEffect(() => {
    if (expanded && active >= 0) document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, expanded, listId]);

  return (
    <div className="qi-combo" onBlur={(e) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) change(null);
    }}>
      <input
        ref={(el) => { input.current = el; inputRef?.(el); }}
        className="qi-input"
        name={name}
        placeholder={placeholder}
        defaultValue={initial}
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={expanded && active >= 0 ? `${listId}-${active}` : undefined}
        onFocus={(e) => change(e.currentTarget.value)}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (isImeConfirm(e)) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (query === null) setQuery("");
            setActive((i) => e.key === "ArrowDown" ? Math.min(options.length - 1, i + 1) : Math.max(0, i - 1));
          } else if (e.key === "Enter" && expanded && options[active]) {
            e.preventDefault();
            choose(options[active]);
          } else if (e.key === "Escape" && expanded) {
            e.preventDefault();
            e.stopPropagation();
            change(null);
          }
        }}
      />
      {suggestions.length > 0 && (
        <button
          type="button"
          className="qi-combo-toggle"
          aria-label={t("qi.suggestions")}
          title={t("qi.suggestions")}
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            input.current?.focus();
            change(query === "" ? null : "");
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      )}
      {expanded && (
        <div id={listId} className="qi-suggest-list" role="listbox" aria-label={label}>
          {options.map((value, i) => (
            <button
              key={value}
              id={`${listId}-${i}`}
              type="button"
              tabIndex={-1}
              role="option"
              aria-selected={i === active}
              className={`qi-suggest-option ${i === active ? "active" : ""}`}
              title={value}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(value)}
            >
              {value}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
