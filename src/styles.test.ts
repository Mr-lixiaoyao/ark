/**
 * 样式表守卫（纯文本检查，不需要浏览器布局）。
 *
 * 背景：删 AI 面板那次顺手重写了侧栏那段 CSS，把 .sidebar-pane / .sidebar-header /
 * .sidebar-body 以及 .sidebar-content 的 flex 列结构一起删了。组件一个没改，所以
 * TS / vitest / cargo 全绿，运行时也不报错——只是左侧栏静默变成一条空的背景色带，
 * 只有肉眼能发现。这里把"组件还在用、样式却没了"这类静默失效挡在检查里。
 *
 * 用 import.meta.glob(?raw) 读文件：项目没装 @types/node，用 node:fs 过不了 tsc。
 */
import { describe, expect, it } from "vitest";
import ts from "typescript";

const CSS_TEXT = Object.values(import.meta.glob("./styles.css", { query: "?raw", import: "default", eager: true }))[0] as string;
const TSX_SOURCES = import.meta.glob("./**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** 去掉注释：注释里写的选择器不该参与检查 */
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** 从 className 表达式里取出静态类名；模板插值切出来的残缺片段直接丢掉 */
function classNamesFromExpression(node: ts.Node, out: Set<string>): void {
  const addLiteral = (text: string) => {
    for (const name of text.split(/\s+/)) if (name) out.add(name);
  };
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    addLiteral(node.text);
    return;
  }
  if (ts.isTemplateExpression(node)) {
    const parts = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
    parts.forEach((text, i) => {
      const tokens = text.split(/\s+/).filter(Boolean);
      tokens.forEach((token, j) => {
        // 紧贴插值的首/尾 token 是残缺片段（如 folder-kind- + ${kind}）
        const gluedLeft = i > 0 && j === 0 && !/^\s/.test(text);
        const gluedRight = i < parts.length - 1 && j === tokens.length - 1 && !/\s$/.test(text);
        if (!gluedLeft && !gluedRight) out.add(token);
      });
    });
    return;
  }
  if (ts.isConditionalExpression(node)) {
    classNamesFromExpression(node.whenTrue, out);
    classNamesFromExpression(node.whenFalse, out);
    return;
  }
  if (ts.isParenthesizedExpression(node)) {
    classNamesFromExpression(node.expression, out);
    return;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    classNamesFromExpression(node.left, out);
    classNamesFromExpression(node.right, out);
  }
  // 其余（变量、函数调用）取不到静态值，跳过
}

function collectUsedClassNames(): Set<string> {
  const out = new Set<string>();
  for (const [path, text] of Object.entries(TSX_SOURCES)) {
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node): void => {
      if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.name.text === "className" && node.initializer) {
        if (ts.isStringLiteral(node.initializer)) classNamesFromExpression(node.initializer, out);
        else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
          classNamesFromExpression(node.initializer.expression, out);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return out;
}

/**
 * 历史遗留：这些类名在本次改动前就没有对应样式（HEAD 版本同样缺失），不算回归。
 * 列出来是为了让本测试只对"新删掉的样式"报警。
 */
const PRE_EXISTING_UNDEFINED = new Set(["cp-item-title", "search-file", "tab-readonly", "tag-dot"]);

describe("styles.css", () => {
  const css = stripComments(CSS_TEXT);

  it("组件用到的每个 className 都有样式定义", () => {
    const defined = new Set<string>();
    for (const m of css.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)) defined.add(m[1]);
    const missing = [...collectUsedClassNames()]
      .filter((name) => !defined.has(name) && !PRE_EXISTING_UNDEFINED.has(name))
      .sort();
    expect(missing, `styles.css 缺少这些类的定义（删样式时漏删了组件用法？）：${missing.join(", ")}`).toEqual([]);
  });

  it("选择器列表里没有空项（空项会让整条规则被浏览器丢弃）", () => {
    const bad: string[] = [];
    for (const m of css.matchAll(/([^{}]+)\{/g)) {
      const prelude = m[1].trim();
      if (prelude.startsWith("@")) continue; // @media / @keyframes 等
      if (prelude.split(",").some((part) => part.trim() === "")) bad.push(prelude.slice(0, 120));
    }
    expect(bad, `这些规则的选择器列表里有空项，浏览器会整条忽略：\n${bad.join("\n")}`).toEqual([]);
  });

  // 面板栏的弹层历史上踩过一次：.panel-menu 复用 .gv-menu 的 position: fixed，
  // 又写了 top: 100% —— fixed 的百分比基准是视口，菜单被推到窗口下沿外面，
  // 同时 .status-mask 全屏遮罩吞掉面板栏所有点击，表现为"菜单点不出来、
  // 其它按钮也全都没反应"（tsc/vitest 全绿，只有肉眼看得出）
  it("面板栏弹层是 absolute 定位", () => {
    const rule = css.match(/\.panel-menu\s*\{[^}]*\}/);
    expect(rule, "styles.css 缺少 .panel-menu 规则").not.toBeNull();
    expect(rule![0]).toMatch(/position:\s*absolute/);
  });

  // .term-host 的留白只能用 inset，写回 padding 就会静默少一行终端：
  // @xterm/addon-fit 只减 .xterm 自己的 padding，父元素的 padding 不算，而
  // * { box-sizing: border-box } 下 WKWebView 的 getComputedStyle().height 是
  // border-box 高度 → 全屏时多算一行，最后一行（用户正在输入那行）被面板底边裁一半。
  // 详见 src/terminal-fit.ts 与 styles.css 里 .term-host 的注释。
  it("终端宿主 .term-host 不能用 padding 留白", () => {
    const rule = css.match(/\.term-host\s*\{[^}]*\}/);
    expect(rule, "styles.css 缺少 .term-host 规则").not.toBeNull();
    expect(rule![0]).not.toMatch(/padding/);
    expect(rule![0]).toMatch(/inset:\s*6px 0 6px 10px/);
  });
});
