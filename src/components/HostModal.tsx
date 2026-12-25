import { useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { SshHost, SshHostInput } from "../api";
import { useT } from "../i18n";
import { joinSshTarget, splitSshTarget } from "../ssh-target";
import { Modal } from "./Modal";
import { SuggestInput } from "./SuggestInput";

interface Props {
  host: SshHost | null;
  groups: string[];
  group?: string;
  copy?: SshHost;
  onSave: (input: SshHostInput) => Promise<void>;
  onClose: () => void;
}

export function HostModal({ host, groups, group, copy, onSave, onClose }: Props) {
  const t = useT();
  const initial = host ?? copy;
  const target = splitSshTarget(initial?.target ?? "");
  const identity = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);

  const browse = async () => {
    try {
      const path = await open({ title: t("hosts.chooseIdentity"), directory: false, multiple: false });
      if (path && identity.current) {
        identity.current.value = path;
        identity.current.focus();
        setError(null);
      }
    } catch (err) {
      setError({ message: String(err) });
    }
  };

  const submit = async (form: HTMLFormElement) => {
    if (busy) return;
    const data = new FormData(form);
    const read = (key: string) => String(data.get(key) ?? "").trim();
    const invalid = (field: string, message: string) => {
      setError({ field, message });
      (form.elements.namedItem(field) as HTMLInputElement).focus();
    };
    const label = read("label");
    const hostname = read("hostname");
    const port = read("port");
    const user = read("user");
    if (!label) return invalid("label", t("hosts.invalidLabel"));
    if (!hostname || /[\s@]/.test(hostname)) return invalid("hostname", t("hosts.invalidHost"));
    if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) {
      return invalid("port", t("hosts.invalidPort"));
    }
    if (/[\s@]/.test(user)) return invalid("user", t("hosts.invalidUser"));

    setError(null);
    setBusy(true);
    try {
      await onSave({
        id: host?.id ?? null,
        label,
        target: joinSshTarget(user, hostname),
        port: port ? Number(port) : null,
        identity_file: read("identity") || null,
        group_name: read("group") || null,
      });
      onClose();
    } catch (err) {
      setError({ message: String(err) });
      setBusy(false);
    }
  };

  const validation = (name: string) => ({
    "aria-invalid": error?.field === name,
    "aria-describedby": error?.field === name ? "host-error" : undefined,
  });
  const message = (...names: string[]) => error && (error.field ? names.includes(error.field) : !names.length)
    ? <div id="host-error" className="modal-error" role="alert">{error.message}</div>
    : null;

  return (
    <Modal title={t(host ? "hosts.editTitle" : copy ? "groups.copyHost" : "hosts.addTitle")} className="host-modal" onClose={onClose} busy={busy}>
      <form
        className="host-form"
        autoComplete="off"
        noValidate
        onInput={(e) => {
          if (error && (!error.field || (e.target as HTMLInputElement).name === error.field)) setError(null);
        }}
        onSubmit={(e) => { e.preventDefault(); void submit(e.currentTarget); }}
      >
        <fieldset className="host-fields" disabled={busy}>
          <div className="host-meta">
            <label className="host-field">
              <span>{t("hosts.fieldLabel")} <span aria-hidden="true">*</span></span>
              <input data-initial-focus name="label" defaultValue={copy ? t("groups.copyName", { name: copy.label }) : host?.label} placeholder={t("hosts.namePlaceholder")} required {...validation("label")} />
            </label>
            <div className="host-field">
              <span>{t("hosts.fieldGroup")}</span>
              <SuggestInput name="group" label={t("hosts.fieldGroup")} initial={initial?.group_name ?? group ?? ""} suggestions={groups} placeholder={t("hosts.groupPlaceholder")} />
            </div>
            {message("label")}
          </div>
          <div className="host-address">
            <label className="host-field">
              <span>{t("hosts.fieldHost")} <span aria-hidden="true">*</span></span>
              <input name="hostname" required spellCheck={false} defaultValue={target.host} placeholder={t("hosts.hostPlaceholder")} {...validation("hostname")} />
            </label>
            <label className="host-field">
              <span>{t("hosts.fieldPort")}</span>
              <input name="port" inputMode="numeric" defaultValue={initial?.port ?? ""} placeholder={t("hosts.portPlaceholder")} {...validation("port")} />
            </label>
            {message("hostname", "port")}
          </div>
          <label className="host-field">
            <span>{t("hosts.fieldUser")}</span>
            <input name="user" spellCheck={false} defaultValue={target.user} placeholder={t("hosts.userPlaceholder")} {...validation("user")} />
          </label>
          {message("user")}
          <div className="host-field">
            <label htmlFor="host-identity">{t("hosts.fieldIdentity")}</label>
            <div className="host-identity">
              <input id="host-identity" name="identity" ref={identity} spellCheck={false} defaultValue={initial?.identity_file ?? ""} placeholder={t("hosts.identityPlaceholder")} />
              <button type="button" className="icon-btn" title={t("hosts.chooseIdentity")} aria-label={t("hosts.chooseIdentity")} onClick={() => void browse()}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v2M3 18l2-6a2 2 0 0 1 2-1h15l-2 7a2 2 0 0 1-2 1.5H5A2 2 0 0 1 3 18Z" />
                </svg>
              </button>
            </div>
          </div>
          {message()}
          <div className="modal-hint">{t("hosts.formHint")}</div>
        </fieldset>
        <div className="host-form-actions">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
          <button type="submit" className="btn primary" disabled={busy}>{t("hosts.save")}</button>
        </div>
      </form>
    </Modal>
  );
}
