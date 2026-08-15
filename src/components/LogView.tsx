import { memo, useCallback, useEffect, useRef, useState } from "react";
import { logClear, logGet } from "../api";
import { useT } from "../i18n";
import type { AskFn } from "./QuickInput";

/** 底部面板的日志视图：打开时自动加载，可刷新/清空 */
export const LogView = memo(function LogView({ active, ask }: { active: boolean; ask: AskFn }) {
  const t = useT();
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      setLoading(true);
      const raw = await logGet();
      if (seq !== seqRef.current) return; // 过期响应丢弃
      // 只渲染末尾 64KB：日志文件上限约 1MB，全量塞进 <pre> 会明显卡顿
      const MAX = 64 * 1024;
      let text = raw;
      if (raw.length > MAX) {
        const cut = raw.slice(raw.length - MAX);
        const nl = cut.indexOf("\n");
        text = nl >= 0 ? cut.slice(nl + 1) : cut; // 对齐到整行
      }
      setContent(text);
    } catch {
      if (seq !== seqRef.current) return;
      setContent("");
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) {
      void load();
    }
  }, [active, load]);

  // 新日志到达时滚到底部
  useEffect(() => {
    if (active && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [active, content]);

  return (
    <div className="log-view">
      <div className="log-toolbar">
        <button className="log-btn" onClick={() => void load()} disabled={loading}>
          {t("log.refresh")}
        </button>
        <button
          className="log-btn"
          onClick={() => {
            void (async () => {
              if ((await ask({ title: t("log.clearConfirm") })) === null) return;
              await logClear();
              setContent("");
            })();
          }}
        >
          {t("log.clear")}
        </button>
      </div>
      <pre ref={preRef}>
        {loading ? t("tree.loading") : content && content.trim() ? content : t("log.empty")}
      </pre>
    </div>
  );
});
