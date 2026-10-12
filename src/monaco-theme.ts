import type * as monaco from "monaco-editor";

/**
 * Ark 的 Monaco 主题：与 styles.css 的 token 同一套色。
 * 内置 vs-dark / vs 是 VS Code Dark+/Light+ 的语法色，配上冷蓝灰的界面会显脏，
 * 所以自己定义一份（语法色取 One Dark / One Light，与界面同一色系）。
 *
 * 注释色与 diff 叠加色**不能照抄 One Dark 的默认值**：#5c6370 在 #282c34 上只有
 * 2.9:1，diff 的绿底上更是掉到 2:1——就是用户说的"diff 右边注释看不清"。
 * 现在注释统一 ≥4.5:1（WCAG AA 正文），diff 叠加层改成 Ark 自己的低透明度色，
 * 由 src/monaco-theme.test.ts 用对比度断言钉住，调色时别把这两条底线调没了。
 */
export const ARK_DARK_THEME = "ark-dark";
export const ARK_LIGHT_THEME = "ark-light";

/** 深色：表面色与 styles.css 的 [data-theme="dark"] 保持一致 */
export const DARK: monaco.editor.IStandaloneThemeData = {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "", foreground: "d3d8e0" },
    // 注释：对比度 ≥4.5:1（含 diff 新增/删除行底），见 monaco-theme.test.ts
    { token: "comment", foreground: "9aa5b1", fontStyle: "italic" },
    { token: "keyword", foreground: "c678dd" },
    { token: "keyword.control", foreground: "c678dd" },
    { token: "keyword.operator", foreground: "56b6c2" },
    { token: "string", foreground: "98c379" },
    { token: "string.escape", foreground: "56b6c2" },
    { token: "number", foreground: "d19a66" },
    { token: "regexp", foreground: "56b6c2" },
    { token: "type", foreground: "e5c07b" },
    { token: "type.identifier", foreground: "e5c07b" },
    { token: "namespace", foreground: "e5c07b" },
    { token: "function", foreground: "61afef" },
    { token: "variable", foreground: "e06c75" },
    { token: "variable.predefined", foreground: "d19a66" },
    { token: "constant", foreground: "d19a66" },
    { token: "operator", foreground: "56b6c2" },
    { token: "delimiter", foreground: "abb2bf" },
    { token: "tag", foreground: "e06c75" },
    { token: "attribute.name", foreground: "d19a66" },
    { token: "attribute.value", foreground: "98c379" },
    // JSON：键与值分色，否则整块 key 灰成一片
    { token: "string.key.json", foreground: "e06c75" },
    { token: "string.value.json", foreground: "98c379" },
    { token: "annotation", foreground: "d19a66" },
    { token: "metatag", foreground: "c678dd" },
  ],
  colors: {
    "editor.background": "#282c34",
    "editor.foreground": "#d3d8e0",
    "editorGutter.background": "#282c34",
    "editorLineNumber.foreground": "#5c6370",
    "editorLineNumber.activeForeground": "#9aa4b2",
    "editorCursor.foreground": "#61afef",
    "editor.selectionBackground": "#3e4451",
    "editor.inactiveSelectionBackground": "#333842",
    "editor.lineHighlightBackground": "#2c313a",
    "editor.lineHighlightBorder": "#00000000",
    "editorIndentGuide.background1": "#3b4048",
    "editorIndentGuide.activeBackground1": "#545b66",
    "editorWhitespace.foreground": "#3b4048",
    "editorWidget.background": "#2c313a",
    "editorWidget.border": "#3b4048",
    "editorSuggestWidget.background": "#2c313a",
    "editorSuggestWidget.border": "#3b4048",
    "editorSuggestWidget.selectedBackground": "#3a4150",
    "editorHoverWidget.background": "#2c313a",
    "editorHoverWidget.border": "#3b4048",
    "editorBracketMatch.background": "#3a4150",
    "editorBracketMatch.border": "#61afef",
    "editorOverviewRuler.border": "#00000000",
    "minimap.background": "#282c34",
    "scrollbarSlider.background": "#4a515c80",
    "scrollbarSlider.hoverBackground": "#5a626ea0",
    "scrollbarSlider.activeBackground": "#6a7280c0",
    // 行内 git 标记（EditorArea 用 linesDecorationsClassName，这里只管标尺色）
    "editorGutter.addedBackground": "#98c379",
    "editorGutter.modifiedBackground": "#d19a66",
    "editorGutter.deletedBackground": "#e06c75",
    "editorOverviewRuler.addedForeground": "#98c379",
    "editorOverviewRuler.modifiedForeground": "#d19a66",
    "editorOverviewRuler.deletedForeground": "#e06c75",
    // diff 叠加层：Monaco 默认（#9ccc2c33 词级 + rgba(155,185,85,.2) 行级）叠起来
    // 把底色提亮一大截，语法色分不清（注释/变量直接糊在绿底上）。
    // 换成 Ark 自己的绿/红：行底 10%、词级 16%，语法色始终是画面里最亮的一层；
    // Monaco 的 diff 面板还会用 insertedTextBackground 当 fallback 画行号区，
    // 所以行底与词级都显式给值，不留默认。
    "diffEditor.insertedLineBackground": "#98c3791a",
    "diffEditor.insertedTextBackground": "#98c37929",
    "diffEditor.removedLineBackground": "#e06c751a",
    "diffEditor.removedTextBackground": "#e06c7529",
    "diffEditorGutter.insertedLineBackground": "#98c37966",
    "diffEditorGutter.removedLineBackground": "#e06c7566",
    "diffEditor.diagonalFill": "#3b404866",
    "diffEditor.border": "#3b4048",
  },
};

/** 浅色：表面色与 :root 的浅色 token 保持一致 */
export const LIGHT: monaco.editor.IStandaloneThemeData = {
  base: "vs",
  inherit: true,
  rules: [
    { token: "", foreground: "2f343b" },
    { token: "comment", foreground: "646d79", fontStyle: "italic" },
    { token: "keyword", foreground: "a626a4" },
    { token: "keyword.control", foreground: "a626a4" },
    { token: "keyword.operator", foreground: "0184bc" },
    { token: "string", foreground: "3a8a39" },
    { token: "string.escape", foreground: "0184bc" },
    { token: "number", foreground: "986801" },
    { token: "regexp", foreground: "0184bc" },
    { token: "type", foreground: "c18401" },
    { token: "type.identifier", foreground: "c18401" },
    { token: "namespace", foreground: "c18401" },
    { token: "function", foreground: "4078f2" },
    { token: "variable", foreground: "e45649" },
    { token: "variable.predefined", foreground: "986801" },
    { token: "constant", foreground: "986801" },
    { token: "operator", foreground: "0184bc" },
    { token: "delimiter", foreground: "383a42" },
    { token: "tag", foreground: "e45649" },
    { token: "attribute.name", foreground: "986801" },
    { token: "attribute.value", foreground: "3a8a39" },
    { token: "string.key.json", foreground: "e45649" },
    { token: "string.value.json", foreground: "3a8a39" },
    { token: "annotation", foreground: "986801" },
    { token: "metatag", foreground: "a626a4" },
  ],
  colors: {
    "editor.background": "#ffffff",
    "editor.foreground": "#2f343b",
    "editorGutter.background": "#ffffff",
    "editorLineNumber.foreground": "#a8b0bb",
    "editorLineNumber.activeForeground": "#5b6572",
    "editorCursor.foreground": "#2b6fc4",
    "editor.selectionBackground": "#d6e4f7",
    "editor.inactiveSelectionBackground": "#e8eef7",
    "editor.lineHighlightBackground": "#f7f9fc",
    "editor.lineHighlightBorder": "#00000000",
    "editorIndentGuide.background1": "#e4e7ec",
    "editorIndentGuide.activeBackground1": "#c3cad4",
    "editorWhitespace.foreground": "#e4e7ec",
    "editorWidget.background": "#ffffff",
    "editorWidget.border": "#e4e7ec",
    "editorSuggestWidget.background": "#ffffff",
    "editorSuggestWidget.border": "#e4e7ec",
    "editorSuggestWidget.selectedBackground": "#eef3fb",
    "editorHoverWidget.background": "#ffffff",
    "editorHoverWidget.border": "#e4e7ec",
    "editorBracketMatch.background": "#e7f0fc",
    "editorBracketMatch.border": "#2b6fc4",
    "editorOverviewRuler.border": "#00000000",
    "minimap.background": "#ffffff",
    "scrollbarSlider.background": "#cbd2dc80",
    "scrollbarSlider.hoverBackground": "#b3bcc9a0",
    "scrollbarSlider.activeBackground": "#9aa4b2c0",
    "editorGutter.addedBackground": "#4c9a5b",
    "editorGutter.modifiedBackground": "#c97a1a",
    "editorGutter.deletedBackground": "#d64545",
    "editorOverviewRuler.addedForeground": "#4c9a5b",
    "editorOverviewRuler.modifiedForeground": "#c97a1a",
    "editorOverviewRuler.deletedForeground": "#d64545",
    // 同深色：浅色下 Monaco 默认叠加层更糊，改成 token 里的 --green/--red 低透明度版
    "diffEditor.insertedLineBackground": "#4c9a5b1a",
    "diffEditor.insertedTextBackground": "#4c9a5b29",
    "diffEditor.removedLineBackground": "#d645451a",
    "diffEditor.removedTextBackground": "#d6454529",
    "diffEditorGutter.insertedLineBackground": "#4c9a5b66",
    "diffEditorGutter.removedLineBackground": "#d6454566",
    "diffEditor.diagonalFill": "#e4e7ec",
    "diffEditor.border": "#e4e7ec",
  },
};

export function defineArkMonacoThemes(api: typeof monaco): void {
  api.editor.defineTheme(ARK_DARK_THEME, DARK);
  api.editor.defineTheme(ARK_LIGHT_THEME, LIGHT);
}
