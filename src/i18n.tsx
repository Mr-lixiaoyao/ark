import { createContext, useCallback, useContext, type ReactNode } from "react";

export type Lang = "zh" | "en";

type Entry = { zh: string; en: string };

const DICT: Record<string, Entry> = {
  // ===== 侧栏 =====
  "nav.projects": { zh: "项目总览", en: "Projects" },
  "nav.explorer": { zh: "文件浏览", en: "Explorer" },
  "nav.git": { zh: "变更", en: "Changes" },
  "nav.settings": { zh: "设置", en: "Settings" },
  "nav.collapse": { zh: "折叠侧栏（⌘B）", en: "Collapse sidebar (⌘B)" },
  "nav.expand": { zh: "展开侧栏（⌘B）", en: "Expand sidebar (⌘B)" },
  "nav.checkRemotes": { zh: "检查所有项目的远程更新", en: "Check all projects for remote updates" },
  "nav.explorerHint": { zh: "浏览与编辑文件", en: "Browse and edit files" },
  "nav.gitHint": { zh: "查看与提交变更", en: "View and commit changes" },
  "nav.needProject": { zh: "先在总览中进入一个项目", en: "Enter a project in Projects first" },

  // ===== 状态栏 =====
  "status.switchBranch": { zh: "切换分支", en: "Switch branch" },
  "status.dirty": { zh: "工作区有未提交的修改", en: "Uncommitted changes in working tree" },
  "status.notGit": { zh: "非 Git 仓库", en: "Not a Git repository" },
  "status.ready": { zh: "就绪", en: "Ready" },
  "status.dirtyCount": { zh: "{n} 处修改", en: "{n} changes" },
  "status.expandTerminal": { zh: "展开终端面板", en: "Expand terminal panel" },
  "status.collapseTerminal": { zh: "收起终端面板", en: "Collapse terminal panel" },
  "status.expandPanel": { zh: "展开底部面板", en: "Expand bottom panel" },
  "status.collapsePanel": { zh: "收起底部面板", en: "Collapse bottom panel" },
  "status.panelExpand": { zh: "⌃ 面板", en: "⌃ Panel" },
  "status.panelCollapse": { zh: "⌄ 面板", en: "⌄ Panel" },
  "panel.terminal": { zh: "终端", en: "Terminal" },
  "panel.log": { zh: "日志", en: "Log" },
  "status.noBranches": { zh: "暂无分支", en: "No branches" },
  "status.localBranches": { zh: "本地分支", en: "Local branches" },
  "status.remoteBranches": { zh: "远程分支", en: "Remote branches" },
  "status.syncDone": { zh: "同步完成", en: "Sync complete" },
  "status.pullPart": { zh: "拉取 {msg}", en: "Pulled: {msg}" },
  "status.pushPart": { zh: "推送 {msg}", en: "Pushed: {msg}" },

  // ===== 顶部标题栏 =====
  "tb.back": { zh: "后退", en: "Back" },
  "tb.forward": { zh: "前进", en: "Forward" },
  "tb.searchPlaceholder": { zh: "搜索当前项目文件…（⌘P）", en: "Search files in current project… (⌘P)" },
  "tb.searchNoProject": { zh: "选择项目后可搜索文件", en: "Select a project to search files" },
  "tb.noResults": { zh: "无匹配文件", en: "No matching files" },
  "tb.toggleSidebar": { zh: "切换主侧栏（⌘B）", en: "Toggle Primary Side Bar (⌘B)" },
  "tb.togglePanel": { zh: "切换面板（⌘J）", en: "Toggle Panel (⌘J)" },

  // ===== 终端 =====
  "term.tabTitle": { zh: "点击切换 · × 关闭", en: "Click to switch · × to close" },
  "term.close": { zh: "关闭终端", en: "Close terminal" },
  "term.new": { zh: "新建终端（当前项目根目录）", en: "New terminal (project root)" },
  "term.newInDir": { zh: "选择目录新建终端…", en: "New terminal in folder…" },
  "term.split": { zh: "拆分终端", en: "Split Terminal" },
  "term.kill": { zh: "终止终端", en: "Kill Terminal" },
  "term.killAll": { zh: "关闭全部终端", en: "Kill All Terminals" },
  "term.more": { zh: "更多操作", en: "More Actions" },
  "term.hint": { zh: "点击右上角 ＋ 新建终端，或在文件树中右键目录选择「在终端中打开」", en: "Click ＋ at the top right for a new terminal, or right-click a folder in the file tree and choose \"Open in Terminal\"" },
  "panel.maximize": { zh: "最大化面板", en: "Maximize Panel Size" },
  "panel.restore": { zh: "恢复面板大小", en: "Restore Panel Size" },
  "panel.close": { zh: "关闭面板", en: "Close Panel" },

  // ===== 文件树 =====
  "tree.newFile": { zh: "新建文件", en: "New file" },
  "tree.newFolder": { zh: "新建文件夹", en: "New folder" },
  "tree.rename": { zh: "重命名", en: "Rename" },
  "tree.delete": { zh: "删除", en: "Delete" },
  "tree.reveal": { zh: "在访达中显示", en: "Reveal in Finder" },
  "tree.openTerminal": { zh: "在终端中打开", en: "Open in Terminal" },
  "tree.openEditor": { zh: "在编辑器中打开", en: "Open in Editor" },
  "tree.search": { zh: "搜索文件…", en: "Search files…" },
  "tree.collapseAll": { zh: "全部折叠", en: "Collapse all" },
  "tree.refresh": { zh: "刷新", en: "Refresh" },
  "tree.loading": { zh: "加载中…", en: "Loading…" },
  "tree.empty": { zh: "目录为空或已被 .gitignore 过滤", en: "Directory empty or filtered by .gitignore" },
  "tree.noMatch": { zh: "没有匹配的文件", en: "No matching files" },
  "tree.newFileName": { zh: "新建文件名：", en: "New file name:" },
  "tree.newFolderName": { zh: "新建文件夹名：", en: "New folder name:" },
  "tree.renameTo": { zh: "重命名为：", en: "Rename to:" },
  "tree.deleteConfirm": { zh: "删除{kind}「{name}」？\n（将从磁盘永久删除，不可恢复）", en: "Delete {kind} \"{name}\"?\n(Permanently removed from disk, cannot be undone)" },
  "tree.dir": { zh: "目录", en: "directory" },
  "tree.file": { zh: "文件", en: "file" },
  "tree.created": { zh: "已创建 {name}", en: "Created {name}" },
  "tree.deleted": { zh: "已删除 {name}", en: "Deleted {name}" },
  "tree.renamed": { zh: "已重命名为 {name}", en: "Renamed to {name}" },

  // ===== 项目列表 =====
  "proj.section": { zh: "项目", en: "Projects" },
  "proj.add": { zh: "添加项目", en: "Add project" },
  "proj.loading": { zh: "加载中…", en: "Loading…" },
  "proj.empty": { zh: "还没有项目", en: "No projects yet" },
  "proj.emptyHint": { zh: "添加一个 Git 仓库文件夹，开始管理", en: "Add a Git repository folder to get started" },
  "proj.notExist": { zh: "路径不存在", en: "Path does not exist" },
  "proj.notGit": { zh: "非 Git 仓库", en: "Not a Git repository" },
  "proj.dirtyCount": { zh: "● {n} 处修改", en: "● {n} changes" },
  "proj.cardTitle": { zh: "单击查看 Git 情况，双击进入项目", en: "Click for Git info, double-click to enter" },
  "proj.remoteBehind": { zh: "远程有新提交（落后 {n}）", en: "New remote commits ({n} behind)" },
  "proj.removeTitle": { zh: "从 Ark 移除（不删除磁盘文件）", en: "Remove from Ark (files on disk are kept)" },
  "proj.removeConfirm": { zh: "从 Ark 移除「{name}」？\n（不会删除磁盘上的任何文件）", en: "Remove \"{name}\" from Ark?\n(No files on disk will be deleted)" },
  "proj.chooseTitle": { zh: "选择 Git 项目文件夹", en: "Choose a Git project folder" },

  // ===== 项目总览 =====
  "ov.welcome": { zh: "欢迎使用 Ark", en: "Welcome to Ark" },
  "ov.welcomeSub": { zh: "一条方舟，装下你所有的 Git 项目", en: "One Ark for all your Git projects" },
  "ov.addDesc": { zh: "选择一个 Git 仓库文件夹开始管理", en: "Choose a Git repository folder to get started" },
  "ov.heroTitle": { zh: "想在 {name} 中做点什么？", en: "What would you like to do in {name}?" },
  "ov.enter": { zh: "进入项目", en: "Enter project" },
  "ov.enterDesc": { zh: "浏览文件树，使用 Monaco 编辑代码", en: "Browse the file tree and edit code with Monaco" },
  "ov.revealDesc": { zh: "打开项目所在的系统文件夹", en: "Open the project's folder in the system" },
  "ov.refreshGit": { zh: "刷新 Git 状态", en: "Refresh Git status" },
  "ov.refreshGitDesc": { zh: "重新读取分支、变更与提交历史", en: "Reload branch, changes and commit history" },
  "ov.pulling": { zh: "↓ 拉取中…", en: "↓ Pulling…" },
  "ov.pushing": { zh: "↑ 推送中…", en: "↑ Pushing…" },
  "ov.notGit": { zh: "该目录不是 Git 仓库，进入项目仍可浏览文件", en: "Not a Git repository; you can still browse files" },
  "ov.gitStatus": { zh: "Git 状态", en: "Git status" },
  "ov.tracking": { zh: "跟踪 {up} · ↑{a} ↓{b}", en: "Tracking {up} · ↑{a} ↓{b}" },
  "ov.conflicts": { zh: "{n} 处冲突", en: "{n} conflicts" },
  "ov.remoteAhead": { zh: "● 远程有 {n} 个新提交", en: "● {n} new remote commits" },
  "ov.noUpstream": { zh: "未设置上游分支", en: "No upstream branch" },
  "ov.changes": { zh: "变更文件", en: "Changed files" },
  "ov.clean": { zh: "工作区干净 ✓", en: "Working tree clean ✓" },
  "ov.moreFiles": { zh: "…还有 {n} 个，进入项目查看全部", en: "…{n} more — enter the project to see all" },
  "ov.recent": { zh: "最近提交", en: "Recent commits" },
  "ov.noCommits": { zh: "暂无提交", en: "No commits yet" },
  "ov.footHint": { zh: "双击侧栏项目进入文件浏览，或使用底部 Git 面板操作", en: "Double-click a project in the sidebar to browse files" },
  "ov.staged": { zh: "已暂存", en: "Staged" },
  "ov.unstaged": { zh: "未暂存", en: "Unstaged" },

  // ===== 编辑器 =====
  "ed.empty": { zh: "从左侧选择一个文件以查看或编辑", en: "Choose a file on the left to view or edit" },
  "ed.emptyHint": { zh: "Cmd+S 保存 · 底部 Git 面板可提交/推送/拉取", en: "Cmd+S to save · commit/push/pull in the Changes view" },
  "ed.binary": { zh: "二进制文件，暂不支持查看", en: "Binary file, not supported yet" },
  "ed.loading": { zh: "加载中…", en: "Loading…" },
  "ed.dirty": { zh: "有未保存的修改", en: "Unsaved changes" },
  "ed.close": { zh: "关闭", en: "Close" },
  "ed.externalBar": { zh: "文件已在外部被修改", en: "File modified externally" },
  "ed.reload": { zh: "重新加载", en: "Reload" },
  "ed.diffHint": { zh: "差异视图：左侧为已提交版本（只读），右侧为工作区内容（可编辑），Cmd+S 保存后写回文件", en: "Diff view: left is the committed version (read-only), right is the working tree (editable); Cmd+S writes back" },
  "ed.closeConfirm": { zh: "「{name}」有未保存的修改，确定关闭？", en: "\"{name}\" has unsaved changes. Close anyway?" },
  "ed.saved": { zh: "已保存 {name}", en: "Saved {name}" },
  "ed.binaryDiff": { zh: "二进制文件暂不支持 diff", en: "Diff not supported for binary files" },

  // ===== 变更视图 =====
  "git.title": { zh: "变更", en: "Changes" },
  "git.count": { zh: "变更（{n}）", en: "Changes ({n})" },
  "git.refresh": { zh: "刷新", en: "Refresh" },
  "git.more": { zh: "更多操作", en: "More actions" },
  "git.sync": { zh: "⇄ 同步（拉取 + 推送）", en: "⇄ Sync (pull + push)" },
  "git.pull": { zh: "↓ 拉取", en: "↓ Pull" },
  "git.push": { zh: "↑ 推送", en: "↑ Push" },
  "git.fetch": { zh: "⤓ 抓取远程", en: "⤓ Fetch" },
  "git.newBranch": { zh: "⑂ 新建分支…", en: "⑂ Create branch…" },
  "git.deleteBranch": { zh: "✕ 删除分支…", en: "✕ Delete branch…" },
  "git.undoCommit": { zh: "⟲ 撤销最近一次提交", en: "⟲ Undo last commit" },
  "git.showLog": { zh: "☰ 查看最近提交", en: "☰ Show recent commits" },
  "git.hideLog": { zh: "☰ 隐藏最近提交", en: "☰ Hide recent commits" },
  "git.commitPlaceholder": { zh: "提交信息（⌘/Ctrl+Enter 提交）", en: "Commit message (⌘/Ctrl+Enter to commit)" },
  "git.aiGen": { zh: "AI 自动生成提交信息（基于已暂存内容）", en: "Generate commit message with AI (from staged changes)" },
  "git.committing": { zh: "提交中…", en: "Committing…" },
  "git.commit": { zh: "提交", en: "Commit" },
  "git.commitCount": { zh: "提交（{n}）", en: "Commit ({n})" },
  "git.stagedGroup": { zh: "已暂存 · {n}", en: "Staged · {n}" },
  "git.changesGroup": { zh: "更改 · {n}", en: "Changes · {n}" },
  "git.unstageAll": { zh: "取消全部暂存", en: "Unstage all" },
  "git.stageAll": { zh: "暂存全部", en: "Stage all" },
  "git.discardAll": { zh: "放弃全部未暂存修改", en: "Discard all unstaged changes" },
  "git.stage": { zh: "暂存", en: "Stage" },
  "git.unstage": { zh: "取消暂存", en: "Unstage" },
  "git.discard": { zh: "放弃修改", en: "Discard changes" },
  "git.clean": { zh: "工作区干净 ✓", en: "Working tree clean ✓" },
  "git.readFail": { zh: "读取状态失败", en: "Failed to read status" },
  "git.selectProject": { zh: "在项目总览中选择一个项目", en: "Select a project in Projects view" },
  "git.recent": { zh: "最近提交", en: "Recent commits" },
  "git.noCommits": { zh: "暂无提交", en: "No commits yet" },
  "git.diffTitle": { zh: "单击在编辑区查看差异", en: "Click to view diff in the editor" },
  "git.newBranchPrompt": { zh: "新分支名（从当前分支创建并切换）：", en: "New branch name (created from current, then switch):" },
  "git.deleteBranchPrompt": { zh: "删除分支名：", en: "Branch name to delete:" },
  "git.deleteBranchConfirm": { zh: "删除分支「{name}」？\n（未合并的分支无法删除）", en: "Delete branch \"{name}\"?\n(Unmerged branches cannot be deleted)" },
  "git.undoConfirm": { zh: "撤销最近一次提交？\n（更改将保留在暂存区，不会丢失）", en: "Undo the last commit?\n(Changes stay staged, nothing is lost)" },
  "git.discardConfirm": { zh: "放弃对 {label} 的修改？\n（工作区的未提交更改将不可恢复）", en: "Discard changes to {label}?\n(Uncommitted working-tree changes will be lost)" },
  "git.discarded": { zh: "已放弃修改", en: "Changes discarded" },
  "git.committed": { zh: "提交成功", en: "Committed" },
  "git.branchCreated": { zh: "已创建并切换到 {name}", en: "Created and switched to {name}" },
  "git.branchDeleted": { zh: "已删除分支 {name}", en: "Deleted branch {name}" },
  "git.undoDone": { zh: "已撤销最近一次提交", en: "Last commit undone" },
  "git.pullDone": { zh: "拉取完成", en: "Pull complete" },
  "git.pushDone": { zh: "推送成功", en: "Push complete" },
  "git.fetchDone": { zh: "抓取完成", en: "Fetch complete" },
  "git.needStage": { zh: "没有已暂存的变更，请先暂存文件", en: "No staged changes — stage files first" },
  "git.remoteUpdate": { zh: "远程有 {n} 个新提交", en: "{n} new remote commits" },
  "git.pushUpstream": { zh: "↑ 推送并设置上游", en: "↑ Push and set upstream" },
  "git.pushUpstreamDone": { zh: "已推送并设置上游", en: "Pushed and set upstream" },
  "git.remotes": { zh: "⑃ 远程仓库…", en: "⑃ Remotes…" },
  "git.hideRemotes": { zh: "⑃ 隐藏远程仓库", en: "⑃ Hide remotes" },
  "git.remotesTitle": { zh: "远程仓库 · {n}", en: "Remotes · {n}" },
  "git.remotesEmpty": { zh: "还没有远程仓库，点 ＋ 添加", en: "No remotes yet — click ＋ to add one" },
  "git.addRemote": { zh: "添加远程仓库", en: "Add remote" },
  "git.remoteNameLabel": { zh: "名称", en: "Name" },
  "git.remoteUrlLabel": { zh: "地址（URL）", en: "URL" },
  "git.remoteAdded": { zh: "已添加远程 {name}", en: "Added remote {name}" },
  "git.removeRemote": { zh: "删除远程", en: "Remove remote" },
  "git.removeRemoteConfirm": { zh: "删除远程「{name}」？\n（仅移除配置，不影响本地分支与提交）", en: "Remove remote \"{name}\"?\n(Only the config is removed; local branches and commits are untouched)" },
  "git.remoteRemoved": { zh: "已删除远程 {name}", en: "Removed remote {name}" },
  "git.editRemoteUrl": { zh: "修改地址", en: "Edit URL" },
  "git.setUrlPrompt": { zh: "「{name}」的新地址：", en: "New URL for \"{name}\":" },
  "git.remoteUrlSet": { zh: "已更新 {name} 的地址", en: "Updated URL for {name}" },
  "git.renameBranch": { zh: "✎ 重命名分支…", en: "✎ Rename branch…" },
  "git.renameBranchPrompt": { zh: "要重命名的分支（默认当前分支）：", en: "Branch to rename (defaults to current):" },
  "git.renameBranchNewLabel": { zh: "新分支名", en: "New name" },
  "git.branchRenamed": { zh: "已重命名为 {name}", en: "Renamed to {name}" },
  "git.upstreamTrack": { zh: "↑{a} ↓{b}", en: "↑{a} ↓{b}" },
  "git.kindAdded": { zh: "新增", en: "added" },
  "git.kindModified": { zh: "修改", en: "modified" },
  "git.kindDeleted": { zh: "删除", en: "deleted" },
  "git.kindRenamed": { zh: "重命名", en: "renamed" },
  "git.kindConflict": { zh: "冲突", en: "conflict" },
  "git.kindTypechange": { zh: "类型变化", en: "typechange" },

  // ===== 设置 =====
  "set.title": { zh: "设置", en: "Settings" },
  "set.close": { zh: "关闭", en: "Close" },
  "set.appearance": { zh: "外观", en: "Appearance" },
  "set.theme": { zh: "主题", en: "Theme" },
  "set.themeLight": { zh: "浅色", en: "Light" },
  "set.themeDark": { zh: "深色", en: "Dark" },
  "set.themeSystem": { zh: "跟随系统", en: "System" },
  "set.lang": { zh: "语言", en: "Language" },
  "set.langZh": { zh: "中文", en: "中文" },
  "set.langEn": { zh: "English", en: "English" },
  "set.sidebarCollapsed": { zh: "默认折叠侧栏", en: "Collapse sidebar by default" },
  "set.sidebarHint": { zh: "随时可用 ⌘B 折叠或展开侧栏", en: "Use ⌘B anytime to collapse or expand the sidebar" },
  "set.editor": { zh: "编辑器", en: "Editor" },
  "set.fontSize": { zh: "字号", en: "Font size" },
  "set.tabSize": { zh: "Tab 宽度", en: "Tab width" },
  "set.minimap": { zh: "小地图", en: "Minimap" },
  "set.wordWrap": { zh: "自动换行", en: "Word wrap" },
  "set.remote": { zh: "远程更新提醒", en: "Remote update reminders" },
  "set.pollInterval": { zh: "检查间隔", en: "Check interval" },
  "set.pollHint": { zh: "应用启动时和每次检查间隔到期时自动 fetch 远程仓库", en: "Fetch remotes on startup and at each interval" },
  "set.every5m": { zh: "每 5 分钟", en: "Every 5 minutes" },
  "set.every10m": { zh: "每 10 分钟", en: "Every 10 minutes" },
  "set.every30m": { zh: "每 30 分钟", en: "Every 30 minutes" },
  "set.every1m": { zh: "每 1 分钟", en: "Every 1 minute" },
  "set.badge": { zh: "Git 状态徽标", en: "Git status badge" },
  "set.badgeAuto": { zh: "自动刷新", en: "Auto refresh" },
  "set.badgeHint": { zh: "定时重查当前项目的分支与修改数；进入项目、保存文件、Git 操作后仍会即时刷新", en: "Periodically re-check the current project's branch and change count; also refreshes on entering, saving, and Git actions" },
  "set.ai": { zh: "AI 提交信息", en: "AI commit messages" },
  "set.aiHint": { zh: "兼容 OpenAI 格式的任意服务（OpenAI / DeepSeek / Kimi / 通义等）；暂存文件后在提交框旁点 ✨ 自动生成提交信息", en: "Any OpenAI-compatible service (OpenAI / DeepSeek / Kimi / Qwen…); stage files, then click ✨ next to the commit box" },

  // ===== 日志 =====
  "log.title": { zh: "应用日志", en: "App log" },
  "log.refresh": { zh: "刷新", en: "Refresh" },
  "log.clear": { zh: "清空", en: "Clear" },
  "log.empty": { zh: "暂无日志", en: "No logs yet" },
  "log.clearConfirm": { zh: "清空所有日志？", en: "Clear all logs?" },

  // ===== 通用 =====
  "common.allSynced": { zh: "所有项目均已同步 ✓", en: "All projects are in sync ✓" },
  "common.remoteUpdates": { zh: "{n} 个项目有远程更新（{list}）", en: "{n} project(s) have remote updates ({list})" },
  "common.confirm": { zh: "确定", en: "OK" },
  "common.ok": { zh: "确定", en: "OK" },
  "common.cancel": { zh: "取消", en: "Cancel" },
};

export function t(lang: Lang, key: string, vars?: Record<string, string | number>): string {
  const entry = DICT[key];
  let out = entry ? entry[lang] : key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      out = out.split(`{${k}}`).join(String(v));
    }
  }
  return out;
}

export const LangCtx = createContext<Lang>("zh");

export function useLang(): Lang {
  return useContext(LangCtx);
}

export function useT() {
  const lang = useLang();
  return useCallback(
    (key: string, vars?: Record<string, string | number>) => t(lang, key, vars),
    [lang],
  );
}

export function LangProvider({ lang, children }: { lang: Lang; children: ReactNode }) {
  return <LangCtx.Provider value={lang}>{children}</LangCtx.Provider>;
}
