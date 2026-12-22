/**
 * 终端 → 文件管理器的目录同步。
 *
 * 终端输出里夹着 OSC 7（file://host/path，常见于 shell integration）或 ConEmu 的
 * OSC 9;9（path）。这些控制序列 xterm 会消费掉，不进屏幕；我们在写 xterm 之前另喂
 * 给这个小状态机，跨 8KB/64KB 输出块也能拼出完整 OSC。终端不主动改远程 shell 的
 * rc 文件：没配置 OSC 7 的 shell 可以用「同步终端目录」按钮发一次 printf 触发。
 */

const ESC = "\x1b";

function decode(path: string): string | null {
  if (!path.startsWith("/")) return null;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** 解析 OSC payload（已经去掉 ESC ] 和终止符）。不是目录通知则返回 null。 */
export function parseOscCwd(payload: string): string | null {
  if (payload.startsWith("7;")) {
    const rest = payload.slice(2).trim();
    if (rest.startsWith("file://")) {
      const tail = rest.slice("file://".length);
      const slash = tail.indexOf("/");
      if (slash < 0) return null;
      return decode(tail.slice(slash));
    }
    if (rest.startsWith("file:")) return decode(rest.slice(5));
    return decode(rest);
  }
  if (payload.startsWith("9;9;")) {
    return decode(payload.slice(4).trim());
  }
  return null;
}

export interface CwdOscParser {
  /** 喂入一段 PTY 文本；返回这一块里新出现的目录（通常 0 或 1 个）。 */
  feed(data: string): string[];
  reset(): void;
}

export function createCwdOscParser(): CwdOscParser {
  let buf = "";
  return {
    feed(data: string): string[] {
      buf += data;
      const out: string[] = [];
      for (;;) {
        const start = buf.indexOf(ESC + "]");
        if (start < 0) {
          // 只有末尾的 ESC 可能是被切开的 OSC 开头，其余普通文本不需要留
          buf = buf.endsWith(ESC) ? ESC : "";
          break;
        }
        if (start > 0) buf = buf.slice(start);
        const bel = buf.indexOf("\x07", 2);
        const st = buf.indexOf(ESC + "\\", 2);
        let end = -1;
        let endLen = 0;
        if (bel >= 0 && (st < 0 || bel < st)) {
          end = bel;
          endLen = 1;
        } else if (st >= 0) {
          end = st;
          endLen = 2;
        }
        if (end < 0) {
          // 一个超长的、永远不终止的 OSC 不应该把内存拖爆
          if (buf.length > 8192) buf = buf.slice(2);
          break;
        }
        const payload = buf.slice(2, end);
        buf = buf.slice(end + endLen);
        const cwd = parseOscCwd(payload);
        if (cwd) out.push(cwd);
      }
      return out;
    },
    reset() {
      buf = "";
    },
  };
}

/** POSIX shell 单引号转义（给 cd 路径用）。 */
export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** 把文件管理器的当前目录送到终端：cd -- '...' + 回车。 */
export function remoteCdCommand(path: string): string {
  return `cd -- ${shellSingleQuote(path)}\n`;
}

/** 手动让 shell 报一次 OSC 7（bash/zsh/dash 的 printf 都认 \033；不需要改 rc）。 */
export function remoteEmitCwdCommand(): string {
  return `printf '\\033]7;file://%s%s\\007' "$HOSTNAME" "$PWD"\n`;
}

function splitShellWords(line: string): string[] | null {
  const out: string[] = [];
  let cur = "";
  let started = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "\\" && i + 1 < line.length) cur += line[++i];
      else cur += ch;
      continue;
    }
    if (ch === "'") {
      quote = "'";
      started = true;
    } else if (ch === '"') {
      quote = '"';
      started = true;
    } else if (ch === "\\" && i + 1 < line.length) {
      cur += line[++i];
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) out.push(cur);
      cur = "";
      started = false;
    } else {
      cur += ch;
      started = true;
    }
  }
  if (quote) return null;
  if (started) out.push(cur);
  return out;
}

/**
 * 只认「一条纯 cd 命令」，返回其唯一参数（空串 = 无参数 → home）。
 * 不是 cd / 带管道重定向 / 含变量展开时返回 null：这种交给 OSC 7 或跳过，绝不猜。
 * 用输入侧（xterm.onData）兜底没有 shell integration 的 bash/zsh，免得用户必须手动点同步。
 */
export function extractCdArg(line: string): string | null {
  const tokens = splitShellWords(line.trim());
  if (!tokens || tokens.length === 0 || tokens[0] !== "cd") return null;
  let i = 1;
  while (i < tokens.length && (tokens[i] === "--" || tokens[i] === "-P" || tokens[i] === "-L")) i++;
  if (i >= tokens.length) return "";
  if (i !== tokens.length - 1) return null;
  const arg = tokens[i];
  if (!arg || arg === "-") return null;
  if (/[$`*?\[\]{}();|&<>]/.test(arg)) return null;
  if (arg.startsWith("~") && arg !== "~" && !arg.startsWith("~/")) return null;
  return arg;
}

function normalizeAbsolute(path: string): string {
  const stack: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return "/" + stack.join("/");
}

/** 把 cd 参数（含 ~ / 相对路径）解析成绝对 POSIX 路径；拿不准返回 null。 */
export function resolveCdPath(current: string | null, arg: string, home: string | null): string | null {
  let p = arg;
  if (!p) return home;
  if (p === "~" || p.startsWith("~/")) {
    if (!home) return null;
    p = p === "~" ? home : `${home}${p.slice(1)}`;
  }
  if (!p.startsWith("/")) {
    if (!current || !current.startsWith("/")) return null;
    p = `${current.replace(/\/+$/, "")}/${p}`;
  }
  return normalizeAbsolute(p);
}

export interface ShellInputTracker {
  /** 喂入 xterm.onData 的原始输入；只返回可确定的 cd 参数（尚未判断目录是否存在） */
  feed(data: string): string[];
  reset(): void;
}

/** 从键盘输入里还原命令行的最小状态机（不碰输出、不执行命令）。 */
export function createShellInputTracker(): ShellInputTracker {
  let buf = "";
  let esc = "";
  return {
    feed(data: string): string[] {
      const out: string[] = [];
      for (const ch of data) {
        if (esc) {
          if (esc === ESC && (ch === "[" || ch === "O")) {
            esc += ch;
            continue;
          }
          esc += ch;
          const code = ch.charCodeAt(0);
          if (code >= 0x40 && code <= 0x7e) {
            // 括起粘贴的标记不改变命令行；方向键等其它序列会改 shell 的行内容，无法跟踪 → 丢弃本行
            if (esc !== "\x1b[200~" && esc !== "\x1b[201~") buf = "";
            esc = "";
          } else if (esc.length > 32) {
            esc = "";
            buf = "";
          }
          continue;
        }
        if (ch === ESC) {
          esc = ch;
        } else if (ch === "\r" || ch === "\n") {
          if (buf) {
            const arg = extractCdArg(buf);
            if (arg !== null) out.push(arg);
          }
          buf = "";
        } else if (ch === "\x7f" || ch === "\b") {
          buf = Array.from(buf).slice(0, -1).join("");
        } else if (ch === "\x15" || ch === "\x03") {
          buf = "";
        } else if (ch === "\t") {
          // Tab 补全会由 readline 改写整行，原输入对不上最终命令 → 放弃这一行
          buf = "";
        } else if (ch >= " ") {
          buf += ch;
        }
      }
      return out;
    },
    reset() {
      buf = "";
      esc = "";
    },
  };
}

/**
 * 终端屏幕上的当前输入行 → cd 参数。仅当 tracker 因 Tab 补全/历史回放丢行时兜底。
 * 只认提示符结尾（$ # % > ❯ ➜ λ » :）后紧接的最后一个 cd token，避免把 `echo cd /x` 误判。
 */
export function extractCdFromTerminalLine(line: string): string | null {
  const re = /(?:^|\s)(cd)(?=\s|$)/g;
  let last: RegExpExecArray | null = null;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line))) last = match;
  if (!last) return null;
  const start = last.index + (last[0].length - last[1].length);
  const before = line.slice(0, start).trimEnd();
  if (before !== "" && !/[$#%>❯➜λ»:]$/.test(before.slice(-1))) return null;
  return extractCdArg(line.slice(start));
}
