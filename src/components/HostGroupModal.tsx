import { useState } from "react";
import type { HostGroupChange, SshHost } from "../api";
import { groupPath, inHostGroup } from "../host-groups";
import { useT } from "../i18n";
import { Modal } from "./Modal";
import { Select } from "./Select";

export type GroupAction =
  | { kind: "rename" | "copy" | "move" | "remove"; source: string }
  | { kind: "moveHost"; host: SshHost };

interface Props {
  action: GroupAction;
  folders: string[];
  hosts: SshHost[];
  onClose: () => void;
  onSave: (change: HostGroupChange) => Promise<void>;
}

export function HostGroupModal({ action, folders, hosts, onClose, onSave }: Props) {
  const t = useT();
  const source = "source" in action ? action.source : "";
  const parts = groupPath(source);
  const label = parts.pop() ?? "";
  const originalParent = action.kind === "moveHost" ? groupPath(action.host.group_name).join(">") : parts.join(">");
  const [parent, setParent] = useState(originalParent);
  const [name, setName] = useState(action.kind === "copy" ? t("groups.copyName", { name: label }) : label);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const moving = action.kind === "move" || action.kind === "moveHost";
  const removing = action.kind === "remove";
  // 固定用户看到的删除范围，不能让后台刷新把新主机悄悄加入本次确认。
  const [members] = useState(() => source
    ? hosts.filter((h) => inHostGroup(groupPath(h.group_name).join(">"), source))
    : []);
  const [subtree] = useState(() => folders.filter((key) => inHostGroup(key, source)));
  const count = members.length;
  const submit = async () => {
    if (busy) return;
    let change: HostGroupChange;
    if (action.kind === "moveHost") {
      change = { kind: "moveHost", id: action.host.id, target: parent };
    } else if (removing) {
      change = { kind: "remove", source, ids: members.map((h) => h.id), folders: subtree };
    } else {
      const nextName = action.kind === "move" ? label : name.trim();
      if (!nextName || nextName.includes(">")) return setError(t("groups.invalid"));
      const target = parent ? `${parent}>${nextName}` : nextName;
      if (target === source && action.kind !== "copy") return onClose();
      if (folders.includes(target)) return setError(t("groups.exists"));
      change = { kind: action.kind === "copy" ? "copy" : "move", source, target };
    }
    setBusy(true);
    try {
      await onSave(change);
      onClose();
    } catch (err) {
      setError(t(err instanceof Error ? err.message : String(err)));
      setBusy(false);
    }
  };

  return (
    <Modal title={t(action.kind === "move" ? "groups.moveGroup" : `groups.${action.kind}`)} className="group-modal" busy={busy} onClose={onClose}>
      <form className="host-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <fieldset className="host-fields" disabled={busy}>
          {removing ? (
            <div className="group-summary">
              {t("groups.confirm", { name: source, n: count, children: subtree.length - 1 })}
              {count > 0 && (
                <div className="group-members">
                  {members.map((host) => <div key={host.id}>{host.label}</div>)}
                </div>
              )}
              <div className="modal-hint">{t("groups.removeHint")}</div>
            </div>
          ) : (
            <>
              {moving ? (
                <div className="group-summary">{action.kind === "moveHost" ? action.host.label : groupPath(source).join(" / ")}</div>
              ) : (
                <label className="host-field">
                  <span>{t("groups.name")}</span>
                  <input data-initial-focus value={name} onChange={(e) => { setName(e.target.value); setError(""); }} onFocus={(e) => e.target.select()} />
                </label>
              )}
              {action.kind !== "rename" && (
                <div className="host-field" role="group" aria-label={t("groups.destination")}>
                  <span>{t(action.kind === "moveHost" ? "hosts.fieldGroup" : "groups.destination")}</span>
                  <Select
                    value={parent}
                    options={[
                      { value: "", label: t(action.kind === "moveHost" ? "hosts.ungrouped" : "groups.root") },
                      ...folders.filter((key) => !source || !inHostGroup(key, source))
                        .map((key) => ({ value: key, label: groupPath(key).join("  /  ") })),
                    ]}
                    onChange={(value) => { setParent(value); setError(""); }}
                  />
                </div>
              )}
              {source && !moving && (
                <div className="modal-hint">
                  {t(action.kind === "copy" ? "groups.copyHint" : "groups.summary", { n: count, name: source })}
                </div>
              )}
            </>
          )}
          {error && <div role="alert" className="modal-error">{error}</div>}
        </fieldset>
        <div className="host-form-actions">
          <button type="button" data-initial-focus={removing ? true : undefined} className="btn" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
          <button type="submit" className={removing ? "btn group-remove" : "btn primary"} disabled={busy || (moving && parent === originalParent)}>
            {t(removing ? "groups.remove" : moving ? "groups.confirmMove" : "hosts.save")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
