const EXT_TO_LANG: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  json: "json", jsonc: "json",
  css: "css", scss: "scss", less: "less",
  html: "html", htm: "html", vue: "html",
  md: "markdown", markdown: "markdown",
  rs: "rust",
  py: "python", pyw: "python",
  go: "go",
  java: "java",
  kt: "kotlin", kts: "kotlin",
  c: "c", h: "c",
  cpp: "cpp", hpp: "cpp", cc: "cpp", cxx: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  sh: "shell", bash: "shell", zsh: "shell",
  toml: "ini", ini: "ini",
  yaml: "yaml", yml: "yaml",
  xml: "xml", svg: "xml", plist: "xml",
  sql: "sql",
  dockerfile: "dockerfile",
  lock: "json",
  gitignore: "ini",
};

export function langForPath(path: string): string {
  const fileName = path.split("/").pop() ?? "";
  if (/^dockerfile$/i.test(fileName)) return "dockerfile";
  if (/^(package-lock|pnpm-lock|yarn\.lock|composer\.lock|cargo\.lock)$/i.test(fileName)) return "json";
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return "plaintext";
  return EXT_TO_LANG[fileName.slice(dot + 1).toLowerCase()] ?? "plaintext";
}
