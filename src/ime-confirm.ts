/**
 * 输入法「确认候选词」的那次回车不能当业务回车用。
 *
 * macOS 的中文输入法里，用户打完拼音按回车是把候选词上屏，这一下 keydown 的
 * `isComposing` 是 true。受控输入框若直接把 `e.key === "Enter"` 当提交，就会拿
 * 还没上屏的拼音去执行——搜索面板会去搜 "biaozhu" 而不是「标注」（表现为「搜不到、
 * 用不了」），命令面板会直接跑掉一条命令，⌘P 会顺手打开一个文件。
 *
 * React 的合成事件**不暴露** `isComposing`：react-dom 的 `KeyboardEventInterface`
 * 里没有这个字段，只透传接口声明过的属性，所以必须读 `nativeEvent`。
 * `keyCode === 229` 是兜底——部分输入法只在 keyCode 上标 229 而不置 isComposing。
 */
export function isImeConfirm(e: {
  nativeEvent: { isComposing?: boolean; keyCode?: number };
}): boolean {
  return e.nativeEvent.isComposing === true || e.nativeEvent.keyCode === 229;
}
