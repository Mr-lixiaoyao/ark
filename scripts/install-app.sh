#!/usr/bin/env bash
# 构建并安装 Ark.app 到 /Applications，然后重新注册 LaunchServices。
#
# 为什么需要这个脚本：「打开方式」（Finder 双击 .md 等）依赖 LaunchServices
# 对 com.ark.manager 的注册记录。直接拷贝构建产物会留下多份注册副本
# （target/release 构建产物、旧安装、tauri build 产生的 DMG 挂载残留
# /Volumes/dmg.*），LS 可能把 odoc 打开事件投给错误的副本——表现为
# 双击文件毫无反应。本脚本：
#   1. 只打 .app 包（--bundles app），不产 DMG → 不再污染 LS 记录；
#   2. 安装后 lsregister -f 强制重注册 /Applications 唯一副本。
# 日常启动请固定用 /Applications/Ark.app。
set -euo pipefail
cd "$(dirname "$0")/.."

APP="src-tauri/target/release/bundle/macos/Ark.app"
DEST="/Applications/Ark.app"
LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

echo "==> 构建 release .app（跳过 DMG，避免 LaunchServices 记录残留）"
npm run tauri build -- --bundles app

[ -d "$APP" ] || { echo "构建产物不存在: $APP" >&2; exit 1; }

if [ -d "$DEST" ]; then
  BACKUP="/Applications/Ark.backup-$(date +%Y%m%d-%H%M%S).app"
  echo "==> 备份旧版本 → $BACKUP"
  mv "$DEST" "$BACKUP"
  # 备份副本也会被 LaunchServices 扫描注册（多份同 bundle id 的注册会让
  # 「打开方式」投递目标不确定），移出注册并只保留最近 2 份
  "$LSREG" -u "$BACKUP" || true
  ls -dt /Applications/Ark.backup-*.app 2>/dev/null | tail -n +3 | xargs -I{} sh -c 'lsregister=$0; backup=$1; "$lsregister" -u "$backup" || true; rm -rf "$backup"' "$LSREG" {}
fi

echo "==> 安装到 $DEST"
cp -R "$APP" "$DEST"

# 保险：若曾有人手动覆盖过 bundle 内部分文件，旧 CodeResources 会与内容
# 不匹配，macOS 会把 app 视为损坏、Dock 图标显示为「?」。安装后统一
# ad-hoc 重签，保证签名与内容一致。
echo "==> ad-hoc 重签名"
codesign --force --deep -s - "$DEST"

echo "==> 重注册 LaunchServices"
"$LSREG" -f "$DEST"

echo "完成：$DEST"
echo "提示：若旧实例还在运行，请退出后从 /Applications 重新打开。"
