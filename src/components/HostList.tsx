import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HostGroupModal, type GroupAction } from "./HostGroupModal";
import type { HostGroupChange, SshHost } from "../api";
import { useT } from "../i18n";
import { Collapse } from "./Collapse";
import { Chevron } from "./Chevron";
import { FolderIcon } from "./FolderIcon";
import {
  allHostGroupKeys,
  buildHostGroups,
  findHostGroup,
  inHostGroup,
  reorderKeys,
  replaceGroupOrder,
  sortHostGroups,
  type HostGroupNode,
} from "../host-groups";
import { dragJustEnded, TREE_DRAG_THRESHOLD_PX } from "../tree-drag";

interface Props {
  hosts: SshHost[];
  /** 首次拉取返回前显示 loading，避免把「还没读到」误呈现成空主机库 */
  loaded: boolean;
  /** hostId → 在线（未断开）的 SSH 终端数 */
  terminalCounts: Record<number, number>;
  onConnect: (host: SshHost) => void;
  folders: string[];
  onGroupChange: (change: HostGroupChange) => Promise<void>;
  onDuplicate: (host: SshHost) => void;
  onAdd: (group?: string) => void;
  onImport: (source: "config" | "windterm", group?: string) => void;
  onEdit: (host: SshHost) => void;
  onDelete: (host: SshHost) => void;
  /** 同一分组的主机 id 新顺序（0..n） */
  onReorderHosts: (ids: number[]) => void;
}

const GROUP_ORDER_KEY = "ark.ssh.groupOrder.v1";

/** 文件夹头 6 + chevron12 + gap5 = 23：主机行从这里开始放图标；再 + icon14 + gap5 = 42 对齐文件夹名 */
const HOST_ICON_INDENT = 23;
const GROUP_DEPTH_INDENT = 16;

type DragSession = {
  kind: "group" | "host";
  key: string;
  /** 组：父 group key（顶层为 ""）；主机：所属 group key（未分组为 ""） */
  parentKey: string;
  label: string;
};

type DropHint = { kind: "group" | "host"; key: string; after: boolean };

type HostMenu = { x: number; y: number; fromAdd?: boolean; group?: string; host?: SshHost; submenu?: boolean };

function readGroupOrder(): string[] {
  try {
    const raw = localStorage.getItem(GROUP_ORDER_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function saveGroupOrder(order: string[]) {
  try {
    if (order.length === 0) localStorage.removeItem(GROUP_ORDER_KEY);
    else localStorage.setItem(GROUP_ORDER_KEY, JSON.stringify(order));
  } catch {
    /* localStorage 不可用时顺序只在本次运行生效 */
  }
}

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

const HostIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <rect x="2.5" y="4.5" width="19" height="15" rx="3" />
    <path d="m6.8 9.2 3.2 2.8-3.2 2.8M12.4 14.8h4.8" />
  </svg>
);

const PlusIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" {...stroke} aria-hidden="true">
    <path d="M8 3v10M3 8h10" />
  </svg>
);
const PlayIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" {...stroke} aria-hidden="true">
    <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" />
    <path d="m5.2 5.8 3.1 2.2-3.1 2.2M8.8 10.4h2.2" />
  </svg>
);
const EditIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" {...stroke} aria-hidden="true">
    <path d="m10.8 2.9 2.3 2.3M2.8 13.2l.9-3.4 7.7-7.7a1 1 0 0 1 1.4 0l1.1 1.1a1 1 0 0 1 0 1.4l-7.7 7.7Z" />
  </svg>
);
const TrashIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" {...stroke} aria-hidden="true">
    <path d="M2.8 4.2h10.4M6.2 4.2V3a.8.8 0 0 1 .8-.8h2a.8.8 0 0 1 .8.8v1.2M4.2 4.2l.5 8.2a1.3 1.3 0 0 0 1.3 1.2h4a1.3 1.3 0 0 0 1.3-1.2l.5-8.2M6.8 6.8v4.2M9.2 6.8v4.2" />
  </svg>
);

/**
 * 左侧「主机」视图：只放主机库。远程文件是独立的右侧栏，不在这里。
 * 本地「文件浏览」不经过这个组件，也不因为本组件挂载而卸载。
 */
export function HostList({ hosts, folders, onGroupChange, onDuplicate, loaded, terminalCounts, onConnect, onAdd, onImport, onEdit, onDelete, onReorderHosts }: Props) {
  const t = useT();
  const [action, setAction] = useState<GroupAction | null>(null);
  const keys = useMemo(() => allHostGroupKeys(hosts, folders), [hosts, folders]);
  const [query, setQuery] = useState("");
  const [groupOrder, setGroupOrder] = useState<string[]>(readGroupOrder);
  const [dragLabel, setDragLabel] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<DropHint | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const ghostPosRef = useRef({ x: 0, y: 0 });
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const dragEndedAtRef = useRef(0);
  const [collapsed, setCollapsed] = useState<Set<string>>(() =>
    loaded ? new Set(keys) : new Set(),
  );
  const collapsedInitRef = useRef(loaded && keys.length > 0);
  const [menu, setMenu] = useState<HostMenu | null>(null);

  // 首次载入主机后默认把所有命名分组收起；用户手动展开/收起后不再被数据刷新重置。
  useEffect(() => {
    if (collapsedInitRef.current || !loaded || keys.length === 0) return;
    collapsedInitRef.current = true;
    setCollapsed(new Set(keys));
  }, [loaded, keys]);

  // 删除主机后清理已不存在的分组顺序 key，别让 localStorage 留垃圾。
  useEffect(() => {
    if (!loaded) return;
    const valid = new Set(keys);
    setGroupOrder((prev) => {
      const next = prev.filter((key) => valid.has(key));
      if (next.length === prev.length) return prev;
      saveGroupOrder(next);
      return next;
    });
  }, [keys, loaded]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  // 拖拽未结束时卸载/切走视图：摘掉 window 监听，避免悬挂。
  useEffect(() => () => dragCleanupRef.current?.(), []);

  const { groups, ungrouped } = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const filtered = needle
      ? hosts.filter((host) => {
          const groupName = host.group_name?.trim() ?? "";
          return `${host.label} ${host.target} ${groupName}`.toLocaleLowerCase().includes(needle);
        })
      : hosts;
    // WindTerm 的 group 字符串用 `>` 表示子目录：本地虚拟机>k8s 是 本地虚拟机 里的 k8s 文件夹。
    const built = buildHostGroups(filtered, needle ? keys.filter((key) => key.toLocaleLowerCase().includes(needle)) : keys);
    return { ...built, groups: sortHostGroups(built.groups, groupOrder) };
  }, [hosts, keys, query, groupOrder]);

  const searching = query.trim().length > 0;
  const visibleCount = groups.length + ungrouped.length;

  const toggleGroup = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const changeGroup = async (change: HostGroupChange) => {
    await onGroupChange(change);
    const remap = (paths: string[]) => paths.flatMap((key) => {
      if (!("source" in change) || !inHostGroup(key, change.source)) return [key];
      if (change.kind === "remove") return [];
      const next = change.target + key.slice(change.source.length);
      return change.kind === "copy" ? [key, next] : [next];
    });
    const order = remap(groupOrder);
    setGroupOrder(order);
    saveGroupOrder(order);
    const next = new Set(remap([...collapsed]));
    if ("target" in change) {
      for (const key of next) {
        if (inHostGroup(change.target, key) && (change.kind === "moveHost" || key !== change.target)) next.delete(key);
      }
    }
    setCollapsed(next);
    setQuery("");
  };

  const renderHost = (host: SshHost, indent?: number, groupKey = "") => {
    const count = terminalCounts[host.id] ?? 0;
    const online = count > 0;
    const isDropTarget = dropHint?.kind === "host" && dropHint.key === String(host.id);
    return (
      <div
        key={host.id}
        className={`host-row ${online ? "online" : ""}${isDropTarget ? (dropHint.after ? " drop-after" : " drop-before") : ""}`}
        data-host-id={host.id}
        data-host-group={groupKey}
        style={indent != null ? { paddingLeft: indent } : undefined}
        title={`${host.target}${host.port != null ? `:${host.port}` : ""}`}
        tabIndex={0}
        onMouseDown={(e) => {
          if ((e.target as Element | null)?.closest("button")) return;
          beginDrag(e, { kind: "host", key: String(host.id), parentKey: groupKey, label: host.label });
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY, host });
        }}
        onDoubleClick={() => {
          if (dragJustEnded(Date.now(), dragEndedAtRef.current)) return;
          onConnect(host);
        }}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && e.key === "Enter") {
            e.preventDefault();
            onConnect(host);
          }
        }}
      >
        <span className="host-row-icon" aria-hidden="true"><HostIcon /></span>
        <span className="host-row-main">
          <span className="host-label">{host.label}</span>
          {online && (
            <span className="host-dot online" title={t("hosts.online")} aria-label={t("hosts.online")} />
          )}
        </span>
        {online && <span className="host-count">{t("hosts.terminalCount", { n: count })}</span>}
        <span className="host-actions">
          <button
            type="button"
            className="host-icon-btn host-connect-btn"
            title={t("hosts.connect")}
            aria-label={t("hosts.connect")}
            onClick={(e) => {
              e.stopPropagation();
              onConnect(host);
            }}
          >
            <PlayIcon />
          </button>
          <button
            type="button"
            className="host-icon-btn"
            title={t("hosts.edit")}
            aria-label={t("hosts.edit")}
            onClick={(e) => {
              e.stopPropagation();
              onEdit(host);
            }}
          >
            <EditIcon />
          </button>
          <button
            type="button"
            className="host-icon-btn host-remove-btn"
            title={t("hosts.remove")}
            aria-label={t("hosts.remove")}
            onClick={(e) => {
              e.stopPropagation();
              onDelete(host);
            }}
          >
            <TrashIcon />
          </button>
        </span>
      </div>
    );
  };

  const groupSiblings = (parentKey: string) =>
    parentKey ? findHostGroup(groups, parentKey)?.children ?? [] : groups;
  const hostSiblings = (groupKey: string) =>
    groupKey ? findHostGroup(groups, groupKey)?.items ?? [] : ungrouped;

  const beginDrag = (e: React.MouseEvent, session: DragSession) => {
    if (e.button !== 0 || searching) return;
    dragCleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    let active = false;
    let drop: DropHint | null = null;

    const teardown = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("blur", cancel);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      dragCleanupRef.current = null;
    };
    const reset = () => {
      teardown();
      setDragLabel(null);
      setDropHint(null);
    };
    const cancel = () => {
      if (active) dragEndedAtRef.current = Date.now();
      reset();
    };
    const move = (ev: MouseEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < TREE_DRAG_THRESHOLD_PX) return;
        active = true;
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
        setDragLabel(session.label);
      }
      ghostPosRef.current = { x: ev.clientX, y: ev.clientY };
      if (ghostRef.current) {
        ghostRef.current.style.transform = `translate(${ev.clientX + 14}px, ${ev.clientY + 12}px)`;
      }
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      let next: DropHint | null = null;
      if (el) {
        if (session.kind === "group") {
          const head = el.closest<HTMLElement>(".host-group-head");
          if (
            head &&
            head.dataset.groupKey &&
            head.dataset.groupKey !== session.key &&
            (head.dataset.groupParent ?? "") === session.parentKey
          ) {
            const rect = head.getBoundingClientRect();
            next = { kind: "group", key: head.dataset.groupKey, after: ev.clientY > rect.top + rect.height / 2 };
          }
        } else {
          const row = el.closest<HTMLElement>(".host-row");
          if (
            row &&
            row.dataset.hostId &&
            row.dataset.hostId !== session.key &&
            (row.dataset.hostGroup ?? "") === session.parentKey
          ) {
            const rect = row.getBoundingClientRect();
            next = { kind: "host", key: row.dataset.hostId, after: ev.clientY > rect.top + rect.height / 2 };
          }
        }
      }
      if (!drop || !next || drop.kind !== next.kind || drop.key !== next.key || drop.after !== next.after) {
        drop = next;
        setDropHint(next);
      }
    };
    const up = () => {
      const didDrag = active;
      const target = drop;
      reset();
      if (!didDrag) return;
      dragEndedAtRef.current = Date.now();
      if (!target) return;
      if (session.kind === "group") {
        const siblingKeys = groupSiblings(session.parentKey).map((group) => group.key);
        const nextKeys = reorderKeys(siblingKeys, session.key, target.key, target.after);
        if (!nextKeys) return;
        const nextOrder = replaceGroupOrder(groupOrder, siblingKeys, nextKeys);
        setGroupOrder(nextOrder);
        saveGroupOrder(nextOrder);
      } else {
        const ids = hostSiblings(session.parentKey).map((host) => String(host.id));
        const nextIds = reorderKeys(ids, session.key, target.key, target.after);
        if (nextIds) onReorderHosts(nextIds.map(Number));
      }
    };

    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    window.addEventListener("blur", cancel);
    dragCleanupRef.current = teardown;
  };

  const renderGroup = (group: HostGroupNode<SshHost>, depth: number, parentKey: string) => {
    const open = searching || !collapsed.has(group.key);
    const isDropTarget = dropHint?.kind === "group" && dropHint.key === group.key;
    return (
      <section key={group.key} className="host-group">
        <button
          type="button"
          className={`host-group-head${isDropTarget ? (dropHint.after ? " drop-after" : " drop-before") : ""}`}
          aria-expanded={open}
          data-group-key={group.key}
          data-group-parent={parentKey}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setMenu({ x: e.clientX, y: e.clientY, group: group.key });
          }}
          onKeyDown={(e) => {
            if (e.key === "F2") {
              e.preventDefault();
              setAction({ kind: "rename", source: group.key });
            }
          }}
          style={{ paddingLeft: 6 + depth * GROUP_DEPTH_INDENT }}
          onMouseDown={(e) => beginDrag(e, { kind: "group", key: group.key, parentKey, label: group.label })}
          onClick={() => {
            if (dragJustEnded(Date.now(), dragEndedAtRef.current)) return;
            toggleGroup(group.key);
          }}
        >
          <Chevron open={open} size={12} />
          <span className="host-group-folder">
            <FolderIcon />
          </span>
          <span className="host-group-name">{group.label}</span>
          <span className="host-group-count">{group.count}</span>
        </button>
        <Collapse open={open}>
          {/* 同级文件夹永远在主机上面，不管用户怎么拖主机顺序 */}
          {group.children.map((child) => renderGroup(child, depth + 1, group.key))}
          {group.items.map((host) => renderHost(host, HOST_ICON_INDENT + depth * GROUP_DEPTH_INDENT, group.key))}
        </Collapse>
      </section>
    );
  };

  const group = menu?.group;
  const selectedHost = menu?.host;
  const item = (key: string, run: () => void, danger = false) => (
    <button
      type="button"
      role="menuitem"
      className={danger ? "ctx-item danger" : "ctx-item"}
      onMouseEnter={() => { if (menu?.submenu) setMenu({ ...menu, submenu: false }); }}
      onClick={() => { setMenu(null); run(); }}
    >
      {t(key)}
    </button>
  );
  const importInto = (source: "config" | "windterm") => {
    setMenu(null);
    if (group) onImport(source, group);
    else onImport(source);
  };
  const importMenu = menu?.submenu && (
    <div
      className="ctx-menu ctx-submenu"
      role="menu"
      aria-label={t("hosts.importHosts")}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const items = [...e.currentTarget.querySelectorAll("button")];
        const index = items.indexOf(e.target as HTMLButtonElement);
        items[(index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
      }}
    >
      <button
        type="button"
        role="menuitem"
        className="ctx-item"
        onClick={() => importInto("config")}
      >
        {t("hosts.menuImportConfig")}
      </button>
      <button
        type="button"
        role="menuitem"
        className="ctx-item"
        onClick={() => importInto("windterm")}
      >
        {t("hosts.menuImportWindterm")}
      </button>
    </div>
  );

  return (
    <div className="host-pane">
      <div className="host-pane-head">
        <span className="host-pane-title">{t("hosts.title")}</span>
        <button
          type="button"
          className="host-add-btn"
          title={t("hosts.addMenu")}
          aria-label={t("hosts.addMenu")}
          aria-haspopup="menu"
          aria-expanded={!!menu?.fromAdd}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setMenu(menu?.fromAdd ? null : { x: rect.right - 190, y: rect.bottom + 4, fromAdd: true });
          }}
        >
          <PlusIcon />
        </button>
      </div>
      <div className="host-filter">
        <input
          className="host-filter-input"
          value={query}
          placeholder={t("hosts.search")}
          aria-label={t("hosts.search")}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div
        className="host-list-body"
        onContextMenu={(e) => {
          const target = e.target as Element | null;
          if (target?.closest("button, .host-row")) return;
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        {!loaded ? (
          <div className="hosts-empty">{t("hosts.loading")}</div>
        ) : hosts.length === 0 && !keys.length ? (
          <div className="hosts-empty">
            <div className="hosts-empty-title">{t("hosts.empty")}</div>
            <div className="hosts-empty-hint">{t("hosts.emptyHint")}</div>
            <button type="button" className="hosts-empty-btn" onClick={() => onAdd()}>
              {t("hosts.add")}
            </button>
            <button type="button" className="hosts-empty-btn" onClick={() => onImport("config")}>
              {t("hosts.configTitle")}
            </button>
          </div>
        ) : visibleCount === 0 ? (
          <div className="hosts-empty">{t("hosts.noMatch")}</div>
        ) : (
          <>
            {groups.map((group) => renderGroup(group, 0, ""))}
            {ungrouped.map((host) => renderHost(host, HOST_ICON_INDENT))}
          </>
        )}
      </div>
      {menu && (
        <div
          className={group || selectedHost ? "ctx-menu host-item-menu" : "ctx-menu host-blank-menu"}
          role="menu"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 380)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - (group ? 224 : selectedHost ? 194 : 114))),
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {selectedHost ? (
            <>
              {item("hosts.connect", () => onConnect(selectedHost))}
              {item("hosts.edit", () => onEdit(selectedHost))}
              <div className="ctx-sep" />
              {item("groups.move", () => setAction({ kind: "moveHost", host: selectedHost }))}
              {item("groups.copyHost", () => onDuplicate(selectedHost))}
              <div className="ctx-sep" />
              {item("hosts.remove", () => onDelete(selectedHost), true)}
            </>
          ) : (
            <>
              {item("hosts.menuNew", () => onAdd(group))}
              {group && (
                <>
                  {item("groups.rename", () => setAction({ kind: "rename", source: group }))}
                  <div className="ctx-sep" />
                  {item("groups.move", () => setAction({ kind: "move", source: group }))}
                  {item("groups.copy", () => setAction({ kind: "copy", source: group }))}
                </>
              )}
              <div className="ctx-submenu-wrap" onMouseEnter={() => { if (!menu.submenu) setMenu({ ...menu, submenu: true }); }}>
                <button
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={!!menu.submenu}
                  className="ctx-item ctx-item-submenu"
                  onClick={() => setMenu({ ...menu, submenu: true })}
                >
                  <span>{t("hosts.menuImport")}</span>
                  <Chevron size={16} className="ctx-submenu-arrow" />
                </button>
                {importMenu}
              </div>
              {group && (
                <>
                  <div className="ctx-sep" />
                  {item("groups.remove", () => setAction({ kind: "remove", source: group }), true)}
                </>
              )}
            </>
          )}
        </div>
      )}
      {action && createPortal(
        <HostGroupModal action={action} hosts={hosts} folders={keys} onClose={() => setAction(null)} onSave={changeGroup} />,
        document.body,
      )}
      {dragLabel && (
        <div
          ref={ghostRef}
          className="host-drag-ghost"
          aria-hidden="true"
          style={{ transform: `translate(${ghostPosRef.current.x + 14}px, ${ghostPosRef.current.y + 12}px)` }}
        >
          {dragLabel}
        </div>
      )}
    </div>
  );
}
