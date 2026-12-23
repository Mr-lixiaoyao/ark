# 发版流程

这里记录 Ark 的版本发布约定，以及 `v0.2.0` 开始的自动化流程。

## 正常发版步骤

1. **合并到 main**：功能分支经过 CI 后合入 `main`，不要直接从 feature 分支发。
2. **升版本**：同时修改 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`（以及两个 lock 文件），三处版本必须一致。
3. **写 CHANGELOG**：在 [CHANGELOG.md](../CHANGELOG.md) 顶部添加本次版本段落。
4. **提交**：例如 `chore(release): v0.2.0`，推送到 `main`。
5. **打 tag 并推送**：

   ```bash
   git tag -a v0.2.0 -m "Ark v0.2.0"
   git push origin main
   git push origin v0.2.0
   ```

6. **等 release workflow**：`.github/workflows/release.yml` 会先跑 `npm run check` 和 tag/版本一致性校验，然后在 `macos-15-intel` runner 上构建 universal（`--target universal-apple-darwin`）的 `.app` + `.dmg`，上传到 GitHub draft release。release job 不使用 `macos-latest`（macOS runner 曾出现排不到实例、15 分钟后被取消的情况）。
7. **检查并发布**：打开 Actions 和 draft release，确认 universal dmg 在、版本号和正文正确，然后手动 publish：

   ```bash
   gh release view v0.2.0
   gh release edit v0.2.0 --draft=false
   ```

8. **发布后验证**：下载对应架构的 dmg，安装、启动、确认版本号和核心流程。

## 签名与公证（可选，但正式对外建议配置）

在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 中配置以下 secrets：

| Secret | 说明 |
| --- | --- |
| `APPLE_CERTIFICATE` | Developer ID Application 证书的 base64 `.p12` |
| `APPLE_CERTIFICATE_PASSWORD` | `.p12` 密码 |
| `APPLE_SIGNING_IDENTITY` | 证书身份名（没有设置时 Tauri 会尝试从证书推断） |
| `APPLE_ID` | Apple ID 邮箱（公证用） |
| `APPLE_PASSWORD` | App 专用密码 |
| `APPLE_TEAM_ID` | Apple Developer Team ID |

- 没有 `APPLE_CERTIFICATE` 时，workflow 自动把 `APPLE_SIGNING_IDENTITY` 设为 `-`，使用 ad-hoc 签名，并把 release 标记为 pre-release。此时下载的 App 首次打开需要在 Finder 里右键 → 打开。
- ad-hoc 签名不等于公证：它只避免 Apple Silicon 上的「已损坏」提示，不能避免 Gatekeeper 的未知开发者提示。
- 配好证书和 Apple ID 相关 secrets 后，Tauri 会自动签名并 notarize；workflow 不再标 pre-release。

## CI

- `.github/workflows/ci.yml`：`pull_request` 和 push 到 `main` 时在 `macos-latest` 上跑 `npm run check`（CI 用 macOS 26 arm64，release 用 Intel 镜像构建 universal）。
- `.github/workflows/release.yml`：仅 `v*` tag 触发；会重复跑 `npm run check`，因为它也可能从任意 commit 打 tag。
- 两个 workflow 都使用 `permissions` 明确声明权限；release job 才需要 `contents: write`。

## 其它约定

- 版本 tag 用 `vX.Y.Z`，必须与 `tauri.conf.json` 的 `version` 一致，否则 release 的 `check` job 直接失败。
- `feat/no-ssh` 是 `64980d7` 的无 SSH 基线分支，不要在上面发版或合入。
- 不要移动或重推已有的版本 tag；需要修复时发新版本。
