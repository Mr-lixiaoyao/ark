/**
 * 修 WKWebView 输入法的一个坑。
 *
 * 现象：中文输入法里打几个字母、不按空格/回车，直接按 CapsLock 切中英文时，Ark 的 webview 会把
 * 预编辑「原样提交」——拼音音节之间的分隔空格一起进到输入框（终端里就多出一个空格）。
 * 同样的操作在 Safari、VS Code 里会先规范化再提交（`s d f` → `sdf`），所以这是 webview 行为差异，
 * 跟 xterm、跟我们的按键过滤都无关（Monaco 编辑器同样中招）。
 *
 * 做法：在 compositionend 的捕获阶段把输入框的值改回规范化后的文本，xterm / Monaco 随后读到的
 * 就是干净内容。只动终端（xterm 的 helper textarea）和编辑器（Monaco 的 inputarea）这两个
 * 非受控 textarea —— 受控输入框直接改 value 会让 React state 与 DOM 脱节。
 */

/** ASCII 字母/数字：音节分隔的空格一定夹在这类字符之间 */
const WORD = /[0-9A-Za-z]/;

/** 去掉输入法加的音节分隔空格（只删「字母 空格 字母」中间那一个） */
export function stripImeSeparators(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const betweenWords = ch === " " && i > 0 && i + 1 < text.length && WORD.test(text[i - 1]) && WORD.test(text[i + 1]);
    if (!betweenWords) out += ch;
  }
  return out;
}

/**
 * 这段提交内容像不像「原始拼音」：纯 ASCII 字母数字 + 空格，且至少有一个空格夹在字母之间。
 * 用来兜住「按空格直接提交原始拼音」这条路径；带中文的候选词、带标点的内容一律不动。
 */
export function looksLikeRawRomanization(text: string): boolean {
  if (!text.includes(" ")) return false;
  if (!/^[0-9A-Za-z ]+$/.test(text)) return false;
  return /[0-9A-Za-z] [0-9A-Za-z]/.test(text);
}

/** 输入法自己提交的内容要不要规范化 */
export function shouldNormalizeCommit(raw: string, modeSwitch: boolean): boolean {
  if (!raw) return false;
  return modeSwitch || looksLikeRawRomanization(raw);
}

/** 只处理这两个宿主：其余 textarea（受控输入框）不能碰 */
function isManagedTextArea(el: EventTarget | null): el is HTMLTextAreaElement {
  if (!(el instanceof HTMLTextAreaElement)) return false;
  return el.classList.contains("inputarea") || el.closest(".xterm") !== null;
}

/** CapsLock(20) = 拼音输入法的中/英切换；keyCode 0「Unidentified」= WebKit 给这次切换补的事件 */
function isModeSwitchKey(keyCode: number): boolean {
  return keyCode === 20 || keyCode === 0;
}

/** 装上全局规范化钩子，返回卸载函数 */
export function installImeCommitNormalizer(doc: Document = document): () => void {
  let composing = false;
  let modeSwitch = false;

  const onKeyDown = (e: KeyboardEvent) => {
    // 只在合成期间认这两个键，避免把普通的 CapsLock 大写输入误判成切换
    if (composing && isModeSwitchKey(e.keyCode)) modeSwitch = true;
  };
  const onCompositionStart = () => {
    composing = true;
    modeSwitch = false;
  };
  const onCompositionEnd = (e: CompositionEvent) => {
    composing = false;
    const raw = e.data ?? "";
    if (!shouldNormalizeCommit(raw, modeSwitch)) return;
    const fixed = stripImeSeparators(raw);
    if (fixed === raw) return;
    // Monaco 用 e.data 应用输入（它不读 textarea.value），而 data 是原型上的只读访问器：
    // 在实例上定义一个同名自有属性盖掉它，Monaco 随后读到的就是规范化后的内容
    try {
      Object.defineProperty(e, "data", { value: fixed, configurable: true });
    } catch {
      /* 不允许覆盖时退化成只修 textarea.value：终端仍可用，编辑器这条路径失效 */
    }
    const el = e.target;
    if (!isManagedTextArea(el)) return;
    // xterm 读的是 textarea.value；合成文本不一定在末尾（输入法可能替换已选中的片段），
    // 按最后一次出现替换
    const at = el.value.lastIndexOf(raw);
    if (at < 0) return;
    el.value = el.value.slice(0, at) + fixed + el.value.slice(at + raw.length);
  };

  doc.addEventListener("keydown", onKeyDown, true);
  doc.addEventListener("compositionstart", onCompositionStart, true);
  doc.addEventListener("compositionend", onCompositionEnd, true);
  return () => {
    doc.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("compositionstart", onCompositionStart, true);
    doc.removeEventListener("compositionend", onCompositionEnd, true);
  };
}
