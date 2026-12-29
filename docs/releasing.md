# 发版流程

自 `v0.2.4` 之后，自动发布暂时只构建 Apple Silicon（ARM64）版本。Intel Mac 用户可按 [README](../README.md#打包与安装) 在本机编译。已发布的通用安装包保持原样。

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

6. **等待构建**。`.github/workflows/release.yml` 在 `macos-latest` 上校验 tag 和版本号，运行 `npm run check`，再用 `--target aarch64-apple-darwin --bundles app,dmg` 构建并上传应用压缩包和 DMG 到发布草稿。
7. **检查并发布**。确认 Actions 成功，下载草稿中的两个文件，核对 SHA-256、版本号和签名。对解压和挂载得到的两个应用分别执行 `lipo -archs Ark.app/Contents/MacOS/ark`，结果都应只有 `arm64`。在正文注明仅支持 Apple Silicon，附上 DMG 校验值，再手动发布。

   ```bash
   gh release view v0.2.0
   gh release edit v0.2.0 --draft=false
   ```

8. **发布后验证**。在 Apple Silicon Mac 上下载 DMG，安装并启动，确认版本号和核心流程。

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

- `.github/workflows/ci.yml` 在拉取请求和推送到 `main` 时使用 `macos-latest` 运行 `npm run check`。
- `.github/workflows/release.yml` 仅由 `v*` 标签触发。每个标签独立运行完整检查。发布任务用 `shared-key: check` 尝试复用主分支 `check` 作业的 Rust 缓存，跳过标签专属缓存的写入。
- 两个 workflow 都使用 `permissions` 明确声明权限；release job 才需要 `contents: write`。

## 其它约定

- 版本 tag 用 `vX.Y.Z`，必须与 `tauri.conf.json` 的 `version` 一致，否则发布任务的版本校验会失败。
- `feat/no-ssh` 是 `64980d7` 的无 SSH 基线分支，不要在上面发版或合入。
- 不要移动或重推已有的版本 tag；需要修复时发新版本。
