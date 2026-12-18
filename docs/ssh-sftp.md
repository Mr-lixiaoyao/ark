# Ark · SSH / SFTP 可行性方案

> 分支：`feat/ssh-sftp`　最后更新：2026-12-18　状态：待评审
> 参考产品：WindTerm（终端 + SFTP 一体化）　目标形态：Ark 里多一类「远程主机」一等公民

---

## 0. 结论

**可行，且不需要给 Ark 引入任何 SSH 加密库。**

推荐做法：**让系统的 `ssh` 负责连接与认证，让 Ark 只说 SFTP 协议**。终端会话把 `ssh` 的输出直接喂进现有的 xterm；文件浏览另开一条 `ssh -s sftp` 的无 PTY 管道，用纯 Rust 的 SFTP 协议库在上面跑请求。

这条路与仓库既有的 ADR 同源（Git 网络操作走系统 CLI、复用用户凭据、不自己造网络栈），新增依赖只有一个不碰密码学的协议库，`~/.ssh/config`、ProxyJump、`ssh-agent`、FIDO 密钥、二次验证、`known_hosts` 策略全部免费继承。

| 维度 | 结论 |
|---|---|
| 技术风险 | 低。三个关键假设已用真实命令与 crate 源码验证（见 §4.3） |
| 新增加密依赖 | 0（仅 `openssh-sftp-client`，纯协议编解码） |
| MVP（主机库 + SSH 终端） | 约 3 人日 |
| 完整版（终端 + SFTP + 远程编辑） | 约 9–10 人日，分 3 个 PR |
| 最大不确定项 | 不在技术，在**产品范围**（是否要远程编辑回写、是否要端口转发 UI）——见 §12 |

---

## 1. 目标与非目标

### 1.1 目标

1. **主机库**：分组、搜索、最近连接、从 `~/.ssh/config` 导入；和项目列表并列，而不是塞进某个项目的菜单里。
2. **SSH 终端**：复用现有 PTY 会话、多格布局、IME 处理、主题；关闭/重连行为可控。
3. **SFTP 文件浏览**：懒加载目录、排序过滤、上传下载（进度、取消、冲突策略）、远程文本双击进 Monaco、⌘S 写回。
4. **失败的可见性**：连接失败、认证失败、权限不足，必须给出可读的原因（`ssh` 的 stderr 要接住），而不是一个转圈。

### 1.2 非目标（明确不做，避免期望错位）

- **不自己实现 SSH 协议**：不引 `russh` / `ssh2` / `libssh`，不自己解析私钥、不自己校验 `known_hosts`。
- **不做串口 / telnet / RDP / VNC**（WindTerm 有，与 Ark 的定位无关）。
- **不做 ZMODEM 上传下载**。
- **不做远端 LSP / 远端 Git 工作区**：远程文件是「看和改」，不是「开发环境」。远端仓库的 Git 面板不做，避免与本地仓库语义混淆。
- **不做云同步的主机与密钥托管**。
- **不在 Ark 里存 SSH 密码**（理由见 §8）。

---

## 2. WindTerm 里值得抄的与不该抄的

WindTerm 是用**自维护的 libssh 分支**做出来的（Qt/C++，只开源 libssh/Pty/Protocols/Widgets 等底层，会话管理与 SFTP 未开源）。它的 SFTP 是挂在 SSH 会话里的**一条通道**——同一条连接既开 shell 又开 sftp，这正是「终端与文件管理器看起来是一体的」的技术来源。

这给我们两个提示：一是能力清单可以照着抄，二是**它的路线（自己维护一套 SSH 库）我们不该抄**。

### 2.1 能力清单（已核实）

| 能力 | WindTerm | 我们的取舍 |
|---|---|---|
| 会话管理 | 左侧会话树 + 会话对话框，可导入 `~/.ssh/config`（**不随文件变更同步、不支持 `Include`**，见 #2222/#2530） | 抄：主机库 + 一次性导入（对应 §12 D6） |
| 分组 | 长期只有 Putty/Shell 两个默认分组（#388） | 超越：真正的自定义分组 + 排序 |
| 认证 | password / public-key / keyboard-interactive / gssapi；agent + agent forwarding | 全部白捡（OpenSSH 原生） |
| 跳板与代理 | ProxyCommand / ProxyJump / HTTP、SOCKS5 代理 / ControlMaster | 白捡（写进 `~/.ssh/config` 即可） |
| 端口转发 | 本地 / 远程 / 动态 SOCKS | 后置（§12 D4） |
| 终端 | 分屏、Sync Input 广播、自动补全、命令发送器、会话日志、ZMODEM、tmux -CC | 只抄分屏（已有）与日志（远期）；ZMODEM / tmux -CC 不做 |
| SFTP 面板 | 左侧 Filer，本地/远程双栏，挂在 SSH 会话下 | 抄：侧栏远程文件视图（对应 §12 D5） |
| 上传/下载 | 拖入可上传，**拖出下载不支持**（#758/#2832） | 首期也明确不支持拖出，只做右键下载 |
| 远程编辑 | 双击进内置编辑器，保存回写 | 抄，但我们用 Monaco 且**不声称原子写**（它踩过回写成 0 KB 的事故 #2160） |
| 文件权限 | 上传后常变成 0600（#469），无 chmod UI | 抄作业时补上 `sftp_chmod`，见 §7 坑 16 |
| 断点续传 | 未查到公开资料 | 我们做（`write_all_at` 的 offset 天然支持） |

### 2.2 不该抄的部分

1. **自维护 libssh 分支**。代价是长期算法欠债：缺密钥交换算法（#1279）、连华为/华三交换机超时（#375/#646）、2.7.0 连不上 OpenWrt 的回归。更关键的是，它**没法复用用户已有的 `~/.ssh/config` 与系统代理链**——而这恰恰是 Ark 用户最看重的（他们已经在 `~/.ssh` 里配好了跳板机和别名）。走系统 OpenSSH，这类兼容性欠债直接免疫。
2. **把 SFTP 做成「应用自己的连接」**。WindTerm 敢这么干是因为 libssh 在手；我们用进程模型，SFTP 就必须依附终端建立的那次认证（§5.1），否则要么再问一次密码，要么自己实现 askpass。
3. **ZMODEM / 串口 / telnet / tmux -CC**：与 Ark 的定位无关，只会稀释「Git 工作台 + 远程主机」的重心。

### 2.3 横向对照：别人怎么解决「终端 + 远程文件」

| 产品 | 传输层 | `known_hosts` | 对我们的意义 |
|---|---|---|---|
| **VS Code Remote-SSH** | 本地系统 `ssh`，靠 `ControlMaster` 复用连接，读 `~/.ssh/config` 的 `LocalForward` | 完全交给 `ssh` | **与本方案同源，最强背书**：千万级用户的产品证明「系统 OpenSSH + 复用连接」足够稳 |
| **Tabby** | `russh`（Rust，NAPI 绑定），早期是 `ssh2` | **自建**指纹库（存配置里的 `ssh.knownHosts`，OpenSSH 格式之外的一套） | 反面教材：自建指纹库会与系统 ssh 的 `known_hosts` 各说各话，用户会遇到「命令行能连、应用说指纹不匹配」 |
| **Termius** | 闭源 | 未公开 | 体验参照：双栏 SFTP、终端↔文件一键切换、下载编辑再上传并跟踪改动 |
| **WindTerm** | 自维护 libssh 分支 | 自己的会话存储（会话对话框里管理） | 能力参照，不是架构参照 |

一句话：**选 OpenSSH 做传输层，等于同时拿到 VS Code 的兼容性和 WindTerm 的 SFTP 体验**，而不用背上维护 SSH 协议栈的债。

---

## 3. 现状盘点：Ark 已经有什么

| 能力 | 现状 | 复用方式 |
|---|---|---|
| 多会话 PTY | `terminal.rs`：`portable-pty` + 读线程 + UTF-8 边界处理 + 64KB 批量 emit | 只改 spawn 的目标命令（`shell` → `ssh ...`），其余零改动 |
| 终端多格布局 | `terminal-layout.ts` + `TerminalPane.tsx`：拆分、拖拽移格、聚焦格 | 按会话 id 工作，与「会话是什么协议」无关，零改动 |
| 终端 IME / 主题 / 留白 | `terminal-ime.ts`、`src/ime-commit.ts`、`--panel-*` token、`fitTerminal` | 零改动 |
| 编辑器与标签 | Monaco 多标签、脏标记、⌘S、外部修改横幅 | 远程标签复用同一套 UI，只把 `read_file`/`write_file` 换成 SFTP 版本 |
| 二进制预览 | `asset:` 协议直读磁盘（scope 必须显式 `allow_asset_file`） | 远程图片/PDF 先落到本地缓存目录，再授权给 asset |
| 文件树 | `FileTree.tsx`：路径语义全是本地绝对路径、git 着色、增量刷新 | **不直接复用**（本地/远程语义差太多），另写 `RemoteTree`，抽出显示层 |
| 配置存储 | SQLite（`storage.rs` 只有 `CREATE TABLE IF NOT EXISTS`，**没有版本迁移机制**） | 本方案要加表，顺带补 `PRAGMA user_version` 迁移 |
| 机密存储 | `~/.ark/config.json`（0600，明文；因为未签名 app 用钥匙串每次弹授权窗才迁出来的） | **不适合存 SSH 密码**，见 §8 |
| i18n / 日志 / 主题 | `src/i18n.tsx` 双语、`logger.rs`、CSS token | 新 UI 一律照规矩走，不留硬编码文案与颜色 |

结论：**Ark 的终端与编辑器几乎可以原样接过来**，真正的新代码只在「连接层 + 远端文件层 + 传输队列」。

---

## 4. 技术路线对比

### 4.1 四条路

| | A. 系统 OpenSSH + SFTP 协议 | B. `russh` 全自研 | C. `ssh2`/libssh2 绑定 | D. `sftp` CLI 批处理 |
|---|---|---|---|---|
| 新增加密依赖 | 无 | ring/aws-lc（构建变重） | libssh2 + openssl | 无 |
| 认证能力 | agent / 密钥 / 密码 / 2FA / FIDO，全部现成 | 全部要自己接（agent 协议、密钥解析、口令提示） | 大多要自己接 | 同 A |
| `known_hosts` 与首次指纹确认 | OpenSSH 原生（终端里出现 yes/no） | 自己实现（安全关键路径） | 自己实现 | 同 A |
| `~/.ssh/config`（含 ProxyJump） | 原生 | 要自己解析（也可借 `ssh -G`） | 同 B | 原生 |
| 终端渲染 | 直接把 ssh 进程放进 PTY | 要自己实现 channel ↔ xterm 的 PTY 语义、改窗口尺寸、重连 | 同 B | 同 A |
| SFTP 能力 | 协议层，attrs/offset/并发都有 | 协议层 | 协议层 | 只有 `ls -l` 文本，无进度、无续传 |
| 跨平台 | macOS/Linux 好；Windows 无 ControlMaster | 好 | 好 | 中 |
| 开发量 | **小** | 大（2–3 倍） | 中 | 中，但质量天花板低 |

### 4.2 选 A，理由

1. **与既有 ADR 一致**：Ark 的网络操作（git push/pull）已经是「交给自己系统里的 git + 用户既有凭据」，没有理由在 SSH 上另起一套。用户已经在 `~/.ssh` 里把密钥、跳板机、别名配好了，Ark 只要用起来。
2. **安全边界不外移**：主机指纹校验、私钥口令、2FA 提示都发生在 `ssh` 里，走的是用户熟悉且已经审计过的路径；Ark 少写一行加密代码，就少一处可能写错的地方。
3. **终端是白捡的**：`portable-pty` 已经在跑本地 shell，把目标换成 `ssh host` 就等于有了 SSH 终端，密码/2FA 提示天然出现在 xterm 里。
4. **Windows 有退路**：真要做 Windows，`ssh.exe` 也在系统里，只是没有 ControlMaster；连接层加一层「直连模式」即可，不用换架构。

**什么时候该推翻这个决定**：如果要长期做主控式的能力（比如多跳隧道管理、把远端端口当本地服务、大批量并发传输到上千台机器），进程模型的连接开销和复用限制会成为瓶颈，那时候再换 `russh`，且只换连接层——SFTP 那套业务逻辑不用动。

### 4.3 已验证的关键假设

| 假设 | 验证方式 | 结果 |
|---|---|---|
| `ssh -G` 能解析出最终生效的 user/hostname/port/identityfile/proxyjump | 本机 `ssh -G localhost` | ✅ 输出完整，可直接用来做「主机名解析预览」，不必自己写 ssh_config 解析器 |
| `ControlMaster` 复用可用 | 本机 `ssh -o ControlMaster=auto -o ControlPath=... -G` | ✅ OpenSSH 10.3p1 支持；`%C` 展开为 40 字符哈希，拼出的路径 48 字节，远低于 `sun_path` 104 字节上限 |
| 纯 Rust 的 SFTP 协议库接受任意 stdin/stdout | 读 `openssh-sftp-client` 0.15.12 源码 | ✅ `Sftp::new(stdin: W, stdout: R, options)`，`W: AsyncWrite`、`R: AsyncRead`；依赖只有 tokio/bytes/pin-project/scopeguard，**无 crypto** |
| 关掉 PTY 后二进制流不被改写 | OpenSSH 文档与 `-T` 语义 | 需在真机联调时确认（`-T` 禁伪终端），见 §7 坑 1 |

---

## 5. 架构设计

### 5.1 连接模型：一个主机，一次认证，两条通道

```
用户点「连接 web-01」
  │
  ├─(A) 终端通道（有 PTY，走现有 terminal.rs）
  │     ssh -o ControlMaster=auto -o ControlPath=<sock> -o ControlPersist=60 \
  │         -o ServerAliveInterval=30 -p 22 [-i key] user@host
  │     → xterm 直接渲染：密码 / 2FA / 首次指纹确认 都在这一条流里发生
  │     → 握手成功后 <sock> 建立，后续进程可复用这次认证
  │
  └─(B) SFTP 通道（无 PTY，新代码）
        ssh -o ControlMaster=no -o ControlPath=<sock> -T user@host -s sftp
        ├─ stdin  ─┐
        ├─ stdout ─┴→ openssh_sftp_client::Sftp::new(stdin, stdout, opts)
        └─ stderr ──→ 环形缓冲（失败时取最后 20 行回给前端）

关闭顺序：先断 SFTP 子进程 → 再关终端 → ssh 退出，socket 自然回收
```

要点：

- **认证只在终端里发生一次**。用户不用在弹窗里再输一次密码，2FA 也能正常走（SFTP 子进程没有 tty，问不了人）。
- **终端关掉 = 连接关掉**。这是安全与心智的双重好处：没有「关了半天还在后台连着」的幽灵会话。
- **SFTP 子进程用 `-T` 且绝不带 PTY**。带 PTY 会做 `\r\n` 转换与 8-bit 清洗，SFTP 的二进制帧会被改写，表现为「协议解析随机失败」——这是本方案最容易被踩死的一处，见 §7。

### 5.2 谁持有谁

```
Host (SQLite 一行)
  └─ Connection（内存，按 host_id 唯一）
       ├─ terminals: Vec<session_id>   ← 复用现有 TerminalState 的会话
       ├─ socket: PathBuf              ← ControlPath
       └─ sftp: Option<SftpChannel>    ← 一个连接一条 SFTP 通道，多请求并发
```

- 同一主机开多个终端会话：共用一条 SFTP 通道、共用 socket。
- 关掉一个终端：只从 `terminals` 里删；**最后一个**关掉后，SFTP 通道延迟 60 秒再关（`ControlPersist` 同窗口期，给「误关重开」留余地）。
- 不做「不开终端只连 SFTP」：首期明确规定 SFTP 依附于终端连接。理由是它绕开了所有认证交互（没有 tty 就没法问密码/2FA），强行支持会立刻长出一套 askpass 与指纹确认 UI。真需要时（M4）再加「静默主连接」，那是独立的一小块。

### 5.3 模块划分

```
src-tauri/src/
  ssh.rs       ssh_hosts 的 CRUD、`ssh -G` 解析、argv 构造（纯函数，可单测）
  sftp.rs      SFTP 通道生命周期 + 文件操作命令 + 事件
  transfer.rs  传输任务（分块、进度节流、取消、断点续传）
  terminal.rs  ★改：spawn 目标从「登录 shell」扩成「shell | ssh 目标」
  storage.rs   ★改：加 ssh_hosts 表 + PRAGMA user_version 迁移
  lib.rs       ★改：注册新命令、退出时清理 sftp/ssh 子进程

src/
  api.ts            ★改：新命令封装（唯一 IPC 通道，不许在组件里直接 invoke）
  remote-path.ts    纯 POSIX 路径 join/normalize/parent（远程路径不能用 std::path）
  components/HostList.tsx     主机视图
  components/RemoteTree.tsx   远程文件树
  components/TransferPane.tsx 传输中心（底部面板第 4 个 tab）
  components/HostForm.tsx     新建/编辑主机弹窗
```

### 5.4 数据模型

```sql
-- 远程主机。target 允许写 ~/.ssh/config 里的别名，此时 port/identity_file 留空，
-- 由 ssh 自己解析（Ark 只负责展示校验后的结果）
CREATE TABLE IF NOT EXISTS ssh_hosts (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    label         TEXT NOT NULL,              -- 显示名，可重名
    target        TEXT NOT NULL,              -- 别名 或 user@host
    port          INTEGER,                    -- 空 = 交给 ssh/config
    identity_file TEXT,                       -- 空 = 交给 ssh/agent
    group_name    TEXT,                       -- 空 = 未分组
    color         TEXT,                       -- 卡片圆点，可空
    last_used     TEXT,
    sort_order    INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
```

迁移：现有 `storage.rs` 只有 `CREATE TABLE IF NOT EXISTS`，没有版本概念。本方案顺手补上：

```rust
let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
if v < 1 { conn.execute_batch(V1_SQL)?; conn.pragma_update(None, "user_version", 1)?; }
```

**为什么现在补**：这是 Ark 的第一处「新增表」，下一次加表（会话片段、转发规则、传输历史）还会遇到同样问题；一次性建立约定，比以后在三个位置猜「表到底建没建」便宜得多。

### 5.5 IPC 契约

| Command | 参数 | 返回 | 说明 |
|---|---|---|---|
| `ssh_hosts_list` | – | `SshHost[]` | 主机列表（按 group + sort_order） |
| `ssh_host_save` | `host` | `SshHost` | 新增/更新（id 为空则插入） |
| `ssh_host_remove` | `id` | `()` | 删除（不碰 `~/.ssh/config`） |
| `ssh_host_touch` | `id` | `()` | 更新 last_used |
| `ssh_resolve` | `target, port?, identity_file?` | `SshResolved` | 跑 `ssh -G`，回 user/hostname/port/identityfile/proxyjump，用于表单里的「解析预览」 |
| `ssh_check` | `id` | `SshCheck` | `ssh -o BatchMode=yes -o ConnectTimeout=6 target true`，回 ok/reason |
| `terminal_open` | `cwd?, ssh_host_id?, extra_args?, rows, cols` | `u32` | ★签名扩展（`cwd` 由必填改为可选），旧调用不用改 |
| `sftp_open` | `host_id` | `()` | 建立在终端连接之上的 SFTP 通道（socket 不存在时报「先连接」） |
| `sftp_close` | `host_id` | `()` | 主动关闭 |
| `sftp_home` | `host_id` | `string` | `realpath(.)`，远程文件视图的初始目录 |
| `sftp_list` | `host_id, path` | `RemoteEntry[]` | 一层子项（含 attrs：size/mtime/mode/是否符号链接） |
| `sftp_stat` | `host_id, path` | `RemoteEntry` | 单条属性 |
| `sftp_mkdir` `sftp_rename` `sftp_remove` `sftp_chmod` | `host_id, path…` | `()` | 右键菜单用 |
| `sftp_read_text` | `host_id, path` | `{ content, stamp }` | > 16 MB 拒绝（与 `MAX_PREVIEW_BYTES` 同一条线） |
| `sftp_write_text` | `host_id, path, content` | `{ stamp }` | ⌘S 写回；先写临时文件再 rename |
| `sftp_download` | `host_id, remote, local` | `transfer_id` | 异步，进度走事件 |
| `sftp_upload` | `host_id, local, remote` | `transfer_id` | 同上 |
| `transfer_cancel` | `transfer_id` | `()` | 取消（写端关闭即中断） |

事件（Rust → 前端）：

| 事件 | 负载 | 用途 |
|---|---|---|
| `ssh://state` | `{ hostId, state: connecting┃online┃offline, reason? }` | 主机行状态点、失败原因 |
| `sftp://state` | `{ hostId, state: idle┃ready┃broken, reason? }` | 远程文件视图的可用性 |
| `sftp://progress` | `{ transferId, done, total }` | 传输进度（**节流 100 ms**，见 §7 坑 6） |
| `sftp://done` | `{ transferId, ok, reason? }` | 完成/失败 |

### 5.6 生命周期与清理

- `app_close`（`lib.rs` 现在只调 `terminal::kill_all`）：要加 `sftp::kill_all`——先关子进程再删 socket 文件，否则每次退出留一个 `ssh` 孤儿和一堆过期 socket。
- 关窗口 ≠ 关连接：多窗口（`main-*`）下按窗口关闭，最后一条终端关掉才回收连接。
- socket 目录：`$TMPDIR/ark-ssh/<pid>/`，进程退出时整目录删除；路径必须短（见 §7 坑 2）。

---

## 6. UI 重新设计

### 6.1 信息架构

现有 rail 是「项目 / 文件 / 变更」三视图。加两个：

```
┌────┬────────────────────┬──────────────────────────────────────┐
│ ▣  │ 主机          [+]  │  编辑器（本地标签 / 远程标签）        │
│ ▤  │ ─────────────────  │                                      │
│ ⎇  │ ▾ 生产             │                                      │
│ ⛁  │   ● web-01         │                                      │
│ ▤  │     root@10.0.1.7  │                                      │
│    │   ○ db-02          │                                      │
│    │ ▸ 测试             │                                      │
│    │                    │                                      │
├────┴────────────────────┴──────────────────────────────────────┤
│ 终端 │ 传输 2 │ 日志 │ 搜索        web-01 · SFTP 就绪   [+] [⌘D]│
│ ● web-01   ○ 本地 ark                                          │
│ $ tail -f app.log                                              │
└────────────────────────────────────────────────────────────────┘
```

- 新增 `View = "hosts"`（主机库，未连接时的书签列表）与 `View = "remote"`（已连接后的远程文件树）。
- **不把主机塞进项目**：项目是本地工作区，主机是网络目标，两者并列但不相交。首期不做「项目绑定主机」（远程工作区），那是另一个量级的工程。

### 6.2 主机视图

| 区域 | 内容 |
|---|---|
| 顶部 | 搜索框（label/target 模糊）、`+` 新建、`⇣` 从 `~/.ssh/config` 导入 |
| 分组 | 可折叠（复用 `Collapse.tsx`），顺序按 `sort_order`；未分组固定最后 |
| 行 | 状态点（灰=未连/黄=连接中/绿=在线/红=失败）+ label + `user@host:port` 副标题 |
| 悬停 | 连接、仅开文件、编辑、删除 |
| 右键 | 连接 / 打开 SFTP / 复制 ssh 命令 / 复制主机名 / 编辑 / 删除 |
| 双击 | 连接（开终端，同时备好 SFTP） |

新建/编辑表单：label、target、port、identity_file、分组；底部实时显示 `ssh_resolve` 的结果（`root@10.0.1.7:22 · 密钥 ~/.ssh/id_ed25519 · 经 bastion 跳转`）。**这个预览是防止「填了个不存在的别名」的唯一有效手段**，不做的话用户只会看到一句「连接超时」。

### 6.3 远程文件视图

布局与本地文件树一致（懒加载、过滤框、排序），差异点：

| 交互 | 行为 |
|---|---|
| 双击文本文件 | 打开远程标签（Monaco），tab 标题带主机前缀 |
| 双击图片/PDF | 下载到缓存目录 → `allow_asset_file` → 现有二进制预览 |
| 双击其他二进制 | 提示「下载到本地打开」 |
| 右键 | 上传 / 下载 / 新建文件 / 新建目录 / 重命名 / 删除 / 改权限 / 复制路径 |
| 拖入本地文件 | 上传（用 Tauri 的 `onDragDropEvent`，**不是 HTML5 拖放**，见 §7 坑 9） |
| 顶部 | 主机下拉（多连接时切换）、路径面包屑、刷新、显示隐藏文件 |

### 6.4 终端会话

`SessionInfo` 增加两个字段：`kind: "local" ┃ "ssh"`、`title?: string`。

- chip 显示：本地会话仍是目录名（`baseName`），SSH 会话显示主机 label（host 名不够唯一时补 user@）。
- 关掉 SSH 会话时如果该主机没有别的会话，提示一次「连接已断开，SFTP 将在 60 秒后关闭」——不用弹窗，面板状态栏一行即可。
- 断线：`ssh` 退出后会话保留屏幕内容并置为「已断开」，提供「重连」按钮（复用同一 Session id 不行，要新建会话并替换 chip 的指向；**不要**试图在同一 xterm 上重开 PTY，那条路会丢历史并让布局状态错乱）。

### 6.5 传输中心

底部面板新增第 4 个 tab「传输」（与终端/日志/搜索并列）：

```
web-01   ↑  deploy.tar.gz     12.4 / 48.0 MB   ▓▓▓▓░░░░  3.1 MB/s   [取消]
web-01   ↓  logs/app.log      1.2 GB / 1.3 GB   ▓▓▓▓▓▓▓░  8.7 MB/s   [取消]
db-02    ✕  backup.sql.gz     传输失败：No space left on device              [重试]
```

约束：**底部面板是固定深色的**，样式只能用 `--panel-*` 系列 token（用 `--fg` 之类会在浅色主题下静默看不见），`src/styles.test.ts` 有守卫。

### 6.6 快捷键与命令面板

| 快捷键 | 动作 | 备注 |
|---|---|---|
| `⌘⇧H` | 打开主机视图 | 与现有绑定无冲突 |
| `⌘⇧K` | 连接到选中主机 | 主机视图内 |
| `⌘⇧S` | 打开当前主机的远程文件 | 已连接时 |
| 命令面板 | 新增「连接到主机…」「上传当前文件到…」「重连当前会话」 | 走现有 `CommandPalette` |

### 6.7 状态栏

`host · SFTP 就绪 · 12.4 MB/s` 这样的短句；未连接不显示，避免占位。

---

## 7. 实现要点与已知坑

1. **SFTP 通道绝不能带 PTY，也绝不能复用终端的文本管线。** `terminal.rs` 的读线程按 UTF-8 字符边界切分并拼 String，天生为文本设计；SFTP 帧里到处是 `0x00` 与半个多字节字符，走那条路必然损坏。SFTP 必须独立的 `tokio::process` + `ChildStdin`/`ChildStdout` + 二进制读写，且 `ssh` 要加 `-T`（禁伪终端）。
2. **ControlPath 有 104 字节硬上限**（`sockaddr_un.sun_path`）。macOS 的 `$TMPDIR` 形如 `/var/folders/xx/…/T/`（约 50 字节），再拼主机名就会超。统一用 `$TMPDIR/ark-ssh/<pid>/%C`（`%C` 是 40 字符哈希），并在启动时断言长度 < 100。
3. **远程路径不能用 `std::path::PathBuf`。** 它是平台相关的：Windows 上 `\` 会被当分隔符、`..` 归一化语义也不同；远端永远是 POSIX。新写 `src/remote-path.ts`（前端）与 `ssh::remote_join`（后端），单测覆盖 `/a//b/`、`/a/../b`、相对路径、尾斜杠、空串。
4. **`ssh` 的路径解析**：GUI 应用 PATH 只有 `/usr/bin:/bin:/usr/sbin:/sbin`，`/usr/bin/ssh` 在列表里，通常够用；但用户若装 Homebrew 版 OpenSSH（`/opt/homebrew/bin/ssh`，支持更新特性），要按 `harness.rs` 那套 `login_shell_path_dirs()` 找一遍，找不到再退回系统路径。**这是历史踩过的坑**（AI 面板曾因 nvm 路径整体失效）。
5. **非 UTF-8 文件名**：SFTP v3 的文件名是字节串，`openssh-sftp-client` 对外是 `String`。远端存在 GBK/拉丁文件名时会解码失败。首期策略：列表里用 `from_utf8_lossy` 展示、操作按原样透传原始 `String`（`@` 字节序列访问），并在错误里明说「文件名不是 UTF-8」。
6. **进度事件必须节流。** 传 1 GB 文件若每 256 KB emit 一次 = 4000 次 IPC + JSON 序列化，会把主线程压住。按 100 ms 或 1% 取其一触发，与终端输出批量 emit 是同一个教训（`terminal.rs` 的 64 KB 合并）。
7. **`rename` 覆盖语义不可靠**：SFTP v3 的 `rename` 在「目标已存在」时不同服务器行为不一致（有的覆盖，有的报失败）。写回文本文件用「临时名 → 先 unlink 目标 → rename」三步，失败要能回滚；不要在 UI 上说「原子写入」。
8. **`known_hosts` 变更要能解释**。指纹变了（重装服务器）时 `ssh` 会拒绝连接并在 stderr 报 `REMOTE HOST IDENTIFICATION HAS CHANGED`；Ark 必须把这段原文展示给用户，而不是吞掉成「连接失败」。同理，首次连接的 yes/no 只会出现在**终端**里——这就是 §5.2 里「SFTP 依附终端」的产品理由。
9. **上传拖拽不能用 HTML5 拖放。** 与终端会话拖拽同一个坑：wry 覆写了 `draggingEntered:` 等回调且恒返回 true，WebKit 从不派发 `dragover/drop`，写了等于没写（单测还全绿）。必须走 Tauri 的 `getCurrentWebview().onDragDropEvent()`。
10. **`allow_asset_file` 必须先授权**：远程图片/PDF 下载到缓存目录后，`convertFileSrc` 之前要显式授权，否则 403 空 body、控制台无错误（AGENTS.md 记着一模一样的坑）。
11. **关窗与退出要成对清理**：`app_close` 里补 `sftp::kill_all`；子进程一律 `kill_on_drop(true)`；socket 目录整个删掉。否则每退出一次留一个 `ssh` 僵尸进程。
12. **两个列表的样式规则不同**：远程文件树在侧栏 → 用主题 token；传输中心在底部面板 → 只能 `--panel-*`。混用会在浅色主题下静默不可读，`src/styles.test.ts` 会拦。
13. **大目录**：`read_dir` 是流式的，10 万条要分页 + 虚拟列表（现有 `FileTree` 也没有虚拟化，远程面板首期可以只做「超过 5000 条提示缩小范围」）。
14. **传输并发上限默认 3**：低配服务器上 8 路并发会把 sshd 打满，表现为「越传越慢、终端跟着卡」。
15. **单实例与多窗口**：socket 目录带 pid，多窗口共用同一进程；若将来多进程，路径再加窗口标识，避免互踢。
16. **上传后的文件权限**：`sftp` 建文件用的是客户端给的 mode，OpenSSH 默认 `0600`，直接把网站文件传上去会变成「nginx 读不了」。WindTerm 至今有这个问题（#469）。对策：上传前读本地 mode，完成后显式 `set_permissions`；UI 给「保持权限」开关，默认开。
17. **写回失败要能回滚**：远程编辑最坏的情况是把用户的文件写坏（WindTerm 有回写成 0 KB 的公开事故 #2160）。写回顺序固定为「临时文件 → 校验长度 → rename」，任何一步失败都保留原文件与临时文件，并在 UI 上给出临时文件路径。

---

## 8. 安全模型

| 项 | 决定 | 理由 |
|---|---|---|
| 密码是否落盘 | **不落盘**，只在终端里交互输入 | 现有机密存储是 `~/.ark/config.json` 明文（0600）；存 SSH 密码等于把生产服务器口令躺在一个可读文件里。真的需要免密，用 `ssh-agent` 或密钥 |
| 私钥口令 | 交给 `ssh` / `ssh-agent` 处理 | Ark 不碰私钥，不解析、不复制、不起缓冲区 |
| 主机指纹 | 完全交给 OpenSSH，**不加** `StrictHostKeyChecking=no/accept-new` | 批量放行等于关掉 SSH 的主机认证，一次中间人就能拿走全部服务器口令 |
| 日志 | 只记 target、耗时、失败原因（脱敏后的 stderr 首行） | `logger.rs` 不许出现密码/私钥/完整 stderr（可能含 token） |
| 端口转发 | 默认全关，P5 才做，且必须显式开启并落 UI | 转发会把远端服务暴露到本机端口，默认开启是安全事故 |
| 子进程参数 | 一切外部输入（target/label）只进 `Command::arg`，不经 shell | 防命令注入（`target` 里写 `; rm -rf` 也只当一个参数） |

---

## 9. 分期计划

| 阶段 | 内容 | 估时 | 验收标准 |
|---|---|---|---|
| **P0 地基** | `ssh_hosts` 表 + `user_version` 迁移；命令与 `api.ts` 封装；主机视图（列表/增删改/分组） | 1 人日 | 重启后主机列表仍在；`storage` 迁移测试通过 |
| **P1 SSH 终端** | `terminal_open` 扩展 profile；chip 命名；`ssh://state`；断线提示与重连；退出清理 | 2 人日 | 用密码、密钥、2FA 三种账号都能连；关终端后 `ps` 里无残留 `ssh` |
| **P2 SFTP 浏览** | ControlMaster socket；`-T -s sftp` 通道；`sftp_list/home/stat`；远程文件视图（只读） | 3 人日 | 能浏览 `/home` 级目录并在 200 ms 内展开一层；断网时有可读错误 |
| **P3 传输** | 上传/下载、进度、取消、冲突策略、拖入上传、传输中心 | 2 人日 | 1 GB 文件传输期间 UI 不卡；取消后远端无残留半文件 |
| **P4 远程编辑** | `sftp_read_text/write_text`；远程标签；⌘S 写回；外部改动提示（stat 轮询） | 2 人日 | 改一个远端文件并保存，`cat` 看到新内容；> 16 MB 拒绝 |
| **P5 加分项** | `~/.ssh/config` 导入、端口转发 UI、远端 grep、广播输入 | 按需 | — |

依赖关系：P1 必须先于 P2/P3（SFTP 依赖终端建立的连接）；P3 与 P4 可并行；P5 全部可选。

**建议的 PR 切分**：`feat/ssh-sftp` 上开三个 PR——①P0+P1（能干活的 SSH 终端）、②P2+P3（能传文件）、③P4（能改文件）。每个 PR 自带测试，避免一次性 2000 行 diff。

---

## 10. 测试策略

| 层 | 对象 | 方式 |
|---|---|---|
| Rust 纯函数 | `ssh_args(profile)` → argv；`remote_join/normalize`；传输分块与续传区间；`storage` 迁移 | 单测（无网络），重点覆盖特殊字符、`..`、端口为空 |
| 前端纯逻辑 | `remote-path.ts`、传输状态机（进度合并/失败重试/取消） | vitest |
| 组件 | 主机表单校验、远程树渲染与懒加载 | `@testing-library/react`（照现有 `FileTree.test.tsx` 风格） |
| 集成（手动） | 本机 `sshd`：`docker run -p 2222:22 linuxserver/openssh-server` | 脚本化冒烟：连、列目录、传 100 MB、断网重连 |
| 样式守卫 | 传输中心只能用 `--panel-*` | `src/styles.test.ts` 已有机制，新增规则 |
| 提交前 | `npm run check` | 照旧（注意 GUI 应用的 PATH 坑，需 `PATH="/opt/homebrew/bin:$PATH"`） |

---

## 11. 风险登记表

| # | 风险 | 影响 | 对策 |
|---|---|---|---|
| 1 | 服务器/防火墙把长连接切断（NAT 超时） | 终端突然掉线、SFTP 报 broken | `ServerAliveInterval=30` + `ControlPersist=60`；UI 提供一键重连 |
| 2 | 非 UTF-8 远端文件名 | 列表乱码、操作失败 | 首期明示限制；后续用字节串 API（`openssh-sftp-client-lowlevel`） |
| 3 | 老服务器 SFTP 子集缺项（无 posix-rename） | 保存失败 | 只用 v3 基础操作；写回走「临时名 + unlink + rename」 |
| 4 | Windows 无 ControlMaster | SFTP 无法复用终端认证 | 文档标注 macOS/Linux 优先；Windows 降级为独立连接（M5，且需 askpass） |
| 5 | 2FA 账号反复连接 | 每次都要输码 | 复用同一连接的 socket；关闭终端即断开，不做长期后台保活 |
| 6 | 传输把内存打爆 | 大文件时 App 卡死 | 流式分块，永不整文件读入；文本预览沿用 16 MB 上限 |
| 7 | 主机视图与项目视图语义混淆 | 用户找不到东西 | 两个 rail 图标各自独立；命令面板里名字明确（「连接到主机」不是「打开项目」） |
| 8 | SSH 交互提示与面板快捷键抢键 | 密码输一半被快捷键吃掉 | 终端聚焦时所有面板级快捷键让位（现有终端已如此，只需确认新绑定不冲突） |

---

## 12. 待拍板的决策

| # | 决策 | 选项 | 我的建议 |
|---|---|---|---|
| D1 | 首期范围 | A. 只做 SSH 终端（3 人日）　B. 终端 + SFTP 浏览 + 传输（8 人日）　C. 全量含远程编辑（10 人日） | **B**：只用终端的话 Ark 打不过 iTerm；SFTP 才是 WindTerm 的核心差异化 |
| D2 | 认证方式 | A. agent/密钥 + 终端交互密码（不存口令）　B. UI 里存密码（走 0600 JSON）　C. 接系统钥匙串 | **A**：与现有 ADR 一致，且不引入新的机密存储面 |
| D3 | 远程编辑回写 | A. 首期就做　B. 放 P4 | **B**：写回涉及冲突与权限，独立 PR 更稳 |
| D4 | 端口转发 | A. 只允许写进 `~/.ssh/config`　B. Ark 里做转发管理 UI | **A**（首期）：省掉一整个 UI 面与一批安全默认值问题 |
| D5 | SFTP 入口 | A. 侧栏独立 View　B. 底部面板新 tab　C. 远程标签内嵌 | **A**：与 WindTerm 的 Explorer 一致，且空间够 |
| D6 | `~/.ssh/config` | A. 一次性导入　B. 只读实时同步　C. 不做 | **A**：实时同步要处理手改冲突，收益不值 |
| D7 | 平台 | A. 只保证 macOS　B. macOS + Linux 同时验证　C. 含 Windows | **A**：Windows 的 ControlMaster 缺口要单独设计 |

---

## 附录：已确认的事实来源

- `ssh -G` / `ControlMaster` / `%C`：本机 OpenSSH 10.3p1 实测输出。
- `openssh-sftp-client` 0.15.12：`src/sftp.rs` 的 `Sftp::new<W: AsyncWrite, R: AsyncRead>(stdin, stdout, options)`；依赖表无 crypto。
- 现有代码位置：`src-tauri/src/terminal.rs`（PTY 管线）、`src/components/TerminalPane.tsx`（多格布局）、`src-tauri/src/storage.rs`（无迁移）、`src-tauri/src/secrets.rs`（明文 0600 的由来）。
