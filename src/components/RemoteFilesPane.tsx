import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { sftpHome, sftpList, sshWaitOnline, type SftpEntry, type SshHost } from "../api";
import { useT } from "../i18n";
import { clampRemotePaneWidth } from "../remote-layout";
import { remoteBreadcrumbs, remoteParent } from "../remote-path";
import { Chevron } from "./Chevron";
import { FolderIcon } from "./FolderIcon";

interface Props {
  /** 当前在右栏显示的主机（随当前终端会话，只读）；null = 还没有已连接主机 */
  host: SshHost | null;
  width: number;
  sidebarWidth: number;
  onWidthChange: (w: number) => void;
  onManageHosts: () => void;
  onHide: () => void;
  /** App 侧远端写操作完成后递增：重读当前根目录 */
  refreshSignal: number;
  onOpenRemote: (host: SshHost, path: string) => void;
  onDownload: (host: SshHost, path: string) => void;
  onUpload: (host: SshHost, dirPath: string) => void;
  onNewFile: (host: SshHost, dirPath: string) => void;
  onNewFolder: (host: SshHost, dirPath: string) => void;
  onRename: (host: SshHost, path: string, oldName: string) => void;
  onDelete: (host: SshHost, path: string, name: string) => void;
  onSendCd: (hostId: number, path: string) => void;
  onSyncFromTerminal: (hostId: number) => void;
  /** 首次读到 home：App 把它当该主机新 SSH 会话的默认 cwd */
  onHomeKnown?: (hostId: number, home: string) => void;
  /** 当前根目录变化：App 用它判断拖入文件时应该上传到哪个远端目录 */
  onRootPathChange?: (hostId: number | null, path: string | null) => void;
  /** 终端输出里报告的新目录（OSC 7）；有新的 n 时右栏自动切换过去 */
  syncRequest: { hostId: number; path: string; n: number } | null;
  /** 右侧栏下方拆分出来的传输区 */
  transferPane?: ReactNode;
}

function FileGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 2.2h5l4 4v7.6h-9Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M8.5 2.2v4h4" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  );
}

export const RemoteFilesPane = memo(function RemoteFilesPane({
  host,
  width,
  sidebarWidth,
  onWidthChange,
  onManageHosts,
  onHide,
  refreshSignal,
  onOpenRemote,
  onDownload,
  onUpload,
  onNewFile,
  onNewFolder,
  onRename,
  onDelete,
  onSendCd,
  onSyncFromTerminal,
  syncRequest,
  onHomeKnown,
  onRootPathChange,
  transferPane,
}: Props) {
  const t = useT();
  const wrapRef = useRef<HTMLElement>(null);
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const liveWidth = useRef(width);
  const frameRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);

  // ===== SFTP 状态 ===== 以 hostId + initialTry 为生命周期；切换主机或点重试会重新从 home 读起。
  const [rootPath, setRootPath] = useState<string | null>(null);
  const [rootStatus, setRootStatus] = useState<"waiting" | "ready" | "error">("waiting");
  const [rootError, setRootError] = useState("");
  const [children, setChildren] = useState<Record<string, SftpEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [loadingPaths, setLoadingPaths] = useState<Set<string>>(() => new Set());
  const [pathErrors, setPathErrors] = useState<Record<string, string>>({});
  const [initialTry, setInitialTry] = useState(0);
  const [navPending, setNavPending] = useState(false);
  const [navError, setNavError] = useState<{ path: string; message: string } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: SftpEntry | null } | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const refreshSeen = useRef(refreshSignal);
  const childrenRef = useRef(children);
  childrenRef.current = children;
  const syncRequestRef = useRef(syncRequest);
  syncRequestRef.current = syncRequest;
  /** syncRequest 是 App 递增的一次性命令号：消费过的 n 不再根据 rootPath 重放 */
  const lastHandledSyncRef = useRef<number | null>(null);
  // 只有在当前 host 的初始加载完成后 syncRequest 才允许导航：切主机那一帧的旧 rootStatus
  // 还是上一台主机的 ready，会把目标路径和 home 的加载同时发出去，甚至被 home 覆盖后又重试一遍。
  const loadedHostIdRef = useRef<number | null>(null);
  const navSeqRef = useRef(0);
  const onRootPathChangeRef = useRef(onRootPathChange);
  onRootPathChangeRef.current = onRootPathChange;

  useEffect(() => {
    navSeqRef.current += 1;
    loadedHostIdRef.current = null;
    setSelectedPath(null);
    if (!host) {
      setRootPath(null);
      setRootStatus("waiting");
      setChildren({});
      setExpanded(new Set());
      return;
    }
    let cancelled = false;
    // 切会话时 App 已经知道目标会话的 cwd：直接用目标路径作为首屏，不要先回 home
    // 再切到 cwd（那样会多出两次 SFTP 往返，就是切换比 WindTerm 慢的根因之一）。
    const request = syncRequestRef.current;
    const requestedPath = request && request.hostId === host.id ? request.path : null;
    setRootPath(null);
    setRootStatus("waiting");
    setRootError("");
    setChildren({});
    setExpanded(new Set());
    setLoadingPaths(new Set());
    setPathErrors({});
    setNavError(null);
    setNavPending(false);

    void (async () => {
      try {
        // 终端里的密码/2FA/首次确认期间 socket 还没建好：由 Rust 连接注册表等待，
        // 不再由前端每 800ms 发起一次 sftpHome（原 80 次轮询）。
        await sshWaitOnline(host.id);
        if (cancelled) return;
        if (requestedPath) {
          try {
            const entries = await sftpList(host.id, requestedPath);
            if (cancelled) return;
            loadedHostIdRef.current = host.id;
            setRootPath(requestedPath);
            setChildren({ [requestedPath]: entries });
            setRootStatus("ready");
            // 目标目录先出来了；home 只用于新会话默认 cwd，后台拿，不挡切换。
            void sftpHome(host.id)
              .then((home) => {
                if (!cancelled) onHomeKnown?.(host.id, home);
              })
              .catch(() => {});
            return;
          } catch {
            // 会话 cwd 可能已经失效：回退到 home。
          }
        }
        const home = await sftpHome(host.id);
        if (cancelled) return;
        onHomeKnown?.(host.id, home);
        const entries = await sftpList(host.id, home);
        if (cancelled) return;
        loadedHostIdRef.current = host.id;
        setRootPath(home);
        setChildren({ [home]: entries });
        setRootStatus("ready");
      } catch (e) {
        if (!cancelled) {
          setRootStatus("error");
          setRootError(String(e));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [host?.id, initialTry]);

  // 让 App 的拖入上传命中当前远端目录；host 切换但初始加载还没完成时先报 null，别把上一台主机的目录当成新主机的。
  useEffect(() => {
    if (!host) {
      onRootPathChangeRef.current?.(null, null);
      return;
    }
    onRootPathChangeRef.current?.(host.id, loadedHostIdRef.current === host.id ? rootPath : null);
  }, [host?.id, rootPath, rootStatus]);

  const loadDir = useCallback(async (hostId: number, path: string): Promise<void> => {
    setLoadingPaths((prev) => new Set(prev).add(path));
    setPathErrors((prev) => {
      if (!(path in prev)) return prev;
      const next = { ...prev };
      delete next[path];
      return next;
    });
    try {
      const entries = await sftpList(hostId, path);
      setChildren((prev) => ({ ...prev, [path]: entries }));
    } catch (e) {
      setPathErrors((prev) => ({ ...prev, [path]: String(e) }));
    } finally {
      setLoadingPaths((prev) => {
        const next = new Set(prev);
        next.delete(path);
        return next;
      });
    }
  }, []);

  const toggleDir = useCallback(
    (entry: SftpEntry) => {
      if (!host) return;
      if (expanded.has(entry.path)) {
        setExpanded((prev) => {
          const next = new Set(prev);
          next.delete(entry.path);
          return next;
        });
        return;
      }
      setExpanded((prev) => new Set(prev).add(entry.path));
      if (!children[entry.path] && !loadingPaths.has(entry.path)) void loadDir(host.id, entry.path);
    },
    [host, expanded, children, loadingPaths, loadDir],
  );

  /// 面包屑 / 上一级：切换当前树的根（到 / 也允许），重新懒加载该层。
  const navigateRoot = useCallback(
    async (path: string) => {
      if (!host) return;
      const seq = ++navSeqRef.current;
      setSelectedPath(null);
      setNavPending(true);
      setNavError(null);
      // 已访问过的目录先用缓存瞬间切过去，再后台刷新：终端会话来回切换时不用每次等 SFTP RTT。
      const cached = childrenRef.current[path];
      if (cached) {
        setRootPath(path);
        setExpanded(new Set());
        setPathErrors({});
        setRootStatus("ready");
      }
      try {
        const entries = await sftpList(host.id, path);
        if (seq !== navSeqRef.current) return;
        setRootPath(path);
        // 保留旧目录缓存：否则每次切走都会把刚看过的目录丢掉，切回来又要重新等 list。
        setChildren((prev) => ({ ...prev, [path]: entries }));
        setExpanded(new Set());
        setPathErrors({});
        setRootStatus("ready");
      } catch (e) {
        if (seq === navSeqRef.current) setNavError({ path, message: String(e) });
      } finally {
        if (seq === navSeqRef.current) setNavPending(false);
      }
    },
    [host],
  );

  // 上传/新建/重命名/删除等由 App 执行完后拉一下根目录（展开状态收拢，与「刷新」一致）。
  useEffect(() => {
    if (refreshSignal === refreshSeen.current) return;
    refreshSeen.current = refreshSignal;
    if (!host || !rootPath) return;
    // 写操作可能落在深层目录：只重读根目录会让子目录旧缓存留到下次展开。
    // 丢弃除当前根以外的缓存，根目录交给 navigateRoot 立即重读。
    setChildren((prev) => {
      const rootEntries = prev[rootPath];
      return rootEntries ? { [rootPath]: rootEntries } : {};
    });
    setPathErrors({});
    void navigateRoot(rootPath);
  }, [refreshSignal, host, rootPath, navigateRoot]);

  // 终端目录同步：解析到 OSC 7 后切到该目录（根目录换成终端的 cwd）。
  useEffect(() => {
    if (!syncRequest || !host || syncRequest.hostId !== host.id) return;
    if (loadedHostIdRef.current !== host.id) return;
    if (rootStatus !== "ready" || !rootPath) return;
    // n 只在 App 递增；消费过就不再响应 rootPath 变化。
    // 否则手动点面包屑/上一级后，effect 重跑又会把目录拉回终端 cwd。
    if (lastHandledSyncRef.current === syncRequest.n) return;
    lastHandledSyncRef.current = syncRequest.n;
    if (syncRequest.path === rootPath) return;
    void navigateRoot(syncRequest.path);
  }, [syncRequest, host, rootStatus, rootPath, navigateRoot]);

  // 右键菜单点外面 / Esc / 窗口尺寸变化都关闭（与编辑器 tab 菜单同规矩）。
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const onResizeMove = useCallback(
    (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      // 拖左边界：向左拖 → 右栏变宽；夹取规则在 remote-layout.ts（主区至少 360px）
      const next = clampRemotePaneWidth(drag.startW + (drag.startX - e.clientX), window.innerWidth, sidebarWidth);
      liveWidth.current = next;
      if (frameRef.current !== null) return;
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null;
        if (wrapRef.current) wrapRef.current.style.width = `${liveWidth.current}px`;
      });
    },
    [sidebarWidth],
  );

  const onResizeEnd = useCallback(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    const moved = dragRef.current !== null;
    dragRef.current = null;
    setDragging(false);
    if (moved) onWidthChange(liveWidth.current);
  }, [onWidthChange]);

  useEffect(() => {
    if (!dragging) return;
    window.addEventListener("mousemove", onResizeMove);
    window.addEventListener("mouseup", onResizeEnd);
    window.addEventListener("blur", onResizeEnd);
    document.body.style.userSelect = "none";
    document.body.dataset.resize = "x";
    return () => {
      window.removeEventListener("mousemove", onResizeMove);
      window.removeEventListener("mouseup", onResizeEnd);
      window.removeEventListener("blur", onResizeEnd);
      document.body.style.userSelect = "";
      delete document.body.dataset.resize;
    };
  }, [dragging, onResizeMove, onResizeEnd]);

  useEffect(
    () => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    },
    [],
  );

  const renderEntries = (path: string, depth: number): ReactNode => {
    const entries = children[path];
    if (!entries) return null;
    return entries.map((entry) => {
      const isDir = entry.kind === "dir";
      const open = isDir && expanded.has(entry.path);
      const loading = loadingPaths.has(entry.path);
      const error = pathErrors[entry.path];
      const selected = selectedPath === entry.path;
      const indent = { paddingLeft: 8 + depth * 14 };
      return (
        <div key={entry.path} className="remote-item">
          <div
            className={`remote-row ${isDir ? "dir" : "file"} ${open ? "open" : ""} ${selected ? "selected" : ""}`}
            style={indent}
            role="treeitem"
            aria-expanded={isDir ? open : undefined}
            aria-selected={selected}
            title={entry.path}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setSelectedPath(entry.path);
              setMenu({ x: e.clientX, y: e.clientY, entry });
            }}
          >
            <button
              type="button"
              className="remote-row-button"
              onClick={() => setSelectedPath(entry.path)}
              onDoubleClick={() => {
                if (isDir) toggleDir(entry);
                else if (host) onOpenRemote(host, entry.path);
              }}
            >              <span className="remote-twisty">{isDir ? <Chevron open={open} size={12} /> : null}</span>
              <span className={`remote-kind ${isDir ? "dir" : "file"}`} aria-hidden="true">
                {isDir ? <FolderIcon size={14} /> : <FileGlyph />}
              </span>
              <span className="remote-name">{entry.name}</span>
              {entry.kind === "symlink" && <span className="remote-symlink">↗</span>}
              {isDir && loading && <span className="remote-row-hint">{t("remote.loading")}</span>}
            </button>
          </div>
          {isDir && open && error && (
            <div className="remote-row-error" style={{ paddingLeft: 25 + depth * 14 }} role="alert">
              <span className="remote-row-error-text">{t("remote.readFailed")}：{error}</span>
              <button
                type="button"
                className="remote-link-btn"
                onClick={() => host && void loadDir(host.id, entry.path)}
              >
                {t("remote.retry")}
              </button>
            </div>
          )}
          {isDir && open && !error && children[entry.path]?.length === 0 && (
            <div className="remote-empty-row" style={{ paddingLeft: 25 + depth * 14 }}>
              {t("remote.emptyDir")}
            </div>
          )}
          {isDir && open && !error && !!children[entry.path]?.length && (
            <div role="group">{renderEntries(entry.path, depth + 1)}</div>
          )}
        </div>
      );
    });
  };

  const crumbs = rootPath ? remoteBreadcrumbs(rootPath) : [];
  const parentPath = rootPath ? remoteParent(rootPath) : null;
  const rootEntries = rootPath ? children[rootPath] : undefined;
  let menuDir = rootPath ?? "/";
  if (menu?.entry) {
    menuDir =
      menu.entry.kind === "dir" ? menu.entry.path : (remoteParent(menu.entry.path) ?? "/");
  }

  return (
    <aside
      ref={wrapRef}
      className={`remote-wrap ${dragging ? "dragging" : ""}`}
      style={{ width }}
      aria-label={t("remote.title")}
    >
      <span
        className="remote-resizer"
        data-resize="x"
        role="separator"
        aria-orientation="vertical"
        aria-label={t("remote.resize")}
        onMouseDown={(e) => {
          e.preventDefault();
          dragRef.current = { startX: e.clientX, startW: width };
          liveWidth.current = width;
          setDragging(true);
        }}
        data-dragging={dragging || undefined}
      />
      <div className="remote-stack">
        <div className="remote-sidebar">
          <div className="remote-head">
          <span className="remote-title">{t("remote.title")}</span>
          <button type="button" className="remote-icon-btn" title={t("remote.hide")} aria-label={t("remote.hide")} onClick={onHide}>
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <path d="M3 3l10 10M13 3 3 13" />
            </svg>
          </button>
        </div>
        {host ? (
          <>
            {/* 只读：右栏随当前终端会话变动，不在这里切换或管理主机 */}
            <div className="remote-host-row" title={`${host.label} · ${host.target}`}>
              <span className="remote-dot" aria-hidden="true" />
              <span className="remote-host-name">{host.label}</span>
            </div>
            {rootStatus === "ready" && rootPath && (
              <div className="remote-path-row">
                <div className="remote-crumbs" aria-label={t("remote.path")} title={rootPath}>
                  {crumbs.map((c, i) => (
                    <span key={c.path} className="remote-crumb-wrap">
                      {/* 根 crumb 自身就是 `/`：再画分隔符会变成 `// home` */}
                      {i > 1 && <span className="remote-crumb-sep" aria-hidden="true">/</span>}
                      <button
                        type="button"
                        className="remote-crumb"
                        onClick={() => c.path !== rootPath && void navigateRoot(c.path)}
                        aria-current={c.path === rootPath ? "page" : undefined}
                      >
                        {c.label}
                      </button>
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  className="remote-tool-btn"
                  title={t("remote.syncFromTerminal")}
                  aria-label={t("remote.syncFromTerminal")}
                  onClick={() => onSyncFromTerminal(host.id)}
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="8" cy="8" r="5" />
                    <path d="M8 1v2M8 13v2M1 8h2M13 8h2" />
                    <circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="remote-tool-btn"
                  title={t("remote.openTerminalHere")}
                  aria-label={t("remote.openTerminalHere")}
                  onClick={() => onSendCd(host.id, rootPath)}
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" />
                    <path d="m4.8 6 2.3 2-2.3 2M8.4 10.2h2.6" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="remote-tool-btn"
                  title={t("remote.up")}
                  aria-label={t("remote.up")}
                  disabled={!parentPath || navPending}
                  onClick={() => parentPath && void navigateRoot(parentPath)}
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M8 13V3M4 7l4-4 4 4" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="remote-tool-btn"
                  title={t("remote.refresh")}
                  aria-label={t("remote.refresh")}
                  disabled={navPending}
                  onClick={() => rootPath && void navigateRoot(rootPath)}
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3.2h-3.2" />
                  </svg>
                </button>
              </div>
            )}
            {navError && (
              <div className="remote-nav-error" role="alert">
                <span className="remote-nav-error-text">{t("remote.navFailed")}：{navError.message}</span>
                <button type="button" className="remote-link-btn" onClick={() => void navigateRoot(navError.path)}>
                  {t("remote.retry")}
                </button>
              </div>
            )}
            <div className="remote-body">
              {rootStatus === "waiting" && (
                <div className="remote-pending" role="status">
                  <div className="remote-spinner" aria-hidden="true" />
                  <div className="remote-pending-title">{t("remote.waitingTitle")}</div>
                  <div className="remote-pending-hint">{t("remote.waitingHint")}</div>
                </div>
              )}
              {rootStatus === "error" && (
                <div className="remote-empty" role="alert">
                  <div className="remote-empty-title">{t("remote.failedTitle")}</div>
                  <div className="remote-empty-hint">{rootError}</div>
                  <button
                    type="button"
                    className="remote-empty-btn"
                    onClick={() => setInitialTry((n) => n + 1)}
                  >
                    {t("remote.retry")}
                  </button>
                </div>
              )}
              {rootStatus === "ready" && rootPath && rootEntries && (
                <div
                  className="remote-tree"
                  role="tree"
                  aria-label={t("remote.treeLabel")}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMenu({ x: e.clientX, y: e.clientY, entry: null });
                  }}
                >
                  {rootEntries.length === 0 ? (
                    <div className="remote-empty-row">{t("remote.emptyDir")}</div>
                  ) : (
                    renderEntries(rootPath, 0)
                  )}
                  {navPending && <div className="remote-tree-busy">{t("remote.loading")}</div>}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="remote-body">
            <div className="remote-empty">
              <div className="remote-empty-title">{t("remote.empty")}</div>
              <div className="remote-empty-hint">{t("remote.emptyHint")}</div>
              <button type="button" className="remote-empty-btn" onClick={onManageHosts}>
                {t("remote.goHosts")}
              </button>
            </div>
          </div>
        )}
        </div>
        {transferPane}
      </div>
      {menu && host && (
        <div
          className="ctx-menu remote-menu"
          role="menu"
          style={{
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 210)),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 360)),
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {menu.entry && menu.entry.kind !== "dir" && (
            <>
              <button type="button" role="menuitem" className="ctx-item" onClick={() => { setMenu(null); onOpenRemote(host, menu.entry!.path); }}>
                {t("remote.edit")}
              </button>
              <button type="button" role="menuitem" className="ctx-item" onClick={() => { setMenu(null); onDownload(host, menu.entry!.path); }}>
                {t("remote.download")}
              </button>
              <div className="ctx-sep" />
            </>
          )}
          <button type="button" role="menuitem" className="ctx-item" onClick={() => { setMenu(null); onUpload(host, menuDir); }}>
            {t("remote.uploadHere")}
          </button>
          <button type="button" role="menuitem" className="ctx-item" onClick={() => { setMenu(null); onNewFile(host, menuDir); }}>
            {t("remote.newFile")}
          </button>
          <button type="button" role="menuitem" className="ctx-item" onClick={() => { setMenu(null); onNewFolder(host, menuDir); }}>
            {t("remote.newFolder")}
          </button>
          <button type="button" role="menuitem" className="ctx-item" onClick={() => { setMenu(null); onSendCd(host.id, menuDir); }}>
            {t("remote.openTerminalHere")}
          </button>
          <button type="button" role="menuitem" className="ctx-item" onClick={() => { setMenu(null); if (rootPath) void navigateRoot(rootPath); }}>
            {t("remote.refresh")}
          </button>
          {menu.entry && (
            <>
              <div className="ctx-sep" />
              <button type="button" role="menuitem" className="ctx-item" onClick={() => { setMenu(null); onRename(host, menu.entry!.path, menu.entry!.name); }}>
                {t("remote.rename")}
              </button>
              <button type="button" role="menuitem" className="ctx-item" onClick={() => { setMenu(null); onDelete(host, menu.entry!.path, menu.entry!.name); }}>
                {t("remote.delete")}
              </button>
            </>
          )}
          <div className="ctx-sep" />
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              const value = menu.entry ? menu.entry.path : (rootPath ?? "/");
              setMenu(null);
              void navigator.clipboard.writeText(value).catch(() => {});
            }}
          >
            {t("remote.copyPath")}
          </button>
        </div>
      )}
          </aside>
  );
});
