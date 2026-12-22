import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { clampRemoteTransferHeight } from "../remote-layout";
import type { TransferItem } from "../transfer-types";
import { TransferPane } from "./TransferPane";

interface Props {
  items: TransferItem[];
  height: number;
  onHeightChange: (height: number) => void;
  onCancel: (id: number) => void;
  onRetry: (item: TransferItem) => void;
  onClearFinished: () => void;
}

/**
 * 右侧「远程文件」栏下方独立拆分的传输区（WindTerm 式布局）。
 * 高度可拖拽；拖拽中只更新本地预览，松手才把高度交给 App 落库，避免每帧写设置。
 */
export const RemoteTransferDock = memo(function RemoteTransferDock({
  items,
  height,
  onHeightChange,
  onCancel,
  onRetry,
  onClearFinished,
}: Props) {
  const t = useT();
  const dragRef = useRef<{ startY: number; startH: number } | null>(null);
  const liveRef = useRef(height);
  const frameRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dragHeight, setDragHeight] = useState<number | null>(null);

  const onMove = useCallback((e: MouseEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const next = clampRemoteTransferHeight(drag.startH + (drag.startY - e.clientY), window.innerHeight);
    liveRef.current = next;
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      setDragHeight(liveRef.current);
    });
  }, []);

  const onEnd = useCallback(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    const moved = dragRef.current !== null;
    dragRef.current = null;
    setDragging(false);
    setDragHeight(null);
    if (moved) onHeightChange(liveRef.current);
  }, [onHeightChange]);

  useEffect(() => {
    if (!dragging) return;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onEnd);
    document.body.style.userSelect = "none";
    document.body.style.cursor = "row-resize";
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onEnd);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
  }, [dragging, onMove, onEnd]);

  useEffect(
    () => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    },
    [],
  );

  return (
    <section
      className={`remote-transfer-dock ${dragging ? "dragging" : ""}`}
      style={{ height: dragging && dragHeight !== null ? dragHeight : height }}
      aria-label={t("panel.transfer")}
    >
      <div
        className="remote-transfer-resizer"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t("remote.resizeTransfer")}
        onMouseDown={(e) => {
          e.preventDefault();
          dragRef.current = { startY: e.clientY, startH: height };
          liveRef.current = height;
          setDragHeight(height);
          setDragging(true);
        }}
      />
      <div className="remote-head remote-transfer-head">
        <span className="remote-title">{t("panel.transfer")}</span>
      </div>
      <TransferPane
        items={items}
        onCancel={onCancel}
        onRetry={onRetry}
        onClearFinished={onClearFinished}
      />
    </section>
  );
});
