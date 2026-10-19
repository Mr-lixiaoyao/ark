import type { FitAddon } from "@xterm/addon-fit";
import type { Terminal } from "@xterm/xterm";

/// 拟合终端行列数，并保证画布不越出宿主（`.term-host`）。
///
/// 为什么不能裸调 `fit.fit()`：addon 的 `proposeDimensions()` 把**父元素**的
/// `getComputedStyle(...).height` 当可用高度，却只减 `.xterm` 自己的 padding ——
/// 父元素的 padding 一分都不算（`.term-host` 的留白现在改走 `inset`，见 styles.css）。
/// 历史 bug：`.term-host` 曾用 `padding: 6px 0 6px 10px`，而 `* { box-sizing: border-box }`
/// 下 WKWebView 的 `getComputedStyle().height` 是 border-box 高度（实测 1275px，含 12px
/// padding），于是每格多算一行 —— 全屏（面板 1275px 高）时算成 75 行而非 74 行，最后一行
/// 正好是用户正在输入的那行：被面板底边裁掉下半截，画布还越界压住状态栏。
///
/// 这里按 content-box 复算一次行数兜底：xterm 自己写进 `.xterm-screen` 的高度就是
/// 行数 × 行高（`_updateDimensions` 里 `screenElement.style.height = dimensions.css.canvas.height`），
/// 反推行高既不用私有 API，也不受 box 模型影响。
export function fitTerminal(term: Terminal, fit: FitAddon, host: HTMLElement): void {
  fit.fit();
  const screen = host.querySelector<HTMLElement>(".xterm-screen");
  if (!screen || term.rows < 2) return;
  const rendered = screen.offsetHeight; // = term.rows * 行高
  if (!(rendered > 0)) return;
  const style = getComputedStyle(host);
  // clientHeight 是 padding box（含 padding、不含边框），减掉 padding 才是内容高度
  const available = host.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
  const maxRows = Math.floor(available / (rendered / term.rows));
  if (maxRows >= 1 && maxRows < term.rows) term.resize(term.cols, maxRows);
}
