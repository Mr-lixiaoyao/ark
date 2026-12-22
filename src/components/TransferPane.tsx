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

/** 底部面板的「传输」tab。只管显示；发起/事件/取消都在 App 侧（面板不常驻可见也要能更新）。 */
export const TransferPane = memo(function TransferPane({ items, onCancel, onRetry, onClearFinished }: Props) {
  const t = useT();
  const active = items.filter((i) => i.status === "running").length;
  const done = items.filter((i) => i.status === "done").length;
  const failed = items.filter((i) => i.status === "failed").length;
  const canClear = items.some((i) => i.status === "done" || i.status === "cancelled");
  const now = Date.now();

  return (
    <div className="transfer-pane">
      {items.length === 0 ? (
        <div className="transfer-empty">
          <div className="transfer-empty-title">{t("transfer.empty")}</div>
          <div className="transfer-empty-hint">{t("transfer.emptyHint")}</div>
        </div>
      ) : (
        <>
          <div className="transfer-summary">
            <span className="transfer-summary-text">
              {t("transfer.summary", { active, done, failed })}
            </span>
            {canClear && (
              <button type="button" className="transfer-clear" onClick={onClearFinished}>
                {t("transfer.clearFinished")}
              </button>
            )}
          </div>
          <div className="transfer-list" role="list">
            {items.map((item) => {
              const percent = transferPercent(item);
              const speed = transferSpeed(item, now);
              const from = item.direction === "upload" ? item.localPath : item.remotePath;
              const to = item.direction === "upload" ? item.remotePath : item.localPath;
              return (
                <div key={item.id} className={`transfer-row ${item.status}`} role="listitem">
                  <span className="transfer-dir" title={t(item.direction === "upload" ? "transfer.upload" : "transfer.download")} aria-hidden="true">
                    {item.direction === "upload" ? "↑" : "↓"}
                  </span>
                  <div className="transfer-main">
                    <div className="transfer-line1">
                      <span className="transfer-name" title={item.name}>{item.name}</span>
                      <span className="transfer-host">{item.hostLabel}</span>
                    </div>
                    <div className="transfer-paths" title={`${from} → ${to}`}>
                      {from} → {to}
                    </div>
                    {item.status === "running" && (
                      <div className="transfer-progress-row">
                        <div
                          className="transfer-bar"
                          role="progressbar"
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
                    )}
                    {item.status === "failed" && (
                      <div className="transfer-error">{item.reason ?? t("transfer.failed")}</div>
                    )}
                    {item.status === "done" && <div className="transfer-status">{t("transfer.done")}</div>}
                    {item.status === "cancelled" && <div className="transfer-status">{t("transfer.cancelled")}</div>}
                  </div>
                  <div className="transfer-actions">
                    {item.status === "running" && (
                      <button type="button" className="transfer-action" onClick={() => onCancel(item.id)}>
                        {t("transfer.cancel")}
                      </button>
                    )}
                    {item.status === "failed" && (
                      <button type="button" className="transfer-action" onClick={() => onRetry(item)}>
                        {t("transfer.retry")}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
});
