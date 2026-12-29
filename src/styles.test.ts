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
const PRE_EXISTING_UNDEFINED = new Set(["cp-item-title", "tab-readonly", "tag-dot"]);

describe("styles.css", () => {
  const css = stripComments(CSS_TEXT);

  it("侧栏手柄跨边框，不再挤出滚动条右侧空隙，拖动保持双向光标", () => {
    const handle = css.match(/\.drag-handle\s*\{[^}]*\}/)?.[0] ?? "";
    expect(handle).toContain("flex: 0 0 8px");
    expect(handle).toContain("margin: 0 -6px 0 -2px");
    expect(css).toMatch(/\.remote-resizer\s*\{[^}]*margin-left: -5px/);
    expect(css).toMatch(/body\[data-resize\]::after\s*\{[^}]*cursor: inherit/);
  });

  it("光标图层不抢事件，macOS 悬停和拖动时不再交替设置系统光标图像", () => {
    const pointer = css.match(/\.resize-cursor\s*\{[^}]*\}/)?.[0] ?? "";
    expect(pointer).toContain("pointer-events: none");
    expect(pointer).toContain("top: -13px");
    expect(pointer).toContain("left: -13px");
    expect(css).toMatch(/body\[data-resize-pointer\] \[data-resize\]\s*\{[^}]*cursor: none/);
    const cursors = import.meta.glob("./cursors/*.svg", { query: "?raw", import: "default", eager: true });
    for (const [axis, fallback] of [["x", "ew"], ["y", "ns"]]) {
      const file = `./cursors/resize-${axis}.svg`;
      expect(cursors[file]).toContain('width="26" height="26"');
      expect(css).toContain(`body[data-resize-pointer="${axis}"] > .resize-cursor { background-image: url("${file}")`);
      expect(css).toContain(`[data-resize="${axis}"] { cursor: ${fallback}-resize; }`);
    }
  });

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

  it("编辑器和终端贴边对齐，设置按钮上方不单独画分隔线", () => {
    const rules = [...css.matchAll(/^\.(main-area|bottom-panel)\s*\{([^}]*)\}/gm)];
    expect(rules).toHaveLength(2);
    for (const rule of rules) {
      expect(rule[2]).not.toMatch(/(?:margin(?:-\w+)?|border-radius|box-shadow)\s*:/);
    }
    expect(css).not.toMatch(/\.rail-bottom\s*\{[^}]*border-top\s*:/);
  });

  it("面板拖拽区不占布局高度，悬停和拖拽只高亮中间的细线", () => {
    const handle = css.match(/\.panel-resizer\s*\{[^}]*\}/)?.[0] ?? "";
    expect(handle).toMatch(/flex:\s*0 0 8px/);
    expect(handle).toMatch(/margin:\s*-4px 0/);
    expect(handle).not.toMatch(/background/);
    const line = css.match(/\.panel-resizer:hover::after,\s*\.panel-resizer\[data-dragging\]::after\s*\{[^}]*\}/)?.[0] ?? "";
    expect(line).toMatch(/height:\s*2px/);
    expect(css).toMatch(/\.panel-resizer\.collapsed\s*\{[^}]*display:\s*none/);
  });

  // 同一个类名在文件里定义两次、且后者改了 display 之类的关键属性，靠"后者胜出"
  // 静默覆盖前一条——.git-file-actions 就这么复发过一次：前面写 display:none +
  // .gv-file:hover 才显形，末尾又补一条 display:flex，结果每行的「放弃/暂存」
  // 常驻在列表里（误点放弃不可恢复）。这里禁止重复定义顶层类。
  it("同一个顶层类没有被不同块重复定义", () => {
    // 按 ={} 切块（@media 内部也算独立块）：同一个类在**同一个块里**出现多次
    // 是合并写法（.a, .b { } 加单独的 .a { }），没问题；分布在两个块里则是
    // 「后写的块整条覆盖」的高危形态。.git-file-actions 就是这么复发的。
    const blocks: { sel: string; body: string }[] = [];
    const re = /([^{}]+)\{([^{}]*)\}/g;
    for (const m of css.matchAll(re)) {
      const sel = m[1].trim();
      if (sel.startsWith("@") || sel.startsWith("from") || sel.startsWith("to")) continue;
      blocks.push({ sel, body: m[2] });
    }
    const seen = new Map<string, { disp?: string; gap?: string }>();
    const conflicts: string[] = [];
    for (const block of blocks) {
      const sel = block.sel.split(",").map((p) => p.trim()).find((p) => /^\.(-?[A-Za-z_][\w-]*)$/.test(p));
      if (!sel) continue;
      const cls = sel.slice(1);
      const display = block.body.match(/(?:^|;)\s*display\s*:\s*([^;]+)/)?.[1]?.trim();
      if (!display) continue; // 只盯 display：它决定"元素在不在"，最容易静默失效
      const prev = seen.get(cls);
      if (prev && prev.disp !== undefined && prev.disp !== display) {
        conflicts.push(`${cls}：${prev.disp} → ${display}`);
      }
      seen.set(cls, { disp: display });
    }
    expect(conflicts, `这些类的 display 被后面的重复定义覆盖了：\n${conflicts.join("\n")}`).toEqual([]);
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

  // 底部面板是「固定深色、不随主题切换」的一块（见 styles.css 里 .bottom-panel 的
  // 注释与 --panel-* token 的定义）。历史 bug：搜索面板的输入框用了主题自适应的
  // var(--fg)，浅色主题下 --fg 是近黑 #24272e，落在深色 --panel-btn-bg(#2b313a) 上
  // 对比度只有 1.1:1 —— 输入的字几乎看不见，用户报的就是「原来是看不清输入的字」。
  // 这类混用在浅色主题下静默失效、深色主题下完全正常，tsc/vitest 都不会红，只能靠这里钉住。
  it("底部面板内的样式只能用 --panel-* 与 --panel 色阶，不得用主题自适应 token", () => {
    const themeTokens = /var\(--(fg|bg|border|accent)[\w-]*\s*[,)]/;
    const offenders: string[] = [];
    const blockRe = /([^{}]+)\{([^{}]*)\}/g;
    for (const m of css.matchAll(blockRe)) {
      const sel = m[1].trim();
      if (sel.startsWith("@") || sel.startsWith("from") || sel.startsWith("to")) continue;
      // 只看「面板作用域」内的规则：底部面板本身、面板栏、以及面板里的各视图
      const inPanel = sel.split(",").some((part) =>
        /\.(bottom-panel|panel-[\w-]*|search-[\w-]*|term-[\w-]*|log-view|log-btn)/.test(part),
      );
      if (!inPanel) continue;
      const hit = m[2].match(themeTokens);
      if (hit) offenders.push(`${sel} → ${hit[0]}`);
    }
    expect(
      offenders,
      `底部面板是固定深色的，这里却用了会随主题翻转的 token（浅色主题下会变成近黑/近白而看不见）：\n${offenders.join("\n")}`,
    ).toEqual([]);
  });

  // 聚焦描边只在多格时才有意义（单格时没有"拆哪个格"的歧义，那圈框贴着面板四边，
  // 看起来像终端外面套了个输入框——用户报的「终端为什么有一个线框」）。
  // 施加条件在 TerminalPane.tsx 的 .term-layout.multi，这里钉住 CSS 侧不能退回裸 .focused。
  it("终端聚焦描边必须限定在多格布局下", () => {
    const rule = css.match(/[^{}]*\.term-pane\.focused::after\s*\{[^}]*\}/);
    expect(rule, "styles.css 缺少 .term-pane.focused::after 规则").not.toBeNull();
    expect(rule![0]).toMatch(/\.term-layout\.multi\s+\.term-pane\.focused::after/);
  });

  // 切到「查看变更」时 GitPanel 重新挂载：status 回来前 gv-meta 是空行，
  // 回来后出现 ahead/behind 行。不给 meta 预留固定高度，提交框每次都会往下跳。
  it("Git 面板 meta 行预留高度，列表保留滚动条槽，提交框不会跳", () => {
    const meta = css.match(/\.gv-meta\s*\{[^}]*\}/)?.[0] ?? "";
    expect(meta).toMatch(/min-height:\s*20px/);
    const list = css.match(/\.gv-list\s*\{[^}]*\}/)?.[0] ?? "";
    expect(list).toMatch(/scrollbar-gutter:\s*stable/);
  });

  // 右键菜单之前从 scale(0.96) 弹进来，像“弹一下”；而且 hover 是整块亮蓝。
  it("右键菜单无弹入动画，使用浅 accent-soft hover", () => {
    const menu = css.match(/\.ctx-menu\s*\{[^}]*\}/)?.[0] ?? "";
    expect(menu).not.toMatch(/animation\s*:/);
    expect(menu).toMatch(/background:\s*var\(--bg-elevated\)/);
    expect(css).toMatch(/\.ctx-item:hover[^{]*\{[^}]*background:\s*var\(--accent-soft\)/);
  });

  // overflow-x:auto 会把 overflow-y 也变 auto；活动标签 margin-bottom:-1px 多出来的
  // 1px scrollHeight 会让标签条右侧冒一条竖滚动条（只剩横向滚动能留）。
  it("标签条只允许横向滚动，不能因活动标签的 1px 下溢出竖滚动条", () => {
    const bar = css.match(/\.tab-bar\s*\{[^}]*\}/)?.[0] ?? "";
    expect(bar).toMatch(/overflow-x:\s*auto/);
    expect(bar).toMatch(/overflow-y:\s*(?:hidden|clip)/);
  });
});
