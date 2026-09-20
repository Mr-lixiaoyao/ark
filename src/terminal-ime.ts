/**
 * 终端输入法的按键过滤（xterm 的 attachCustomKeyEventHandler 会拿 keydown/keypress/keyup 来问）。
 *
 * 为什么不能只看 `e.isComposing`：
 * 中文输入法用「空格/回车」确认候选词时，keydown 的 isComposing 是 true（被丢掉，
 * 正好避免 xterm 把拼音直接发给 PTY）；但紧接着那次 **keypress 的 isComposing 已经变回
 * false**，xterm 于是把它当成普通按键又发一次 —— 终端里就凭空多出一个空格（回车则是
 * 直接执行命令）。所以合成结束之后、下一个真实 keydown 之前，keypress 一律丢掉。
 *
 * keyup 不拦：xterm 在 keyup 里会把焦点还给 textarea，拦掉会让终端失去焦点。
 */
export interface KeyLikeEvent {
  type: string;
  isComposing?: boolean;
  keyCode?: number;
}

export interface ImeKeyFilter {
  /** 绑定到 textarea 的 compositionstart */
  onCompositionStart(): void;
  /** 绑定到 textarea 的 compositionend */
  onCompositionEnd(): void;
  /** true = 交给 xterm 处理；false = 这次事件属于输入法，别发到 PTY */
  shouldHandle(ev: KeyLikeEvent): boolean;
}

export function createImeKeyFilter(): ImeKeyFilter {
  let composing = false;
  // 合成刚结束：同一个物理按键后面还跟着它的 keypress，这段尾巴里的按键不能放行
  let commitTail = false;
  return {
    onCompositionStart() {
      composing = true;
    },
    onCompositionEnd() {
      composing = false;
      commitTail = true;
    },
    shouldHandle(ev) {
      if (ev.type === "keydown") {
        commitTail = false; // 来了新的物理按键，上一个键的尾巴结束
        // 229 = 输入法正在处理这个键（WebKit 确认候选词时就是它）
        return !(composing || ev.isComposing === true || ev.keyCode === 229);
      }
      if (ev.type === "keypress") return !commitTail;
      return true;
    },
  };
}
