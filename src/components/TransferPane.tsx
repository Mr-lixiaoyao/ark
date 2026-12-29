import { memo } from "react";
import { useT } from "../i18n";
import {
  formatTransferBytes,
  transferPercent,
  transferSpeed,
  type TransferItem,
} from "../transfer-types";

interface Props {
  items: TransferItem[];
  onCancel: (id: number) => void;
  onRetry: (item: TransferItem) => void;
  onClearFinished: () => void;
}

export const TransferPane = memo(function TransferPane({ items, onCancel, onRetry, onClearFinished }: Props) {
  const t = useT();
  const canClear = items.some((i) => i.status === "done" || i.status === "cancelled");
  const now = Date.now();

  return (
    <div className="transfer-pane">
      <div className="remote-head remote-transfer-head">
        <span className="remote-title">{t("panel.transfer")}</span>
        {canClear && (
          <button type="button" className="transfer-clear" onClick={onClearFinished}>
            {t("transfer.clearFinished")}
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <div className="transfer-empty">{t("transfer.empty")}</div>
      ) : (
        <div className="transfer-list" role="list">
          {items.map((item) => {
            const upload = item.direction === "upload";
            const direction = t(upload ? "transfer.upload" : "transfer.download");
            const from = upload ? item.localPath : item.remotePath;
            const to = upload ? item.remotePath : item.localPath;
            const percent = transferPercent(item);
            const speed = transferSpeed(item, now);
            return (
              <div key={item.id} className={`transfer-row ${item.status}`} role="listitem">
                <span className="transfer-dir" role="img" aria-label={direction} title={direction}>
                  {upload ? "↑" : "↓"}
                </span>
                <span className="transfer-name" title={`${from} → ${to}`}>{item.name}</span>
                {item.status === "done" && <span className="transfer-status">{t("transfer.done")}</span>}
                {item.status === "cancelled" && <span className="transfer-status">{t("transfer.cancelled")}</span>}
                {item.status === "running" && (
                  <>
                    <button type="button" className="transfer-action" onClick={() => onCancel(item.id)}>
                      {t("transfer.cancel")}
                    </button>
                    <div className="transfer-progress-row">
                      <div
                        className="transfer-bar"
                        role="progressbar"
                        aria-label={item.name}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={percent}
                      >
                        <div className="transfer-bar-fill" style={{ width: `${percent}%` }} />
                      </div>
                      <span className="transfer-bytes">
                        {formatTransferBytes(item.done)} / {item.total > 0 ? formatTransferBytes(item.total) : "…"}
                      </span>
                      {speed && <span className="transfer-speed">{speed}</span>}
                    </div>
                  </>
                )}
                {item.status === "failed" && (
                  <>
                    <button type="button" className="transfer-action" onClick={() => onRetry(item)}>
                      {t("transfer.retry")}
                    </button>
                    <div className="transfer-error">{item.reason ?? t("transfer.failed")}</div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
