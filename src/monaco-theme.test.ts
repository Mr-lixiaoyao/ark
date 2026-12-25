/**
 * 主题对比度守卫。
 *
 * 背景：用户反馈「diff 右边（新增侧）的注释区域文字看不清」。根因不是渲染 bug，
 * 而是两件事叠加——注释色照抄 One Dark 的 #5c6370（在 #282c34 上只有 2.9:1），
 * 而 Monaco 默认的 diff 叠加层（词级 #9ccc2c33 + 行级 rgba(155,185,85,.2)）
 * 又把底色提亮一大截，注释直接掉到 2:1。
 *
 * 这类问题肉眼难查、调色时极易复发（改一个 hex 就糊回去），所以按 WCAG 相对亮度
 * 算对比度并把底线钉在这里：正文/注释 ≥4.5:1，词级高亮区域允许 ≥3:1（AA 大字级）。
 */
import { describe, expect, it } from "vitest";
import type * as monaco from "monaco-editor";
import { DARK, LIGHT } from "./monaco-theme";

type RGBA = [number, number, number, number];

/** #RGB / #RRGGBB / #RRGGBBAA */
function parseColor(value: string): RGBA {
  let hex = value.trim().replace(/^#/, "");
  if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
  const alpha = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
    alpha,
  ];
}

/** 把带 alpha 的前景色叠在底色上，得到实际渲染出来的颜色 */
function composite(fg: string, bg: string): string {
  const f = parseColor(fg);
  const b = parseColor(bg);
  const mix = [0, 1, 2].map((i) => Math.round(f[i] * f[3] + b[i] * (1 - f[3])));
  return `#${mix.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG 相对亮度 */
function luminance(color: string): number {
  const [r, g, b] = parseColor(color).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** 取某个 token 的前景色（token 名取不到时直接失败，避免测试悄悄空转） */
function tokenColor(theme: monaco.editor.IStandaloneThemeData, token: string): string {
  const rule = theme.rules?.find((r) => r.token === token);
  if (!rule?.foreground) throw new Error(`主题里没有 token: ${token}`);
  return `#${rule.foreground}`;
}

function color(theme: monaco.editor.IStandaloneThemeData, id: string): string {
  const value = theme.colors?.[id];
  if (typeof value !== "string") throw new Error(`主题里没有颜色: ${id}`);
  return value;
}

describe.each([
  ["深色 ark-dark", DARK],
  ["浅色 ark-light", LIGHT],
] as const)("%s 对比度", (_name, theme) => {
  const bg = color(theme, "editor.background");
  // diff 面板：行底叠在编辑器底上，词级高亮再叠在行底上（两层都是半透明）
  const sites = {
    编辑器底: bg,
    新增行底: composite(color(theme, "diffEditor.insertedLineBackground"), bg),
    删除行底: composite(color(theme, "diffEditor.removedLineBackground"), bg),
    新增词底: composite(
      color(theme, "diffEditor.insertedTextBackground"),
      composite(color(theme, "diffEditor.insertedLineBackground"), bg),
    ),
    删除词底: composite(
      color(theme, "diffEditor.removedTextBackground"),
      composite(color(theme, "diffEditor.removedLineBackground"), bg),
    ),
  };

  it("正文与注释在编辑器底、diff 行底上都 ≥4.5:1", () => {
    const checks: [string, string][] = [
      ["正文", color(theme, "editor.foreground")],
      ["注释", tokenColor(theme, "comment")],
    ];
    const bad: string[] = [];
    for (const [label, fg] of checks) {
      for (const [site, siteBg] of Object.entries(sites)) {
        if (site.endsWith("词底")) continue; // 词级高亮只覆盖改动片段，单独按 3:1 判
        const ratio = contrast(fg, siteBg);
        if (ratio < 4.5) bad.push(`${label} on ${site} = ${ratio.toFixed(2)}:1`);
      }
    }
    expect(bad, `这些组合低于 4.5:1（WCAG AA 正文）：\n${bad.join("\n")}`).toEqual([]);
  });

  it("注释在词级高亮区域仍 ≥3:1，且与语法色拉得开", () => {
    const comment = tokenColor(theme, "comment");
    const ratios = Object.fromEntries(
      Object.entries(sites)
        .filter(([site]) => site.endsWith("词底"))
        .map(([site, siteBg]) => [site, contrast(comment, siteBg)]),
    );
    for (const [site, ratio] of Object.entries(ratios)) {
      expect(ratio, `注释 on ${site}`).toBeGreaterThanOrEqual(3);
    }
    // 注释不能亮到跟正文一个分量（否则失去"次要信息"的视觉层次）
    expect(contrast(comment, bg)).toBeLessThan(contrast(color(theme, "editor.foreground"), bg));
  });

  it("字符串/变量等语法色在 diff 行底上仍有区分度（≥3:1）", () => {
    const tokens = ["string", "variable", "keyword", "function", "number"];
    const bad: string[] = [];
    for (const token of tokens) {
      const fg = tokenColor(theme, token);
      for (const site of ["新增行底", "删除行底"] as const) {
        const ratio = contrast(fg, sites[site]);
        if (ratio < 3) bad.push(`${token} on ${site} = ${ratio.toFixed(2)}:1`);
      }
    }
    expect(bad, `语法色在 diff 底色上太糊：\n${bad.join("\n")}`).toEqual([]);
  });
});

it("侧栏小字在亮暗两套面板底色上均达到 4.5:1", () => {
  const css = Object.values(import.meta.glob("./styles.css", { query: "?raw", import: "default", eager: true }))[0] as string;
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, "").split("}");
  for (const theme of [":root", '[data-theme="dark"]']) {
    const tokens = rules.find((rule) => rule.trim().startsWith(theme + " {"))!;
    const token = (name: string) => tokens.split(name + ":")[1].split(";")[0].trim();
    for (const selector of [".project-active-badge", ".project-inspecting-badge", ".project-sub-text",
      ".sidebar-hint", ".git-log-author", ".git-commit-identity", ".git-commit-summary"]) {
      const rule = rules.find((r) => r.split("{")[0].split(",").some((sel) => sel.trim() === selector))!;
      const fg = rule.match(/\bcolor:\s*var\((--[\w-]+)\)/)![1];
      expect(contrast(token(fg), token("--desk-panel")), theme + " " + selector).toBeGreaterThanOrEqual(4.5);
    }
  }
});
