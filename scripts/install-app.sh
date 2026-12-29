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
BACKUPS="$HOME/Library/Application Support/com.ark.manager/Backups.noindex"
LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

echo "==> 构建 release .app（跳过 DMG，避免 LaunchServices 记录残留）"
npm run tauri build -- --bundles app

[ -d "$APP" ] || { echo "构建产物不存在: $APP" >&2; exit 1; }

# 先验证新包，构建或签名失败时不动已安装的版本。
# 临时签名的 cdhash 随构建变化，macOS 不能沿用旧版隐私授权。只使用本机明确配置的证书。
SIGNING_FILE="$HOME/Library/Application Support/com.ark.manager/local-signing-identity"
IDENTITY="-"
if [ -f "$SIGNING_FILE" ]; then
  IDENTITY="$(cat "$SIGNING_FILE")"
  if ! [[ "$IDENTITY" =~ ^[0-9A-Fa-f]{40}$ ]]; then
    echo "Ark 签名证书指纹无效: $SIGNING_FILE" >&2
    exit 1
  fi
fi
echo "==> 本地签名: $IDENTITY"
codesign --force --deep -s "$IDENTITY" "$APP"
codesign --verify --deep --strict "$APP"
"$LSREG" -u "$PWD/$APP" >/dev/null 2>&1 || true

if [ -d "$DEST" ]; then
  # 同一 bundle id 的旧版留在“应用程序”会被 Spotlight 再次索引，甚至显示旧图标。
  mkdir -p "$BACKUPS"
  BACKUP="$BACKUPS/Ark.backup-$(date +%Y%m%d-%H%M%S).app"
  echo "==> 备份旧版本 → $BACKUP"
  "$LSREG" -u "$DEST" || true
  mv "$DEST" "$BACKUP"
  "$LSREG" -u "$BACKUP" >/dev/null 2>&1 || true
fi

echo "==> 安装到 $DEST"
# 构建目录保留另一份 .app 时，即使主动注销，Spotlight 也可能重新注册该副本。
if ! mv "$APP" "$DEST"; then
  if [ -n "${BACKUP:-}" ] && [ ! -e "$DEST" ]; then
    mv "$BACKUP" "$DEST"
    "$LSREG" -f "$DEST"
  fi
  exit 1
fi

echo "==> 刷新 Ark 的 LaunchServices 和 Spotlight 记录"
for old in /Applications/Ark.backup-*.app "$BACKUPS"/Ark.backup-????????-??????.app; do
  [ -d "$old" ] || continue
  "$LSREG" -u "$old" >/dev/null 2>&1 || true
done
touch "$DEST"
"$LSREG" -f "$DEST"
mdimport -i "$DEST" || echo "Spotlight 未能立即更新 Ark 索引" >&2

# 时间戳按文件名升序排列，仅对本脚本创建的备份保留最近两份。
backups=("$BACKUPS"/Ark.backup-????????-??????.app)
for ((i=0; i<${#backups[@]}-2; i++)); do
  "$LSREG" -u "${backups[i]}" >/dev/null 2>&1 || true
  rm -rf "${backups[i]}"
done

echo "完成：$DEST"
echo "提示：若旧实例还在运行，请退出后从 /Applications 重新打开。"
